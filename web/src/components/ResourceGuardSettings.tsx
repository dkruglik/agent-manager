import { useState, type ReactNode } from 'react';
import type { ResourceGuardSettings as Settings } from '../api';
import { draftOf, parseDraft, type ResourceGuardDraft } from '../resourceGuardSettings';

type Field = { key: Exclude<keyof ResourceGuardDraft, 'enabled'>; label: string; help: string };
const FIELDS: Field[] = [
  { key: 'maxLiveSubagents', label: 'Live subagents per session', help: 'A spawn over this count is refused. 1 to 32.' },
  { key: 'memorySoftBytes', label: 'Soft memory limit (GiB)', help: 'A pane over it is marked and you are notified. At least 0.25.' },
  { key: 'memoryHardBytes', label: 'Hard memory limit (GiB)', help: 'A pane over it has its heaviest subprocess, then the pane, stopped. Above the soft limit.' },
  { key: 'memoryTotalBytes', label: 'Total memory limit (GiB)', help: 'Across all panes: new spawns are refused. At least the hard limit.' },
  { key: 'sampleIntervalSecs', label: 'Sample every (seconds)', help: '2 to 30.' },
  { key: 'staleSlotSecs', label: 'Forget a silent subagent after (seconds)', help: '900 to 86400.' },
];

/** Settings → Resource guard. Saves through the page's config save; the server's refusal shows beside the title. */
export default function ResourceGuardSettings({ value, onChange, flag }: {
  value: Settings; onChange: (v: Settings) => void; flag: ReactNode;
}) {
  const [draft, setDraft] = useState<ResourceGuardDraft>(() => draftOf(value));
  const [error, setError] = useState<string | null>(null);
  const edit = (next: ResourceGuardDraft) => {
    setDraft(next);
    const parsed = parseDraft(next, value);
    setError(parsed.error ?? null);
    if (parsed.value) onChange(parsed.value);
  };
  return (
    <>
      <h3>Resource guard{flag}</h3>
      <div className="s-help">
        Caps the live subagents of a session and the memory of each pane. Over a limit AM refuses the spawn or stops the
        heaviest process; a shell pane is only marked. A running pane is guarded from its next launch.
      </div>
      <div className="setting-row">
        <div>
          <label className="s-label" htmlFor="rg-enabled">Guard enabled</label>
          <div className="s-help">Off: nothing is stopped or refused; counts and memory are still shown.</div>
        </div>
        <span className="cfg-ctl">
          <input id="rg-enabled" type="checkbox" checked={draft.enabled} onChange={(e) => edit({ ...draft, enabled: e.target.checked })} />
        </span>
      </div>
      {FIELDS.map((f) => (
        <div className="setting-row" key={f.key}>
          <div>
            <label className="s-label" htmlFor={`rg-${f.key}`}>{f.label}</label>
            <div className="s-help" id={`rg-${f.key}-help`}>{f.help}</div>
          </div>
          <span className="cfg-ctl">
            <input
              id={`rg-${f.key}`} className="cfg-input mono" inputMode="decimal" autoComplete="off"
              value={draft[f.key]} aria-describedby={`rg-${f.key}-help${error?.startsWith(f.key) ? ' rg-error' : ''}`}
              aria-invalid={!!error?.startsWith(f.key)}
              onChange={(e) => edit({ ...draft, [f.key]: e.target.value })}
            />
          </span>
        </div>
      ))}
      <div id="rg-error" className="s-help cfg-bad-note" role="status">{error}</div>
    </>
  );
}
