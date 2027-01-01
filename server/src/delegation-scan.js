// Native-trace evidence for delegations: per-CLI record consumption and the state-tier decider.
// The file reads are in delegation-scan-io.js.
import {vibeUserText,vibeActionResult,vibePartText,vibeApproval} from './vibe-conversation.js';
import {hash,textOf,inputText} from './delegation-text.js';
// Claude tools that can leave an agent running after the turn ends. An Agent call counts by its
// launch record instead: a denied or foreground one leaves nothing running.
const AGENT_TOOLS=new Set(['SendMessage','Workflow']);
// Only harness records can end the exact dispatched exchange. A tool output,
// quoted marker, old answer, or pane state cannot establish completion.
export function consumeEvidence(e, record, expectedHash, cli) {
  if (e.outcome) return;
  const p=record.payload || {}, m=record.message || {};
  if (cli === 'codex' && record.type === 'event_msg' && p.type === 'task_started') e.recentTurn=p.turn_id;
  const vibeText=cli === 'vibe' ? vibeUserText(record) : undefined;
  const user=cli === 'claude' ? record.type === 'user' && !record.isMeta && !record.isSidechain && record.origin?.kind !== 'task-notification'
    : cli === 'cursor' ? record.role === 'user'
    : cli === 'vibe' ? vibeText !== null
    : record.type === 'response_item' && p.type === 'message' && p.role === 'user';
  const content=cli === 'codex' ? p.content : cli === 'vibe' ? (vibeText ?? '') : m.content;
  if (user) {
    const text=textOf(content);
    // tool_result blocks are not new user input.
    if (text) {
      if (!e.matched && hash(inputText(text,cli)) === expectedHash) {e.matched=true;e.turnId=e.recentTurn || null;return;}
      if (e.matched) {e.outcome='uncertain';e.reason='another-user-input';return;}
    }
  }
  if (!e.matched) return;
  if (cli === 'claude') {
    if (record.isSidechain) return;
    if (record.type === 'assistant') {
      const text=textOf(m.content);
      if (text) e.answer=((e.answer || '')+text).slice(-16000);
      if ((m.content || []).some?.(v=>v.type==='tool_use' && v.name==='AskUserQuestion')) e.blocked=true;
      if ((m.content || []).some?.(v=>v.type==='tool_use' && AGENT_TOOLS.has(v.name))) e.agents=true;
      e.turnEnded=false;
      if (m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence') {
        // With agents used, the turn_duration record that follows says whether any still run.
        if (text && e.answer && e.agents) e.turnEnded=true;
        else if (text && e.answer) {e.outcome='completed';e.reason='harness-end-turn';}
      } else if (m.stop_reason && !['tool_use'].includes(m.stop_reason)) {e.outcome='failed';e.reason='harness-stop-'+m.stop_reason;}
      if (record.isApiErrorMessage) {e.outcome='failed';e.reason='harness-api-error';}
    }
    if (record.type === 'user' && Array.isArray(m.content) && m.content.some(v=>v.type==='tool_result')) e.blocked=false;
    if (record.type === 'user' && record.toolUseResult?.status === 'async_launched') e.agents=true;
    if (record.type === 'system' && record.subtype === 'turn_duration' && e.turnEnded && !(record.pendingBackgroundAgentCount > 0)) {e.outcome='completed';e.reason='harness-end-turn';}
    if (record.type === 'result' && record.is_error) {e.outcome='failed';e.reason='harness-error';}
  } else if (cli === 'cursor') {
    // `{type:'turn_ended'}` is the harness end of the rewritten turn. Assistant
    // text and tool calls before it are not a final. Only `success` (or a marker
    // with no status, which the reader already treats as finished) can complete.
    if (record.role === 'assistant') {
      const text=textOf(m.content);
      if (text) e.answer=((e.answer || '')+text).slice(-16000);
    }
    if (record.type === 'turn_ended') {
      if (record.status != null && record.status !== 'success') {e.outcome='failed';e.reason='harness-turn-failed';}
      else {e.outcome=e.answer ? 'completed' : 'uncertain';e.reason=e.answer ? 'harness-turn-ended' : 'no-final-result';}
    }
  } else if (cli === 'vibe') {
    // A Vibe turn is the journal's action_result records: finish_reason
    // 'tool_call' means the step is still working, 'stop' ends the turn.
    const approval = vibeApproval(record);
    if (approval) {
      // Copied, not changed: a scan starts from the evidence kept at the last rotation.
      const {[approval.id]: _, ...open} = e.approvals || {};
      if (!approval.answered) open[approval.id] = approval.at;
      e.approvals = open;
      if (Object.keys(open).length) e.blockedSince = Math.min(...Object.values(open));
      else delete e.blockedSince;
    }
    const res = vibeActionResult(record);
    if (res) {
      // The model goes on only when every request is settled, even if the answer's record was missed.
      delete e.approvals;delete e.blockedSince;
      for (const part of res.parts || []) {
        const text = vibePartText(part);
        if (text) e.answer = ((e.answer || '') + text).slice(-16000);
      }
      if (res.finish_reason === 'stop') {
        e.outcome = e.answer ? 'completed' : 'uncertain';
        e.reason = e.answer ? 'harness-turn-ended' : 'no-final-result';
      } else if (res.finish_reason && res.finish_reason !== 'tool_call') {
        e.outcome = 'failed';
        e.reason = 'harness-' + res.finish_reason;
      }
    }
  } else {
    if (record.type==='turn_context') {
      if (e.turnId && e.turnId !== p.turn_id) {e.outcome='uncertain';e.reason='turn-changed';}
      else e.turnId=p.turn_id;
    }
    if (record.type==='response_item' && p.role==='assistant' && p.type==='message' && ['final','final_answer'].includes(p.phase)) e.answer=textOf(p.content).slice(-16000);
    if (record.type==='event_msg' && p.turn_id === e.turnId && e.turnId) {
      if (p.type==='task_complete') {e.outcome=e.answer ? 'completed':'uncertain';e.reason=e.answer?'harness-task-complete':'no-final-result';}
      if (p.type==='turn_aborted') {e.outcome='failed';e.reason='harness-aborted';}
    }
  }
}

