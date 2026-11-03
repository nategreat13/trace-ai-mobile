import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  listAffiliates,
  createAffiliate,
  setAffiliateActive,
  getAffiliateStats,
} from "@/lib/affiliates";
import { logAuditEvent } from "@/lib/audit";
import { getAdminEnv } from "@/lib/env";
import { formatDate } from "@/lib/format";

export const dynamic = "force-dynamic";

const LINK_BASE = "https://subscribe.tracetravel.co/r/";

async function createAction(formData: FormData) {
  "use server";
  const env = await getAdminEnv();
  const code = (formData.get("code") as string | null) ?? "";
  const name = (formData.get("name") as string | null) ?? "";
  const note = (formData.get("note") as string | null)?.trim() || null;
  let created: string;
  try {
    created = await createAffiliate(env, { code, name, note });
    await logAuditEvent(env, "affiliate.create", created, { name });
  } catch (err: any) {
    redirect(`/affiliates?error=${encodeURIComponent(err?.message ?? "create_failed")}`);
  }
  revalidatePath("/affiliates");
  redirect(`/affiliates?created=${encodeURIComponent(created)}`);
}

async function setActiveAction(formData: FormData) {
  "use server";
  const env = await getAdminEnv();
  const code = formData.get("code") as string;
  const active = formData.get("active") === "true";
  if (!code) return;
  await setAffiliateActive(env, code, active);
  await logAuditEvent(env, active ? "affiliate.enable" : "affiliate.disable", code);
  revalidatePath("/affiliates");
}

const usd = (n: number) => `$${n.toFixed(2)}`;

export default async function AffiliatesPage({
  searchParams,
}: {
  searchParams: Promise<{ created?: string; error?: string }>;
}) {
  const params = await searchParams;
  const env = await getAdminEnv();
  const affiliates = await listAffiliates(env);
  const rows = await Promise.all(affiliates.map((a) => getAffiliateStats(env, a)));

  return (
    <div className="max-w-6xl mx-auto">
      <header className="mb-6">
        <h1 className="text-3xl font-bold text-gray-900">Affiliates</h1>
        <p className="text-sm text-gray-500 mt-1">
          Creator links. Someone who taps a creator&apos;s link and installs within the hour is
          credited to them automatically; anyone can also type the code in the app. Every payment
          on that account then counts for the creator. Amounts are what customers paid in USD,
          before Apple&apos;s or Google&apos;s cut.
        </p>
      </header>

      {params?.created && (
        <div className="mb-4 px-4 py-3 bg-green-50 border border-green-200 text-green-800 text-sm rounded-lg">
          Creator added. Their link:{" "}
          <code className="font-mono font-semibold">
            {LINK_BASE}
            {params.created.toLowerCase()}
          </code>
        </div>
      )}
      {params?.error && (
        <div className="mb-4 px-4 py-3 bg-red-50 border border-red-200 text-red-800 text-sm rounded-lg">
          {params.error.replace(/_/g, " ")}
        </div>
      )}

      <section className="bg-white rounded-xl border border-gray-200 p-6 mb-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-4">Add a creator</h2>
        <form action={createAction} className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Code</label>
            <input
              type="text"
              name="code"
              required
              placeholder="e.g. JESS"
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-gray-900 font-mono uppercase"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">
              Name (shown to their followers)
            </label>
            <input
              type="text"
              name="name"
              required
              placeholder="e.g. Jess"
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-gray-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Note (optional)</label>
            <input
              type="text"
              name="note"
              placeholder="e.g. Instagram, via Jordan"
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-gray-900"
            />
          </div>
          <div className="md:col-span-3">
            <button
              type="submit"
              className="px-4 py-2 bg-rose-500 hover:bg-rose-600 text-white font-medium rounded-lg"
            >
              Add creator
            </button>
          </div>
        </form>
      </section>

      <section className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
        <div className="px-6 py-4 border-b border-gray-200">
          <h2 className="text-lg font-semibold text-gray-900">Creators ({rows.length})</h2>
        </div>
        {rows.length === 0 ? (
          <div className="px-6 py-12 text-center text-gray-500 text-sm">No creators yet. Add one above.</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-600 text-xs uppercase tracking-wider">
              <tr>
                <th className="px-6 py-3 text-left font-medium">Creator</th>
                <th className="px-4 py-3 text-right font-medium">Clicks</th>
                <th className="px-4 py-3 text-right font-medium">Installs via link</th>
                <th className="px-4 py-3 text-right font-medium">Typed code</th>
                <th className="px-4 py-3 text-right font-medium">Trials</th>
                <th className="px-4 py-3 text-right font-medium">Payers</th>
                <th className="px-4 py-3 text-right font-medium">Paid</th>
                <th className="px-4 py-3 text-right font-medium">Refunded</th>
                <th className="px-4 py-3 text-left font-medium">Status</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.code} className={"border-t border-gray-100 align-top " + (a.active ? "" : "bg-gray-50/50")}>
                  <td className="px-6 py-3">
                    <Link
                      href={`/affiliates/${encodeURIComponent(a.code)}`}
                      className="font-semibold text-rose-600 hover:text-rose-700"
                    >
                      {a.name}
                    </Link>
                    <div className="font-mono text-[11px] text-gray-400 mt-0.5">
                      {LINK_BASE}
                      {a.code.toLowerCase()}
                    </div>
                    <div className="text-[11px] text-gray-400">
                      added {formatDate(a.createdAt)}
                      {a.note ? ` · ${a.note}` : ""}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{a.clicks}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{a.linkInstalls}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{a.codeEntries}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{a.trials}</td>
                  <td className="px-4 py-3 text-right tabular-nums font-semibold">{a.payers}</td>
                  <td className="px-4 py-3 text-right tabular-nums font-semibold">{usd(a.paidUsd)}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-gray-500">
                    {a.refundedUsd ? usd(a.refundedUsd) : "—"}
                  </td>
                  <td className="px-4 py-3">
                    <span className={"text-xs font-semibold " + (a.active ? "text-green-700" : "text-gray-400")}>
                      {a.active ? "active" : "disabled"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <form action={setActiveAction}>
                      <input type="hidden" name="code" value={a.code} />
                      <input type="hidden" name="active" value={a.active ? "false" : "true"} />
                      <button
                        type="submit"
                        className={"text-xs " + (a.active ? "text-amber-600 hover:text-amber-700" : "text-green-600 hover:text-green-700")}
                      >
                        {a.active ? "Disable" : "Enable"}
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <p className="text-xs text-gray-400 mt-4">
        Disabling a creator stops new clicks and codes from being credited; people they already
        brought in stay theirs. Commission isn&apos;t calculated here yet: the terms (share of gross
        or net, how long it lasts) are still being decided.
      </p>
    </div>
  );
}
