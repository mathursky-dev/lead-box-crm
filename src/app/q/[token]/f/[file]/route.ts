import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Public link to one file attached to a quotation: /q/<token>/f/<document id>.
// Only files linked to that quotation are served, and never for a cancelled quotation.
// Redirects to a short-lived signed storage URL (the bucket stays private).
export async function GET(_: Request, { params }: { params: Promise<{ token: string; file: string }> }) {
  const { token, file } = await params;
  if (!/^[0-9a-f]{64}$/.test(token) || !/^[0-9a-f-]{36}$/i.test(file)) return new NextResponse("Not found", { status: 404 });
  const db = createAdminClient();
  const { data: q } = await db.from("lb_quotes").select("id,company_id,status").eq("public_token", token).maybeSingle();
  if (!q || q.status === "cancelled") return new NextResponse("This document is not available.", { status: 404 });
  const { data: d } = await db.from("lb_documents").select("path").eq("id", file).eq("quote_id", q.id).eq("company_id", q.company_id).maybeSingle();
  if (!d) return new NextResponse("Not found", { status: 404 });
  const { data: s } = await db.storage.from("lb-docs").createSignedUrl(d.path, 3600);
  if (!s?.signedUrl) return new NextResponse("Not available right now. Please try again.", { status: 503 });
  return NextResponse.redirect(s.signedUrl, { status: 302, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" } });
}
