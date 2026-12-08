import { addComment, createTestDatabase } from "@ashlog/core";
import { describe, expect, it } from "vitest";
import { createApp } from "./index.ts";

async function setup() {
  const db = createTestDatabase();
  const app = createApp({ db });
  const send = (method: string, path: string, body?: unknown) =>
    app.request(
      path,
      body === undefined
        ? { method }
        : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
  await send("POST", "/boards", { key: "ASH", name: "Ashlog" });
  await send("POST", "/boards/ASH/issues", { type: "task", title: "One" });
  return { db, send };
}

interface Comment {
  id: number;
  body: string;
  editedAt: string | null;
}

describe("comments over HTTP", () => {
  it("POST adds a comment by the default owner; GET lists them oldest first", async () => {
    const { send } = await setup();
    const res = await send("POST", "/issues/ash-1/comments", { body: "First *note*" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      issueKey: "ASH-1",
      body: "First *note*",
      actor: { kind: "person", id: "default" },
      editedAt: null,
    });
    await send("POST", "/issues/ASH-1/comments", { body: "Second" });
    const list = await send("GET", "/issues/ASH-1/comments");
    expect(list.status).toBe(200);
    const page = (await list.json()) as { comments: Comment[]; nextCursor: string | null };
    expect(page.comments.map((c) => c.body)).toEqual(["First *note*", "Second"]);
    expect(page.nextCursor).toBeNull();
    expect((await send("POST", "/issues/ASH-1/comments", { body: " " })).status).toBe(400);
    expect((await send("POST", "/issues/ASH-9/comments", { body: "x" })).status).toBe(404);
    expect((await send("GET", "/issues/ASH-1/comments?cursor=zz")).status).toBe(400);
  });

  it("PATCH edits the author's own comment and sets editedAt", async () => {
    const { send } = await setup();
    const { id } = (await (
      await send("POST", "/issues/ASH-1/comments", { body: "draft" })
    ).json()) as Comment;
    const res = await send("PATCH", `/issues/ASH-1/comments/${id}`, { body: "final" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, body: "final", editedAt: expect.any(String) });
    expect((await send("PATCH", "/issues/ASH-1/comments/999", { body: "x" })).status).toBe(404);
    const activity = await send("GET", "/issues/ASH-1/activity");
    const entries = ((await activity.json()) as { activity: { action: string }[] }).activity;
    expect(entries.slice(0, 2).map((a) => a.action)).toEqual(["comment.edited", "comment.added"]);
  });

  it("PATCH refuses someone else's comment with comment_not_author", async () => {
    const { db, send } = await setup();
    const theirs = addComment(db, { kind: "person", id: "someone-else" }, "ASH-1", { body: "x" });
    const res = await send("PATCH", `/issues/ASH-1/comments/${theirs.id}`, { body: "mine now" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "comment_not_author" });
  });
});
