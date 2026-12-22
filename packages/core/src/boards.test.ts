import { describe, expect, it } from "vitest";
import {
  AshlogError,
  createBoard,
  createTestDatabase,
  DEFAULT_OWNER_ID,
  DEFAULT_PERSON,
  getBoard,
  listBoards,
  updateBoard,
} from "./index.ts";

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  return undefined;
}

const person = DEFAULT_PERSON;
const t0 = new Date("2026-12-08T10:00:00Z");
const t1 = new Date("2026-12-08T11:00:00Z");

describe("boards", () => {
  it("creates a board owned by the default owner", () => {
    const db = createTestDatabase();
    expect(createBoard(db, person, { key: "ASH", name: "Ashlog" }, t0)).toEqual({
      id: expect.any(Number),
      key: "ASH",
      name: "Ashlog",
      ownerId: DEFAULT_OWNER_ID,
      defaultModelTier: "standard",
      allowPrivateDestinations: false,
      staleAfterMinutes: 60,
      deadAfterMinutes: 720,
      doneOnMerge: true,
      archivedAt: null,
      createdAt: t0.toISOString(),
      updatedAt: t0.toISOString(),
      columns: expect.any(Array),
    });
  });

  it("lists boards in creation order and gets one by key, ignoring case", () => {
    const db = createTestDatabase();
    expect(listBoards(db)).toEqual([]);
    createBoard(db, person, { key: "KIN", name: "Kindling" });
    createBoard(db, person, { key: "ASH", name: "Ashlog" });
    expect(listBoards(db).map((b) => b.key)).toEqual(["KIN", "ASH"]);
    expect(getBoard(db, "ash").name).toBe("Ashlog");
    expect(codeOf(() => getBoard(db, "NOPE"))).toBe("not_found");
  });

  it.each(["A", "ABCDEFGHIJK", "1ASH", "ash", "AS-H", "AS H", ""])(
    "rejects the bad key %j",
    (key) => {
      expect(codeOf(() => createBoard(createTestDatabase(), person, { key, name: "x" }))).toBe(
        "board_key_invalid",
      );
    },
  );

  it.each(["AB", "ABCDEFGHIJ", "A1", "K2027"])("accepts the key %j", (key) => {
    expect(createBoard(createTestDatabase(), person, { key, name: "x" }).key).toBe(key);
  });

  it("refuses a key another board already has", () => {
    const db = createTestDatabase();
    createBoard(db, person, { key: "ASH", name: "Ashlog" });
    expect(codeOf(() => createBoard(db, person, { key: "ASH", name: "Again" }))).toBe(
      "board_key_taken",
    );
    expect(listBoards(db)).toHaveLength(1);
  });

  it("keeps keys unique ignoring case, even below the core", () => {
    const db = createTestDatabase();
    createBoard(db, person, { key: "ASH", name: "Ashlog" });
    expect(() =>
      db.$client.exec(
        "INSERT INTO boards (key, name, owner_id, created_at, updated_at) VALUES ('ash', 'x', 'default', '', '')",
      ),
    ).toThrow(/UNIQUE/);
  });

  it("requires a name of 1-100 characters and trims it", () => {
    const db = createTestDatabase();
    expect(codeOf(() => createBoard(db, person, { key: "ASH", name: "   " }))).toBe(
      "validation_failed",
    );
    expect(codeOf(() => createBoard(db, person, { key: "ASH", name: "x".repeat(101) }))).toBe(
      "validation_failed",
    );
    expect(createBoard(db, person, { key: "ASH", name: "  Ashlog  " }).name).toBe("Ashlog");
  });

  it("renames a board and bumps updatedAt", () => {
    const db = createTestDatabase();
    createBoard(db, person, { key: "ASH", name: "Ashlog" }, t0);
    const renamed = updateBoard(db, person, "ash", { name: "Ashlog v1" }, t1);
    expect(renamed).toMatchObject({
      key: "ASH",
      name: "Ashlog v1",
      createdAt: t0.toISOString(),
      updatedAt: t1.toISOString(),
    });
    expect(getBoard(db, "ASH").name).toBe("Ashlog v1");
    expect(codeOf(() => updateBoard(db, person, "NOPE", { name: "x" }))).toBe("not_found");
    expect(codeOf(() => updateBoard(db, person, "ASH", { name: "" }))).toBe("validation_failed");
  });

  it("never changes a board's key", () => {
    const db = createTestDatabase();
    createBoard(db, person, { key: "ASH", name: "Ashlog" });
    expect(codeOf(() => updateBoard(db, person, "ASH", { key: "ASHX" }))).toBe(
      "board_key_immutable",
    );
    expect(codeOf(() => updateBoard(db, person, "ASH", { key: "ash", name: "x" }))).toBe(
      "board_key_immutable",
    );
    // Sending the current key alongside a rename is fine.
    expect(updateBoard(db, person, "ASH", { key: "ASH", name: "Renamed" }).name).toBe("Renamed");
    expect(getBoard(db, "ASH").key).toBe("ASH");
  });
});
