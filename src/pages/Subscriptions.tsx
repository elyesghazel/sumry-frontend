import { useMemo, useState } from 'react';
import {
  type Planned,
  type Subscription,
  type SubscriptionFilter,
  chargeStrip,
  filterSubscriptions,
  formatAmount,
  formatLongDate,
  formatShortDate,
  groupSubscriptions,
  normaliseSubscriptions,
  planPrefill,
  relativeDays,
  subscriptionCharges,
  subscriptionRowKey,
  subscriptionTotals,
} from '../../core';
import { api } from '../api';
import { categoryColor, useStore } from '../store';
import { Empty, Num, Section, Segmented, Swatch, Tag } from '../ui';
import { PageHead } from '../components/Nav';
import { PlannedEditor } from '../components/PlanEditors';

const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`);
const thisYear = new Date().getFullYear();
/** "23 Dec", with the year only when it is not this one. */
const dateLabel = (iso: string) => (day(iso).getFullYear() === thisYear ? formatShortDate(day(iso)) : formatLongDate(day(iso)));
const every = (s: Subscription) => s.interval.toLowerCase();
const swatch = (s: Subscription) => categoryColor(s.categoryLabel ?? s.name, s.categoryColor);

/** Everything that charges on repeat: the plans and what the history shows, in one list. */
export function Subscriptions() {
  const { subscriptions: raw, planned, token, refresh, toast } = useStore();
  const [filter, setFilter] = useState<SubscriptionFilter>('all');
  const [editor, setEditor] = useState<{ editing: Planned | null; prefill: Partial<Planned> | null } | null>(null);
  const [open, setOpen] = useState<{ ended: boolean; dismissed: boolean }>({ ended: false, dismissed: false });
  const [busy, setBusy] = useState<string | null>(null);

  const data = useMemo(() => (raw ? normaliseSubscriptions(raw) : null), [raw]);
  const list = useMemo(() => data?.subscriptions ?? [], [data]);
  const groups = useMemo(() => groupSubscriptions(list), [list]);
  const totals = useMemo(() => subscriptionTotals(list), [list]);
  const charges = useMemo(() => subscriptionCharges(list), [list]);
  const strip = useMemo(() => chargeStrip(charges), [charges]);
  const rows = filterSubscriptions(groups.running, filter);

  const dueConfirmed = charges.filter((c) => c.confirmed).reduce((a, c) => a + c.amount, 0);
  const dueDetected = charges.filter((c) => !c.confirmed).reduce((a, c) => a + c.amount, 0);
  const stripMax = Math.max(1, ...strip.map((d) => d.total));
  const next = data?.nextCharge ?? null;
  const nextDetected = next ? groups.detected.some((s) => s.key === next.key) : false;

  const run = async (id: string, done: string, fn: () => Promise<unknown>) => {
    if (!token || busy) return;
    setBusy(id);
    try {
      await fn();
      toast(done);
      await refresh(['insights']);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy(null);
    }
  };
  const dismiss = (s: Subscription) =>
    run(subscriptionRowKey(s), `${s.name} is not a subscription. Undo it under Dismissed.`, () => api.dismissSubscription(token!, s.key));
  const undo = (key: string, name: string) =>
    run(`undo:${key}`, `${name} is back in the list.`, () => api.undismissSubscription(token!, key));
  const planIt = (s: Subscription) => setEditor({ editing: null, prefill: planPrefill(s) });
  const openPlan = (s: Subscription) => {
    const p = s.plannedId ? planned.find((x) => x.id === s.plannedId) : undefined;
    if (p) setEditor({ editing: p, prefill: null });
  };

  const review = () => {
    setFilter('detected');
    window.setTimeout(() => document.getElementById('subs-all')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
  };

  const row = (s: Subscription) => {
    const k = subscriptionRowKey(s);
    const ended = s.status === 'ENDED';
    const detected = s.source === 'DETECTED';
    const canOpen = !!s.plannedId && planned.some((p) => p.id === s.plannedId);
    const warn = s.status === 'DETECTED' && s.confidence !== 'HIGH';
    return (
      <div
        key={k}
        className={`subs-row ${s.status.toLowerCase()} ${canOpen ? 'click' : ''}`}
        onClick={canOpen ? () => openPlan(s) : undefined}
      >
        <div style={{ minWidth: 0 }}>
          <div className="dot-row"><Swatch color={swatch(s)} /><span className="subs-name truncate">{s.name}</span></div>
          {s.reason ? <div className={`subs-why ${warn ? 'warn' : ''}`}>{s.reason}</div> : null}
          <div className="subs-meta-sm">{every(s)}{s.accountName ? ` · ${s.accountName}` : ''}{s.categoryLabel ? ` · ${s.categoryLabel}` : ''}</div>
        </div>
        <span className="small subs-col-int">{every(s)}</span>
        <span className="right subs-col-amt">
          <span className="num money">{formatAmount(s.amount)}</span>
          {s.thenAmount != null ? <div className="tiny faint num money">then {formatAmount(s.thenAmount)}</div> : null}
        </span>
        <span className="right subs-col-mo">
          {ended ? <span className="faint">-</span> : <span className="num money">{formatAmount(s.perMonth)}</span>}
          {!ended && s.interval !== 'MONTHLY' ? <div className="tiny faint">/mo equiv.</div> : null}
        </span>
        <span className="small num subs-col-next">
          {ended
            ? <span className="faint">last {dateLabel(s.lastDate)}</span>
            : <>{dateLabel(s.nextExpected)}<div className="tiny faint">{relativeDays(s.nextExpected)}</div></>}
        </span>
        <span className="small truncate subs-col-acct">{s.accountName ?? '-'}</span>
        <span className="small truncate subs-col-cat">{s.categoryLabel ?? '-'}</span>
        <span className="subs-col-status subs-status">
          <StatusTag s={s} />
          {s.trialEnds ? <span className="tiny faint">free to {dateLabel(s.trialEnds)}</span> : null}
          {s.status === 'PLANNED' && s.occurrences > 0 ? <span className="tiny faint">+ seen</span> : null}
        </span>
        {detected && !ended ? (
          <div className="subs-actions" onClick={(e) => e.stopPropagation()}>
            <button className="btn sm primary" onClick={() => planIt(s)}>Plan it</button>
            <button className="btn sm ghost" onClick={() => dismiss(s)} disabled={busy === k}>Not a subscription</button>
          </div>
        ) : detected && ended ? (
          <div className="subs-actions" onClick={(e) => e.stopPropagation()}>
            <button className="btn sm ghost" onClick={() => dismiss(s)} disabled={busy === k}>Not a subscription</button>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <PageHead title="Subscriptions" sub="Everything that charges you on repeat - your plans and what Sumry found in your history, in one list.">
        <button className="btn" onClick={() => setEditor({ editing: null, prefill: null })}>+ Subscription</button>
      </PageHead>

      {!data ? <Empty>Loading subscriptions…</Empty> : (
        <>
          <Section span="">
            <div className="stats subs-stats">
              <div className="stat">
                <div className="label">Per month</div>
                <div className="value"><Num value={totals.perMonth} /></div>
                <div className="foot faint">{totals.unconfirmedPerMonth > 0.005 ? <>+ <span className="num money">{formatAmount(totals.unconfirmedPerMonth)}</span> not confirmed yet</> : 'all confirmed'}</div>
              </div>
              <div className="stat">
                <div className="label">Next 12 months</div>
                <div className="value"><Num value={totals.next12Months} /></div>
                <div className="foot faint">approx. 12 x per month, planned only</div>
              </div>
              <div className="stat">
                <div className="label">Next charge</div>
                <div className="value subs-next-name">{next ? next.name : '-'}</div>
                <div className="foot faint num">
                  {next ? <><span className="money">{formatAmount(next.amount)}</span> · {dateLabel(next.date)} · {relativeDays(next.date)}{nextDetected ? ' · detected' : ''}</> : 'nothing running'}
                </div>
              </div>
              <div className="stat">
                <div className="label">Running</div>
                <div className="value num">
                  {totals.plannedCount}
                  {totals.detectedCount ? <span className="faint" style={{ fontWeight: 400 }}> + {totals.detectedCount}</span> : null}
                </div>
                <div className="foot faint">{totals.plannedCount} planned{totals.detectedCount ? ` · ${totals.detectedCount} to review` : ''}</div>
              </div>
            </div>
          </Section>

          {totals.detectedCount ? (
            <div className="subs-review fade-in">
              <span className="grow">
                <strong>{totals.detectedCount} detected {totals.detectedCount === 1 ? 'payment needs' : 'payments need'} a decision.</strong>
                <span className="muted small"> Plan the real ones, dismiss the rest - then the totals above are complete.</span>
              </span>
              <button className="btn sm" onClick={review}>Review</button>
            </div>
          ) : null}

          <Section span="" title="Next 30 days" className="subs-sec" action={
            <span className="tiny faint num">
              <span className="money">{formatAmount(dueConfirmed)}</span> due{dueDetected > 0.005 ? <> · + <span className="money">{formatAmount(dueDetected)}</span> if detected ones charge</> : null}
            </span>
          }>
            <div className="subs-strip-wrap">
              <div className="subs-strip" style={{ gridTemplateColumns: `repeat(${strip.length}, minmax(0, 1fr))` }}>
                {strip.map((d, i) => {
                  const date = day(d.date);
                  const mark = i === 0 ? 'today' : date.getDate() === 1 ? formatShortDate(date) : i % 7 === 0 ? String(date.getDate()) : '';
                  const cls = d.charges.length ? (d.confirmed ? 'has' : 'unc') : i === 0 ? 'today' : '';
                  const h = d.charges.length ? Math.max(8, Math.round(56 * Math.sqrt(d.total / stripMax))) : 3;
                  const title = d.charges.length ? `${dateLabel(d.date)}: ${d.charges.map((c) => `${c.sub.name} ${formatAmount(c.amount)}`).join(', ')}` : dateLabel(d.date);
                  return (
                    <div key={d.date} className={`subs-day ${cls}`} title={title}>
                      <div className="subs-bar" style={{ height: h }} />
                      {mark ? <span className="subs-mark">{mark}</span> : null}
                    </div>
                  );
                })}
              </div>
            </div>
            {charges.length ? (
              <div className="subs-up-list">
                {charges.map((c) => (
                  <div key={`${subscriptionRowKey(c.sub)}@${c.date}`} className={`subs-up ${c.confirmed ? '' : 'unc'}`}>
                    <span className="small num">
                      <span className="faint subs-wd">{WEEKDAY.format(day(c.date))}</span> {formatShortDate(day(c.date))}
                      {day(c.date).getFullYear() !== thisYear ? <span className="subs-yr"> {day(c.date).getFullYear()}</span> : null}
                    </span>
                    <span className="dot-row" style={{ minWidth: 0 }}>
                      <Swatch color={swatch(c.sub)} />
                      <span className="truncate">
                        {c.sub.name}
                        <span className="tiny faint subs-up-meta"> · {c.sub.accountName ?? '-'} · {relativeDays(c.date)}</span>
                      </span>
                      {c.confirmed ? null : <span className="tag warn dash">detected</span>}
                    </span>
                    <span className="amount money num">−{formatAmount(c.amount)}</span>
                  </div>
                ))}
              </div>
            ) : <Empty>Nothing due in the next 30 days.</Empty>}
          </Section>

          <Section span="" title="All subscriptions" className="subs-sec subs-all" action={
            <Segmented<SubscriptionFilter>
              options={[
                { key: 'all', label: 'All' },
                { key: 'planned', label: `Planned${groups.planned.length ? ` ${groups.planned.length}` : ''}` },
                { key: 'detected', label: `Detected${groups.detected.length ? ` ${groups.detected.length}` : ''}` },
              ]}
              value={filter}
              onChange={setFilter}
            />
          }>
            <div id="subs-all" />
            <div className="subs-head">
              <span>Name</span><span>Every</span><span className="right">Amount</span><span className="right">Per month</span>
              <span>Next</span><span>Account</span><span className="subs-col-cat">Category</span><span>Status</span>
            </div>
            {rows.length ? rows.map(row) : (
              <Empty>
                {filter === 'detected' ? 'Nothing waiting for a decision.' : filter === 'planned' ? 'No planned subscriptions yet. Plan a detected one, or add one with + Subscription.' : 'Nothing recurring yet. Plans you add and payments seen at a steady interval show up here.'}
              </Empty>
            )}

            <button className="subs-toggle" aria-expanded={open.ended} onClick={() => setOpen((o) => ({ ...o, ended: !o.ended }))}>
              <span className="subs-chev" aria-hidden>›</span>
              Ended ({groups.ended.length}) - not counted in the totals
            </button>
            {open.ended ? (groups.ended.length ? groups.ended.map(row) : <Empty>None.</Empty>) : null}

            <button className="subs-toggle" aria-expanded={open.dismissed} onClick={() => setOpen((o) => ({ ...o, dismissed: !o.dismissed }))}>
              <span className="subs-chev" aria-hidden>›</span>
              Dismissed ({data.dismissed.length}) - hidden from detection
            </button>
            {open.dismissed ? (data.dismissed.length ? data.dismissed.map((d) => (
              <div key={d.key} className="subs-dismissed">
                <span className="grow truncate"><span className="subs-struck">{d.name}</span> <span className="tiny">· dismissed {formatLongDate(d.dismissedAt)}</span></span>
                <button className="btn sm" onClick={() => undo(d.key, d.name)} disabled={busy === `undo:${d.key}`}>Undo</button>
              </div>
            )) : <Empty>Nothing dismissed.</Empty>) : null}
          </Section>

          <p className="tiny faint">
            Detection looks at the last 15 months: the same payee at a steady interval and a steady amount. Two payments of the same
            amount are enough for a yearly one, which is why a purchase repeated a year apart can show up here. "Not a subscription"
            hides a payee from detection; undo it under Dismissed.
          </p>
        </>
      )}

      {editor ? <PlannedEditor editing={editor.editing} prefill={editor.prefill} onClose={() => setEditor(null)} /> : null}
    </>
  );
}

function StatusTag({ s }: { s: Subscription }) {
  if (s.status === 'PLANNED') return <Tag tone="pos">planned</Tag>;
  if (s.status === 'TRIAL') return <Tag tone="accent">trial</Tag>;
  if (s.status === 'DETECTED') return <span className="tag warn dash">detected</span>;
  return <Tag>ended</Tag>;
}

