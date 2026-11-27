import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { setImmediate as yieldLoop } from "node:timers/promises";
import type { DatabaseSync } from "node:sqlite";
import { fields, tokenCount, type UsageRecord } from "./usage-records";
import { reportedUsd, type UsageScanner } from "./usage-transcripts";

function openCodeRecord(source: unknown, id: unknown, created: unknown): UsageRecord | null {
  const message = fields(source);
  if (message.role !== undefined && message.role !== "assistant") return null;
  const modelRef = fields(message.model);
  const model = modelRef.id ?? modelRef.modelID ?? message.modelID;
  const vendor = modelRef.providerID ?? message.providerID;
  const at = fields(message.time).created ?? created;
  if (typeof at !== "number" || !Number.isFinite(at) || typeof model !== "string" || !model.trim()) return null;
  const tokens = fields(message.tokens);
  const cache = fields(tokens.cache);
  const cached = tokenCount(cache.read);
  const written = tokenCount(cache.write);
  const input = tokenCount(tokens.input) + cached + written;
  const reasoning = tokenCount(tokens.reasoning);
  const output = tokenCount(tokens.output) + reasoning;
  if (!Number.isSafeInteger(input + output) || input + output === 0) return null;
  const cost = reportedUsd(message.cost);
  const free = (vendor === "opencode" || vendor === "opencode-go") && model.endsWith("-free");
  const responseId = id ?? message.id;
  return {
    at, model: model.trim().slice(0, 200), speed: "standard",
    responseId: typeof responseId === "string" ? responseId : undefined,
    reportedUsd: cost || (free ? cost : undefined),
    usage: { input, cached, written, output, reasoning },
  };
}

export function openCodeLegacy(path: string): UsageScanner {
  const lines: string[] = [];
  const records: UsageRecord[] = [];
  return {
    records, skipped: [],
    read: (line) => { lines.push(line); },
    finish() {
      const data = JSON.parse(lines.join("\n"));
      const record = openCodeRecord(data, basename(path, ".json"), undefined);
      if (record) records.push(record);
    },
  };
}

function forkBoundaries(db: DatabaseSync, tables: Set<unknown>, hasSequence: boolean) {
  const result = new Map<string, { parent: string; at: number; last: number }>();
  if (!hasSequence || !tables.has("session_v2")) return result;
  const columns = db.prepare("PRAGMA table_info(session_v2)").all().map(({ name }) => name);
  if (!columns.includes("fork_boundary") || !columns.includes("fork_session_id")) return result;
  for (const row of db.prepare(`
    SELECT fork.id, fork.fork_session_id AS parent, fork.time_created AS at,
      CASE json_extract(fork.fork_boundary, '$.type')
        WHEN 'through' THEN boundary.seq
        WHEN 'before' THEN boundary.seq - 1 END AS last
    FROM session_v2 fork JOIN session_message boundary
      ON boundary.session_id = fork.fork_session_id
      AND boundary.id = json_extract(fork.fork_boundary, '$.messageID')
    WHERE json_valid(fork.fork_boundary) AND fork.fork_session_id IS NOT NULL`).iterate()) {
    if (typeof row.id === "string" && typeof row.parent === "string" && typeof row.at === "number" && typeof row.last === "number") {
      result.set(row.id, { parent: row.parent, at: row.at, last: row.last });
    }
  }
  return result;
}

export async function openCodeDatabases(roots: ReadonlySet<string>, since: number, signal: AbortSignal) {
  const rows: UsageRecord[] = [];
  let skippedFiles = 0;
  for (const root of roots) {
    if (signal.aborted) throw new Error("用量统计已取消。");
    const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") skippedFiles++;
      return [];
    });
    for (const entry of entries) {
      if (!entry.isFile() || !/^opencode(?:-[a-zA-Z0-9_-]+)?\.db$/.test(entry.name)) continue;
      const path = join(root, entry.name);
      try {
        if ((await stat(path)).size === 0) continue;
        const { DatabaseSync } = await import("node:sqlite");
        const db = new DatabaseSync(path, { readOnly: true });
        const snapshot: UsageRecord[] = [];
        try {
          db.exec("PRAGMA busy_timeout = 100");
          db.exec("BEGIN");
          const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => name));
          if (!tables.has("message") && !tables.has("session_message")) throw new Error("OpenCode 会话表不可用。");
          for (const table of ["message", "session_message"]) {
            if (!tables.has(table)) continue;
            const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(({ name }) => name);
            const hasSequence = table === "session_message" && columns.includes("seq");
            const forks = table === "session_message" ? forkBoundaries(db, tables, hasSequence) : new Map();
            const originalId = forks.size ? db.prepare("SELECT id FROM session_message WHERE session_id = ? AND seq = ?") : null;
            const time = columns.includes("time_created") ? "time_created" : "NULL";
            const matches = db.prepare(`
              SELECT id, session_id, ${time} AS created, ${hasSequence ? "seq" : "NULL"} AS seq,
                json_object('tokens', data -> '$.tokens', 'cost', data -> '$.cost', 'model', data -> '$.model',
                  'modelID', data -> '$.modelID', 'providerID', data -> '$.providerID', 'time', data -> '$.time') AS usage
              FROM ${table}
              WHERE (${time} IS NULL OR ${time} >= ?)
                AND CASE WHEN typeof(data) = 'text' AND json_valid(data) THEN
                  json_type(data, '$.tokens') = 'object' AND (data ->> '$.role' = 'assistant' OR data ->> '$.role' IS NULL)
                END`).iterate(since);
            let scanned = 0;
            for (const row of matches) {
              if (++scanned % 128 === 0) await yieldLoop(undefined, { signal });
              if (typeof row.usage !== "string") continue;
              const record = openCodeRecord(JSON.parse(row.usage), row.id, row.created);
              if (!record) continue;
              if (typeof row.session_id === "string" && typeof row.seq === "number") {
                let session = row.session_id;
                const visited = new Set<string>();
                let fork = forks.get(session);
                while (fork && record.at < fork.at && row.seq <= fork.last && !visited.has(session)) {
                  visited.add(session);
                  session = fork.parent;
                  fork = forks.get(session);
                }
                if (session !== row.session_id) {
                  const id = originalId?.get(session, row.seq)?.id;
                  if (typeof id === "string") record.responseId = id;
                }
              }
              snapshot.push(record);
            }
          }
        } finally { db.close(); }
        for (const record of snapshot) rows.push(record);
      } catch (error) {
        if (signal.aborted) throw error;
        skippedFiles++;
      }
    }
  }
  return { rows, skippedFiles };
}
