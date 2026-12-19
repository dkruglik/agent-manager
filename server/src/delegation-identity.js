// Which identity changes mean "another pane" for a delegation or a queued prompt (REQ-11).
// Identities are JSON strings from the identity port: {id,sessionUuid,name,cli,threadId,binding}.
// A rename never matters. A /clear gives a Claude, Cursor or Vibe parent a new sessionUuid and a
// Cursor or Vibe target too; a Claude target's sessionUuid and every shared Codex field stay strict.
const PARENT_LOOSE=new Set(['claude','cursor','vibe']);
const TARGET_LOOSE=new Set(['cursor','vibe']);
const parse=v=>{try{const o=JSON.parse(v);return o&&typeof o==='object'&&!Array.isArray(o)?o:null;}catch{return null;}};
const canon=o=>JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a],[b])=>a<b?-1:a>b?1:0)));

/** `cliHint` is the CLI recorded beside the identity, used when the identity JSON carries none. */
export function sameIdentity(role,stored,now,cliHint) {
  const a=parse(stored),b=parse(now);
  if(!a||!b)return stored===now;
  const ca=a.cli??cliHint,cb=b.cli??cliHint;
  if(ca!==cb)return false;
  const loose=(role==='parent'?PARENT_LOOSE:TARGET_LOOSE).has(ca);
  const clean=({name,sessionUuid,...rest},keep)=>keep?{...rest,sessionUuid}:rest;
  return canon(clean(a,!loose))===canon(clean(b,!loose));
}
