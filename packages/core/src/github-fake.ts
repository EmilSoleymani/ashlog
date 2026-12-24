// A fake GitHub for tests, e2e runs and proof specs (ADR 0006): a small
// in-process HTTP server with seedable repos, pull requests, reviews, check
// runs and commit statuses. It counts requests, answers 304 to a matching
// ETag, and can be told to answer the next request with any status and
// headers (rate limits, poll intervals). Every GitHub test runs against it,
// never github.com. Point Ashlog at it with ASHLOG_GITHUB_API_URL.
//
// It also plays GitHub's App pages: posting a manifest to /settings/apps/new
// creates the App at once (as if the person clicked "Create GitHub App") and
// redirects back with a code; /apps/{slug}/installations/new installs it on
// every repo of its owner. Opening the App's permissions page makes it ask for
// the write-back permissions and approves them (as if the person did both).
// The writes write-back makes are checked against the credential's permissions. JWTs
// and installation tokens are checked for real.
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  verify,
} from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

type Json = Record<string, unknown>;

interface FakeRepo {
  repo: Json;
  pulls: Json[];
  reviews: Map<number, Json[]>;
  checkRuns: Map<string, Json[]>;
  statuses: Map<string, Json[]>;
  /** Conversation comments of pull requests (and issues), by number. */
  comments: Map<number, Json[]>;
  /** Commits that refs point at, by `heads/<branch>` or `tags/<tag>`. */
  refs: Map<string, string>;
  authors: Map<string, string>;
  /** Workflow runs, newest first as GitHub lists them. */
  runs: Json[];
  /** Repository events, newest first. */
  events: Json[];
}

/** A personal access token the fake knows: whose it is, its expiry and what it reaches. */
export interface FakeToken {
  login: string;
  /** Sent as GitHub's github-authentication-token-expiration header; null never expires. */
  expiresAt?: Date | null;
  /** Repos (`owner/name`) the token reaches; each must be added with addRepo. */
  repos?: string[];
  /** The `permissions` GitHub reports on each repo for this token; default read only. */
  permissions?: { admin?: boolean; maintain?: boolean; push?: boolean };
  /** The write-back permissions the token has; default none. */
  writes?: ("comments" | "statuses")[];
}

