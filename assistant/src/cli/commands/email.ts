import {
  createWriteStream,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

import type { Command } from "commander";

import {
  cliIpcCall,
  cliIpcCallStream,
  exitFromIpcResult,
} from "../../ipc/cli-client.js";
import { guessMimeType } from "../../util/mime-type.js";
import { readStdinSync } from "../../util/read-stdin.js";
import { applyCommandHelp, subcommand } from "../lib/cli-command-help.js";
import { registerCommand } from "../lib/register-command.js";
import { getCliLogger } from "../logger.js";
import { shouldOutputJson, writeOutput } from "../output.js";
import { emailHelp } from "./email.help.js";

const log = getCliLogger("email");

/**
 * Handle an IPC error in the email command. In --json mode, writes a
 * `{"error": "..."}` envelope to stdout so callers can parse it. In all
 * modes, sets a non-zero exit code without calling process.exit() so tests
 * using runAssistantCommandFull can inspect the exit code after the call.
 */
function handleEmailIpcError(
  r: { ok: false; error?: string; statusCode?: number },
  cmd: Command,
): void {
  const exitCode =
    r.statusCode == null
      ? 10
      : r.statusCode >= 500
        ? 3
        : r.statusCode >= 400
          ? 2
          : 1;
  if (shouldOutputJson(cmd)) {
    process.stdout.write(
      JSON.stringify({ error: r.error ?? "Unknown error" }) + "\n",
    );
    process.exitCode = exitCode;
    return;
  }
  exitFromIpcResult(r, cmd);
}

export function registerEmailCommand(program: Command): void {
  registerCommand(program, {
    name: emailHelp.name,
    transport: "ipc",
    description: emailHelp.description,
    build: (email) => {
      applyCommandHelp(email, emailHelp);

      subcommand(email, "status").action(
        async (_opts: unknown, cmd: Command) => {
          const r = await cliIpcCall<{ address: string }>("email_status", {});
          if (!r.ok) {
            return handleEmailIpcError(
              { ok: false, error: r.error, statusCode: r.statusCode },
              cmd,
            );
          }
          if (shouldOutputJson(cmd)) {
            writeOutput(cmd, r.result);
          } else {
            log.info(`Address: ${r.result!.address}`);
          }
        },
      );

      subcommand(email, "list").action(
        async (
          opts: {
            direction?: string;
            limit?: string;
            since?: string;
          },
          cmd: Command,
        ) => {
          const params: Record<string, string> = {};
          if (opts.direction && opts.direction !== "all") {
            params.direction = opts.direction;
          }
          if (opts.limit) {
            params.limit = opts.limit;
          }
          if (opts.since) {
            params.since = opts.since;
          }

          const r = await cliIpcCall<{
            results: {
              id: string;
              direction: string;
              from_address: string;
              to_addresses: string[];
              subject: string;
              created_at: string;
            }[];
            count: number;
          }>("email_list", { queryParams: params });
          if (!r.ok) {
            return handleEmailIpcError(
              { ok: false, error: r.error, statusCode: r.statusCode },
              cmd,
            );
          }
          const data = r.result!;
          if (shouldOutputJson(cmd)) {
            writeOutput(cmd, data);
          } else {
            const messages = data.results ?? [];
            if (messages.length === 0) {
              log.info("No email messages found.");
            } else {
              for (const msg of messages) {
                const dir = msg.direction === "inbound" ? "←" : "→";
                const to = Array.isArray(msg.to_addresses)
                  ? msg.to_addresses.join(", ")
                  : "";
                const date = new Date(msg.created_at).toLocaleString();
                log.info(
                  `${dir} ${date}  ${msg.id}  ${msg.from_address} → ${to}  "${msg.subject || "(no subject)"}"`,
                );
              }
              log.info(`\n${data.count} message(s)`);
            }
          }
        },
      );

      subcommand(email, "download").action(
        async (
          messageId: string,
          opts: {
            format?: string;
            output?: string;
          },
          cmd: Command,
        ) => {
          const r = await cliIpcCall<{
            id: string;
            direction: string;
            from_address: string;
            to_addresses: string[];
            subject: string;
            body_text: string;
            body_html: string;
            in_reply_to: string;
            references: string[];
            created_at: string;
          }>("email_download", { queryParams: { messageId } });
          if (!r.ok) {
            return handleEmailIpcError(
              { ok: false, error: r.error, statusCode: r.statusCode },
              cmd,
            );
          }
          const msg = r.result!;

          const fmt = opts.format ?? "text";

          let content: string;
          if (fmt === "json" || shouldOutputJson(cmd)) {
            content = JSON.stringify(msg, null, 2) + "\n";
          } else if (fmt === "html") {
            if (!msg.body_html) {
              log.error("No HTML body available for this message.");
              process.exitCode = 1;
              return;
            }
            content = msg.body_html;
          } else {
            // text format: headers + body
            const to = Array.isArray(msg.to_addresses)
              ? msg.to_addresses.join(", ")
              : "";
            const date = new Date(msg.created_at).toLocaleString();
            const lines = [
              `From:    ${msg.from_address}`,
              `To:      ${to}`,
              `Subject: ${msg.subject || "(no subject)"}`,
              `Date:    ${date}`,
            ];
            if (msg.in_reply_to) {
              lines.push(`In-Reply-To: ${msg.in_reply_to}`);
            }
            let body = msg.body_text || "(no plain-text body)";
            if (!opts.output && msg.direction === "inbound") {
              // Printed text is read by the model, so mail someone else
              // wrote is fenced off as data. A saved file stays verbatim.
              const { wrapUntrustedContent } =
                await import("../../security/untrusted-content.js");
              body = wrapUntrustedContent(body, {
                source: "email",
                sourceDetail: msg.from_address,
              });
            }
            lines.push("", body);
            content = lines.join("\n") + "\n";
          }

          if (opts.output) {
            try {
              writeFileSync(opts.output, content, "utf-8");
            } catch (err) {
              log.error(
                `Failed to write --output ${opts.output}: ${err instanceof Error ? err.message : String(err)}`,
              );
              process.exitCode = 1;
              return;
            }
            if (!shouldOutputJson(cmd)) {
              log.info(`✓ Saved to ${opts.output}`);
            } else {
              writeOutput(cmd, { saved: opts.output, bytes: content.length });
            }
          } else {
            process.stdout.write(content);
          }
        },
      );

      const send = subcommand(email, "send");
      makeRepeatable(send, [
        "--cc <address>",
        "--bcc <address>",
        "--attach <path>",
      ]);
      send.action(
        async (
          to: string[],
          opts: ContentOptions & {
            subject?: string;
            cc: string[];
            bcc: string[];
            replyTo?: string;
          },
          cmd: Command,
        ) => {
          const content = readContent(opts);
          if (!content) {
            return;
          }
          await deliver(cmd, "email_send", `✓ Sent to ${to.join(", ")}`, {
            to,
            ...content,
            ...(opts.subject ? { subject: opts.subject } : {}),
            ...(opts.cc.length > 0 ? { cc: opts.cc } : {}),
            ...(opts.bcc.length > 0 ? { bcc: opts.bcc } : {}),
            ...(opts.replyTo ? { reply_to: opts.replyTo } : {}),
          });
        },
      );

      const reply = subcommand(email, "reply");
      makeRepeatable(reply, ["--attach <path>"]);
      reply.action(
        async (messageId: string, opts: ContentOptions, cmd: Command) => {
          const content = readContent(opts);
          if (!content) {
            return;
          }
          await deliver(cmd, "email_reply", "✓ Replied", {
            message_id: messageId,
            ...content,
          });
        },
      );

      subcommand(email, "attachment").action(
        async (
          messageId: string,
          attachmentId: string | undefined,
          opts: {
            all?: boolean;
            output?: string;
            list?: boolean;
          },
          cmd: Command,
        ) => {
          if (opts.list) {
            // List mode — show attachment metadata without downloading
            const r = await cliIpcCall<{ results: AttachmentMeta[] }>(
              "email_attachment_list",
              { queryParams: { messageId } },
            );
            if (!r.ok) {
              return handleEmailIpcError(
                { ok: false, error: r.error, statusCode: r.statusCode },
                cmd,
              );
            }
            const data = r.result!;
            if (shouldOutputJson(cmd)) {
              writeOutput(cmd, data);
            } else {
              const attachments = data.results ?? [];
              if (attachments.length === 0) {
                log.info("No attachments for this message.");
              } else {
                for (const att of attachments) {
                  log.info(
                    `  ${att.id}  ${att.filename}  (${att.content_type}, ${formatBytes(att.size_bytes)})`,
                  );
                }
                log.info(`\n${attachments.length} attachment(s)`);
              }
            }
            return;
          }

          if (!opts.all && !attachmentId) {
            log.error(
              "Specify an attachment ID, or use --all to download all. Use --list to see available.",
            );
            process.exitCode = 1;
            return;
          }

          // Ensure output directory exists and download attachment(s)
          const outDir = opts.output ?? ".";
          try {
            mkdirSync(outDir, { recursive: true });
          } catch (err) {
            log.error(
              `Failed to create output directory ${outDir}: ${err instanceof Error ? err.message : String(err)}`,
            );
            process.exitCode = 1;
            return;
          }

          try {
            if (opts.all) {
              // Download all attachments — list first to get filenames
              const listR = await cliIpcCall<{ results: AttachmentMeta[] }>(
                "email_attachment_list",
                { queryParams: { messageId } },
              );
              if (!listR.ok) {
                return handleEmailIpcError(
                  {
                    ok: false,
                    error: listR.error,
                    statusCode: listR.statusCode,
                  },
                  cmd,
                );
              }
              const attachments = listR.result!.results ?? [];
              if (attachments.length === 0) {
                log.error("No attachments for this message.");
                process.exitCode = 1;
                return;
              }

              const downloaded: { filename: string; size_bytes: number }[] = [];
              for (const att of attachments) {
                const dest = join(outDir, safeFilename(att.filename));
                await streamDownloadAttachment(att.id, messageId, dest);
                downloaded.push({
                  filename: att.filename,
                  size_bytes: att.size_bytes,
                });
              }

              if (shouldOutputJson(cmd)) {
                writeOutput(cmd, {
                  downloaded: downloaded.length,
                  directory: outDir,
                  files: downloaded,
                });
              } else {
                log.info(
                  `✓ Downloaded ${downloaded.length} attachment(s) to ${outDir}`,
                );
                for (const f of downloaded) {
                  log.info(`  - ${f.filename} (${formatBytes(f.size_bytes)})`);
                }
              }
            } else {
              // Download single attachment — look up metadata from the list first
              const listR = await cliIpcCall<{ results: AttachmentMeta[] }>(
                "email_attachment_list",
                { queryParams: { messageId } },
              );
              if (!listR.ok) {
                return handleEmailIpcError(
                  {
                    ok: false,
                    error: listR.error,
                    statusCode: listR.statusCode,
                  },
                  cmd,
                );
              }
              const meta = (listR.result!.results ?? []).find(
                (a) => a.id === attachmentId,
              );
              if (!meta) {
                log.error(`Attachment not found: ${attachmentId}`);
                process.exitCode = 2;
                return;
              }
              const dest = join(outDir, safeFilename(meta.filename));
              await streamDownloadAttachment(attachmentId!, messageId, dest);

              if (shouldOutputJson(cmd)) {
                writeOutput(cmd, {
                  filename: meta.filename,
                  size_bytes: meta.size_bytes,
                  saved: dest,
                });
              } else {
                log.info(
                  `✓ Downloaded ${meta.filename} (${formatBytes(meta.size_bytes)})`,
                );
              }
            }
          } catch (err) {
            log.error(
              `Failed to download attachment: ${err instanceof Error ? err.message : String(err)}`,
            );
            process.exitCode = 1;
            return;
          }
        },
      );
    },
  });
}

interface AttachmentMeta {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
}

/** The options `send` and `reply` share: what the email says. */
interface ContentOptions {
  body?: string;
  file?: string;
  html?: string;
  attach: string[];
}

/**
 * Let options be given more than once. `CliOptionHelp` only expresses scalar
 * defaults and no parse functions, so this is attached to the options the help
 * module declares.
 */
function makeRepeatable(command: Command, optionFlags: string[]): void {
  const collect = (val: string, prev: string[]) => [...prev, val];
  for (const flags of optionFlags) {
    const option = command.options.find((o) => o.flags === flags);
    if (!option) {
      throw new Error(
        `Option "${flags}" not found on "email ${command.name()}". Is it declared in email.help.ts?`,
      );
    }
    option.argParser(collect).default([] as string[]);
    command.setOptionValueWithSource(option.attributeName(), [], "default");
  }
}

/**
 * The email's text, HTML and files from the command's options. Reports the
 * problem and returns undefined when something is missing or unreadable.
 */
function readContent(opts: ContentOptions):
  | {
      text: string;
      html?: string;
      attachments?: {
        filename: string;
        content_type: string;
        content: string;
      }[];
    }
  | undefined {
  let reading = "";
  try {
    // --body, then --file, then stdin.
    let text = opts.body;
    if (!text && opts.file) {
      reading = `--file ${opts.file}`;
      text = readFileSync(opts.file, "utf-8");
    }
    if (!text && !process.stdin.isTTY) {
      reading = "body from stdin";
      text = readStdinSync();
    }
    if (!text) {
      log.error(
        "Email body is required. Use --body, --file, or pipe via stdin.",
      );
      process.exitCode = 1;
      return undefined;
    }

    let html: string | undefined;
    if (opts.html) {
      reading = `--html ${opts.html}`;
      html = readFileSync(opts.html, "utf-8");
    }

    const attachments = opts.attach.map((path) => {
      reading = `--attach ${path}`;
      return {
        filename: basename(path),
        content_type: guessMimeType(path),
        content: readFileSync(path).toString("base64"),
      };
    });

    return {
      text,
      ...(html ? { html } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  } catch (err) {
    log.error(
      `Failed to read ${reading}: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exitCode = 1;
    return undefined;
  }
}

/**
 * Longer than the assistant can spend on one email, lookups included. Giving
 * up sooner would report a failure for an email that still goes out.
 */
const DELIVER_TIMEOUT_MS = 2 * 60_000;

async function deliver(
  cmd: Command,
  operation: "email_send" | "email_reply",
  done: string,
  body: Record<string, unknown>,
): Promise<void> {
  const r = await cliIpcCall<{ message_id: string }>(
    operation,
    { body },
    { timeoutMs: DELIVER_TIMEOUT_MS },
  );
  if (!r.ok) {
    return handleEmailIpcError(
      { ok: false, error: r.error, statusCode: r.statusCode },
      cmd,
    );
  }
  if (shouldOutputJson(cmd)) {
    writeOutput(cmd, r.result);
  } else {
    log.info(`${done} (message id: ${r.result!.message_id})`);
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function safeFilename(name: string): string {
  // Strip path separators and null bytes — keep the basename only
  return basename(name).replace(/[\x00/\\]/g, "_") || "attachment";
}

async function streamDownloadAttachment(
  attachmentId: string,
  messageId: string,
  dest: string,
): Promise<void> {
  const r = await cliIpcCallStream("email_attachment_get", {
    queryParams: { messageId, attachmentId },
  });
  if (!r.ok) {
    throw new Error(r.error ?? "Stream failed");
  }

  const fileStream = createWriteStream(dest);
  const reader = r.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      await new Promise<void>((resolve, reject) =>
        fileStream.write(value, (err) => (err ? reject(err) : resolve())),
      );
    }
    await new Promise<void>((resolve, reject) =>
      fileStream.close((err) => (err ? reject(err) : resolve())),
    );
  } catch (err) {
    r.abort();
    fileStream.destroy();
    throw err;
  }
}
