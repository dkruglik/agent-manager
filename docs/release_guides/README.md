# Release guides

One guide per feature branch, written by the release-guide step of an unattended feature run (`.claude/skills/release-guide/SKILL.md`) before the merge request. A guide covers what the feature does for users, what to prepare before deploy, every new or changed environment variable (secret values stay out of the repository), the deploy commands, migrations, and the checks after deploy.

- File name: `<feature-slug>.md`, or `combined-release-<date>.md` for a combined guide.
- No IPs, hostnames, emails, passwords, or connection strings. Use variable names and placeholders.

- [Agent lifecycle hardening](agent-lifecycle-hardening.md) — 2027-01-01 — stop and delete end all of a session's processes, launch failures are reported, spawn with a callback and agent archive, idle stop (off by default), damaged journals quarantined
- [Memory limits removed](remove-memory-limits.md) — 2026-12-28 — AM no longer measures or limits memory; the subagent limit (3) stays; old settings values are ignored
- [Subagent and memory guard](subagent-memory-guard.md) — 2026-12-23 — per-session live-subagent limit (3) and memory budget (soft 1.5 GiB, hard 2.5 GiB, total 4.5 GiB), on by default; Vibe and Codex spawn limits not built
- [Delegation reliability fixes](delegation-reliability-fixes.md) — 2026-12-19 — Vibe pin kept, 5-minute match deadline, queued notify to a working target, rename and /clear safe, callback backoff, 30-day pruning
- [Agent delegation stability](agent-delegation-stability.md) — 2026-12-08 — durable outbox with requestId, notify dispatch retry, capability matrix, state-tier completion, input-line clear route
