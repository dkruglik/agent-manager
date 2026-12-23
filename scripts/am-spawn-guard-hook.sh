#!/bin/sh
# Claude Code hook for the subagent guard (server/src/spawn-guard.js).
# PreToolUse(Agent) asks Agent Manager for a slot and prints Claude's deny JSON
# when the session is at its limit. SubagentStart/SubagentStop, PostToolUse and
# PostToolUseFailure(Agent) and Stop only report, so AM can count live subagents.
#
# Fail open: no answer within the timeout, a non-200 status or an unparseable
# body allows the spawn (stdout stays empty, exit 0), one line goes to stderr,
# and a PreToolUse failure tries one `unguarded` post so AM can count it.

[ -n "$AM_ID" ] || exit 0
case "$AM_ID" in *[!a-zA-Z0-9_-]*) exit 0 ;; esac
[ -n "$AM_RUN_ID" ] || exit 0
case "$AM_RUN_ID" in *[!a-zA-Z0-9_-]*) exit 0 ;; esac
case "$AM_PANE_PID" in '' | *[!0-9]*) exit 0 ;; esac
case "$AM_PORT" in '' | *[!0-9]*) exit 0 ;; esac
[ "$AM_CLI" = "claude" ] || exit 0
command -v jq >/dev/null 2>&1 || exit 0
command -v curl >/dev/null 2>&1 || exit 0

# Only the pane's own claude process (same test as am-claude-approval-hook.sh):
# a nested claude started by a tool inherits AM_ID and must not take slots.
[ "$CLAUDE_CODE_ENTRYPOINT" = "cli" ] || exit 0
case "$CLAUDE_PID" in '' | *[!0-9]*) exit 0 ;; esac
if [ "$CLAUDE_PID" != "$AM_PANE_PID" ]; then
  stat=$(cat "/proc/$CLAUDE_PID/stat" 2>/dev/null) || exit 0
  rest=${stat##*) }
  rest=${rest#* }
  [ "${rest%% *}" = "$AM_PANE_PID" ] || exit 0
fi

payload=$(cat) || exit 0
field() { printf '%s' "$payload" | jq -r "$1" 2>/dev/null; }
event=$(field '.hook_event_name // empty')
tool=$(field '.tool_name // empty')

# post <seconds> <json body>; prints the HTTP body on stdout, fails on non-200.
post() {
  out=$(printf '%s' "$2" | curl -s --max-time "$1" -X POST \
    -H 'X-AM-Request: 1' -H 'Content-Type: application/json' \
    --data-binary @- -w '\n%{http_code}' \
    "http://${AM_HOST:-127.0.0.1}:$AM_PORT/api/agents/$AM_ID/spawn-guard?from=$AM_ID") || return 1
  [ "${out##*
}" = 200 ] || return 1
  printf '%s' "${out%
*}"
}

key=
case "$event:$tool" in
  PreToolUse:Agent) key=$(field '.tool_use_id // empty')
    parent=$(field '.agent_id // empty')
    msg=$(jq -nc --arg runId "$AM_RUN_ID" --arg key "$key" --arg parent "$parent" \
      '{event:"acquire",runId:$runId,key:$key,parentKey:(if $parent == "" then null else $parent end)}') ;;
  PostToolUse:Agent | PostToolUseFailure:Agent) key=$(field '.tool_use_id // empty')
    msg=$(jq -nc --arg runId "$AM_RUN_ID" --arg key "$key" '{event:"settled",runId:$runId,key:$key}') ;;
  SubagentStart:* | SubagentStop:*) key=$(field '.agent_id // empty')
    kind=start; [ "$event" = SubagentStop ] && kind=stop
    msg=$(jq -nc --arg e "$kind" --arg runId "$AM_RUN_ID" --arg key "$key" '{event:$e,runId:$runId,key:$key}') ;;
  Stop:*)
    # No background_tasks field: post nothing, so a renamed field cannot empty the slots.
    [ "$(field '.background_tasks | type')" = array ] || exit 0
    msg=$(printf '%s' "$payload" | jq -c --arg runId "$AM_RUN_ID" \
      '{event:"reconcile",runId:$runId,aliveKeys:[.background_tasks[] | select(.type == "subagent" and .status == "running") | .id | strings]}') ;;
  *) exit 0 ;;
esac
[ -n "$msg" ] || exit 0
case "$event" in
  Stop) ;;
  *) [ -n "$key" ] || exit 0 ;;
esac

timeout=2; [ "$event" = PreToolUse ] && timeout=3
if ! answer=$(post "$timeout" "$msg"); then
  echo "am-spawn-guard-hook: AM did not answer ($event); the call is allowed" >&2
  if [ "$event" = PreToolUse ]; then
    post 1 "$(jq -nc --arg runId "$AM_RUN_ID" --arg key "$key" '{event:"unguarded",runId:$runId,key:$key}')" >/dev/null 2>&1
  fi
  exit 0
fi

[ "$event" = PreToolUse ] || exit 0
reason=$(printf '%s' "$answer" | jq -r 'if .decision == "deny" then (.reason // "denied") else empty end' 2>/dev/null)
if [ -z "$reason" ]; then
  printf '%s' "$answer" | jq -e '.decision == "allow"' >/dev/null 2>&1 \
    || echo "am-spawn-guard-hook: unreadable answer; the call is allowed" >&2
  exit 0
fi
jq -nc --arg reason "$reason" \
  '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$reason}}'
exit 0
