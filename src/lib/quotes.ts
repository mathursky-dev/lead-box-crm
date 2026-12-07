// Quotations / invoices: shared types and money maths (used by the browser builder,
// server actions and the PDF). No server-only imports here.

export type QuoteKind = "quotation" | "invoice";
export type QuoteStatus = "draft" | "sent" | "accepted" | "rejected" | "paid" | "cancelled";
export type QuoteItem = { name: string; description: string; qty: number; rate: number; tax_pct: number; hsn?: string; unit?: string };

export type Quote = {
  id: string; company_id: string; lead_id: string; kind: QuoteKind; doc_no: string; status: QuoteStatus;
  issue_date: string; valid_until: string | null; items: QuoteItem[]; subtotal: number; discount: number;
  tax_total: number; total: number; amount_paid: number; notes: string; terms: string; from_quote_id: string | null;
  public_token: string; sent_at: string | null; paid_at: string | null; created_at: string;
  buyer_gstin?: string | null; buyer_legal_name?: string | null; buyer_address?: string | null; buyer_pincode?: string | null;
  place_of_supply?: string | null; reverse_charge?: boolean; irn?: string | null; irn_ack_no?: string | null; irn_ack_date?: string | null;
  irn_signed_qr?: string | null; irn_cancelled_at?: string | null; signed_at?: string | null; signed_name?: string | null;
};

export type PayLink = {
  id: string; lead_id: string; quote_id: string | null; amount: number; description: string; short_url: string | null;
  status: "created" | "paid" | "partially_paid" | "cancelled" | "expired" | "failed"; amount_paid: number;
  paid_at: string | null; sent_at: string | null; created_at: string;
};

export const KIND_LABEL: Record<QuoteKind, string> = { quotation: "Quotation", invoice: "Invoice" };

export const QUOTE_STATUS: Record<QuoteStatus, { label: string; cls: string }> = {
  draft: { label: "Draft", cls: "bg-slate-100 text-slate-700" },
  sent: { label: "Sent", cls: "bg-sky-50 text-sky-700" },
  accepted: { label: "Accepted", cls: "bg-violet-50 text-violet-700" },
  rejected: { label: "Rejected", cls: "bg-red-50 text-red-700" },
  paid: { label: "Paid", cls: "bg-emerald-50 text-emerald-700" },
  cancelled: { label: "Cancelled", cls: "bg-slate-100 text-slate-500 line-through" },
};

export const LINK_STATUS: Record<PayLink["status"], { label: string; cls: string }> = {
  created: { label: "Awaiting payment", cls: "bg-amber-50 text-amber-800" },
  paid: { label: "Paid", cls: "bg-emerald-50 text-emerald-700" },
  partially_paid: { label: "Part paid", cls: "bg-violet-50 text-violet-700" },
  cancelled: { label: "Cancelled", cls: "bg-slate-100 text-slate-500" },
  expired: { label: "Expired", cls: "bg-slate-100 text-slate-500" },
  failed: { label: "Failed", cls: "bg-red-50 text-red-700" },
};

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const clampNum = (v: unknown, min: number, max: number) => Math.min(max, Math.max(min, Number(v) || 0));

/** Cleans line items coming from the browser. Empty rows are dropped. */
export function cleanItems(raw: unknown): QuoteItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 100).map((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    return {
      name: String(o.name ?? "").trim().slice(0, 200),
      description: String(o.description ?? "").trim().slice(0, 1000),
      qty: r2(clampNum(o.qty, 0, 1_000_000)),
      rate: r2(clampNum(o.rate, 0, 1_000_000_000)),
      tax_pct: r2(clampNum(o.tax_pct, 0, 100)),
      ...(String(o.hsn ?? "").replace(/\D/g, "") ? { hsn: String(o.hsn).replace(/\D/g, "").slice(0, 8) } : {}),
      ...(/^[A-Z]{3}$/.test(String(o.unit ?? "")) ? { unit: String(o.unit) } : {}),
    };
  }).filter((i) => i.name);
}

/** Line amount before tax. */
export const lineAmount = (i: QuoteItem) => r2(i.qty * i.rate);

/**
 * Totals. The discount is a flat amount taken off before tax, spread over the
 * lines in proportion to their value so each line's GST stays correct.
 */
export function totals(items: QuoteItem[], discount: number) {
  const subtotal = r2(items.reduce((s, i) => s + lineAmount(i), 0));
  const disc = r2(Math.min(Math.max(0, Number(discount) || 0), subtotal));
  const tax = r2(items.reduce((s, i) => {
    const base = lineAmount(i);
    const share = subtotal > 0 ? base - (disc * base) / subtotal : 0;
    return s + (share * i.tax_pct) / 100;
  }, 0));
  return { subtotal, discount: disc, tax_total: tax, total: r2(subtotal - disc + tax) };
}

export const inr = (n: number) =>
  `₹${(Number(n) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A file attached to a quotation (a Documents row with quote_id). */
export type QuoteFile = { id: string; quote_id: string; description: string; file_name: string; mime: string; size: number; created_by: string | null; created_at: string };
export const QUOTE_FILE_COLS = "id,quote_id,description,file_name,mime,size,created_by,created_at";

export function fileKind(f: { mime: string; file_name: string }): "pdf" | "video" | "image" | "audio" | "file" {
  const ext = f.file_name.split(".").pop()?.toLowerCase() ?? "";
  if (f.mime === "application/pdf" || ext === "pdf") return "pdf";
  if (f.mime.startsWith("video/") || ["mp4", "mov", "webm", "3gp"].includes(ext)) return "video";
  if (f.mime.startsWith("image/") || ["png", "jpg", "jpeg", "webp", "gif"].includes(ext)) return "image";
  if (f.mime.startsWith("audio/")) return "audio";
  return "file";
}
export const FILE_KIND: Record<ReturnType<typeof fileKind>, { label: string; cls: string; emoji: string }> = {
  pdf: { label: "PDF", cls: "bg-red-50 text-red-700 ring-red-200", emoji: "📄" },
  video: { label: "Video", cls: "bg-violet-50 text-violet-700 ring-violet-200", emoji: "🎬" },
  image: { label: "Image", cls: "bg-sky-50 text-sky-700 ring-sky-200", emoji: "🖼️" },
  audio: { label: "Audio", cls: "bg-amber-50 text-amber-800 ring-amber-200", emoji: "🎧" },
  file: { label: "File", cls: "bg-slate-100 text-slate-700 ring-slate-200", emoji: "📎" },
};

/** Sales follow-up status of a quotation (dropdown on the quotes list). */
export type FollowStatus = "purchased" | "follow_up" | "call_back" | "other";
export const FOLLOW_STATUS: Record<FollowStatus, { label: string; cls: string }> = {
  purchased: { label: "Purchased", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  follow_up: { label: "Follow up", cls: "bg-sky-50 text-sky-700 ring-sky-200" },
  call_back: { label: "Call back", cls: "bg-amber-50 text-amber-800 ring-amber-200" },
  other: { label: "Other", cls: "bg-slate-100 text-slate-700 ring-slate-200" },
};
