// The one GitHub client every GitHub feature uses (ADR 0006). It is read-only
// in code: anything but GET throws, except the one write each write-back toggle
// of the call's connection allows while it is on. GETs send the last ETag for their URL and treat a 304 as "no
// change"; GitHub's poll-interval and rate-limit headers delay the next
// request instead of failing it.
import { AshlogError } from "./errors.ts";

export const DEFAULT_GITHUB_API_URL = "https://api.github.com";

/** The GitHub API base URL: `ASHLOG_GITHUB_API_URL` (a fake GitHub in tests), else github.com. */
export function githubApiUrl(env: Record<string, string | undefined> = process.env): string {
  const url = env.ASHLOG_GITHUB_API_URL?.trim();
  return (url || DEFAULT_GITHUB_API_URL).replace(/\/+$/, "");
}

/** What write-back can do for a connection, each behind its own toggle (ADR 0006). */
export const WRITE_BACK_FEATURES = ["comments", "statuses"] as const;
export type WriteBackFeature = (typeof WRITE_BACK_FEATURES)[number];
export type WriteBackToggles = Record<WriteBackFeature, boolean>;

/** GitHub asks for at least a second between writes. */
export const WRITE_GAP_MS = 1000;

export interface GitHubClientOptions {
  /** The credential a connection hands the client: a token, or a function that fetches one; "" sends none. */
  credential: string | (() => string | Promise<string>);
  /** The API base URL; defaults to `githubApiUrl()`. */
  baseUrl?: string;
  /**
   * The connection's write-back toggles, asked before every write: each one that
   * is on allows its own request (WRITE_BACK_POSTS) and no other.
   */
  writeBack?: () => WriteBackToggles;
  /** How many times a rate-limited request is retried after waiting; default 3. */
  maxRetries?: number;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface GitHubResponse<T> {
  /** The body: the cached one when GitHub answered 304. */
  data: T;
  /** False when GitHub answered 304 Not Modified to the stored ETag. */
  changed: boolean;
  status: number;
  /** GitHub's response headers (on a 304, those of the 304). */
  headers: Headers;
}

/** A failed GitHub request (code github_failed), with GitHub's own status. */
export class GitHubError extends AshlogError {
  readonly githubStatus: number;
  /** GitHub refused it over a rate limit, not over the credential or the path. */
  readonly rateLimited: boolean;

  constructor(githubStatus: number, message: string, hint: string, rateLimited = false) {
    super("github_failed", message, hint);
    this.name = "GitHubError";
    this.githubStatus = githubStatus;
    this.rateLimited = rateLimited;
  }
}

export interface GitHubClient {
  get: <T = unknown>(path: string) => Promise<GitHubResponse<T>>;
  request: <T = unknown>(
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<GitHubResponse<T>>;
  /** Drops the held answers and ETags of every path that matches. */
  forget: (matches: (path: string) => boolean) => void;
  /** Requests sent to GitHub so far, retries included. */
  readonly sent: number;
}

interface Cached {
  etag: string;
  data: unknown;
}

const RETRY_STATUSES = new Set([403, 429]);

/**
 * POSTs that only trade credentials and change nothing on GitHub: the App
 * manifest conversion and installation tokens. They are allowed while
 * write-back is off.
 */
const AUTH_POSTS = [
  /^\/app-manifests\/[^/]+\/conversions$/,
  /^\/app\/installations\/\d+\/access_tokens$/,
];

const isAuthPost = (verb: string, path: string) =>
  verb === "POST" && AUTH_POSTS.some((re) => re.test(path.split("?")[0] ?? ""));

/** The one request each write-back toggle allows. */
const WRITE_BACK_POSTS: Record<WriteBackFeature, RegExp> = {
  comments: /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/,
  statuses: /^\/repos\/[^/]+\/[^/]+\/statuses\/[^/]+$/,
};

function isAllowedWrite(verb: string, path: string, toggles?: WriteBackToggles): boolean {
  if (verb !== "POST" || !toggles) return false;
  return WRITE_BACK_FEATURES.some((f) => toggles[f] && WRITE_BACK_POSTS[f].test(path));
}

/** How long GitHub asks us to wait, in ms, from rate-limit headers; undefined when it does not. */
function rateLimitWait(headers: Headers, now: number): number | undefined {
  const retryAfter = headers.get("retry-after");
  if (retryAfter !== null && Number.isFinite(Number(retryAfter))) {
    return Math.max(0, Number(retryAfter) * 1000);
  }
  if (headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(headers.get("x-ratelimit-reset"));
    // Without a reset time, GitHub says to wait at least a minute.
    return Number.isFinite(reset) && reset > 0 ? Math.max(0, reset * 1000 - now) : 60_000;
  }
  return undefined;
}

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const baseUrl = (options.baseUrl ?? githubApiUrl()).replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxRetries = options.maxRetries ?? 3;
  const cache = new Map<string, Cached>();
  /** No request at all before this time (rate limits apply to the whole credential). */
  let pausedUntil = 0;
  /** Per URL: no request before this time (x-poll-interval). */
  const pollAfter = new Map<string, number>();
  /** No write before this time. */
  let writeAfter = 0;
  let sent = 0;

