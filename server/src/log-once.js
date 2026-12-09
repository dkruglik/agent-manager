// One warning per key for failures a background tick would otherwise swallow. Only ids, codes and the
// error name are logged, never prompt text or an error message (a busy-line message embeds the operator's unsent text). The key set is bounded: the oldest key is forgotten first.
export const MAX_KEYS=1000;
const seen=new Set();
// Conditions that are expected, not faults: a locked space and a Codex identity that has moved on.
const EXPECTED=new Set(['space-locked','locked','codex-sender-stale','codex-sender-archived','codex-unmapped','codex-binding-stale']);

export const codeOf=e=>(typeof e?.code==='string' && e.code) || 'UNKNOWN';
export const expectedCode=e=>EXPECTED.has(e?.code);
const nameOf=e=>typeof e?.name==='string' ? e.name : 'non-error';
export const resetLogOnce=()=>seen.clear();

/** Logs `err` under `key` the first time only. Returns true when it logged. */
export function logOnce(key,err,ctx={}) {
  if(seen.has(key))return false;
  if(seen.size>=MAX_KEYS)seen.delete(seen.values().next().value);
  seen.add(key);
  let line;
  try {
    const {scope='am',...ids}=ctx,extra=Object.keys(ids).length ? ' '+JSON.stringify(ids) : '';
    line=`[${scope}] ${key} (${codeOf(err)}): ${nameOf(err)}${extra}`;
  } catch {line=`[am] ${String(key)}: unprintable error`;}
  try {console.warn(line);} catch {/* a broken console must not break a tick */}
  return true;
}

/** `assertWritable` as a gate: true when writable. The loss and the recovery of the store are each logged once. */
export function noteWritable(holder,assertWritable,scope) {
  try {
    assertWritable();
    if(holder.unwritable){holder.unwritable=false;console.warn(`[${scope}] store writable again`);}
    return true;
  } catch(e) {
    if(!holder.unwritable){holder.unwritable=true;console.warn(`[${scope}] store unwritable (${codeOf(e)}): ${nameOf(e)}`);}
    return false;
  }
}
