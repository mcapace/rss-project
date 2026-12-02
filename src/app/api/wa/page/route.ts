import { NextResponse } from "next/server";
import { cmsDb } from "@/lib/cms/db";
import { sanitizeCmsHtml } from "@/lib/cms/html";
import { deliveryEnabled } from "@/lib/cms/runtime-config";

export const runtime = "nodejs";

const FILE = /^(contact|about)\.html$/;

/** The published CMS copy of Contact or About, when an editor has set Served by site page. */
export async function GET(request: Request) {
  const file = new URL(request.url).searchParams.get("file") || "";
  if (!FILE.test(file) || !deliveryEnabled()) return NextResponse.json({ html: "" }, { headers: { "Cache-Control": "public, s-maxage=60" } });
  try {
    const now = new Date().toISOString();
    const { data, error } = await cmsDb().from("cms_documents").select("body_html,metadata,published_at,publication_state")
      .eq("brand", "wa").eq("kind", "page").eq("publication_state", "published").contains("metadata", { page_file: file }).limit(1);
    if (error) throw new Error(error.message);
    const row = data?.[0];
    if (!row || (row.published_at && row.published_at > now)) return NextResponse.json({ html: "" });
    return NextResponse.json({ html: sanitizeCmsHtml(row.body_html || "") }, { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" } });
  } catch {
    return NextResponse.json({ html: "" }, { headers: { "Cache-Control": "no-store" } });
  }
}
