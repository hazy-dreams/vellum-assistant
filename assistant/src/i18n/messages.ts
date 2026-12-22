/**
 * Daemon message catalog.
 *
 * Keys are the stable identity of a hardcoded constant. English is the
 * source language. Add a key here, then add the same key to every locale
 * catalog. A key present in a translated catalog but missing from English
 * is a test failure.
 *
 * Persist the key when a column holds a system constant. Never persist a
 * translated string, and never treat a stored display string as a key:
 * a user title may be in any language.
 */

import { DEFAULT_LOCALE, type SupportedLocale } from "./locales.js";

export const MESSAGE_KEYS = {
  CHANNEL_FILES_UNDELIVERED: "channel.files.undelivered",
  CONVERSATION_CLEAN_SELF_MANAGED: "conversation.clean.selfManaged",
  CONVERSATION_TITLE_GENERATING: "conversation.title.generating",
  CONVERSATION_TITLE_UNTITLED: "conversation.title.untitled",
  CHATGPT_MODELS_SIGN_IN_REQUIRED: "inference.chatgptModels.signInRequired",
  CHATGPT_MODELS_CREDENTIALS_UNAVAILABLE:
    "inference.chatgptModels.credentialsUnavailable",
  CHATGPT_MODELS_DISCOVERY_FAILED: "inference.chatgptModels.discoveryFailed",
  CHATGPT_MODELS_INVALID_REQUEST: "inference.chatgptModels.invalidRequest",
  AGENT_LOOP_UNPARSEABLE_TOOL_RETRY_STOP: "agentLoop.unparseableToolRetryStop",
  MCP_APPROVAL_RETRY_IN_APP: "mcp.approval.retryInApp",
  PLUGIN_MCP_OAUTH_CREDENTIALS_UNCHECKED:
    "plugin.uninstall.mcp_oauth_credentials_unchecked",
} as const;

export type MessageKey = (typeof MESSAGE_KEYS)[keyof typeof MESSAGE_KEYS];

export const MESSAGE_CATALOGS: Record<
  SupportedLocale,
  Record<MessageKey, string>
