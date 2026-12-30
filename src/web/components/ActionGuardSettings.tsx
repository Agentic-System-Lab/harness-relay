import { useCallback, useEffect, useState } from 'react';
import type { ActionGuardRule, ActionGuardTier, OpsAuditEntry } from '../../shared/types';
import { COMMON_GUARD_PRESETS } from '../../shared/workspaceOps';
import { api } from '../api';
import { useT } from '../i18n';
import { relativeTime } from '../util';
import { LibraryCategory } from './ToolsSettings';

/**
 * Settings → Tools → Tool library → Action Guard (`#/settings/tools/guard`):
 * Universal policy layer ensuring high-risk tools/commands (e.g. refunds, deploys, bulk sends)
 * always require explicit human approval even when "Approve for me" is active, plus a recent audit log.
 */
export function ActionGuardSection() {
  const t = useT();
  const g = t.workspaceOps.guard;
  const [rules, setRules] = useState<ActionGuardRule[]>([]);
  const [audit, setAudit] = useState<OpsAuditEntry[]>([]);
  const [auditOpen, setAuditOpen] = useState(false);
  const [pattern, setPattern] = useState('');
  const [label, setLabel] = useState('');
  const [reason, setReason] = useState('');
  const [tier, setTier] = useState<ActionGuardTier>('send');
  const [busy, setBusy] = useState(false);
  const [copiedAudit, setCopiedAudit] = useState(false);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    try {
      const res = await api.guardRules();
      setRules(res.rules);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const reloadAudit = useCallback(async () => {
    try {
      const res = await api.opsAudit({ limit: 40 });
      setAudit(res.entries);
    } catch {
      /* ignore transient audit errors */
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (auditOpen) void reloadAudit();
  }, [auditOpen, reloadAudit]);

  const addRule = async (input: { toolPattern: string; label: string; reason: string; tier: ActionGuardTier }) => {
    if (!input.toolPattern.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api.createGuardRule(input);
      setPattern('');
      setLabel('');
      setReason('');
      await reload();
      if (auditOpen) await reloadAudit();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleRule = async (rule: ActionGuardRule) => {
    setBusy(true);
    setError('');
    try {
      await api.updateGuardRule(rule.id, { enabled: !rule.enabled });
      await reload();
      if (auditOpen) await reloadAudit();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeRule = async (id: string) => {
    setBusy(true);
    setError('');
    try {
      await api.deleteGuardRule(id);
      await reload();
      if (auditOpen) await reloadAudit();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const copyAuditJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(audit, null, 2));
      setCopiedAudit(true);
      setTimeout(() => setCopiedAudit(false), 1800);
    } catch {
      /* clipboard denied */
    }
  };

  const existingPatterns = new Set(rules.map((r) => r.toolPattern.toLowerCase()));

  return (
    <LibraryCategory item="guard" title={g.title} hint={t.tools.categories.guard}>
      <p className="muted small">{g.hint}</p>
      <p className="muted small">{g.scopeNote}</p>
      {error && (
        <p className="error-line" role="alert">
          {error}
        </p>
      )}

      <div className="ops-preset-row">
        <span className="muted small">{g.quickAdd}</span>
        <div className="button-row">
          {COMMON_GUARD_PRESETS.map((preset) => {
            const added = existingPatterns.has(preset.toolPattern.toLowerCase());
            const copy = g.presets[preset.id];
            return (
              <button
                key={preset.toolPattern}
                type="button"
                className="ghost small-button"
                disabled={busy || added}
                onClick={() =>
                  void addRule({
                    toolPattern: preset.toolPattern,
                    label: copy.label,
                    reason: copy.reason,
                    tier: preset.tier,
                  })
                }
              >
                {added ? `${preset.toolPattern} ✓` : `+ ${preset.toolPattern}`}
              </button>
            );
          })}
        </div>
      </div>

      <form
        className="ops-form"
        onSubmit={(e) => {
          e.preventDefault();
          void addRule({
            toolPattern: pattern.trim(),
            label: label.trim() || pattern.trim(),
            reason: reason.trim(),
            tier,
          });
        }}
      >
        <div className="ops-form-grid">
          <label className="ops-field">
            <span className="small muted">{g.patternLabel}</span>
            <input
              type="text"
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              placeholder={g.patternPlaceholder}
              disabled={busy}
            />
          </label>
          <label className="ops-field">
            <span className="small muted">{g.nameLabel}</span>
            <input type="text" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={g.namePlaceholder} disabled={busy} />
          </label>
          <label className="ops-field">
            <span className="small muted">{g.tierLabel}</span>
            <select value={tier} onChange={(e) => setTier(e.target.value as ActionGuardTier)} disabled={busy}>
              <option value="send">{g.tiers.send}</option>
              <option value="act">{g.tiers.act}</option>
            </select>
          </label>
        </div>
        <label className="ops-field">
          <span className="small muted">{g.reasonLabel}</span>
          <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={g.reasonPlaceholder} disabled={busy} />
        </label>
        <div className="button-row">
          <button type="submit" className="primary small-button" disabled={busy || !pattern.trim()}>
            {g.addButton}
          </button>
        </div>
      </form>

      {rules.length === 0 ? (
        <p className="muted small">{g.empty}</p>
      ) : (
        <ul className="ops-list">
          {rules.map((rule) => (
            <li key={rule.id} className={`ops-list-item${rule.enabled ? '' : ' is-muted'}`}>
              <div className="ops-list-main">
                <div className="ops-list-head">
                  <strong>{rule.label}</strong>
                  <code>{rule.toolPattern}</code>
                  <span className="ops-badge">{g.tiers[rule.tier]}</span>
                </div>
                {rule.reason && <p className="muted small">{rule.reason}</p>}
              </div>
              <div className="button-row">
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => void toggleRule(rule)}>
                  {rule.enabled ? g.disable : g.enable}
                </button>
                <button type="button" className="ghost small-button danger" disabled={busy} onClick={() => void removeRule(rule.id)}>
                  {t.common.remove}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <details className="ops-audit-details" open={auditOpen} onToggle={(e) => setAuditOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="small">{g.auditTitle}</summary>
        <div className="ops-audit-body">
          <div className="button-row">
            <button type="button" className="ghost small-button" onClick={() => void reloadAudit()}>
              {g.auditRefresh}
            </button>
            <button type="button" className="ghost small-button" disabled={!audit.length} onClick={() => void copyAuditJson()}>
              {copiedAudit ? g.copied : g.auditCopyJson}
            </button>
          </div>
          {audit.length === 0 ? (
            <p className="muted small">{g.auditEmpty}</p>
          ) : (
            <ul className="ops-audit-list">
              {audit.map((entry) => (
                <li key={entry.id} className="ops-audit-item">
                  <span className="ops-badge">{entry.category}</span>
                  <span className="ops-audit-summary">{entry.summary}</span>
                  <span className="muted small">{relativeTime(entry.createdAt, t)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
    </LibraryCategory>
  );
}
