import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import { Glob } from "bun";

/**
 * One-line architecture rules that a source scan can check. Comments and
 * type-only imports are stripped before matching.
 *
 * `allow` lists the owners of each operation. An entry that stops matching
 * fails the test, so the lists can only shrink unless someone edits them.
 * `bad` is a sample that must match, which proves the pattern can fail.
 */

const REPO_ROOT = join(import.meta.dir, "../../..");

interface BoundaryRule {
  id: string;
  files: string[];
  pattern: RegExp;
  allow?: string[];
  bad: string;
  why: string;
}

const ASSISTANT = ["assistant/src/**/*.ts"];

const RULES: BoundaryRule[] = [
  {
    id: "llm-sdk",
    files: ASSISTANT,
    pattern:
      /(?:from|import\s*\(?)\s*["'](?:openai|@google\/genai|@anthropic-ai\/sdk)(?:\/[^"']*)?["']/,
    allow: [
      "assistant/src/providers/**",
      "assistant/src/config/bundled-skills/media-processing/services/gemini-map.ts",
      "assistant/src/config/bundled-skills/media-processing/services/gemini-video.ts",
      "assistant/src/media/gemini-image-service.ts",
      "assistant/src/media/openai-image-service.ts",
      "assistant/src/persistence/embeddings/embedding-openai.ts",
    ],
    bad: 'import OpenAI from "openai";',
    why: "Every LLM call goes through getConfiguredProvider(callSite), never a provider SDK.",
  },
  {
    id: "channel-no-enqueue",
    files: [
      "assistant/src/runtime/routes/inbound-stages/**/*.ts",
      "assistant/src/runtime/routes/inbound-message-handler.ts",
      "assistant/src/runtime/channel-retry-sweep.ts",
    ],
    pattern: /\benqueueMessage\s*\(/,
    bad: "conversation.enqueueMessage({ content });",
    why: "The queue drain cannot deliver to a channel, so the reply is lost. Use withChannelTurnAdmission.",
  },
  {
    id: "queue-clear-site",
    files: ASSISTANT,
    pattern: /\bqueue\.clear\s*\(/,
    allow: ["assistant/src/daemon/conversation-lifecycle.ts"],
    bad: "conversation.queue.clear();",
    why: "Clearing the queue without a terminal event per row loses messages. Use discardQueueOnAbort.",
  },
  {
    id: "send-ingress-callers",
    files: ["assistant/src/runtime/routes/**/*.ts"],
    pattern: /\b(?:processMessage|enqueueMessage)\s*\(/,
    allow: [
      "assistant/src/runtime/routes/conversation-routes.ts",
      "assistant/src/runtime/routes/inbound-stages/background-dispatch.ts",
      "assistant/src/runtime/routes/schedule-routes.ts",
    ],
    bad: "await processMessage(conversationId, content);",
    why: "User messages enter through POST /v1/messages only. Do not add another send endpoint.",
  },
  {
    id: "provider-send-imports",
    files: ASSISTANT,
    pattern:
      /import\s*\{[^}]*\bsend(?:Slack|Telegram|WhatsApp|Discord|Linq)\w*[^}]*\}\s*from/,
    allow: [
      "assistant/src/messaging/providers/**",
      "assistant/src/notifications/adapters/**",
      "assistant/src/runtime/routes/conversation-cli-routes.ts",
      "assistant/src/runtime/routes/inbound-stages/bootstrap-intercept.ts",
      "assistant/src/runtime/verification-outbound-actions.ts",
    ],
    bad: 'import { sendSlackReply } from "../messaging/providers/slack/send.js";',
    why: "A direct provider send is never recorded in the conversation. Use sendChannelText.",
  },
  {
    id: "channel-permalink-home",
    files: ASSISTANT,
    pattern: /\/archives\/|\bt\.me\/c\/|discord\.com\/channels/,
    allow: ["assistant/src/messaging/providers/**"],
    bad: "const url = `https://t.me/c/${chat}/${message}`;",
    why: "Build channel permalinks only in messaging/providers/<channel>/.",
  },
  {
    id: "notification-event-emitters",
    files: ASSISTANT,
    pattern: /["']notification_(?:intent|conversation_created)["']/,
    allow: [
      "assistant/src/api/events/notification-conversation-created.ts",
      "assistant/src/api/events/notification-intent.ts",
      "assistant/src/notifications/adapters/macos.ts",
      "assistant/src/notifications/emit-signal.ts",
    ],
    bad: 'broadcast({ type: "notification_intent", title });',
    why: "Broadcasting directly skips dedup and audit. Use emitNotificationSignal().",
  },
  {
    id: "guardian-delivery-sink",
    files: ASSISTANT,
    pattern: /\bcreateGuardianRequestDelivery\b/,
    allow: [
      "assistant/src/channels/gateway-guardian-requests.ts",
      "assistant/src/notifications/guardian-delivery-recorder.ts",
    ],
    bad: "await createGuardianRequestDelivery(delivery);",
    why: "A card recorded elsewhere cannot be withdrawn later. Use guardian-delivery-recorder.ts.",
  },
  {
    id: "guardian-decision-path",
    files: ASSISTANT,
    pattern: /\b(?:decideGuardianRequest|mintGrantFromDecision)\s*\(/,
    allow: [
      "assistant/src/approvals/approval-primitive.ts",
      "assistant/src/approvals/guardian-decision-primitive.ts",
      "assistant/src/approvals/guardian-request-status-sync.ts",
      "assistant/src/channels/gateway-guardian-requests.ts",
    ],
    bad: "await decideGuardianRequest(request);",
    why: "Every guardian decision goes through applyGuardianDecision(), which checks the principal.",
  },
  {
    id: "hooks-no-result-parse",
    files: ["assistant/src/daemon/tool-side-effects.ts"],
    pattern: /\bJSON\.parse\s*\(/,
    bad: "const parsed = JSON.parse(result.content);",
    why: "Pass executor state through a typed side channel, not the tool's result text.",
  },
  {
    id: "assistant-package-boundary",
    files: ASSISTANT,
    pattern: /(?:from|import\s*\(?)\s*["'](?:\.\.\/)+(?:gateway|meta)\//,
    bad: 'import { x } from "../../gateway/src/x.js";',
    why: "assistant/ never imports gateway/ or meta/. Shared code goes in packages/.",
  },
  {
    id: "gateway-package-boundary",
    files: ["gateway/src/**/*.ts"],
    pattern: /(?:from|import\s*\(?)\s*["'](?:\.\.\/)+(?:assistant|meta)\//,
    bad: 'import { x } from "../../assistant/src/x.js";',
    why: "gateway/ never imports assistant/ or meta/. Shared code goes in packages/.",
  },
  {
    id: "workspace-migration-imports",
    files: ["assistant/src/workspace/migrations/[0-9]*.ts"],
    pattern:
      /(?:from|import\s*\(?)\s*["'](?!\.\/(?:types|utils)\.js["']|\.\.\/\.\.\/util\/logger\.js["']|node:|bun:|bun["'])[^"']+["']/,
    allow: [
      "assistant/src/workspace/migrations/006-services-config.ts",
      "assistant/src/workspace/migrations/007-web-search-provider-rename.ts",
      "assistant/src/workspace/migrations/009-backfill-conversation-disk-view.ts",
      "assistant/src/workspace/migrations/013-repair-conversation-disk-view.ts",
      "assistant/src/workspace/migrations/018-rekey-compound-credential-keys.ts",
      "assistant/src/workspace/migrations/028-recover-conversations-from-disk-view.ts",
      "assistant/src/workspace/migrations/096-reduce-quality-profile-effort.ts",
    ],
    bad: 'import { loadConfig } from "../../config/loader.js";',
    why: "A live helper changes old migrations later. Copy it into the migration instead.",
  },
];

const transpiler = new Bun.Transpiler({ loader: "ts" });

function isTestFile(path: string): boolean {
  return (
    path.includes("/__tests__/") ||
    path.includes("/node_modules/") ||
    /\.(?:test|spec|d)\.ts$/.test(path)
  );
}

function scan(rule: BoundaryRule): { scanned: number; hits: string[] } {
  const hits = new Set<string>();
  let scanned = 0;
  for (const glob of rule.files) {
    for (const path of new Glob(glob).scanSync({ cwd: REPO_ROOT })) {
      if (isTestFile(path)) {
        continue;
      }
      scanned++;
      const source = readFileSync(join(REPO_ROOT, path), "utf-8");
      if (
        rule.pattern.test(source) &&
        rule.pattern.test(transpiler.transformSync(source))
      ) {
        hits.add(path);
      }
    }
  }
  return { scanned, hits: [...hits].sort() };
}

describe("source boundary guard", () => {
  for (const rule of RULES) {
    test(rule.id, () => {
      expect(rule.pattern.test(rule.bad)).toBe(true);

      const { scanned, hits } = scan(rule);
      expect(scanned).toBeGreaterThan(0);

      const allow = (rule.allow ?? []).map((entry) => ({
        entry,
        glob: new Glob(entry),
      }));
      const violations = hits.filter(
        (path) => !allow.some(({ glob }) => glob.match(path)),
      );
      expect(violations, rule.why).toEqual([]);

      const unused = allow
        .filter(({ glob }) => !hits.some((path) => glob.match(path)))
        .map(({ entry }) => entry);
      expect(unused, "Remove allowlist entries that no longer match").toEqual(
        [],
      );
    });
  }
});
