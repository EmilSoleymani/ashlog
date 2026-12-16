// The epic page's Decisions, Risks and Learnings tabs (#149): notes by a
// person and by an agent (harness and session link), the Add forms, the tab
// counts after adding, editing a note, and a refused save, in light and dark.
import { expect, startRun, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("epic notes in light and dark", async ({ page, board, ashlog }, testInfo) => {
  const [story, task, loose] = board.issues as [string, string, string];
  const note = (body: object) => ashlog.api("POST", `/issues/${board.epic}/notes`, body);
  await note({
    kind: "decision",
    title: "Cookie sessions",
    what: "Keep the browser session in an **HttpOnly** cookie.",
    why: "Page script never sees the secret.",
    alternatives: "Local storage: any script on the page could read it.",
    state: "decided",
    relatedIssues: [story],
  });
  await note({
    kind: "risk",
    title: "Token leaks",
    what: "A token ends up in a log or a screenshot.",
    likelihood: "low",
    impact: "high",
    mitigation: "Show a token once and store only its hash.",
    relatedIssues: [loose],
  });
  await ashlog.api("PATCH", `/issues/${task}`, { readiness: "ready_for_agent" });
  const agent = await startRun(ashlog, "night-loop", { claim: board.key });
  await agent.api("POST", `/issues/${board.epic}/notes`, {
    kind: "decision",
    title: "Tokens, not passwords",
    what: "Sign in with an API token.",
    why: "No password storage to get wrong.",
    relatedIssues: [task],
  });

  await page.goto(`/b/${board.key}/epics/${board.epic}?tab=decisions`);
  const decisions = page.getByRole("tabpanel", { name: "Decisions" });
  await expect(decisions.getByRole("article")).toHaveCount(2);
  await expect(decisions.getByRole("article").first()).toContainText("via claude-code");
  await shot(page, testInfo, "01-decisions-light");

  await decisions.getByRole("button", { name: "Add decision" }).click();
  const form = decisions.getByRole("form", { name: "Add decision" });
  await form.getByLabel("Title").fill("One SQLite file");
  await form.getByLabel("What was decided").fill("Sessions live in the main database.");
  await form.getByLabel("Why").fill("Nothing else to back up.");
  await form.getByLabel("Related issues").fill(task);
  await expect(form.getByRole("button", { name: "Add decision" })).toBeEnabled();
  await shot(page, testInfo, "02-add-decision-form");
  await form.getByRole("button", { name: "Add decision" }).click();
  await expect(page.getByRole("tab", { name: /Decisions/ })).toContainText("3");
  await expect(decisions.getByRole("article").first()).toHaveAccessibleName("One SQLite file");
  await shot(page, testInfo, "03-decision-added-count-3");

  await decisions.getByRole("button", { name: "Edit Cookie sessions" }).click();
  const edit = decisions.getByRole("form", { name: "Edit decision" });
  await edit.getByLabel("State").selectOption("superseded");
  await shot(page, testInfo, "04-edit-decision");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(decisions.getByRole("article", { name: "Cookie sessions" })).toContainText(
    "Superseded",
  );

  await page.getByRole("tab", { name: /Risks/ }).click();
  const risks = page.getByRole("tabpanel", { name: "Risks" });
  await expect(risks.getByRole("article", { name: "Token leaks" })).toBeVisible();
  await risks.getByRole("button", { name: "Add risk" }).click();
  const riskForm = risks.getByRole("form", { name: "Add risk" });
  await riskForm.getByLabel("Title").fill("Cookie theft");
  await riskForm.getByLabel("What could go wrong").fill("A cross-site request rides the cookie.");
  await expect(riskForm.getByRole("button", { name: "Add risk" })).toBeDisabled();
  await shot(page, testInfo, "05-risk-form-needs-levels");
  await riskForm.getByLabel("Likelihood").selectOption("medium");
  await riskForm.getByLabel("Impact").selectOption("high");
  await riskForm.getByRole("button", { name: "Add risk" }).click();
  await expect(page.getByRole("tab", { name: /Risks/ })).toContainText("2");
  await shot(page, testInfo, "06-risks-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("tab", { name: /Learnings/ }).click();
  const learnings = page.getByRole("tabpanel", { name: "Learnings" });
  await expect(learnings).toContainText("No learnings yet.");
  await shot(page, testInfo, "07-learnings-empty-dark");

  await learnings.getByRole("button", { name: "Add learning" }).click();
  const learnForm = learnings.getByRole("form", { name: "Add learning" });
  await learnForm.getByLabel("Title").fill("Ghost link");
  await learnForm.getByLabel("Text").fill("Points at an issue that does not exist.");
  await learnForm.getByLabel("Related issues").fill("NOPE-99");
  await learnForm.getByRole("button", { name: "Add learning" }).click();
  await expect(learnForm.getByRole("alert")).toBeVisible();
  await shot(page, testInfo, "08-refused-dark");

  await learnForm.getByLabel("Title").fill("Cookies need SameSite");
  await learnForm.getByLabel("Text").fill("Set `SameSite=Strict` on the session cookie.");
  await learnForm.getByLabel("Related issues").fill("");
  await learnForm.getByRole("button", { name: "Add learning" }).click();
  await expect(page.getByRole("tab", { name: /Learnings/ })).toContainText("1");
  await shot(page, testInfo, "09-learning-added-dark");

  await page.getByRole("tab", { name: /Decisions/ }).click();
  await expect(decisions.getByRole("article")).toHaveCount(3);
  await shot(page, testInfo, "10-decisions-dark");
});
