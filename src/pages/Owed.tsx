import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  type Receivable,
  type ReceivableFilter,
  type ReceivableList,
  type ReceivableSettlement,
  ApiError,
  CURRENCY,
  formatAmount,
  formatShortDate,
  groupByPerson,
  maskIbansIn,
} from '../../core';
import { api } from '../api';
import { href, useSnoozes, useStore, type Route } from '../store';
import { Empty, ErrorLine, Num, Section, Segmented, Tag } from '../ui';
import { PageHead } from '../components/Nav';
import { AliasEditor, ReceivableEditor, SettleModal, SuggestionCard } from '../components/Receivables';

const FILTERS: { key: ReceivableFilter; label: string }[] = [
  { key: 'open', label: 'Open' },
  { key: 'settled', label: 'Settled' },
  { key: 'all', label: 'All' },
];

/**
 * Owed to me: money laid out for someone who pays it back. Per person what is still open,
 * the expenses behind it, and the incoming payments that look like repayments.
 */
export function Owed({ route }: { route: Route }) {
  const { token, suggestions, transactions, refresh, toast } = useStore();
  const [filter, setFilter] = useState<ReceivableFilter>((route.params.get('status') as ReceivableFilter) || 'open');
  const [list, setList] = useState<ReceivableList | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settling, setSettling] = useState<{ items: Receivable[]; tx?: string | null } | null>(null);
  const [editing, setEditing] = useState<Receivable | null>(null);
  const [aliasFor, setAliasFor] = useState<string | null>(null);
  const [snoozed, snooze] = useSnoozes();

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setList(await api.receivables(token, filter));
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) setMissing(true);
      else setError(e instanceof Error ? e.message : 'Could not load');
    }
  }, [token, filter]);
  useEffect(() => { load(); }, [load]);

  /** After any change: this list, and the store (entries' own amounts, Today, suggestions). */
  const changed = useCallback(async () => {
    await Promise.all([load(), refresh(['core', 'budgets', 'insights'])]);
  }, [load, refresh]);

  const groups = useMemo(() => groupByPerson(list?.items ?? []), [list]);
  const txById = useMemo(() => new Map(transactions.map((t) => [t.id, t])), [transactions]);
  const shown = suggestions.filter((s) => !snoozed.has(`repay:${s.transactionId}`));
  const totalOpen = list?.totalOpen ?? groups.reduce((s, g) => s + g.open, 0);

  const undo = async (s: ReceivableSettlement) => {
    if (!token) return;
    if (s.booked && !window.confirm(`Undo this? The ${formatAmount(s.amount)} booked${s.accountName ? ` on ${s.accountName}` : ''} is taken out again.`)) return;
    try {
      await api.undoSettlement(token, s.id);
      toast(s.booked ? 'Settlement and booking undone' : 'Settlement undone');
      await changed();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not undo');
    }
  };

  if (missing) {
    return (
      <>
        <PageHead title="Owed to me" />
        <Empty>This server does not track repayments yet. Update the Sumry backend to use it.</Empty>
      </>
    );
  }

  return (
    <>
      <PageHead title="Owed to me" sub={<>Money you paid for others. It doesn't count as your spending · <a className="link" href={href('settings', { tab: 'repay' })}>Rules</a></>} />

      <div className="tabs-row"><Segmented options={FILTERS} value={filter} onChange={setFilter} /></div>

      {filter !== 'settled' ? (
        <section className="panel fade-in">
          <header className="panel-head"><h2>Expected back</h2><span className="tiny faint">{(() => { const n = groups.filter((g) => g.open > 0.005).length; return `${n} ${n === 1 ? 'person' : 'people'}`; })()}</span></header>
          <div className="hero-value money owed-total">
            <Num value={totalOpen} />
            <span className="unit">{CURRENCY}</span>
          </div>
          <p className="tiny faint" style={{ marginTop: 8 }}>Not added to safe to spend: it may never come.</p>
        </section>
      ) : null}

      {shown.length ? (
        <Section span="" title="Looks like a repayment">
          <div className="stack" style={{ gap: 10 }}>
            {shown.map((s) => (
              <SuggestionCard key={s.transactionId} s={s} onDone={changed} onDismiss={() => snooze(`repay:${s.transactionId}`, 7)} />
            ))}
          </div>
        </Section>
      ) : null}

      <ErrorLine>{error}</ErrorLine>

      {list === null && !error ? <Empty>Loading…</Empty> : null}
      {list && !groups.length ? (
        <Empty>{filter === 'open' ? 'Nobody owes you anything. Mark an expense as “paid for someone” in its editor, or during an import.' : 'Nothing here.'}</Empty>
      ) : null}

      <div className="owed-grid">
        {groups.map((g) => {
          const openItems = g.items.filter((r) => r.open > 0.005);
          return (
            <section key={g.person} className="panel owed-person fade-in">
              <header className="owed-head">
                <div style={{ minWidth: 0 }}>
                  <div className="owed-name truncate">{g.person}</div>
                  <div className="small muted">
                    {g.open > 0.005 ? <>owes <strong className="num money owed-amt">{formatAmount(g.open)}</strong></> : <>paid back <span className="num money">{formatAmount(g.total)}</span></>}
                  </div>
                </div>
                <div className="owed-head-actions">
                  <button className="btn ghost" onClick={() => setAliasFor(g.person)} aria-label={`Bank names for ${g.person}`}>Bank names</button>
                  {openItems.length > 1 ? (
                    <button className="btn" onClick={() => setSettling({ items: openItems })}>All paid</button>
                  ) : null}
                </div>
              </header>
              <div className="owed-items">
                {g.items.map((r) => {
                  const t = r.transaction;
                  const done = r.open <= 0.005;
                  return (
                    <div key={r.id} className={`owed-item ${done ? 'done' : ''}`}>
                      <div className="row-between" style={{ alignItems: 'flex-start' }}>
                        <div style={{ minWidth: 0 }}>
                          <div className="truncate">{t?.description ? maskIbansIn(t.description) : t?.categoryLabel ?? 'Expense'}</div>
                          <div className="tiny faint">
                            {t?.date ? formatShortDate(t.date) : formatShortDate(r.createdAt)}
                            {t?.accountName ? ` · ${t.accountName}` : ''}
                            {t && Math.abs(t.amount - r.amount) > 0.005 ? ` · ${formatAmount(r.amount)} of ${formatAmount(t.amount)}` : ''}
                            {r.note ? ` · ${r.note}` : ''}
                          </div>
                        </div>
                        <div className="right" style={{ flex: '0 0 auto' }}>
                          <div className={`num money ${done ? 'faint' : ''}`}>{formatAmount(done ? r.amount : r.open)}</div>
                          {done ? <Tag tone="pos">paid</Tag> : r.settled > 0.005 ? <div className="tiny faint">of {formatAmount(r.amount)}</div> : null}
                        </div>
                      </div>
                      {r.settlements.length ? (
                        <div className="owed-settlements">
                          {r.settlements.map((s) => {
                            const by = s.transactionId ? txById.get(s.transactionId) : null;
                            return (
                              <div key={s.id} className="row-between tiny">
                                <span className="faint truncate">↳ {formatAmount(s.amount)} · {formatShortDate(s.date)} · {s.booked ? `booked on ${s.accountName ?? 'an account'}` : by?.description ? maskIbansIn(by.description) : s.transactionId ? 'incoming entry' : s.note || 'outside Sumry'}</span>
                                <button className="btn sm ghost" onClick={() => undo(s)}>Undo</button>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                      <div className="owed-actions">
                        {!done ? <button className="btn primary" onClick={() => setSettling({ items: [r] })}>Mark paid</button> : null}
                        <button className="btn ghost" onClick={() => setEditing(r)}>Edit</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      {settling ? (
        <SettleModal
          items={settling.items}
          presetTransactionId={settling.tx ?? suggestions.find((s) => settling.items.every((r) => s.receivableIds?.includes(r.id)))?.transactionId ?? null}
          onClose={() => setSettling(null)}
          onDone={changed}
        />
      ) : null}
      {aliasFor ? <AliasEditor person={aliasFor} onClose={() => setAliasFor(null)} /> : null}
      {editing ? <ReceivableEditor item={editing} onClose={() => setEditing(null)} onDone={changed} /> : null}
    </>
  );
}
