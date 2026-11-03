"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";

const APP_STORE_URL = "https://apps.apple.com/us/app/trace-travel/id6760838076";
const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=co.tracetravel.aiapp";
const PROD_API = "https://api-7l7vojyykq-uc.a.run.app";
const STAGING_API = "https://apistaging-7l7vojyykq-uc.a.run.app";

/** Longest we hold someone on this page waiting for the click to record. */
const CLICK_TIMEOUT_MS = 2500;

type Device = "ios" | "android" | "other";

function detectDevice(ua: string): Device {
  if (/iPhone|iPad|iPod/.test(ua)) return "ios";
  if (/Android/.test(ua)) return "android";
  return "other";
}

/**
 * Creator link — subscribe.tracetravel.co/r/<code>. Public, no auth.
 *
 * Records the click with the Cloud Function from the visitor's browser, so
 * the app's first-open check (also from the phone, to the same host) sees
 * the same IP and can credit the creator. Then sends phones straight to
 * their store. Desktop visitors get both store buttons.
 *
 * The click is recorded before the redirect, not in parallel: a navigation
 * away can cancel an in-flight request. It's capped so a slow API never
 * strands anyone here.
 *
 * `?env=staging` records against the staging function, for testing
 * (`?env=local` hits a local server on 3012 under `next dev`).
 */
export default function CreatorLinkPage() {
  const { code } = useParams<{ code: string }>();
  const [device, setDevice] = useState<Device>("other");
  const [creatorName, setCreatorName] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!code) return;
    const dev = detectDevice(navigator.userAgent);
    setDevice(dev);
    const env = new URLSearchParams(window.location.search).get("env");
    const api =
      env === "staging"
        ? STAGING_API
        : env === "local" && process.env.NODE_ENV === "development"
          ? "http://localhost:3012"
          : PROD_API;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CLICK_TIMEOUT_MS);
    fetch(`${api}/affiliate/click`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
      signal: controller.signal,
      keepalive: true,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { name?: string } | null) => {
        if (data?.name) setCreatorName(data.name);
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        setDone(true);
        if (dev === "ios") window.location.href = APP_STORE_URL;
        if (dev === "android") {
          // Play passes `referrer` through to the install, so a future build
          // can read the code exactly instead of matching by IP.
          const referrer = encodeURIComponent(`utm_source=affiliate&utm_campaign=${code}`);
          window.location.href = `${PLAY_STORE_URL}&referrer=${referrer}`;
        }
      });
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [code]);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-white px-6">
      <div className="flex w-full max-w-sm flex-col items-center gap-4 text-center">
        <img src="/Bluelogo.png" alt="Trace" width={64} height={64} className="rounded-2xl shadow-sm" />
        <h1 className="text-2xl font-black text-gray-900">
          {creatorName ? `${creatorName} sent you to Trace` : "Trace"}
        </h1>
        <p className="text-gray-600">
          Swipe the best flight deals from your home airport. Save the ones you&apos;d actually take.
        </p>

        {device !== "other" && !done && <p className="text-sm text-gray-400">Opening the store…</p>}

        {(device === "other" || done) && (
          <div className="mt-2 flex w-full flex-col gap-3">
            {device !== "android" && (
              <a
                href={APP_STORE_URL}
                className="w-full rounded-xl bg-gray-900 px-4 py-3 font-semibold text-white"
              >
                Download on the App Store
              </a>
            )}
            {device !== "ios" && (
              <a
                href={PLAY_STORE_URL}
                className="w-full rounded-xl bg-gray-900 px-4 py-3 font-semibold text-white"
              >
                Get it on Google Play
              </a>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
