import fs from 'node:fs';

// Resource guard settings: `resourceGuard` in am-config.json, and the optional
// per-agent override on the session record. Pure functions plus a keeper that
// remembers the last good value, as loadAgentPermissions does (config.js).
export const RESOURCE_GUARD_DEFAULTS = Object.freeze({
  enabled: true,
  maxLiveSubagents: 3,
  memorySoftBytes: 1610612736, // 1.5 GiB
  memoryHardBytes: 2684354560, // 2.5 GiB
  memoryTotalBytes: 4831838208, // 4.5 GiB
  sampleIntervalSecs: 5,
  staleSlotSecs: 1800,
});
export const OVERRIDE_KEYS = Object.freeze(['maxLiveSubagents', 'memorySoftBytes', 'memoryHardBytes']);
const MIN_SOFT = 268435456;
const RANGES = { maxLiveSubagents: [1, 32], sampleIntervalSecs: [2, 30], staleSlotSecs: [900, 86400] };

const isInt = (v) => typeof v === 'number' && Number.isSafeInteger(v);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// The first broken rule of a complete settings object, as text, or null.
function checkComplete(v) {
  if (typeof v.enabled !== 'boolean') return 'enabled must be true or false';
  for (const [key, [lo, hi]] of Object.entries(RANGES)) {
    if (!isInt(v[key]) || v[key] < lo || v[key] > hi) return `${key} must be an integer between ${lo} and ${hi}`;
  }
  if (!isInt(v.memorySoftBytes) || v.memorySoftBytes < MIN_SOFT) return `memorySoftBytes must be an integer of at least ${MIN_SOFT}`;
  if (!isInt(v.memoryHardBytes) || v.memoryHardBytes <= v.memorySoftBytes) return 'memoryHardBytes must be an integer greater than memorySoftBytes';
  if (!isInt(v.memoryTotalBytes) || v.memoryTotalBytes < v.memoryHardBytes) return 'memoryTotalBytes must be an integer, at least memoryHardBytes';
  return null;
}

const complete = (raw) => {
  const out = { ...RESOURCE_GUARD_DEFAULTS };
  for (const key of Object.keys(RESOURCE_GUARD_DEFAULTS)) if (raw[key] !== undefined) out[key] = raw[key];
  return out;
};

/** Strict check of a request value (missing keys take the defaults). */
export function checkResourceGuard(raw) {
  if (raw === undefined) return null;
  if (!isObject(raw)) return 'resourceGuard must be an object';
  return checkComplete(complete(raw));
}

/** Complete settings from stored data; an invalid value gives `fallback`. */
export function normalizeResourceGuard(raw, fallback = RESOURCE_GUARD_DEFAULTS) {
  if (raw === undefined || raw === null) return { ...RESOURCE_GUARD_DEFAULTS };
  if (checkResourceGuard(raw)) return { ...fallback };
  return complete(raw);
}

/** Remembers the last good settings so a damaged file never resets the guard. */
export function createResourceGuardKeeper({ log = console.error } = {}) {
  let lastGood = { ...RESOURCE_GUARD_DEFAULTS };
  const normalize = (raw) => {
    const problem = checkResourceGuard(raw === null ? undefined : raw);
    if (problem) { log(`[resource-guard] stored settings invalid, keeping the last good ones: ${problem}`); return { ...lastGood }; }
    lastGood = normalizeResourceGuard(raw);
    return { ...lastGood };
  };
  const load = (file) => {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if (e && e.code === 'ENOENT') return normalize(undefined);
      log(`[resource-guard] settings unreadable, keeping the last good ones: ${(e && e.message) || e}`);
      return { ...lastGood };
    }
    return normalize(isObject(data) ? data.resourceGuard : undefined);
  };
  return { normalize, load, current: () => ({ ...lastGood }) };
}

/** First broken rule of an override body against the instance values, or null. */
export function checkOverride(override, instance) {
  if (!isObject(override)) return 'resourceGuard override must be an object or null';
  const unknown = Object.keys(override).find((k) => !OVERRIDE_KEYS.includes(k));
  if (unknown) return `${unknown} cannot be overridden`;
  return checkComplete({ ...instance, ...override });
}

/**
 * The values one session runs with. An override whose memory keys no longer
 * fit the instance values (the instance changed) loses those keys; its
 * subagent count is kept. `onIgnored()` is called when that happens.
 */
export function effectiveResourceGuard(instance, override, { onIgnored } = {}) {
  if (!isObject(override)) return { ...instance };
  const merged = { ...instance };
  for (const key of OVERRIDE_KEYS) if (override[key] !== undefined) merged[key] = override[key];
  if (!checkComplete(merged)) return merged;
  onIgnored?.();
  const kept = { ...instance };
  if (override.maxLiveSubagents !== undefined) kept.maxLiveSubagents = override.maxLiveSubagents;
  return checkComplete(kept) ? { ...instance } : kept;
}
