import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { notificationChannels } from "./db/schema.ts";
import {
  type Actor,
  AshlogError,
  addChannel,
  type ChannelContext,
  checkDestination,
  createBoard,
  createTestDatabase,
  DEFAULT_PERSON,
  ephemeralSecretBox,
  isPrivateAddress,
  listBoardActivity,
  listChannels,
  loadSecretKey,
  removeChannel,
  SECRET_MASK,
  secretBox,
  updateBoard,
  updateChannel,
} from "./index.ts";

const person = DEFAULT_PERSON;
const agent: Actor = { kind: "agent", id: "loop", runId: 1 };
const HOOK = "https://hooks.example.com/ashlog/abc123";
const DISCORD = "https://discord.com/api/webhooks/123/secret-token";
const BOT = "123456:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw";
const hosts: Record<string, string[]> = {
  "hooks.example.com": ["93.184.215.14"],
  "discord.com": ["162.159.128.233", "2606:4700::6810:84e5"],
  "nas.home.arpa": ["192.168.1.20"],
  "sneaky.example.com": ["93.184.215.14", "::ffff:127.0.0.1"],
};

function setup() {
  const db = createTestDatabase();
  createBoard(db, person, { key: "ASH", name: "Ashlog" });
  const box = ephemeralSecretBox();
  const ctx: ChannelContext = {
    box,
    env: { ASHLOG_SECRET_DISCORD: DISCORD, OTHER_SECRET: DISCORD },
    resolve: async (host) => hosts[host] ?? [],
  };
  const rows = () => db.select().from(notificationChannels).all();
  return { db, box, ctx, rows };
}

async function codeOf(fn: () => unknown): Promise<string> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof AshlogError) return err.code;
    throw err;
  }
  throw new Error("expected an AshlogError");
}

