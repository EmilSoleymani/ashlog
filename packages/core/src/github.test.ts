import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AshlogError } from "./errors.ts";
import {
  createGitHubClient,
  DEFAULT_GITHUB_API_URL,
  type GitHubClientOptions,
  githubApiUrl,
} from "./github.ts";
import { type FakeGitHub, startFakeGitHub } from "./github-fake.ts";

const REPO = "acme/app";

let github: FakeGitHub;
let clock: number;
let waits: number[];

/** A client on the fake GitHub with a fake clock: sleeping moves the clock on. */
function client(extra: Partial<GitHubClientOptions> = {}) {
  return createGitHubClient({
    credential: "ghp_test",
    baseUrl: github.url,
    now: () => clock,
    sleep: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
    ...extra,
  });
}

beforeEach(async () => {
  github = await startFakeGitHub();
  github.addRepo(REPO);
  github.addPull(REPO, { number: 7, title: "ASH-1 Sign in", head: { sha: "abc" } });
  clock = 1_000_000;
  waits = [];
});

afterEach(() => github.close());

describe("read-only", () => {
  it("refuses anything but GET without write-back and sends nothing", async () => {
    const c = client();
    for (const method of ["POST", "PATCH", "put", "DELETE"]) {
      const err = await c.request(method, `/repos/${REPO}/issues/7/comments`, {}).catch((e) => e);
      expect(err).toBeInstanceOf(AshlogError);
      expect((err as AshlogError).code).toBe("github_read_only");
    }
    expect(github.requests).toEqual([]);
    expect(c.sent).toBe(0);
  });

  it("allows only the credential-trading POSTs without write-back", async () => {
    const c = client({ credential: "" });
    github.respondOnce({ status: 201, body: { id: 1 } });
    github.respondOnce({ status: 201, body: { token: "ghs_x" } });
    await c.request("POST", "/app-manifests/abc/conversions");
    await c.request("POST", "/app/installations/9/access_tokens");
    expect(github.requests.map((r) => [r.method, r.path, r.authorization])).toEqual([
      ["POST", "/app-manifests/abc/conversions", undefined],
      ["POST", "/app/installations/9/access_tokens", undefined],
    ]);
    const err = await c.request("POST", "/app/installations/9/suspended").catch((e) => e);
    expect((err as AshlogError).code).toBe("github_read_only");
  });

  it("lets through only the write whose write-back toggle is on, and at once stops when it goes off", async () => {
    const toggles = { comments: true, statuses: false };
    const c = client({ writeBack: () => toggles });
    const comments = `/repos/${REPO}/issues/7/comments`;
    const statuses = `/repos/${REPO}/statuses/abc`;
    const codeOf = (method: string, path: string) =>
      c.request(method, path, {}).then(
        () => "sent",
        (e: AshlogError) => e.code,
      );
    github.respondOnce({ status: 201, body: { id: 1 } });
    const res = await c.request("POST", comments, { body: "hi" });
    expect(res).toMatchObject({ status: 201, data: { id: 1 }, changed: true });
    expect(await codeOf("POST", statuses)).toBe("github_read_only");
    // Nothing else is allowed, whatever is on.
    toggles.statuses = true;
    for (const [method, path] of [
      ["DELETE", comments],
      ["PATCH", `/repos/${REPO}/issues/comments/1`],
      ["PUT", `/repos/${REPO}/pulls/7/merge`],
      ["POST", `/repos/${REPO}/pulls`],
      ["POST", `/repos/${REPO}/issues`],
    ] as const) {
      expect(await codeOf(method, path)).toBe("github_read_only");
    }
    toggles.comments = false;
    expect(await codeOf("POST", comments)).toBe("github_read_only");
    expect(github.requests).toHaveLength(1);
  });

  it("leaves a second between writes, and does not send one turned off meanwhile", async () => {
    const toggles = { comments: true, statuses: false };
    const c = client({
      writeBack: () => toggles,
      sleep: async (ms) => {
        waits.push(ms);
        clock += ms;
        toggles.comments = waits.length < 2;
      },
    });
    const path = `/repos/${REPO}/issues/7/comments`;
    github.respondOnce({ status: 201, body: {} });
    github.respondOnce({ status: 201, body: {} });
    await c.request("POST", path, {});
    await c.request("POST", path, {});
    expect(waits).toEqual([1000]);
    const err = await c.request("POST", path, {}).catch((e) => e);
    expect((err as AshlogError).code).toBe("github_read_only");
    expect(github.requests).toHaveLength(2);
  });
});

describe("ETags", () => {
  it("sends the stored ETag and returns the cached body on 304", async () => {
    const c = client();
    const first = await c.get<{ number: number }[]>(`/repos/${REPO}/pulls?state=open`);
    expect(first.changed).toBe(true);
    expect(first.data.map((p) => p.number)).toEqual([7]);
    const second = await c.get(`/repos/${REPO}/pulls?state=open`);
    expect(second).toMatchObject({ data: first.data, changed: false, status: 304 });
    expect(github.requests[1]?.ifNoneMatch).toBeDefined();
    expect(github.requests[0]?.ifNoneMatch).toBeUndefined();
  });

  it("returns the new body when the resource changed", async () => {
    const c = client();
    await c.get(`/repos/${REPO}/pulls`);
    github.addPull(REPO, { number: 8, title: "Two" });
    const res = await c.get<{ number: number }[]>(`/repos/${REPO}/pulls`);
    expect(res.changed).toBe(true);
    expect(res.data.map((p) => p.number)).toEqual([7, 8]);
  });
});

