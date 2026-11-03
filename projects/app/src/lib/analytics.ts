import { addDoc, collection, serverTimestamp } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import { Platform } from "react-native";
import Constants from "expo-constants";
import { col } from "@trace/shared";
import { auth, db } from "../services/firebase";
import { getSessionId } from "./session";
import { getEnv } from "./env";
import { getDeviceId } from "./device";

/**
 * Lightweight analytics wrapper — writes events to Firestore's `events`
 * collection. The analytics dashboard queries that collection directly.
 *
 * Design notes:
 *  - Fire-and-forget: we never await these calls from UI code, and we swallow
 *    failures so nothing breaks if a user is offline or Firestore hiccups.
 *  - Small prop payloads only (scalars / short strings). Do NOT log PII
 *    beyond the Firebase UID that is already on every event.
 *  - Currently guest (no user) events are still logged, but `userId` is the
 *    string "guest" so we can filter them out server-side.
 *  - Every event is auto-stamped with universal context (platform, app
 *    version, OS version, locale, session id, experiments slot) so we can
 *    slice any event by any of these dimensions later. This is computed
 *    once per call instead of once per process so changing locale or
 *    backgrounded-then-resumed sessions are picked up correctly.
 */

export type AnalyticsEventName =
  // Lifecycle
  | "app_open"
  | "login"
  | "password_reset_requested"
  // Pre-signup
  | "landing_viewed"
  | "airport_changed"
  | "guest_swipe"
  | "guest_detail_prompt"
  | "soft_prompt_shown"
  | "soft_prompt_accepted"
  | "hard_wall_shown"
  | "hard_wall_accepted"
  // Signup / onboarding
  | "signup_viewed"
  | "signup_completed"
  // Tried to sign up with an email that already has an account. Was a dead
  // end until Oct 2026; now offers sign-in / reset. Worth watching — it
  // measures returning users the funnel was silently losing.
  | "signup_existing_email"
  // Account creation is the last onboarding step now, so a failure here
  // costs a fully-onboarded user rather than a bounce off the front door.
  | "signup_failed"
  | "onboarding_started"
  // Fires once per beat in the rebuilt flow. The rebuild trades a 5-step
  // form for a ~10-beat one on the bet that completers convert far harder,
  // so per-beat drop-off is the only way to read whether a fall in
  // completion is the price of the bet or a specific screen being bad.
  | "onboarding_step_viewed"
  // Swipe-first onboarding (Oct 2026): each card in the first session, and
  // the session ending — saved_count is the first read on whether real fares
  // land.
  | "first_session_swipe"
  | "first_session_done"
  // "Already have an account? Sign in" on the first onboarding step.
  | "onboarding_sign_in_tapped"
  // First open matched to a tap on a creator's link (lib/affiliate.ts).
  | "affiliate_click_matched"
  | "feed_ready_keep_swiping"
  | "feed_ready_sign_in"
  | "feed_ready_free_deal_opened"
  | "free_deal_similar_tapped"
  | "free_deal_booking_row_tapped"
  | "free_deal_dwell_hint_shown"
  | "free_deal_dwell_hint_tapped"
  | "trial_alerts_viewed"
  | "trial_alerts_enabled"
  | "trial_alerts_skipped"
  | "cancel_survey_viewed"
  | "cancel_survey_answered"
  | "signup_skipped"
  // The airport picker's dead end — a search that matched none of the 23
  // serviced origins. `_shown` sizes the wall directly (13% of accounts in
  // the 1.8.0 cohort, 58% of all onboarding drop-off); `_submitted` is the
  // demand signal for which origin to add next, and `_recovered` counts the
  // people who took the nearest airport instead of leaving.
  | "airport_dead_end_shown"
  | "airport_request_submitted"
  | "airport_nearest_accepted"
  | "onboarding_completed"
  // Engagement
  | "swipe"
  | "deal_saved"
  | "deal_book_tapped"
  | "deal_expanded"
  | "screen_view"
  | "daily_limit_hit"
  | "ai_learning_shown"
  | "badge_unlocked"
  | "level_up"
  // Premium/business in-deck upsell card (every UPSELL_CARD_INTERVAL swipes)
  | "upsell_card_shown"
  | "upsell_card_tapped"
  // One-time in-deck travel-assistant card (ASSISTANT_CARD_AT)
  | "assistant_card_shown"
  | "assistant_card_dismissed"
  | "assistant_card_submitted"
  | "assistant_card_upgrade_tapped"
  | "upsell_card_dismissed"
  // Deck readiness — close the blind spot on why ~38% of v1.3.2 cohort
  // never swiped. `deck_rendered` fires once per SwipeDeck mount when
  // at least one card actually shows. `deals_load_failed` fires when
  // the deals fetch errors or comes back empty. With both, the funnel
  // can distinguish "API broke" from "user bounced before swiping."
  | "deck_rendered"
  | "deals_load_failed"
  // Explore map view. `explore_map_opened` carries a `source` prop:
  //   "default" — the map is now Explore's landing view, so this fires once
  //               per visit and effectively measures Explore traffic.
  //   "pill"    — the user deliberately came back to the map from the list.
  //               This is the intent signal, and the only one comparable to
  //               the pre-default baseline (4 openers in 5 days, Aug 2026).
  // Always filter by source before trending this event across that change,
  // or the switch to map-as-default reads as a huge adoption jump that is
  // purely definitional.
  //
  // `explore_map_locked_pin_tapped` measures whether the map works as an
  // upsell surface: free users see every destination pinned, but locked
  // pins show a lock instead of a price and route to the paywall. It is
  // unaffected by the default-view change, so it stays the cleanest read on
  // whether the map earns its build cost.
  | "explore_map_opened"
  | "explore_map_locked_pin_tapped"
  // Fired when a user searches a place we don't have a deal for and taps
  // the map's alert pin — pure demand signal for destinations to add.
  | "explore_map_alert_requested"
  // Paywall
  | "paywall_viewed"
  | "paywall_tier_selected"
  // Fired when the paywall actually renders a free-trial CTA to the user
  // (i.e. the user is intro-eligible AND the selected product carries a
  // free intro offer). Distinct from paywall_viewed because trial
  // eligibility resolves asynchronously after offerings load — so this is
  // the true "a trial was offered" funnel signal.
  | "trial_offer_shown"
  // iOS-only visibility into `Purchases.checkTrialOrIntroductoryPriceEligibility`
  // (useIAP.ts). This call decides whether the paywall CAN show a trial CTA
  // at all — it fails closed (nobody eligible) on any error, silently, with
  // no prior logging. `_failed` fires on that error path; `_checked` fires
  // on every resolution (success or fallback-empty) with the per-product
  // result, so "zero trials" can be told apart from "the eligibility check
  // itself is broken" instead of just guessing.
  | "trial_eligibility_checked"
  | "trial_eligibility_check_failed"
  | "paywall_cta_tapped"
  | "paywall_restore_tapped"
  | "paywall_dismissed"
  // The win-back offer a dismissal now routes into. Split three ways because
  // the interesting failure is specific: plenty of people will open the gift
  // and still not claim it, and that gap is what says whether the discount is
  // too small rather than the screen being wrong.
  // Fires when the gift screen RENDERS, not when the box is opened. Without
  // it the gift funnel started at "opened" and there was no denominator —
  // no way to tell a gift nobody reaches from a gift nobody wants.
  | "gift_offer_shown"
  | "gift_offer_opened"
  | "gift_offer_dismissed"
  | "gift_offer_cta_tapped"
  // Resting place for gated users who declined both the paywall and the gift.
  | "gated_home_viewed"
  // A gated user opened one of the five unlocked deals on the feed page.
  | "gated_deal_opened"
  | "paywall_legal_tapped"
  // Subscription — client-side (user-action funnel)
  | "purchase_initiated"
  | "purchase_completed"
  | "purchase_failed"
  | "purchase_canceled"
  | "trial_started"
  // Subscription — server-side (emitted by the RevenueCat webhook;
  // included here so the dashboard schema is aware of every event name).
  // Names mirror RC event types but use snake_case past-tense for
  // consistency with the rest of the schema.
  | "subscription_started"
  | "subscription_started_promo"
  | "trial_started_server"
  // Fired by the webhook when a free trial converts to a paid subscription.
  | "trial_converted"
  | "subscription_renewed"
  | "subscription_uncanceled"
  | "subscription_changed"
  | "subscription_canceled"
  | "subscription_expired"
  | "billing_issue"
  // Promo code redemption flow (client-side)
  | "promo_redeem_attempted"
  | "promo_redeem_succeeded"
  | "promo_redeem_failed"
  // Push notifications (client-side)
  | "push_soft_prompt_shown"
  | "push_soft_prompt_enable_tapped"
  | "push_soft_prompt_later_tapped"
  | "push_permission_requested"
  | "push_permission_granted"
  | "push_permission_denied"
  | "push_token_registered"
  | "push_token_register_failed"
  | "notification_received"
  | "notification_opened"
  // Daily-swipe cap return hook (client-side)
  | "daily_limit_remind_tapped"
  | "swipe_reset_reminder_scheduled"
  // Deep linking — diagnostics for the cold-launch routing flow.
  // received: a URL came in via Linking.getInitialURL or addEventListener.
  // routed: the URL was successfully dispatched to a screen.
  | "deep_link_received"
  | "deep_link_routed";

