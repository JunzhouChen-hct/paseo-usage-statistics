import type { UsageSpeed } from "./usage-prices";

const MARKERS = /"(session_meta|turn_context|token_usage_record|thread_settings_applied|token_count)"/;
const FORK_REPLAY_GAP_MS = 1_000;

export interface TokenUsage {
  input: number;
  cached: number;
  written: number;
  output: number;
  reasoning: number;
}

export interface UsageRecord {
  at: number;
  model: string;
  requestedModel?: string;
  speed: UsageSpeed;
  usage: TokenUsage;
  responseId?: string;
  reportedUsd?: number;
  written1h?: number;
  turn?: { hasInputAndOutput: boolean };
}

type Fields = Record<string, unknown>;
export const fields = (value: unknown): Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Fields : {};
export const tokenCount = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const keys = ["input", "cached", "written", "output", "reasoning"] as const;
const equal = (a: TokenUsage, b: TokenUsage) => keys.every((key) => a[key] === b[key]);

function valid(usage: TokenUsage) {
  return keys.every((key) => Number.isSafeInteger(usage[key]) && usage[key] >= 0) &&
    usage.cached + usage.written <= usage.input && usage.reasoning <= usage.output;
}

function tokens(value: unknown): TokenUsage | null {
  const f = fields(value);
  const usage = {
    input: f.input_tokens,
    cached: f.cached_input_tokens ?? 0,
    written: f.cache_write_input_tokens ?? 0,
    output: f.output_tokens,
    reasoning: f.reasoning_output_tokens ?? 0,
  } as TokenUsage;
  return valid(usage) ? usage : null;
}

function combine(a: TokenUsage | null, b: TokenUsage, direction: 1 | -1 = 1): TokenUsage {
  return {
    input: (a?.input ?? 0) + direction * b.input,
    cached: (a?.cached ?? 0) + direction * b.cached,
    written: (a?.written ?? 0) + direction * b.written,
    output: (a?.output ?? 0) + direction * b.output,
    reasoning: (a?.reasoning ?? 0) + direction * b.reasoning,
  };
}

export function speedOf(value: unknown): UsageSpeed {
  if (value == null || value === "default" || value === "standard") return "standard";
  if (value === "priority" || value === "fast") return "fast";
  if (value === "ultrafast") return "ultrafast";
  return "unknown";
}

export function usageScanner() {
  const records: UsageRecord[] = [];
  const skipped: number[] = [];
  const seenResponseIds = new Set<string>();
  let firstMeta = true;
  let model = "";
  let speed: UsageSpeed = "standard";
  let ledgerActive = false;
  let forkAnchor: number | null = null;
  let cumulative: TokenUsage | null = null;
  let latestAt = 0;
  let lastOnly: TokenUsage | null = null;
  let pending: UsageRecord[] = [];

  function read(line: string) {
    if (!MARKERS.test(line.slice(0, 512))) return;
    let event: Fields;
    try {
      event = fields(JSON.parse(line));
    } catch {
      return;
    }
    const payload = fields(event.payload);
    const kind = event.type === "event_msg" ? payload.type : event.type;
    const at = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;

    if (kind === "session_meta" && firstMeta) {
      firstMeta = false;
      const spawn = fields(fields(fields(payload.source).subagent).thread_spawn);
      if (Number.isFinite(at) && (typeof payload.forked_from_id === "string" || typeof spawn.parent_thread_id === "string")) {
        forkAnchor = at;
      }
    }
    if (kind === "turn_context") {
      if (typeof payload.model === "string") model = payload.model.slice(0, 160);
      if (payload.service_tier !== undefined) speed = speedOf(payload.service_tier);
      ledgerActive = false;
    }
    if (kind === "thread_settings_applied") speed = speedOf(fields(payload.thread_settings).service_tier);
    if ((kind !== "token_usage_record" && kind !== "token_count") || !Number.isFinite(at)) return;

    const replay = forkAnchor !== null && at - forkAnchor < FORK_REPLAY_GAP_MS;
    forkAnchor = replay ? Math.max(forkAnchor!, at) : null;
    if (kind === "token_usage_record") {
      if (replay) return;
      const usage = tokens(payload.usage);
      const requestSpeed = payload.service_tier == null ? speed : speedOf(payload.service_tier);
      const responseId = typeof payload.response_id === "string" ? payload.response_id : "";
      if (!usage) {
        skipped.push(at);
        return;
      }
      if (!responseId) {
        pending.push({ at, model, speed: requestSpeed, usage });
        ledgerActive = false;
        return;
      }
      ledgerActive = true;
      if (seenResponseIds.has(responseId)) return;
      seenResponseIds.add(responseId);
      for (const record of pending) cumulative = combine(cumulative, record.usage);
      records.push(...pending, { at, model, speed: requestSpeed, usage, responseId });
      pending = [];
      cumulative = combine(cumulative, usage);
      latestAt = Math.max(latestAt, at);
      return;
    }

    const info = fields(payload.info);
    if (!payload.info) return;
    const last = tokens(info.last_token_usage);
    const snapshot = tokens(info.total_token_usage);
    const previous = cumulative;
    const previousAt = latestAt;
    const unreported = pending;
    if (snapshot && at >= latestAt) {
      cumulative = snapshot;
      latestAt = at;
      pending = [];
    }
    if (replay || ledgerActive) return;
    if (!last || (info.total_token_usage != null && !snapshot)) {
      skipped.push(at);
      return;
    }
    if (last.input + last.output === 0) {
      lastOnly = null;
      return;
    }
    if (snapshot) {
      if (at < previousAt || (previous && equal(snapshot, previous))) return;
      const delta = combine(snapshot, previous ?? last, -1);
      if (!equal(snapshot, last) && !equal(delta, last)) {
        const lowered = previous !== null && !valid(delta);
        const prefix = combine(snapshot, last, -1);
        if (!(previous === null || (lowered && at > previousAt)) || !valid(prefix)) {
          const summed = unreported.reduce<TokenUsage | null>((sum, record) => combine(sum, record.usage), null);
          if (previous && summed && equal(delta, summed)) {
            records.push(...unreported);
          } else {
            skipped.push(at);
          }
          return;
        }
      }
    } else {
      if (lastOnly && equal(lastOnly, last)) return;
      cumulative = combine(cumulative, last);
      latestAt = Math.max(latestAt, at);
    }
    lastOnly = last;
    records.push({ at, model, speed, usage: last });
  }

  return { read, records, skipped };
}