export interface CannedResponse {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

/** A GitHub App the fake made from a manifest. */
interface FakeApp {
  id: number;
  slug: string;
  owner: string;
  manifest: Json;
  pem: string;
  publicKey: string;
  webhookSecret: string;
  installations: { id: number; account: string; repos: string[]; permissions: Json }[];
  organization: boolean;
}

export interface FakeGitHub {
  /** The API base URL, for ASHLOG_GITHUB_API_URL or a client's `baseUrl`. */
  url: string;
  /** Who is signed in to the fake's web pages: the owner of an App made for a personal account. */
  login: string;
  /** The Apps made from manifests, by id; change `installations` to uninstall one or remove a repo. */
  apps: Map<number, FakeApp>;
  /** Every request received, in order (method and path with query). */
  requests: { method: string; path: string; authorization?: string; ifNoneMatch?: string }[];
  /** Adds a repo, `owner/name`. */
  addRepo: (fullName: string, fields?: Json) => void;
  /** Adds or replaces a pull request on a repo; returns it. */
  addPull: (fullName: string, pull: Json & { number: number }) => Json;
  addReview: (fullName: string, pull: number, review: Json) => void;
  /** Adds a check run to a commit; one with the `id` of an earlier run there replaces it, as it finishes. */
  addCheckRun: (fullName: string, sha: string, run: Json) => void;
  addStatus: (fullName: string, sha: string, status: Json) => void;
  /** The comments on a pull request, oldest first. */
  commentsOn: (fullName: string, pull: number) => Json[];
  /** The statuses of a commit, oldest first. */
  statusesOf: (fullName: string, sha: string) => Json[];
  /** Locks a pull request's conversation, so nobody can comment on it. */
  lock: (fullName: string, pull: number) => void;
  /** Points a branch at a commit, by its author. */
  setBranch: (fullName: string, branch: string, sha: string, author?: string) => void;
  /** Pushes a tag at a commit, at a time; the repo's events tell of it. */
  pushTag: (fullName: string, tag: string, sha: string, pushedAt: Date) => void;
  deleteTag: (fullName: string, tag: string, deletedAt: Date) => void;
  /**
   * Adds a finished GitHub Actions run on a branch or tag, with a check run per
   * job (name to conclusion). Fields replace the run's own. Returns its id.
   */
  addWorkflowRun: (
    fullName: string,
    run: {
      workflow: string;
      ref: string;
      sha: string;
      jobs: Record<string, string>;
      fields?: Json;
    },
  ) => number;
  /** Paths matching any of these get GitHub's 403 for a permission the App lacks. */
  forbidden: RegExp[];
  /** A webhook delivery as GitHub would send it: the body and headers to post, signed with `secret`. */
  delivery: (
    event: string,
    payload: unknown,
    secret: string,
  ) => { body: string; headers: Record<string, string> };
  /**
   * Lets GET /user and GET /user/repos answer for this token (others get 401),
   * and holds it to its expiry and repos on /repos. Adding it again changes it.
   */
  addToken: (token: string, info: FakeToken) => void;
  /** Revokes a token: every request with it gets 401 until it is added again. */
  revokeToken: (token: string) => void;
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
  const tokens = new Map<string, FakeToken>();
  const revoked = new Set<string>();
  const apps = new Map<number, FakeApp>();
  /** Manifest codes not yet converted, and the App each one makes. */
  const codes = new Map<string, number>();
  /** Installation tokens handed out, and their installation and expiry. */
  const installTokens = new Map<
    string,
    { installation: number; expires: number; permissions: Json }
  >();
  /** Locked pull requests, as `<repo>#<number>`. */
  const locked = new Set<string>();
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

  /** One page of a list, by the per_page and page of the query. */
  function pageOf<T>(items: T[], query: URLSearchParams): T[] {
    const perPage = Number(query.get("per_page") ?? 30);
    const page = Number(query.get("page") ?? 1);
    return items.slice((page - 1) * perPage, page * perPage);
  }

  const isExpired = (token: FakeToken) =>
    token.expiresAt !== undefined &&
    token.expiresAt !== null &&
    token.expiresAt.getTime() <= Date.now();

