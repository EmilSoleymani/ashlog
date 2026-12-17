// The question queue (#151): open questions across boards with their issue,
// the asking agent and run, the options and the recommendation; answering
// (with readiness and the epic Decision), a refusal, withdrawing, and the
// empty queue, in light and dark.
import { askAsAgent, expect, test } from "../e2e/fixtures.ts";
import { shot, useDarkTheme } from "./proof.ts";

test("question queue in light and dark", async ({ page, board, ashlog }, testInfo) => {
  const [story, , loose] = board.issues as [string, string, string];
  await askAsAgent(ashlog, "builder", board.key, story, [
    {
      question: "How long should a browser session last?",
      options: [
        { label: "30 days", consequence: "People sign in about once a month." },
        { label: "7 days", consequence: "People sign in every week." },
        { label: "Until sign-out", consequence: "A session never expires on its own." },
      ],
      recommended: "30 days",
      reason: "A solo owner signs in rarely; 30 days matches the token default.",
      context:
        "The session cookie is **HttpOnly**. Whatever we pick, revoking the token ends the session.",
    },
    {
      question: "Show the sign-in page in the app's theme?",
      options: [
        { label: "Yes", consequence: "Sign-in follows light or dark." },
        { label: "No", consequence: "Sign-in is always light." },
      ],
      recommended: "Yes",
      reason: "It matches the rest of the app.",
    },
  ]);
  await ashlog.api("POST", `/issues/${loose}/questions`, {
    question: "Is the footer overlap still there after the layout change?",
    options: [
      { label: "Still there", consequence: "Keep the bug open and fix it." },
      { label: "Gone", consequence: "Close the bug." },
    ],
    recommended: "Still there",
    reason: "It was seen on a phone last week.",
  });

  await page.goto("/questions");
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(3);
  await expect(page.getByText("3 open")).toBeVisible();
  await shot(page, testInfo, "01-queue-light");

  // The last open question on its issue offers readiness and the epic Decision.
  const footer = cards.filter({ hasText: loose });
  await footer.getByRole("radio", { name: /Gone/ }).check();
  await footer.getByRole("checkbox", { name: "Record as a Decision on the epic" }).check();
  await expect(footer.getByRole("combobox")).toHaveValue("ready_for_agent");
  await shot(page, testInfo, "02-answer-filled-light");

  // That issue sits under no epic, so the core refuses the Decision.
  await footer.getByRole("button", { name: "Answer" }).click();
  await expect(footer.getByRole("alert")).toContainText("sits under no epic");
  await shot(page, testInfo, "03-refused-no-epic-light");

  const session = cards.filter({ hasText: "How long should a browser session last?" });
  await session.getByText("Context").click();
  await session.getByRole("radio", { name: /30 days/ }).check();
  await session.getByRole("checkbox", { name: "Record as a Decision on the epic" }).check();
  await session.getByRole("button", { name: "Answer" }).click();
  await expect(cards).toHaveCount(2);
  await expect(page.getByText("2 open")).toBeVisible();
  await shot(page, testInfo, "04-answered-light");

  await footer.getByRole("button", { name: "Withdraw..." }).click();
  await footer.getByLabel("Why withdraw it?").fill("The layout change fixed it.");
  await shot(page, testInfo, "05-withdraw-light");

  await useDarkTheme(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot(page, testInfo, "06-withdraw-dark");
  await footer.getByRole("button", { name: "Withdraw question" }).click();
  await expect(cards).toHaveCount(1);
  await shot(page, testInfo, "07-queue-dark");

  await page.route(/\/questions(\?.*)?$/, (route) =>
    route.request().resourceType() === "document"
      ? route.continue()
      : route.fulfill({ json: { questions: [], total: 0, nextCursor: null } }),
  );
  await page.reload();
  await expect(page.getByText("No open questions")).toBeVisible();
  await shot(page, testInfo, "08-empty-dark");
});
