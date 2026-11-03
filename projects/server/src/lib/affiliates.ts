/**
 * Creator / affiliate attribution (Nov 2026).
 *
 * A creator shares subscribe.tracetravel.co/r/<CODE>. The App Store and Play
 * Store drop everything in that URL on the way to an install, so the code
 * can't ride along. Instead (the same approach Ollie uses for team invites):
 *
 *   1. The link page records a click: code, the visitor's IP, platform and
 *      OS version (`affiliateClicks`).
 *   2. On first open, before anyone is signed in, the app asks the server
 *      for a recent click from the same IP (`/affiliate/match`). Platform
 *      and OS version narrow it when several clicks share an IP.
 *   3. Once the app has a uid, it claims the click (`/affiliate/claim`),
 *      which writes `referrals/<uid>`. Every purchase on that account then
 *      counts for the creator. Typing the code by hand claims it the same way.
 *
 * Both the link page and the app call the Cloud Function from the phone, so
 * the two requests reach the same Google front end over the same IP family
 * (a phone on IPv6 would otherwise show an IPv4 address to one host and an
 * IPv6 address to the other).
 *
 * The IP is only needed for the match window, and is cleared after a day.
 */
import * as admin from "firebase-admin";
import { Request } from "express";
import { colRef } from "../firebase";

/** How long after a click a fresh install can still be matched to it. */
export const MATCH_WINDOW_MS = 60 * 60 * 1000;

/** A click can be claimed this long after it happened (the app may hold an
 *  unclaimed match until the user's anonymous session exists). */
export const CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;

/** IPs are cleared from clicks older than this. */
const IP_RETENTION_MS = 24 * 60 * 60 * 1000;

export interface AffiliateDoc {
  code: string;
  name: string;
  active: boolean;
  note?: string | null;
  createdAt?: admin.firestore.Timestamp;
}

/** "jess " → "JESS". Returns null for anything that can't be a code. */
export function normalizeCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toUpperCase();
  return /^[A-Z0-9_-]{2,32}$/.test(code) ? code : null;
}

/** The affiliate for a code, or null if it doesn't exist or is switched off. */
export async function getActiveAffiliate(code: string): Promise<AffiliateDoc | null> {
  const snap = await colRef("affiliates").doc(code).get();
  if (!snap.exists) return null;
  const data = snap.data() as AffiliateDoc;
  return data.active ? { ...data, code } : null;
}

/**
 * The caller's public IP. Cloud Run puts the client first in
 * x-forwarded-for ("client, google-frontend"); Express's `req.ip` is the
 * proxy unless `trust proxy` is set, which this app doesn't do.
 */
export function clientIp(req: Request): string | null {
  const fwd = (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim();
  const ip = fwd || req.ip || null;
  return ip ? ip.toLowerCase() : null;
}

export type DevicePlatform = "ios" | "android" | "other";

/**
 * What narrows a match when several clicks share an IP (a household, an
 * office). On iOS the major version is compared, but it only helps for
 * phones before iOS 26: Safari on iOS 26 freezes its user agent at
 * "OS 18_x" while the app reports 26, so those fall through to a
 * platform-only match (see /affiliate/match). Android's app-side
 * `Platform.Version` is an API level, not the OS version the browser shows,
 * so Android matches on platform alone.
 */
export function deviceKey(platform: DevicePlatform, osVersion: string | null): string {
  if (platform === "ios" && osVersion) return `ios:${osVersion.split(".")[0]}`;
  return platform;
}

/** Platform and OS version from a browser user agent. */
export function parseUserAgent(ua: string): { platform: DevicePlatform; osVersion: string | null } {
  // iPadOS 13+ in desktop mode claims to be a Mac; those clicks fall back to
  // an IP-only match, which is fine.
  const ios = ua.match(/(?:iPhone|iPad|iPod).*? OS (\d+)[_.](\d+)/);
  if (ios) return { platform: "ios", osVersion: `${ios[1]}.${ios[2]}` };
  const android = ua.match(/Android (\d+(?:\.\d+)?)/);
  if (android) return { platform: "android", osVersion: android[1] };
  return { platform: "other", osVersion: null };
}

/**
 * Clears the IP (and user agent) from clicks older than a day. Called from
 * the daily cron; the click itself stays as a count for the creator.
 */
export async function clearOldAffiliateClickIps(): Promise<void> {
  // A range on createdAt alone needs no composite index. Looking back a week
  // rather than one day means a missed cron run is caught up the next day.
  const cutoff = new Date(Date.now() - IP_RETENTION_MS);
  const snap = await colRef("affiliateClicks")
    .where("createdAt", "<", cutoff)
    .where("createdAt", ">=", new Date(cutoff.getTime() - 7 * IP_RETENTION_MS))
    .get();
  const stale = snap.docs.filter((d) => d.get("ip") != null || d.get("userAgent") != null);
  for (let i = 0; i < stale.length; i += 400) {
    const batch = colRef("affiliateClicks").firestore.batch();
    for (const doc of stale.slice(i, i + 400)) {
      batch.update(doc.ref, { ip: null, userAgent: null });
    }
    await batch.commit();
  }
  if (stale.length) console.log(`[cron] affiliate clicks: cleared IP from ${stale.length}`);
}
