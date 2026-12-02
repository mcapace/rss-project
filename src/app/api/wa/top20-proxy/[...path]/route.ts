import { proxyTop20 } from "@/lib/wa/top20-embed";

export const runtime = "nodejs";
export const maxDuration = 15;

type Context = { params: Promise<{ path: string[] }> };

export async function GET(request: Request, ctx: Context) {
  const { path } = await ctx.params;
  return proxyTop20(request, path);
}
