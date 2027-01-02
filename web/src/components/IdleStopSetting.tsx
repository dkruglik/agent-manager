import type { AmConfig, IdleStopAfter } from '../api';

// A Record, so a time added to IdleStopAfter does not compile without a label here.
const LABELS: Record<IdleStopAfter, string> = { never: 'never', '6h': '6 h', '24h': '24 h', '72h': '72 h' };
const CHOICES = Object.entries(LABELS) as [IdleStopAfter, string][];

// Settings -> "Stop idle agents". A server that sends no idleStop, or a time this
// page does not know, reads as never, as the server's own normalizer does.
export default function IdleStopSetting({ value, onChange }: { value: AmConfig['idleStop']; onChange: (next: { after: IdleStopAfter }) => void }) {
  const after = CHOICES.find(([a]) => a === value?.after)?.[0] ?? 'never';
  return (
    <div className="setting-row">
      <div>
        <div className="s-label">Stop idle agents</div>
        <div className="s-help" id="idle-stop-help">
          Stops the process of an agent that has been waiting with nothing to do for this long. Its conversation resumes on its next prompt.
          An agent keeps running while it has work in progress, is pinned (itself or its group), is open in a browser tab (even a hidden one),
          has unsent text on its input line or has a background process. An agent whose conversation cannot be resumed is never stopped.
          Stopping also ends a timer or wake-up that the CLI keeps inside itself, so it never fires.
        </div>
      </div>
      <span className="cfg-ctl">
        <div className="seg cfg-seg" role="group" aria-label="Stop idle agents" aria-describedby="idle-stop-help">
          {CHOICES.map(([a, label]) => (
            <button type="button" key={a} className={after === a ? 'on' : ''} aria-pressed={after === a} onClick={() => onChange({ after: a })}>{label}</button>
          ))}
        </div>
      </span>
    </div>
  );
}
