#!/bin/sh
# Mistral Vibe hook for the subagent guard (server/src/spawn-guard.js).
# pre_tool for agents.spawn asks Agent Manager for a slot and prints Vibe's deny
# JSON when the session is at its limit. A child's pre_agent and post_agent
# report its start and its end; a child's own pre_tool reports it as seen, at
# most once per 5 minutes per child (a marker file under $TMPDIR, in one folder
# per pane launch that AM removes when the pane exits).
#
# Fail open: no answer within the timeout, a non-200 status, or an unreadable
# answer allows the spawn (stdout stays empty, exit 0), one line goes to stderr,
# and a failed acquire tries one `unguarded` post (1 s) so AM can count it.
# No jq or curl, or a payload without the needed id: one stderr line, allow.
# Rules: docs/plans/subagent_memory_guard.plan.md.

warn() { echo "am-vibe-spawn-guard-hook: $*" >&2; }

case "$AM_ID" in '' | *[!a-zA-Z0-9_-]*) exit 0 ;; esac
case "$AM_RUN_ID" in '' | *[!a-zA-Z0-9_-]*) exit 0 ;; esac
case "$AM_PANE_PID" in '' | *[!0-9]*) exit 0 ;; esac
case "$AM_PORT" in '' | *[!0-9]*) exit 0 ;; esac
[ "$AM_CLI" = "vibe" ] || exit 0

# Only the pane's own Vibe. Vibe gives a hook no pid of the CLI, so the script
# accepts one shape of ancestors: at most one `sh` (the wrapper Vibe starts a hook
# with), then vibe-app-server, then vibe-rs, and that vibe-rs is the pane root or a
# direct child of it. A `vibe -p` started by a tool has its own vibe-rs under that
# tool's shell and fails the last test. The walk never climbs past the first vibe-rs.
name_of() { cat "/proc/$1/comm" 2>/dev/null; }
parent_of() {
  stat=$(cat "/proc/$1/stat" 2>/dev/null) || return 1
  stat=${stat##*) }   # "state ppid ..." after the last ")" of the command name
  stat=${stat#* }
  printf '%s' "${stat%% *}"
}
pid=$PPID
[ "$(name_of "$pid")" = sh ] && pid=$(parent_of "$pid")
[ -n "$pid" ] && [ "$(name_of "$pid")" = vibe-app-server ] || exit 0
pid=$(parent_of "$pid")
[ -n "$pid" ] && [ "$(name_of "$pid")" = vibe-rs ] || exit 0
[ "$pid" = "$AM_PANE_PID" ] || [ "$(parent_of "$pid")" = "$AM_PANE_PID" ] || exit 0

for tool in jq curl; do
  command -v "$tool" >/dev/null 2>&1 || { warn "$tool not found; subagents are not limited"; exit 0; }
done

payload=$(cat) || exit 0
field() { printf '%s' "$payload" | jq -r "$1" 2>/dev/null; }
event=$(field '.hook_event_name // empty')
tool=$(field '.tool_name // empty')
session=$(field '.session_id // empty')
parent=$(field '.parent_session_id // empty')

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

# msg <event> <key>: the body of one event. A Vibe spawn names no parent subagent.
msg() {
  jq -nc --arg e "$1" --arg runId "$AM_RUN_ID" --arg key "$2" \
    '{event:$e,runId:$runId,key:$key} + (if $e == "acquire" then {parentKey:null} else {} end)'
}

# True when this child was reported less than 5 minutes ago; otherwise marks it now.
seen_lately() {
  case "$1" in *[!a-zA-Z0-9_-]*) return 1 ;; esac
  dir="${TMPDIR:-/tmp}/am-vibe-seen-$AM_RUN_ID"
  [ -n "$(find "$dir/$1" -mmin -5 2>/dev/null)" ] && return 0
  mkdir -p "$dir" 2>/dev/null && : > "$dir/$1"
  return 1
}

kind=
case "$event" in
  pre_tool)
    if [ "$tool" = agents.spawn ]; then
      kind=acquire; key=$(field '.tool_call_id // empty')
      [ -n "$key" ] || { warn "pre_tool has no tool_call_id; the spawn is not counted"; exit 0; }
    elif [ -n "$parent" ] && [ -n "$session" ]; then
      seen_lately "$session" && exit 0
      kind=seen; key=$session
    fi ;;
  pre_agent | post_agent)
    [ -n "$parent" ] || exit 0   # the root's own turn
    [ -n "$session" ] || { warn "$event has no session_id; it is not counted"; exit 0; }
    kind=start; [ "$event" = post_agent ] && kind=stop
    key=$session ;;
esac
[ -n "$kind" ] || exit 0
body=$(msg "$kind" "$key")
[ -n "$body" ] || { warn "cannot build the $kind body (jq failed); the call is allowed"; exit 0; }

timeout=2; [ "$kind" = acquire ] && timeout=3
if ! answer=$(post "$timeout" "$body"); then
  warn "AM gave no usable answer ($kind: $answer); the call is allowed"
  [ "$kind" = acquire ] && post 1 "$(msg unguarded "$key")" >/dev/null 2>&1
  exit 0
fi

[ "$kind" = acquire ] || exit 0
reason=$(printf '%s' "$answer" | jq -r 'if .decision == "deny" then (.reason // "denied") else empty end' 2>/dev/null)
if [ -z "$reason" ]; then
  if ! printf '%s' "$answer" | jq -e '.decision == "allow"' >/dev/null 2>&1; then
    warn "unreadable answer; the call is allowed"
    post 1 "$(msg unguarded "$key")" >/dev/null 2>&1
  fi
  exit 0
fi
jq -nc --arg reason "$reason" '{decision:"deny",reason:$reason}'
exit 0
