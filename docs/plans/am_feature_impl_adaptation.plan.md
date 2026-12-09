---
name: am-feature-impl adaptation to Agent Manager
overview: "Adapt the unattended /am-feature-impl skill and its rule and review references to this repository: backend means server/ (Express, plain JS), frontend means web/ (React, TypeScript, Vite). Replace the ReverseATS-specific environment (agent-db, Postgres, GitLab, release_guides) with the commands this repo really has, add the missing verify command, and fix the commit-attribution conflict with the repository rules. Draft only; no code, skill, or rule file changes until approved."
todos:
  - id: it-0-approval
    content: Approve the decisions in section 5. No code, skill, or rule edits before this.
    status: completed
  - id: it-1-verify
    content: Add a root `verify` script (sync-ai-rules --check, script tests, web lint, npm test) with failing-first tests; no new dependency in the root. Done: scripts/verify.mjs, scripts/verify.test.mjs. Caveat - the drift step needs the local AI rules kit, which .gitignore excludes (see section 9)
    status: completed
  - id: it-2-skill
    content: Edit .cursor/skills/am-feature-impl/SKILL.md (canonical), with a repo profile table; run sync-ai-rules --write; sync --check passes. Done outside this plan by another agent (confirmed by the operator); not re-done here
    status: completed
  - id: it-3-rules-map
    content: Mark each backend-*/frontend-* rule as applies, rewrite, or not applicable for server/ and web/. Done outside this plan by another agent (confirmed by the operator); not re-done here
    status: completed
  - id: it-4-gitignore
    content: Add .agent-run.json to .gitignore
    status: completed
  - id: it-5-size-debt
    content: Separate refactor plans for files over the 300-line limit. Written as docs/plans/file_size_debt.plan.md (draft, not started)
    status: completed
  - id: it-6-eslint-web
    content: D2 follow-up. ESLint added to web/ (pinned), lint wired into verify. 0 errors; the 137 warnings (React Compiler-model rules, exhaustive-deps) are the remaining debt
    status: completed
---

# am-feature-impl adaptation to Agent Manager

Status: **draft, awaiting approval.** Nothing in this file has been applied.

## 1. Goal

`/am-feature-impl` runs unattended. Its workflow (test-first steps, a ledger, hard stops that become blockers, cleanup, a final report) fits this repo. Its environment and forge assumptions do not. This plan makes the skill run against what the repo actually has, and records the mapping from the skill's generic terms to this repo's packages.

## 2. Mapping: generic terms to this repo

The rules and skills are written for a stack of TypeScript backend, Fastify, Prisma, and a React frontend. This repo uses different packages, so each term needs a mapping before any rule is applied.

| Generic term | This repo | Facts checked |
|---|---|---|
| backend | `server/` | Plain JavaScript (ESM `.js`, no typecheck). Express, `ws`, `node-pty`, `web-push`, `cron-parser`. Source in `server/src/` (about 100 files), tests in `server/test/` (about 200 files). Persistence looks JSON-file based (`json-store.js`, `history-store.js`), but not confirmed. |
| frontend | `web/` | React and TypeScript with Vite. `tsconfig` has `strict: false`. Scripts: `typecheck` (`tsc --noEmit`), `build`, `test`. Source in `web/src/` (about 125 files). |
| backend tests | `server/test/*.test.mjs` | Run by `scripts/run-suites.mjs`. A suite that needs the machine alone says so with `am-test: serial`. |
| frontend tests | `web/test/` | Same runner. One shared `vite build` per run. |
| verify command | none yet | Root `package.json` has only `test` (`scripts/test-all.mjs`). It runs server and web suites plus the web typecheck. No lint is configured. `sync-ai-rules --check` passes but is not wired into any script. |
| database for a run | not needed | Suites isolate themselves: ports from the kernel and state in `mkdtemp` dirs (per `run-suites.mjs` header). The per-run Postgres in the skill has no counterpart here. |
| forge | GitHub (`origin` is `github.com/dkruglik/agent-manager`) | The skill assumes GitLab (`glab`, `.gitlab-ci.yml`, `merge_request.*` push options). |

### Rules that name backend or frontend

These rules assume the other stack. Phase `it-3-rules-map` decides, per rule, whether it applies, needs rewriting, or does not apply.

- `20-backend-architecture`, `21-backend-http-api`, `22-backend-database-prisma`, `23-backend-operations`: assume Fastify and Prisma. Likely **not applicable** to `server/` as written; a `server/`-specific rule would replace them.
- `10-common-typescript`: TypeScript-only. Applies to `web/`, not to `server/` (plain JS).
- `30-frontend-architecture`, `31-frontend-api-client`: React and a shared API client. Check against `web/src/api.ts` and `web/src/App.tsx`; likely **applies with edits**.
- `01-project-foundation`, `50-infrastructure`: the `local` and `production` environment names and the Cloudflare and VPS targets need checking against this project's actual deploy setup.
- `13-common-errors-logging-config`, `14-common-design-quality`: generic; check the naming and DI parts against `server/src`.

