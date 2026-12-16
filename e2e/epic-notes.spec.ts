import { expect, startRun, test } from "./fixtures.ts";

// The epic page's Decisions, Risks and Learnings tabs (#149): each form saves
// through the epic notes API and lands on top of its list, the tab counts
// follow, notes can be edited, and an agent's note shows its harness and
// session link.

test("epic notes are added, counted and edited", async ({ page, board, ashlog }) => {
  const [story, task] = board.issues as [string, string];
  await ashlog.api("PATCH", `/issues/${task}`, { readiness: "ready_for_agent" });
  const agent = await startRun(ashlog, "night-loop", { claim: board.key });
  await agent.api("POST", `/issues/${board.epic}/notes`, {
    kind: "decision",
    title: "Tokens, not passwords",
    what: "Sign in with an API token.",
    why: "No password storage.",
  });

  await page.goto(`/b/${board.key}/epics/${board.epic}?tab=decisions`);
  const decisions = page.getByRole("tabpanel", { name: "Decisions" });
  const agentNote = decisions.getByRole("article", { name: "Tokens, not passwords" });
  await expect(agentNote).toContainText("night-loop");
  await expect(agentNote).toContainText("via claude-code");
  await expect(agentNote.getByRole("link", { name: "session" })).toHaveAttribute(
    "href",
    "https://example.com/sessions/night-loop",
  );
  await expect(page.getByRole("tab", { name: /Decisions/ })).toContainText("1");

  await decisions.getByRole("button", { name: "Add decision" }).click();
  const form = decisions.getByRole("form", { name: "Add decision" });
  await form.getByLabel("Title").fill("Cookie sessions");
  await form.getByLabel("What was decided").fill("Keep the session in an HttpOnly cookie.");
  await form.getByLabel("Why").fill("Page script never sees the secret.");
  await form.getByLabel("State").selectOption("decided");
  await form.getByLabel("Related issues").fill(`${story.toLowerCase()}, ${task}`);
  await form.getByRole("button", { name: "Add decision" }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /Decisions/ })).toContainText("2");
  const first = decisions.getByRole("article").first();
  await expect(first).toHaveAccessibleName("Cookie sessions");
  await expect(first).toContainText("Decided");
  await expect(first.getByRole("list", { name: "Related issues" })).toContainText(story);

  await first.getByRole("button", { name: "Edit Cookie sessions" }).click();
  const edit = decisions.getByRole("form", { name: "Edit decision" });
  await edit.getByLabel("State").selectOption("superseded");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(first).toContainText("Superseded");
  await expect(first).toContainText("(edited)");

  await first.getByRole("link", { name: story }).click();
  await expect(page.getByRole("dialog", { name: `Issue ${story}` })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("tab", { name: /Risks/ }).click();
  const risks = page.getByRole("tabpanel", { name: "Risks" });
  await expect(risks).toContainText("No risks yet.");
  await risks.getByRole("button", { name: "Add risk" }).click();
  const riskForm = risks.getByRole("form", { name: "Add risk" });
  await riskForm.getByLabel("Title").fill("Token leaks");
  await riskForm.getByLabel("What could go wrong").fill("A token ends up in a log.");
  await expect(riskForm.getByRole("button", { name: "Add risk" })).toBeDisabled();
  await riskForm.getByLabel("Likelihood").selectOption("low");
  await riskForm.getByLabel("Impact").selectOption("high");
  await riskForm.getByRole("button", { name: "Add risk" }).click();
  await expect(risks.getByRole("article", { name: "Token leaks" })).toContainText(
    "Likelihood Low · Impact High",
  );
  await expect(page.getByRole("tab", { name: /Risks/ })).toContainText("1");

  await page.getByRole("tab", { name: /Learnings/ }).click();
  const learnings = page.getByRole("tabpanel", { name: "Learnings" });
  await learnings.getByRole("button", { name: "Add learning" }).click();
  const learnForm = learnings.getByRole("form", { name: "Add learning" });
  await learnForm.getByLabel("Title").fill("Cookies need SameSite");
  await learnForm.getByLabel("Text").fill("Set **SameSite=Strict** on the session cookie.");
  await learnForm.getByRole("button", { name: "Add learning" }).click();
  const learning = learnings.getByRole("article", { name: "Cookies need SameSite" });
  await expect(learning.locator("strong")).toHaveText("SameSite=Strict");
  await expect(page.getByRole("tab", { name: /Learnings/ })).toContainText("1");
});

test("a refused note shows the server's error", async ({ page, board }) => {
  await page.goto(`/b/${board.key}/epics/${board.epic}?tab=learnings`);
  const learnings = page.getByRole("tabpanel", { name: "Learnings" });
  await learnings.getByRole("button", { name: "Add learning" }).click();
  const form = learnings.getByRole("form", { name: "Add learning" });
  await form.getByLabel("Title").fill("Ghost");
  await form.getByLabel("Text").fill("Points at nothing.");
  await form.getByLabel("Related issues").fill("NOPE-99");
  await form.getByRole("button", { name: "Add learning" }).click();
  await expect(form.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("tab", { name: /Learnings/ })).toContainText("0");
});
