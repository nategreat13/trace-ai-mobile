import { colRef } from "./firebase-admin";
import { FieldValue } from "firebase-admin/firestore";
import type { TraceEnv } from "@trace/shared";

/**
 * Creator / affiliate program. See projects/server/src/lib/affiliates.ts for
 * how a click on subscribe.tracetravel.co/r/<code> becomes a referral.
 *
 * Money comes from the RevenueCat webhook's events: `subscription_started`
 * and `subscription_renewed` are payments (a trial converting logs a
 * renewal), `subscription_refunded` takes one back. Amounts are USD
 * (`price_usd`, logged from Nov 2026). Older events only carry the local
 * price, which is used when its currency is USD and skipped otherwise.
 * Amounts are what the customer paid, before Apple's or Google's cut.
 */

export interface Affiliate {
  code: string;
  name: string;
  active: boolean;
  note: string | null;
  createdAt: Date | null;
}

export interface ReferredUser {
  userId: string;
  via: "link" | "code";
  referredAt: Date | null;
  trialStarted: boolean;
  payments: number;
  paidUsd: number;
  refundedUsd: number;
  /** Payments whose USD amount couldn't be determined (non-USD, pre-Nov 2026). */
  unpricedPayments: number;
  /** Each payment (+) and refund (-) in USD, for totals by month. */
  ledger: { at: Date | null; usd: number }[];
}

export interface AffiliateStats extends Affiliate {
  clicks: number;
  linkInstalls: number;
  codeEntries: number;
  trials: number;
  payers: number;
  paidUsd: number;
  refundedUsd: number;
}

const PAYMENT_EVENTS = new Set(["subscription_started", "subscription_renewed"]);

function toDate(v: unknown): Date | null {
  return (v as { toDate?: () => Date })?.toDate?.() ?? null;
}

function usd(props: Record<string, unknown> | undefined): number | null {
  if (!props) return null;
  if (typeof props.price_usd === "number") return props.price_usd;
  if (props.currency === "USD" && typeof props.price === "number") return props.price;
  return null;
}

/** Codes are the doc id: uppercase letters, digits, "-" and "_". */
export function normalizeAffiliateCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return /^[A-Z0-9_-]{2,32}$/.test(code) ? code : null;
}

export async function listAffiliates(env: TraceEnv): Promise<Affiliate[]> {
  const snap = await colRef(env, "affiliates").orderBy("createdAt", "desc").get();
  return snap.docs.map((d) => ({
    code: d.id,
    name: (d.get("name") as string | undefined) ?? d.id,
    active: Boolean(d.get("active")),
    note: (d.get("note") as string | null | undefined) ?? null,
    createdAt: toDate(d.get("createdAt")),
  }));
}

export async function getAffiliate(env: TraceEnv, code: string): Promise<Affiliate | null> {
  const d = await colRef(env, "affiliates").doc(code.toUpperCase()).get();
  if (!d.exists) return null;
  return {
    code: d.id,
    name: (d.get("name") as string | undefined) ?? d.id,
    active: Boolean(d.get("active")),
    note: (d.get("note") as string | null | undefined) ?? null,
    createdAt: toDate(d.get("createdAt")),
  };
}

export async function createAffiliate(
  env: TraceEnv,
  input: { code: string; name: string; note?: string | null },
): Promise<string> {
  const code = normalizeAffiliateCode(input.code);
  if (!code) throw new Error("Code must be 2-32 letters, numbers, - or _");
  const name = input.name.trim();
  if (!name) throw new Error("Name is required");
  const ref = colRef(env, "affiliates").doc(code);
  if ((await ref.get()).exists) throw new Error(`Code ${code} already exists`);
  // A creator code and a free-access promo code must never be the same
  // string: the app's code field would be ambiguous.
  if ((await colRef(env, "promoCodes").doc(code).get()).exists) {
    throw new Error(`${code} is already a promo code`);
  }
  await ref.set({
    code,
    name,
    active: true,
    note: input.note?.trim() || null,
    createdAt: FieldValue.serverTimestamp(),
  });
  return code;
}