> = {
  en: {
    "agentLoop.unparseableToolRetryStop":
      "I stopped after repeated malformed tool calls to keep this conversation from growing indefinitely. Please try again, or switch models if the problem continues.",
    "channel.files.undelivered": "These files could not be delivered:",
    "conversation.clean.selfManaged":
      "Nothing to clean. The model manages its own context in this conversation; use /compact to compact it.",
    "conversation.title.generating": "Generating title...",
    "conversation.title.untitled": "Untitled Conversation",
    "inference.chatgptModels.credentialsUnavailable":
      "ChatGPT sign-in is temporarily unavailable. Try again.",
    "inference.chatgptModels.discoveryFailed":
      "Could not load the ChatGPT model list. Try again.",
    "inference.chatgptModels.invalidRequest":
      "ChatGPT model discovery accepts an optional boolean refresh.",
    "inference.chatgptModels.signInRequired":
      "Sign in to your ChatGPT subscription to list its models.",
    "mcp.approval.retryInApp":
      "This action needs approval and did not run. Ask again in the Vellum app to review the options.",
    "plugin.uninstall.mcp_oauth_credentials_unchecked":
      "Credential storage is unavailable, so historical plugin MCP OAuth credentials could not be checked.",
  },
  es: {
    "agentLoop.unparseableToolRetryStop":
      "Me detuve después de varias llamadas de herramienta con formato incorrecto para evitar que esta conversación creciera indefinidamente. Inténtalo de nuevo o cambia de modelo si el problema continúa.",
    "channel.files.undelivered": "No se pudieron entregar estos archivos:",
    "conversation.clean.selfManaged":
      "No hay nada que limpiar. El modelo gestiona su propio contexto en esta conversación; usa /compact para compactarlo.",
    "conversation.title.generating": "Generando título...",
    "conversation.title.untitled": "Sin título",
    "inference.chatgptModels.credentialsUnavailable":
      "El inicio de sesión de ChatGPT no está disponible temporalmente. Inténtalo de nuevo.",
    "inference.chatgptModels.discoveryFailed":
      "No se pudo cargar la lista de modelos de ChatGPT. Inténtalo de nuevo.",
    "inference.chatgptModels.invalidRequest":
      "La búsqueda de modelos de ChatGPT solo acepta un valor booleano opcional en refresh.",
    "inference.chatgptModels.signInRequired":
      "Inicia sesión en tu suscripción de ChatGPT para ver sus modelos.",
    "mcp.approval.retryInApp":
      "Esta acción requiere aprobación y no se ejecutó. Vuelve a pedirla en la aplicación de Vellum para revisar las opciones.",
    "plugin.uninstall.mcp_oauth_credentials_unchecked":
      "El almacenamiento de credenciales no está disponible, por lo que no se pudieron comprobar las credenciales históricas de OAuth de MCP del plugin.",
  },
  ru: {
    "agentLoop.unparseableToolRetryStop":
      "Выполнение остановлено после нескольких некорректных вызовов инструментов, чтобы этот разговор не рос бесконечно. Попробуйте ещё раз или смените модель, если проблема не исчезнет.",
    "channel.files.undelivered": "Не удалось доставить эти файлы:",
    "conversation.clean.selfManaged":
      "Очищать нечего. Claude сам управляет контекстом в этом разговоре; используйте /compact, чтобы сжать его.",
    "conversation.title.generating": "Создание названия...",
    "conversation.title.untitled": "Без названия",
    "inference.chatgptModels.credentialsUnavailable":
      "Вход в ChatGPT временно недоступен. Попробуйте ещё раз.",
    "inference.chatgptModels.discoveryFailed":
      "Не удалось загрузить список моделей ChatGPT. Попробуйте ещё раз.",
    "inference.chatgptModels.invalidRequest":
      "Поиск моделей ChatGPT принимает только необязательный логический параметр refresh.",
    "inference.chatgptModels.signInRequired":
      "Войдите в подписку ChatGPT, чтобы увидеть список её моделей.",
    "mcp.approval.retryInApp":
      "Это действие требует подтверждения и не было выполнено. Повторите запрос в приложении Vellum, чтобы просмотреть варианты.",
    "plugin.uninstall.mcp_oauth_credentials_unchecked":
      "Хранилище учетных данных недоступно, поэтому не удалось проверить сохраненные учетные данные OAuth MCP плагина.",
  },
  zh: {
    "agentLoop.unparseableToolRetryStop":
      "在工具调用多次格式错误后，我已停止运行，以免此对话无限增长。请重试；如果问题仍然存在，请切换模型。",
    "channel.files.undelivered": "以下文件无法送达：",
    "conversation.clean.selfManaged":
      "没有需要清理的内容。Claude 在此对话中自行管理上下文；使用 /compact 进行压缩。",
    "conversation.title.generating": "标题生成中...",
    "conversation.title.untitled": "无标题",
    "inference.chatgptModels.credentialsUnavailable":
      "ChatGPT 登录暂时不可用。请重试。",
    "inference.chatgptModels.discoveryFailed":
      "无法加载 ChatGPT 模型列表。请重试。",
    "inference.chatgptModels.invalidRequest":
      "ChatGPT 模型发现仅接受可选的布尔值 refresh。",
    "inference.chatgptModels.signInRequired":
      "请登录你的 ChatGPT 订阅以列出其模型。",
    "mcp.approval.retryInApp":
      "此操作需要批准，尚未执行。请在 Vellum 应用中重新提出请求并查看选项。",
    "plugin.uninstall.mcp_oauth_credentials_unchecked":
      "凭据存储不可用，因此无法检查该插件之前的 MCP OAuth 凭据。",
  },
  "zh-TW": {
    "agentLoop.unparseableToolRetryStop":
      "在工具呼叫多次格式錯誤後，我已停止執行，以免此對話無限增長。請重試；如果問題仍然存在，請切換模型。",
    "channel.files.undelivered": "以下檔案無法送達：",
    "conversation.clean.selfManaged":
      "沒有需要清理的內容。Claude 在此對話中自行管理上下文；使用 /compact 進行壓縮。",
    "conversation.title.generating": "標題產生中...",
    "conversation.title.untitled": "未命名",
    "inference.chatgptModels.credentialsUnavailable":
      "ChatGPT 登入暫時無法使用。請重試。",
    "inference.chatgptModels.discoveryFailed":
      "無法載入 ChatGPT 模型清單。請重試。",
    "inference.chatgptModels.invalidRequest":
      "ChatGPT 模型探索僅接受選用的布林值 refresh。",
    "inference.chatgptModels.signInRequired":
      "請登入你的 ChatGPT 訂閱以列出其模型。",
    "mcp.approval.retryInApp":
      "此操作需要核准，尚未執行。請在 Vellum 應用程式中重新提出要求並查看選項。",
    "plugin.uninstall.mcp_oauth_credentials_unchecked":
      "憑證儲存空間無法使用，因此無法檢查此外掛程式先前的 MCP OAuth 憑證。",
  },
};

export function t(
  key: MessageKey,
  locale: SupportedLocale = DEFAULT_LOCALE,
): string {
  return MESSAGE_CATALOGS[locale][key] ?? MESSAGE_CATALOGS[DEFAULT_LOCALE][key];
}

export function isMessageKey(value: string): value is MessageKey {
  return (Object.values(MESSAGE_KEYS) as string[]).includes(value);
}
