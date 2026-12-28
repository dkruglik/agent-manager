// Resource guard settings: `resourceGuard` in am-config.json, and the optional
// per-agent override on the session record. Pure functions plus a keeper that
// remembers the last good value, as loadAgentPermissions does (config.js).
export const RESOURCE_GUARD_DEFAULTS = Object.freeze({
  enabled: true,
  maxLiveSubagents: 3,
  staleSlotSecs: 1800,
});
export const OVERRIDE_KEYS = Object.freeze(['maxLiveSubagents']);
const RANGES = { maxLiveSubagents: [1, 32], staleSlotSecs: [900, 86400] };
// Keys of the memory limits, which were removed. Settings files, overrides and pages of
// the version before still carry them: they are dropped, whatever they hold.
const RETIRED_KEYS = ['memorySoftBytes', 'memoryHardBytes', 'memoryTotalBytes', 'sampleIntervalSecs'];

const isInt = (v) => typeof v === 'number' && Number.isSafeInteger(v);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** A sent or stored guard without the retired keys; anything that is not an object is returned as it is. */
export const dropRetiredKeys = (raw) => (isObject(raw)
  ? Object.fromEntries(Object.entries(raw).filter(([k]) => !RETIRED_KEYS.includes(k))) : raw);

// The first broken rule of the keys an object names, as text, or null.
function checkKeys(v) {
  if ('enabled' in v && typeof v.enabled !== 'boolean') return 'enabled must be true or false';
  for (const [key, [lo, hi]] of Object.entries(RANGES)) {
    if (key in v && (!isInt(v[key]) || v[key] < lo || v[key] > hi)) return `${key} must be an integer between ${lo} and ${hi}`;
  }
  return null;
}

const complete = (raw) => {
  const out = { ...RESOURCE_GUARD_DEFAULTS };
  for (const key of Object.keys(RESOURCE_GUARD_DEFAULTS)) if (raw[key] !== undefined) out[key] = raw[key];
  return out;
};

/** Strict check of a sent value: an object of known own keys, each of the right type and range. Missing keys are fine. */
export function checkResourceGuard(raw) {
  if (raw === undefined) return null;
  if (!isObject(raw)) return 'resourceGuard must be an object';
  const sent = dropRetiredKeys(raw);
  const unknown = Object.keys(sent).find((k) => !Object.hasOwn(RESOURCE_GUARD_DEFAULTS, k));
  return unknown ? `${unknown} is not a resourceGuard setting` : checkKeys(sent);
}

// Stored data is read leniently: unknown keys are ignored, so a hand edit with a
// typo does not throw the other settings away.
const storedProblem = (raw) => (isObject(raw) ? checkKeys(complete(raw)) : 'resourceGuard must be an object');

/** The first broken rule of a stored `resourceGuard` (lenient: unknown keys are ignored), or null; an unset value is fine. */
export const checkStoredResourceGuard = (raw) => (raw === undefined || raw === null ? null : storedProblem(raw));

/** Complete settings from stored data; missing or invalid gives the defaults. */
export function normalizeResourceGuard(raw) {
  if (raw === undefined || raw === null || storedProblem(raw)) return { ...RESOURCE_GUARD_DEFAULTS };
  return complete(raw);
}

/**
 * Remembers the last good settings so a damaged file never resets the guard.
 * Each problem is logged once, until the problem text changes. Until a read
 * has been good (a file that is absent counts: it holds no settings), the
 * guard only counts: `current()` is the defaults with `enabled: false`, a
 * placeholder for the runner that nothing which writes settings may use as a
 * base (`hasGood()` tells). `GET /api/config` returns this placeholder; a save
 * that sends it back unchanged beside an invalid stored value keeps the stored
 * value. `problem()` is null or the text of the last bad read, whether the file could not be read or holds an invalid `resourceGuard`.
 * A problem does not mean the guard only counts: after a good value the
 * keeper keeps it, and `enforcing()` (a good value in force and enabled) stays
 * true beside the problem; read both to tell the cases apart. `retry()`
 * reads again through the injected `read` (readSettingsFile's shape:
 * `{ unreadable }` or `{ value }`) until one is good.
 */
