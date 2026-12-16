import { expect, test } from "./fixtures.ts";

// The epic page's Updates tab (#150): the word meter, Post update enabled only
// with a health and 1-250 words, typed issue keys becoming related issues, and
// the sidebar's latest Update changing after a post.

test("posting an Update", async ({ page, board }) => {
  const [story] = board.issues as [string, string, string];
  await page.goto(`/b/${board.key}/epics/${board.epic}?tab=updates`);
  const latest = page.getByRole("region", { name: "Latest update" });
  await expect(latest).toContainText("None yet.");

  const form = page.getByRole("form", { name: "New update" });
  const post = form.getByRole("button", { name: "Post update" });
  const body = form.getByRole("textbox", { name: "Update" });
  await expect(post).toBeDisabled();

  await body.fill(`Sign-in works end to end; ${story} is next. UTF-8 tokens are fine.`);
  await expect(form).toContainText("12 / 250 words");
  await expect(post).toBeDisabled();
  await form.getByRole("radio", { name: "At risk" }).check();
  await expect(post).toBeEnabled();

  await body.fill("word ".repeat(220));
  await expect(form.locator("[data-tone]")).toHaveAttribute("data-tone", "near");
  await body.fill("word ".repeat(253));
  await expect(form).toContainText("253 / 250 words, 3 over");
  await expect(form.locator("[data-tone]")).toHaveAttribute("data-tone", "over");
  await expect(post).toBeDisabled();
  await body.fill("   ");
  await expect(post).toBeDisabled();

  await body.fill(`Sign-in works end to end; ${story} is next. UTF-8 tokens are fine.`);
  await post.click();
  await expect(body).toHaveValue("");

  const updates = page.getByRole("list", { name: "Updates" });
  await expect(updates.getByRole("article")).toHaveCount(1);
  await expect(updates).toContainText("At risk");
  await expect(updates.getByRole("list", { name: "Related issues" })).toHaveText(
    new RegExp(`Related:\\s*${story}$`),
  );
  await expect(page.getByRole("tab", { name: /Updates/ })).toContainText("1");
  await expect(latest).toContainText("At risk");
  await expect(latest).toContainText("Sign-in works end to end");

  await form.getByRole("radio", { name: "On track" }).check();
  await body.fill("Unblocked again.");
  await post.click();
  await expect(updates.getByRole("article")).toHaveCount(2);
  await expect(updates.getByRole("article").first()).toContainText("Unblocked again.");
  await expect(latest).toContainText("On track");
  await expect(latest).toContainText("Unblocked again.");
});