describe("rate limits and poll intervals", () => {
  it("waits out retry-after and retries instead of failing", async () => {
    github.respondOnce({ status: 429, headers: { "retry-after": "5" }, body: { message: "slow" } });
    const res = await client().get(`/repos/${REPO}`);
    expect(res.status).toBe(200);
    expect(waits).toEqual([5_000]);
    expect(github.requests).toHaveLength(2);
  });

  it("waits until the reset time when the rate limit is spent", async () => {
    const reset = Math.floor(clock / 1000) + 30;
    github.respondOnce({
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) },
      body: { message: "API rate limit exceeded" },
    });
    const res = await client().get(`/repos/${REPO}`);
    expect(res.status).toBe(200);
    expect(waits).toEqual([reset * 1000 - 1_000_000]);
  });

  it("delays every request after a successful one that spent the limit", async () => {
    github.headers["x-ratelimit-remaining"] = "0";
    github.headers["x-ratelimit-reset"] = String(Math.floor(clock / 1000) + 10);
    const c = client();
    await c.get(`/repos/${REPO}`);
    expect(waits).toEqual([]);
    await c.get(`/repos/${REPO}/pulls`);
    expect(waits).toEqual([10_000]);
  });

  it("honors x-poll-interval before polling the same URL again", async () => {
    github.headers["x-poll-interval"] = "60";
    const c = client();
    await c.get(`/repos/${REPO}/pulls`);
    await c.get(`/repos/${REPO}`);
    expect(waits).toEqual([]);
    await c.get(`/repos/${REPO}/pulls`);
    expect(waits).toEqual([60_000]);
  });

  it("gives up with github_failed after the retries run out", async () => {
    for (let i = 0; i < 3; i++) {
      github.respondOnce({ status: 429, headers: { "retry-after": "1" } });
    }
    const err = await client({ maxRetries: 2 })
      .get(`/repos/${REPO}`)
      .catch((e) => e);
    expect((err as AshlogError).code).toBe("github_failed");
    expect(github.requests).toHaveLength(3);
  });
});

describe("the client", () => {
  it("authenticates with whatever credential the connection hands it", async () => {
    let calls = 0;
    const c = client({ credential: async () => `ghs_install_${++calls}` });
    await c.get(`/repos/${REPO}`);
    await c.get(`/repos/${REPO}`);
    expect(github.requests.map((r) => r.authorization)).toEqual([
      "Bearer ghs_install_1",
      "Bearer ghs_install_2",
    ]);
  });

  it("throws github_failed on an error status", async () => {
    const err = await client()
      .get("/repos/acme/missing")
      .catch((e) => e);
    expect((err as AshlogError).code).toBe("github_failed");
    expect((err as AshlogError).message).toContain("404");
  });

  it("takes its base URL from ASHLOG_GITHUB_API_URL", () => {
    expect(githubApiUrl({})).toBe(DEFAULT_GITHUB_API_URL);
    expect(githubApiUrl({ ASHLOG_GITHUB_API_URL: "http://127.0.0.1:9/" })).toBe(
      "http://127.0.0.1:9",
    );
  });
});

describe("the fake GitHub", () => {
  it("serves reviews, check runs and a combined status", async () => {
    github.addReview(REPO, 7, { state: "CHANGES_REQUESTED", user: { login: "owner" } });
    github.addCheckRun(REPO, "abc", { name: "Check", status: "completed", conclusion: "success" });
    github.addStatus(REPO, "abc", { context: "ci/lint", state: "success" });
    github.addStatus(REPO, "abc", { context: "ci/test", state: "failure" });
    const c = client();
    const reviews = await c.get<{ state: string }[]>(`/repos/${REPO}/pulls/7/reviews`);
    expect(reviews.data.map((r) => r.state)).toEqual(["CHANGES_REQUESTED"]);
    const runs = await c.get<{ total_count: number }>(`/repos/${REPO}/commits/abc/check-runs`);
    expect(runs.data.total_count).toBe(1);
    const status = await c.get<{ state: string }>(`/repos/${REPO}/commits/abc/status`);
    expect(status.data.state).toBe("failure");
    const pull = await c.get<{ title: string }>(`/repos/${REPO}/pulls/7`);
    expect(pull.data.title).toBe("ASH-1 Sign in");
  });

  it("filters pull requests by state", async () => {
    github.addPull(REPO, { number: 9, state: "closed", merged_at: "2026-12-01T00:00:00Z" });
    const c = client();
    const closed = await c.get<{ number: number }[]>(`/repos/${REPO}/pulls?state=closed`);
    expect(closed.data.map((p) => p.number)).toEqual([9]);
    const all = await c.get<{ number: number }[]>(`/repos/${REPO}/pulls?state=all`);
    expect(all.data).toHaveLength(2);
  });
});

describe("forgetting", () => {
  it("drops the held answers of matching paths only", async () => {
    const c = client();
    const status = `/repos/${REPO}/commits/abc/status`;
    const pulls = `/repos/${REPO}/pulls`;
    await c.get(status);
    await c.get(pulls);
    c.forget((path) => path === status);
    expect((await c.get(status)).changed).toBe(true);
    expect(github.requests.at(-1)?.ifNoneMatch).toBeUndefined();
    expect((await c.get(pulls)).changed).toBe(false);
  });
});