### Review skills that name backend or frontend

- `review-http`, `review-persistence`, `review-application`: Fastify and Prisma layers. **Not applicable** to `server/` as written.
- `review-frontend`: React checks. **Applies** to `web/`, after the path mapping.
- `review-infrastructure`: applies to `package.json`, config, and CI files. Check the CI reference, since there is no `.gitlab-ci.yml`.
- `review-suite` (Cursor-only): the generic reviewer. Use it when the stack-specific skills do not apply.

## 3. Gaps found, with evidence

1. **No verify command.** `npm test` does not run `sync-ai-rules --check`, so drift between `.cursor/` and `.claude/` can pass.
2. **No lint.** No ESLint, Biome, or Prettier config exists. The skill's per-step checks (`npm run lint`, `npm run typecheck`) do not exist. The server has no typecheck at all.
3. **The 300-line and 50-line-per-function limits are violated widely.** The largest files: `server/src/index.js` (4544 lines), `server/src/traces.js` (4055), `server/src/runner.js` (3632), `web/src/components/FilesPane.tsx` (2038), `web/src/components/TerminalPane.tsx` (1800), `web/src/App.tsx` (1672). The skill's "fits the lint limits" check would block nearly every step. The exact count is a phase-0 task. The limits are not enforced by any tool here, so the skill must not claim them as enforced.
4. **Commit attribution conflict.** The skill (section 4.4) tells the commit subagent to end messages with the harness attribution line. `16-repository-commits.md` forbids AI attribution trailers. The repo rule wins.
5. **Plan status format.** The skill (section 7) marks an iteration's frontmatter `status`. This repo's plans track progress in `todos:` entries (`id`, `content`, `status`), as `agent_delegation_stability.plan.md` does.
6. **Release guides.** `docs/release_guides/` does not exist. The `release-guide` skill is present, so the first run would create the directory.
7. **Ledger not ignored.** `.agent-run.json` is not in `.gitignore`.
8. **Forge.** The skill's section 9 and `16-repository-commits` both assume the forge is GitLab or unspecified. This repo uses GitHub.

## 4. Draft changes (not applied)

### 4.1 Repo profile at the top of the skill

Replace the environment section with one table. The steps refer to the table, not to tool names.

| Role | This repo |
|---|---|
| verify | `npm run verify` (after it-1), which runs `node scripts/sync-ai-rules.mjs --check` and `npm test` |
| test one suite | `node scripts/run-suites.mjs <substring>` from the repo root, or `cd server && npm test` / `cd web && npm test` |
| typecheck | `cd web && npm run typecheck` (server has none) |
| run isolation | none needed; suites already isolate ports and state |
| forge CLI | `gh` (GitHub) |
| PR open | `gh pr create --draft --base main --title "<title>" --body-file <report>` |
| release guide | `docs/release_guides/` (optional; see decision D3) |
| ledger | `.agent-run.json` (gitignored after it-4) |

### 4.2 Removed from the skill

- The `.env.manager` and `agent-db.mjs` environment section, and the database steps 1.5 and 10.1.
- The GitLab branch of section 9 and the `glab` command.
- The `merge-vault-env.mjs` and `.gitlab-ci.yml` hard stops. Replace with "changes to `.github/`, `Dockerfile`, `entrypoint.sh`, or `package.json` scripts that the verify command depends on" as hard stops.

### 4.3 Changed

- Section 4.4 commit: "Message in the repo style, ending with no attribution trailer (per `16-repository-commits`)." The attribution line from the harness is not added.
- Section 7 plan statuses: update each `todos` entry whose `id` matches the iteration, not an iteration frontmatter field.
- Section 4 step 2: `npm run lint` replaced by the file-size report from `it-5` once it exists; until then, the step only runs the tests and `npm run typecheck` for `web/`.

### 4.4 Test first for it-1 (verify script)

Test file: `scripts/verify.test.mjs`, in the root test runner's discovery pattern. Behavior: when `.claude/` drifts from `.cursor/`, `npm run verify` exits non-zero before running the test suites. Expected failure before the change: the script does not exist. Done when `npm run verify` passes with a clean tree, and fails on drift.

## 5. Decisions needed

- **D1. Verify command.** Approve adding a root `verify` script (sync check, then `npm test`). No new dependency. Recommended.
- **D2. Lint.** Keep no lint for now (the skill drops the lint step), or add ESLint for `web/` as a separate approved change (new dependency, so a hard stop). Recommended: keep no lint now.
- **D3. Release guides.** Use `docs/release_guides/` for this repo, or drop section 7 from the skill. Recommended: drop until a guide is actually needed.
- **D4. Reviewer chain.** Keep the four-CLI review chain (`agent`, `vibe`, `claude`) in section 6, or only use `review-suite` through `claude`. Check `agent --version` and `vibe --version` on the runner before deciding. Recommended: keep the chain, with `claude` as the fallback.
- **D5. Rule mapping.** Approve the per-rule decisions in section 2 (applies, rewrite, not applicable) before any rule is edited.
- **D6. Size debt.** Schedule separate refactor plans for the oversized files, or accept the limit as a goal only. Governance requires separate approval for refactors.

