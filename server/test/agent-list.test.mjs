// Session and group lookup by name is case-insensitive.
//
// `GET /api/agents?group=hunter` must find a group the operator named "Hunter",
// `POST /api/agents group=hunter` must land in it, and a cron pointing at
// "Reviewer" must reuse the existing "reviewer" session instead of spawning a
// second one. Every name comparison goes through normalizeName() (trim,
// case-fold, NFC) on both the query and the stored side.
// Run with: node test/agent-list.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { filterAgentsByGroup, findByName, normalizeName, sameName } from '../src/agent-list.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-list-'));
process.env.DATA_DIR = path.join(TMP, 'data');
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
const groups = await import('../src/groups.js');
groups.init();
const { agentResources, resourceGuardTotal, createCodexTotalCache } = await import('../src/agent-resources.js');

let pass = 0, fail = 0;
const check = (name, got, want) => {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n          got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`}`);
};
const ids = (rows) => rows.map((r) => r.id).join(',');

console.log('\nnormalizeName folds the things people type differently');
check('case', normalizeName('Hunter'), 'hunter');
check('outer whitespace', normalizeName('  Hunter '), 'hunter');
check('unicode case', normalizeName('ÉQUIPE'), 'équipe');
// A genuinely decomposed literal (E + combining acute), not two composed copies.
check('NFC vs NFD', normalizeName('E\u0301quipe'), normalizeName('\u00c9quipe'));
check('null is empty', normalizeName(null), '');
check('sameName never matches two blanks', sameName('  ', ''), false);
check('sameName ignores case', sameName('Hunter', 'HUNTER'), true);

const rows = [
  { id: 'a', name: 'Alpha', group: 'Hunter' },
  { id: 'b', name: 'Beta', group: 'hunter' },
  { id: 'c', name: 'Gamma', group: 'Co-write' },
  { id: 'd', name: 'Delta', group: null },
  { id: 'e', name: 'Épsilon', group: 'Équipe' },
];

console.log('\nroster group filter (GET /api/agents?group=)');
check('exact name still works', ids(filterAgentsByGroup(rows, 'Hunter')), 'a,b');
check('lower-case query finds the mixed-case group', ids(filterAgentsByGroup(rows, 'hunter')), 'a,b');
check('upper-case query too', ids(filterAgentsByGroup(rows, 'HUNTER')), 'a,b');
check('padded query is trimmed', ids(filterAgentsByGroup(rows, ' co-WRITE ')), 'c');
check('accented group, decomposed query', ids(filterAgentsByGroup(rows, 'e\u0301quipe')), 'e');
check('unknown group is empty, not everything', ids(filterAgentsByGroup(rows, 'nope')), '');
check('no filter returns all', filterAgentsByGroup(rows, null).length, rows.length);
check('blank filter returns all', filterAgentsByGroup(rows, '  ').length, rows.length);
check('ungrouped rows never match a filter', ids(filterAgentsByGroup(rows, 'null')), '');

console.log('\nsession lookup by name (cron reuse)');
const sessions = [
  { id: 's1', name: 'Reviewer' },
  { id: 's2', name: 'daily digest' },
  { id: 's3', name: 'reviewer' },
];
check('exact match', findByName(sessions, 'Reviewer')?.id, 's1');
check('case-insensitive unique match', findByName([sessions[0]], 'REVIEWER')?.id, 's1');
check('exact match wins when two names collide by case', findByName(sessions, 'reviewer')?.id, 's3');
assert.throws(() => findByName(sessions, 'REVIEWER'), /ambiguous name/);
assert.throws(() => findByName([{ name: 'same' }, { name: 'same' }], 'same'), /ambiguous name/);
check('trimmed and folded', findByName(sessions, '  Daily Digest ')?.id, 's2');
check('unknown name is null', findByName(sessions, 'nobody'), null);
check('empty name never matches', findByName([{ id: 'x', name: '' }, ...sessions], ''), null);
check('undefined name is null, not a crash', findByName(sessions, undefined), null);
check('sessions without a name are skipped', findByName([{ id: 'n' }, ...sessions], 'reviewer')?.id, 's3');

console.log('\nspawn target group by name (POST /api/agents group=)');
const hunter = groups.create('Hunter');
const equipe = groups.create('Équipe');
check('exact', groups.resolveSpawnGroup('Hunter', 'x').groupId, hunter.id);
check('lower-case', groups.resolveSpawnGroup('hunter', 'x').groupId, hunter.id);
check('upper-case padded', groups.resolveSpawnGroup(' HUNTER ', 'x').groupId, hunter.id);
check('decomposed accent', groups.resolveSpawnGroup('équipe', 'x').groupId, equipe.id);
check('NONE still means ungrouped', groups.resolveSpawnGroup('NONE', 'x').groupId, null);
check('unknown is still an error', typeof groups.resolveSpawnGroup('nope', 'x').error, 'string');
const otherHunter = groups.create('hunter');
check('exact group still wins', groups.resolveSpawnGroup('hunter', 'x').groupId, otherHunter.id);
check('ambiguous group is an error', groups.resolveSpawnGroup('HUNTER', 'x').error.includes('ambiguous'), true);

