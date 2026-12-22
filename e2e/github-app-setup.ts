// A GitHub App connection made through the API against the worker's fake
// GitHub, for specs about what comes after the manifest flow.
import type { FakeGitHub } from "../packages/core/src/github-fake.ts";
import type { Ashlog } from "./fixtures.ts";

/** Creates and installs an App in `account`, reaching `repos`; returns the connection's id. */
export async function connectApp(
  ashlog: Ashlog,
  github: FakeGitHub,
  account: string,
  repos: string[],
): Promise<number> {
  github.login = account;
  for (const repo of repos) github.addRepo(repo);
  const { state, postUrl, manifest } = await ashlog.api<{
    state: string;
    postUrl: string;
    manifest: unknown;
  }>("POST", "/github/app-manifests", { origin: ashlog.url });
  const created = await fetch(postUrl, {
    method: "POST",
    body: new URLSearchParams({ manifest: JSON.stringify(manifest) }),
    redirect: "manual",
  });
  const code = new URL(created.headers.get("location") ?? "").searchParams.get("code");
  const { id, app } = await ashlog.api<{ id: number; app: { installUrl: string } }>(
    "POST",
    `/github/app-manifests/${state}/conversion`,
    { code },
  );
  await fetch(app.installUrl, { redirect: "manual" });
  await ashlog.api("POST", `/github/connections/${id}/check-install`);
  return id;
}

/** Posts a webhook delivery to Ashlog as GitHub would: signed, without a token. */
export function deliver(
  ashlog: Ashlog,
  github: FakeGitHub,
  event: string,
  payload: unknown,
  secret: string,
): Promise<Response> {
  const { body, headers } = github.delivery(event, payload, secret);
  return fetch(`${ashlog.url}/github/webhooks`, { method: "POST", body, headers });
}
