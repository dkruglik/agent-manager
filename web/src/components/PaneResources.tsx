import { useEffect, useState } from 'react';
import { getAgentResources } from '../paneResourcesApi';
import { describeResources, reduceResources, resourceLabel, resourceLine, resourceTitle, type ResourceState } from '../paneResources';

const POLL_MS = 5000;

/**
 * Pane header, polled every 5 s while the pane runs: subagents alive of limit (Claude and Vibe), subagents started
 * (a Codex total can be up to 60 s old), memory now and at peak, "not updated" for old figures, and the over-budget mark with its text label.
 */
export default function PaneResources({ id, active }: { id: string; active: boolean }) {
  const [state, setState] = useState<ResourceState>({ res: null, stale: false });
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const load = () => getAgentResources(id)
      .then((res) => { if (!stopped) setState((s) => reduceResources(s, { type: 'ok', res })); })
      .catch(() => { if (!stopped) setState((s) => reduceResources(s, { type: 'failed' })); });
    void load();
    const t = setInterval(load, POLL_MS);
    return () => { stopped = true; clearInterval(t); setState((s) => reduceResources(s, { type: 'stopped' })); };
  }, [id, active]);
  const d = active ? describeResources(state.res, state.stale) : null;
  if (!d) return null;
  const text = resourceLine(d);
  return (
    <span className="ph-res" role="group" title={resourceTitle(d)} aria-label={resourceLabel(d)}>
      <span className="ph-res-text" aria-hidden="true">{text}</span>
      {d.stale && <span className="ph-res-stale" aria-hidden="true">not updated</span>}
      {d.mark && <span className={`ph-res-mark ${d.mark.level}`} aria-hidden="true">{d.mark.label}</span>}
    </span>
  );
}
