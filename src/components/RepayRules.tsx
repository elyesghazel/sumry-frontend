import { useCallback, useEffect, useState } from 'react';
import { type MatchType, type RepayRule, type RepayRuleTest, ApiError, shareLabel } from '../../core';
import { api } from '../api';
import { href, useStore } from '../store';
import { Empty, ErrorLine, Field, Modal, Section, Segmented, Switch, Tag } from '../ui';
import { PeopleChips, PersonInput } from './Receivables';

const MATCH: { key: MatchType; label: string }[] = [
  { key: 'CONTAINS', label: 'contains' },
  { key: 'STARTS_WITH', label: 'starts with' },
  { key: 'EQUALS', label: 'equals' },
  { key: 'REGEX', label: 'matches regex' },
];

/**
 * Settings · Repayment rules: expenses whose note matches are marked as paid for someone
 * when they are booked or imported ("ALAA ISMAIL" → Mama pays all of it).
 */
export function RepayRules() {
  const { token, toast, refresh } = useStore();
  const [rules, setRules] = useState<RepayRule[] | null>(null);
  const [missing, setMissing] = useState(false);
  const [editing, setEditing] = useState<RepayRule | null | undefined>(undefined);
  const [test, setTest] = useState('');
  const [result, setResult] = useState<RepayRuleTest | null | undefined>(undefined);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setRules(await api.repayRules(token));
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) setMissing(true);
      else toast(e instanceof Error ? e.message : 'Could not load the rules');
    }
  }, [token, toast]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!token || !test.trim()) { setResult(undefined); return; }
    const id = window.setTimeout(async () => {
      try { setResult(await api.testRepayRule(token, test.trim())); } catch { setResult(null); }
    }, 250);
    return () => window.clearTimeout(id);
  }, [test, token, rules]);

  const toggle = async (r: RepayRule) => {
    if (!token) return;
    try { await api.updateRepayRule(token, r.id, { active: !r.active }); await load(); }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not save'); }
  };
  const remove = async (r: RepayRule) => {
    if (!token || !window.confirm(`Delete the rule “${r.pattern}” → ${r.person}? Expenses already marked stay as they are.`)) return;
    try { await api.deleteRepayRule(token, r.id); toast('Deleted'); await load(); await refresh(['receivables']); }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not delete'); }
  };

  if (missing) return <Empty>This server does not support repayment rules yet.</Empty>;

  return (
    <div className="grid">
      <Section span="span-7" title={`${rules?.length ?? 0} repayment rules`} action={<button className="btn sm" onClick={() => setEditing(null)}>+ Rule</button>}>
        <p className="small muted" style={{ marginBottom: 12 }}>
          A new or imported expense whose note matches is marked as paid for that person, so it shows up in <a className="link" href={href('owed')}>Owed to me</a> and only your share counts as spending.
        </p>
        {rules === null ? <Empty>Loading…</Empty> : rules.length ? (
          <div className="list">
            {rules.map((r) => (
              <div key={r.id} className="repay-rule" style={{ opacity: r.active ? 1 : 0.55 }}>
                <button className="grow repay-rule-main" onClick={() => setEditing(r)}>
                  <span className="truncate" style={{ display: 'block' }}><span className="faint small">{MATCH.find((m) => m.key === r.matchType)?.label ?? r.matchType.toLowerCase()}</span> <span className="mono">{r.pattern}</span></span>
                  <span className="small">→ <strong>{r.person}</strong> <span className="faint">pays {shareLabel(r.share)}{r.hits ? ` · ${r.hits} hit${r.hits === 1 ? '' : 's'}` : ''}</span>{r.active ? null : <> <Tag>off</Tag></>}</span>
                </button>
                <span className="row" style={{ gap: 6, flex: '0 0 auto' }}>
                  <button className="btn sm" onClick={() => toggle(r)}>{r.active ? 'Turn off' : 'Turn on'}</button>
                  <button className="btn sm ghost danger-text" onClick={() => remove(r)} aria-label={`Delete ${r.pattern}`}>Delete</button>
                </span>
              </div>
            ))}
          </div>
        ) : <Empty>No rules yet. Example: note contains “ALAA ISMAIL” → Mama pays all.</Empty>}
      </Section>

      <div className="span-5 stack">
        <section className="panel">
          <header className="panel-head"><h2>Try a note</h2></header>
          <input className="input lg" placeholder="TWINT ALAA ISMAIL" value={test} onChange={(e) => setTest(e.target.value)} />
          <div className="small" style={{ marginTop: 8, minHeight: 20 }}>
            {result === undefined ? <span className="faint">Type a booking text to see which rule fires.</span>
              : result?.person ? <span>→ <strong>{result.person}</strong> pays {shareLabel(result.share ?? 1)}{result.rule ? <span className="faint"> via <span className="mono">{result.rule.pattern}</span></span> : null}</span>
                : <span className="faint">No rule matches.</span>}
          </div>
        </section>
      </div>

      {editing !== undefined ? <RepayRuleEditor editing={editing} presetPattern={editing ? undefined : test.trim()} onClose={() => setEditing(undefined)} onSaved={load} /> : null}
    </div>
  );
}