console.log('\nresources on the agent DTO (REQ-14)');
const SOFT = 1610612736, HARD = 2684354560;
const settings = { maxLiveSubagents: 3, memorySoftBytes: SOFT, memoryHardBytes: HARD, memoryTotalBytes: 4831838208 };
const GIB = 1024 ** 3;
const sample = { rssBytes: 2 * GIB, peakBytes: 3 * GIB, state: 'over-soft', sampledAt: Date.UTC(2026, 11, 23, 10, 0, 0), failed: false };
const ports = (over = {}) => ({
  readMemory: () => sample,
  readSpawn: () => ({ alive: 2, total: 5, limit: 3, unguardedAllows: 0, pending: [], live: [] }),
  settingsOf: () => settings,
  codexTotal: async () => null,
  ...over,
});
console.log('  scenario: a Claude agent reports subagents alive, total, limit and unguarded allows, and memory now and at peak');
const claude = await agentResources({ id: 'c', cli: 'claude' }, ports());
check('claude subagents', JSON.stringify(claude.subagents), JSON.stringify({ alive: 2, total: 5, limit: 3, unguardedAllows: 0 }));
check('claude memory', JSON.stringify(claude.memory),
  JSON.stringify({ rssBytes: 2 * GIB, peakBytes: 3 * GIB, softBytes: SOFT, hardBytes: HARD, state: 'over-soft', sampledAt: '2026-12-23T10:00:00.000Z', stale: false }));
check('peak is at least rss', claude.memory.peakBytes >= claude.memory.rssBytes, true);
console.log('  scenario: a Claude pane launched without the spawn-guard hook reports no subagent values; one with no running pane keeps the counter');
const unguarded = await agentResources({ id: 'c', cli: 'claude' }, ports({ spawnInstalled: () => false }));
check('hook missing: subagents all null', JSON.stringify(unguarded.subagents), JSON.stringify({ alive: null, total: null, limit: null, unguardedAllows: null }));
check('hook missing: memory still reported', unguarded.memory !== null, true);
const notRunning = await agentResources({ id: 'c', cli: 'claude' }, ports({ spawnInstalled: () => null }));
check('no running pane: the counter values', notRunning.subagents.alive, 2);
console.log('  scenario: a Cursor pane reports alive and total as null and still reports memory');
const cursor = await agentResources({ id: 'u', cli: 'cursor' }, ports());
check('cursor alive null', cursor.subagents.alive, null);
check('cursor total null', cursor.subagents.total, null);
check('cursor still reports memory', cursor.memory.rssBytes, 2 * GIB);
console.log('  scenario: a Codex pane reports alive as null and total from its subagent roster');
const codex = await agentResources({ id: 'x', cli: 'codex' }, ports({ codexTotal: async () => 3 }));
check('codex alive null', codex.subagents.alive, null);
check('codex total from roster', codex.subagents.total, 3);
console.log('  scenario: a session with no local PTY reports memory as null, and so does a pane not sampled yet');
const remote = await agentResources({ id: 'r', cli: 'remote' }, ports({ readMemory: () => null }));
check('no local PTY: memory null', remote.memory, null);
const fresh = await agentResources({ id: 'f', cli: 'claude' }, ports({ readMemory: () => ({ ...sample, sampledAt: null }) }));
check('not sampled yet: memory null', fresh.memory, null);
console.log('  scenario: a failed sample is marked stale; a raised limit changes the state shown');
const failedSample = await agentResources({ id: 'c', cli: 'claude' }, ports({ readMemory: () => ({ ...sample, failed: true }) }));
check('failed sample: stale true', failedSample.memory.stale, true);
check('good sample: stale false', claude.memory.stale, false);
const raised = await agentResources({ id: 'c', cli: 'claude' }, ports({ settingsOf: () => ({ ...settings, memorySoftBytes: 3 * GIB, memoryHardBytes: 4 * GIB }) }));
check('state follows the limits of this request', raised.memory.state, 'ok');
console.log('  scenario: a Vibe pane reports all four subagent values as null (no hook yet)');
const vibe = await agentResources({ id: 'v', cli: 'vibe' }, ports());
check('vibe subagents all null', JSON.stringify(vibe.subagents), JSON.stringify({ alive: null, total: null, limit: null, unguardedAllows: null }));
console.log('  scenario: the Codex total is cached for 60 s and skipped for a session with no running host');
let clock = 1000, reads = 0;
const cache = createCodexTotalCache({ roster: async () => { reads++; return { agents: [{}, {}] }; }, now: () => clock, log: () => {} });
const sx = { id: 'x', cli: 'codex' };
check('first read counts', await cache(sx, true), 2);
clock += 59000;
check('within 60 s: cached', await cache(sx, true), 2);
check('within 60 s: one roster read', reads, 1);
clock += 2000;
await cache(sx, true);
check('after 60 s: read again', reads, 2);
check('no running host: no read, last value kept', await cache(sx, false), 2);
check('no running host: still two reads', reads, 2);
check('no running host and never read: null', await cache({ id: 'y', cli: 'codex' }, false), null);
const failing = createCodexTotalCache({ roster: async () => { throw new Error('boom'); }, now: () => clock, log: () => { reads += 100; } });
check('roster error: null', await failing({ id: 'z', cli: 'codex' }, true), null);
await failing({ id: 'z', cli: 'codex' }, true);
check('roster error logged once per session', reads, 102);
console.log('  scenario: the list reports the total across panes and its state');
const list = resourceGuardTotal({ rssBytes: 4000, state: 'over-total' }, settings);
check('list total', JSON.stringify(list), JSON.stringify({ totalRssBytes: 4000, totalBytes: 4831838208, state: 'over-total' }));

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