// A permission request answered within this time does not end the delegation.
const APPROVAL_GRACE_MS=60_000;
export const approvalOverdue=(e,now)=>e.blockedSince!==undefined && now-e.blockedSince>=APPROVAL_GRACE_MS;

// Completion by state observation, for targets without a transcript reader (F9). It is
// inference: a long silent tool run reads as quiet, so every outcome is labeled as such.
export const STATE_QUIET_SECS=120;
export const STATE_GRACE_SECS=300;
export const STATE_ARM_MARGIN_MS=3000;
const result=(outcome,reason,armedAt)=>({outcome,reason,...(armedAt!==undefined?{armedAt}:{})});

/**
 * Pure decider, first match wins. `obs` is the persisted `{confirmedAt, armedAt}`;
 * the input is one tick's reading: the target's `state`, `quietSecs` (null until the pane
 * has seen input since launch), `startedAt`, `changedAt`, `screen` and the clock `now`.
 * Returns `{}` (nothing yet), `{armedAt}`, `{stale:true}` or `{outcome, reason[, armedAt]}`.
 */
export function decideState(obs,{state,quietSecs=null,startedAt=null,changedAt=null,screen='unverified',now}) {
  const confirmedAt=obs?.confirmedAt;
  if(!Number.isFinite(confirmedAt))return {};
  if(state==='unknown')return {stale:true};
  if(startedAt!==null && startedAt>confirmedAt)return result('uncertain','target-restarted');
  if(state==='input-required' || state==='needs-input')return result('blocked','input-required',obs.armedAt??now);
  // A child that exits between two ticks leaves no changedAt, so a stop cannot require arming.
  if(state==='stopped')return result('failed','process-stopped-without-result');
  let armedAt=obs.armedAt??null,fresh;
  if(armedAt!==null && state==='unloaded')return result('uncertain','target-unloaded');
  // Armed by a repaint the pane's own clock saw after the dispatch, never by a sampled `working`.
  if(armedAt===null && changedAt!==null && changedAt>=confirmedAt+STATE_ARM_MARGIN_MS){armedAt=now;fresh=now;}
  if(armedAt===null)return now-confirmedAt>=STATE_GRACE_SECS*1000 ? result('uncertain','target-never-started') : {};
  if(quietSecs===null || quietSecs<STATE_QUIET_SECS)return fresh!==undefined ? {armedAt:fresh} : {};
  if(screen==='idle')return result('completed','state-quiet-idle',fresh);
  if(screen==='dialog')return result('blocked','dialog-on-screen',fresh);
  return result('uncertain','quiet-unverified',fresh);
}
