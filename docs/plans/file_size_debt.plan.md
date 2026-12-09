---
name: Oversized files in server/ and web/
overview: "44 source files exceed the 300-line limit that .claude/rules/14-common-design-quality.md names for ESLint max-lines (25 in server/src, 19 in web/src; 38,917 lines in total). No tool enforces the limit today, so the debt grew unchecked. This plan splits the largest files in behavior-neutral steps, one file per iteration, and only then lets lint enforce the limit. Draft: nothing here is started."
todos:
  - id: it-0-approval
    content: Approval (D6 of am_feature_impl_adaptation.plan.md accepted: separate refactor plans, no mixing with feature work)
    status: completed
  - id: it-1-measure
    content: Record the baseline (file, lines, longest function) in this plan and decide the order; no code change
    status: pending
  - id: it-2-web-api
    content: Split web/src/api.ts (1202 lines) by resource into modules re-exported from api.ts, so callers do not change
    status: pending
  - id: it-3-server-index
    content: Split server/src/index.js (4544 lines) by route group into modules mounted by index.js, behind the existing server tests
    status: pending
  - id: it-4-rest
    content: One iteration per remaining file over 1000 lines (traces.js, runner.js, FilesPane.tsx, TerminalPane.tsx, App.tsx, SettingsView.tsx, share.js, Sidebar.tsx)
    status: pending
  - id: it-5-enforce
    content: Turn on max-lines (300) and max-lines-per-function (50) in web/eslint.config.mjs as errors, with an exemption list that only shrinks
    status: pending
---

# Oversized files in server/ and web/

Status: **draft.** Split out of `am_feature_impl_adaptation.plan.md` (D6), because governance forbids combining a broad refactor with other work.

## Why

`14-common-design-quality` sets `max-lines` 300 and `max-lines-per-function` 50. Nothing checks either in this repository, and 44 files are over the first limit. The largest are not close:

| Lines | File |
|---|---|
| 4544 | `server/src/index.js` |
| 4055 | `server/src/traces.js` |
| 3632 | `server/src/runner.js` |
| 2038 | `web/src/components/FilesPane.tsx` |
| 1800 | `web/src/components/TerminalPane.tsx` |
| 1672 | `web/src/App.tsx` |
| 1230 | `web/src/components/SettingsView.tsx` |
| 1202 | `web/src/api.ts` |
| 1154 | `server/src/share.js` |
| 1050 | `web/src/components/Sidebar.tsx` |

The full list of 44 is produced by the command in section "Measure".

## Rules for every iteration

- **No behavior change.** A split moves code and updates imports; it does not rename behavior, change signatures, or reorder side effects.
- **Tests first, unchanged.** The existing suites for the area must pass before and after (`npm test`, then `npm run verify`). If a file has no test covering what moves, add a characterization test before the split.
- **One file per commit,** never combined with a feature or a lint fix.
- **Timing-sensitive code needs care.** `web/src/App.tsx` and `web/src/lib/appRefresh.ts` drive refresh timing that `web/test/appRefresh.test.mjs` checks; split them last, and only with that suite green at six-way concurrency.
- Pure moves are reviewed with `git diff --color-moved`.

## Order

1. Start where the seams are already clear and the blast radius is small: `web/src/api.ts` (a list of independent request functions).
2. `server/src/index.js` by route group, mounted from `index.js`.
3. The remaining files over 1000 lines, one per iteration.
4. Files between 300 and 1000 lines: opportunistically, when an unrelated change already touches them.
5. Only then enable the limits as errors (it-5), with an exemption list that can only shrink.

## Measure

```sh
find server/src web/src -type f \( -name '*.js' -o -name '*.mjs' -o -name '*.ts' -o -name '*.tsx' \) -print0 \
  | xargs -0 wc -l | awk '$1>300 && $2!="total"' | sort -rn
```

## Out of scope

- Splitting functions over 50 lines inside files (a second pass after files are small).
- Moving `server/` to TypeScript.
- Test files (`test/`): the limit applies to application code.
