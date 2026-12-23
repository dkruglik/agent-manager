import { useEffect, useState } from 'react';
import * as api from '../api';
import { describeResources, reduceResources, type ResourceState } from '../paneResources';

const POLL_MS = 5000;

/**
 * Pane header, polled every 5 s while the pane runs: subagents alive of limit (Claude only), subagents started
 * (a Codex total can be up to 60 s old), memory now and at peak, "not updated" for old figures, and the over-budget mark with its text label.
 */
export default function PaneResources({ id, active }: { id: string; active: boolean }) {
  const [state, setState] = useState<ResourceState>({ res: null, stale: false });
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const load = () => api.getAgentResources(id)
      .then((res) => { if (!stopped) setState((s) => reduceResources(s, { type: 'ok', res })); })
      .catch(() => { if (!stopped) setState((s) => reduceResources(s, { type: 'failed' })); });
    void load();
    const t = setInterval(load, POLL_MS);
    return () => { stopped = true; clearInterval(t); setState((s) => reduceResources(s, { type: 'stopped' })); };
  }, [id, active]);
  const d = active ? describeResources(state.res, state.stale) : null;
  if (!d) return null;
  const text = [d.subagents, d.started, d.memory, d.unguarded].filter(Boolean).join(' · ');
  return (
    <span className="ph-res" title={text} aria-label={`Resources: ${text}`}>
      <span className="ph-res-text">{text}</span>
      {d.stale && <span className="ph-res-stale">not updated</span>}
      {d.mark && <span className={`ph-res-mark ${d.mark.level}`}>{d.mark.label}</span>}
    </span>
  );
}
