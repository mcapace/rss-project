import { NextResponse } from "next/server";
import { publicMagazineIssues } from "@/lib/cms/magazine-server";

export const runtime = "nodejs";

/** Issues that already have a live rating. A scheduled issue stays off this list until that time. */
export async function GET() {
  try {
    const issues = await publicMagazineIssues("wa");
    return NextResponse.json({ issues }, { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" } });
  } catch {
    return NextResponse.json({ issues: [], setup_required: true }, { headers: { "Cache-Control": "no-store" } });
  }
}
