import { useEffect, useState } from 'react';
import * as api from '../api';
import { describeResources } from '../paneResources';

const POLL_MS = 5000;

/** Pane header: subagents alive of limit, total started, memory now and at peak, and the over-budget mark with its text label. */
export default function PaneResources({ id, active }: { id: string; active: boolean }) {
  const [res, setRes] = useState<api.AgentResources | null>(null);
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const load = () => api.getAgentResources(id).then((r) => { if (!stopped) setRes(r); }).catch(() => {});
    void load();
    const t = setInterval(load, POLL_MS);
    return () => { stopped = true; clearInterval(t); };
  }, [id, active]);
  const d = describeResources(res);
  if (!d) return null;
  const text = [d.subagents, d.started, d.memory].filter(Boolean).join(' · ');
  return (
    <span className="ph-res" title={text} aria-label={`Resources: ${text}`}>
      <span className="ph-res-text">{text}</span>
      {d.mark && <span className={`ph-res-mark ${d.mark.level}`}>{d.mark.label}</span>}
    </span>
  );
}
