"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase/client";
import { documentLinks } from "@/lib/actions/documents";
import { attachQuoteFile, removeQuoteFile, saveQuoteFollowup, sendQuoteFile, setQuoteFollowStatus, startQuoteFileUpload } from "@/lib/actions/quote-files";
import { FILE_KIND, FOLLOW_STATUS, QUOTE_STATUS, fileKind, type FollowStatus, type QuoteFile, type QuoteStatus } from "@/lib/quotes";
import { Modal } from "@/components/ui";
import { Icon } from "@/components/kit";
import { Preview, fileSize } from "../documents/documents";
import { fmtDay, toLocalInput } from "@/lib/dates";

type Link = { id: string; url: string; name: string; mime: string };

function saveAs(url: string) {
  const a = document.createElement("a");
  a.href = url; a.rel = "noopener"; a.style.display = "none";
  document.body.appendChild(a); a.click(); a.remove();
}

/** Preview modal shared by the chips and the panel. */
function usePreview() {
  const [preview, setPreview] = useState<Link | null>(null);
  const [err, setErr] = useState<string>();
  async function open(id: string) {
    setErr(undefined);
    const r = await documentLinks([id], false);
    if (r.error || !r.links?.[0]) { setErr(r.error ?? "Could not open the file"); return; }
    setPreview(r.links[0]);
  }
  async function download(id: string) {
    const r = await documentLinks([id], true);
    if (r.error || !r.links?.[0]) { setErr(r.error ?? "Could not download the file"); return; }
    saveAs(r.links[0].url);
  }
  const modal = (
    <Modal open={!!preview} onClose={() => setPreview(null)} title={preview?.name ?? "Preview"} wide>
      {preview && <Preview {...preview} onDownload={() => download(preview.id)} />}
    </Modal>
  );
  return { open, download, modal, err };
}

