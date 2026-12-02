import { proxyTop20 } from "@/lib/wa/top20-embed";

export const runtime = "nodejs";
export const maxDuration = 15;

/** The carousel hides its header when the page path starts with /embed. */
export function GET(request: Request) {
  return proxyTop20(request, ["embed"]);
}
