import { getAuthClient } from "@/lib/cms/auth-server";
import { assertSameOrigin, CmsError, readJson } from "@/lib/cms/access";
import { cmsFailure, cmsJson } from "@/lib/cms/http";

export const runtime = "nodejs";

const EXPIRED = "This reset link has expired, was already used, or was opened in a different browser. Ask for a new link from the sign-in page and open it in this browser.";

/**
 * Sets a new password from the reset email's link. The reset is requested on the server (api/reset), so the link
 * comes back with a one-time code whose verifier is in this browser's cookies; the code is exchanged here, only when
 * the person submits, so mail scanners that open the link do not use it up. Templates that send token_hash also work.
 * Body: { password, code?, token_hash? }.
 */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const body = await readJson(request);
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 8) throw new CmsError(422, "Use at least 8 characters.", "validation_failed");
    const code = typeof body.code === "string" ? body.code.trim() : "";
    const tokenHash = typeof body.token_hash === "string" ? body.token_hash.trim() : "";
    const client = await getAuthClient();
    if (tokenHash) await client.auth.verifyOtp({ type: "recovery", token_hash: tokenHash });
    else if (code) await client.auth.exchangeCodeForSession(code);
    // A failed exchange is fine when an earlier try already signed this browser in (a retry after a weak password).
    const { data } = await client.auth.getUser();
    if (!data.user) throw new CmsError(401, EXPIRED, "reset_link_invalid");
    const { error } = await client.auth.updateUser({ password });
    if (error) throw new CmsError(422, error.code === "same_password" ? "Choose a password different from your old one." : error.message || "The password could not be changed.", "validation_failed");
    return cmsJson({ message: "Your password is updated, and you are signed in." });
  } catch (error) { return cmsFailure(error); }
}
