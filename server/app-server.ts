import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { z } from "zod";

const REQUEST_TIMEOUT_MS = 18_000;
const STOP_GRACE_MS = 1_000;

const replySchema = z.object({
  id: z.number(),
  error: z.object({ code: z.number() }).optional(),
  result: z.unknown().optional(),
});

export type CodexCall = (method: string, params?: object | null) => Promise<unknown>;

export class CodexRpcError extends Error {
  constructor(readonly code: number) {
    super(code === -32601
      ? "当前 Codex CLI 不支持此操作，请更新该主机上的 Codex。"
      : "Codex 拒绝了请求。请检查此主机上的登录和订阅状态。");
  }
}

const providerSchema = z.object({
  enabled: z.boolean().optional(),
  command: z.array(z.string().min(1)).min(1).optional(),
  env: z.record(z.string(), z.string()).optional(),
});

async function codexLaunch(paseo: PluginHandlerContext["paseo"]) {
  const { config } = await paseo.config.get();
  const provider = providerSchema.optional().safeParse(config.providers.codex);
  if (!provider.success) throw new Error("Paseo 的 Codex 启动配置无效。");
  if (provider.data?.enabled === false) throw new Error("Paseo 已禁用 Codex。");

  // Provider 的 command 是命令前缀。只有未配置时才使用默认 CLI。
  const [command, ...args] = provider.data?.command ?? ["codex"];
  const env = { ...process.env, ...config.envOverrides, ...provider.data?.env };
  for (const key of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CLAUDE_AGENT_SDK_VERSION"]) {
    delete env[key];
  }
  return { command, args: [...args, "app-server"], env };
}

function openTransport(
  launch: Awaited<ReturnType<typeof codexLaunch>>,
  receive: (line: string) => void,
  stop: (error: Error) => void,
) {
  const child = spawn(launch.command, launch.args, {
    env: launch.env,
    cwd: homedir(),
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  child.on("error", (error: NodeJS.ErrnoException) => stop(new Error(error.code === "ENOENT"
    ? "找不到 Paseo 配置的 Codex 启动程序。"
    : "无法启动 Codex CLI。")));
  child.on("exit", () => stop(new Error("Codex app-server 已结束。")));
  child.stdin.on("error", () => stop(new Error("无法与 Codex app-server 通信。")));
  child.stdout.on("error", () => stop(new Error("无法读取 Codex app-server 的响应。")));
  lines.on("line", receive);
  return {
    send(message: string) {
      child.stdin.write(message + "\n");
    },
    close() {
      lines.close();
      child.stdin.end();
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const kill = setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
        child.once("exit", () => clearTimeout(kill));
        child.kill();
      }
    },
  };
}

export async function withCodex<T>(
  paseo: PluginHandlerContext["paseo"],
  signal: AbortSignal,
  action: (call: CodexCall) => Promise<T>,
): Promise<T> {
  if (signal.aborted) throw new Error("插件已停止。");
  const launch = await codexLaunch(paseo);
  if (signal.aborted) throw new Error("插件已停止。");
  let nextId = 0;
  let stopped: Error | undefined;
  let pending: { id: number; resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined;

  function stop(error: Error) {
    stopped ??= error;
    pending?.reject(stopped);
    pending = undefined;
  }

  function abort() {
    stop(new Error("插件已停止。"));
  }

  function onTimeout() {
    stop(new Error("Codex 未及时返回。请刷新后确认额度和卡数。"));
  }

  const transport = openTransport(launch, (line) => {
    let message: unknown;
    try { message = JSON.parse(line); } catch { return; }
    const parsed = replySchema.safeParse(message);
    if (!parsed.success || !pending || parsed.data.id !== pending.id) return;
    const reply = pending;
    pending = undefined;
    if (parsed.data.error) reply.reject(new CodexRpcError(parsed.data.error.code));
    else reply.resolve(parsed.data.result);
  }, stop);
  signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(onTimeout, REQUEST_TIMEOUT_MS);

  const call: CodexCall = (method, params) => new Promise((resolve, reject) => {
    if (stopped) { reject(stopped); return; }
    const id = ++nextId;
    pending = { id, resolve, reject };
    transport.send(JSON.stringify({ id, method, params }));
  });

  try {
    await call("initialize", {
      clientInfo: { name: "paseo_codex_subscription", title: "Paseo Codex Subscription", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    if (stopped) throw stopped;
    transport.send('{"method":"initialized"}');
    return await action(call);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    transport.close();
  }
}
