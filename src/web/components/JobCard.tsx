import { useEffect, useRef, useState } from 'react';
import type { JobPart } from '../../shared/types';
import { ApiError, api } from '../api';
import { useT } from '../i18n';
import { jobDuration, jobElapsed, jobTone, metricRows, tailLines } from '../jobs';
import { ClockIcon } from './icons';
import '../handoffs.css';

/**
 * A background job a member started (`job_start`): its command, where it runs, how long it has run,
 * its output so far (folded while it runs), and once it ended, how and with what metrics, and whether
 * the member was woken. Stop ends it while it runs.
 */
export function JobCard({ part, convId, agentName }: { part: JobPart; convId: string; agentName: string }) {
  const t = useT();
  const j = t.job;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = part.status === 'running';
  // The time it has run goes on while nothing else on the card changes: drawn again each second, from the clock.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const now = Date.now();
  const live = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    const el = live.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [part.tail]);
  // A click that lands just after it ended finds nothing to stop (409): the card shows how it ended, no error.
  const stop = async () => {
    setBusy(true);
    setError('');
    try {
      await api.stopJob(convId, part.id);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 409)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const tone = jobTone(part);
  const elapsed = jobDuration(jobElapsed(part, Math.max(now, part.startedAt)));
  const metrics = metricRows(part.metrics);
  return (
    <section className="outbox-card handoff-card job-card" id={`job-${part.id}`} aria-label={j.label(agentName)}>
      <header className="approval-head">
        <span className="approval-icon" aria-hidden>
          <ClockIcon size={16} />
        </span>
        <strong>{j.title(part.name)}</strong>
        <span className="approval-waiting">{j.status[part.status]}</span>
      </header>
      <dl className="outbox-fields">
        <div>
          <dt>{j.command}</dt>
          <dd>
            <code className="handoff-run">{part.command}</code>
          </dd>
        </div>
        <div>
          <dt>{j.where}</dt>
          <dd>{part.sandboxed ? j.sandboxed(part.cwd) : j.unsandboxed(part.cwd)}</dd>
        </div>
        <div>
          <dt>{j.results}</dt>
          <dd>
            <code>{part.outDir}</code>
          </dd>
        </div>
      </dl>
      <div className={`handoff-run-result handoff-${tone}`} role="status">
        <div>
          <strong>{j.status[part.status]}</strong>
          <span className="muted small">
            {' · '}
            {running ? j.runningFor(elapsed) : j.took(elapsed)}
            {' · '}
            {j.limit(part.timeoutMin)}
            {!running && part.exitCode !== undefined && ` · ${j.exitCode(part.exitCode)}`}
          </span>
        </div>
        {part.reason && <p className="small">{part.reason}</p>}
        {metrics.length > 0 && (
          <dl className="outbox-fields job-metrics" aria-label={j.metrics}>
            {metrics.map((m) => (
              <div key={m.key}>
                <dt>{m.key}</dt>
                <dd>{m.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {/* While it runs, what it printed so far: folded, opened by the user, and kept at its end as it grows. */}
        {running ? (
          <details
            className="handoff-live-log"
            aria-live="off"
            onToggle={(e) => {
              const el = live.current;
              if ((e.currentTarget as HTMLDetailsElement).open && el) {
                atEnd.current = true;
                el.scrollTop = el.scrollHeight;
              }
            }}
          >
            <summary className="small">{j.liveLog(tailLines(part.tail))}</summary>
            <pre
              ref={live}
              className="outbox-body"
              tabIndex={0}
              onScroll={(e) => {
                const el = e.currentTarget;
                atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
              }}
            >
              {part.tail || j.noOutput}
            </pre>
          </details>
        ) : (
          part.tail && (
            <details className="handoff-live-log">
              <summary className="small">{j.output}</summary>
              <pre className="outbox-body" tabIndex={0}>
                {part.tail}
              </pre>
            </details>
          )
        )}
        {!running && (
          <p className="muted small">
            {j.log}: <code>{part.logFile}</code>
          </p>
        )}
        {!running && part.woke && <p className="muted small">{part.woke === 'woke' ? j.woke.woke(agentName) : j.woke[part.woke]}</p>}
      </div>
      {error && <p className="error-line">{error}</p>}
      {running && (
        <div className="approval-actions">
          <button type="button" className="ghost small-button" disabled={busy} onClick={() => void stop()}>
            {j.stop}
          </button>
        </div>
      )}
    </section>
  );
}