/**
 * Kept as a no-op for backwards compatibility. Earlier versions of this
 * file cached the userId in a module-local variable that was set from
 * AuthContext's onAuthStateChanged listener. That cache lagged behind
 * Firebase's auth state by one microtask: events fired immediately
 * after `signInWithEmailAndPassword` resolved (login/signup/app_open)
 * would write `userId: "guest"` even though `auth.currentUser` was
 * already set, and Firestore rules — which check `request.auth.uid` —
 * would deny the write with "Missing or insufficient permissions".
 *
 * `logEvent` now reads from `auth.currentUser` directly, which is the
 * same source Firestore rules use, so the two can't disagree.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function setAnalyticsUser(_userId: string | null) {
  // intentionally empty
}

/**
 * Universal context attached to every event. Computed at call time rather
 * than at module load so values like locale and session_id stay correct
 * as the user moves through the app.
 *
 * `app_version` uses `Constants.expoConfig.version` — the marketing version
 * (`expo.version` in app.json) baked into whatever JS bundle the device is
 * running. This is the "code version" the user is on: it updates with an OTA,
 * so a 1.3.0 binary that received the 1.3.1 bundle reports "1.3.1". (We
 * deliberately do NOT use the native binary version here — it wouldn't move
 * on an OTA — nor runtimeVersion, which is the OTA-channel key and can lag
 * the marketing version.)
 *
 * `country` is parsed out of the locale string (e.g. "en-US" → "US").
 * Falls back to null when only the language is available (e.g. "en").
 */
