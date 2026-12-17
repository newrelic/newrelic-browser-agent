Triage and reduce the open Dependabot alerts for this repo
(https://github.com/newrelic/newrelic-browser-agent/security/dependabot).
Tracked in NR-629733. This command is **manual only** — do not schedule or
automate it.

The goal is fewer open alerts with the least human toil, without changing
shipped agent code beyond a dependency version bump.

Arguments: `--dry-run` runs steps 1–3 only (no branch, no install changes, no
commits) and ends by printing the plan table.

## Ground rules

- Never push, open PRs, or dispatch workflows.
- Writes happen only after the plan table (step 3) is approved, and only for
  the approved rows: local commits (step 4), alert dismissals on GitHub
  (step 5) and Jira tickets (step 6). Dismissals and tickets are visible to
  others and hard to undo, so never run them under `--dry-run`.
- Fixes are **version bumps only** (`npm update <pkg>` or an `overrides`
  entry). A fix that needs a source change or a major bump of a direct
  dependency is "not straightforward": do not attempt it.
- Read [publish-security-build-path.md](../rules/publish-security-build-path.md)
  before editing root `package.json`, the root lockfile, or anything under
  `.github/`. Use `--ignore-scripts` on `npm update`/`npm install` that change
  the lockfile.
- Never print secrets; refer to credentials by name.

## Steps

1. **Preconditions.**
   - `git branch --show-current` must not be `main` (skip for `--dry-run`).
   - `git status --porcelain` must show no tracked changes (skip for
     `--dry-run`, which writes nothing).
   - `gh auth status` must show `repo` scope.
   - Real runs: run plain `npm ci` so `node_modules` matches the lockfile.
     `--ignore-scripts` breaks git dependencies such as
     `@newrelic/nr-querypack`, which generate files at install time, so the
     unit tests fail to load without the scripts.
   - `--dry-run`: install nothing. `npm ls` without `--package-lock-only`
     reads `node_modules`, which can drift from the lockfile while still
     satisfying every version range, so it reports no problems. Use
     `--package-lock-only` for every `npm ls` here; `npm audit` already reads
     the lockfile.

2. **Check the Dependabot rules (manual).** GitHub has no REST or GraphQL API
   for Dependabot alert rules ("Manage Advanced Rules" / "Manage Dependabot
   Rules"), so the command cannot verify them. Print the expected rules below
   and ask the user to confirm them in Settings → Advanced Security →
   Dependabot → Dependabot rules. Do not block the run on this step.

   <!-- Expected rules are undecided. Get guidance from the security team, then
        list each agreed rule here: name, match criteria, action. -->

3. **Fetch, classify and plan.**

   ```
   gh api 'repos/newrelic/newrelic-browser-agent/dependabot/alerts?state=open&per_page=100' --paginate
   ```

   Quote the URL (zsh globs `?` and `&`). `--paginate` concatenates JSON arrays
   (`[...][...]`); merge them before parsing. Capture per alert: number,
   severity, `dependency.manifest_path`, package, vulnerable range, and
   `security_vulnerability.first_patched_version.identifier` (absent means no
   upstream fix).

   **Group alerts by package and manifest.** One package often has many
   alerts with different patched versions (e.g. `undici`); the work is one bump
   to the highest patched version.

   **Bucket.**

   | Bucket | Test |
   | ------ | ---- |
   | **Shipped** | root manifest **and** `npm ls --package-lock-only --omit=dev --all` finds the package (reachable from root `dependencies`). GitHub's `scope` field is unreliable here. |
   | **Not shipped** | everything else: root dev-only packages, `tools/**`, `.github/actions/package-lock.json` |

   **Non-breaking test.** For root-lockfile packages read
   `vulnerabilities.<pkg>.fixAvailable` from `npm audit --json`:
   - `true` → non-breaking.
   - an object with `isSemVerMajor: true` → **major bump**; its `name` and
     `version` are the tool to upgrade.
   - `false` → no fix available.

   A blanket `npm audit fix` rewrites hundreds of lockfile entries, so use
   targeted `npm update <pkg>` or `overrides` only. Packages under `tools/**`
   have no root audit: the bump is a major bump when the alert's patched
   version has a higher major than the version in that app's `package.json`.

   **Action.**

   | Bucket | Severity | Fix available | Action |
   | ------ | -------- | ------------- | ------ |
   | Not shipped | any | non-breaking bump | **Fix** |
   | Not shipped | critical/high | major bump of our tooling | **Jira ticket** |
   | Not shipped | medium/low | major bump of our tooling | **Dismiss** |
   | Not shipped | any | none | **Dismiss** |
   | Shipped | critical/high/medium | non-breaking bump | **Fix** |
   | Shipped | critical/high/medium | major bump or none | **Jira ticket** |
   | Shipped | low | any | **Dismiss** |
   | `.github/actions` lockfile (release path) | any | any | **Report only** |

   Print one row per package (alert numbers, severity, manifest, bucket,
   action, reason), with a **critical-severity callout** above the table
   listing every critical alert and its action even when it is not shipped.
   Stop for approval. Nothing later runs for a row the user did not approve.

4. **Fix** (approved **Fix** rows). Keep one branch per bucket so each can
   become its own PR: shipped, root dev dependencies, `tools/**`.

   - **Root lockfile.** Before the first change, run `npm run cdn:build:prod`
     and save `shasum -a 256 build/*` as the baseline (same Node as `.nvmrc`).
     Then, per package:
     1. `npm update <pkg> --ignore-scripts`.
     2. Lockfile unchanged → the alert is stale (already at or above the
        patched version). Report it; do not dismiss it.
     3. `--ignore-scripts` skipped the install scripts of the new versions.
        Compare `package-lock.json` with `HEAD`: for every changed or added
        entry with `"hasInstallScript": true`, run `npm rebuild <entry>`
        before verifying, and say so in the report.
     4. Re-run `npm audit --json`: the package is *cleared* or *still
        flagged* (another copy at a lower major remains).
     5. Rebuild with `npm run cdn:build:prod` and compare hashes. Changed
        bytes mean stop: revert and report (a minifier such as `terser` can
        legitimately change output).
     6. `npm run test:unit` must pass; also run `npm run lint`.
     7. Commit (below). On any failure, `git checkout package-lock.json
        package.json` then `npm ci` to resync `node_modules`, and report why.
   - **`tools/sandbox-apps/**` and `tools/test-builds/**`.** Use the
     `dependabot-findings-resolver` agent if and only if a `package.json` there
     needs a version bump to fix an alert (**Fix** rows). Never invoke it for
     dismissals, tickets, report-only rows, or any other manifest. Delegate one
     app per run and state the app, "no push, no PRs, no alert changes" in the
     prompt. The app builds against `temp/newrelic-browser-agent-*.tgz`: run
     `npm run build:npm` first if its version differs from the root
     `package.json` version.
   - **Other `tools/**` manifests** (e.g. `tools/local-browsers/electron`):
     apply the bump yourself, without the agent. Bump exact-pinned packages that ship as a set
     together (`electron` and `electron-chromedriver`), then verify with
     `npm --prefix tools/local-browsers/electron install --no-progress` and
     `npm --prefix tools/local-browsers/electron run package`, the same steps
     wdio's `ensureBuilt()` runs. npm's "install scripts not covered by
     `allowScripts`" warning is advisory.
   - **`.github/actions/package-lock.json`** is on the release path: report the
     fix, do not apply it.

   **Commit** each verified fix separately, locally: title
   `security: bump <pkg> in lockfile` (or the equivalent for the manifest), and
   a 1–3 sentence body taken from `security_advisory.summary`. State only what
   the audit confirms: when the package is *still flagged*, say which copy
   remains instead of "resolves". No amend, no push. End with the attribution
   line from the session's system reminder, when one is present.

   **PR type.** Identical shipped bytes mean the PR is `chore` despite the
   `security:` commit prefix; changed bytes mean `security`.

   **Review checklist.** When offering a PR for lockfile fixes, put these
   facts in its Overview, taken by comparing `package-lock.json` on the
   branch with `origin/main`, so a reviewer can verify the diff without
   re-deriving it:
   - Entries changed, added and removed (name any added or removed entry).
   - Every changed entry's `resolved` host (anything other than
     `registry.npmjs.org` is called out).
   - Changed or added entries with `hasInstallScript`, and whether each was
     rebuilt.
   - The build-hash comparison result.

5. **Dismiss** (approved rows only).
   ```
   gh api -X PATCH repos/newrelic/newrelic-browser-agent/dependabot/alerts/<n> \
     -f state=dismissed -f dismissed_reason=<reason> -f dismissed_comment="<why>"
   ```
   `dismissed_reason` is one of `fix_started`, `inaccurate`, `no_bandwidth`,
   `not_used`, `tolerable_risk`: use `not_used` for packages not shipped,
   `tolerable_risk` for shipped low severity, and `no_bandwidth` when a fix
   exists but is not straightforward. The comment says why, e.g. "Test-only
   fixture, not shipped; no patched version of angular exists (EOL)".

6. **File Jira tickets** (approved **Jira ticket** rows only). Use the
   Atlassian MCP (site `new-relic.atlassian.net`).
   - Group rows by the tool that must be upgraded (`fixAvailable.name` for a
     major bump of our tooling, otherwise the package itself). Several
     vulnerable packages that need the same upgrade, e.g. `tmp` and `ws` under
     `@wdio/cli`, share one ticket.
   - Search first with JQL, e.g.
     `labels = Dependabot AND statusCategory != Done AND (text ~ "<tool>" OR text ~ "<package>")`.
     If a ticket exists, link its key and do not create another.
   - Otherwise create one ticket per group in the NR project with the label
     **`Dependabot`**: severity, alert numbers, the vulnerable package(s), the
     tool and major version to upgrade (or why no bump is available), advisory
     links. Load the `nr:jira-adf-format` skill first; Jira writes use ADF.

7. **Report** in a table: fixed (commit SHAs), stale, still flagged, reverted
   (with reason), dismissed (with reason), ticketed (Jira keys, new vs.
   existing), report-only leftovers, and
   the remaining `npm audit` count. State what the checks do not cover: unit
   tests and the build do not exercise the test server (fastify, undici) or
   wdio tooling (axios, wdio), and no wdio spec ran. Remind the user that
   commits are local and unpushed, and offer `/create-pr` per the repo's rules.

## Notes

- Dependabot closes alerts itself once a fix reaches `main`, so a pending
  commit's alert is not dismissed.
- Dependabot security updates are disabled on the repo; enabling them is a
  repo-settings decision for the security team.
