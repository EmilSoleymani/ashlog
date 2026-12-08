import { createTestDatabase } from "@ashlog/core";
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
  await send("POST", "/boards/ASH/issues", { type: "epic", title: "Core" });
  await send("POST", "/boards/ASH/issues", { type: "task", title: "One" });
  return { send };
}

interface Note {
  id: number;
  kind: string;
  editedAt: string | null;
}

describe("epic notes over HTTP", () => {
  it("POST adds a note to an epic; GET lists them newest first and by kind", async () => {
    const { send } = await setup();
    const res = await send("POST", "/issues/ash-1/notes", {
      kind: "decision",
      title: "SQLite",
      what: "Use SQLite",
      why: "One file",
      relatedIssues: ["ASH-2"],
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      kind: "decision",
      epicKey: "ASH-1",
      state: "proposed",
      relatedIssues: ["ASH-2"],
      actor: { kind: "person", id: "default" },
    });
    await send("POST", "/issues/ASH-1/notes", { kind: "update", body: "Fine", health: "on_track" });
    const all = (await (await send("GET", "/issues/ASH-1/notes")).json()) as { notes: Note[] };
    expect(all.notes.map((n) => n.kind)).toEqual(["update", "decision"]);
    const only = await send("GET", "/issues/ASH-1/notes?kind=decision");
    expect(((await only.json()) as { notes: Note[] }).notes.map((n) => n.kind)).toEqual([
      "decision",
    ]);
    expect((await send("GET", "/issues/ASH-1/notes?kind=wiki")).status).toBe(400);
  });

  it("refuses non-epics, bad fields and long Updates", async () => {
    const { send } = await setup();
    const learning = { kind: "learning", title: "t", body: "b" };
    const notEpic = await send("POST", "/issues/ASH-2/notes", learning);
    expect(notEpic.status).toBe(409);
    expect(await notEpic.json()).toMatchObject({ code: "not_an_epic" });
    expect((await send("POST", "/issues/ASH-9/notes", learning)).status).toBe(404);
    const badState = {
      kind: "risk",
      title: "t",
      what: "w",
      likelihood: "low",
      impact: "low",
      state: "decided",
    };
    expect((await send("POST", "/issues/ASH-1/notes", badState)).status).toBe(400);
    const long = await send("POST", "/issues/ASH-1/notes", {
      kind: "update",
      body: "word ".repeat(251),
      health: "off_track",
    });
    expect(long.status).toBe(400);
    expect(await long.json()).toMatchObject({
      code: "update_too_long",
      message: expect.stringContaining("251 words"),
    });
  });

  it("PATCH edits a note and records it in the epic's activity", async () => {
    const { send } = await setup();
    const { id } = (await (
      await send("POST", "/issues/ASH-1/notes", {
        kind: "update",
        body: "Fine",
        health: "on_track",
      })
    ).json()) as Note;
    const res = await send("PATCH", `/issues/ASH-1/notes/${id}`, { health: "at_risk" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, health: "at_risk", editedAt: expect.any(String) });
    expect((await send("PATCH", `/issues/ASH-1/notes/${id}`, { title: "x" })).status).toBe(400);
    expect((await send("PATCH", "/issues/ASH-1/notes/999", { body: "x" })).status).toBe(404);
    const activity = await send("GET", "/issues/ASH-1/activity");
    const entries = ((await activity.json()) as { activity: { action: string; noteId: number }[] })
      .activity;
    expect(entries.slice(0, 2)).toMatchObject([
      { action: "epic_note.edited", noteId: id },
      { action: "epic_note.added", noteId: id },
    ]);
  });
});
