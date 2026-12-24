import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ResourceGuardSettings as Settings } from '../api';
import { draftOf, parseDraft, resyncState, type ResourceGuardDraft, type TextField } from '../resourceGuardSettings';

type Field = { key: TextField; label: string; help: string };
const FIELDS: Field[] = [
  { key: 'maxLiveSubagents', label: 'Live subagents per session', help: 'A spawn over this count is refused. 1 to 32.' },
  { key: 'memorySoftBytes', label: 'Soft memory limit (GiB)', help: 'A pane over it is marked and you are notified. At least 0.25.' },
  { key: 'memoryHardBytes', label: 'Hard memory limit (GiB)', help: 'A pane over it has its heaviest process cut back, then the pane stopped. Above the soft limit.' },
  { key: 'memoryTotalBytes', label: 'Total memory limit (GiB)', help: 'Across all panes: new spawns are refused, and the heaviest agent pane over its soft limit is cut back, then stopped. At least the hard limit.' },
  { key: 'sampleIntervalSecs', label: 'Sample every (seconds)', help: '2 to 30.' },
  { key: 'staleSlotSecs', label: 'Forget a silent subagent after (seconds)', help: '900 to 86400.' },
];

/** Settings → General → Resource guard. Saves through the page's config save; the server's refusal shows beside the title. */
type Props = { value: Settings; onChange: (v: Settings) => void; flag: ReactNode; problem?: string | null; enforcing?: boolean };

export default function ResourceGuardSettings({ value, onChange: save, flag, problem, enforcing }: Props) {
  const [draft, setDraft] = useState<ResourceGuardDraft>(() => draftOf(value));
  const [bad, setBad] = useState<{ field: TextField; error: string } | null>(null);
  // The inputs are never remounted: a remount on the form's own save would drop focus. A value
  // the form did not commit itself (a reload, "take theirs") rebuilds the draft; its own does not.
  const committed = useRef<Settings | null>(null);
  const onChange = (v: Settings) => { committed.current = v; save(v); };
  useEffect(() => {
    const next = resyncState(draft, value, committed.current);
    committed.current = next.committed;
    if (next.draft !== draft) { setDraft(next.draft); setBad(null); }
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  // A field is saved when it loses focus, not on every keystroke.
  const commit = (field: TextField) => {
    const parsed = parseDraft(draft, value, field);
    if ('error' in parsed) setBad({ field, error: parsed.error });
    else { setBad(null); if (parsed.value[field] !== value[field]) onChange(parsed.value); }
  };
  return (
    <>
      <h3>Resource guard{flag}</h3>
      <div className="s-help">
        Caps the live subagents of a session and the memory of each pane. Over a limit AM refuses the spawn or stops the
        heaviest process. Memory limits stop only Claude, Codex, Cursor and Vibe; other agent CLIs and shell panes are
        sampled and marked, never stopped. Only Claude's subagents are counted and denied. Changes apply to running
        panes at the next sample. A Claude pane shows "subagents not counted" when the spawn hook is not installed (see
        the server log; fix the cause and restart Agent Manager) or when jq or curl is missing on the server's PATH
        (install it and relaunch the pane). A login profile that changes PATH inside the pane is not seen.
      </div>
      {problem && (
        <div className="s-help cfg-bad-note" role="status">
          {problem}{' '}
          {enforcing ? 'The guard keeps its last good settings until this is fixed.' : 'The guard only measures until this is fixed. The values below are the defaults, not the stored ones. Ticking "Guard enabled" stores these defaults and applies them to running panes at the next sample; then set your limits. If your limits are higher than the defaults, correct resourceGuard in am-config.json by hand instead; it is read again within 30 seconds. Then reload this page before you save anything.'}
        </div>
      )}
      <div className="setting-row">
        <div>
          <label className="s-label" htmlFor="rg-enabled">Guard enabled</label>
          <div className="s-help">Off: nothing is signalled, stopped or denied; counts, memory and notifications continue. A pane stop already under way is completed.</div>
        </div>
        <span className="cfg-ctl">
          <input id="rg-enabled" type="checkbox" checked={draft.enabled} onChange={(e) => {
            setDraft({ ...draft, enabled: e.target.checked });
            onChange({ ...value, enabled: e.target.checked });
          }} />
        </span>
      </div>
      {FIELDS.map((f) => {
        const mine = bad?.field === f.key;
        return (
          <div className="setting-row" key={f.key}>
            <div>
              <label className="s-label" htmlFor={`rg-${f.key}`}>{f.label}</label>
              <div className="s-help" id={`rg-${f.key}-help`}>{f.help}</div>
            </div>
            <span className="cfg-ctl">
              <input
                id={`rg-${f.key}`} className="cfg-input mono" inputMode="decimal" autoComplete="off"
                value={draft[f.key]} aria-describedby={`rg-${f.key}-help${mine ? ' rg-error' : ''}`}
                aria-invalid={mine}
                onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                onBlur={() => commit(f.key)}
                onKeyDown={(e) => { if (e.key === 'Enter') commit(f.key); }}
              />
            </span>
          </div>
        );
      })}
      <div id="rg-error" className="s-help cfg-bad-note" role="status">{bad?.error}</div>
    </>
  );
}
