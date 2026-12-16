import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { resetOutcome, type Subscription } from "../shared/subscription";
import { CodexRpcError, withCodex, type CodexCall } from "./app-server";

const MINUTES_PER_DAY = 24 * 60;
const REDEMPTION_NAMESPACE = Buffer.from("d64cfa85fb8e480194763320c536fc70", "hex");
const PERIODS = new Map([
  [5 * 60, { kind: "session", label: "5 小时用量" }],
  [7 * MINUTES_PER_DAY, { kind: "weekly", label: "每周用量" }],
  [30 * MINUTES_PER_DAY, { kind: "monthly", label: "月度用量" }],
] as const);
const PLAN_NAMES: Readonly<Record<string, string>> = {
  free: "ChatGPT Free", go: "ChatGPT Go", plus: "ChatGPT Plus", pro: "ChatGPT Pro 200",
  prolite: "ChatGPT Pro 100", promax: "ChatGPT Pro 500", team: "ChatGPT Business",
  business: "ChatGPT Business", self_serve_business_usage_based: "ChatGPT Business",
  self_serve_business_prolite: "ChatGPT Business Premium", enterprise: "ChatGPT Enterprise",
  ent26: "ChatGPT Enterprise", enterprise_cbp_automation: "ChatGPT Enterprise",
  enterprise_cbp_usage_based: "ChatGPT Enterprise", edu: "ChatGPT Edu", edu_plus: "ChatGPT Edu Plus",
  edu_pro: "ChatGPT Edu Pro",
};

const accountResponse = z.object({
  account: z.object({ type: z.string(), email: z.string().nullish(), planType: z.string().nullish() }).nullish(),
  userId: z.string().nullish(),
  workspaceRouting: z.object({ chatgptAccountId: z.string().nullish() }).nullish(),
});

const limitWindow = z.object({
  usedPercent: z.number(), windowDurationMins: z.number().nullish(), resetsAt: z.number().nullish(),
});
const limitSnapshot = z.object({
  limitId: z.string().nullish(), planType: z.string().nullish(),
  primary: limitWindow.nullish(), secondary: limitWindow.nullish(),
  individualLimit: z.object({ remainingPercent: z.number(), resetsAt: z.number().nullish() }).nullish(),
});
const usageResponse = z.object({
  accountId: z.string().nullish(),
  rateLimits: limitSnapshot,
  rateLimitsByLimitId: z.object({ codex: limitSnapshot.optional() }).nullish(),
  rateLimitResetCredits: z.object({
    availableCount: z.number().int().nonnegative(),
    credits: z.array(z.object({
      id: z.string().min(1), resetType: z.string(), status: z.string(), expiresAt: z.number().nullish(),
    })).nullish(),
  }).nullish(),
});

const redeemResponse = z.object({ outcome: resetOutcome.exclude(["busy", "stale"]) });
const remaining = (value: number) => Math.max(0, Math.min(100, value));
function resetTime(seconds: number | null | undefined) {
  if (seconds == null || seconds <= 0) return null;
  const time = new Date(seconds * 1000).getTime();
  return Number.isFinite(time) ? time : null;
}

function accountEmail(email: string | null | undefined) {
  const address = email?.trim();
  const separator = address?.lastIndexOf("@") ?? -1;
  return address && separator > 0 && separator < address.length - 1 ? address : null;
}