describe("notification channels", () => {
  it("adds, lists and removes channels of each kind, secrets masked", async () => {
    const { db, ctx } = setup();
    const hook = await addChannel(db, ctx, person, "ASH", {
      kind: "webhook",
      name: "Pager",
      events: ["run_dead", "question_asked", "run_dead"],
      secret: HOOK,
    });
    expect(hook).toMatchObject({ kind: "webhook", events: ["question_asked", "run_dead"] });
    expect(hook.secret).toBe(SECRET_MASK);
    await addChannel(db, ctx, person, "ash", {
      kind: "discord",
      name: "Loud",
      events: ["question_asked"],
      secret: DISCORD,
    });
    const tg = await addChannel(db, ctx, person, "ASH", {
      kind: "telegram",
      name: "Phone",
      events: ["run_stale"],
      secret: BOT,
      chatId: "-1001234567890",
    });
    expect(tg.chatId).toBe("-1001234567890");
    expect(listChannels(db, person, "ASH").map((c) => c.name)).toEqual(["Pager", "Loud", "Phone"]);
    expect(JSON.stringify(listChannels(db, person, "ASH"))).not.toContain("secret-token");
    removeChannel(db, person, "ASH", hook.id);
    expect(listChannels(db, person, "ASH")).toHaveLength(2);
    expect(await codeOf(() => removeChannel(db, person, "ASH", hook.id))).toBe("not_found");
  });

  it("refuses agents on every channel call", async () => {
    const { db, ctx } = setup();
    const input = { kind: "webhook" as const, name: "x", events: ["run_dead" as const] };
    const { id } = await addChannel(db, ctx, person, "ASH", { ...input, secret: HOOK });
    expect(await codeOf(() => listChannels(db, agent, "ASH"))).toBe("person_only");
    expect(await codeOf(() => addChannel(db, ctx, agent, "ASH", { ...input, secret: HOOK }))).toBe(
      "person_only",
    );
    expect(await codeOf(() => updateChannel(db, ctx, agent, "ASH", id, { name: "y" }))).toBe(
      "person_only",
    );
    expect(await codeOf(() => removeChannel(db, agent, "ASH", id))).toBe("person_only");
  });

  it("seals secrets with a fresh IV each and only replaces them", async () => {
    const { db, ctx, box, rows } = setup();
    const input = { kind: "webhook" as const, name: "x", events: ["run_dead" as const] };
    const a = await addChannel(db, ctx, person, "ASH", { ...input, secret: HOOK });
    await addChannel(db, ctx, person, "ASH", { ...input, secret: HOOK });
    const [one, two] = rows();
    expect(one?.secretBox).not.toContain("hooks.example.com");
    expect(one?.secretBox).not.toBe(two?.secretBox);
    expect(box.open(one?.secretBox as string)).toBe(HOOK);
    expect(() => ephemeralSecretBox().open(one?.secretBox as string)).toThrow();
    const renamed = await updateChannel(db, ctx, person, "ASH", a.id, { name: "Renamed" });
    expect(rows()[0]?.secretBox).toBe(one?.secretBox);
    expect(renamed.secret).toBe(SECRET_MASK);
    const other = "https://hooks.example.com/ashlog/new";
    await updateChannel(db, ctx, person, "ASH", a.id, { secret: other });
    expect(box.open(rows()[0]?.secretBox as string)).toBe(other);
  });

  it("takes env references only to set ASHLOG_SECRET_ variables", async () => {
    const { db, ctx, rows } = setup();
    const input = { kind: "discord" as const, name: "x", events: ["run_dead" as const] };
    const ch = await addChannel(db, ctx, person, "ASH", {
      ...input,
      secret: "env:ASHLOG_SECRET_DISCORD",
    });
    expect(ch.secret).toBe("env:ASHLOG_SECRET_DISCORD");
    expect(rows()[0]).toMatchObject({ secretBox: null, secretEnv: "ASHLOG_SECRET_DISCORD" });
    const add = (secret: string) => addChannel(db, ctx, person, "ASH", { ...input, secret });
    expect(await codeOf(() => add("env:OTHER_SECRET"))).toBe("secret_env_invalid");
    expect(await codeOf(() => add("env:ASHLOG_SECRET_KEY_lower"))).toBe("secret_env_invalid");
    expect(await codeOf(() => add("env:ASHLOG_SECRET_MISSING"))).toBe("secret_env_missing");
    // replacing an env reference with a sealed value
    const replaced = await updateChannel(db, ctx, person, "ASH", ch.id, { secret: DISCORD });
    expect(replaced.secret).toBe(SECRET_MASK);
  });

  it("checks secrets and chat ids for the channel kind", async () => {
    const { db, ctx } = setup();
    const add = (kind: "webhook" | "discord" | "telegram", secret: string, chatId?: string) =>
      addChannel(db, ctx, person, "ASH", { kind, name: "x", events: ["run_dead"], secret, chatId });
    expect(await codeOf(() => add("webhook", "not a url"))).toBe("validation_failed");
    expect(await codeOf(() => add("webhook", "https://u:p@hooks.example.com/x"))).toBe(
      "validation_failed",
    );
    expect(await codeOf(() => add("discord", HOOK))).toBe("validation_failed");
    expect(await codeOf(() => add("telegram", "nope", "-100"))).toBe("validation_failed");
    expect(await codeOf(() => add("telegram", BOT))).toBe("validation_failed");
    expect(await codeOf(() => add("telegram", BOT, "not a chat"))).toBe("validation_failed");
    expect(await codeOf(() => add("webhook", HOOK, "-100"))).toBe("validation_failed");
    expect(
      await codeOf(() =>
        addChannel(db, ctx, person, "ASH", {
          kind: "webhook",
          name: "x",
          events: [],
          secret: HOOK,
        }),
      ),
    ).toBe("validation_failed");
  });

  it("sends only to https and public addresses unless the board allows private ones", async () => {
    const { db, ctx } = setup();
    const add = (secret: string) =>
      addChannel(db, ctx, person, "ASH", {
        kind: "webhook",
        name: "x",
        events: ["run_dead"],
        secret,
      });
    expect(await codeOf(() => add("http://hooks.example.com/x"))).toBe("destination_not_https");
    expect(await codeOf(() => add("https://nas.home.arpa/hook"))).toBe("destination_private");
    expect(await codeOf(() => add("https://sneaky.example.com/hook"))).toBe("destination_private");
    expect(await codeOf(() => add("https://127.0.0.1/hook"))).toBe("destination_private");
    expect(await codeOf(() => add("https://[::1]/hook"))).toBe("destination_private");
    expect(await codeOf(() => add("https://nowhere.example.com/x"))).toBe(
      "destination_unresolvable",
    );
    updateBoard(db, person, "ASH", { allowPrivateDestinations: true });
    await expect(add("https://nas.home.arpa/hook")).resolves.toMatchObject({ name: "x" });
    expect(await codeOf(() => add("http://nas.home.arpa/hook"))).toBe("destination_not_https");
  });

  it("checks the variable's value of an env reference too", async () => {
    const { db, ctx } = setup();
    ctx.env = { ASHLOG_SECRET_HOME: "https://nas.home.arpa/hook" };
    expect(
      await codeOf(() =>
        addChannel(db, ctx, person, "ASH", {
          kind: "webhook",
          name: "x",
          events: ["run_dead"],
          secret: "env:ASHLOG_SECRET_HOME",
        }),
      ),
    ).toBe("destination_private");
  });

  it("records changes in activity without the secret", async () => {
    const { db, ctx } = setup();
    const ch = await addChannel(db, ctx, person, "ASH", {
      kind: "webhook",
      name: "Pager",
      events: ["run_dead"],
      secret: HOOK,
    });
    await updateChannel(db, ctx, person, "ASH", ch.id, {
      events: ["run_stale", "run_dead"],
      secret: "https://hooks.example.com/ashlog/rotated",
    });
    await updateChannel(db, ctx, person, "ASH", ch.id, { name: "Pager" }); // no change
    removeChannel(db, person, "ASH", ch.id);
    const { activity } = listBoardActivity(db, "ASH");
    expect(activity.slice(0, 3).map((a) => [a.action, a.channelId])).toEqual([
      ["channel.removed", ch.id],
      ["channel.updated", ch.id],
      ["channel.added", ch.id],
    ]);
    expect(activity[1]?.changes).toEqual({
      events: { from: ["run_dead"], to: ["run_stale", "run_dead"] },
      secret: { from: SECRET_MASK, to: SECRET_MASK },
    });
    expect(activity[2]?.changes.secret).toEqual({ from: null, to: SECRET_MASK });
    expect(JSON.stringify(activity)).not.toContain("hooks.example.com");
  });
});

