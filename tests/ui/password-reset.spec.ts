import { test, expect, Page } from "@playwright/test";

// Every Auth request is intercepted. These credentials exist only in fixtures.
const user = { id: "00000000-0000-4000-8000-000000000001", aud: "authenticated", role: "authenticated", email: "recovery@example.test", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = `${encoded({ alg: "HS256", typ: "JWT" })}.${encoded({ sub: user.id, exp: 4102444800 })}.MOCK-NOT-A-SIGNATURE`;
const session = { access_token: token, refresh_token: "MOCK-REFRESH", expires_in: 3600, token_type: "bearer", user };
const resetPath = "/GSCM401ERP/reset-password/";
const callback = `${resetPath}#type=recovery&access_token=${token}&refresh_token=MOCK-REFRESH&expires_in=3600&token_type=bearer`;

async function mockAuth(page: Page, options: { invalid?: boolean; failSave?: boolean; failEmail?: boolean } = {}) {
  const calls: { path: string; method: string; body: Record<string, unknown> | null; redirect: string | null }[] = [];
  await page.route("**/*", async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (["127.0.0.1", "localhost"].includes(url.hostname)) return route.continue();
    if (url.hostname !== "skfmrqrsmnsmoniyuzdq.supabase.co") return route.abort();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,PUT,OPTIONS", "content-type": "application/json" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 200, headers, body: "{}" });
    calls.push({ path: url.pathname, method: request.method(), body: request.postData() ? request.postDataJSON() : null, redirect: url.searchParams.get("redirect_to") });
    if (url.pathname === "/auth/v1/recover") return route.fulfill({ status: options.failEmail ? 429 : 200, headers, body: JSON.stringify(options.failEmail ? { msg: "Please wait before requesting another email." } : {}) });
    if (url.pathname === "/auth/v1/user") {
      if (options.invalid) return route.fulfill({ status: 401, headers, body: JSON.stringify({ msg: "Expired recovery token" }) });
      if (request.method() === "PUT" && options.failSave) return route.fulfill({ status: 422, headers, body: JSON.stringify({ msg: "New password must differ from the old password." }) });
      return route.fulfill({ status: 200, headers, body: JSON.stringify(user) });
    }
    if (url.pathname === "/auth/v1/logout") return route.fulfill({ status: 204, headers });
    if (url.pathname === "/auth/v1/token") return route.fulfill({ status: 200, headers, body: JSON.stringify(session) });
    throw new Error(`Unexpected mocked auth request ${request.method()} ${url.pathname}`);
  });
  return calls;
}

test("signed-out users can request an email with the Pages recovery destination", async ({ page }) => {
  const calls = await mockAuth(page);
  await page.goto(resetPath);
  await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
  await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);
  await page.getByLabel("Email address").fill(user.email);
  await page.getByRole("button", { name: "Send reset email" }).click();
  await expect(page.getByRole("status")).toContainText("If an account exists");
  expect(calls).toEqual([{ path: "/auth/v1/recover", method: "POST", body: { email: user.email, gotrue_meta_security: {}, code_challenge: null, code_challenge_method: null }, redirect: "http://127.0.0.1:4173/GSCM401ERP/reset-password/" }]);
});

test("a recovery email works without an existing session and saves a new password", async ({ page }) => {
  const calls = await mockAuth(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(callback);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  expect(await page.evaluate(() => ({ cookies: document.cookie, storage: { ...localStorage, ...sessionStorage } }))).toEqual({ cookies: "", storage: {} });
  await page.getByLabel("New password", { exact: true }).fill("Mock-New-Password-42!");
  await page.getByLabel("Confirm new password").fill("Mock-Other-Password-42!");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("do not match");
  expect(calls.filter(call => call.method === "PUT")).toHaveLength(0);
  await page.getByLabel("Confirm new password").fill("Mock-New-Password-42!");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible();
  expect(calls.filter(call => call.method === "PUT")).toEqual([expect.objectContaining({ path: "/auth/v1/user", body: { password: "Mock-New-Password-42!", code_challenge: null, code_challenge_method: null } })]);
  await expect(page.getByRole("link", { name: "Go to employee sign-in" })).toHaveAttribute("href", "/GSCM401ERP/employee/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("expired or malformed recovery links offer a new email instead of a password form", async ({ page }) => {
  const calls = await mockAuth(page, { invalid: true });
  await page.goto(callback);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("expired or is invalid");
  await expect(page.getByRole("button", { name: "Send reset email" })).toBeVisible();
  await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe("");
  expect(calls.every(call => call.method === "GET")).toBe(true);
  await page.goto(`${resetPath}#error=access_denied&error_code=otp_expired`);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("expired or is invalid");
});

test("other callback types cannot open the recovery form and email errors stay actionable", async ({ page }) => {
  const calls = await mockAuth(page, { failEmail: true });
  await page.goto(callback.replace("type=recovery", "type=signup"));
  await expect(page.getByRole("main").getByRole("alert")).toContainText("expired or is invalid");
  expect(calls).toHaveLength(0);
  await page.getByLabel("Email address").fill(user.email);
  await page.getByRole("button", { name: "Send reset email" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Please wait");
  await expect(page.getByRole("button", { name: "Send reset email" })).toBeEnabled();
});

test("password update errors remain on the form and permit requesting a fresh link", async ({ page }) => {
  const calls = await mockAuth(page, { failSave: true });
  await page.goto(callback);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill("abcdefghijklmnop");
  await page.getByLabel("Confirm new password").fill("abcdefghijklmnop");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("uppercase");
  expect(calls.filter(call => call.method === "PUT")).toHaveLength(0);
  await page.getByLabel("New password", { exact: true }).fill("Mock-New-Password-42!");
  await page.getByLabel("Confirm new password").fill("Mock-New-Password-42!");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("must differ");
  await page.getByRole("button", { name: "Need a fresh reset link?" }).click();
  await expect(page.getByLabel("Email address")).toHaveValue(user.email);
  await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);
});
