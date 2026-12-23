import { useState, type ReactNode } from 'react';
import type { ResourceGuardSettings as Settings } from '../api';
import { draftOf, parseDraft, type ResourceGuardDraft, type TextField } from '../resourceGuardSettings';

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
export default function ResourceGuardSettings(props: Props) {
  // A new stored value (a reload, "take theirs") rebuilds the draft from it.
  return <Form key={JSON.stringify(props.value)} {...props} />;
}

type Props = { value: Settings; onChange: (v: Settings) => void; flag: ReactNode };

function Form({ value, onChange, flag }: Props) {
  const [draft, setDraft] = useState<ResourceGuardDraft>(() => draftOf(value));
  const [bad, setBad] = useState<{ field: TextField; error: string } | null>(null);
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
        panes at the next sample. A Claude pane started before the guard was installed counts subagents only after a relaunch.
      </div>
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