## 6. Phases

- **Phase 0, investigation (done here, except the count):** mapping above; still to do: exact count of files over 300 lines, presence of `gh`, `agent`, and `vibe` on the runner, and whether `server/` uses a database.
- **Phase 1, decisions:** D1 to D6 answered.
- **Phase 2, verify command:** it-1, test first.
- **Phase 3, skill edit:** it-2, in `.cursor/skills/am-feature-impl/SKILL.md`, then `node scripts/sync-ai-rules.mjs --write` and `--check`.
- **Phase 4, rules and gitignore:** it-3 and it-4.
- **Phase 5, size debt:** it-5, separate plans.

## 7. Out of scope

- Changing the application code in `server/` or `web/`.
- Adding dependencies (ESLint, Prettier, a test framework).
- Editing `.cursor/rules/` in this plan. Rule edits belong to it-3 and need approval.

## 8. Risks

- If `server/` is later moved to TypeScript or Fastify, the mapping in section 2 must be updated. The skill's generic terms should stay generic.
- Without lint, the skill's style checks rely on review alone. The review chain (section 4.3 of the skill) is then the only style gate.
- The commit attribution change alters what the harness asks for. Confirm with the owner that no tooling depends on the trailer.

## 9. Outcome (2026-12-03)

Decisions D1 to D6 were approved (D2 as: add ESLint to `web/` and fix what it finds, which supersedes section 7 for `web/`).

**Built**

- `npm run verify` (`scripts/verify.mjs`): AI rules drift, script tests, `web` lint, then `npm test`. Stops at the first failing step and prints a `verify passed` or `verify failed at: <step>` summary.
- ESLint in `web/` with pinned versions, `web/eslint.config.mjs`, and an `npm run lint` script. State: 0 errors, 137 warnings. The seven `react-hooks` rules that model the React Compiler (`refs`, `set-state-in-effect`, `immutability`, `preserve-manual-memoization`, `purity`, `static-components`, `globals`) are warnings, not errors: the app is React 18 without the compiler and those patterns are deliberate; rewriting them changes when values become visible. The warnings are the burn-down list.
- `docs/release_guides/README.md` and `.agent-run.json` in `.gitignore`.

**Test fixes made along the way** (all three suites the operator named, root cause each, no assertion weakened)

- `server/test/codex-launch-policy-api.test.mjs`: the server decides availability with `command -v codex`; the test now supplies a fake binary on the child's PATH.
- `web/test/diskWarning.test.mjs`: the probe also sizes every adapter state directory; a host that sets `CODEX_HOME` and similar pointed the 20 MiB test quota at gigabytes of real state. The test now clears those variables.
- `web/test/appRefresh.test.mjs`: exact read counts raced the app's own poll timers. The harness now holds the two poll callbacks and the test fires them with `runPolls()`, with a guard that fails if the capture stops matching.
- Lint also surfaced a fixture bug: `attachmentBatches.test.mjs` wrote `\d` inside a template string, so its jitter regex matched the letter "d". Fixed.

**Open findings (not fixed, need a decision)**

- **The AI rules kit is not in git.** `.gitignore` excludes `.cursor/`, `.claude/`, `.vibe/`, `AGENT.md`, `CLAUDE.md`, `AGENTS.md`, and `scripts/sync-ai-rules.mjs`. In a fresh clone the first two `verify` steps cannot run, and `scripts/sync-ai-rules.test.mjs` (tracked) imports an untracked file. Decide: track the kit, or make `verify` skip those steps visibly when the kit is absent.
- **`server/test/unread.test.mjs` fails under load** (14 of 18 runs at six-way concurrency; 3 of 3 pass alone), always on `?fresh=1 has it`. Probable cause: `statsFor` in `server/src/traces.js` throttles re-parsing of any file whose last parse cost over 150 ms, measured as wall time on a worker, so on a loaded host a tiny transcript counts as heavy and `?fresh=1` returns the pre-write parse. Proposed fix, for approval: a build requested with `since` bypasses the duty-cycle throttle, with a regression test that forces a slow parse first.
- **`PdfView` never destroys its loading task.** `doc?.destroy?.()` is a no-op because pdf.js 6 has `destroy()` on the loading task, not the document. Left as it was; fixing it is a behavior change.
- **`web/src/lib/appRefresh.ts` is covered by a test that needs the held-poll harness.** Any new test that counts reads against the live poll timers will be flaky for the same reason.
