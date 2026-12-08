import { fields, speedOf, tokenCount, type UsageRecord } from "./usage-records";

export interface UsageScanner {
  read(line: string): void;
  finish?(): void;
  records: UsageRecord[];
  skipped: number[];
}

type Fields = ReturnType<typeof fields>;
type ParseUsage = (event: Fields, at: number) => UsageRecord[];

export function transcriptScanner(parse: ParseUsage): UsageScanner {
  const records: UsageRecord[] = [];
  const skipped: number[] = [];
  return {
    records,
    skipped,
    read(line) {
      if (!line.includes('"usage"')) return;
      let event: Fields;
      try { event = fields(JSON.parse(line)); } catch { return; }
      const at = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
      if (!Number.isFinite(at)) return;
      for (const record of parse(event, at)) {
        if (Object.values(record.usage).every(Number.isSafeInteger)) records.push(record);
        else skipped.push(at);
      }
    },
  };
}

function modelId(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 200) : "";
}

export function reportedUsd(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
    ? value : undefined;
}

function claudeRecord(data: Fields, record: Omit<UsageRecord, "usage">): UsageRecord {
  const uncached = tokenCount(data.input_tokens);
  const cached = tokenCount(data.cache_read_input_tokens);
  const split = fields(data.cache_creation);
  const written1h = tokenCount(split.ephemeral_1h_input_tokens);
  const written = Math.max(tokenCount(data.cache_creation_input_tokens),
    written1h + tokenCount(split.ephemeral_5m_input_tokens));
  return { ...record, written1h, usage: {
    input: uncached + cached + written, cached, written, output: tokenCount(data.output_tokens), reasoning: 0,
  } };
}

export function parseClaude(event: Fields, at: number): UsageRecord[] {
  if (event.type !== "assistant") return [];
  const message = fields(event.message);
  const model = modelId(message.model);
  const data = fields(message.usage);
  if (!model || model === "<synthetic>" || Object.keys(data).length === 0) return [];
  const speed = speedOf(data.speed);
  const id = typeof message.id === "string" ? message.id : "";
  const request = typeof event.requestId === "string" ? event.requestId : "";
  const responseId = id || request ? JSON.stringify([id, request]) : undefined;
  const records = [claudeRecord(data, {
    at, model, requestedModel: modelId(event.requestedModel) || undefined,
    speed, responseId, reportedUsd: reportedUsd(event.costUSD),
  })];
  if (Array.isArray(data.iterations)) data.iterations.forEach((iteration, index) => {
    const advisor = fields(iteration);
    const advisorModel = modelId(advisor.model);
    if (advisor.type !== "advisor_message" || !advisorModel || advisorModel === "<synthetic>") return;
    records.push(claudeRecord(advisor, {
      at, model: advisorModel, speed, responseId: responseId ? JSON.stringify([responseId, index]) : undefined,
    }));
  });
  return records;
}

// Claude 的同一条响应可能分多条记录写入，各计数取已观察到的最大值。
export function mergeClaude(first: UsageRecord, next: UsageRecord): UsageRecord {
  const a = first.usage;
  const b = next.usage;
  const cached = Math.max(a.cached, b.cached);
  const written = Math.max(a.written, b.written);
  const uncached = Math.max(a.input - a.cached - a.written, b.input - b.cached - b.written);
  return {
    ...(first.at <= next.at ? first : next),
    requestedModel: first.requestedModel || next.requestedModel,
    reportedUsd: Math.max(first.reportedUsd ?? -1, next.reportedUsd ?? -1) >= 0
      ? Math.max(first.reportedUsd ?? 0, next.reportedUsd ?? 0) : undefined,
    written1h: Math.max(first.written1h ?? 0, next.written1h ?? 0),
    usage: { input: uncached + cached + written, cached, written, output: Math.max(a.output, b.output), reasoning: 0 },
  };
}

export function parsePi(event: Fields, at: number): UsageRecord[] {
  const data = event.type === "message" ? fields(event.message) : event;
  if (!(event.type === "message" && (data.role === "assistant" || data.role === "toolResult")) &&
      event.type !== "usage" && event.type !== "compaction" && event.type !== "branch_summary") return [];
  const provider = modelId(data.provider);
  const id = modelId(data.responseModel) || modelId(data.model);
  const model = provider && id ? `${provider}/${id}`.slice(0, 200) : "Tools/summaries";
  const u = fields(data.usage);
  const cached = tokenCount(u.cacheRead);
  const written = tokenCount(u.cacheWrite);
  const input = tokenCount(u.input) + cached + written;
  const output = tokenCount(u.output);
  const cost = reportedUsd(fields(u.cost).total);
  if (input + output === 0 && !cost) return [];
  return [{
    at, model, speed: "standard", reportedUsd: cost || undefined,
    responseId: typeof event.id === "string" ? JSON.stringify([event.id, at, model]) : undefined,
    usage: { input, cached, written, output, reasoning: Math.min(output, tokenCount(u.reasoning)) },
  }];
}
