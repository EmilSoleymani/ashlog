import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type DataHost,
  defaultDataFolder,
  ensureDataFolder,
  resolveDataLocation,
} from "./data-folder.ts";

const linux: DataHost = { platform: "linux", env: {}, home: "/home/emil", cwd: "/work" };
const mac: DataHost = { platform: "darwin", env: {}, home: "/Users/emil", cwd: "/work" };
const windows: DataHost = {
  platform: "win32",
  env: { LOCALAPPDATA: "D:\\Local" },
  home: "C:\\Users\\emil",
  cwd: "C:\\work",
};

describe("defaultDataFolder", () => {
  it("follows XDG_DATA_HOME on Linux, else ~/.local/share", () => {
    expect(defaultDataFolder(linux)).toBe("/home/emil/.local/share/ashlog");
    const xdg = (value: string) => defaultDataFolder({ ...linux, env: { XDG_DATA_HOME: value } });
    expect(xdg("/data/xdg")).toBe("/data/xdg/ashlog");
    expect(xdg("")).toBe("/home/emil/.local/share/ashlog");
    expect(xdg("relative")).toBe("/home/emil/.local/share/ashlog");
  });

  it("is in Application Support on macOS, whatever XDG says", () => {
    const folder = "/Users/emil/Library/Application Support/ashlog";
    expect(defaultDataFolder(mac)).toBe(folder);
    expect(defaultDataFolder({ ...mac, env: { XDG_DATA_HOME: "/xdg" } })).toBe(folder);
  });

  it("is in LOCALAPPDATA on Windows, else the home folder's AppData\\Local", () => {
    expect(defaultDataFolder(windows)).toBe("D:\\Local\\ashlog");
    expect(defaultDataFolder({ ...windows, env: {} })).toBe(
      "C:\\Users\\emil\\AppData\\Local\\ashlog",
    );
  });
});

describe("resolveDataLocation", () => {
  const cases = [
    { name: "Linux", host: linux, flag: "/flag", env: "/env", sep: "/" },
    { name: "macOS", host: mac, flag: "/flag", env: "/env", sep: "/" },
    { name: "Windows", host: windows, flag: "E:\\flag", env: "E:\\env", sep: "\\" },
  ];
  it.each(cases)("takes --data, ASHLOG_DATA_DIR, then the default on $name", (c) => {
    const withEnv = { ...c.host, env: { ...c.host.env, ASHLOG_DATA_DIR: c.env } };
    const check = (location: ReturnType<typeof resolveDataLocation>, folder: string) =>
      expect(location).toEqual({
        folder,
        dbPath: `${folder}${c.sep}ashlog.db`,
        messages: [`Data folder: ${folder}`],
      });
    check(resolveDataLocation({ data: c.flag }, withEnv), c.flag);
    check(resolveDataLocation({}, withEnv), c.env);
    check(resolveDataLocation({}, c.host), defaultDataFolder(c.host));
  });

  it("resolves a relative folder against the folder it was started from", () => {
    expect(resolveDataLocation({ data: "here" }, linux).folder).toBe("/work/here");
    expect(resolveDataLocation({ data: "here" }, windows).folder).toBe("C:\\work\\here");
  });

  it("lets --db, then ASHLOG_DB, name an exact file over any folder", () => {
    const env = { ASHLOG_DB: "env.db", ASHLOG_DATA_DIR: "/env" };
    expect(resolveDataLocation({ db: "/tmp/a.db", data: "/flag" }, { ...linux, env })).toEqual({
      dbPath: "/tmp/a.db",
      folder: undefined,
      messages: ["Database: /tmp/a.db"],
    });
    expect(resolveDataLocation({ data: "/flag" }, { ...linux, env })).toEqual({
      dbPath: "env.db",
      folder: undefined,
      messages: ["Database: /work/env.db"],
    });
    expect(resolveDataLocation({ db: ":memory:" }, linux).messages).toEqual(["Database: :memory:"]);
  });

  it("treats an empty variable as not set", () => {
    const env = { ASHLOG_DB: "", ASHLOG_DATA_DIR: "" };
    expect(resolveDataLocation({}, { ...linux, env }).folder).toBe(defaultDataFolder(linux));
  });
});

describe("on disk", () => {
  let root: string;
  let host: DataHost;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ashlog-data-"));
    const cwd = join(root, "cwd");
    mkdirSync(cwd);
    // The real platform, with its default folder moved under the test's own.
    const env = { XDG_DATA_HOME: join(root, "home"), LOCALAPPDATA: join(root, "home") };
    host = { platform: process.platform, env, home: join(root, "home"), cwd };
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("points to an earlier version's ./ashlog.db and moves nothing", () => {
    const old = join(host.cwd, "ashlog.db");
    writeFileSync(old, "old data");
    writeFileSync(`${old}.key`, "old key");
    const folder = defaultDataFolder(host);
    expect(resolveDataLocation({}, host).messages).toEqual([
      `Data folder: ${folder}`,
      `Found ./ashlog.db from an earlier version. To keep using it, move it and ./ashlog.db.key into ${folder}, or start with --db ./ashlog.db.`,
    ]);
    expect(readdirSync(host.cwd).sort()).toEqual(["ashlog.db", "ashlog.db.key"]);
    expect(readFileSync(old, "utf8")).toBe("old data");
    expect(readdirSync(root)).toEqual(["cwd"]);
  });

  it("gives no hint for a chosen folder or file, or once the default has a database", () => {
    writeFileSync(join(host.cwd, "ashlog.db"), "old data");
    expect(resolveDataLocation({ data: join(root, "other") }, host).messages).toHaveLength(1);
    expect(resolveDataLocation({ db: "ashlog.db" }, host).messages).toHaveLength(1);
    const folder = defaultDataFolder(host);
    ensureDataFolder(folder);
    expect(resolveDataLocation({}, host).messages).toHaveLength(2);
    writeFileSync(join(folder, "ashlog.db"), "new data");
    expect(resolveDataLocation({}, host).messages).toHaveLength(1);
  });

  it("makes the folder and accepts one that is there", () => {
    const folder = join(root, "a", "b");
    ensureDataFolder(folder);
    ensureDataFolder(folder);
    expect(statSync(folder).isDirectory()).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "lets only the owner read a new folder and leaves an existing one's mode alone",
    () => {
      const folder = join(root, "new");
      ensureDataFolder(folder);
      expect(statSync(folder).mode & 0o777).toBe(0o700);
      chmodSync(folder, 0o750);
      ensureDataFolder(folder);
      expect(statSync(folder).mode & 0o777).toBe(0o750);
    },
  );

  it("says how to choose another folder when it cannot make this one", () => {
    const file = join(root, "file");
    writeFileSync(file, "");
    expect(() => ensureDataFolder(file)).toThrow("--data or ASHLOG_DATA_DIR");
  });
});