function getBaseProps(): Record<string, string | null> {
  let locale: string | null = null;
  try {
    locale = Intl.DateTimeFormat().resolvedOptions().locale ?? null;
  } catch {
    locale = null;
  }
  const country =
    locale && locale.includes("-") ? locale.split("-")[1] : null;

  // device_id: stable per-install UUID, hydrated at App.tsx startup.
  // Empty string before hydration; the funnel query treats "" as
  // un-attributable (counts the event, doesn't filter) so worst case
  // is parity with pre-device-id behavior.
  const deviceId = getDeviceId();

  return {
    platform: Platform.OS,
    os_version: String(Platform.Version ?? ""),
    app_version: (Constants.expoConfig?.version as string | undefined) ?? null,
    locale,
    country,
    session_id: getSessionId(),
    device_id: deviceId || null,
  };
}

/* ────────────────── auth-resolution gate ──────────────────
 *
 * Firebase restores the signed-in user from persistent storage
 * asynchronously: for the first beat of a cold launch `auth.currentUser` is
 * null even for a user who has been logged in for months. Any event fired in
 * that window was stamped `userId: "guest"` and became invisible to every
 * per-user query.
 *
 * That was not hypothetical. Measured on prod 2026-07-31: of 1,634 `app_open`
 * events, 96.6% were attributed to "guest" — and of the 1,283 fired with
 * `source: "cold_launch"`, **100% were "guest" and zero carried a real uid**.
 * 38% of `screen_view` was lost the same way, since the first screens render
 * before auth resolves. `swipe` was 0% guest, because swiping happens much
 * later in a session. The visible symptom was retention that looked
 * impossibly low (D1 ~6%) — we were counting returning users as churned
 * because their return events landed under "guest".
 *
 * Fix: hold events in memory until Firebase has resolved auth state once,
 * then flush with the userId that is actually known. `onAuthStateChanged`
 * fires exactly once for the logged-out case too, so genuine guests flush
 * immediately and are still recorded as "guest" — which is correct for them.
 */