type ShareKey = 'all' | 'half' | 'custom';

function RepayRuleEditor({ editing, presetPattern, onClose, onSaved }: { editing: RepayRule | null; presetPattern?: string; onClose: () => void; onSaved: () => void }) {
  const { token, toast } = useStore();
  const [pattern, setPattern] = useState(editing?.pattern ?? presetPattern ?? '');
  const [matchType, setMatchType] = useState<MatchType>(editing?.matchType ?? 'CONTAINS');
  const [person, setPerson] = useState(editing?.person ?? '');
  const initialShare = editing?.share ?? 1;
  const [shareKey, setShareKey] = useState<ShareKey>(initialShare >= 0.999 ? 'all' : Math.abs(initialShare - 0.5) < 0.001 ? 'half' : 'custom');
  const [percent, setPercent] = useState(String(Math.round(initialShare * 100)));
  const [active, setActive] = useState(editing?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const share = shareKey === 'all' ? 1 : shareKey === 'half' ? 0.5 : (Number.parseFloat(percent.replace(',', '.')) || 0) / 100;
  const valid = pattern.trim() && person.trim() && share > 0 && share <= 1;

  const save = async () => {
    if (!token || !valid) return;
    setBusy(true); setError(null);
    try {
      const input = { pattern: pattern.trim(), matchType, person: person.trim(), share, active };
      if (editing) await api.updateRepayRule(token, editing.id, input);
      else await api.createRepayRule(token, input);
      toast('Saved'); onSaved(); onClose();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save'); } finally { setBusy(false); }
  };

  return (
    <Modal title={editing ? 'Edit repayment rule' : 'New repayment rule'} onClose={onClose} footer={<>
      <span className="grow" />
      <button className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn primary" onClick={save} disabled={!valid || busy}>{busy ? 'Saving…' : 'Save'}</button>
    </>}>
      <div className="field-row">
        <Field label="When the note" style={{ flex: '0 0 140px' }}>
          <select className="input" value={matchType} onChange={(e) => setMatchType(e.target.value as MatchType)}>
            {MATCH.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
        </Field>
        <Field label="Pattern" grow><input className="input lg mono" value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="ALAA ISMAIL" autoFocus /></Field>
      </div>
      <PeopleChips value={person} onPick={setPerson} />
      <Field label="Who pays it back"><PersonInput value={person} onChange={setPerson} id="people-rule" /></Field>
      <Field label="How much of it">
        <div className="row wrap" style={{ gap: 10 }}>
          <Segmented options={[{ key: 'all', label: 'All' }, { key: 'half', label: 'Half' }, { key: 'custom', label: 'Other %' }]} value={shareKey} onChange={(k) => setShareKey(k as ShareKey)} />
          {shareKey === 'custom' ? <input className="input num" style={{ width: 90 }} inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} aria-label="Percent" /> : null}
        </div>
      </Field>
      {editing ? <Switch checked={active} onChange={setActive} label="Active" /> : null}
      <ErrorLine>{error}</ErrorLine>
    </Modal>
  );
}