export async function setAffiliateActive(env: TraceEnv, code: string, active: boolean): Promise<void> {
  await colRef(env, "affiliates").doc(code.toUpperCase()).update({ active });
}

/** Every user a creator brought in, with what they've paid. */
export async function listReferredUsers(env: TraceEnv, code: string): Promise<ReferredUser[]> {
  const snap = await colRef(env, "referrals").where("code", "==", code.toUpperCase()).get();
  const users = await Promise.all(
    snap.docs.map(async (d): Promise<ReferredUser> => {
      const userId = d.id;
      const events = await colRef(env, "events").where("userId", "==", userId).get();
      let trialStarted = false;
      let payments = 0;
      let paidUsd = 0;
      let refundedUsd = 0;
      let unpricedPayments = 0;
      const ledger: { at: Date | null; usd: number }[] = [];
      for (const e of events.docs) {
        const name = e.get("name") as string;
        const props = e.get("props") as Record<string, unknown> | undefined;
        const at = toDate(e.get("timestamp"));
        if (name === "trial_started_server") trialStarted = true;
        if (PAYMENT_EVENTS.has(name)) {
          const amount = usd(props);
          if (amount == null) unpricedPayments += 1;
          else if (amount > 0) {
            payments += 1;
            paidUsd += amount;
            ledger.push({ at, usd: amount });
          }
        }
        if (name === "subscription_refunded") {
          const amount = usd(props);
          if (amount != null) {
            refundedUsd += Math.abs(amount);
            ledger.push({ at, usd: -Math.abs(amount) });
          }
        }
      }
      return {
        userId,
        via: d.get("via") === "code" ? "code" : "link",
        referredAt: toDate(d.get("createdAt")),
        trialStarted,
        payments,
        paidUsd,
        refundedUsd,
        unpricedPayments,
        ledger,
      };
    }),
  );
  return users.sort((a, b) => (b.referredAt?.getTime() ?? 0) - (a.referredAt?.getTime() ?? 0));
}

export async function getAffiliateStats(env: TraceEnv, affiliate: Affiliate): Promise<AffiliateStats> {
  const [clicks, users] = await Promise.all([
    colRef(env, "affiliateClicks").where("code", "==", affiliate.code).count().get(),
    listReferredUsers(env, affiliate.code),
  ]);
  return {
    ...affiliate,
    clicks: clicks.data().count,
    linkInstalls: users.filter((u) => u.via === "link").length,
    codeEntries: users.filter((u) => u.via === "code").length,
    trials: users.filter((u) => u.trialStarted).length,
    payers: users.filter((u) => u.payments > 0).length,
    paidUsd: users.reduce((s, u) => s + u.paidUsd, 0),
    refundedUsd: users.reduce((s, u) => s + u.refundedUsd, 0),
  };
}

/** Net USD (payments minus refunds) by calendar month, newest first. */
export function totalsByMonth(users: ReferredUser[]): { month: string; paidUsd: number; refundedUsd: number }[] {
  const months = new Map<string, { paidUsd: number; refundedUsd: number }>();
  for (const u of users) {
    for (const entry of u.ledger) {
      if (!entry.at) continue;
      // Mountain Time, matching the rest of the admin.
      const month = entry.at.toLocaleString("en-CA", { timeZone: "America/Denver", year: "numeric", month: "2-digit" });
      const row = months.get(month) ?? { paidUsd: 0, refundedUsd: 0 };
      if (entry.usd >= 0) row.paidUsd += entry.usd;
      else row.refundedUsd += -entry.usd;
      months.set(month, row);
    }
  }
  return [...months.entries()]
    .map(([month, v]) => ({ month, ...v }))
    .sort((a, b) => b.month.localeCompare(a.month));
}