/** Events logged before auth resolves, flushed once it does. */
const pendingEvents: Array<{ name: AnalyticsEventName; props: Record<string, unknown> }> = [];
let authResolved = false;

/**
 * Cap the buffer so a pathological startup can't grow it without bound.
 * Well above any realistic pre-auth burst (a cold launch fires a handful of
 * events); overflow drops the oldest so the most recent context survives.
 */
const MAX_PENDING_EVENTS = 100;

/**
 * Backstop: if auth never resolves (offline cold start with a corrupt
 * persistence layer, say), flush anyway rather than silently dropping the
 * session. Losing attribution is bad; losing the events entirely is worse.
 */
const AUTH_RESOLVE_TIMEOUT_MS = 8000;

function writeEvent(name: AnalyticsEventName, cleanProps: Record<string, unknown>): void {
  // Env-aware: staging writes to `staging_events`, prod to `events`.
  addDoc(collection(db, col(getEnv(), "events")), {
    name,
    // Source from auth.currentUser directly so it always agrees with
    // request.auth.uid in the Firestore security rule. See the comment
    // on setAnalyticsUser above for the race this avoids.
    userId: auth.currentUser?.uid ?? "guest",
    props: cleanProps,
    // serverTimestamp for queued events too: the buffer drains in well under
    // a second, and a consistent clock source matters far more to day-bucketed
    // retention than sub-second ordering (screen_view carries previous_screen
    // explicitly, so sequence is recoverable without timestamps).
    timestamp: serverTimestamp(),
  }).catch((err) => {
    // Swallow — analytics must never break the app
    if (__DEV__) console.warn("[analytics] log failed:", name, err?.message);
  });
}

function markAuthResolved(): void {
  if (authResolved) return;
  authResolved = true;
  // splice so a write that re-enters logEvent can't double-send
  const queued = pendingEvents.splice(0, pendingEvents.length);
  for (const e of queued) writeEvent(e.name, e.props);
}

// Self-initializing: importing this module arms the gate, so no caller has to
// remember to wire it up. Wrapped defensively — analytics must never be the
// reason the app fails to boot.
try {
  // `unsub` is declared with let and assigned after, then null-checked inside
  // the callback: if Firebase ever invokes the listener synchronously, reading
  // a `const` from the callback would throw on the temporal dead zone. The
  // pendingUnsub flag covers that case by unsubscribing right after we get it.
  let unsub: (() => void) | null = null;
  let resolvedBeforeSubscribed = false;
  unsub = onAuthStateChanged(auth, () => {
    markAuthResolved();
    // One resolution is all we need; later sign-in/sign-out transitions are
    // picked up by reading auth.currentUser at write time.
    if (unsub) unsub();
    else resolvedBeforeSubscribed = true;
  });
  if (resolvedBeforeSubscribed) unsub();

  const t = setTimeout(markAuthResolved, AUTH_RESOLVE_TIMEOUT_MS);
  // Don't hold the JS runtime open on the backstop timer if the host supports it.
  (t as unknown as { unref?: () => void })?.unref?.();
} catch (err) {
  if (__DEV__) console.warn("[analytics] auth gate init failed:", (err as Error)?.message);
  // Fail open: never let an analytics init problem strand events in the buffer.
  markAuthResolved();
}

export function logEvent(
  name: AnalyticsEventName,
  props: Record<string, string | number | boolean | null | undefined> = {}
): void {
  // Strip undefined so Firestore doesn't reject the doc
  const cleanProps: Record<string, unknown> = { ...getBaseProps() };
  for (const [k, v] of Object.entries(props)) {
    if (v !== undefined) cleanProps[k] = v;
  }
  // Reserved slot for A/B test variants. Empty for now; populating it
  // later requires no schema migration on the events collection.
  if (!("experiments" in cleanProps)) cleanProps.experiments = {};

  // Base props (session_id, app_version, locale…) are captured now, at call
  // time, so a queued event still describes the moment it happened. Only the
  // userId is deliberately deferred to flush time.
  if (!authResolved) {
    if (pendingEvents.length >= MAX_PENDING_EVENTS) pendingEvents.shift();
    pendingEvents.push({ name, props: cleanProps });
    return;
  }

  writeEvent(name, cleanProps);
}
