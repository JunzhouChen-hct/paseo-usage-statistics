import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import { fields, usageScanner, type UsageRecord } from "./usage-records";
import { mergeClaude, parseClaude, parsePi, transcriptScanner, type UsageScanner } from "./usage-transcripts";
import { openCodeDatabases, openCodeLegacy } from "./opencode-usage";

export interface UsageSource {
  folders(env: Record<string, unknown>): string[];
  accepts(name: string): boolean;
  scanner(path: string): UsageScanner;
  transcriptFolder?(root: string): string;
  readDatabases?: typeof openCodeDatabases;
  fileSessionId?(name: string): string;
  merge?(first: UsageRecord, next: UsageRecord): UsageRecord;
}

function homePath(path: unknown, fallback: string) {
  const value = typeof path === "string" ? path.trim() : "";
  if (value === "~") return homedir();
  if (value?.startsWith("~/") || value?.startsWith("~\\")) return join(homedir(), value.slice(2));
  return value && isAbsolute(value) ? normalize(value) : fallback;
}

const jsonl = (name: string) => name.endsWith(".jsonl");
const CODEX_SESSION_ID = /([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/i;
const HISTORY_PATH_KEYS = new Set([
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "PI_CODING_AGENT_DIR",
  "PI_CODING_AGENT_SESSION_DIR",
  "XDG_DATA_HOME",
]);

function historyPathOverrides(env: Record<string, unknown>) {
  return Object.fromEntries(Object.keys(env)
    .filter((key) => HISTORY_PATH_KEYS.has(key))
    .map((key) => [key, env[key]]));
}

const sources = new Map<string, UsageSource>([
  ["codex", {
    folders(env) {
      const root = homePath(env.CODEX_HOME, join(homedir(), ".codex"));
      return [join(root, "sessions"), join(root, "archived_sessions")];
    },
    accepts: (name) => name.startsWith("rollout-") && jsonl(name),
    scanner: usageScanner,
    fileSessionId: (name) => CODEX_SESSION_ID.exec(name)?.[1]?.toLowerCase() ?? name,
  }],
  ["claude", {
    folders: (env) => [join(homePath(env.CLAUDE_CONFIG_DIR, join(homedir(), ".claude")), "projects")],
    accepts: jsonl,
    scanner: () => transcriptScanner(parseClaude),
    merge: mergeClaude,
  }],
  ["pi", {
    folders(env) {
      const root = homePath(env.PI_CODING_AGENT_DIR, join(homedir(), ".pi", "agent"));
      return [homePath(env.PI_CODING_AGENT_SESSION_DIR, join(root, "sessions"))];
    },
    accepts: jsonl,
    scanner: () => transcriptScanner(parsePi),
  }],
  ["opencode", {
    folders: (env) => [join(homePath(env.XDG_DATA_HOME, join(homedir(), ".local", "share")), "opencode")],
    accepts: (name) => name.endsWith(".json"),
    scanner: openCodeLegacy,
    transcriptFolder: (root) => join(root, "storage", "message"),
    readDatabases: openCodeDatabases,
  }],
]);

export function hasTranscriptSource(provider: string) {
  return sources.has(provider);
}

export async function enabledUsageSources(paseo: PluginHandlerContext["paseo"]) {
  const [snapshot, { config }] = await Promise.all([paseo.providers.snapshot(), paseo.config.get()]);
  const processPaths = historyPathOverrides(process.env);
  const globalPaths = historyPathOverrides(config.envOverrides ?? {});
  return Promise.all(snapshot.entries
    .filter(({ enabled, provider }) => enabled && config.providers[provider]?.enabled !== false)
    .map(async ({ provider: id, label }) => {
      const source = sources.get(id);
      const settings = fields(config.providers[id]);
      const env = { ...processPaths, ...globalPaths, ...historyPathOverrides(fields(settings.env)) };
      const catalog = await paseo.providers.listModels(id).catch(() => null);
      return {
        info: { id, label: label || id, supported: !!source },
        source,
        models: catalog?.models ?? [],
        folders: new Set([...(source?.folders(process.env) ?? []), ...(source?.folders(env) ?? [])]),
      };
    }));
}
