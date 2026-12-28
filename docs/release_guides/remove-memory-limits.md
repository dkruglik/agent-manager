# Release guide: memory limits removed

## What changes

- Agent Manager no longer measures memory, refuses subagents because of memory,
  stops processes or panes, or sends memory notifications.
- The limit of live subagents per session (default 3) stays as it is.
- The memory figures leave the pane header, and the memory fields leave
  **Settings → General → Resource guard**.
- `GET /api/agents` has no top-level `resourceGuard` and no `resources.memory`.

## Before deploy

Nothing to prepare: no environment variable, no secret, no migration, no new
dependency. The deploy restarts Agent Manager and ends every running session,
so choose a moment when no agent works.

Memory values in `am-config.json` need no change. They are ignored, and the
next settings save drops them.

## Deploy

The usual image build and deploy. A restart without a new image keeps the old
code.

## After deploy

1. Settings → General → Resource guard shows three settings: Guard enabled,
   Live subagents per session, Forget a silent subagent after.
2. The header of a Claude pane shows its subagents and no memory.
3. The settings answer has no memory key and no problem:

   ```bash
   curl -s -H 'X-AM-Request: 1' "http://127.0.0.1:${AM_PORT:-7860}/api/config" | jq '{resourceGuard, resourceGuardProblem}'
   ```

## Rollback

Deploy the previous image. If settings were saved in between, the memory limits
come back with their defaults (1.5, 2.5 and 4.5 GiB), which can stop processes;
set them again under Settings.
