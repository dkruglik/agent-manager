import type { ResourceGuardSettings } from './api';

// Settings → General → Resource guard: counts are typed as whole numbers.
// The browser only refuses what is not a number; the server owns every other
// rule, and its message is what the page shows (saveConfig rejects with it).
const COUNTS = ['maxLiveSubagents', 'staleSlotSecs'] as const;

export type TextField = (typeof COUNTS)[number];
export type ResourceGuardDraft = { enabled: boolean } & Record<TextField, string>;
export type DraftResult = { value: ResourceGuardSettings } | { error: string; field: TextField };

/** Plain names for the user-facing texts. */
export const FIELD_LABELS: Record<TextField, string> = {
  maxLiveSubagents: 'Live subagents per session',
  staleSlotSecs: 'Forget a silent subagent',
};

export function draftOf(v: ResourceGuardSettings): ResourceGuardDraft {
  const d = { enabled: v.enabled } as ResourceGuardDraft;
  for (const k of COUNTS) d[k] = String(v[k]);
  return d;
}

const parseOne = (d: ResourceGuardDraft, value: ResourceGuardSettings, k: TextField): string | null => {
  const text = d[k].trim();
  const n = Number(text);
  if (text === '' || !Number.isInteger(n)) return `${FIELD_LABELS[k]} must be a whole number`;
  value[k] = n;
  return null;
};

/**
 * Settings from the draft. With `edited`, `base` (the page's working copy of the settings) is kept
 * and only that field is replaced; without it every field is read from the draft.
 */
export function parseDraft(d: ResourceGuardDraft, base: ResourceGuardSettings, edited?: TextField): DraftResult {
  const value: ResourceGuardSettings = { ...base, enabled: edited ? base.enabled : d.enabled };
  for (const k of edited ? [edited] : COUNTS) {
    const error = parseOne(d, value, k);
    if (error) return { error, field: k };
  }
  return { value };
}

const same = (a: ResourceGuardSettings, b: ResourceGuardSettings): boolean =>
  a.enabled === b.enabled && COUNTS.every((k) => a[k] === b[k]);

/**
 * The draft after the working copy changed. The form's own save (`committed`) keeps the draft,
 * so a draft in another field survives; any other change (a reload, "take theirs") rebuilds it.
 */
export function resyncDraft(draft: ResourceGuardDraft, value: ResourceGuardSettings, committed: ResourceGuardSettings | null): ResourceGuardDraft {
  return committed && same(value, committed) ? draft : draftOf(value);
}

/** `resyncDraft` plus the memory of the form's own save: a rebuilt draft clears it, so the same value arriving later from outside rebuilds the draft again. */
export function resyncState(draft: ResourceGuardDraft, value: ResourceGuardSettings, committed: ResourceGuardSettings | null): { draft: ResourceGuardDraft; committed: ResourceGuardSettings | null } {
  const next = resyncDraft(draft, value, committed);
  return next === draft ? { draft, committed } : { draft: next, committed: null };
}
