// What a session can do in a delegation (docs/plans/agent_delegation_stability.plan.md,
// section 4, REQ-16). The rule keys on capability, not on a CLI pair: a parent has to
// be a pane or shared Codex that takes a prompt, a target has to be promptable too.
// Remote agents have no pane here, so no quiet clock, screen or receipt paste.
import {PASSIVE_CLIS,isRemote} from './config.js';

// Targets whose own transcript is read for completion (`delegation-scan.js`).
const TRANSCRIPT_CLIS=new Set(['claude','cursor','vibe']);
// Until it-5 ships the state decider, a state-tier target would have no reader at all.
const STATE_TIER_ENABLED=false;

/** A pane (or shared Codex) that a prompt can be typed or sent into. */
export const promptable=s=>!!s && typeof s.cli==='string' && s.cli!=='shell' && !PASSIVE_CLIS.includes(s.cli) && !isRemote(s.cli);

/** 'transcript', 'state', or null when the session cannot be a target. */
export function targetTier(target,shared){
  if(!promptable(target))return null;
  return TRANSCRIPT_CLIS.has(target.cli) || !!shared(target) ? 'transcript' : 'state';
}

/** Only a transcript-tier target has a native trace that has to be pinned before delegation. */
export const needsTrace=(target,shared)=>targetTier(target,shared)==='transcript';

export function delegationSupported(parent,target,shared){
  if(!promptable(parent) || !promptable(target))return false;
  const tier=targetTier(target,shared);
  return tier==='transcript' || (tier==='state' && STATE_TIER_ENABLED);
}
