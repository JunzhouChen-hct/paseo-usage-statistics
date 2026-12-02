import type { WorkSchedule } from "../shared/display-settings";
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

function workPace(cycleStart: number, cycleEnd: number, now: number, schedule: WorkSchedule) {
  const [startHour, startMinute] = schedule.start.split(":").map(Number);
  const [endHour, endMinute] = schedule.end.split(":").map(Number);
  const endDayOffset = schedule.end < schedule.start ? 1 : 0;
  const first = new Date(cycleStart);
  const year = first.getFullYear();
  const month = first.getMonth();
  let total = 0;
  let remaining = 0;
  let countedUntil = cycleStart;

  // 按时段开始日判断工作日，跨夜时需检查周期起点的前一天。
  for (let day = first.getDate() - endDayOffset; ; day += 1) {
    const shiftStart = new Date(year, month, day, startHour, startMinute);
    const workStart = shiftStart.getTime();
    if (!(workStart < cycleEnd)) break;
    const weekday = shiftStart.getDay();
    if (!schedule.days.some((day) => day === weekday)) continue;
    const workEnd = new Date(year, month, day + endDayOffset, endHour, endMinute).getTime();
    const start = Math.max(countedUntil, workStart);
    const end = Math.min(cycleEnd, workEnd);
    if (end <= start) continue;
    total += end - start;
    remaining += Math.max(0, end - Math.max(start, now));
    countedUntil = end;
  }

  return total > 0 ? (remaining / total) * 100 : null;
}

export function quotaDisplay(window: QuotaWindow, weekly: QuotaWindow | undefined, now: number, schedule?: WorkSchedule): QuotaDisplay {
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
  const { resetsAt, durationMins } = window;
  const duration = durationMins === null ? null : durationMins * MINUTE;
  const timeLeft = resetsAt === null ? null : resetsAt - now;
  const expected = resetsAt === null || resetsAt <= now || duration === null
    ? null
    : schedule?.enabled
      ? workPace(resetsAt - duration, resetsAt, now, schedule)
      : clamp(((resetsAt - now) / duration) * 100);
  const gap = expected === null ? null : window.remaining - expected;
  const paceStatus = gap === null
    ? null
    : gap < -PACE_TOLERANCE ? "fast" : gap > PACE_TOLERANCE ? "slow" : "even";
  return {
    remaining: window.remaining,
    resetsAt: window.resetsAt,
    recovery: timeLeft === null || timeLeft <= 0 ? null : 100 - window.remaining,
    pace: expected === null ? null : Math.round(expected),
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