  /**
   * Why a /repos request is refused: 401 for a revoked or expired token or one of
   * an uninstalled App, 404 for a repo out of its reach. A token the fake was
   * never told about reads everything.
   */
  function refusal(path: string, auth?: string): CannedResponse | undefined {
    const secret = bearer(auth);
    const token = tokens.get(secret);
    const held = installTokens.get(secret);
    const install = held && installationOf(held.installation);
    if (revoked.has(secret) || (token && isExpired(token)) || (held && !install)) {
      return { status: 401, headers, body: { message: "Bad credentials" } };
    }
    const reach = install?.repos ?? (token && (token.repos ?? []));
    const name = path.split("/").slice(2, 4).join("/").toLowerCase();
    if (!reach || reach.some((r) => r.toLowerCase() === name)) return undefined;
    return { status: 404, headers, body: { message: "Not Found" } };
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
      return pageOf(repo.reviews.get(Number(id)) ?? [], query);
    }
    if (kind === "issues" && sub === "comments" && parts.length === 6) {
      return pageOf(repo.comments.get(Number(id)) ?? [], query);
    }
    if (kind === "events" && parts.length === 4) return pageOf(repo.events, query);
    if (kind === "actions" && id === "runs" && parts.length === 5) {
      const runs = repo.runs.filter((r) => r.head_sha === query.get("head_sha"));
      return { total_count: runs.length, workflow_runs: pageOf(runs, query) };
    }
    if (kind === "commits" && parts.length >= 6) {
      // The commit is a sha, `heads/<branch>` or `tags/<tag>`; names may hold slashes.
      const ref = decodeURIComponent(parts.slice(4, -1).join("/"));
      const what = parts.at(-1);
      const sha = /^(heads|tags)\//.test(ref) ? repo.refs.get(ref) : ref;
      if (sha === undefined) return undefined;
      // Every status, newest first; `status` below combines them.
      if (what === "statuses") return pageOf([...(repo.statuses.get(sha) ?? [])].reverse(), query);
      if (what === "check-suites") {
        const name = repo.authors.get(sha);
        const suites = name ? [{ id: 1, head_sha: sha, head_commit: { author: { name } } }] : [];
        return { total_count: suites.length, check_suites: pageOf(suites, query) };
      }
      if (what === "check-runs") {
        const runs = repo.checkRuns.get(sha) ?? [];
        return { total_count: runs.length, check_runs: pageOf(runs, query) };
      }
      if (what === "status") {
        const statuses = repo.statuses.get(sha) ?? [];
        const state = statuses.some((s) => s.state === "failure" || s.state === "error")
          ? "failure"
          : statuses.some((s) => s.state === "pending") || statuses.length === 0
            ? "pending"
            : "success";
        return {
          state,
          sha,
          total_count: statuses.length,
          statuses: pageOf(statuses, query),
        };
      }
    }
    return undefined;
  }

  /** GitHub's expiry header text, such as "2027-01-15 12:00:00 UTC". */
  const expiryHeader = (at: Date) => `${at.toISOString().slice(0, 19).replace("T", " ")} UTC`;

