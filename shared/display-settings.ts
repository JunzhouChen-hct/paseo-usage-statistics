import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const workHours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
export const workMinutes = ["00", "10", "20", "30", "40", "50"] as const;
export const workWeekdays = [
  { value: 1, label: "周一" }, { value: 2, label: "周二" }, { value: 3, label: "周三" },
  { value: 4, label: "周四" }, { value: 5, label: "周五" }, { value: 6, label: "周六" }, { value: 0, label: "周日" },
] as const;

const workTime = z.enum(workHours.flatMap((hour) => workMinutes.map((minute) => `${hour}:${minute}`)));
const weekdayValues = workWeekdays.map(({ value }) => value);
const workSchedule = z.object({
  enabled: z.boolean().default(false),
  start: workTime.default("09:00"),
  end: workTime.default("18:00"),
  days: z.array(z.literal(weekdayValues)).min(1)
    .refine((days) => new Set(days).size === days.length).default(weekdayValues),
}).refine(({ start, end }) => start !== end, { path: ["end"] });

export type WorkSchedule = z.infer<typeof workSchedule>;

export const displaySettings = defineSettings({
  id: "display",
  scope: "host",
  version: 1,
  schema: z.object({
    showMonthly: z.boolean().default(false),
    workSchedule: workSchedule.prefault({}),
  }),
});
