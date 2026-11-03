import { Router, Request, Response } from "express";
import * as admin from "firebase-admin";
import { colRef } from "../firebase";
import { authenticate, AuthenticatedRequest } from "../middleware/authenticate";
import {
  CLAIM_WINDOW_MS,
  MATCH_WINDOW_MS,
  DevicePlatform,
  clientIp,
  deviceKey,
  getActiveAffiliate,
  normalizeCode,
  parseUserAgent,
} from "../lib/affiliates";

export const affiliateRoutes = Router();

/** `Platform.OS` / `Platform.Version` from the app, as a platform + version. */
function appDevice(body: { platform?: unknown; osVersion?: unknown }): {
  platform: DevicePlatform;
  osVersion: string | null;
} {
  const platform: DevicePlatform =
    body.platform === "ios" || body.platform === "android" ? body.platform : "other";
  const osVersion =
    typeof body.osVersion === "string" || typeof body.osVersion === "number"
      ? String(body.osVersion)
      : null;
  return { platform, osVersion };
}

/**
 * POST /affiliate/click   (public)
 * Body: { code }
 *
 * Called by the subscribe.tracetravel.co/r/<code> page in the visitor's
 * browser, before it sends them to the store. Records the click for
 * matching. Platform and OS version come from the browser's user agent.
 *
 * Response: { ok: true, name } for an active code, 404 otherwise. The page
 * sends people to the store either way.
 */
affiliateRoutes.post("/affiliate/click", async (req: Request, res: Response) => {
  const code = normalizeCode(req.body?.code);
  if (!code) {
    res.status(400).json({ error: "Invalid code" });
    return;
  }
  try {
    const affiliate = await getActiveAffiliate(code);
    if (!affiliate) {
      res.status(404).json({ error: "Unknown code" });
      return;
    }
    const userAgent = ((req.headers["user-agent"] as string | undefined) ?? "").slice(0, 400);
    const { platform, osVersion } = parseUserAgent(userAgent);
    await colRef("affiliateClicks").add({
      code,
      ip: clientIp(req),
      userAgent: userAgent || null,
      platform,
      osVersion,
      deviceKey: deviceKey(platform, osVersion),
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      claimedBy: null,
      claimedAt: null,
    });
    res.json({ ok: true, name: affiliate.name });
  } catch (err) {
    console.error("[affiliate] click failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Failed to record click" });
  }
});

/**
 * POST /affiliate/match   (public: runs on first open, before sign-in)
 * Body: { platform: "ios" | "android", osVersion }
 *
 * Looks for an unclaimed click from the caller's IP in the last hour.
 * Prefers one from the same kind of device; falls back to the newest click
 * from that IP (a wrong match between two people on one network is rare and
 * cheap; a missed match loses the creator their sale).
 *
 * Response: { match: { clickId, code, name } } or { match: null }.
 * Nothing is written here; the app claims the click once it has a uid.
 */
affiliateRoutes.post("/affiliate/match", async (req: Request, res: Response) => {
  const ip = clientIp(req);
  if (!ip) {
    res.json({ match: null });
    return;
  }
  try {
    const { platform, osVersion } = appDevice(req.body ?? {});
    const key = deviceKey(platform, osVersion);
    const snap = await colRef("affiliateClicks")
      .where("ip", "==", ip)
      .where("createdAt", ">=", new Date(Date.now() - MATCH_WINDOW_MS))
      .orderBy("createdAt", "desc")
      .limit(20)
      .get();
    const open = snap.docs.filter((d) => !d.get("claimedBy"));
    const pick =
      open.find((d) => d.get("deviceKey") === key) ??
      open.find((d) => d.get("platform") === platform) ??
      open[0];
    if (!pick) {
      res.json({ match: null });
      return;
    }
    const code = pick.get("code") as string;
    const affiliate = await getActiveAffiliate(code);
    if (!affiliate) {
      res.json({ match: null });
      return;
    }
    res.json({ match: { clickId: pick.id, code, name: affiliate.name } });
  } catch (err) {
    console.error("[affiliate] match failed:", err instanceof Error ? err.message : err);
    res.json({ match: null });
  }
});

