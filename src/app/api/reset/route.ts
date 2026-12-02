import { getAuthClient } from "@/lib/cms/auth-server";
import { assertSameOrigin, readJson } from "@/lib/cms/access";
import { cmsJson } from "@/lib/cms/http";

export const runtime = "nodejs";

const SAME = "If that email has an account, a reset link is on its way.";

/** Asks Supabase to email a reset link. The answer is the same whether or not the account exists. */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const body = await readJson(request);
    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) return cmsJson({ message: SAME });
    const origin = new URL(request.url).origin;
    const client = await getAuthClient();
    await client.auth.resetPasswordForEmail(email, { redirectTo: `${origin}/login/update` });
    return cmsJson({ message: SAME });
  } catch {
    return cmsJson({ message: SAME });
  }
}
