import type { AgentResources } from './api';

// Text for the pane header's resources. Pure, so it is tested without a browser.
export interface ResourceText {
  subagents: string;
  /** Why the server did not install the spawn hook, in its own words; null when it gave none. Tooltip and accessible name only. */
  why: string | null;
  started: string;
  /** True when the last poll failed, so the figures are old. Shown as the text "not updated". */
  stale: boolean;
  /** Spawns allowed without the guard; null when none or not counted. */
  unguarded: string | null;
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
  // Nothing counted and nothing wrong (shell, Cursor, ...): there is nothing to show.
  if (s.alive === null && s.total === null && !('reason' in s && s.reason)) return null;
  const notCounted = 'reason' in s && s.reason === 'hook-not-installed' ? 'subagents not counted: the spawn hook is not installed'
    : 'reason' in s && s.reason === 'hook-tools-missing' ? 'subagents not counted: jq or curl is missing'
      : 'reason' in s && s.reason === 'hook-silent' ? 'subagents not counted: the spawn hook has not reported yet' : 'subagents not counted';
  const why = 'detail' in s && s.detail ? s.detail : null;
  const subagents = s.alive === null ? notCounted : `${s.alive} of ${s.limit} subagents alive`;
  const started = s.total === null ? 'started not counted' : `${s.total} started`;
  const unguarded = s.unguardedAllows ? `${s.unguardedAllows} allowed without the guard` : null;
  return { subagents, why, started, stale: pollStale, unguarded };
}

/** The figures as one line, as the header shows them. */
export const resourceLine = (d: ResourceText): string =>
  [d.subagents, d.started, d.unguarded].filter(Boolean).join(' · ');

/** The tooltip: the header line, with the server's reason after the "not counted" text when it gave one. */
export const resourceTitle = (d: ResourceText): string =>
  [d.why ? `${d.subagents} (${d.why})` : d.subagents, d.started, d.unguarded].filter(Boolean).join(' · ');

/** The header's accessible name (the header is a labelled group whose children are hidden from a screen reader; the tooltip repeats the figures); it carries "not updated" and the over-budget label too. */
export const resourceLabel = (d: ResourceText): string =>
  `Resources: ${[resourceTitle(d), d.stale ? 'not updated' : null].filter(Boolean).join(' · ')}`;