/**
 * POST /affiliate/claim   (signed in; an anonymous session counts)
 * Body: { clickId } from /affiliate/match, or { code } typed by the user.
 *
 * Writes referrals/<uid>. First touch wins: a user who already has a
 * referral keeps it, and the response returns that one.
 *
 * Existing customers aren't credited to a creator: anyone who has already
 * paid, or (for a link) whose account predates the click, as when a
 * returning user taps a creator's link and then signs in.
 *
 * Response: { referral: { code, name, via } }; 404 for an unknown or
 * expired click or code; 409 for an existing customer.
 */
affiliateRoutes.post(
  "/affiliate/claim",
  authenticate,
  async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    const clickId = typeof req.body?.clickId === "string" ? req.body.clickId : null;
    const typedCode = normalizeCode(req.body?.code);
    if (!clickId && !typedCode) {
      res.status(400).json({ error: "clickId or code required" });
      return;
    }
    try {
      const referralRef = colRef("referrals").doc(uid);
      const result = await colRef("referrals").firestore.runTransaction(async (tx) => {
        const existing = await tx.get(referralRef);
        if (existing.exists) {
          return { status: "existing" as const, code: existing.get("code") as string, via: existing.get("via") as string };
        }

        // All reads before any write: Firestore transactions require it.
        const profileSnap = await tx.get(colRef("userProfiles").where("userId", "==", uid).limit(1));
        const profile = profileSnap.docs[0];
        if (profile?.get("firstPurchaseAt")) return { status: "existing_customer" as const };
        let code: string;
        let via: "link" | "code";
        const clickRef = clickId ? colRef("affiliateClicks").doc(clickId) : null;
        if (clickRef) {
          const click = await tx.get(clickRef);
          const createdAt = click.get("createdAt") as admin.firestore.Timestamp | undefined;
          if (
            !click.exists ||
            click.get("claimedBy") ||
            !createdAt ||
            Date.now() - createdAt.toMillis() > CLAIM_WINDOW_MS
          ) {
            return { status: "not_found" as const };
          }
          const profileCreated = profile?.get("createdAt") as admin.firestore.Timestamp | undefined;
          if (profileCreated && profileCreated.toMillis() < createdAt.toMillis() - 60 * 60 * 1000) {
            return { status: "existing_customer" as const };
          }
          code = click.get("code") as string;
          via = "link";
        } else {
          code = typedCode!;
          via = "code";
        }

        const affiliateSnap = await tx.get(colRef("affiliates").doc(code));
        if (!affiliateSnap.exists || !affiliateSnap.get("active")) {
          return { status: "not_found" as const };
        }
        if (clickRef) {
          tx.update(clickRef, {
            claimedBy: uid,
            claimedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
        tx.set(referralRef, {
          userId: uid,
          code,
          via,
          clickId: via === "link" ? clickId : null,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return { status: "created" as const, code, via };
      });

      if (result.status === "not_found") {
        res.status(404).json({ error: "Unknown or expired" });
        return;
      }
      if (result.status === "existing_customer") {
        res.status(409).json({ error: "Existing customer" });
        return;
      }
      const affiliate = await colRef("affiliates").doc(result.code).get();
      if (result.status === "created") {
        await colRef("events").add({
          name: "referral_claimed",
          userId: uid,
          props: { code: result.code, via: result.via },
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
          source: "server",
        });
      }
      res.json({
        referral: { code: result.code, name: affiliate.get("name") ?? result.code, via: result.via },
      });
    } catch (err) {
      console.error("[affiliate] claim failed:", err instanceof Error ? err.message : err);
      res.status(500).json({ error: "Failed to claim" });
    }
  },
);
