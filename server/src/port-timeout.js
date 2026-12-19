// Bounds an injected port call: a socket call that never settles must not stall a serial tick forever.
export const STATE_TIMEOUT_MS=10000;

/** Wraps `fn` so a call that has not settled after `ms` rejects with an Error carrying `code`. A non-function is returned as is. */
export function withTimeout(fn,ms,code='state-timeout') {
  if(typeof fn!=='function')return fn;
  return async(...args)=>{
    let timer;
    const call=Promise.resolve().then(()=>fn(...args));
    call.catch(()=>{}); // the abandoned call may still reject later: that is not an unhandled rejection
    const limit=new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Object.assign(new Error(`${fn.name||'port'} call timed out after ${ms} ms`),{code})),ms);
      timer.unref();
    });
    try{return await Promise.race([call,limit]);}finally{clearTimeout(timer);}
  };
}
