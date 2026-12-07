"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { pageBlocked, requireProfile, isAdmin, can } from "@/lib/auth";
import { createClient, createAdminClient, hasServiceRole } from "@/lib/supabase/server";
import { errMsg } from "@/lib/util";
import { MAX_MB } from "@/lib/inbox-send";
import { openLeadChat, quickEditLead } from "@/lib/actions/leads";
import { sendDocumentToChat } from "@/lib/actions/documents";

// Files attached to a quotation (proposal PDF, demo video, screenshots...). They are ordinary
// Documents rows (bucket lb-docs, path {company_id}/{uuid}-{name}) with quote_id set, so they
// also show in the Documents library and in the inbox "Select from Documents" picker.

const BUCKET = "lb-docs";
const MB = 1024 * 1024;
const Uuid = z.uuid();
type Result = { error?: string; ok?: string };


const cleanName = (n: string) => String(n).replace(/[^\w.\- ()&]/g, "_").slice(-120) || "file";

async function visibleQuote(id: string) {
  const { profile } = await requireProfile();
  if (!Uuid.safeParse(id).success) return { error: "Invalid quotation" } as const;
  if (!hasServiceRole()) return { error: "The server is not configured (service role key)." } as const;
  const { data: q } = await (await createClient()).from("lb_quotes").select("id,lead_id,doc_no,company_id")
    .eq("id", id).eq("company_id", profile.company_id).maybeSingle();
  if (!q) return { error: "Quotation not found" } as const;
  return { profile, q };
}

const touch = (q: { id: string; lead_id: string }) => {
  revalidatePath("/quotes");
  revalidatePath(`/quotes/${q.id}`);
  revalidatePath(`/leads/${q.lead_id}`);
  revalidatePath("/documents");
};

/** Step 1: one-time signed URL so the browser uploads straight to storage (no 4.5 MB body cap). */
export async function startQuoteFileUpload(quoteId: string, name: string, size: number): Promise<{ error?: string; path?: string; token?: string }> {
  { const blocked = await pageBlocked("quotes", "edit"); if (blocked) return { error: blocked }; }
  const o = await visibleQuote(quoteId);
  if ("error" in o) return { error: o.error };
  if (!Number.isFinite(size) || size <= 0) return { error: "File is empty" };
  if (size > MAX_MB * MB) return { error: `File is too big. The limit is ${MAX_MB} MB.` };
  const path = `${o.profile.company_id}/${randomUUID()}-${cleanName(name)}`;
  const { data, error } = await createAdminClient().storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { error: `Upload failed: ${error?.message ?? "no upload URL"}` };
  return { path: data.path, token: data.token };
}

/** Step 2: save the uploaded file against the quotation. */
export async function attachQuoteFile(quoteId: string, path: string, description: string): Promise<Result> {
  { const blocked = await pageBlocked("quotes", "edit"); if (blocked) return { error: blocked }; }
  const o = await visibleQuote(quoteId);
  if ("error" in o) return { error: o.error };
  const cid = o.profile.company_id;
  if (!path.startsWith(`${cid}/`) || path.includes("..") || path.split("/").length !== 2) return { error: "Invalid upload" };
  const st = createAdminClient().storage.from(BUCKET);
  const { data: info, error: infoErr } = await st.info(path);
  if (infoErr || !info) return { error: "Upload not found. Please choose the file again." };
  const size = Number(info.size ?? info.metadata?.size ?? 0);
  if (size > MAX_MB * MB) { await st.remove([path]); return { error: `File is too big. The limit is ${MAX_MB} MB.` }; }
  const mime = String(info.contentType ?? info.metadata?.mimetype ?? "") || "application/octet-stream";
  const file_name = path.split("/")[1].replace(/^[0-9a-f-]{36}-/, "");
  const { error } = await createAdminClient().from("lb_documents").insert({
    company_id: cid, quote_id: o.q.id, description: String(description ?? "").trim().slice(0, 300) || `${o.q.doc_no} · ${file_name}`,
    file_name, path, mime, size, created_by: o.profile.id,
  });
  if (error) { await st.remove([path]); return { error: errMsg(error) }; }
  touch(o.q);
  return { ok: "File added." };
}

/** Removes a file from the quotation. keepInLibrary=true only unlinks it (stays in Documents). */
export async function removeQuoteFile(docId: string, keepInLibrary = false): Promise<Result> {
  { const blocked = await pageBlocked("quotes", "edit"); if (blocked) return { error: blocked }; }
  const { profile } = await requireProfile();
  if (!Uuid.safeParse(docId).success) return { error: "Invalid file" };
  const db = createAdminClient();
  const { data: d } = await db.from("lb_documents").select("id,path,created_by,quote_id").eq("id", docId).eq("company_id", profile.company_id).maybeSingle();
  if (!d?.quote_id) return { error: "File not found" };
  const o = await visibleQuote(d.quote_id);
  if ("error" in o) return { error: o.error };
  if (!isAdmin(profile) && d.created_by !== profile.id) return { error: "Only the person who added it or an admin can remove this file." };
  if (keepInLibrary) {
    const { error } = await db.from("lb_documents").update({ quote_id: null, updated_at: new Date().toISOString() }).eq("id", d.id).eq("company_id", profile.company_id);
    if (error) return { error: errMsg(error) };
  } else {
    const { error } = await db.from("lb_documents").delete().eq("id", d.id).eq("company_id", profile.company_id);
    if (error) return { error: errMsg(error) };
    await db.storage.from(BUCKET).remove([d.path]);
  }
  touch(o.q);
  return { ok: "Removed." };
}

