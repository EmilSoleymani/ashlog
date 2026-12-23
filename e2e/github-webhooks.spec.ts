import { expect, test } from "./fixtures.ts";
import { connectApp, deliver } from "./github-app-setup.ts";

// Optional webhooks of a GitHub App connection (#209): turn them on with a
// public URL, take a signed delivery, and see the pull request at once.

test("turns on webhooks and shows a delivered pull request at once", async ({
  page,
  ashlog,
  github,
  board,
}) => {
  const repo = "e2e-hooks/game";
  await connectApp(ashlog, github, "e2e-hooks", [repo]);
  await ashlog.api("POST", `/boards/${board.key}/repos`, { repo });

  await page.goto("/settings");
  const row = page.getByRole("listitem", { name: "e2e-hooks app" });
  const webhooks = row.getByRole("region", { name: "Webhooks" });
  await webhooks.getByRole("button", { name: "Set up webhooks" }).click();
  await webhooks.getByLabel("Public URL").fill("http://not-https.example.com");
  await webhooks.getByRole("button", { name: "Turn on webhooks" }).click();
  await expect(webhooks.getByRole("alert")).toContainText("https://");
  await webhooks.getByLabel("Public URL").fill("https://ashlog.example.com");
  await webhooks.getByRole("button", { name: "Turn on webhooks" }).click();

  await expect(webhooks.getByRole("textbox", { name: "Webhook URL" })).toHaveValue(
    "https://ashlog.example.com/github/webhooks",
  );
  const secret = await webhooks.getByRole("textbox", { name: "Webhook secret" }).inputValue();
  expect(secret).toMatch(/^[0-9a-f]{64}$/);
  await expect(webhooks).toContainText("No delivery yet");
  await webhooks.getByRole("button", { name: "Done" }).click();
  await expect(webhooks.getByRole("textbox", { name: "Webhook secret" })).toHaveCount(0);

  // The repo's first poll is over, so only the delivery can bring this one in soon.
  await expect
    .poll(() => github.requests.filter((r) => r.path.startsWith(`/repos/${repo}/pulls?`)).length, {
      timeout: 20_000,
    })
    .toBe(2);
  const issue = board.issues[0] as string;
  github.addPull(repo, {
    number: 7,
    title: `${issue} Sign in`,
    head: { ref: "sign-in", sha: "f00" },
    user: { login: "octo" },
  });
  const payload = { repository: { full_name: repo }, pull_request: { number: 7 } };
  expect((await deliver(ashlog, github, "pull_request", payload, "wrong")).status).toBe(401);
  const pulls = async () =>
    (await ashlog.api<{ pullRequests: string[] }>("GET", `/issues/${issue}`)).pullRequests;
  expect(await pulls()).toEqual([]);
  expect((await deliver(ashlog, github, "pull_request", payload, secret)).status).toBe(202);
  await expect.poll(pulls, { timeout: 5_000 }).toHaveLength(1);

  // Settings finds the delivery by itself.
  await expect(webhooks).toContainText(`Last delivery: pull_request from ${repo}`, {
    timeout: 10_000,
  });
  await webhooks.getByRole("button", { name: "Turn off webhooks" }).click();
  await expect(webhooks.getByRole("button", { name: "Set up webhooks" })).toBeVisible();
  expect((await deliver(ashlog, github, "pull_request", payload, secret)).status).toBe(401);
});
