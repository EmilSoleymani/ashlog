# Linux CI on pull requests, the full OS matrix on main, and UI proof made by CI

Agents open most of Ashlog's pull requests and the owner reviews every one, so CI has to give fast feedback on PRs and still catch Windows and macOS breaks. The repo is public, so GitHub-hosted runners cost nothing on any OS; the split is about speed (macOS runners queue longer), not billing.

**On every pull request (Linux, Node 26):** Biome, typecheck, Vitest, build, the OpenAPI drift check, and Playwright on Chromium when `web`, `server` or `core` changed. **On push to main:** all of that again, plus a matrix of Linux, Windows and macOS × Node 24.15 and 26 that runs Vitest, packs the npm tarball, installs it, starts `ashlog` and checks `/health`, plus a Docker build without pushing. When a main run fails, the workflow opens one GitHub issue labelled `needs-triage` (or comments on the open one), so the break stays visible without anyone watching Actions, and loops never pick it up before triage.

**UI proof.** Agents in cloud sessions cannot attach images to a pull request, and a run's own screenshots prove little. So CI makes the proof. Every UI change comes with a **proof spec**: a Playwright spec under `proof/` that walks the feature with screenshots and video on. A PR job runs the proof specs the PR touched and keeps one comment on the PR up to date with the screenshots and a short GIF inline (GitHub does not play linked video). The images are committed to an orphan `pr-media` branch and deleted when the PR closes. The full `.webm` video, the HTML report and the Playwright trace are uploaded as run artifacts. A PR that changes `web/` without adding or editing a proof spec fails, unless the owner adds the `no-ui-proof` label (pure refactors). Agents add two or three lines to the PR body on what to look at in the proof. We rejected GitHub Pages for the report (a deploy per PR on one shared site) and pixel-diff snapshot tests in v1 (fonts render differently per OS, and agents tend to update the snapshot to make them pass).

**Releases.** Pushing a `v*` tag publishes the `ashlog` npm package with provenance and a multi-arch (amd64 and arm64) image to `ghcr.io/emilsoleymani/ashlog`, and drafts the GitHub release notes. Versions are semver, 0.x until v1. Only the owner pushes tags; loops never release.

## Consequences

- The UI ticket template and the agent protocol for this repo say "add or update a proof spec" and "say what to look at".
- The proof job needs `contents: write` (for `pr-media`) and `pull-requests: write`; it runs only for branches in this repo, not forks.
- Drag-and-drop e2e and proof specs run on Chromium only (native drag is unreliable to automate in Firefox, see the drag-and-drop research).
- How users' own CI reports into Ashlog is a separate question (#35).
- When the proof job runs was changed by ADR 0013: the run asks for it with the `ui-proof` label once it is satisfied, instead of every push that touches a proof spec.
- **macOS has its own workflow (updated 2026-12-24).** GitHub's macOS pool had no free runners for hours at a time, so main runs ended red or held up the next one with nothing broken. The macOS jobs now run in `ci-macos.yml`, where a job that never gets a runner blocks nothing and a real failure still opens the issue. The cost is that a green CI badge does not cover macOS. We tried the Intel runners (`macos-15-intel`) as well: they were no more reliable, so the jobs stay on Apple silicon.