export function createResourceGuardKeeper({ log = console.error, read = null } = {}) {
  const countOnly = () => ({ ...RESOURCE_GUARD_DEFAULTS, enabled: false });
  let lastGood = countOnly();
  let everGood = false;
  let lastProblem = null; // the log key, once per text
  let problemText = null; // what GET /api/config shows
  const fail = (key, text) => {
    problemText = text;
    if (key !== lastProblem) {
      lastProblem = key;
      log(`[resource-guard] ${key}; ${everGood ? 'keeping the last good settings' : 'using the defaults with the guard off (count only) until the stored settings are valid and readable'}`);
    }
    return { ...lastGood };
  };
  // raw is the stored `resourceGuard` value; undefined or null means "not set". by: 'save' for a
  // value a settings save just stored; anything else is a read of the file.
  const normalize = (raw, by) => {
    const problem = checkStoredResourceGuard(raw);
    if (problem) return fail(`stored settings invalid: ${problem}`, `the stored resourceGuard is not valid: ${problem}`);
    const hadProblem = lastProblem !== null;
    const wasEnabled = everGood ? lastGood.enabled : null;
    lastGood = normalizeResourceGuard(raw);
    everGood = true;
    lastProblem = null;
    problemText = null;
    const source = by === 'save' ? 'by a settings save' : 'read from the settings file';
    if (hadProblem) log(`[resource-guard] a valid resourceGuard is in force; the guard is ${lastGood.enabled ? 'enforcing' : 'switched off'} (${source})`);
    else if (wasEnabled !== null && wasEnabled !== lastGood.enabled) log(`[resource-guard] the guard is now ${lastGood.enabled ? 'enforcing' : 'switched off'} (${source})`);
    return { ...lastGood };
  };
  const unreadable = (reason) => fail(`settings file unreadable: ${reason}`, 'the settings file could not be read');
  const retry = () => {
    if (everGood || !read) return everGood;
    const stored = read();
    if (stored.unreadable) unreadable(stored.unreadable);
    else normalize(stored.value?.resourceGuard);
    return everGood;
  };
  return {
    normalize, unreadable, retry,
    current: () => ({ ...lastGood }),
    hasGood: () => everGood,
    problem: () => problemText,
    enforcing: () => everGood && lastGood.enabled,
  };
}

/** First broken rule of an override body, or null. */
export function checkOverride(override) {
  if (!isObject(override)) return 'resourceGuard override must be an object or null';
  const sent = dropRetiredKeys(override);
  const unknown = Object.keys(sent).find((k) => !OVERRIDE_KEYS.includes(k));
  return unknown ? `${unknown} cannot be overridden` : checkKeys(sent);
}

/** The values one session runs with. A stored override that is not valid is ignored, and `onIgnored()` is called. */
export function effectiveResourceGuard(instance, override, { onIgnored } = {}) {
  if (!isObject(override)) return { ...instance };
  if (checkOverride(override)) { onIgnored?.(); return { ...instance }; }
  return { ...instance, ...dropRetiredKeys(override) };
}

/**
 * Who switched the guard, for the keeper's log line: 'save' when this settings save sent
 * `resourceGuard.enabled`, or when the stored guard was invalid (`storedInvalid`): such a save writes
 * the whole guard, from the last good value or the defaults (or, while there never was a good value
 * and it sent no guard or the placeholder back, writes the invalid one back, which logs nothing). Else 'read': the stored value
 * decided, also for a partial guard.
 */
export const guardSwitchSource = (body, storedInvalid = false) => (storedInvalid || (body?.resourceGuard && Object.hasOwn(body.resourceGuard, 'enabled')) ? 'save' : 'read');
