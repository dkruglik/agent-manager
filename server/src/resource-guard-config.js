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

// The first broken rule of the keys a partial object names, each on its own
// (type and range); the rules between fields need the whole object.
function checkKeys(v) {
  if ('enabled' in v && typeof v.enabled !== 'boolean') return 'enabled must be true or false';
  for (const [key, [lo, hi]] of Object.entries(RANGES)) {
    if (key in v && (!isInt(v[key]) || v[key] < lo || v[key] > hi)) return `${key} must be an integer between ${lo} and ${hi}`;
  }
  if ('memorySoftBytes' in v && (!isInt(v.memorySoftBytes) || v.memorySoftBytes < MIN_SOFT)) return `memorySoftBytes must be an integer of at least ${MIN_SOFT}`;
  for (const key of ['memoryHardBytes', 'memoryTotalBytes']) {
    if (key in v && !isInt(v[key])) return `${key} must be an integer`;
  }
  return null;
}

const complete = (raw) => {
  const out = { ...RESOURCE_GUARD_DEFAULTS };
  for (const key of Object.keys(RESOURCE_GUARD_DEFAULTS)) if (raw[key] !== undefined) out[key] = raw[key];
  return out;
};

/**
 * The shape of a request value, before it is merged with the stored one: an
 * object of known own keys, each of the right type and range. The rules
 * between keys are not checked here (see checkResourceGuard on the merge).
 */
export function checkResourceGuardShape(raw) {
  if (raw === undefined) return null;
  if (!isObject(raw)) return 'resourceGuard must be an object';
  const unknown = Object.keys(raw).find((k) => !Object.hasOwn(RESOURCE_GUARD_DEFAULTS, k));
  if (unknown) return `${unknown} is not a resourceGuard setting`;
  return checkKeys(raw);
}

/** Strict check of a whole value: the shape, then the rules between keys; missing keys take the defaults. */
export function checkResourceGuard(raw) {
  return checkResourceGuardShape(raw) || (raw === undefined ? null : checkComplete(complete(raw)));
}

// Stored data is read leniently: unknown keys are ignored, so a hand edit with a
// typo does not throw the other settings away.
const storedProblem = (raw) => (isObject(raw) ? checkComplete(complete(raw)) : 'resourceGuard must be an object');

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
 * guard only measures: `current()` is the defaults with `enabled: false`, a
 * placeholder for the runner that nothing which writes settings may use as a
 * base (`hasGood()` tells). `GET /api/config` returns this placeholder; a save
 * that sends it back unchanged beside an invalid stored value keeps the stored
 * value. `problem()` is null or the text of the last bad read, whether the file could not be read or holds an invalid `resourceGuard`.
 * A problem does not mean the guard only measures: after a good value the
 * keeper keeps it, and `enforcing()` (a good value in force and enabled) stays
 * true beside the problem; read both to tell the cases apart. `retry()`
 * reads again through the injected `read` (readSettingsFile's shape:
 * `{ unreadable }` or `{ value }`) until one is good.
 */
export function createResourceGuardKeeper({ log = console.error, read = null } = {}) {
  const measureOnly = () => ({ ...RESOURCE_GUARD_DEFAULTS, enabled: false });
  let lastGood = measureOnly();
  let everGood = false;
  let lastProblem = null; // the log key, once per text
  let problemText = null; // what GET /api/config shows
  const fail = (key, text) => {
    problemText = text;
    if (key !== lastProblem) {
      lastProblem = key;
      log(`[resource-guard] ${key}; ${everGood ? 'keeping the last good settings' : 'using the defaults with the guard off (measure only) until the stored settings are valid and readable'}`);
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
 * subagent count is kept. `onIgnored(what)` is called when that happens, with
 * 'memory' (the memory keys were dropped) or 'all' (the whole override).
 */
export function effectiveResourceGuard(instance, override, { onIgnored } = {}) {
  if (!isObject(override)) return { ...instance };
  const merged = { ...instance };
  for (const key of OVERRIDE_KEYS) if (override[key] !== undefined) merged[key] = override[key];
  if (!checkComplete(merged)) return merged;
  const kept = { ...instance };
  if (override.maxLiveSubagents !== undefined) kept.maxLiveSubagents = override.maxLiveSubagents;
  const dropAll = !!checkComplete(kept);
  onIgnored?.(dropAll ? 'all' : 'memory');
  return dropAll ? { ...instance } : kept;
}

/**
 * Who switched the guard, for the keeper's log line: 'save' when this settings save sent
 * `resourceGuard.enabled`, or when the stored guard was invalid (`storedInvalid`): such a save writes
 * the whole guard, from the last good value or the defaults (or, while there never was a good value
 * and it sent no guard or the placeholder back, writes the invalid one back, which logs nothing). Else 'read': the stored value
 * decided, also for a partial guard.
 */
export const guardSwitchSource = (body, storedInvalid = false) => (storedInvalid || (body?.resourceGuard && Object.hasOwn(body.resourceGuard, 'enabled')) ? 'save' : 'read');
