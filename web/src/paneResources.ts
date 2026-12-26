import type { AgentResources } from './api';

// Text for the pane header's resources. Pure, so it is tested without a browser.
const GIB = 1073741824;
const MIB = 1048576;

export const formatBytes = (n: number): string =>
  n >= GIB ? `${(n / GIB).toFixed(1)} GiB` : `${Math.round(n / MIB)} MiB`;

export interface ResourceText {
  subagents: string;
  /** Why the server did not install the spawn hook, in its own words; null when it gave none. Tooltip and accessible name only. */
  why: string | null;
  started: string;
  /** null before the first sample, or with no local PTY host. */
  memory: string | null;
  /** True when the figures are old: the last poll failed or the last memory sample failed. Shown as the text "not updated". */
  stale: boolean;
  /** Spawns allowed without the guard; null when none or not counted. */
  unguarded: string | null;
  /** Shown beside the memory text when over budget; the label is the text, colour is extra. */
  mark: { label: string; level: 'soft' | 'hard' } | null;
}

export interface ResourceState { res: AgentResources | null; stale: boolean }
export type ResourceEvent = { type: 'ok'; res: AgentResources | null } | { type: 'failed' } | { type: 'stopped' };

/** A failed poll keeps the old figures and marks them; a stopped pane clears them. */
export function reduceResources(state: ResourceState, ev: ResourceEvent): ResourceState {
  if (ev.type === 'ok') return { res: ev.res, stale: false };
  if (ev.type === 'failed') return { ...state, stale: true };
  return { res: null, stale: false };
}

export function describeResources(r: AgentResources | null | undefined, pollStale = false): ResourceText | null {
  if (!r) return null;
  const { subagents: s } = r;
  const notCounted = 'reason' in s && s.reason === 'hook-not-installed' ? 'subagents not counted: the spawn hook is not installed'
    : 'reason' in s && s.reason === 'hook-tools-missing' ? 'subagents not counted: jq or curl is missing'
      : 'reason' in s && s.reason === 'hook-silent' ? 'subagents not counted: the spawn hook has not reported yet' : 'subagents not counted';
  const why = 'detail' in s && s.detail ? s.detail : null;
  const subagents = s.alive === null ? notCounted : `${s.alive} of ${s.limit} subagents alive`;
  const started = s.total === null ? 'started not counted' : `${s.total} started`;
  const unguarded = s.unguardedAllows ? `${s.unguardedAllows} allowed without the guard` : null;
  const m = r.memory;
  const stale = pollStale || !!m?.stale;
  if (!m) return { subagents, why, started, memory: null, stale, unguarded, mark: null };
  if (m.rssBytes === null || m.peakBytes === null) return { subagents, why, started, memory: 'memory not measured', stale, unguarded, mark: null };
  const mark = m.state === 'over-hard' ? { label: 'over hard memory limit', level: 'hard' as const }
    : m.state === 'over-soft' ? { label: 'over soft memory limit', level: 'soft' as const } : null;
  return { subagents, why, started, memory: `${formatBytes(m.rssBytes)} now, ${formatBytes(m.peakBytes)} peak`, stale, unguarded, mark };
}

/** The figures as one line, as the header shows them. */
export const resourceLine = (d: ResourceText): string =>
  [d.subagents, d.started, d.memory, d.unguarded].filter(Boolean).join(' · ');

/** The tooltip: the header line, with the server's reason after the "not counted" text when it gave one. */
export const resourceTitle = (d: ResourceText): string =>
  [d.why ? `${d.subagents} (${d.why})` : d.subagents, d.started, d.memory, d.unguarded].filter(Boolean).join(' · ');

/** The header's accessible name (the header is a labelled group whose children are hidden from a screen reader; the tooltip repeats the figures); it carries "not updated" and the over-budget label too. */
export const resourceLabel = (d: ResourceText): string =>
  `Resources: ${[resourceTitle(d), d.stale ? 'not updated' : null, d.mark?.label].filter(Boolean).join(' · ')}`;
