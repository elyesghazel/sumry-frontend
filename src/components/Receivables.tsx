import { useEffect, useMemo, useState } from 'react';
import {
  type Receivable,
  type ReceivableSuggestion,
  type SettleWhere,
  type Transaction,
  ApiError,
  bookedInto,
  cents,
  defaultDepositAccount,
  formatAmount,
  formatShortDate,
  knownPeople,
  maskIbansIn,
  personKey,
  settleInput,
} from '../../core';
import { api } from '../api';
import { useStore } from '../store';
import { ErrorLine, Field, Modal } from '../ui';

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const parseNum = (s: string) => Number.parseFloat(s.replace(/'/g, '').replace(',', '.'));

/** Free-text person with the people already used as suggestions. */
export function PersonInput({ value, onChange, autoFocus, id = 'people' }: { value: string; onChange: (v: string) => void; autoFocus?: boolean; id?: string }) {
  const { receivables, transactions } = useStore();
  const people = useMemo(() => knownPeople(receivables, transactions), [receivables, transactions]);
  return (
    <>
      <input className="input lg" list={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Levin, Mama…" autoFocus={autoFocus} autoCapitalize="words" autoComplete="off" />
      <datalist id={id}>{people.map((p) => <option key={p} value={p} />)}</datalist>
    </>
  );
}

/** Quick picks for the people used most, so a thumb rarely has to type. */
export function PeopleChips({ value, onPick, max = 5 }: { value: string; onPick: (p: string) => void; max?: number }) {
  const { receivables, transactions } = useStore();
  const people = useMemo(() => knownPeople(receivables, transactions).slice(0, max), [receivables, transactions, max]);
  if (!people.length) return null;
  return (
    <div className="chips">
      {people.map((p) => (
        <button key={p} type="button" className="chip big" aria-pressed={personKey(p) === personKey(value)} onClick={() => onPick(p)}>{p}</button>
      ))}
    </div>
  );
}

/** One tap: "Repayment for Alaa Ismail 17 Nov? +23.50 from TWINT …  [Settle]". */
export function SuggestionCard({ s, onDone, onDismiss }: { s: ReceivableSuggestion; onDone: () => void; onDismiss?: () => void }) {
  const { token, toast } = useStore();
  const [busy, setBusy] = useState(false);
  const settle = async () => {
    if (!token || busy) return;
    setBusy(true);
    try {
      await api.settleReceivables(token, { transactionId: s.transactionId, allocations: (s.receivableIds ?? []).map((receivableId) => ({ receivableId })) });
      toast(`Settled ${s.person} ${formatAmount(s.total ?? s.amount)}`);
      onDone();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not settle');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="suggest">
      <div className="grow">
        <div className="suggest-label">{s.label || `Repayment from ${s.person}?`}</div>
        <div className="small muted">
          <span className="num money pos">+{formatAmount(s.amount)}</span>
          {s.description ? <> from <span className="truncate-inline">{maskIbansIn(s.description)}</span></> : null}
          {s.date ? <span className="faint"> · {formatShortDate(s.date)}</span> : null}
          {s.total != null && Math.abs(s.total - s.amount) > 0.005 ? <span className="faint"> · settles {formatAmount(s.total)}</span> : null}
        </div>
      </div>
      <div className="suggest-actions">
        {onDismiss ? <button className="btn ghost" onClick={onDismiss} disabled={busy}>Not now</button> : null}
        <button className="btn primary" onClick={settle} disabled={busy}>{busy ? 'Settling…' : 'Settle'}</button>
      </div>
    </div>
  );
}

/** Incoming entries that could have paid `items`, the likeliest first. */
function candidatesFor(items: Receivable[], transactions: Transaction[], total: number) {
  const earliest = items.map((r) => r.transaction?.date ?? r.createdAt).filter(Boolean).sort()[0]?.slice(0, 10) ?? '';
  const names = [...new Set(items.map((r) => personKey(r.person)))];
  return transactions
    .filter((t) => (t.kind === 'INCOME' || t.kind === 'TRANSFER_IN') && t.date.slice(0, 10) >= earliest)
    .map((t) => {
      const left = cents(t.amount - (t.repayment ?? 0));
      const named = names.some((n) => n && (t.description ?? '').toLocaleLowerCase().includes(n));
      const exact = Math.abs(left - total) < 0.005;
      return { t, left, score: (exact ? 4 : 0) + (named ? 2 : 0) + (left >= total ? 1 : 0) };
    })
    .filter((c) => c.left > 0.005)
    .sort((a, b) => b.score - a.score || b.t.date.localeCompare(a.t.date))
    .slice(0, 8);
}

/**
 * Mark one receivable (or all of a person's) as paid. "Where did the money arrive?": booked
 * now on an account (default; it raises the balance but is not income), an incoming entry
 * already in Sumry, or forgiven / not received (nothing is booked).
 */
export function SettleModal({ items, onClose, onDone, presetTransactionId }: { items: Receivable[]; onClose: () => void; onDone: () => void; presetTransactionId?: string | null }) {
  const { token, transactions, accounts, categories, toast } = useStore();
  const open = items.filter((r) => r.open > 0.005);
  const total = cents(open.reduce((s, r) => s + r.open, 0));
  const single = open.length === 1;
  const currency = open.find((r) => r.transaction?.currency)?.transaction?.currency?.toUpperCase() ?? null;
  const targets = useMemo(
    () => accounts.filter((a) => !currency || a.currency?.toUpperCase() === currency),
    [accounts, currency],
  );
  const incomeCategories = useMemo(
    () => categories.filter((c) => c.categoryType === 'INCOME' && c.isActive !== false).sort((a, b) => a.label.localeCompare(b.label)),
    [categories],
  );
  const [amount, setAmount] = useState(total.toFixed(2));
  const [mode, setMode] = useState<'account' | 'entry' | 'forgiven'>(presetTransactionId ? 'entry' : 'account');
  const [txId, setTxId] = useState<string>(presetTransactionId ?? '');
  const [accountId, setAccountId] = useState<string>(() => defaultDepositAccount(open, targets) ?? '');
  const [categoryLabel, setCategoryLabel] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(todayIso);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidates = useMemo(() => candidatesFor(open, transactions, total), [open, transactions, total]); // eslint-disable-line react-hooks/exhaustive-deps
  const value = single ? parseNum(amount) : total;
  const picked = mode === 'entry' ? candidates.find((c) => c.t.id === txId) : undefined;
  const valid = Number.isFinite(value) && value > 0 && value <= total + 0.005
    && (mode !== 'entry' || (!!picked && value <= picked.left + 0.005))
    && (mode !== 'account' || !!accountId);

  const where = (): SettleWhere =>
    mode === 'account' ? { kind: 'account', accountId, categoryLabel, date }
      : mode === 'entry' ? { kind: 'entry', transactionId: txId }
        : { kind: 'forgiven', date };

  const submit = async () => {
    if (!token || !valid) return;
    setBusy(true); setError(null);
    try {
      const result = await api.settleReceivables(token, settleInput(open, where(), { amount: single ? value : null, note }));
      const into = bookedInto(result);
      if (mode === 'account' && !into) toast('Marked paid, but this server booked no money. Update the backend, then undo and redo it');
      else toast(into ? `Booked +${formatAmount(value)} on ${into}` : mode === 'forgiven' ? `Marked ${formatAmount(value)} as forgiven` : `Marked ${formatAmount(value)} as paid`);
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not settle');
    } finally {
      setBusy(false);
    }
  };

  const person = open[0]?.person ?? items[0]?.person ?? '';
  const cta = mode === 'forgiven' ? 'Book nothing' : `Mark ${Number.isFinite(value) ? formatAmount(value) : ''} paid`;
  return (
    <Modal
      title={single ? `${person} paid back` : `${person} paid it all back`}
      onClose={onClose}
      footer={<>
        <span className="grow" />
        <button className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn primary" onClick={submit} disabled={busy || !valid}>{busy ? 'Saving…' : cta}</button>
      </>}
    >
      {single ? (
        <Field label={`Amount · open ${formatAmount(total)}`}>
          <input className="input serif num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
      ) : (
        <p className="small muted">{open.length} items, <span className="num money">{formatAmount(total)}</span> in total.</p>
      )}
      <div className="caption">Where did the money arrive?</div>
      <div className="pick-list" role="radiogroup">
        <label className={`pick ${mode === 'account' ? 'on' : ''}`}>
          <input type="radio" name="paid-with" checked={mode === 'account'} onChange={() => setMode('account')} />
          <span className="grow">
            <span>On an account</span>
            <span className="tiny faint">Books it now. The balance goes up, it doesn't count as income</span>
          </span>
        </label>
        {candidates.map(({ t, left }) => (
          <label key={t.id} className={`pick ${mode === 'entry' && txId === t.id ? 'on' : ''}`}>
            <input type="radio" name="paid-with" checked={mode === 'entry' && txId === t.id} onChange={() => { setMode('entry'); setTxId(t.id); }} />
            <span className="grow" style={{ minWidth: 0 }}>
              <span className="truncate" style={{ display: 'block' }}>{t.description ? maskIbansIn(t.description) : t.categoryLabel ?? 'Incoming'}</span>
              <span className="tiny faint">Already booked · {formatShortDate(t.date)}{Math.abs(left - t.amount) > 0.005 ? ` · ${formatAmount(left)} unused` : ''}</span>
            </span>
            <span className="num money pos">+{formatAmount(t.amount)}</span>
          </label>
        ))}
      </div>
      {mode === 'account' ? (
        <>
          <Field label="Account">
            <select className="input" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {!accountId ? <option value="">Choose an account</option> : null}
              {targets.map((a) => <option key={a.id} value={a.id}>{a.accountName}</option>)}
            </select>
          </Field>
          <Field label="Income category">
            <select className="input" value={categoryLabel} onChange={(e) => setCategoryLabel(e.target.value)}>
              <option value="">Let Sumry pick</option>
              {incomeCategories.map((c) => <option key={c.id} value={c.label}>{c.label}</option>)}
            </select>
          </Field>
        </>
      ) : null}
      {mode !== 'entry' ? (
        <Field label={mode === 'account' ? 'Arrived on' : 'Settled on'}>
          <input className="input" type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value || todayIso())} />
        </Field>
      ) : null}
      <Field label="Note (optional)">
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder={mode === 'forgiven' ? 'Birthday, let it go' : 'TWINT'} />
      </Field>
      <button
        type="button"
        className={`btn ${mode === 'forgiven' ? '' : 'ghost'} settle-forgive`}
        aria-pressed={mode === 'forgiven'}
        onClick={() => setMode(mode === 'forgiven' ? 'account' : 'forgiven')}
      >
        {mode === 'forgiven' ? '✓ Forgiven / not received - book nothing' : 'Forgiven / not received - book nothing'}
      </button>
      <ErrorLine>{error}</ErrorLine>
    </Modal>
  );
}

/** Change who owes it or how much, or remove it. */
export function ReceivableEditor({ item, onClose, onDone }: { item: Receivable; onClose: () => void; onDone: () => void }) {
  const { token, toast } = useStore();
  const [person, setPerson] = useState(item.person);
  const [amount, setAmount] = useState(item.amount.toFixed(2));
  const [note, setNote] = useState(item.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = parseNum(amount);
  const max = item.transaction?.amount ?? Infinity;
  const valid = person.trim() && Number.isFinite(value) && value > 0 && value <= max + 0.005 && value >= item.settled - 0.005;

  const save = async () => {
    if (!token || !valid) return;
    setBusy(true); setError(null);
    try {
      await api.updateReceivable(token, item.id, { person: person.trim(), amount: cents(value), note: note.trim() || null });
      toast('Saved');
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!token || !window.confirm(`Remove this? ${item.person} no longer owes it${item.settlements.length ? ' and its repayments are unlinked' : ''}.`)) return;
    setBusy(true);
    try {
      await api.deleteReceivable(token, item.id);
      toast('Removed');
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Owed back"
      onClose={onClose}
      footer={<>
        <button className="btn danger" onClick={remove} disabled={busy}>Remove</button>
        <span className="grow" />
        <button className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn primary" onClick={save} disabled={busy || !valid}>{busy ? 'Saving…' : 'Save'}</button>
      </>}
    >
      {item.transaction ? (
        <p className="small muted">{item.transaction.description ?? 'Expense'} · {formatShortDate(item.transaction.date)} · <span className="num money">{formatAmount(item.transaction.amount)}</span></p>
      ) : null}
      <Field label="Who pays it back"><PersonInput value={person} onChange={setPerson} id="people-edit" /></Field>
      <Field label={`Amount${Number.isFinite(max) ? ` · of ${formatAmount(max)}` : ''}`}>
        <input className="input serif num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </Field>
      {item.settled > 0.005 ? <p className="tiny faint">{formatAmount(item.settled)} is already paid back, so it can't go below that.</p> : null}
      <Field label="Note">
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <ErrorLine>{error}</ErrorLine>
    </Modal>
  );
}

/**
 * The names a person pays from on bank texts ("bargellesi claudia"). Suggestions that contain
 * one are marked as likely. Sumry learns them from settlements; here they can be fixed.
 */
export function AliasEditor({ person, onClose }: { person: string; onClose: () => void }) {
  const { token, toast } = useStore();
  const [aliases, setAliases] = useState<string[] | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let off = false;
    api.receivablePeople(token)
      .then((list) => { if (!off) setAliases(list.find((p) => personKey(p.person) === personKey(person))?.aliases ?? []); })
      .catch((e) => { if (!off) { setAliases([]); setError(e instanceof ApiError && e.status === 404 ? 'This server does not keep bank names yet.' : e instanceof Error ? e.message : 'Could not load'); } });
    return () => { off = true; };
  }, [token, person]);

  const add = () => {
    const a = draft.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (a.length < 3 || !aliases || aliases.includes(a)) return setDraft('');
    setAliases([...aliases, a]);
    setDraft('');
  };
  const save = async () => {
    if (!token || !aliases) return;
    setBusy(true); setError(null);
    try {
      await api.setPersonAliases(token, person, aliases);
      toast('Saved');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`${person} on bank texts`} onClose={onClose} footer={<>
      <span className="grow" />
      <button className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn primary" onClick={save} disabled={busy || aliases === null}>{busy ? 'Saving…' : 'Save'}</button>
    </>}>
      <p className="small muted">An incoming payment whose text contains one of these names is suggested as {person}&apos;s repayment first.</p>
      {aliases === null ? <p className="small faint">Loading…</p> : aliases.length ? (
        <div className="chips">
          {aliases.map((a) => (
            <button key={a} type="button" className="chip big" onClick={() => setAliases(aliases.filter((x) => x !== a))} aria-label={`Remove ${a}`}>{a} ×</button>
          ))}
        </div>
      ) : <p className="small faint">None yet. Sumry learns them when you settle with a TWINT payment.</p>}
      <div className="row" style={{ gap: 8 }}>
        <input className="input lg grow" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} placeholder="ismail alaa" autoCapitalize="none" />
        <button type="button" className="btn" onClick={add} disabled={draft.trim().length < 3}>Add</button>
      </div>
      <ErrorLine>{error}</ErrorLine>
    </Modal>
  );
}
