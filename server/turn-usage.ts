import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { USAGE_DAYS } from "../shared/usage";
import type { UsageRecord } from "./usage-records";
import { hasTranscriptSource } from "./usage-sources";

type Paseo = PluginHandlerContext["paseo"];
type Timeline = ReturnType<Paseo["agents"]["ref"]>["timeline"];
type TimelineUpdate = Parameters<Parameters<Timeline["subscribe"]>[0]>[0];
type Subscription = ReturnType<Timeline["subscribe"]>;

const DAY_MS = 86_400_000;
const RETENTION_MS = USAGE_DAYS[USAGE_DAYS.length - 1] * DAY_MS;
const dayFilename = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const count = z.number().int().nonnegative();
const cost = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);
const providerId = z.string().min(1).max(160);
const rowSchema = z.object({
  key: z.string().regex(/^[a-f0-9]{64}$/),
  provider: providerId,
  model: z.string().max(200),
  at: count,
  input: count.optional(),
  cached: count.optional(),
  output: count.optional(),
  usd: cost.optional(),
}).strict().refine(({ input, cached, output }) => Number.isSafeInteger(Math.max(input ?? 0, cached ?? 0) + (output ?? 0)));
type TurnRow = z.infer<typeof rowSchema>;

function observedTurn(update: TimelineUpdate, provider: string): TurnRow | undefined {
  const { event, agentId } = update;
  if (event.type !== "turn_completed" || !event.turnId || event.provider !== provider || !event.usage) return;
  const { inputTokens, cachedInputTokens, outputTokens, totalCostUsd } = event.usage;
  const input = count.safeParse(inputTokens).data;
  const cached = count.safeParse(cachedInputTokens).data;
  const output = count.safeParse(outputTokens).data;
  const usd = cost.safeParse(totalCostUsd).data;
  if (!input && !cached && !output && usd === undefined) return;
  const time = "timestamp" in update && typeof update.timestamp === "string" ? Date.parse(update.timestamp) : NaN;
  const at = Number.isFinite(time) ? time : Date.now();
  const model = event.metrics?.find(({ label }) => label.trim().toLowerCase() === "model")?.value.trim().slice(0, 200) ?? "";
  return rowSchema.safeParse({
    key: createHash("sha256").update(JSON.stringify([provider, agentId, event.turnId])).digest("hex"),
    provider, model, at, input, cached, output, usd,
  }).data;
}

function usageRecord(row: TurnRow): UsageRecord {
  // 输入可能包含缓存读取量，两者重叠时按较大值记录。
  const cached = row.cached ?? 0;
  return {
    at: row.at,
    model: row.model,
    speed: "standard",
    reportedUsd: row.usd,
    turn: { hasInputAndOutput: row.input !== undefined && row.output !== undefined },
    usage: { input: Math.max(row.input ?? 0, cached), cached, written: 0, output: row.output ?? 0, reasoning: 0 },
  };
}

function createStore(directory: string) {
  let writes = Promise.resolve();
  let lastPrunedDay = "";

  return {
    append(row: TurnRow) {
      const day = dayOf(row.at);
      writes = writes.then(async () => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        // 换行隔开上一次意外中断可能留下的半条记录。
        await appendFile(join(directory, `${day}.jsonl`), `\n${JSON.stringify(row)}\n`, { mode: 0o600 });
        const today = dayOf(Date.now());
        if (lastPrunedDay === today) return;
        const cutoff = dayOf(Date.now() - RETENTION_MS);
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          if (entry.isFile() && dayFilename.test(entry.name) && entry.name.slice(0, 10) < cutoff) {
            await unlink(join(directory, entry.name)).catch((error) => { if (!missing(error)) throw error; });
          }
        }
        lastPrunedDay = today;
      }).catch(() => { console.warn("无法更新 Paseo 回合用量记录。"); });
    },
    flush: () => writes,
    async read(since: number, signal: AbortSignal) {
      await writes;
      const rows = new Map<string, UsageRecord[]>();
      const seen = new Set<string>();
      let skippedFiles = 0;
      let skippedRecords = 0;
      const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
        if (!missing(error)) skippedFiles++;
        return [];
      });
      const cutoff = dayOf(since);
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isFile() || !dayFilename.test(entry.name) || entry.name.slice(0, 10) < cutoff) continue;
        if (signal.aborted) break;
        const content = await readFile(join(directory, entry.name), { encoding: "utf8", signal }).catch((error) => {
          if (!signal.aborted && !missing(error)) skippedFiles++;
          return "";
        });
        for (const line of content.split("\n")) {
          if (!line) continue;
          let row: TurnRow | undefined;
          try { row = rowSchema.safeParse(JSON.parse(line)).data; } catch { /* 跳过损坏的记录。 */ }
          if (!row) { skippedRecords++; continue; }
          if (row.at < since || seen.has(row.key) || hasTranscriptSource(row.provider)) continue;
          seen.add(row.key);
          const providerRows = rows.get(row.provider) ?? [];
          providerRows.push(usageRecord(row));
          rows.set(row.provider, providerRows);
        }
      }
      return { rows, skippedFiles, skippedRecords };
    },
  };
}

export function trackTurnUsage(server: PluginServerContext, signal: AbortSignal) {
  const directory = join(process.env.PASEO_HOME?.trim() || join(homedir(), ".paseo"), "plugin-data", "codex-subscription", "turn-usage");
  const store = createStore(directory);
  const subscriptions = new Map<string, Subscription>();
  let warmup: Promise<void> | undefined;

  function stop(agentId: string) {
    const subscription = subscriptions.get(agentId);
    subscriptions.delete(agentId);
    subscription?.();
  }

  function follow(agentId: string, provider: string, paseo: Paseo) {
    if (signal.aborted || hasTranscriptSource(provider) || subscriptions.has(agentId)) return;
    let subscription: Subscription | undefined;
    subscription = paseo.agents.ref(agentId).timeline.subscribe((update) => {
      if (!subscription || subscriptions.get(agentId) !== subscription || signal.aborted) return;
      if (update.event.type === "error") { stop(agentId); return; }
      const row = observedTurn(update, provider);
      if (row) store.append(row);
    });
    subscriptions.set(agentId, subscription);
    void subscription.ready.catch(() => {
      if (subscription && subscriptions.get(agentId) === subscription) stop(agentId);
    });
  }

  function warm(paseo: Paseo) {
    if (signal.aborted) return;
    warmup ??= paseo.agents.list({ scope: "active", includeBackground: true, signal })
      .then(({ entries }) => {
        for (const { agent } of entries) {
          if (agent.status !== "closed" && !agent.archivedAt) follow(agent.id, agent.provider, paseo);
        }
      }).catch(() => { warmup = undefined; });
  }

  const remove = [
    server.addHook("agent.create.after", async ({ agent }, { paseo }) => { follow(agent.id, agent.provider, paseo); }),
    server.addHook("agent.turn.before", async ({ agent }, { paseo }) => { follow(agent.id, agent.provider, paseo); }),
    server.addHook("agent.close.after", async ({ agent }) => { stop(agent.id); }),
    server.addHook("agent.archive.after", async ({ agent }) => { stop(agent.id); }),
  ];

  return {
    warm,
    read: (since: number) => store.read(since, signal),
    close() {
      for (const unregister of remove) unregister();
      for (const agentId of subscriptions.keys()) stop(agentId);
      return store.flush();
    },
  };
}
