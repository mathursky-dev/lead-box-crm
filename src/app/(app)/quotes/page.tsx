import Link from "next/link";
import { headers } from "next/headers";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PageHeader, Empty } from "@/components/static";
import { Kpi } from "@/components/kit";
import { FOLLOW_STATUS, KIND_LABEL, QUOTE_FILE_COLS, QUOTE_STATUS, inr, type FollowStatus, type QuoteFile, type QuoteKind, type QuoteStatus } from "@/lib/quotes";
import { fmtDay, fmtDateTime, istDate, istMidnight } from "@/lib/dates";
import { FollowStatusSelect, QuoteFileChips, QuoteFollowup, RemarkButton, WhatsAppShare } from "./files-ui";

export const metadata = { title: "Quotes & Invoices" };

type SP = { kind?: string; status?: string; q?: string; page?: string; fu?: string; fs?: string };
const PER = 50;

export default async function QuotesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { profile } = await requireProfile();
  const sb = await createClient();
  const kind = sp.kind === "quotation" || sp.kind === "invoice" ? sp.kind : "";
  const status = sp.status && sp.status in QUOTE_STATUS ? sp.status : "";
  const term = String(sp.q ?? "").replace(/[%_,()\\*]/g, " ").trim().slice(0, 60);
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);

  const fs = sp.fs && sp.fs in FOLLOW_STATUS ? sp.fs : sp.fs === "none" ? "none" : "";
  const fu = sp.fu === "due" || sp.fu === "none" ? sp.fu : "";
  const endToday = new Date(istMidnight(istDate()).getTime() + 86400000).toISOString();

  // Search by number, customer name or phone.
  let custIds: string[] = [];
  if (term) {
    const digits = term.replace(/\D/g, "");
    let cq = sb.from("lb_customers").select("id").eq("company_id", profile.company_id).limit(200);
    cq = digits.length >= 4 ? cq.or(`name.ilike.%${term}%,phone_e164.ilike.%${digits}%`) : cq.ilike("name", `%${term}%`);
    custIds = ((await cq).data ?? []).map((c) => c.id);
  }

  const LEAD = fu ? "lead:lb_leads!inner" : "lead:lb_leads";
  let qy = sb.from("lb_quotes").select(`id,kind,doc_no,status,issue_date,valid_until,total,amount_paid,lead_id,sent_at,public_token,${LEAD}(lead_no,remark,remark_at,next_followup_at,status_category,customer:lb_customers(name,phone_e164))`, { count: "exact" })
    .eq("company_id", profile.company_id).order("issue_date", { ascending: false }).order("created_at", { ascending: false }).range((page - 1) * PER, page * PER - 1);
  if (kind) qy = qy.eq("kind", kind);
  if (status) qy = qy.eq("status", status);
  if (term) qy = custIds.length ? qy.or(`doc_no.ilike.%${term}%,customer_id.in.(${custIds.join(",")})`) : qy.ilike("doc_no", `%${term}%`);
  if (fs === "none") qy = qy.is("follow_status", null);
  else if (fs) qy = qy.eq("follow_status", fs);
  if (fu === "due") qy = qy.lt("lead.next_followup_at", endToday).not("status", "in", "(paid,cancelled,rejected)");
  if (fu === "none") qy = qy.is("lead.next_followup_at", null).not("status", "in", "(paid,cancelled,rejected)");
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10);
  const [{ data, count, error }, { data: month }, { data: links }, { data: open }] = await Promise.all([
    qy,
    sb.from("lb_quotes").select("kind,total,amount_paid,status").eq("company_id", profile.company_id).gte("issue_date", monthStart).neq("status", "cancelled"),
    sb.from("lb_payment_links").select("amount_paid,status,paid_at").eq("company_id", profile.company_id).gte("paid_at", monthStart),
    sb.from("lb_quotes").select("total").eq("company_id", profile.company_id).eq("kind", "quotation").in("status", ["draft", "sent", "accepted"]),
  ]);
  // Files attached to the rows on this page (empty until the quote-files SQL is applied).
  const ids = (data ?? []).map((r) => r.id);
  const { data: fileRows } = ids.length
    ? await sb.from("lb_documents").select(QUOTE_FILE_COLS).eq("company_id", profile.company_id).in("quote_id", ids).order("created_at")
    : { data: [] };
  // Follow-up status read separately so the page still works before its SQL is applied.
  const { data: fsRows } = ids.length ? await sb.from("lb_quotes").select("id,follow_status").in("id", ids) : { data: [] };
  const fsBy = new Map((fsRows ?? []).map((r) => [r.id as string, (r.follow_status ?? null) as FollowStatus | null]));
  const filesBy = new Map<string, QuoteFile[]>();
  for (const f of (fileRows ?? []) as QuoteFile[]) filesBy.set(f.quote_id, [...(filesBy.get(f.quote_id) ?? []), f]);
  const h = await headers();
  const base = process.env.APP_URL || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const openValue = (open ?? []).reduce((s, q) => s + Number(q.total), 0);
  const sum = (k: QuoteKind) => (month ?? []).filter((m) => m.kind === k).reduce((s, m) => s + Number(m.total), 0);
  const paid = (links ?? []).reduce((s, l) => s + Number(l.amount_paid), 0);
  const href = (p: Partial<SP>) => `/quotes?${new URLSearchParams(Object.entries({ kind, status, q: term, fu, fs, ...p }).filter(([, v]) => v) as [string, string][])}`;
  const total = count ?? 0;

  return (
    <div>
      <PageHeader title="Quotes & Invoices" icon="files" sub="Quotations, invoices and payment links of your leads, with proposal files, remarks and follow-ups. Create one from a lead's page." />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Open quotations" value={inr(openValue)} sub={`${open?.length ?? 0} waiting for a decision`} icon="target" tone="amber" />
        <Kpi label="Quoted this month" value={inr(sum("quotation"))} icon="files" tone="green" />
        <Kpi label="Invoiced this month" value={inr(sum("invoice"))} icon="rupee" tone="blue" />
        <Kpi label="Collected online this month" value={inr(paid)} icon="wallet" tone="violet" />
      </div>
      <section className="card overflow-hidden">
        <form className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3" action="/quotes">
          <select name="kind" defaultValue={kind} className="input w-auto" aria-label="Type"><option value="">All types</option><option value="quotation">Quotations</option><option value="invoice">Invoices</option></select>
          <select name="status" defaultValue={status} className="input w-auto" aria-label="Status"><option value="">Any status</option>
            {Object.entries(QUOTE_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
          <select name="fs" defaultValue={fs} className="input w-auto" aria-label="Follow-up status"><option value="">Any follow-up status</option>
            {Object.entries(FOLLOW_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}<option value="none">Status not set</option></select>
          <select name="fu" defaultValue={fu} className="input w-auto" aria-label="Follow-up"><option value="">Any follow-up</option><option value="due">Follow-up due / overdue</option><option value="none">No follow-up set</option></select>
          <input name="q" defaultValue={term} className="input w-56" placeholder="Customer, phone or number" aria-label="Search" />
          <button className="btn-primary btn-sm">Filter</button>
          <span className="ml-auto text-sm text-slate-500">{total} document{total === 1 ? "" : "s"}</span>
        </form>
        {error ? <p className="p-4 text-sm text-red-600">Quotes are not set up yet (database update pending).</p> : !data?.length ? (
          <Empty title="No quotations yet" icon="files">Open a lead and click <b>+ Quotation</b> to make one.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1100px] text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2">Customer</th><th className="px-4 py-2">Quotation</th><th className="px-4 py-2 text-right">Price</th>
                  <th className="px-4 py-2">Status</th><th className="px-4 py-2">Remark</th><th className="px-4 py-2">Next follow-up</th>
                  <th className="px-4 py-2">Files</th><th className="px-4 py-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.map((r) => {
                  const l = r.lead as unknown as { lead_no: number; remark: string | null; remark_at: string | null; next_followup_at: string | null; status_category: string; customer: { name: string | null; phone_e164: string } } | null;
                  const st = QUOTE_STATUS[r.status as QuoteStatus];
                  const closed = ["paid", "cancelled", "rejected"].includes(r.status);
                  const fuAt = l?.next_followup_at ?? null;
                  const overdue = !closed && fuAt != null && new Date(fuAt) < new Date(endToday);
                  return (
                    <tr key={r.id} className="align-top hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        {l ? <Link className="hover:underline" href={`/leads/${r.lead_id}`}>
                          <div className="font-semibold text-navy-900">{l.customer?.name || l.customer?.phone_e164}</div>
                          <div className="text-xs text-slate-500">{l.customer?.phone_e164} · LB-{l.lead_no}</div>
                        </Link> : "—"}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <Link className="font-semibold text-brand-700 hover:underline" href={`/quotes/${r.id}`}>{r.doc_no}</Link>
                        <div className="text-xs text-slate-500">{KIND_LABEL[r.kind as QuoteKind]} · {fmtDay(r.issue_date)}</div>
                        {r.valid_until && <div className="text-[11px] text-slate-400">{r.kind === "invoice" ? "Due" : "Valid till"} {fmtDay(r.valid_until)}</div>}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="font-semibold text-navy-900">{inr(Number(r.total))}</div>
                        {Number(r.amount_paid) > 0 && <div className="text-xs text-emerald-700">Paid {inr(Number(r.amount_paid))}</div>}
                      </td>
                      <td className="px-4 py-2.5">
                        <FollowStatusSelect quoteId={r.id} value={fsBy.get(r.id) ?? null} />
                        <div className="mt-1"><span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${st.cls}`} title="Quotation status">{st.label}</span></div>
                      </td>
                      <td className="max-w-[260px] px-4 py-2.5">
                        {l?.remark ? <><div className="line-clamp-3 whitespace-pre-wrap text-xs text-slate-700" title={l.remark}>{l.remark}</div>
                          {l.remark_at && <div className="text-[10px] text-slate-400">{fmtDateTime(l.remark_at)}</div>}</> : <span className="text-xs text-slate-400">—</span>}
                        <div><RemarkButton quoteId={r.id} docNo={r.doc_no} /></div>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        {fuAt ? <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${overdue ? "bg-red-50 text-red-700" : "bg-sky-50 text-sky-700"}`}>{overdue ? "⚠ " : ""}{fmtDateTime(fuAt)}</span>
                          : <span className="text-xs text-slate-400">{closed ? "—" : "Not set"}</span>}
                      </td>
                      <td className="px-4 py-2.5"><QuoteFileChips files={filesBy.get(r.id) ?? []} /></td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="flex flex-col items-end gap-1">
                          <QuoteFollowup compact quoteId={r.id} docNo={r.doc_no} status={r.status as QuoteStatus} due={fuAt} />
                          {r.status !== "cancelled" && <WhatsAppShare compact phone={l?.customer?.phone_e164 ?? null} name={l?.customer?.name ?? null} docNo={r.doc_no}
                            total={inr(Number(r.total))} shareBase={`${base}/q/${r.public_token}`} files={filesBy.get(r.id) ?? []} />}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {total > PER && (
          <div className="flex justify-end gap-2 border-t px-4 py-2 text-sm">
            {page > 1 && <Link className="btn-ghost btn-sm" href={href({ page: String(page - 1) })}>Prev</Link>}
            {page * PER < total && <Link className="btn-ghost btn-sm" href={href({ page: String(page + 1) })}>Next</Link>}
          </div>
        )}
      </section>
    </div>
  );
}