/** Sends one attached file on the lead's WhatsApp chat (24-hour window rules apply). */
export async function sendQuoteFile(docId: string, caption?: string): Promise<Result> {
  const { profile } = await requireProfile();
  if (!can(profile, "chats.send")) return { error: "You don't have permission to send WhatsApp messages." };
  if (!Uuid.safeParse(docId).success) return { error: "Invalid file" };
  const { data: d } = await createAdminClient().from("lb_documents").select("id,quote_id,file_name").eq("id", docId).eq("company_id", profile.company_id).maybeSingle();
  if (!d?.quote_id) return { error: "File not found" };
  const o = await visibleQuote(d.quote_id);
  if ("error" in o) return { error: o.error };
  const chat = await openLeadChat(o.q.lead_id);
  if (chat.error || !chat.id) return { error: chat.error ?? "No WhatsApp chat for this lead." };
  const r = await sendDocumentToChat(chat.id, randomUUID(), d.id, String(caption ?? "").slice(0, 1024));
  if (r.error) return { error: /24-hour/.test(r.error) ? "WhatsApp 24-hour window is closed for this customer. Send a template first, then the file." : r.error };
  touch(o.q);
  return { ok: `${d.file_name} sent on WhatsApp.` };
}

/** Follow-up from the quotes page: writes to the LEAD (remark = a note, next follow-up), so it
 *  also shows on the lead page, Follow-ups and the leads list. Optional quote status change. */
export async function saveQuoteFollowup(quoteId: string, input: { remark?: string; due?: string; status?: string }): Promise<Result> {
  { const blocked = await pageBlocked("quotes", "edit"); if (blocked) return { error: blocked }; }
  const o = await visibleQuote(quoteId);
  if ("error" in o) return { error: o.error };
  const remark = String(input.remark ?? "").trim();
  const due = String(input.due ?? "").trim();
  const status = String(input.status ?? "");
  if (!remark && !due && !status) return { error: "Write a remark, pick a follow-up date or change the status." };
  if (status) {
    if (!["draft", "sent", "accepted", "rejected", "cancelled"].includes(status)) return { error: "Invalid status" };
    const { data: cur } = await createAdminClient().from("lb_quotes").select("status").eq("id", o.q.id).maybeSingle();
    if (cur && cur.status !== status) {
      if (cur.status === "paid") return { error: "Already paid." };
      const { error } = await createAdminClient().from("lb_quotes").update({ status, updated_at: new Date().toISOString() }).eq("id", o.q.id).eq("company_id", o.profile.company_id);
      if (error) return { error: errMsg(error) };
    }
  }
  if (remark) {
    const r = await quickEditLead(o.q.lead_id, { kind: "remark", text: `${o.q.doc_no}: ${remark}` });
    if (r.error) return { error: r.error };
  }
  if (due) {
    const r = await quickEditLead(o.q.lead_id, { kind: "followup", due });
    if (r.error) return { error: r.error };
  }
  touch(o.q);
  revalidatePath("/followups");
  return { ok: "Saved." };
}

/** Follow-up status dropdown (Purchased / Follow up / Call back / Other). Purchased also marks a
 *  draft/sent quotation as Accepted. */
export async function setQuoteFollowStatus(quoteId: string, value: string | null): Promise<Result> {
  { const blocked = await pageBlocked("quotes", "edit"); if (blocked) return { error: blocked }; }
  const o = await visibleQuote(quoteId);
  if ("error" in o) return { error: o.error };
  const v = value || null;
  if (v && !["purchased", "follow_up", "call_back", "other"].includes(v)) return { error: "Invalid status" };
  const db = createAdminClient();
  const { error } = await db.from("lb_quotes").update({ follow_status: v, updated_at: new Date().toISOString() }).eq("id", o.q.id).eq("company_id", o.profile.company_id);
  if (error) return { error: /follow_status/.test(error.message) ? "Database update pending: run the quote follow-status SQL first." : errMsg(error) };
  if (v === "purchased") await db.from("lb_quotes").update({ status: "accepted" }).eq("id", o.q.id).eq("company_id", o.profile.company_id).in("status", ["draft", "sent"]);
  touch(o.q);
  return { ok: "Saved." };
}
