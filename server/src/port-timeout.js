import {logOnce,codeOf} from './log-once.js';
// Bounds an injected port call: a socket call that never settles must not stall a serial tick forever.
export const STATE_TIMEOUT_MS=10000;

/** Wraps `fn` so a call that has not settled after `ms` rejects with an Error carrying `code`. A non-function is returned as is. */
export function withTimeout(fn,ms,code='state-timeout') {
  if(typeof fn!=='function')return fn;
  return async(...args)=>{
    let timer,fired=false;
    const call=Promise.resolve().then(()=>fn(...args));
    // The abandoned call may still reject later: not an unhandled rejection, but logged once so it is not silent.
    call.catch(e=>{if(fired)logOnce('port-late:'+code+':'+codeOf(e),e,{scope:'ports'});});
    const limit=new Promise((_,reject)=>{
      timer=setTimeout(()=>{fired=true;reject(Object.assign(new Error(`${fn.name||'port'} call timed out after ${ms} ms`),{code}));},ms);
      timer.unref();
    });
    try{return await Promise.race([call,limit]);}finally{clearTimeout(timer);}
  };
}
