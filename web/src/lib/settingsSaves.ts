import * as api from '../api';
import { createSaver, type Reconciled, type SaverHandle, type SaverState } from './saveQueue';

// The settings savers live here, not inside the panel.
//
// A change is sent the moment it is made, which means a change can still be in
// flight — or waiting behind one, or failed and worth retrying — when the panel
// that made it is closed. If the saver died with the component, closing Settings
// would be the one reliable way to lose a setting: the work would be cancelled,
// the failure would have nowhere to appear, and reopening would fetch the old
// server value straight over the edit. So the two resources are owned by this
// module for the life of the page, and the panel is a view onto them.
//
// This is not a store for the application. It is two savers and the little that
// belongs with them: the revision each one is replacing, the value still owed to
// the server, and what the server said when it refused.

export type Kind = 'config' | 'secrets';
export type ConfigValue = api.AmConfig;
export type NotesValue = Record<string, string>;

export type SettingsSlot = {
  /** The revision we believe is committed — the base the next save replaces. */
  rev: string | null;
  /** What the server said it is holding, when it refused ours. */
  conflict: { rev: string | null; value: unknown; guard: { problem: string | null; enforcing: boolean } | null } | null;
  /** The generated environment skill, which is a separate outcome from saving. */
  derived: api.DerivedStatus | null;
  /** Why the saved file could not be read at all. */
  readError: string | null;
  /** The derived update has been pending long enough to be worth saying so. */
  derivedSlow: boolean;
  /** Config only: why the resource guard settings are not in force, and whether the guard still enforces. Taken from every read and every save answer. */
  guard: { problem: string | null; enforcing: boolean };
  /** Config only: the page's guard values are the placeholders it read, unedited, so its saves leave `resourceGuard` out. */
  guardPlaceholder: boolean;
  /** The last save was refused as invalid (HTTP 400): sending the same value again cannot succeed. */
  rejected: boolean;
};
type GuardState = { resourceGuardProblem?: string | null; resourceGuardEnforcing?: boolean };
const guardOf = (r: GuardState) => ({ problem: r.resourceGuardProblem ?? null, enforcing: r.resourceGuardEnforcing ?? false });
// The server answers a problem it does not enforce through with defaults and the guard off, not the stored values.
const isPlaceholder = (g: { problem: string | null; enforcing: boolean }) => g.problem !== null && !g.enforcing;
// A page that only read such placeholders must not store them: a file corrected by hand since would be overwritten,
// with the guard off. The server keeps the stored value when the key is absent.
// The guard values of the server answer the page's form started from, as JSON: the last read
// noted while nothing was owed, or what "Use theirs" adopted.
let shownGuard: string | undefined;
const guardText = (holder: unknown) => JSON.stringify((holder as { resourceGuard?: unknown } | null)?.resourceGuard);
const markPlaceholder = (slot: SettingsSlot, shown: unknown) => {
  slot.guardPlaceholder = isPlaceholder(slot.guard);
  shownGuard = guardText(shown);
};
// A value to send that differs from the placeholders read: the operator edited the guard. Until a read or
// "Use theirs" shows placeholders again, the guard is theirs and is sent. An edit undone before a
// save carried it (merged behind a save in flight) is not seen.
const withoutUneditedGuard = (value: ConfigValue): ConfigValue => {
  if (!slots.config.guardPlaceholder || guardText(value) !== shownGuard) { slots.config.guardPlaceholder = false; return value; }
  const { resourceGuard: _placeholder, ...rest } = value as ConfigValue & { resourceGuard?: unknown };
  return rest as ConfigValue;
};

const KINDS: Kind[] = ['config', 'secrets'];
const blankSlot = (): SettingsSlot => ({ rev: null, conflict: null, derived: null, readError: null, derivedSlow: false, guard: guardOf({}), guardPlaceholder: false, rejected: false });
const slots: Record<Kind, SettingsSlot> = {
  config: blankSlot(),
  secrets: blankSlot(),
};

const listeners = new Set<() => void>();
const announce = () => listeners.forEach((fn) => fn());
export const subscribeSettings = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const settingsSlot = (kind: Kind) => slots[kind];

// A settings write is small. Fifteen seconds is not a network being slow, it is
// a request that is not coming back, and the slot has to be given up so the next
// edit is not trapped behind it.
const TIMEOUT_MS = 15_000;

