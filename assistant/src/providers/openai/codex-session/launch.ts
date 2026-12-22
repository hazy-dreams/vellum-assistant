import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { hash } from "../../../agent/session-anchor.js";
import { getConfig } from "../../../config/loader.js";
import { getDataDir } from "../../../util/platform.js";

/** Codex's own copy inside the ChatGPT Mac app. */
const CHATGPT_APP_CODEX =
  "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";

/** Environment variable Codex reads its loopback token from. */
export const RELAY_TOKEN_ENV = "VELLUM_RELAY_TOKEN";

/** The configured Codex executable, else `codex` on PATH, else the ChatGPT app's. */
export function resolveCodexExecutable(): string | null {
  return (
    getConfig().llm.codex?.executablePath ??
    Bun.which("codex") ??
    (process.platform === "darwin" && existsSync(CHATGPT_APP_CODEX)
      ? CHATGPT_APP_CODEX
      : null)
  );
}

/** Keeps Vellum's Codex sessions apart from the person's own Codex setup. */
export function codexHome(): string {
  return join(getDataDir(), "codex");
}

/** Where Codex records its sessions. */
export function codexSessionsDir(): string {
  return join(codexHome(), "sessions");
}

const MODEL_REPLY_TIMEOUT_MS = 24 * 60 * 60 * 1000;

const DISABLED_FEATURES = [
  "apps",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "code_mode_host",
  "computer_use",
  "goals",
  "guardian_approval",
  "hooks",
  "image_generation",
  "in_app_browser",
  "local_thread_store_compression",
  "multi_agent",
  "plugin_sharing",
  "plugins",
  "remote_plugin",
  "shell_snapshot",
  "shell_tool",
  "skill_mcp_dependency_install",
  "skill_search",
  "sleep_tool",
  "tool_suggest",
  "unified_exec",
  "view_image",
  "workspace_dependencies",
  "worktrees",
];

/** Turns off everything Codex would add on top of what Vellum sends it. */
const CONFIG = `web_search = "disabled"
include_environment_context = false
include_permissions_instructions = false
include_apps_instructions = false
include_collaboration_mode_instructions = false
project_doc_max_bytes = 0
check_for_update_on_startup = false
cli_auth_credentials_store = "ephemeral"

[analytics]
enabled = false

[agents]
interrupt_message = false

[skills]
include_instructions = false

[skills.bundled]
enabled = false

[tools.update_plan]
enabled = false

[tools.experimental_request_user_input]
enabled = false

[features]
${DISABLED_FEATURES.map((feature) => `${feature} = false`).join("\n")}
`;

function writeIfChanged(path: string, content: string): void {
  if (existsSync(path) && readFileSync(path, "utf8") === content) {
    return;
  }
  const temporaryPath = `${path}.${crypto.randomUUID()}.tmp`;
  writeFileSync(temporaryPath, content, { mode: 0o600 });
  renameSync(temporaryPath, path);
}

/**
 * Describes the model to Codex in place of its built-in catalog, which adds
 * Codex's own prompt, shell and output limits. Codex compacts once a session
 * reaches 90% of `contextWindow`.
 */
function modelCatalog(model: string, contextWindow: number): string {
  return JSON.stringify({
    models: [
      {
        slug: model,
        display_name: model,
        description: null,
        base_instructions: "",
        context_window: contextWindow,
        supported_reasoning_levels: [],
        supports_reasoning_summaries: true,
        supports_parallel_tool_calls: true,
        supports_image_detail_original: true,
        input_modalities: ["text", "image"],
        truncation_policy: { mode: "bytes", limit: 100_000_000 },
        shell_type: "disabled",
        apply_patch_tool_type: null,
        experimental_supported_tools: [],
        include_apps_usage_instructions: false,
        support_verbosity: false,
        default_verbosity: null,
        visibility: "list",
        supported_in_api: true,
        priority: 0,
        availability_nux: null,
        upgrade: null,
      },
    ],
  });
}

/**
 * Arguments for a Codex app server that sends its model requests to
 * `relayUrl`. Naming the provider "OpenAI" is what makes Codex use OpenAI's
 * own compaction.
 */
export function prepareCodexLaunch(options: {
  model: string;
  contextWindow: number;
  relayUrl: string;
}): string[] {
  const home = codexHome();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeIfChanged(join(home, "config.toml"), CONFIG);
  const catalog = modelCatalog(options.model, options.contextWindow);
  const catalogPath = join(home, `models-${hash(catalog).slice(0, 12)}.json`);
  writeIfChanged(catalogPath, catalog);
  const settings = {
    model_catalog_json: catalogPath,
    model_provider: "vellum",
    "model_providers.vellum.name": "OpenAI",
    "model_providers.vellum.base_url": options.relayUrl,
    "model_providers.vellum.wire_api": "responses",
    "model_providers.vellum.env_key": RELAY_TOKEN_ENV,
    "model_providers.vellum.supports_websockets": false,
    "model_providers.vellum.request_max_retries": 0,
    "model_providers.vellum.stream_max_retries": 0,
    // Replies arrive whole, so Codex hears nothing while the model works.
    "model_providers.vellum.stream_idle_timeout_ms": MODEL_REPLY_TIMEOUT_MS,
  };
  return [
    "app-server",
    ...Object.entries(settings).flatMap(([key, value]) => [
      "-c",
      `${key}=${JSON.stringify(value)}`,
    ]),
  ];
}
