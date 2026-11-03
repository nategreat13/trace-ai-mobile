import Link from "next/link";
import { notFound } from "next/navigation";
import { getAffiliate, listReferredUsers, totalsByMonth } from "@/lib/affiliates";
import { getAdminEnv } from "@/lib/env";
import { formatDate } from "@/lib/format";

export const dynamic = "force-dynamic";

const usd = (n: number) => `$${n.toFixed(2)}`;

export default async function AffiliateDetailPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const env = await getAdminEnv();
  const affiliate = await getAffiliate(env, decodeURIComponent(code));
  if (!affiliate) notFound();
  const users = await listReferredUsers(env, affiliate.code);
  const months = totalsByMonth(users);
  const unpriced = users.reduce((s, u) => s + u.unpricedPayments, 0);

  return (
    <div className="max-w-5xl mx-auto">
      <Link href="/affiliates" className="text-sm text-gray-500 hover:text-gray-700">
        ← Affiliates
      </Link>
      <header className="mt-2 mb-6">
        <h1 className="text-3xl font-bold text-gray-900">{affiliate.name}</h1>
        <p className="text-sm text-gray-500 mt-1 font-mono">
          subscribe.tracetravel.co/r/{affiliate.code.toLowerCase()} · code {affiliate.code}
          {affiliate.active ? "" : " · disabled"}
        </p>
      </header>

      <section className="bg-white rounded-xl border border-gray-200 overflow-hidden mb-6">
        <div className="px-6 py-4 border-b border-gray-200">
          <h2 className="text-lg font-semibold text-gray-900">By month (Mountain Time)</h2>
          <p className="text-xs text-gray-500 mt-0.5">
            What their customers paid, in USD before store fees, minus refunds.
          </p>
        </div>
        {months.length === 0 ? (
          <div className="px-6 py-8 text-center text-gray-500 text-sm">No payments yet.</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-600 text-xs uppercase tracking-wider">
              <tr>
                <th className="px-6 py-3 text-left font-medium">Month</th>
                <th className="px-4 py-3 text-right font-medium">Paid</th>
                <th className="px-4 py-3 text-right font-medium">Refunded</th>
                <th className="px-4 py-3 text-right font-medium">Net</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.month} className="border-t border-gray-100">
                  <td className="px-6 py-3 font-medium text-gray-900">{m.month}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{usd(m.paidUsd)}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-gray-500">
                    {m.refundedUsd ? usd(m.refundedUsd) : "—"}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums font-semibold">{usd(m.paidUsd - m.refundedUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200">
          <h2 className="text-lg font-semibold text-gray-900">People they brought in ({users.length})</h2>
        </div>
        {users.length === 0 ? (
          <div className="px-6 py-8 text-center text-gray-500 text-sm">Nobody yet.</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-600 text-xs uppercase tracking-wider">
              <tr>
                <th className="px-6 py-3 text-left font-medium">User</th>
                <th className="px-4 py-3 text-left font-medium">How</th>
                <th className="px-4 py-3 text-left font-medium">When</th>
                <th className="px-4 py-3 text-left font-medium">Trial</th>
                <th className="px-4 py-3 text-right font-medium">Payments</th>
                <th className="px-4 py-3 text-right font-medium">Paid</th>
                <th className="px-4 py-3 text-right font-medium">Refunded</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.userId} className="border-t border-gray-100">
                  <td className="px-6 py-3">
                    <Link
                      href={`/users/${encodeURIComponent(u.userId)}`}
                      className="font-mono text-xs text-rose-600 hover:text-rose-700"
                    >
                      {u.userId.slice(0, 10)}…
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-gray-600">{u.via === "link" ? "Link" : "Typed code"}</td>
                  <td className="px-4 py-3 text-gray-500 text-xs">{formatDate(u.referredAt, true)}</td>
                  <td className="px-4 py-3 text-gray-600">{u.trialStarted ? "Yes" : "—"}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{u.payments || "—"}</td>
                  <td className="px-4 py-3 text-right tabular-nums font-semibold">{u.paidUsd ? usd(u.paidUsd) : "—"}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-gray-500">
                    {u.refundedUsd ? usd(u.refundedUsd) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {unpriced > 0 && (
        <p className="text-xs text-amber-600 mt-4">
          {unpriced === 1 ? "1 payment" : `${unpriced} payments`} in a non-USD currency from before
          USD amounts were recorded {unpriced === 1 ? "isn't" : "aren't"} included above.
        </p>
      )}
    </div>
  );
}