// Compare only the fields that are actually stored: a response carries derived
// status, the default Space and a revision, none of which are the value.
type Stored = (Partial<ConfigValue> & { agentPermissions?: unknown; resourceGuard?: Record<string, unknown> }) | null | undefined;
// Key order is not content, at any level: a form adds a key at the end, the server stores its own order.
// Only plain objects are sorted: a list keeps its order and stays a list.
const sortedJson = (v: unknown) => JSON.stringify(v, (_k, x) => (x?.constructor == Object ? Object.fromEntries(Object.entries(x).sort()) : x));
const configShape = (value: unknown, idleStop: boolean, guardKeys?: string[]) => {
  const c = value as Stored;
  return sortedJson([c?.artifacts, c?.jobs, c?.archive, c?.revive, c?.agentPermissions, idleStop && c?.idleStop?.after, guardKeys?.map((k) => c?.resourceGuard?.[k])]);
};
/**
 * True when the stored config `read` holds what `sent` asked for. The guard counts only when it was
 * sent, and by the keys that were sent (the server adds its own); placeholders are never the guard sent.
 * idleStop counts only when both have it: a server keeps its stored time on a save without it, and an
 * older server has none.
 */
export const configLanded = (sent: unknown, read: GuardState, guardSent: boolean): boolean => {
  const keys = guardSent ? Object.keys((sent as Stored)?.resourceGuard || {}) : undefined;
  const idleStop = !!(sent as Stored)?.idleStop && !!(read as Stored)?.idleStop;
  return configShape(read, idleStop, keys) === configShape(sent, idleStop, keys) && !(guardSent && isPlaceholder(guardOf(read)));
};
const notesShape = (value: unknown) => sortedJson(value || {});

// What every read tells the slot, whoever asked for it.
function takeRead(slot: SettingsSlot, read: GuardState & { readError?: string | null; derived?: api.DerivedStatus }) {
  slot.derived = read.derived ?? slot.derived;
  slot.readError = read.readError ?? null;
  slot.guard = guardOf(read);
  if (slot.conflict) slot.conflict.guard = null; // older than this read
}

/**
 * What the server holds, after our own answer went missing.
 *
 * The revision is the dangerous part. Adopting it before knowing whose version
 * it belongs to turns "somebody else wrote while we were waiting" into "here is
 * a fresh base for our old value" — and the retry then replaces their change
 * with ours and reports it saved. So the read-back decides first:
 *
 *  - same value as we sent → it was ours; it landed, and the revision is ours to take;
 *  - different value, revision unchanged → nothing was committed; send it again
 *    against the base we already hold;
 *  - different value, revision moved → someone else is there. That is a
 *    conflict, and replacing it is the operator's call, not a recovery step.
 */
async function reconcileWith<R extends GuardState & { rev?: string | null; readError?: string | null; derived?: api.DerivedStatus }>(
  kind: Kind,
  read: () => Promise<R>,
  landed: (current: R) => boolean,
  valueOf: (r: R) => unknown,
): Promise<Reconciled<R>> {
  const slot = slots[kind];
  const current = await read();
  takeRead(slot, current);
  if (landed(current)) {
    slot.rev = current.rev ?? null;
    announce();
    return { outcome: 'committed', result: current };
  }
  if ((current.rev ?? null) === slot.rev) {
    announce();
    return { outcome: 'lost' };
  }
  return {
    outcome: 'conflict',
    error: new api.SettingsConflict(
      'changed somewhere else while this save was unanswered',
      'stale', current.rev ?? null, valueOf(current),
    ),
  };
}

function noteCommit(kind: Kind, res: GuardState & { rev?: string | null; derived?: api.DerivedStatus }) {
  const slot = slots[kind];
  Object.assign(slot, { rev: res.rev ?? null, derived: res.derived ?? slot.derived, conflict: null, readError: null, rejected: false, guard: guardOf(res) });
  if (slot.derived?.pending) followDerived();
}

// A save answers before the work it sets off has finished, so the answer can
// only say "started". Without this the panel keeps a tick over a derived update
// that failed afterwards — and the only other way to find out would be to send
// the settings again, which is not a status check.
let derivedWatch: ReturnType<typeof setTimeout> | null = null;
let derivedTries = 0;
function followDerived() {
  if (derivedWatch) return;
  derivedTries = 0;
  const look = () => {
    derivedWatch = null;
    api.getDerivedStatus().then((report) => {
      const slow = report.pending && derivedTries >= 2;
      for (const kind of KINDS) {
        slots[kind].derived = report;
        slots[kind].derivedSlow = slow;
      }
      announce();
      // Bounded: a pass that never settles stops being asked about rather than
      // being polled forever.
      if (report.pending && ++derivedTries < 12) derivedWatch = setTimeout(look, 500);
    }).catch(() => { /* the panel keeps what it last knew */ });
  };
  derivedWatch = setTimeout(look, 150);
}
function noteFailure(kind: Kind, err: Error) {
  const slot = slots[kind];
  slot.rejected = err instanceof api.SettingsRejected;
  if (err instanceof api.SettingsConflict) {
    slot.conflict = { rev: err.rev, value: err.value, guard: err.guard };
    // 'unreadable' is not a race, it is a damaged file: there is no revision to
    // move to, and nothing may be written over it until a human looks.
    if (err.code === 'unreadable') slot.readError = err.message;
  }
  announce();
}

