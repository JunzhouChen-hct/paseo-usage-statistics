import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const redemptionToken = z.string().regex(/^[a-f0-9]{64}$/);

const quotaWindow = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(["session", "weekly", "monthly", "unknown"]),
  remaining: z.number().min(0).max(100),
  resetsAt: z.number().positive().nullable(),
  durationMins: z.number().positive().nullable(),
});

export const subscription = z.object({
  observedAt: z.number().positive(),
  plan: z.string().nullable(),
  account: z.null(),
  hasAccountEmail: z.boolean(),
  windows: z.array(quotaWindow),
  credits: z.object({
    available: z.number().int().nonnegative(),
    expiresAt: z.number().positive().nullable(),
    redeemToken: redemptionToken.nullable(),
  }).nullable(),
});

export type Subscription = z.infer<typeof subscription>;

export const resetOutcome = z.enum([
  "reset", "alreadyRedeemed", "nothingToReset", "noCredit", "stale", "busy",
]);

export const readSubscription = defineRpc({
  name: "subscription.read",
  input: z.object({}).strict(),
  output: subscription,
});

export const revealAccountEmail = defineRpc({
  name: "subscription.email.reveal",
  input: z.object({}).strict(),
  output: z.object({ email: z.string().nullable() }),
});

export const redeemCredit = defineRpc({
  name: "subscription.redeem",
  input: z.object({ token: redemptionToken }).strict(),
  output: z.object({ outcome: resetOutcome }),
});
