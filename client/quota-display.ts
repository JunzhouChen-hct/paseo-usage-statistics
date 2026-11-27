import type { Subscription } from "../shared/subscription";

const MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const PACE_TOLERANCE = 5;
const clamp = (percent: number) => Math.max(0, Math.min(100, percent));

export type QuotaWindow = Subscription["windows"][number];

export interface QuotaDisplay {
  remaining: number;
  resetsAt: number | null;
  recovery: number | null;
  pace: number | null;
  paceStatus: "fast" | "slow" | "even" | null;
  blocked: boolean;
}

export function quotaDisplay(window: QuotaWindow, weekly: QuotaWindow | undefined, now: number): QuotaDisplay {
  const blocked = window.kind === "session" && weekly?.remaining === 0;
  if (blocked) {
    const weekEnd = weekly.resetsAt;
    const sessionEnd = window.resetsAt;
    const bothFuture = weekEnd !== null && sessionEnd !== null && weekEnd > now && sessionEnd > now;
    const sessionResetsFirst = bothFuture && sessionEnd <= weekEnd;
    return {
      remaining: 0,
      resetsAt: bothFuture ? (sessionResetsFirst || window.remaining > 0 ? weekEnd : sessionEnd) : null,
      recovery: bothFuture ? (sessionResetsFirst || window.remaining === 0 ? 100 : window.remaining) : null,
      pace: null,
      paceStatus: null,
      blocked,
    };
  }
  const timeLeft = window.resetsAt === null ? null : window.resetsAt - now;
  const expected = timeLeft === null || window.durationMins === null
    ? null
    : clamp((timeLeft / (window.durationMins * MINUTE)) * 100);
  const gap = expected === null ? null : window.remaining - expected;
  const paceStatus = gap === null || (timeLeft !== null && timeLeft <= 0)
    ? null
    : gap < -PACE_TOLERANCE ? "fast" : gap > PACE_TOLERANCE ? "slow" : "even";
  return {
    remaining: window.remaining,
    resetsAt: window.resetsAt,
    recovery: timeLeft === null || timeLeft <= 0 ? null : 100 - window.remaining,
    pace: paceStatus === null || expected === null ? null : Math.round(expected),
    paceStatus,
    blocked,
  };
}

export function countdown(deadline: number, now: number) {
  const delta = deadline - now;
  if (delta <= 0) return "已到时间";
  if (delta < MINUTE) return "不到 1 分钟";
  const totalMinutes = Math.floor(delta / MINUTE);
  const hours = Math.floor(totalMinutes / MINUTES_PER_HOUR);
  const days = Math.floor(hours / HOURS_PER_DAY);
  if (days) return [days + " 天", hours % HOURS_PER_DAY ? (hours % HOURS_PER_DAY) + " 小时" : ""].filter(Boolean).join(" ");
  const minutes = totalMinutes % MINUTES_PER_HOUR;
  return [hours ? hours + " 小时" : "", minutes ? minutes + " 分钟" : ""].filter(Boolean).join(" ");
}

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const clockFormat = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const timeLabel = (time: number) => dateFormat.format(time);

export function resetTimeLabel(deadline: number, now: number) {
  const current = new Date(now);
  const target = new Date(deadline);
  const tomorrow = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1);
  const day = target.toDateString();
  if (day === current.toDateString()) return `今天 ${clockFormat.format(target)}`;
  if (day === tomorrow.toDateString()) return `明天 ${clockFormat.format(target)}`;
  return timeLabel(deadline);
}
