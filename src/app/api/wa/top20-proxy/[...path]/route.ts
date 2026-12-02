import { proxyTop20 } from "@/lib/wa/top20-embed";

export const runtime = "nodejs";
export const maxDuration = 15;

export async function GET(request: Request, ctx: RouteContext<"/api/wa/top20-proxy/[...path]">) {
  const { path } = await ctx.params;
  return proxyTop20(request, path);
}
