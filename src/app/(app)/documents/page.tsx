import { requireProfile, isAdmin } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { loadRefs } from "@/lib/data";
import { PageHeader } from "@/components/static";
import { DocumentsTable } from "./documents";
import type { Doc } from "@/lib/actions/documents";

type Folder = { id: string; name: string; files: number; size: number; docs: string[]; quoteIds: string[] };

export const metadata = { title: "Documents" };

const SIZES = [10, 20, 50, 100];

export default async function DocumentsPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string; size?: string; folder?: string }> }) {
  const sp = await searchParams;
  const { profile } = await requireProfile();
  const size = SIZES.includes(Number(sp.size)) ? Number(sp.size) : 20;
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const q = String(sp.q ?? "").slice(0, 80);
  const term = q.replace(/[%_,()\\]/g, " ").trim();

  const folder = /^[0-9a-f-]{36}$/i.test(String(sp.folder ?? "")) ? String(sp.folder) : "";
  const sb = await createClient();

  // Quotation files live in one folder per customer (company). Main list = files not linked to a quotation.
  const { data: qf } = await sb.from("lb_documents").select("quote_id,size,quote:lb_quotes(doc_no,customer_id,customer:lb_customers(name,phone_e164))")
    .eq("company_id", profile.company_id).not("quote_id", "is", null).limit(2000);
  const fmap = new Map<string, Folder>();
  for (const r of qf ?? []) {
    const q = r.quote as unknown as { doc_no: string; customer_id: string | null; customer: { name: string | null; phone_e164: string } | null } | null;
    if (!q?.customer_id) continue;
    const f = fmap.get(q.customer_id) ?? { id: q.customer_id, name: q.customer?.name || q.customer?.phone_e164 || "Customer", files: 0, size: 0, docs: [], quoteIds: [] };
    f.files++; f.size += Number(r.size);
    if (!f.docs.includes(q.doc_no)) f.docs.push(q.doc_no);
    if (r.quote_id && !f.quoteIds.includes(r.quote_id)) f.quoteIds.push(r.quote_id);
    fmap.set(q.customer_id, f);
  }
  const folders = [...fmap.values()].sort((a, b) => a.name.localeCompare(b.name));
  const open = folder ? fmap.get(folder) ?? null : null;

  // Super admins can read every company's documents through RLS, so filter to the caller's company.
  let qy = sb.from("lb_documents").select("id,description,file_name,mime,size,created_at,created_by", { count: "exact" })
    .eq("company_id", profile.company_id).order("created_at", { ascending: false }).range((page - 1) * size, page * size - 1);
  if (term) qy = qy.or(`description.ilike.%${term}%,file_name.ilike.%${term}%`);
  else if (open) qy = qy.in("quote_id", open.quoteIds);
  else if (folders.length) qy = qy.is("quote_id", null);
  const [{ data, count, error }, refs] = await Promise.all([qy, loadRefs()]);
  const users = Object.fromEntries(refs.users.map((u) => [u.id, u.full_name]));

  return (
    <>
      <PageHeader icon="files" tone="violet" title="Documents"
        sub="Your company's file library: catalogues, price lists, brochures. Send any of them from the inbox with “Select from Documents”." />
      <DocumentsTable
        docs={(data ?? []) as Doc[]} total={count ?? 0} page={page} size={size} sizes={SIZES} q={q} error={error?.message}
        users={users} meId={profile.id} admin={isAdmin(profile)}
        folders={term || open ? [] : folders.map((f) => ({ id: f.id, name: f.name, files: f.files, size: f.size, docs: f.docs }))} folder={open ? { id: open.id, name: open.name, docs: open.docs } : null}
      />
    </>
  );
}
