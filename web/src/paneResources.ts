import type { AgentResources } from './api';

// Text for the pane header's resources. Pure, so it is tested without a browser.
const GIB = 1073741824;
const MIB = 1048576;

export const formatBytes = (n: number): string =>
  n >= GIB ? `${(n / GIB).toFixed(1)} GiB` : `${Math.round(n / MIB)} MiB`;

export interface ResourceText {
  subagents: string;
  started: string;
  /** null before the first sample, or with no local PTY host. */
  memory: string | null;
  /** Shown beside the memory text when over budget; the label is the text, colour is extra. */
  mark: { label: string; level: 'soft' | 'hard' } | null;
}

export function describeResources(r: AgentResources | null | undefined): ResourceText | null {
  if (!r) return null;
  const { alive, total, limit } = r.subagents;
  const subagents = alive === null ? 'subagents not counted' : `${alive} of ${limit ?? '?'} subagents alive`;
  const started = total === null ? 'started not counted' : `${total} started`;
  const m = r.memory;
  if (!m) return { subagents, started, memory: null, mark: null };
  const mark = m.state === 'over-hard' ? { label: 'over hard memory limit', level: 'hard' as const }
    : m.state === 'over-soft' ? { label: 'over soft memory limit', level: 'soft' as const } : null;
  return { subagents, started, memory: `${formatBytes(m.rssBytes)} now, ${formatBytes(m.peakBytes)} peak`, mark };
}
