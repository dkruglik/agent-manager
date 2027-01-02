// What a session can do in a delegation (docs/plans/agent_delegation_stability.plan.md,
// section 4, REQ-16). The rule keys on capability, not on a CLI pair: a parent has to
// be a pane or shared Codex that takes a prompt, a target has to be promptable too.
// Remote agents have no pane here, so no quiet clock, screen or receipt paste.
import {PASSIVE_CLIS,isRemote} from './config.js';

// Targets whose own transcript is read for completion (`delegation-scan.js`).
const TRANSCRIPT_CLIS=new Set(['claude','cursor','vibe']);

/** A pane (or shared Codex) that a prompt can be typed or sent into. */
export const promptable=s=>!!s && typeof s.cli==='string' && s.cli!=='shell' && !PASSIVE_CLIS.includes(s.cli) && !isRemote(s.cli);

/** 'transcript', 'state', or null when the session cannot be a target. */
export function targetTier(target,shared){
  if(!promptable(target))return null;
  return TRANSCRIPT_CLIS.has(target.cli) || !!shared(target) ? 'transcript' : 'state';
}

/** Only a transcript-tier target has a native trace that has to be pinned before delegation. */
export const needsTrace=(target,shared)=>targetTier(target,shared)==='transcript';

/**
 * CLIs a spawn may subscribe a callback for (F7): a prompt detector, a transcript, and a late pin that passed its live
 * check. Cursor joins when its check has run.
 */
export const spawnNotifyCli=cli=>cli==='claude';

export function delegationSupported(parent,target,shared){
  if(!promptable(parent) || !promptable(target))return false;
  // A target without a transcript reader is watched through its pane (delegation-scan.js decideState).
  return targetTier(target,shared)!==null;
}