function normalize(account: z.infer<typeof accountResponse>, data: z.infer<typeof usageResponse>) {
  const snapshot = data.rateLimitsByLimitId?.codex ?? data.rateLimits;
  if (snapshot.limitId && snapshot.limitId !== "codex") throw new Error("Codex 没有返回订阅的主额度。");
  const windows: Subscription["windows"] = [];
  for (const [slot, window] of [["primary", snapshot.primary], ["secondary", snapshot.secondary]] as const) {
    if (!window) continue;
    const minutes = Math.max(0, window.windowDurationMins ?? 0);
    const period = PERIODS.get(minutes) ?? {
      kind: "unknown" as const,
      label: slot === "primary" ? "主额度" : "次额度",
    };
    windows.push({
      id: slot,
      ...period,
      remaining: remaining(100 - window.usedPercent),
      resetsAt: resetTime(window.resetsAt),
      durationMins: minutes > 0 ? minutes : null,
    });
  }
  if (snapshot.individualLimit) windows.push({
    id: "individual", label: "个人月度额度", kind: "monthly", durationMins: null,
    remaining: remaining(snapshot.individualLimit.remainingPercent),
    resetsAt: resetTime(snapshot.individualLimit.resetsAt),
  });

  const now = Date.now();
  const bank = data.rateLimitResetCredits;
  const nextCredit = bank?.credits?.filter((credit) =>
    credit.status === "available" && credit.resetType === "codexRateLimits" &&
    (credit.expiresAt == null || credit.expiresAt * 1000 > now))
    .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) || a.id.localeCompare(b.id))[0];
  const workspace = data.accountId?.trim() || account.workspaceRouting?.chatgptAccountId?.trim();
  const user = account.userId?.trim() || account.account?.email?.trim().toLowerCase();
  const ready = bank && bank.availableCount > 0 && (nextCredit || bank.credits == null);
  const target = nextCredit?.id ?? [bank?.availableCount, windows.map((window) => [window.id, window.resetsAt])];
  // 同一张卡使用稳定的幂等键。只提供卡数时，按服务端额度周期识别同一次确认。
  const redeemToken = ready && user && workspace
    ? createHash("sha256").update(JSON.stringify(["paseo-codex-subscription", workspace, user, target])).digest("hex")
    : null;
  const plan = (snapshot.planType !== "unknown" ? snapshot.planType : null) ?? account.account?.planType;
  const report: Subscription = {
    observedAt: now,
    plan: plan && plan !== "unknown" ? (Object.hasOwn(PLAN_NAMES, plan) ? PLAN_NAMES[plan] : plan) : null,
    account: null,
    hasAccountEmail: Boolean(accountEmail(account.account?.email)),
    windows,
    credits: bank ? { available: bank.availableCount, expiresAt: resetTime(nextCredit?.expiresAt), redeemToken } : null,
  };
  return { report, creditId: nextCredit?.id };
}

function idempotencyKey(token: string) {
  const bytes = createHash("sha1").update(REDEMPTION_NAMESPACE).update(token).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function readAccount(call: CodexCall) {
  const account = accountResponse.safeParse(await call("account/read", { refreshToken: false }));
  if (!account.success) throw new Error("Codex 返回的登录信息格式无法识别。");
  if (account.data.account?.type !== "chatgpt") throw new Error("请在此 Paseo 主机上用 ChatGPT 账号登录 Codex CLI。");
  return account.data;
}

async function readCurrent(call: CodexCall) {
  const account = await readAccount(call);
  const data = usageResponse.safeParse(await call("account/rateLimits/read", null));
  if (!data.success) throw new Error("Codex 返回的订阅额度格式无法识别。");
  return normalize(account, data.data);
}

export function subscriptionHandlers(signal: AbortSignal) {
  let redeeming = false;
  let reading: Promise<Subscription> | undefined;
  return {
    read(_input: unknown, { paseo }: PluginHandlerContext) {
      return reading ??= withCodex(paseo, signal, async (call) => (await readCurrent(call)).report)
        .finally(() => { reading = undefined; });
    },
    revealAccountEmail(_input: unknown, { paseo }: PluginHandlerContext) {
      return withCodex(paseo, signal, async (call) => {
        const { account } = await readAccount(call);
        return { email: accountEmail(account?.email) };
      });
    },
    async redeem({ token }: { token: string }, { paseo }: PluginHandlerContext): Promise<{ outcome: z.infer<typeof resetOutcome> }> {
      if (redeeming) return { outcome: "busy" };
      redeeming = true;
      try {
        return await withCodex(paseo, signal, async (call) => {
          const current = await readCurrent(call);
          if (current.report.credits?.redeemToken !== token) return { outcome: "stale" };
          try {
            const result = redeemResponse.safeParse(await call("account/rateLimitResetCredit/consume", {
              idempotencyKey: idempotencyKey(token),
              ...(current.creditId ? { creditId: current.creditId } : {}),
            }));
            if (result.success) return result.data;
          } catch (error) {
            if (error instanceof CodexRpcError && error.code === -32601) throw error;
          }
          throw new Error("兑换结果未确认。请先刷新核对卡数和额度，再决定是否重试。");
        });
      } finally {
        redeeming = false;
      }
    },
  };
}