/** Small file chips for the quotes list: 📄 PDF · 🎬 Video ×2 … click to open. */
export function QuoteFileChips({ files }: { files: QuoteFile[] }) {
  const p = usePreview();
  if (!files.length) return <span className="text-xs text-slate-400">—</span>;
  return (
    <div className="flex max-w-[260px] flex-wrap gap-1">
      {files.map((f) => {
        const k = FILE_KIND[fileKind(f)];
        return (
          <button key={f.id} type="button" title={`${f.file_name} · ${fileSize(Number(f.size))}`} onClick={() => p.open(f.id)}
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 hover:opacity-80 ${k.cls}`}>
            <span aria-hidden>{k.emoji}</span>{k.label}
          </button>
        );
      })}
      {p.err && <span className="text-[11px] text-red-600">{p.err}</span>}
      {p.modal}
    </div>
  );
}

/** "Files" card on the quotation page: upload, preview, download, send on WhatsApp, remove. */
export function QuoteFilesPanel({ quoteId, files, canEdit, canSend, meId, admin }: {
  quoteId: string; files: QuoteFile[]; canEdit: boolean; canSend: boolean; meId: string; admin: boolean;
}) {
  const router = useRouter();
  const p = usePreview();
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>();
  const [pending, start] = useTransition();

  async function upload(list: FileList | null) {
    if (!list?.length) return;
    setMsg(undefined);
    try {
      for (const f of Array.from(list)) {
        setBusy(`Uploading ${f.name} (${fileSize(f.size)})…`);
        const s = await startQuoteFileUpload(quoteId, f.name, f.size);
        if (s.error || !s.path || !s.token) { setMsg({ error: s.error ?? "Upload failed" }); return; }
        const up = await getBrowserClient().storage.from("lb-docs").uploadToSignedUrl(s.path, s.token, f, { contentType: f.type || "application/octet-stream" });
        if (up.error) { setMsg({ error: `Upload failed: ${up.error.message}` }); return; }
        const r = await attachQuoteFile(quoteId, s.path, "");
        if (r.error) { setMsg({ error: r.error }); return; }
      }
      setMsg({ ok: list.length > 1 ? `${list.length} files added.` : "File added." });
      router.refresh();
    } catch (e) {
      setMsg({ error: `Upload failed: ${e instanceof Error ? e.message : "network error"}` });
    } finally { setBusy(null); }
  }

  const run = (fn: () => Promise<{ error?: string; ok?: string }>) => start(async () => { const r = await fn(); setMsg(r); router.refresh(); });

  return (
    <section className="card p-4">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="mr-auto text-sm font-semibold text-navy-900">Files · proposal, video, images</h2>
        {canEdit && <button className="btn-primary btn-sm" disabled={!!busy} onClick={() => ref.current?.click()}><Icon name="upload" className="h-4 w-4" /> Add files</button>}
        <input ref={ref} type="file" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
      </div>
      {!files.length ? (
        <p className="text-xs text-slate-500">No files yet. Add the proposal PDF, demo video or screenshots you sent this customer, so the whole team can see and resend them.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {files.map((f) => {
            const k = FILE_KIND[fileKind(f)];
            const mine = admin || f.created_by === meId;
            return (
              <li key={f.id} className="flex items-center gap-2 py-2">
                <button type="button" onClick={() => p.open(f.id)} className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg text-lg ring-1 ${k.cls}`} title="Preview">{k.emoji}</button>
                <button type="button" onClick={() => p.open(f.id)} className="min-w-0 flex-1 text-left">
                  <div className="truncate text-sm font-medium text-navy-900 hover:underline">{f.file_name}</div>
                  <div className="text-[11px] text-slate-500">{k.label} · {fileSize(Number(f.size))} · {fmtDay(f.created_at)}</div>
                </button>
                <div className="flex shrink-0 gap-1">
                  <IconBtn icon="eye" title="Preview" tone="bg-teal-500" onClick={() => p.open(f.id)} />
                  <IconBtn icon="download" title="Download" tone="bg-violet-600" onClick={() => p.download(f.id)} />
                  {canSend && <IconBtn icon="send" title="Send on WhatsApp" tone="bg-brand-600" disabled={pending}
                    onClick={() => run(() => sendQuoteFile(f.id))} />}
                  {canEdit && mine && <IconBtn icon="trash" title="Remove" tone="bg-red-500" disabled={pending}
                    onClick={() => confirm(`Remove ${f.file_name} from this quotation? It will be deleted.`) && run(() => removeQuoteFile(f.id))} />}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {busy && <p className="mt-2 text-xs text-slate-600">{busy}</p>}
      {(msg?.error || msg?.ok || p.err) && (
        <p role="status" className={`mt-2 rounded px-2 py-1 text-xs ${msg?.error || p.err ? "bg-red-50 text-red-700" : "bg-brand-50 text-brand-700"}`}>{msg?.error ?? p.err ?? msg?.ok}</p>
      )}
      <p className="mt-2 text-[11px] text-slate-400">Files are also saved in Documents, so you can send them from any chat with “Select from Documents”.</p>
      {p.modal}
    </section>
  );
}

function IconBtn({ icon, title, tone, onClick, disabled }: { icon: string; title: string; tone: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} disabled={disabled}
      className={`grid h-7 w-7 place-items-center rounded-full text-white shadow-sm hover:opacity-90 disabled:opacity-50 ${tone}`}>
      <Icon name={icon} className="h-3.5 w-3.5" />
    </button>
  );
}

/** Follow-up button + modal: quotation status, remark (saved as a lead note) and next follow-up. */
export function QuoteFollowup({ quoteId, docNo, status, due, compact = false }: {
  quoteId: string; docNo: string; status: QuoteStatus; due: string | null; compact?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<string>(status);
  const [remark, setRemark] = useState("");
  const [when, setWhen] = useState("");
  const [err, setErr] = useState<string>();
  const [pending, start] = useTransition();
  const canStatus = status !== "paid";

  function show() { setSt(status); setRemark(""); setWhen(toLocalInput(due)); setErr(undefined); setOpen(true); }
  function save() {
    start(async () => {
      const r = await saveQuoteFollowup(quoteId, { remark, due: when !== toLocalInput(due) ? when : "", status: canStatus && st !== status ? st : "" });
      if (r.error) { setErr(r.error); return; }
      setOpen(false);
      router.refresh();
    });
  }
  const quick = (days: number) => {
    const d = new Date(Date.now() + days * 86400000);
    d.setHours(11, 0, 0, 0);
    setWhen(toLocalInput(d.toISOString()));
  };

  return (
    <>
      <button type="button" onClick={show} className={compact ? "btn-ghost btn-sm whitespace-nowrap" : "btn-ghost"} title="Remark, follow-up date, status">
        <Icon name="calendar" className="h-4 w-4" /> {compact ? "Follow-up" : "Follow-up & remark"}
      </button>
      <Modal open={open} onClose={() => !pending && setOpen(false)} title={`Follow-up · ${docNo}`}>
        <div className="space-y-3 text-sm">
          {canStatus && (
            <label className="block font-medium text-slate-700">Quotation status
              <select className="input mt-1" value={st} onChange={(e) => setSt(e.target.value)}>
                {(["draft", "sent", "accepted", "rejected", "cancelled"] as QuoteStatus[]).map((k) => <option key={k} value={k}>{QUOTE_STATUS[k].label}</option>)}
              </select>
            </label>
          )}
          <label className="block font-medium text-slate-700">Remark
            <textarea className="input mt-1" rows={3} maxLength={1500} placeholder="e.g. Called, wants demo on Tuesday. Price OK, asking for 2 more users." value={remark} onChange={(e) => setRemark(e.target.value)} />
            <span className="text-[11px] font-normal text-slate-500">Saved on the lead too (Remark column and history).</span>
          </label>
          <div>
            <label className="block font-medium text-slate-700">Next follow-up
              <input type="datetime-local" className="input mt-1" value={when} onChange={(e) => setWhen(e.target.value)} />
            </label>
            <div className="mt-1 flex flex-wrap gap-1">
              {[["Tomorrow", 1], ["In 2 days", 2], ["In 3 days", 3], ["Next week", 7]].map(([l, d]) => (
                <button key={l} type="button" className="rounded-full bg-slate-100 px-2 py-0.5 text-xs hover:bg-slate-200" onClick={() => quick(Number(d))}>{l}</button>
              ))}
            </div>
            <span className="text-[11px] text-slate-500">Shows in Follow-ups and the lead&apos;s reminders.</span>
          </div>
          {err && <p className="rounded bg-red-50 px-2 py-1 text-red-700">{err}</p>}
          <div className="flex justify-end gap-2">
            <button className="btn btn-sm border border-slate-300" onClick={() => setOpen(false)} disabled={pending}>Cancel</button>
            <button className="btn-primary btn-sm" onClick={save} disabled={pending}>{pending ? "Saving…" : "Save"}</button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/** "Share on WhatsApp": opens WhatsApp (app or web) with a ready message that has public links to
 *  the quotation and its proposal PDF / videos. Works from your own WhatsApp, so the 24-hour
 *  window of the API does not apply. Links only open files of this quotation. */
export function WhatsAppShare({ phone, name, docNo, total, shareBase, files, compact = false }: {
  phone: string | null; name: string | null; docNo: string; total: string; shareBase: string; files: QuoteFile[]; compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  function build() {
    const lines = [`Namaste${name ? ` ${name}` : ""} 🙏`, "", `Lead Box ki taraf se aapka quotation *${docNo}* (${total} + GST):`];
    const pdfs = files.filter((f) => fileKind(f) === "pdf");
    const vids = files.filter((f) => fileKind(f) === "video");
    if (pdfs.length) pdfs.forEach((f) => lines.push(`📄 Proposal PDF: ${shareBase}/f/${f.id}`));
    else lines.push(`📄 Quotation PDF: ${shareBase}`);
    vids.forEach((f, i) => lines.push(`🎬 Video${vids.length > 1 ? ` ${i + 1}` : ""}: ${shareBase}/f/${f.id}`));
    lines.push("", "Koi sawal ho to bataiye, demo ke liye time bhi bata dijiye 🙂", "Team Lead Box · leadboxs.in");
    return lines.join("\n");
  }
  const digits = (phone ?? "").replace(/\D/g, "");
  const url = `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
  return (
    <>
      <button type="button" className={compact ? "btn-ghost btn-sm whitespace-nowrap text-emerald-700" : "btn-ghost text-emerald-700"}
        title="Share on WhatsApp" onClick={() => { setText(build()); setCopied(false); setOpen(true); }}>
        <Icon name="share" className="h-4 w-4" /> {compact ? "WhatsApp" : "Share on WhatsApp"}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title={`Share ${docNo} on WhatsApp`}>
        <div className="space-y-3 text-sm">
          <p className="text-xs text-slate-500">To: <b>{name || "Customer"}</b> {phone}. Opens your WhatsApp with this message. Links open the PDF and videos directly for the customer.</p>
          <textarea className="input font-mono text-xs" rows={12} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap justify-end gap-2">
            <button className="btn btn-sm border border-slate-300" onClick={async () => { try { await navigator.clipboard.writeText(text); setCopied(true); } catch { window.prompt("Copy this message:", text); } }}>
              {copied ? "Copied ✓" : "Copy message"}
            </button>
            <a className="btn-primary btn-sm" href={url} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>
              <Icon name="send" className="h-4 w-4" /> Open WhatsApp
            </a>
          </div>
        </div>
      </Modal>
    </>
  );
}

/** Follow-up status dropdown: Purchased / Follow up / Call back / Other. Saves on change. */
export function FollowStatusSelect({ quoteId, value }: { quoteId: string; value: FollowStatus | null }) {
  const router = useRouter();
  const [v, setV] = useState<string>(value ?? "");
  const [err, setErr] = useState<string>();
  const [pending, start] = useTransition();
  const cls = v ? FOLLOW_STATUS[v as FollowStatus].cls : "bg-white text-slate-500 ring-slate-300";
  return (
    <div>
      <select aria-label="Follow-up status" value={v} disabled={pending}
        className={`rounded-full border-0 py-1 pl-2.5 pr-7 text-xs font-semibold ring-1 focus:ring-2 focus:ring-brand-500 ${cls}`}
        onChange={(e) => {
          const nv = e.target.value; const old = v; setV(nv); setErr(undefined);
          start(async () => { const r = await setQuoteFollowStatus(quoteId, nv || null); if (r.error) { setV(old); setErr(r.error); } else router.refresh(); });
        }}>
        <option value="">Set status…</option>
        {(Object.keys(FOLLOW_STATUS) as FollowStatus[]).map((k) => <option key={k} value={k}>{FOLLOW_STATUS[k].label}</option>)}
      </select>
      {err && <div className="mt-1 max-w-[180px] text-[10px] text-red-600">{err}</div>}
    </div>
  );
}

/** Quick "+ Remark" on the quotes list (saved as a note on the lead). */
export function RemarkButton({ quoteId, docNo }: { quoteId: string; docNo: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [err, setErr] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <>
      <button type="button" className="mt-1 text-[11px] font-semibold text-brand-700 hover:underline" onClick={() => { setText(""); setErr(undefined); setOpen(true); }}>+ Remark</button>
      <Modal open={open} onClose={() => !pending && setOpen(false)} title={`Remark · ${docNo}`}>
        <div className="space-y-3 text-sm">
          <textarea autoFocus className="input" rows={4} maxLength={1500} placeholder="e.g. Call kiya, Tuesday ko demo chahiye. Price theek hai." value={text} onChange={(e) => setText(e.target.value)} />
          <p className="text-[11px] text-slate-500">Saved on the lead too (Remark column and history).</p>
          {err && <p className="rounded bg-red-50 px-2 py-1 text-red-700">{err}</p>}
          <div className="flex justify-end gap-2">
            <button className="btn btn-sm border border-slate-300" onClick={() => setOpen(false)} disabled={pending}>Cancel</button>
            <button className="btn-primary btn-sm" disabled={pending || !text.trim()} onClick={() => start(async () => {
              const r = await saveQuoteFollowup(quoteId, { remark: text });
              if (r.error) { setErr(r.error); return; }
              setOpen(false); router.refresh();
            })}>{pending ? "Saving…" : "Save remark"}</button>
          </div>
        </div>
      </Modal>
    </>
  );
}