export const configSaver: SaverHandle<ConfigValue, api.AmConfig> = createSaver<ConfigValue, api.AmConfig>({
  send: (value) => api.saveConfig(withoutUneditedGuard(value), slots.config.rev),
  onCommit: (_v, res) => { noteCommit('config', res); announce(); },
  onFail: (err) => noteFailure('config', err),
  timeoutMs: TIMEOUT_MS,
  // A lost answer may have committed. Ask what is stored before sending
  // anything again: retrying blind either repeats a write that already landed or
  // walks over whatever replaced it.
  reconcile: (value) => reconcileWith('config', api.getConfig, (c) => configLanded(value, c, !slots.config.guardPlaceholder), (c) => c),
});

export const secretsSaver: SaverHandle<NotesValue, api.SecretsData> = createSaver<NotesValue, api.SecretsData>({
  send: (notes) => api.saveSecrets(notes, slots.secrets.rev),
  onCommit: (_v, res) => { noteCommit('secrets', res); announce(); },
  onFail: (err) => noteFailure('secrets', err),
  timeoutMs: TIMEOUT_MS,
  reconcile: (notes) => reconcileWith('secrets', api.getSecrets, (d) => notesShape(d.notes) === notesShape(notes), (d) => d.notes),
});

export const saverFor = (kind: Kind) => (kind === 'config' ? configSaver : secretsSaver) as SaverHandle<unknown, unknown>;

/**
 * What a read told us. The revision is only adopted when nothing of ours is
 * still owed — otherwise a background read would hand a pending write the
 * revision of somebody else's change, and the precondition it exists to trip
 * would sail through.
 */
export function noteServerRead(kind: Kind, read: GuardState & { rev?: string | null; readError?: string | null; derived?: api.DerivedStatus }) {
  const slot = slots[kind];
  takeRead(slot, read);
  if (!saverFor(kind).pending()) {
    slot.rev = read.rev ?? null;
    slot.conflict = null;
    if (kind === 'config') markPlaceholder(slot, read); // the page shows this read's values
  }
  announce();
}

/** The value still owed to the server, which a reopened panel must show. */
export const pendingSettings = (kind: Kind) => saverFor(kind).pending();

/** Send the local value again over what the server turned out to hold. */
export function overwriteSettings(kind: Kind) {
  const slot = slots[kind];
  const value = saverFor(kind).pending();
  if (!value || !slot.conflict) return Promise.resolve(false);
  // Deliberate, and only from a button: the revision moves to the one the server
  // reported, so the next attempt is a replacement of what is really there.
  slot.rev = slot.conflict.rev;
  slot.conflict = null;
  announce();
  return saverFor(kind).request(value);
}

/** Give up the local value and take what the server has. */
export function adoptServerSettings(kind: Kind) {
  const slot = slots[kind];
  const taken = slot.conflict;
  saverFor(kind).reset();
  if (taken) {
    slot.rev = taken.rev;
    slot.conflict = null;
    if (taken.guard) slot.guard = taken.guard;
    if (kind === 'config' && taken.value) markPlaceholder(slot, taken.value); // the page now shows the server's values; without a value its form stays
  }
  announce();
  return taken ? taken.value : null;
}

export const anySettingsFailing = () => KINDS
  .filter((k) => saverFor(k).state().status === 'error');
export const anySettingsOutstanding = () => KINDS
  .some((k) => saverFor(k).state().outstanding);

// Both savers push their state through the same subscription, so one indicator
// can watch the pair.
configSaver.subscribe(announce);
secretsSaver.subscribe(announce);

// A reload while a change is still owed to the server would take it with it. The
// browser only allows a prompt — it cannot be told to wait for the write, and
// nothing here pretends otherwise.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (!anySettingsOutstanding()) return;
    e.preventDefault();
    e.returnValue = '';
  });
}

export type { SaverState };
