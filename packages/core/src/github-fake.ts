// A fake GitHub for tests, e2e runs and proof specs (ADR 0006): a small
// in-process HTTP server with seedable repos, pull requests, reviews, check
// runs and commit statuses. It counts requests, answers 304 to a matching
// ETag, and can be told to answer the next request with any status and
// headers (rate limits, poll intervals). Every GitHub test runs against it,
// never github.com. Point Ashlog at it with ASHLOG_GITHUB_API_URL.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

type Json = Record<string, unknown>;

interface FakeRepo {
  repo: Json;
  pulls: Json[];
  reviews: Map<number, Json[]>;
  checkRuns: Map<string, Json[]>;
  statuses: Map<string, Json[]>;
}

export interface CannedResponse {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface FakeGitHub {
  /** The API base URL, for ASHLOG_GITHUB_API_URL or a client's `baseUrl`. */
  url: string;
  /** Every request received, in order (method and path with query). */
  requests: { method: string; path: string; authorization?: string; ifNoneMatch?: string }[];
  /** Adds a repo, `owner/name`. */
  addRepo: (fullName: string, fields?: Json) => void;
  /** Adds or replaces a pull request on a repo; returns it. */
  addPull: (fullName: string, pull: Json & { number: number }) => Json;
  addReview: (fullName: string, pull: number, review: Json) => void;
  addCheckRun: (fullName: string, sha: string, run: Json) => void;
  addStatus: (fullName: string, sha: string, status: Json) => void;
  /** The next request (whatever it is) gets this answer instead. */
  respondOnce: (response: CannedResponse) => void;
  /** Headers added to every normal answer, such as `x-poll-interval`. */
  headers: Record<string, string>;
  close: () => Promise<void>;
}

/** Starts a fake GitHub on a free loopback port. */
export async function startFakeGitHub(): Promise<FakeGitHub> {
  const repos = new Map<string, FakeRepo>();
  const canned: CannedResponse[] = [];
  const requests: FakeGitHub["requests"] = [];
  const headers: Record<string, string> = {};
  let nextId = 1;

  function repoOf(fullName: string): FakeRepo {
    const repo = repos.get(fullName.toLowerCase());
    if (!repo) throw new Error(`Fake GitHub has no repo ${fullName}; addRepo it first.`);
    return repo;
  }

  function list<K>(map: Map<K, Json[]>, key: K): Json[] {
    const items = map.get(key) ?? [];
    map.set(key, items);
    return items;
  }

  /** What GitHub would answer for a GET, or undefined for a 404. */
  function route(path: string, query: URLSearchParams): unknown {
    const parts = path.split("/").filter(Boolean);
    if (parts[0] !== "repos" || parts.length < 3) return undefined;
    const repo = repos.get(`${parts[1]}/${parts[2]}`.toLowerCase());
    if (!repo) return undefined;
    const [, , , kind, id, sub] = parts;
    if (kind === undefined) return repo.repo;
    if (kind === "pulls" && id === undefined) {
      const state = query.get("state") ?? "open";
      return repo.pulls.filter((p) => state === "all" || p.state === state);
    }
    if (kind === "pulls" && parts.length === 5) {
      return repo.pulls.find((p) => p.number === Number(id));
    }
    if (kind === "pulls" && sub === "reviews" && parts.length === 6) {
      return repo.reviews.get(Number(id)) ?? [];
    }
    if (kind === "commits" && id !== undefined && parts.length === 6) {
      if (sub === "check-runs") {
        const runs = repo.checkRuns.get(id) ?? [];
        return { total_count: runs.length, check_runs: runs };
      }
      if (sub === "status") {
        const statuses = repo.statuses.get(id) ?? [];
        const state = statuses.some((s) => s.state === "failure" || s.state === "error")
          ? "failure"
          : statuses.some((s) => s.state === "pending") || statuses.length === 0
            ? "pending"
            : "success";
        return { state, sha: id, total_count: statuses.length, statuses };
      }
    }
    return undefined;
  }

  function send(
    res: ServerResponse,
    status: number,
    extra: Record<string, string>,
    body?: unknown,
  ) {
    res.writeHead(status, { "content-type": "application/json", ...extra });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? "/", "http://fake.github");
    const ifNoneMatch = req.headers["if-none-match"];
    requests.push({
      method: req.method ?? "GET",
      path: url.pathname + url.search,
      ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
      ...(typeof ifNoneMatch === "string" ? { ifNoneMatch } : {}),
    });
    const next = canned.shift();
    if (next) {
      send(res, next.status, next.headers ?? {}, next.body);
    } else if (req.method !== "GET") {
      send(res, 405, headers, { message: "The fake GitHub only answers GET." });
    } else {
      const body = route(url.pathname, url.searchParams);
      const text = JSON.stringify(body ?? null);
      const etag = `"${createHash("sha256").update(text).digest("hex").slice(0, 32)}"`;
      if (body === undefined) send(res, 404, headers, { message: "Not Found" });
      else if (ifNoneMatch === etag) send(res, 304, { ...headers, etag });
      else send(res, 200, { ...headers, etag }, body);
    }
  }

  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    headers,
    addRepo(fullName, fields = {}) {
      const [owner, name] = fullName.split("/");
      repos.set(fullName.toLowerCase(), {
        repo: {
          id: nextId++,
          name,
          full_name: fullName,
          owner: { login: owner },
          private: true,
          default_branch: "main",
          ...fields,
        },
        pulls: [],
        reviews: new Map(),
        checkRuns: new Map(),
        statuses: new Map(),
      });
    },
    addPull(fullName, pull) {
      const repo = repoOf(fullName);
      const full: Json = { id: nextId++, state: "open", draft: false, ...pull };
      repo.pulls = [...repo.pulls.filter((p) => p.number !== pull.number), full];
      return full;
    },
    addReview(fullName, pull, review) {
      list(repoOf(fullName).reviews, pull).push({ id: nextId++, ...review });
    },
    addCheckRun(fullName, sha, run) {
      list(repoOf(fullName).checkRuns, sha).push({ id: nextId++, head_sha: sha, ...run });
    },
    addStatus(fullName, sha, status) {
      list(repoOf(fullName).statuses, sha).push({ id: nextId++, ...status });
    },
    respondOnce(response) {
      canned.push(response);
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
