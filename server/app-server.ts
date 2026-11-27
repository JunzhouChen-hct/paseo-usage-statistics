import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readlink, realpath } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import WebSocket from "ws";
import { z } from "zod";

const REQUEST_TIMEOUT_MS = 18_000;
const SOCKET_INIT_TIMEOUT_MS = 1_500;
const STOP_GRACE_MS = 1_000;

const replySchema = z.object({
  id: z.number(),
  error: z.object({ code: z.number() }).optional(),
  result: z.unknown().optional(),
});

export type CodexCall = (method: string, params?: object | null) => Promise<unknown>;

type OpenTransport = (receive: (line: string) => void, stop: (error: Error) => void) => {
  send(message: string): void;
  close(): void;
};

export class CodexRpcError extends Error {
  constructor(readonly code: number) {
    super(code === -32601
      ? "当前 Codex CLI 不支持此操作，请更新该主机上的 Codex。"
      : "Codex 拒绝了请求。请检查此主机上的登录和订阅状态。");
  }
}

async function localDaemonSocket(): Promise<string | undefined> {
  const uid = process.geteuid?.();
  if (uid === undefined) return;
  try {
    const directory = await realpath(resolve(homedir(), process.env.CODEX_HOME || ".codex", "app-server-control"));
    const directoryStat = await lstat(directory);
    if (!directoryStat.isDirectory() || directoryStat.uid !== uid || (directoryStat.mode & 0o022)) return;

    // 只连接 Codex 守护进程发布的受保护套接字，排除同名的转发端点。
    const alias = join(directory, "app-server-control.sock");
    const target = await readlink(alias);
    const targetDirectory = dirname(target);
    const expectedName = createHash("sha256").update(alias).digest("hex");
    if (!isAbsolute(target) || basename(targetDirectory) !== `codex-daemon-${uid}` || basename(target) !== expectedName) return;

    const [parentStat, socketStat] = await Promise.all([lstat(targetDirectory), lstat(target)]);
    if (parentStat.isDirectory() && parentStat.uid === uid && (parentStat.mode & 0o777) === 0o700
      && socketStat.isSocket() && socketStat.uid === uid) return target;
  } catch {
    return;
  }
}

function socketTransport(path: string): OpenTransport {
  return (receive, stop) => {
    const socket = new WebSocket("ws://localhost/", {
      createConnection: () => createConnection({ path }),
      handshakeTimeout: SOCKET_INIT_TIMEOUT_MS,
      maxPayload: 1024 * 1024,
    });
    function fail() {
      stop(new Error("无法与本机 Codex app-server 通信。"));
    }
    socket.on("message", (data) => receive(data.toString()));
    socket.on("error", fail);
    socket.on("close", fail);
    function send(message: string) {
      socket.send(message, (error) => { if (error) fail(); });
    }
    return {
      send(message) {
        if (socket.readyState === WebSocket.CONNECTING) socket.once("open", () => send(message));
        else send(message);
      },
      close: () => socket.terminate(),
    };
  };
}

const processTransport: OpenTransport = (receive, stop) => {
  const child = spawn("codex", ["app-server", "-c", "analytics.enabled=false", "--disable", "plugins"], {
    cwd: homedir(),
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  child.on("error", (error: NodeJS.ErrnoException) => stop(new Error(error.code === "ENOENT"
    ? "Paseo 主机的 PATH 中找不到 Codex CLI。"
    : "无法启动 Codex CLI。")));
  child.on("exit", () => stop(new Error("Codex app-server 已结束。")));
  child.stdin.on("error", () => stop(new Error("无法与 Codex app-server 通信。")));
  child.stdout.on("error", () => stop(new Error("无法读取 Codex app-server 的响应。")));
  lines.on("line", receive);
  return {
    send(message) {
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
};

async function runCodex<T>(
  signal: AbortSignal,
  openTransport: OpenTransport,
  initTimeout: number,
  action: (call: CodexCall) => Promise<T>,
): Promise<T> {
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

  const transport = openTransport((line) => {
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
  let timeout = setTimeout(onTimeout, initTimeout);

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
    if (initTimeout !== REQUEST_TIMEOUT_MS) {
      clearTimeout(timeout);
      timeout = setTimeout(onTimeout, REQUEST_TIMEOUT_MS);
    }
    return await action(call);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    transport.close();
  }
}

export async function withCodex<T>(signal: AbortSignal, action: (call: CodexCall) => Promise<T>): Promise<T> {
  if (signal.aborted) throw new Error("插件已停止。");
  const path = await localDaemonSocket();
  if (path) {
    let initialized = false;
    try {
      return await runCodex(signal, socketTransport(path), SOCKET_INIT_TIMEOUT_MS, (call) => {
        initialized = true;
        return action(call);
      });
    } catch (error) {
      // 开始执行额度操作后禁止回退重试，以免重复提交兑换。
      if (initialized || signal.aborted) throw error;
    }
  }
  return runCodex(signal, processTransport, REQUEST_TIMEOUT_MS, action);
}