describe("destinations", () => {
  it("knows private, loopback and link-local addresses", () => {
    for (const a of ["10.1.2.3", "172.20.0.1", "192.168.0.1", "127.0.0.1", "169.254.169.254"])
      expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "100.64.0.1", "0.0.0.0"])
      expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["93.184.215.14", "1.1.1.1", "2606:4700::1111", "::ffff:8.8.8.8"])
      expect(isPrivateAddress(a), a).toBe(false);
  });

  it("treats a failed lookup as unresolvable", async () => {
    const fail = async () => {
      throw new Error("ENOTFOUND");
    };
    expect(await codeOf(() => checkDestination(new URL("https://x.test/"), false, fail))).toBe(
      "destination_unresolvable",
    );
  });
});

describe("secret key", () => {
  // Spawns whoami and icacls on Windows, which took 23s on a slow CI runner (#216).
  it("uses ASHLOG_SECRET_KEY, else makes a key file readable by its owner only", {
    timeout: 60_000,
  }, () => {
    const dir = mkdtempSync(join(tmpdir(), "ashlog-key-"));
    const path = join(dir, "ashlog.db.key");
    const made = loadSecretKey(path, {});
    expect(made).toHaveLength(32);
    if (process.platform === "win32") {
      // Windows has no POSIX permission bits (Node reports 0o666): check the ACL instead.
      const user = execFileSync("whoami", { encoding: "utf8" }).trim().toLowerCase();
      const entries = execFileSync("icacls", [path], { encoding: "utf8" })
        .replace(path, "")
        .split(/\r?\n/)
        .map((line) => line.trim().toLowerCase())
        .filter((line) => line.includes(":("));
      expect(entries).toEqual([`${user}:(f)`]); // one entry, the user's, none inherited
    } else {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    expect(loadSecretKey(path, {})).toEqual(made);
    const sealed = secretBox(made).seal("hi");
    expect(secretBox(loadSecretKey(path, {})).open(sealed)).toBe("hi");
    const hex = "ab".repeat(32);
    expect(loadSecretKey(path, { ASHLOG_SECRET_KEY: hex })).toEqual(Buffer.from(hex, "hex"));
    expect(() => loadSecretKey(path, { ASHLOG_SECRET_KEY: "short" })).toThrow(/32-byte/);
    expect(readFileSync(path, "utf8").trim()).toBe(made.toString("base64"));
  });

  it("locks a new key file down on Windows before writing the key", () => {
    const dir = mkdtempSync(join(tmpdir(), "ashlog-key-"));
    const path = join(dir, "ashlog.db.key");
    const seen: string[] = [];
    const key = loadSecretKey(
      path,
      {},
      {
        platform: "win32",
        lockOnWindows: (p) => seen.push(`${p}:${readFileSync(p, "utf8")}`),
      },
    );
    expect(seen).toEqual([`${path}:`]); // locked while still empty
    expect(readFileSync(path, "utf8").trim()).toBe(key.toString("base64"));
  });

  it("refuses to start on Windows when the key file cannot be locked down", () => {
    const dir = mkdtempSync(join(tmpdir(), "ashlog-key-"));
    const path = join(dir, "ashlog.db.key");
    const options = {
      platform: "win32" as const,
      lockOnWindows: () => {
        throw new Error("icacls: Access is denied.");
      },
    };
    expect(() => loadSecretKey(path, {}, options)).toThrow(
      `Could not make the secret key file ${path} readable by the current user only`,
    );
    expect(existsSync(path)).toBe(false); // the next start tries again
    const hex = "cd".repeat(32);
    expect(loadSecretKey(path, { ASHLOG_SECRET_KEY: hex }, options)).toEqual(
      Buffer.from(hex, "hex"),
    );
    expect(existsSync(path)).toBe(false);
  });
});
