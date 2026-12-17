import { expect, test } from "./fixtures.ts";

// Settings: API tokens (#153). Create a token with a required expiry, see its
// secret exactly once, and revoke it; revoking this browser's token signs out.

const call = (url: string, method: string, secret: string) =>
  fetch(`${url}/boards`, {
    method,
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify({ key: "NOPE", name: "Nope" }) } : {}),
  }).then((r) => r.status);

test("creates a read-only person token, shows its secret once, then revokes it", async ({
  page,
  ashlog,
}) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "API tokens" })).toBeVisible();

  await page.getByRole("button", { name: "New token" }).click();
  const form = page.getByRole("dialog", { name: "New API token" });
  await expect(form.getByLabel("Name")).toBeFocused();
  // Expiry is required: 90 days unless another is picked.
  await expect(form.getByLabel("Expires")).toHaveValue("90");
  await form.getByLabel("Name").fill("Reporting script");
  await form.getByLabel("Read-only").check();
  await form.getByLabel("Expires").selectOption("30");
  await form.getByRole("button", { name: "Create token" }).click();

  const shown = page.getByRole("dialog", { name: "Copy your new token" });
  const secret = await shown.getByLabel("New token").inputValue();
  expect(secret).toMatch(/^ashlog_/);
  await expect(shown).toContainText("only time the token is shown");
  await shown.getByRole("button", { name: "Done" }).click();
  await expect(shown).toBeHidden();
  await expect.poll(() => page.content()).not.toContain(secret);

  const row = page.getByRole("row").filter({ hasText: "Reporting script" });
  await expect(row).toContainText("Person");
  await expect(row).toContainText("Read-only");
  // The token works, read-only.
  expect(await call(ashlog.url, "GET", secret)).toBe(200);
  expect(await call(ashlog.url, "POST", secret)).toBe(403);

  // Opening the dialog again starts a fresh form, never the old secret.
  await page.getByRole("button", { name: "New token" }).click();
  await expect(form.getByLabel("Name")).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();

  await row.getByRole("button", { name: "Revoke Reporting script" }).click();
  const confirm = page.getByRole("dialog", { name: "Revoke token" });
  await expect(confirm).toContainText("cannot be undone");
  await confirm.getByRole("button", { name: "Revoke token" }).click();
  await expect(confirm).toBeHidden();
  await expect(row).toHaveCount(0);
  expect(await call(ashlog.url, "GET", secret)).toBe(401);
});

test("makes an agent token and warns on never", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("button", { name: "New token" }).click();
  const form = page.getByRole("dialog", { name: "New API token" });
  await form.getByLabel("Name").fill("Night builder");
  await form.getByLabel("Agent token").check();
  await expect(form.getByLabel("Read-only")).toHaveCount(0);
  // The browser refuses an agent name the server would refuse.
  await form.getByLabel("Agent name").fill("Bad Name");
  await form.getByRole("button", { name: "Create token" }).click();
  expect(await form.getByLabel("Agent name").evaluate((el) => el.matches(":invalid"))).toBe(true);
  await form.getByLabel("Agent name").fill("night-builder");
  await form.getByLabel("Expires").selectOption("never");
  await expect(form.getByRole("alert")).toContainText("works until you revoke it");
  await form.getByRole("button", { name: "Create token" }).click();
  const shown = page.getByRole("dialog", { name: "Copy your new token" });
  await shown.getByRole("button", { name: "Done" }).click();

  const row = page.getByRole("row").filter({ hasText: "Night builder" });
  await expect(row).toContainText("Agent night-builder");
  await expect(row).toContainText("Never expires");
});

test("revoking this browser's own token signs it out", async ({ page, ashlog }) => {
  const own = await ashlog.api<{ secret: string }>("POST", "/tokens", {
    kind: "person",
    name: "Laptop browser",
  });
  await page.context().request.post("/session", { data: { token: own.secret } });
  await page.goto("/settings");
  const row = page.getByRole("row").filter({ hasText: "Laptop browser" });
  await expect(row).toContainText("This browser");

  await row.getByRole("button", { name: "Revoke Laptop browser" }).click();
  const confirm = page.getByRole("dialog", { name: "Revoke token" });
  await expect(confirm).toContainText("revoking it signs you out");
  await confirm.getByRole("button", { name: "Revoke token" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/sign-in/);
});

test("the last full-access person token cannot be revoked until another exists", async ({
  page,
  ashlog,
}) => {
  type Listed = { id: number; name: string; kind: string; readOnly: boolean; secret?: string };
  // Leave the worker's own token as the only full person token: read-only ones do not count.
  const { tokens } = await ashlog.api<{ tokens: Listed[] }>("GET", "/tokens");
  const own = tokens.find((t) => t.name === "First token");
  for (const t of tokens) {
    if (t.kind === "person" && !t.readOnly && t.id !== own?.id) {
      await ashlog.api("POST", `/tokens/${t.id}/revoke`);
    }
  }
  await ashlog.api("POST", "/tokens", { kind: "person", name: "Viewer", readOnly: true });

  await page.goto("/settings");
  const row = page.getByRole("row").filter({ hasText: "First token" });
  const revoke = row.getByRole("button", { name: "Revoke First token" });
  await expect(revoke).toBeDisabled();
  await expect(revoke).toHaveAccessibleDescription(
    "Your last full-access person token. Make another before revoking this one.",
  );
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "Viewer" })
      .getByRole("button", { name: "Revoke Viewer" }),
  ).toBeEnabled();

  // The server refuses it too.
  const res = await fetch(`${ashlog.url}/tokens/${own?.id}/revoke`, {
    method: "POST",
    headers: { authorization: `Bearer ${ashlog.token}` },
  });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ code: "last_person_token" });

  // Making another full person token frees it.
  await page.getByRole("button", { name: "New token" }).click();
  const form = page.getByRole("dialog", { name: "New API token" });
  await form.getByLabel("Name").fill("Spare laptop");
  await form.getByRole("button", { name: "Create token" }).click();
  await page
    .getByRole("dialog", { name: "Copy your new token" })
    .getByRole("button", { name: "Done" })
    .click();
  await expect(revoke).toBeEnabled();
  await expect(row).not.toContainText("Your last full-access person token");
});
