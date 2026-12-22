import { z } from "zod";

import { APP_VERSION } from "../../../version.js";
import { codexHome, RELAY_TOKEN_ENV } from "./launch.js";

const EXIT_GRACE_MS = 2_000;
const STDERR_TAIL_CHARS = 2_000;

const MessageSchema = z.object({
  id: z.number().optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
});

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

export interface CodexAppServerOptions {
  executable: string;
  args: string[];
  relayToken: string;
  onNotification: (method: string, params: unknown) => void;
}

/** One `codex app-server` process, spoken to over its JSON-RPC stdio protocol. */
export class CodexAppServer {
  private readonly process;
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private stderrTail = "";
  /** Resolves once the process has exited and its output is drained. */
  readonly exited: Promise<void>;

  private constructor(private readonly options: CodexAppServerOptions) {
    const home = codexHome();
    this.process = Bun.spawn([options.executable, ...options.args], {
      cwd: home,
      env: {
        HOME: home,
        CODEX_HOME: home,
        PATH: process.env.PATH,
        [RELAY_TOKEN_ENV]: options.relayToken,
        // Windows processes cannot start without these.
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    this.exited = this.run();
  }

  static async start(options: CodexAppServerOptions): Promise<CodexAppServer> {
    const server = new CodexAppServer(options);
    try {
      await server.request(
        "initialize",
        {
          clientInfo: { name: "vellum", title: "Vellum", version: APP_VERSION },
          capabilities: { experimentalApi: true },
        },
        z.unknown(),
      );
    } catch (error) {
      server.kill();
      await server.exited;
      throw error;
    }
    server.send({ method: "initialized" });
    return server;
  }

  async request<T>(
    method: string,
    params: Record<string, unknown>,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const id = this.nextId++;
    const result = await new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
    const parsed = schema.safeParse(result);
    if (!parsed.success) {
      throw new Error(`Codex sent an unexpected ${method} result`, {
        cause: parsed.error,
      });
    }
    return parsed.data;
  }

  /** Lets Codex finish writing its session, then ends the process. */
  async close(): Promise<void> {
    try {
      await this.process.stdin.end();
    } catch {
      // The process is already gone.
    }
    const timer = setTimeout(() => this.kill(), EXIT_GRACE_MS);
    await this.exited;
    clearTimeout(timer);
  }

  kill(): void {
    this.process.kill("SIGKILL");
  }

  private send(message: Record<string, unknown>): void {
    try {
      this.process.stdin.write(`${JSON.stringify(message)}\n`);
      this.process.stdin.flush();
    } catch {
      // `exited` rejects every pending request.
    }
  }

  private async run(): Promise<void> {
    const readStderr = (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of this.process.stderr) {
        this.stderrTail = (
          this.stderrTail + decoder.decode(chunk, { stream: true })
        ).slice(-STDERR_TAIL_CHARS);
      }
    })().catch(() => {});
    try {
      const decoder = new TextDecoder();
      let buffered = "";
      for await (const chunk of this.process.stdout) {
        const lines = (
          buffered + decoder.decode(chunk, { stream: true })
        ).split("\n");
        buffered = lines.pop()!;
        for (const line of lines) {
          this.receive(line);
        }
      }
    } catch {
      this.kill();
    }
    await readStderr;
    const code = await this.process.exited;
    const detail = this.stderrTail.trim();
    const error = new Error(
      `Codex exited with code ${code}${detail ? `: ${detail}` : ""}`,
    );
    for (const { reject } of this.pending.values()) {
      reject(error);
    }
    this.pending.clear();
    this.options.onNotification("exited", { message: error.message });
  }

  private receive(line: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return;
    }
    const parsed = MessageSchema.safeParse(raw);
    if (!parsed.success) {
      return;
    }
    const { id, method, params, result, error } = parsed.data;
    if (method !== undefined) {
      if (id === undefined) {
        this.options.onNotification(method, params);
      } else {
        // Every approval and prompt is Vellum's to raise, so none come here.
        this.send({ id, error: { code: -32601, message: "Not supported" } });
      }
      return;
    }
    const request = id === undefined ? undefined : this.pending.get(id);
    if (!request) {
      return;
    }
    this.pending.delete(id!);
    if (error) {
      request.reject(new Error(error.message));
    } else {
      request.resolve(result);
    }
  }
}
