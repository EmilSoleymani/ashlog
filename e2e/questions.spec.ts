import { askAsAgent, expect, test } from "./fixtures.ts";

// The question queue (#151): open questions across boards, answered with an
// option (optionally recorded as an epic Decision) or withdrawn with a reason,
// and the sidebar badge that counts them.

test("answer and withdraw questions from the queue", async ({ page, board, ashlog }) => {
  // Agents are shared by the worker's server, so names carry the board key.
  const agent = `asker-${board.key.toLowerCase()}`;
  const [story, , loose] = board.issues as [string, string, string];
  await askAsAgent(ashlog, agent, board.key, story, [
    {
      question: "Keep sessions for 30 days?",
      options: [
        { label: "30 days", consequence: "Sessions last a month." },
        { label: "7 days", consequence: "People sign in weekly." },
      ],
      recommended: "30 days",
      reason: "Fewer sign-ins for a solo owner.",
      context: "The **token** stays valid either way.",
    },
  ]);
  await ashlog.api("POST", `/issues/${loose}/questions`, {
    question: "Is the footer bug still real?",
    options: [
      { label: "Yes", consequence: "Fix it." },
      { label: "No", consequence: "Close it." },
    ],
    recommended: "Yes",
    reason: "Seen last week.",
  });

  await page.goto("/questions");
  const cards = page.getByRole("article");
  const agentCard = cards.filter({ hasText: story });
  const personCard = cards.filter({ hasText: loose });
  await expect(
    agentCard.getByRole("heading", { name: "Keep sessions for 30 days?" }),
  ).toBeVisible();
  await expect(agentCard).toContainText("Sign in with a token");
  await expect(agentCard.getByRole("link", { name: /^run \d+$/ })).toHaveAttribute(
    "href",
    `https://example.com/sessions/${agent}`,
  );
  await expect(personCard).toContainText("Is the footer bug still real?");

  // The sidebar badge is the queue's total.
  const badge = page.getByRole("navigation", { name: "All boards" }).getByRole("link", {
    name: "Questions",
  });
  const total = Number((await page.getByText(/^\d+ open$/).textContent())?.split(" ")[0]);
  await expect(badge).toHaveText(`Questions${total}`);

  // Answer with the recommended option and record it as a Decision on the epic.
  await agentCard.getByRole("radio", { name: /30 days/ }).check();
  await agentCard.getByRole("checkbox", { name: "Record as a Decision on the epic" }).check();
  await agentCard.getByRole("button", { name: "Answer" }).click();
  await expect(agentCard).toHaveCount(0);
  await expect(page.getByText(`${total - 1} open`)).toBeVisible();
  await expect(badge).toHaveText(`Questions${total - 1}`);
  const answered = await ashlog.api<{ readiness: string }>("GET", `/issues/${story}`);
  expect(answered.readiness).toBe("ready_for_agent");
  const notes = await ashlog.api<{ notes: { kind: string; title: string }[] }>(
    "GET",
    `/issues/${board.epic}/notes?kind=decision`,
  );
  expect(notes.notes.map((n) => n.title)).toContain("Keep sessions for 30 days?");

  // Withdraw needs a reason; the issue drops to Needs triage.
  await personCard.getByRole("button", { name: "Withdraw..." }).click();
  const withdraw = personCard.getByRole("button", { name: "Withdraw question" });
  await expect(withdraw).toBeDisabled();
  await personCard.getByLabel("Why withdraw it?").fill("Fixed by the layout change.");
  await withdraw.click();
  await expect(personCard).toHaveCount(0);
  await expect(page.getByText(`${total - 2} open`)).toBeVisible();
  await expect(badge).toHaveText(total - 2 > 0 ? `Questions${total - 2}` : "Questions");
  const withdrawn = await ashlog.api<{ readiness: string }>("GET", `/issues/${loose}`);
  expect(withdrawn.readiness).toBe("needs_triage");
});

test("an issue key opens the issue view over the queue", async ({ page, board, ashlog }) => {
  const [, task] = board.issues as [string, string];
  await ashlog.api("POST", `/issues/${task}/questions`, {
    question: "Store sessions in SQLite?",
    options: [
      { label: "SQLite", consequence: "One file." },
      { label: "Memory", consequence: "Lost on restart." },
    ],
    recommended: "SQLite",
    reason: "Survives restarts.",
  });
  await page.goto("/questions");
  await page
    .getByRole("article")
    .filter({ hasText: task })
    .getByRole("link", { name: task })
    .click();
  await expect(page).toHaveURL(`/questions?issue=${task}`);
  await expect(page.getByRole("dialog", { name: `Issue ${task}` })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/questions");
});