  /** GET /user and /user/repos, which answer for the token that calls them. */
  function userRoute(path: string, query: URLSearchParams, auth?: string): CannedResponse {
    const token = tokens.get(bearer(auth));
    if (!token || isExpired(token))
      return { status: 401, headers, body: { message: "Bad credentials" } };
    const extra = token.expiresAt
      ? { ...headers, "github-authentication-token-expiration": expiryHeader(token.expiresAt) }
      : headers;
    if (path === "/user")
      return { status: 200, headers: extra, body: { login: token.login, id: 1 } };
    const perPage = Number(query.get("per_page") ?? 30);
    const page = Number(query.get("page") ?? 1);
    const all = (token.repos ?? []).map((name) => ({
      ...repoOf(name).repo,
      permissions: { pull: true, push: false, admin: false, maintain: false, ...token.permissions },
    }));
    return { status: 200, headers: extra, body: all.slice((page - 1) * perPage, page * perPage) };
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

  const bearer = (auth?: string) => auth?.replace(/^(Bearer|token) /i, "") ?? "";

  /** The App a JWT was signed for, if its signature, issuer and expiry hold. */
  function appOfJwt(auth?: string): FakeApp | undefined {
    const [head, payload, sig] = bearer(auth).split(".");
    if (!head || !payload || !sig) return undefined;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as Json;
    const app = apps.get(Number(claims.iss));
    if (!app || Number(claims.exp) * 1000 < Date.now()) return undefined;
    const data = Buffer.from(`${head}.${payload}`);
    const ok = verify("RSA-SHA256", data, app.publicKey, Buffer.from(sig, "base64url"));
    return ok ? app : undefined;
  }

  const installationOf = (id: number) =>
    [...apps.values()].flatMap((a) => a.installations).find((i) => i.id === id);

  const redirect = (res: ServerResponse, location: string) => {
    res.writeHead(302, { location });
    res.end();
  };

  /** The writes write-back makes: a comment on a pull request, a status on a commit. */
  function writeRoute(path: string, body: string, auth?: string): CannedResponse | undefined {
    const match = path.match(
      /^\/repos\/([^/]+\/[^/]+)\/(?:issues\/(\d+)\/comments|statuses\/(\w+))$/,
    );
    const repo = repos.get(match?.[1]?.toLowerCase() ?? "");
    if (!match || !repo) return undefined;
    const [, name = "", number, sha = ""] = match;
    const installation = installTokens.get(bearer(auth));
    const token = tokens.get(bearer(auth));
    const permission = number ? "pull_requests" : "statuses";
    const may = installation
      ? installation.permissions[permission] === "write"
      : token?.writes?.includes(number ? "comments" : "statuses");
    const by = installation ? "integration" : "personal access token";
    const refuse = (message: string) => ({ status: 403, headers, body: { message } });
    if (!may) return refuse(`Resource not accessible by ${by}`);
    if (number && locked.has(`${name.toLowerCase()}#${number}`)) {
      return refuse("Unable to create comment because issue is locked.");
    }
    const made = { id: nextId++, ...(JSON.parse(body) as Json) };
    if (number) list(repo.comments, Number(number)).push(made);
    else list(repo.statuses, sha).push(made);
    return { status: 201, headers, body: made };
  }

  /** The App pages and App API; undefined when the request is not one of them. */
  function appRoute(req: IncomingMessage, url: URL, body: string): CannedResponse | undefined {
    const path = url.pathname;
    const created = path.match(/^(?:\/organizations\/([^/]+))?\/settings\/apps\/new$/);
    if (req.method === "POST" && created) {
      const manifest = JSON.parse(new URLSearchParams(body).get("manifest") ?? "{}") as Json;
      const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const id = nextId++;
      const slug = `${String(manifest.name ?? "app")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")}-${id}`;
      apps.set(id, {
        id,
        slug,
        owner: created[1] ?? fake.login,
        manifest,
        pem: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
        publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
        webhookSecret: randomBytes(20).toString("hex"),
        installations: [],
        organization: created[1] !== undefined,
      });
      const code = randomBytes(10).toString("hex");
      codes.set(code, id);
      const state = url.searchParams.get("state") ?? "";
      const back = `${manifest.redirect_url}?code=${code}&state=${encodeURIComponent(state)}`;
      return { status: 302, headers: { location: back } };
    }
    const conversion = path.match(/^\/app-manifests\/([^/]+)\/conversions$/);
    if (req.method === "POST" && conversion) {
      const app = apps.get(codes.get(conversion[1] ?? "") ?? 0);
      if (!app) return { status: 404, headers, body: { message: "Not Found" } };
      codes.delete(conversion[1] ?? "");
      const { pem, webhookSecret, id, slug, owner } = app;
      const htmlUrl = `${fake.url}/apps/${slug}`;
      const answer = { id, slug, name: app.manifest.name, owner: { login: owner } };
      return {
        status: 201,
        headers,
        body: { ...answer, html_url: htmlUrl, pem, webhook_secret: webhookSecret },
      };
    }
    const install = path.match(/^\/apps\/([^/]+)\/installations\/new$/);
    if (req.method === "GET" && install) {
      const app = [...apps.values()].find((a) => a.slug === install[1]);
      if (!app) return { status: 404, headers, body: { message: "Not Found" } };
      const owned = [...repos.values()]
        .map((r) => String(r.repo.full_name))
        .filter((name) => name.toLowerCase().startsWith(`${app.owner.toLowerCase()}/`));
      const permissions = { ...(app.manifest.default_permissions as Json) };
      const installation = { id: nextId++, account: app.owner, repos: owned, permissions };
      app.installations = [installation];
      const setup = app.manifest.setup_url;
      const to = setup ? `${setup}?installation_id=${installation.id}&setup_action=install` : "/";
      return { status: 302, headers: { location: to } };
    }
    const asks = path.match(/^(?:\/organizations\/[^/]+)?\/settings\/apps\/([^/]+)\/permissions$/);
    if (req.method === "GET" && asks) {
      const app = [...apps.values()].find((a) => a.slug === asks[1]);
      if (!app) return { status: 404, headers, body: { message: "Not Found" } };
      for (const installation of app.installations) {
        Object.assign(installation.permissions, { pull_requests: "write", statuses: "write" });
      }
      return { status: 200, headers, body: { message: "Permissions changed and approved." } };
    }
    if (req.method === "GET" && path === "/app/installations") {
      const app = appOfJwt(req.headers.authorization);
      if (!app)
        return { status: 401, headers, body: { message: "A JSON web token could not be decoded" } };
      const body = app.installations.map((i) => ({
        id: i.id,
        app_id: app.id,
        account: { login: i.account },
        html_url: `${fake.url}${app.organization ? `/organizations/${app.owner}` : ""}/settings/installations/${i.id}`,
        permissions: i.permissions,
      }));
      return { status: 200, headers, body };
    }
    const access = path.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
    if (req.method === "POST" && access) {
      const app = appOfJwt(req.headers.authorization);
      const id = Number(access[1]);
      if (!app) return { status: 401, headers, body: { message: "Bad credentials" } };
      if (!app.installations.some((i) => i.id === id)) {
        return { status: 404, headers, body: { message: "Not Found" } };
      }
      const token = `ghs_${randomBytes(12).toString("hex")}`;
      const expires = Date.now() + 60 * 60 * 1000;
      const permissions = { ...installationOf(id)?.permissions };
      installTokens.set(token, { installation: id, expires, permissions });
      return { status: 201, headers, body: { token, expires_at: new Date(expires).toISOString() } };
    }
    if (req.method === "GET" && path === "/installation/repositories") {
      const held = installTokens.get(bearer(req.headers.authorization));
      const installation = held && held.expires > Date.now() && installationOf(held.installation);
      if (!installation) return { status: 401, headers, body: { message: "Bad credentials" } };
      const perPage = Number(url.searchParams.get("per_page") ?? 30);
      const page = Number(url.searchParams.get("page") ?? 1);
      const all = installation.repos.map((name) => repoOf(name).repo);
      const repositories = all.slice((page - 1) * perPage, page * perPage);
      return { status: 200, headers, body: { total_count: all.length, repositories } };
    }
    return undefined;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://fake.github");
    let body = "";
    for await (const chunk of req) body += chunk;
    const ifNoneMatch = req.headers["if-none-match"];
    requests.push({
      method: req.method ?? "GET",
      path: url.pathname + url.search,
      ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
      ...(typeof ifNoneMatch === "string" ? { ifNoneMatch } : {}),
    });
    const next = canned.shift();
    const app = next
      ? undefined
      : (appRoute(req, url, body) ??
        (req.method === "POST"
          ? writeRoute(url.pathname, body, req.headers.authorization)
          : undefined));
    if (next) {
      send(res, next.status, next.headers ?? {}, next.body);
    } else if (app?.status === 302) {
      redirect(res, app.headers?.location ?? "/");
    } else if (app) {
      send(res, app.status, app.headers ?? {}, app.body);
    } else if (req.method !== "GET") {
      send(res, 405, headers, { message: "The fake GitHub does not answer this." });
    } else if (url.pathname === "/user" || url.pathname === "/user/repos") {
      const answer = userRoute(url.pathname, url.searchParams, req.headers.authorization);
      send(res, answer.status, answer.headers ?? {}, answer.body);
    } else if (fake.forbidden.some((re) => re.test(url.pathname))) {
      send(res, 403, headers, { message: "Resource not accessible by integration" });
    } else if (refusal(url.pathname, req.headers.authorization)) {
      const answer = refusal(url.pathname, req.headers.authorization) as CannedResponse;
      send(res, answer.status, answer.headers ?? {}, answer.body);
    } else {
      const body = route(url.pathname, url.searchParams);
      const text = JSON.stringify(body ?? null);
      const etag = `"${createHash("sha256").update(text).digest("hex").slice(0, 32)}"`;
      if (body === undefined) send(res, 404, headers, { message: "Not Found" });
      else if (ifNoneMatch === etag) send(res, 304, { ...headers, etag });
      else send(res, 200, { ...headers, etag }, body);
    }
  }

  const server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  const fake: FakeGitHub = {
    url: `http://127.0.0.1:${port}`,
    login: "octo",
    apps,
    requests,
    headers,
    forbidden: [],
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
        comments: new Map(),
        refs: new Map(),
        authors: new Map(),
        runs: [],
        events: [],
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
      const runs = list(repoOf(fullName).checkRuns, sha);
      const full: Json = { id: nextId++, head_sha: sha, ...run };
      const earlier = runs.findIndex((r) => r.id === full.id);
      if (earlier === -1) runs.push(full);
      else runs[earlier] = full;
    },
    addStatus(fullName, sha, status) {
      list(repoOf(fullName).statuses, sha).push({ id: nextId++, ...status });
    },
    commentsOn: (fullName, pull) => repoOf(fullName).comments.get(pull) ?? [],
    statusesOf: (fullName, sha) => repoOf(fullName).statuses.get(sha) ?? [],
    lock(fullName, pull) {
      locked.add(`${fullName.toLowerCase()}#${pull}`);
    },
    setBranch(fullName, branch, sha, author = "octo") {
      const repo = repoOf(fullName);
      repo.refs.set(`heads/${branch}`, sha);
      repo.authors.set(sha, author);
    },
    pushTag(fullName, tag, sha, pushedAt) {
      const repo = repoOf(fullName);
      repo.refs.set(`tags/${tag}`, sha);
      const payload = { ref: tag, ref_type: "tag" };
      repo.events.unshift({ type: "CreateEvent", created_at: pushedAt.toISOString(), payload });
    },
    deleteTag(fullName, tag, deletedAt) {
      const repo = repoOf(fullName);
      repo.refs.delete(`tags/${tag}`);
      const payload = { ref: tag, ref_type: "tag" };
      repo.events.unshift({ type: "DeleteEvent", created_at: deletedAt.toISOString(), payload });
    },
    addWorkflowRun(fullName, { workflow, ref, sha, jobs, fields }) {
      const repo = repoOf(fullName);
      const id = nextId++;
      const suite = nextId++;
      const html_url = `https://github.com/${fullName}/actions/runs/${id}`;
      const results = Object.values(jobs);
      // The same workflow keeps its id from run to run, as on GitHub.
      const known = repo.runs.find((r) => r.name === workflow)?.workflow_id;
      const failed = results.some((c) => c !== "success" && c !== "skipped");
      repo.runs.unshift({
        id,
        name: workflow,
        workflow_id: known ?? nextId++,
        check_suite_id: suite,
        head_branch: ref,
        head_sha: sha,
        status: "completed",
        conclusion: failed ? "failure" : "success",
        html_url,
        ...fields,
      });
      for (const [name, conclusion] of Object.entries(jobs)) {
        const job = nextId++;
        list(repo.checkRuns, sha).push({
          id: job,
          name,
          head_sha: sha,
          status: "completed",
          conclusion,
          html_url: `${html_url}/job/${job}`,
          app: { slug: "github-actions" },
          check_suite: { id: suite },
          output: { title: "Secret log line", summary: "Secret log line" },
        });
      }
      return id;
    },
    delivery(event, payload, secret) {
      const body = JSON.stringify(payload);
      const signature = createHmac("sha256", secret).update(body).digest("hex");
      return {
        body,
        headers: {
          "content-type": "application/json",
          "x-github-event": event,
          "x-github-delivery": randomUUID(),
          "x-hub-signature-256": `sha256=${signature}`,
        },
      };
    },
    addToken(token, info) {
      revoked.delete(token);
      tokens.set(token, info);
    },
    revokeToken(token) {
      tokens.delete(token);
      revoked.add(token);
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
  return fake;
}
