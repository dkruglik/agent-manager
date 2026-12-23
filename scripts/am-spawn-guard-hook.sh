#!/bin/sh
# Claude Code hook for the subagent guard (server/src/spawn-guard.js).
# PreToolUse(Agent) asks Agent Manager for a slot and prints Claude's deny JSON
# when the session is at its limit. SubagentStart/SubagentStop, PostToolUse and
# PostToolUseFailure(Agent) and Stop only report, so AM can count live subagents.
#
# Fail open: no answer within the timeout, a non-200 status, or a 200 answer
# with an unreadable body allows the spawn (stdout stays empty, exit 0), one line
# goes to stderr, and a PreToolUse failure tries one `unguarded` post (1 s) so AM
# can count it. `unguardedAllows` therefore rises only when that follow-up report
# reaches AM: with AM down, nothing is counted.
# When the hook switches itself off (no jq or curl, no tool_use_id, no readable
# /proc entry, a jq that cannot build the body, an empty agent_id on
# SubagentStart or SubagentStop): one stderr line, exit 0, allow, nothing counted.
# Rules: docs/plans/subagent_memory_guard.plan.md.

warn() { echo "am-spawn-guard-hook: $*" >&2; }

case "$AM_ID" in '' | *[!a-zA-Z0-9_-]*) exit 0 ;; esac
case "$AM_RUN_ID" in '' | *[!a-zA-Z0-9_-]*) exit 0 ;; esac
case "$AM_PANE_PID" in '' | *[!0-9]*) exit 0 ;; esac
case "$AM_PORT" in '' | *[!0-9]*) exit 0 ;; esac
[ "$AM_CLI" = "claude" ] || exit 0

# Only the pane's own claude process (same test as am-claude-approval-hook.sh):
# a nested claude started by a tool inherits AM_ID and must not take slots.
[ "$CLAUDE_CODE_ENTRYPOINT" = "cli" ] || exit 0
case "$CLAUDE_PID" in '' | *[!0-9]*) exit 0 ;; esac
if [ "$CLAUDE_PID" != "$AM_PANE_PID" ]; then
  stat=$(cat "/proc/$CLAUDE_PID/stat" 2>/dev/null) || { warn "cannot read /proc/$CLAUDE_PID/stat; subagents are not limited"; exit 0; }
  ppid=${stat##*) }   # "state ppid ..." after the last ")" of the command name
  ppid=${ppid#* }
  [ "${ppid%% *}" = "$AM_PANE_PID" ] || exit 0
fi
for tool in jq curl; do
  command -v "$tool" >/dev/null 2>&1 || { warn "$tool not found; subagents are not limited"; exit 0; }
done

payload=$(cat) || exit 0
field() { printf '%s' "$payload" | jq -r "$1" 2>/dev/null; }
event=$(field '.hook_event_name // empty')
tool=$(field '.tool_name // empty')

# post <seconds> <json body>; prints the HTTP body on stdout. On failure it
# prints the curl exit code and the HTTP status instead, and returns 1.
post() {
  out=$(printf '%s' "$2" | curl -s --max-time "$1" -X POST \
    -H 'X-AM-Request: 1' -H 'Content-Type: application/json' \
    --data-binary @- -w '\n%{http_code}' \
    "http://${AM_HOST:-127.0.0.1}:$AM_PORT/api/agents/$AM_ID/spawn-guard?from=$AM_ID")
  rc=$?
  status=${out##*
}
  if [ "$rc" -ne 0 ] || [ "$status" != 200 ]; then printf 'curl exit %s, HTTP %s' "$rc" "$status"; return 1; fi
  printf '%s' "${out%
*}"
}

# msg <event> <key> [<parent agent id>]: the body of one event.
msg() {
  jq -nc --arg e "$1" --arg runId "$AM_RUN_ID" --arg key "$2" --arg parent "$3" \
    '{event:$e,runId:$runId,key:$key} + (if $e == "acquire" then {parentKey:(if $parent == "" then null else $parent end)} else {} end)'
}

key=
case "$event:$tool" in
  PreToolUse:Agent) key=$(field '.tool_use_id // empty')
    [ -n "$key" ] || { warn "PreToolUse has no tool_use_id; the spawn is not counted"; exit 0; }
    body=$(msg acquire "$key" "$(field '.agent_id // empty')") ;;
  PostToolUse:Agent | PostToolUseFailure:Agent) key=$(field '.tool_use_id // empty')
    [ -n "$key" ] || { warn "$event has no tool_use_id; nothing is settled"; exit 0; }
    body=$(msg settled "$key") ;;
  SubagentStart:* | SubagentStop:*) key=$(field '.agent_id // empty')
    [ -n "$key" ] || { warn "$event has no agent_id; it is not counted"; exit 0; }
    kind=start; [ "$event" = SubagentStop ] && kind=stop
    body=$(msg "$kind" "$key") ;;
  Stop:*)
    # No background_tasks field: post nothing, so a renamed field cannot empty the slots.
    [ "$(field '.background_tasks | type')" = array ] || exit 0
    body=$(printf '%s' "$payload" | jq -c --arg runId "$AM_RUN_ID" \
      '{event:"reconcile",runId:$runId,aliveKeys:[.background_tasks[] | select(.type == "subagent" and .status == "running") | .id | strings]}') ;;
  *) exit 0 ;;
esac
[ -n "$body" ] || { warn "cannot build the $event body (jq failed); the call is allowed"; exit 0; }
[ "$event" = Stop ] || [ -n "$key" ] || exit 0

timeout=2; [ "$event" = PreToolUse ] && timeout=3
if ! answer=$(post "$timeout" "$body"); then
  warn "AM gave no usable answer ($event: $answer); the call is allowed"
  [ "$event" = PreToolUse ] && post 1 "$(msg unguarded "$key")" >/dev/null 2>&1
  exit 0
fi

[ "$event" = PreToolUse ] || exit 0
reason=$(printf '%s' "$answer" | jq -r 'if .decision == "deny" then (.reason // "denied") else empty end' 2>/dev/null)
if [ -z "$reason" ]; then
  if ! printf '%s' "$answer" | jq -e '.decision == "allow"' >/dev/null 2>&1; then
    warn "unreadable answer; the call is allowed"
    post 1 "$(msg unguarded "$key")" >/dev/null 2>&1
  fi
  exit 0
fi
jq -nc --arg reason "$reason" \
  '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$reason}}'
exit 0
