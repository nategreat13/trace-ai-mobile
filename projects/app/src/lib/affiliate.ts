import { Platform } from "react-native";
import Purchases from "react-native-purchases";
import { auth } from "../services/firebase";
import { API_BASE_URL } from "./constants";
import { getItem, setItem, removeItem } from "./storage";
import { logEvent } from "./analytics";

/**
 * Creator / affiliate attribution (Nov 2026). The server side, and why it
 * matches by IP, is explained in projects/server/src/lib/affiliates.ts.
 *
 * In the app:
 *   1. First open: ask the server whether this phone just tapped a
 *      creator's link (`checkForAffiliateClick`). Once per install.
 *   2. A `tracetravel://r/<code>` link (app already installed) does the
 *      same with the code itself (`saveAffiliateCode`).
 *   3. As soon as there's a signed-in user (the anonymous onboarding
 *      session counts), the pending match is claimed for that account and
 *      the RevenueCat customer is tagged with the creator, so revenue can
 *      also be read per creator in RevenueCat (`claimPendingAffiliate`).
 *
 * All best-effort: a failure here must never get in the way of onboarding.
 */

type Pending = { clickId?: string; code?: string };
export type ClaimedAffiliate = { code: string; name: string };

// Env-scoped by `storage`, like the API they were fetched from.
const CHECKED_KEY = "affiliate.checked";
const PENDING_KEY = "affiliate.pending";
const CLAIMED_KEY = "affiliate.claimed";

/** First open only: look for a creator-link click from this phone. */
export async function checkForAffiliateClick(): Promise<void> {
  try {
    if (await getItem<boolean>(CHECKED_KEY)) return;
    await setItem(CHECKED_KEY, true);
    const res = await fetch(`${API_BASE_URL}/affiliate/match`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform: Platform.OS, osVersion: Platform.Version }),
    });
    const body = (await res.json()) as { match?: { clickId: string; code: string } | null };
    if (!body.match) return;
    logEvent("affiliate_click_matched", { code: body.match.code });
    await setItem(PENDING_KEY, { clickId: body.match.clickId } satisfies Pending);
    await claimPendingAffiliate();
  } catch (err) {
    console.warn("[affiliate] match failed:", err);
  }
}

/** A creator code from a `tracetravel://r/<code>` link. */
export async function saveAffiliateCode(code: string): Promise<void> {
  const trimmed = code.trim();
  if (!trimmed) return;
  try {
    await setItem(PENDING_KEY, { code: trimmed } satisfies Pending);
    await claimPendingAffiliate();
  } catch (err) {
    console.warn("[affiliate] save code failed:", err);
  }
}

/**
 * Claims a pending match for the signed-in user. No-op without a user or a
 * pending match. A user who already has a creator keeps theirs (the server
 * enforces first touch); the pending match is dropped either way, except
 * after a network failure, when it's kept for the next try.
 */
export async function claimPendingAffiliate(): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const pending = await getItem<Pending>(PENDING_KEY);
  if (!pending) return;
  try {
    const token = await user.getIdToken();
    const res = await fetch(`${API_BASE_URL}/affiliate/claim`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(pending),
    });
    if (res.status >= 500) return;
    await removeItem(PENDING_KEY);
    if (!res.ok) return;
    const body = (await res.json()) as { referral?: ClaimedAffiliate & { via: string } };
    if (!body.referral) return;
    const claimed: ClaimedAffiliate = { code: body.referral.code, name: body.referral.name };
    await setItem(CLAIMED_KEY, claimed);
    await tagRevenueCatCustomer(claimed.code);
  } catch (err) {
    console.warn("[affiliate] claim failed:", err);
  }
}

/** The creator this device's account was credited to, if any. */
export async function getClaimedAffiliate(): Promise<ClaimedAffiliate | null> {
  return getItem<ClaimedAffiliate>(CLAIMED_KEY);
}

/**
 * RevenueCat's reserved attribution fields, so its charts can split revenue
 * by creator. Only possible once RevenueCat is configured, which happens on
 * sign-in, before any claim.
 */
async function tagRevenueCatCustomer(code: string): Promise<void> {
  try {
    if (!(await Purchases.isConfigured())) return;
    await Purchases.setMediaSource("affiliate");
    await Purchases.setCampaign(code);
  } catch (err) {
    console.warn("[affiliate] RevenueCat tag failed:", err);
  }
}