  async function waitFor(url: string, write: boolean): Promise<void> {
    const until = Math.max(pausedUntil, pollAfter.get(url) ?? 0, write ? writeAfter : 0);
    const wait = until - now();
    if (wait > 0) await sleep(wait);
  }

  async function credential(): Promise<string> {
    return typeof options.credential === "function"
      ? await options.credential()
      : options.credential;
  }

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<GitHubResponse<T>> {
    const verb = method.toUpperCase();
    const write = verb !== "GET" && !isAuthPost(verb, path);
    const checkWrite = () => {
      if (!write || isAllowedWrite(verb, path, options.writeBack?.())) return;
      throw new AshlogError(
        "github_read_only",
        `Ashlog is read-only on GitHub: refused ${verb} ${path}.`,
        "Write-back in Settings lets Ashlog comment on linked pull requests and set their " +
          "commit status, and nothing else.",
      );
    };
    checkWrite();
    const url = `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const cached = verb === "GET" ? cache.get(url) : undefined;
    for (let attempt = 0; ; attempt++) {
      await waitFor(url, write);
      const headers: Record<string, string> = {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      };
      const secret = await credential();
      if (secret) headers.authorization = `Bearer ${secret}`;
      if (cached) headers["if-none-match"] = cached.etag;
      if (body !== undefined) headers["content-type"] = "application/json";
      // Last thing before sending: the toggle may have gone off during a wait.
      checkWrite();
      if (write) writeAfter = now() + WRITE_GAP_MS;
      sent++;
      const res = await doFetch(url, {
        method: verb,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const wait = rateLimitWait(res.headers, now());
      if (wait !== undefined) pausedUntil = now() + wait;
      const pollInterval = Number(res.headers.get("x-poll-interval"));
      if (pollInterval > 0) pollAfter.set(url, now() + pollInterval * 1000);

      if (wait !== undefined && RETRY_STATUSES.has(res.status) && attempt < maxRetries) {
        await res.body?.cancel();
        continue;
      }
      if (res.status === 304 && cached) {
        return { data: cached.data as T, changed: false, status: 304, headers: res.headers };
      }
      if (!res.ok) {
        const text = await res.text();
        throw new GitHubError(
          res.status,
          `GitHub answered ${res.status} to ${verb} ${path}: ${text.slice(0, 200)}`,
          res.status === 401
            ? "The connection's credential was refused; check or replace it."
            : "Check the connection and that it can reach this repository.",
          // A secondary rate limit may come without headers and only say so.
          RETRY_STATUSES.has(res.status) && (wait !== undefined || /rate limit/i.test(text)),
        );
      }
      const data = (res.status === 204 ? undefined : await res.json()) as T;
      const etag = res.headers.get("etag");
      if (verb === "GET" && etag) cache.set(url, { etag, data });
      return { data, changed: true, status: res.status, headers: res.headers };
    }
  }

  return {
    get: (path) => request("GET", path),
    request,
    forget(matches) {
      for (const held of [cache, pollAfter]) {
        for (const url of [...held.keys()]) {
          if (matches(url.slice(baseUrl.length))) held.delete(url);
        }
      }
    },
    get sent() {
      return sent;
    },
  };
}
