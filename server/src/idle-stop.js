// Idle stop (F11, REQ-9): the decision for one session, the setting and the timer. It stops only what it can show is
// idle: a missing, unknown or failing answer keeps the pane. The decision is synchronous from end to end and the stop
// follows it in the same step, so no request, keystroke or tick can give the pane work in between.
import fs from 'node:fs';
import path from 'node:path';
import {cliById} from './config.js';
import {launchProcesses,procStat,isRunId} from './proc-launch.js';
import {inDelegation,inOutbox} from './agent-retire.js';
import {codeOf} from './log-once.js';

const HOUR=3600000,SWEEP_MS=300000;
const AFTER=new Map([['6h',6*HOUR],['24h',24*HOUR],['72h',72*HOUR]]);
/** `idleStop` of am-config.json. Anything but the three times reads as `never`. */
export const normalizeIdleStop=raw=>({after:AFTER.has(raw?.after) ? raw.after : 'never'});

const INTERPRETER=/^(node|python[\d.]*)$/;
const base=p=>path.basename(p || '');

/**
 * Is this the CLI's own process beside a shell root? The launch is `bash -lc`, which usually execs the CLI, making it
 * the root; a first Claude launch keeps bash and runs the CLI as its child, in the root's process group. It is known
 * by the program it runs (`argv[0]`, or the script an interpreter runs), never by a name among its arguments. Under a
 * root that is not that shell nothing qualifies: a second copy there is a tool the CLI started.
 */
export function isCliProcess({argv,ppid,pgrp,rootPid,rootArgv,bin}) {
  if(!bin || ppid!==rootPid || pgrp!==rootPid || !['bash','sh'].includes(base(rootArgv[0])) || rootArgv[1]!=='-lc')return false;
  return base(argv[0])===bin || (INTERPRETER.test(base(argv[0])) && base(argv[1])===bin);
}

const argvOf=(pid,procRoot)=>{try{return fs.readFileSync(`${procRoot}/${pid}/cmdline`,'utf8').split('\0').filter(Boolean);}catch{return [];}};

/**
 * Judges a `launchProcesses` listing: null when it is only the root, the CLI and helpers, else why the pane is kept.
 * `helpers` are patterns over the full command line; anchor them at its start.
 */
export function processBlock({members,keepGroup},{rootPid,rootStart,bin,helpers,procRoot='/proc'}) {
  if(!members.some(m=>m.pid===rootPid && m.start===rootStart))return 'root-unknown';
  if(keepGroup)return 'process';
  const rootArgv=argvOf(rootPid,procRoot);
  const other=members.some(m=>{
    if(m.pid===rootPid || helpers.some(p=>p.test(m.cmdline)))return false;
    return !isCliProcess({argv:argvOf(m.pid,procRoot),ppid:procStat(m.pid,procRoot)?.ppid,pgrp:m.pgrp,rootPid,rootArgv,bin});
  });
  return other ? 'process' : null;
}

const keep=reason=>({stop:false,reason});

function judge(session,limit,ports) {
  const pane=ports.pane(session.id);
  if(!pane)return 'not-running';
  if(pane.state!=='waiting')return 'not-waiting';
  if(pane.inputRequired!==false)return 'input-required';
  if(pane.viewers!==0)return 'viewer';
  if(pane.inputInFlight!==false)return 'input-in-flight';
  if(pane.busyLine!==null)return 'input-line-busy';
  const now=ports.now();
  if(!(now-pane.changedAt>=limit))return 'recent-screen';
  if(!(now-pane.lastInputAt>=limit))return 'recent-input';
  if(session.pinnedAt || ports.groupOf(session.id)?.pinnedAt)return 'pinned';
  const jobs=ports.jobs(),creating=ports.creating(),rows=ports.outboxRows();
  if(!jobs || !creating || inDelegation(session.id,jobs,creating))return 'delegation';
  if(!rows || inOutbox(session.id,rows))return 'outbox';
  if(ports.liveSubagents(session)!==0)return 'subagents';
  const {rootPid,rootStart,runId}=pane;
  if(!Number.isInteger(rootPid) || !rootStart || !isRunId(runId))return 'root-unknown';
  // Only now: this one reads the disk (a Claude pane's transcript is looked for).
  if(ports.resumes(session)!==true)return 'no-resume';
  // Read last, so it is what the stop would end: the recorded launches and the live one.
  const procRoot=ports.procRoot;
  const listing=launchProcesses({runIds:[...(session.lastRunIds || []),runId],rootPid,rootStart,procRoot});
  return processBlock(listing,{rootPid,rootStart,procRoot,bin:cliById(session.cli)?.bin,helpers:ports.helpers(session.cli)});
}

/** `{stop:true}` or `{stop:false, reason}` for one session. `after` is the normalized setting. */
export function idleStopVerdict(session,{after,ports}) {
  const limit=AFTER.get(after);
  if(!limit)return keep('off');
  try {const reason=judge(session,limit,ports);return reason ? keep(reason) : {stop:true};}
  catch(e) {return {...keep('error'),code:codeOf(e)};}
}

/**
 * The 5-minute timer. The setting is read on every pass. Each session is judged and, if idle, stopped in one step;
 * between sessions the pass yields, so terminals stay live, and it reads the next session again afterwards. No pass
 * starts while one runs. `stop` must be synchronous up to the point where the pane takes no more input, as runner.stop is.
 */
export function createIdleStop({settings,sessions,ports,stop,log=console.log,timers={setInterval,clearInterval}}) {
  const logged=new Set();
  let passing=false,ended=false;
  const failed=(id,code)=>{if(!logged.has(id+':'+code)){logged.add(id+':'+code);log(`[idle-stop] ${id} kept: ${code}`);}};
  function judgeAndStop(s,after) {
    const verdict=idleStopVerdict(s,{after,ports});
    if(verdict.code)failed(s.id,verdict.code);
    if(!verdict.stop)return;
    const outcome=stop(s.id);
    // The stop went on all the same: its sweep ends the processes the pane's own kill did not.
    if(outcome==='kill-failed')log(`[idle-stop] ${s.id} kill-failed: the pane's own kill threw, the sweep of its processes goes on`);
    else log(`[idle-stop] stopped ${s.id} after ${after} idle (${outcome})`);
  }
  async function sweep() {
    if(passing)return;
    passing=true;
    try {
      const {after}=normalizeIdleStop(settings());
      if(after==='never')return;
      const ids=sessions().map(s=>s.id);
      for(const [i,id] of ids.entries()) {
        if(i)await new Promise(setImmediate);
        if(ended)return;
        try {
          const s=sessions().find(each=>each.id===id);
          if(s)judgeAndStop(s,after);
        } catch(e) {failed(id,codeOf(e));}
      }
    } catch(e) {failed('sweep',codeOf(e));}
    finally {passing=false;}
  }
  return {sweep,start() {const t=timers.setInterval(sweep,SWEEP_MS);t?.unref?.();return ()=>{ended=true;timers.clearInterval(t);};}};
}
