import { NextResponse } from "next/server";
import { cmsDb } from "@/lib/cms/db";
import { deliveryEnabled } from "@/lib/cms/runtime-config";

export const runtime = "nodejs";

const empty = { top20: [], videos: [] };

/** Top 20 entries and videos editors published as pages, in the shapes top20.json and videos.json already use. */
export async function GET() {
  if (!deliveryEnabled()) return NextResponse.json(empty, { headers: { "Cache-Control": "public, s-maxage=60" } });
  try {
    const now = new Date().toISOString();
    const { data, error } = await cmsDb().from("cms_documents").select("slug,title,excerpt,published_at,metadata")
      .eq("brand", "wa").eq("kind", "page").eq("publication_state", "published").lte("published_at", now).limit(200);
    if (error) throw new Error(error.message);
    const top20 = [];
    const videos = [];
    for (const row of data || []) {
      const meta = row.metadata && typeof row.metadata === "object" ? row.metadata as Record<string, unknown> : {};
      const entry = meta.top20 && typeof meta.top20 === "object" ? meta.top20 as Record<string, unknown> : null;
      const video = meta.video && typeof meta.video === "object" ? meta.video as Record<string, unknown> : null;
      if (entry) top20.push({ year: entry.year, rank: entry.rank, slug: row.slug, name: row.title, why: row.excerpt, video: entry.video || "", image: entry.image || "" });
      if (video && typeof video.embed === "string") videos.push({ slug: row.slug, title: row.title, embed: video.embed, poster: video.poster || "", d: String(row.published_at || "").slice(0, 10), sec: video.sec || "features", href: video.href || "" });
    }
    return NextResponse.json({ top20, videos }, { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" } });
  } catch {
    return NextResponse.json(empty, { headers: { "Cache-Control": "no-store" } });
  }
}
