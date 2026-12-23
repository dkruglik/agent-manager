import type { ResourceGuardSettings } from './api';

// Settings → Resource guard: memory is typed in GiB, counts in whole numbers.
// The browser only refuses what is not a number; the server owns every other
// rule, and its message is what the page shows (saveConfig rejects with it).
const GIB = 1073741824;
const MEMORY = ['memorySoftBytes', 'memoryHardBytes', 'memoryTotalBytes'] as const;
const COUNTS = ['maxLiveSubagents', 'sampleIntervalSecs', 'staleSlotSecs'] as const;

export type ResourceGuardDraft = { enabled: boolean } & Record<(typeof MEMORY)[number] | (typeof COUNTS)[number], string>;

export function draftOf(v: ResourceGuardSettings): ResourceGuardDraft {
  const d = { enabled: v.enabled } as ResourceGuardDraft;
  for (const k of COUNTS) d[k] = String(v[k]);
  for (const k of MEMORY) d[k] = String(v[k] / GIB);
  return d;
}

export function parseDraft(d: ResourceGuardDraft, base: ResourceGuardSettings): { value?: ResourceGuardSettings; error?: string } {
  const value: ResourceGuardSettings = { ...base, enabled: d.enabled };
  for (const k of COUNTS) {
    const n = Number(d[k].trim());
    if (d[k].trim() === '' || !Number.isInteger(n)) return { error: `${k} must be a whole number` };
    value[k] = n;
  }
  for (const k of MEMORY) {
    const gib = Number(d[k].trim());
    if (d[k].trim() === '' || !Number.isFinite(gib)) return { error: `${k} must be a number of GiB` };
    value[k] = Math.round(gib * GIB);
  }
  return { value };
}
