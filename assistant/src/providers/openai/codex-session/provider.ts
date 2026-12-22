import { rmSync } from "node:fs";

import { ProviderError } from "../../../util/errors.js";
import { getLogger } from "../../../util/logger.js";
import {
  ContextOverflowError,
  type Message,
  type Provider,
  type ProviderResponse,
  type SendMessageConfig,
  type SendMessageOptions,
} from "../../types.js";
import type { OpenAIResponsesProvider } from "../responses-provider.js";
import { resolveCodexExecutable } from "./launch.js";
import {
  type CodexCall,
  CodexSession,
  type CodexSessionOptions,
} from "./session.js";
import {
  type CodexSessionState,
  dropCodexSession,
  findPlace,
  readCodexSession,
  recordSize,
  rewindRecord,
  seenMark,
  type SessionMark,
  type SessionPlace,
  withMark,
  writeCodexSession,
} from "./state.js";
import { keepWaiting, takeWaiting } from "./waiting.js";

const log = getLogger("codex-session");

type SessionNeeds = Omit<CodexSessionOptions, "saved">;

/**
 * The ChatGPT subscription, with Codex keeping each conversation. Calls that
 * belong to no conversation, and machines without Codex, use the subscription
 * endpoint directly.
 */
export class CodexSessionProvider implements Provider {
  readonly name: string;
  readonly supportsNativeWebSearch: boolean;

  constructor(
    private readonly direct: OpenAIResponsesProvider,
    private readonly model: string,
  ) {
    this.name = direct.name;
    this.supportsNativeWebSearch = direct.supportsNativeWebSearch;
  }

  async sendMessage(
    messages: Message[],
    options: SendMessageOptions = {},
  ): Promise<ProviderResponse> {
    const { codexSession, ...config } = options.config ?? {};
    const executable = codexSession && resolveCodexExecutable();
    if (!codexSession || !executable) {
      return this.direct.sendMessage(messages, { ...options, config });
    }
    return this.sendThroughSession(messages, codexSession, executable, {
      systemPrompt: options.systemPrompt,
      tools: options.tools ?? [],
      config,
      onEvent: options.onEvent,
      signal: options.signal,
    });
  }

  private async sendThroughSession(
    messages: Message[],
    {
      directory,
      maxInputTokens,
      compact,
    }: NonNullable<SendMessageConfig["codexSession"]>,
    executable: string,
    call: CodexCall,
  ): Promise<ProviderResponse> {
    const model = call.config.model ?? this.model;
    const needs = {
      provider: this.direct,
      executable,
      model,
      contextWindow: maxInputTokens,
      tools: call.tools,
    };
    let session: CodexSession | undefined;
    let marks: SessionMark[] = [];
    const save = (live: CodexSession, mark: Partial<SessionMark>) => {
      marks = withMark(marks, {
        ...seenMark(messages),
        replied: false,
        contextTokens: live.contextTokens,
        ...mark,
      });
      writeCodexSession(directory, {
        version: 1,
        threadId: live.threadId,
        recordPath: live.recordPath,
        marks,
      });
    };

    try {
      const saved = readCodexSession(directory);
      const place = saved && findPlace(messages, saved);
      const waiting = takeWaiting(directory);
      if (waiting && place && !place.rewind && !compact) {
        session = await continueWaiting(waiting, place, needs);
      }
      if (session) {
        marks = place!.marks;
      } else {
        await waiting?.kill();
        ({ session, marks } = await open(directory, messages, needs, saved));
        save(session, {});
        await (compact ? session.startCompaction() : session.startTurn());
      }
      const live = session;
      const reply = await live.receive(call, () => save(live, {}));
      const response = compact ? live.compaction : reply;
      if (!response) {
        throw new ProviderError("Codex ended without a reply", this.name);
      }
      if (live.awaitedCalls.length > 0) {
        save(live, { replied: true });
        keepWaiting(directory, live);
      } else {
        await live.close();
        save(live, {
          replied: !compact,
          recordBytes: recordSize(live.recordPath),
        });
      }
      return { ...response, fromOwnSession: true };
    } catch (error) {
      await session?.close();
      if (
        error instanceof ContextOverflowError ||
        (error instanceof ProviderError && error.statusCode === 400)
      ) {
        // The model will not take this session again, but may take history.
        dropCodexSession(directory);
      }
      throw error instanceof ProviderError
        ? error
        : new ProviderError(
            `Codex failed: ${error instanceof Error ? error.message : String(error)}`,
            this.name,
            undefined,
            { cause: error, abortReason: call.signal?.reason },
          );
    }
  }
}

/** Hands a waiting process its tool results, when it can still use them. */
async function continueWaiting(
  session: CodexSession,
  { unseen }: SessionPlace,
  needs: SessionNeeds,
): Promise<CodexSession | undefined> {
  try {
    return session.serves(needs) && (await session.continueTurn(unseen))
      ? session
      : undefined;
  } catch (error) {
    log.warn({ err: error }, "Codex stopped during a turn");
    return undefined;
  }
}

/** Resumes the saved session, or starts one from Vellum's history. */
async function open(
  directory: string,
  messages: Message[],
  needs: SessionNeeds,
  state: CodexSessionState | undefined,
): Promise<{ session: CodexSession; marks: SessionMark[] }> {
  const place = state && findPlace(messages, state);
  if (place) {
    const { threadId, recordPath, forked } = state;
    try {
      if (place.rewind) {
        rewindRecord(recordPath, place.marks);
      }
      const { contextTokens } = place.marks.at(-1)!;
      const session = await openWith(place.unseen, {
        ...needs,
        saved: {
          threadId,
          contextTokens,
          forkFrom: forked ? recordPath : undefined,
        },
      });
      if (forked) {
        rmSync(recordPath, { force: true });
      }
      // A fork's own record starts anew, so it can't rewind to earlier marks.
      return { session, marks: forked ? [] : place.marks };
    } catch (error) {
      log.warn({ err: error, directory }, "Could not resume Codex session");
    }
  }
  const session = await openWith(messages, { ...needs, saved: undefined });
  log.info(
    { directory, replaced: state !== undefined },
    "Started a Codex session from history",
  );
  dropCodexSession(directory);
  return { session, marks: [] };
}

async function openWith(
  messages: Message[],
  options: CodexSessionOptions,
): Promise<CodexSession> {
  const session = await CodexSession.open(options);
  try {
    await session.add(messages);
  } catch (error) {
    await session.close();
    throw error;
  }
  return session;
}
