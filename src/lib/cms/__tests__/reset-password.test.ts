import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getAuthClient: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../auth-server", () => ({ getAuthClient: mocks.getAuthClient }));

import { POST } from "@/app/api/reset/password/route";

const post = (body: unknown, origin = "https://cms.example") => POST(new Request("https://cms.example/api/reset/password", {
  method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
}));

let auth: { exchangeCodeForSession: ReturnType<typeof vi.fn>; verifyOtp: ReturnType<typeof vi.fn>; getUser: ReturnType<typeof vi.fn>; updateUser: ReturnType<typeof vi.fn> };
let signedIn: boolean;

beforeEach(() => {
  signedIn = false;
  auth = {
    exchangeCodeForSession: vi.fn(async (code: string) => { if (code === "good") { signedIn = true; return { error: null }; } return { error: { message: "invalid" } }; }),
    verifyOtp: vi.fn(async () => { signedIn = true; return { error: null }; }),
    getUser: vi.fn(async () => ({ data: { user: signedIn ? { id: "u1" } : null }, error: null })),
    updateUser: vi.fn(async () => ({ error: null })),
  };
  mocks.getAuthClient.mockResolvedValue({ auth });
});

describe("password reset", () => {
  it("exchanges the link's code on submit, then sets the password", async () => {
    const response = await post({ password: "a-new-password", code: "good" });
    expect(response.status).toBe(200);
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith("good");
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "a-new-password" });
  });

  it("accepts a token_hash link", async () => {
    expect((await post({ password: "a-new-password", token_hash: "th" })).status).toBe(200);
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: "th" });
  });

  it("lets a retry through when the first try already signed the browser in", async () => {
    signedIn = true;
    expect((await post({ password: "a-new-password", code: "used" })).status).toBe(200);
  });

  it("explains an expired or foreign link and changes nothing", async () => {
    const response = await post({ password: "a-new-password", code: "used" });
    expect(response.status).toBe(401);
    expect((await response.json()).error).toMatch(/expired/);
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("refuses short passwords and other sites", async () => {
    expect((await post({ password: "short", code: "good" })).status).toBe(422);
    expect((await post({ password: "a-new-password", code: "good" }, "https://elsewhere.example")).status).toBe(403);
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("passes on Supabase's reason when the new password is refused", async () => {
    auth.updateUser.mockResolvedValueOnce({ error: { code: "same_password", message: "x" } });
    const response = await post({ password: "a-new-password", code: "good" });
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatch(/different/);
  });
});
