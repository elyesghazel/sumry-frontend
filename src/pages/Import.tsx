import { useMemo, useState } from 'react';
import {
  type Category,
  type ImportCheck,
  type ImportCheckSuggestion,
  type ImportPreview,
  type ImportRow,
  type ImportStatus,
  type ReconcileOffer,
  type RowBlock,
  type RowChoice,
  type StatementFileKind,
  CURRENCY,
  MAX_IMPORT_BYTES,
  aiAllowed,
  balanceCheck,
  blockedBy,
  cents,
  effectiveStatus,
  rowStatus,
  formatAmount,
  formatShortDate,
  formatSigned,
  fxNote,
  importFormatFor,
  importSections,
  initialChoices,
  isIncoming,
  maskIbansIn,
  planCommit,
  bankAmount,
  planLimitOf,
  reconcileOffer,
  repayQuick,
  rowsForCheck,
  splitImportWarnings,
  statementFileKind,
} from '../../core';
import { api } from '../api';
import { href, useStore, type Route } from '../store';
import { ErrorLine, Field, Section, Switch, Tag } from '../ui';
import { PageHead } from '../components/Nav';
import { AccountSelect, CategorySelect } from '../components/Editor';
import { PlanNotice } from '../components/PlanNotice';
import { PersonInput } from '../components/Receivables';

type Picked = { name: string; kind: StatementFileKind; size: number; csv?: string; base64?: string };
type Filter = 'all' | ImportStatus;

const readAs = (f: File, how: 'text' | 'dataUrl') =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(r.error ?? new Error('Could not read the file'));
    if (how === 'text') r.readAsText(f, 'utf-8');
    else r.readAsDataURL(f);
  });

const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const parseNum = (s: string) => Number.parseFloat(s.replace(/['\s]/g, '').replace(',', '.'));

const STATUS: Record<ImportStatus, { title: string; chip: string; tone: string }> = {
  new: { title: 'New', chip: 'New', tone: 'new' },
  probable: { title: 'Probably this one — confirm', chip: 'Probable', tone: 'probable' },
  logged: { title: 'Already logged', chip: 'Logged', tone: 'logged' },
};

/**
 * Statement import: pick a PDF, camt.053 XML or CSV, review what is new, what probably
 * matches and what is already logged, book it, then line the account up with the statement.
 */
export function Import({ route }: { route: Route }) {
  const { accounts, categories, transactions, token, profile, refresh, toast } = useStore();
  // Default to the spending account with the most entries: the one statements usually come from.
  const busiest = useMemo(() => {
    const n = new Map<string, number>();
    for (const t of transactions) if (t.userAccountId) n.set(t.userAccountId, (n.get(t.userAccountId) ?? 0) + 1);
    return [...accounts].filter((a) => a.spending !== false).sort((a, b) => (n.get(b.id) ?? 0) - (n.get(a.id) ?? 0))[0]?.id;
  }, [accounts, transactions]);
  const [picked, setAccountId] = useState(route.params.get('account') ?? '');
  // The accounts can arrive after the first render (cold start), so the default is derived.
  const accountId = accounts.some((a) => a.id === picked) ? picked : busiest ?? accounts[0]?.id ?? '';
  const [file, setFile] = useState<Picked | null>(null);
  const [paste, setPaste] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [bankToday, setBankToday] = useState('');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [choices, setChoices] = useState<Record<number, RowChoice>>({});
  const [defExp, setDefExp] = useState('');
  const [defInc, setDefInc] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [collapsed, setCollapsed] = useState<Record<ImportStatus, boolean>>({ new: false, probable: false, logged: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ booked: number; fixed: number; skipped: { line: number; reason: string }[] } | null>(null);
  const [doneTo, setDoneTo] = useState<string | null>(null);
  const [offer, setOffer] = useState<ReconcileOffer | null>(null);
  const [check, setCheck] = useState<ImportCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const account = accounts.find((a) => a.id === accountId);
  const [limitHit, setLimitHit] = useState(false);
  const importBlocked = blockedBy(profile, 'statement_import') || limitHit;
  /** A plan_limit 403 becomes the plan note instead of an error line. */
  const fail = (e: unknown, fallback: string) => {
    if (planLimitOf(e)) { setLimitHit(true); setError(null); return; }
    setError(e instanceof Error ? e.message : fallback);
  };

  const pick = async (f: File | null) => {
    setError(null); setPreview(null); setDone(null); setOffer(null);
    if (!f) return setFile(null);
    const kind = statementFileKind(f.name, f.type);
    if (!kind) return setError('That file type is not supported. Use a PDF statement, a camt.053 XML or a CSV export.');
    if (f.size > MAX_IMPORT_BYTES) return setError(`The file is ${kb(f.size)}; the limit is ${kb(MAX_IMPORT_BYTES)}.`);
    try {
      if (kind === 'csv') setFile({ name: f.name, kind, size: f.size, csv: await readAs(f, 'text') });
      else {
        const url = await readAs(f, 'dataUrl');
        setFile({ name: f.name, kind, size: f.size, base64: url.slice(url.indexOf(',') + 1) });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the file');
    }
  };

  const bankValue = parseNum(bankToday);
  const run = async () => {
    if (!token || !accountId) return;
    const csv = file?.csv ?? (paste.trim() ? paste : undefined);
    if (!file && !csv) return;
    setBusy(true); setError(null); setDone(null); setOffer(null);
    const currentBalance = bankToday.trim() && Number.isFinite(bankValue) ? bankValue : undefined;
    try {
      const p = await api.importPreview(
        token,
        file?.base64
          ? { accountId, format: importFormatFor(file.kind), fileBase64: file.base64, fileName: file.name, currentBalance }
          : { accountId, csv, currentBalance },
      );
      setPreview(p); setCheck(null); setRemoved(new Set()); setFilter('all');
      setCollapsed({ new: false, probable: false, logged: true });
      setChoices(initialChoices(p.rows));
      window.scrollTo({ top: 0 });
    } catch (e) {
      fail(e, 'Could not read the file');
      setPreview(null);
    } finally {
      setBusy(false);
    }
  };

  const setChoice = (line: number, patch: Partial<RowChoice>) =>
    setChoices((prev) => ({ ...prev, [line]: { ...prev[line], ...patch } }));
  const setBlock = (rows: ImportRow[], patch: Partial<RowChoice>) =>
    setChoices((prev) => {
      const next = { ...prev };
      for (const r of rows) next[r.line] = { ...next[r.line], ...patch };
      return next;
    });

  /** Ask Claude about the rows nothing matched; its verdicts only pre-set the choices. */
  const askClaude = async () => {
    if (!token || !preview) return;
    const rows = rowsForCheck(preview.rows);
    if (!rows.length) return;
    setChecking(true); setError(null);
    try {
      const res = await api.importCheck(token, {
        accountId: preview.accountId,
        rows,
        matchedIds: preview.rows.flatMap((r) => r.matchIds ?? (r.duplicateOfId ? [r.duplicateOfId] : [])),
        statementFrom: preview.statementFrom ?? null,
        statementTo: preview.statementTo ?? null,
      });
      setCheck(res);
      setChoices((prev) => {
        const next = { ...prev };
        for (const sug of res.suggestions) {
          const c = next[sug.line];
          if (!c) continue;
          if (sug.verdict === 'logged' || sug.verdict === 'suspicious') next[sug.line] = { ...c, include: false };
          else if (!c.category && sug.categoryLabel) next[sug.line] = { ...c, category: sug.categoryLabel };
        }
        return next;
      });
    } catch (e) {
      fail(e, 'The Claude check failed');
    } finally {
      setChecking(false);
    }
  };

  const removeAdjustment = async (id: string) => {
    if (!token) return;
    setBusy(true);
    try {
      await api.deleteTransaction(token, id);
      setRemoved(new Set([...removed, id]));
      toast('Adjustment removed');
      await refresh(['core']);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove it');
    } finally {
      setBusy(false);
    }
  };

  const plan = useMemo(
    () => (preview ? planCommit(preview, choices, { expense: defExp, income: defInc }) : null),
    [preview, choices, defExp, defInc],
  );

  const commit = async () => {
    if (!token || !preview || !plan || (!plan.book && !plan.fix) || plan.missingCategory) return;
    setBusy(true); setError(null);
    try {
      const res = await api.importCommit(token, plan.input);
      setDone({ booked: res.booked, fixed: plan.fix, skipped: res.skipped ?? [] });
      toast(`Imported ${res.booked} entries`);
      await refresh(['core', 'budgets', 'insights', 'planned']);
      const fresh = (await api.accounts(token)).find((a) => a.id === preview.accountId);
      setOffer(fresh ? reconcileOffer(preview, fresh.currentBalance) : null);
      setDoneTo(preview.statementTo ?? null);
      setPreview(null); setFile(null); setPaste(''); setCheck(null); setBankToday('');
      window.scrollTo({ top: 0 });
    } catch (e) {
      fail(e, 'Import failed');
    } finally {
      setBusy(false);
    }
  };

  const reconcile = async () => {
    if (!token || !offer || !done) return;
    setBusy(true);
    try {
      await api.reconcileAccount(token, accountId, offer.statementBalance, 'Balance adjustment (statement)');
      toast(offer.matches ? 'Marked as checked' : `Balance set to ${formatAmount(offer.statementBalance)}`);
      setOffer(null);
      await refresh(['core']);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reconcile');
    } finally {
      setBusy(false);
    }
  };

  const split = useMemo(() => splitImportWarnings(preview?.warnings), [preview]);
  const verdicts = useMemo(() => new Map((check?.suggestions ?? []).map((v) => [v.line, v])), [check]);
  const openRows = preview ? rowsForCheck(preview.rows).length : 0;
  const txById = useMemo(() => new Map(transactions.map((t) => [t.id, t])), [transactions]);
  const sections = useMemo(() => (preview ? importSections(preview.rows, choices) : []), [preview, choices]);
  const bal = useMemo(() => (preview ? balanceCheck(preview) : null), [preview]);
  const unread = preview?.unread ?? [];
  const cur = preview?.current ?? null;
  const missingKinds = useMemo(() => {
    if (!preview) return { expense: false, income: false };
    const out = { expense: false, income: false };
    for (const r of preview.rows) {
      const c = choices[r.line];
      if (!c?.include || c.category || effectiveStatus(r, c) !== 'new') continue;
      if (isIncoming(r)) out.income = true;
      else out.expense = true;
    }
    return out;
  }, [preview, choices]);

  return (
    <>
      <PageHead title="Import statement" sub={<><a className="link" href={href('activity')}>Activity</a> · PDF (PostFinance), camt.053 XML or CSV, up to 10 MB</>} />

      {done ? (
        <section className="panel fade-in">
          <header className="panel-head"><h2>Imported</h2><Tag tone="pos">{done.booked} booked</Tag></header>
          {done.fixed ? <p className="small">{done.fixed} logged amount{done.fixed > 1 ? 's' : ''} set to the bank amount.</p> : null}
          {done.skipped.length ? (
            <div className="small" style={{ marginTop: 6 }}>
              <div className="muted">Skipped {done.skipped.length}:</div>
              <ul className="notes small muted" style={{ marginTop: 4 }}>{done.skipped.map((s) => <li key={s.line}>line {s.line}: {s.reason}</li>)}</ul>
            </div>
          ) : null}
          {offer && account ? (
            <div className={`offer ${offer.matches ? '' : 'warn'}`}>
              {offer.matches ? (
                <>
                  <div>The statement closes at <strong className="num money">{formatAmount(offer.statementBalance)}</strong> {account.currency}, the same as {account.accountName} in Sumry.</div>
                  <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
                    <button className="btn primary" onClick={reconcile} disabled={busy}>Mark {account.accountName} as checked</button>
                    <button className="btn ghost" onClick={() => setOffer(null)}>Not now</button>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    The statement closes at <strong className="num money">{formatAmount(offer.statementBalance)}</strong>, Sumry shows <strong className="num money">{formatAmount(offer.recordedBalance)}</strong> for {account.accountName}
                    {' '}(<span className={`num money ${offer.difference < 0 ? 'neg' : 'pos'}`}>{formatSigned(offer.difference)}</span>).
                  </div>
                  <p className="tiny faint" style={{ marginTop: 4 }}>Reconciling books the difference as an adjustment so the balance matches the bank.</p>
                  <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
                    <button className="btn primary" onClick={reconcile} disabled={busy}>Reconcile to {formatAmount(offer.statementBalance)}</button>
                    <a className="btn" href={href('account', { id: accountId })}>Look at the account first</a>
                    <button className="btn ghost" onClick={() => setOffer(null)}>Not now</button>
                  </div>
                </>
              )}
            </div>
          ) : null}
          {!offer && doneTo && account ? (
            <p className="small muted" style={{ marginTop: 8 }}>This statement ends on {formatShortDate(doneTo)}, so Sumry's balance today can't be compared with its closing balance. To check {account.accountName}, compare with your banking app today.</p>
          ) : null}
          <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
            <a className="btn" href={href('activity', { account: accountId })}>See the entries</a>
            <button className="btn ghost" onClick={() => { setDone(null); setOffer(null); }}>Import another</button>
          </div>
        </section>
      ) : null}

      {!preview && !done ? (
        <Section span="" title="Statement">
          <div className="imp-upload">
            <Field label="Into account"><AccountSelect accounts={accounts} value={accountId} onChange={(v) => { setAccountId(v); setPreview(null); }} /></Field>
            <label className={`file-pick ${file ? 'has' : ''}`}>
              <input type="file" accept=".pdf,.xml,.csv,.txt,application/pdf,application/xml,text/xml,text/csv,text/plain" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
              {file ? (
                <span className="row" style={{ gap: 8, minWidth: 0 }}><Tag>{file.kind.toUpperCase()}</Tag><span className="truncate">{file.name}</span><span className="faint small" style={{ flex: '0 0 auto' }}>{kb(file.size)}</span></span>
              ) : (
                <span><strong>Choose a statement</strong><span className="small faint" style={{ display: 'block' }}>PDF, camt.053 XML or CSV</span></span>
              )}
            </label>
            <Field label={`Bank balance today · optional${account ? ` · ${account.currency}` : ''}`}>
              <input className="input lg num" inputMode="decimal" placeholder="e.g. 1'234.50" value={bankToday} onChange={(e) => setBankToday(e.target.value)} />
            </Field>
            <p className="tiny faint" style={{ marginTop: -4 }}>From your banking app. Sumry then shows what is still unlogged after the statement ends.</p>
            <button className="btn primary lg" onClick={run} disabled={busy || importBlocked || !accountId || (!file && !paste.trim()) || (bankToday.trim() !== '' && !Number.isFinite(bankValue))}>{busy ? 'Reading…' : 'Read statement'}</button>
          </div>
          <button className="link small" style={{ marginTop: 12 }} onClick={() => setShowPaste((s) => !s)}>{showPaste ? 'Hide' : '…or paste CSV text'}</button>
          {showPaste ? (
            <textarea className="input" style={{ marginTop: 8 }} value={paste} onChange={(e) => { setPaste(e.target.value); setFile(null); }} placeholder="Datum;Avisierungstext;Gutschrift in CHF;Lastschrift in CHF;…" />
          ) : null}
          <p className="tiny faint" style={{ marginTop: 10 }}>Nothing is booked until you confirm. IBANs in booking texts are masked.</p>
          {importBlocked ? <PlanNotice limit="statement_import" force={limitHit} /> : null}
          <ErrorLine>{error}</ErrorLine>
        </Section>
      ) : null}

      {preview && plan ? (
        <div className="imp-review">
          <div className="row-between wrap" style={{ gap: 8 }}>
            <span className="small muted">
              {account?.accountName ?? 'Account'}
              {preview.statementFrom || preview.statementTo ? <> · {preview.statementFrom ? formatShortDate(preview.statementFrom) : '…'} – {preview.statementTo ? formatShortDate(preview.statementTo) : '…'}</> : null}
              {' · '}{preview.rows.length} rows
            </span>
            <button className="btn sm ghost" onClick={() => { setPreview(null); setChoices({}); }} disabled={busy}>← Other file</button>
          </div>

          {bal ? (
            <section className={`check-card ${bal.ok ? 'ok' : 'off'}`}>
              <div className="check-title">{bal.ok ? '✓ Balance check OK' : `Off by ${account?.currency ?? CURRENCY} ${formatAmount(Math.abs(bal.diff))}`}</div>
              <div className="check-math small num money">
                <span>{formatAmount(bal.opening)}</span><span className="faint"> opening</span>
                <span> + {formatAmount(bal.credits)}</span><span className="faint"> in</span>
                <span> − {formatAmount(bal.debits)}</span><span className="faint"> out</span>
                <span> = {formatAmount(bal.computed)}</span>
                <span className="faint"> · statement {formatAmount(bal.closing)}</span>
              </div>
              {!bal.ok ? <p className="small" style={{ marginTop: 6 }}>{unread.length ? `${unread.length} row${unread.length > 1 ? 's' : ''} below could not be read — that is the usual cause.` : 'Usually a booking Sumry could not read. Compare the statement with the rows below.'}</p> : null}
            </section>
          ) : null}

          {cur ? (
            <section className="panel cur-card">
              <div className="cur-grid small">
                <div><span className="caption">Bank today</span><span className="num money">{formatAmount(cur.bankBalance)}</span></div>
                <div><span className="caption">Sumry</span><span className="num money">{formatAmount(cur.sumryBalance)}</span></div>
                <div><span className="caption">Gap</span><span className="num money">{formatSigned(cur.gap)}</span></div>
                <div><span className="caption">New rows explain</span><span className="num money">{formatSigned(cur.newRowsNet)}</span></div>
              </div>
              <div className={`cur-left ${Math.abs(cur.unexplained) < 0.005 ? 'pos' : ''}`}>
                {Math.abs(cur.unexplained) < 0.005
                  ? '✓ Nothing unlogged after this statement'
                  : <>Still unlogged: <strong className="num money">{formatSigned(cur.unexplained)}</strong> <span className="small faint">after {preview.statementTo ? formatShortDate(preview.statementTo) : 'the statement'}</span></>}
              </div>
            </section>
          ) : null}

          {unread.length || split.diagnostics.length ? (
            <Section span="" title={`Couldn't read${unread.length ? ` · ${unread.length}` : ''}`} className="imp-unread">
              {unread.map((u, i) => (
                <div key={`${u.line}-${i}`} className="unread-row">
                  <div className="row-between small"><strong>Line {u.line}</strong><span className="neg small">{u.reason}</span></div>
                  <pre className="mono">{u.text}</pre>
                </div>
              ))}
              {unread.length ? <p className="tiny faint">Add these by hand if they are real bookings. Text is redacted.</p> : null}
              {split.diagnostics.map((d, i) => <DiagnosticsBlock key={i} text={d} />)}
            </Section>
          ) : null}

          {split.notes.length ? <ul className="notes small muted">{split.notes.slice(0, 8).map((n, i) => <li key={i}>{n}</li>)}</ul> : null}

          {preview.aiCheckAvailable && aiAllowed(profile) && openRows > 0 ? (
            <div className="ai-check">
              <div className="small">
                {check ? <span>{check.summary || 'Claude checked the open rows.'}</span>
                  : <span><strong>{openRows}</strong> rows matched nothing. Claude can compare them with your entries around this period: different wording, a few days off, foreign currency, split payments.</span>}
              </div>
              <button className="btn" style={{ marginTop: 10 }} onClick={askClaude} disabled={checking || busy}>{checking ? 'Claude is checking…' : check ? 'Check again' : 'Check with Claude'}</button>
              {!check ? <p className="tiny faint" style={{ marginTop: 6 }}>Sends the open rows (IBANs masked) and your entries on this account from that period to Claude. Nothing is booked or changed without you.</p> : null}
              {check?.adjustments.filter((a) => !removed.has(a.id)).map((a) => {
                const t = txById.get(a.id);
                return (
                  <div key={a.id} className="offer warn" style={{ marginTop: 10 }}>
                    <div className="small">
                      <strong>Adjustment would count twice:</strong>{' '}
                      {t ? <>{t.description || 'Balance adjustment'} · {formatShortDate(t.date)} · <span className="num money">{formatSigned(t.kind === 'INCOME' ? t.amount : -t.amount)}</span></> : 'an adjustment'}
                    </div>
                    <div className="tiny faint" style={{ marginTop: 2 }}>{a.note}</div>
                    <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
                      <button className="btn sm danger" onClick={() => removeAdjustment(a.id)} disabled={busy}>Remove adjustment</button>
                      <span className="tiny faint">Only if you book the rows it covered.</span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {preview.rows.length ? (
            <>
              <div className="imp-chips" role="group" aria-label="Show">
                <button className="chip big" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All {preview.rows.length}</button>
                {sections.map((s) => (
                  <button key={s.status} className="chip big" aria-pressed={filter === s.status} onClick={() => { setFilter(s.status); setCollapsed((c) => ({ ...c, [s.status]: false })); }}>
                    <i className={`sdot ${STATUS[s.status].tone}`} />{STATUS[s.status].chip} {s.rows.length}
                  </button>
                ))}
              </div>

              {sections.filter((s) => s.rows.length && (filter === 'all' || filter === s.status)).map((s) => {
                const isOpen = !collapsed[s.status] || filter === s.status;
                const selected = s.status === 'new' ? s.rows.filter((r) => choices[r.line]?.include).length : 0;
                return (
                  <section key={s.status} className={`imp-section ${STATUS[s.status].tone}`}>
                    <button className="imp-section-head" aria-expanded={isOpen} onClick={() => setCollapsed((c) => ({ ...c, [s.status]: isOpen }))}>
                      <i className={`sdot ${STATUS[s.status].tone}`} />
                      <span className="grow">{STATUS[s.status].title}</span>
                      <span className="small faint">{s.status === 'new' ? `${selected} of ${s.rows.length} selected` : s.rows.length}</span>
                      <span className="faint" aria-hidden>{isOpen ? '−' : '+'}</span>
                    </button>
                    {isOpen ? (
                      <div className="imp-blocks">
                        {s.blocks.map((b) => (
                          <Block
                            key={b.key}
                            block={b}
                            status={s.status}
                            choices={choices}
                            categories={categories}
                            verdicts={verdicts}
                            defaults={{ expense: defExp, income: defInc }}
                            setChoice={setChoice}
                            setBlock={setBlock}
                          />
                        ))}
                      </div>
                    ) : null}
                  </section>
                );
              })}

              {missingKinds.expense || missingKinds.income || defExp || defInc ? (
                <div className="field-row">
                  {missingKinds.expense || defExp ? <Field label="Uncategorised spending goes to"><CategorySelect categories={categories} type="EXPENSE" value={defExp} onChange={setDefExp} allowEmpty="— pick —" /></Field> : null}
                  {missingKinds.income || defInc ? <Field label="Uncategorised income goes to"><CategorySelect categories={categories} type="INCOME" value={defInc} onChange={setDefInc} allowEmpty="— pick —" /></Field> : null}
                </div>
              ) : null}

              <ErrorLine>{error}</ErrorLine>

              <div className="imp-bar">
                <div className="small imp-bar-text">
                  <strong>{plan.book}</strong> to book
                  {plan.pending ? <span className="warn-text"> · {plan.pending} to confirm</span> : null}
                  {plan.missingCategory ? <span className="neg"> · {plan.missingCategory} need a category</span> : null}
                </div>
                {plan.missingCategory ? (
                  <button className="btn lg" onClick={() => { setFilter('all'); setCollapsed((c) => ({ ...c, new: false })); window.setTimeout(() => document.querySelector('.imp-cat.uncat select')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50); }}>
                    Pick {plan.missingCategory} categor{plan.missingCategory === 1 ? 'y' : 'ies'}
                  </button>
                ) : (
                <button className="btn primary lg" onClick={commit} disabled={busy || (!plan.book && !plan.fix)}>
                  {busy ? 'Booking…' : plan.book ? `Book ${plan.book} row${plan.book === 1 ? '' : 's'}${plan.fix ? ` + fix ${plan.fix} amount${plan.fix === 1 ? '' : 's'}` : ''}` : plan.fix ? `Fix ${plan.fix} amount${plan.fix === 1 ? '' : 's'}` : 'Nothing to book'}
                </button>
                )}
              </div>
            </>
          ) : (
            <p className="small muted">No bookings were found in this file.{split.diagnostics.length ? ' The block above shows what the parser saw.' : ''}</p>
          )}
        </div>
      ) : null}
    </>
  );
}

type BlockProps = {
  block: RowBlock;
  status: ImportStatus;
  choices: Record<number, RowChoice>;
  categories: Category[];
  verdicts: Map<number, ImportCheckSuggestion>;
  defaults: { expense: string; income: string };
  setChoice: (line: number, patch: Partial<RowChoice>) => void;
  setBlock: (rows: ImportRow[], patch: Partial<RowChoice>) => void;
};

/** One row, or the rows of one group under the reason they belong together. */
function Block({ block, status, choices, categories, verdicts, defaults, setChoice, setBlock }: BlockProps) {
  const grouped = block.rows.length > 1;
  const inner = block.rows.map((r) =>
    status === 'new' ? (
      <NewRow key={r.line} r={r} c={choices[r.line]} categories={categories} verdict={verdicts.get(r.line)} defaults={defaults} setChoice={setChoice} />
    ) : (
      <MatchRow key={r.line} r={r} status={status} compact={grouped} />
    ),
  );
  const actions = status === 'new' ? null : <MatchActions rows={block.rows} status={status} choice={choices[block.rows[0].line]} setBlock={setBlock} />;
  if (!grouped) {
    return (
      <div className={`imp-card ${status} ${status === 'new' && !choices[block.rows[0].line]?.include ? 'off' : ''}`}>
        {inner}
        {status === 'probable' ? <MatchInfo r={block.rows[0]} /> : null}
        {actions}
      </div>
    );
  }
  return (
    <div className={`imp-card imp-group ${status}`}>
      {block.reason ? <div className="imp-group-head small"><span className="caption">together</span> {block.reason}</div> : null}
      <div className="imp-group-rows">{inner}</div>
      {status === 'probable' ? <MatchInfo r={block.rows[0]} rows={block.rows} group /> : null}
      {actions}
    </div>
  );
}

function Amount({ r }: { r: ImportRow }) {
  const inc = isIncoming(r);
  return <span className={`imp-amt amount money ${inc ? 'pos' : ''}`}>{inc ? '+' : '−'}{formatAmount(r.amount)}</span>;
}

/** A row the user books: text, category, paid for someone, repayment chip. */
function NewRow({ r, c, categories, verdict, defaults, setChoice }: {
  r: ImportRow; c: RowChoice | undefined; categories: Category[]; verdict?: ImportCheckSuggestion; defaults: { expense: string; income: string };
  setChoice: (line: number, patch: Partial<RowChoice>) => void;
}) {
  if (!c) return null;
  const inc = isIncoming(r);
  const fx = fxNote(r);
  const fallback = inc ? defaults.income : defaults.expense;
  const uncat = c.include && !c.category && !fallback;
  const repayValue = c.repay?.amount ?? 0;
  return (
    <div className="imp-row">
      <div className="imp-top">
        <label className="imp-check" aria-label="Book this row">
          <input type="checkbox" checked={c.include} onChange={(e) => setChoice(r.line, { include: e.target.checked })} />
        </label>
        <div className="imp-main">
          <div className="imp-meta tiny faint">
            <span title={r.bookingDate ? `booked ${formatShortDate(r.bookingDate)}` : undefined}>{formatShortDate(r.date)}</span>
            {r.merchant ? <span className="truncate"> · {r.merchant}</span> : null}
            {r.currencyMismatch ? <> <Tag tone="neg">{r.currency}</Tag></> : null}
            {verdict?.verdict === 'logged' ? <> <Tag tone="accent">Claude: logged</Tag></> : null}
            {verdict?.verdict === 'suspicious' ? <> <Tag tone="neg">Claude: check</Tag></> : null}
            {verdict?.verdict === 'new' ? <> <Tag tone="pos">Claude: new</Tag></> : null}
          </div>
          <input
            className="imp-desc"
            value={c.description}
            onChange={(e) => setChoice(r.line, { description: e.target.value })}
            aria-label="Description"
            disabled={!c.include}
          />
          {fx ? <div className="tiny muted">{fx}</div> : null}
          {c.verdict === 'rejected' && rowStatus(r) !== 'new' ? (
            <button type="button" className="link tiny" style={{ alignSelf: 'flex-start' }} onClick={() => setChoice(r.line, { verdict: 'pending', include: false })}>
              Not a match for {r.matchNote ?? 'the logged entry'} · undo
            </button>
          ) : null}
          {verdict && verdict.verdict !== 'new' ? <div className="tiny faint">{verdict.reason}</div> : null}
        </div>
        <Amount r={r} />
      </div>
      {c.include ? (
        <div className="imp-body">
          <div className={uncat ? 'imp-cat uncat' : 'imp-cat'}>
            <CategorySelect
              categories={categories}
              type={inc ? 'INCOME' : 'EXPENSE'}
              value={c.category}
              onChange={(v) => setChoice(r.line, { category: v })}
              allowEmpty={fallback ? `default (${fallback})` : 'Category…'}
            />
          </div>
          {r.kind === 'EXPENSE' ? (
            <div className="imp-repay">
              <Switch
                checked={Boolean(c.repay)}
                onChange={(on) => setChoice(r.line, { repay: on ? { person: r.repay?.person ?? '', amount: r.repay?.amount ?? r.amount } : null })}
                label={<span>Paid for someone{r.repay && c.repay && c.repay.person === r.repay.person ? <span className="faint"> · rule</span> : null}</span>}
              />
              {c.repay ? (
                <div className="imp-repay-fields">
                  <PersonInput value={c.repay.person} onChange={(v) => setChoice(r.line, { repay: { ...c.repay!, person: v } })} id={`people-${r.line}`} />
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      className="input lg num"
                      inputMode="decimal"
                      aria-label="Amount paid back"
                      value={Number.isFinite(repayValue) ? String(repayValue) : ''}
                      onChange={(e) => { const v = parseNum(e.target.value); setChoice(r.line, { repay: { ...c.repay!, amount: Number.isFinite(v) ? v : 0 } }); }}
                    />
                    <button type="button" className="btn" onClick={() => setChoice(r.line, { repay: { ...c.repay!, amount: repayQuick(r.amount, 'half') } })}>Half</button>
                    <button type="button" className="btn" onClick={() => setChoice(r.line, { repay: { ...c.repay!, amount: repayQuick(r.amount, 'all') } })}>All</button>
                  </div>
                  {repayValue > r.amount + 0.005 ? <span className="tiny neg">More than the row; {formatAmount(r.amount)} is booked.</span> : <span className="tiny faint">Your share: {formatAmount(Math.max(0, cents(r.amount - repayValue)))}</span>}
                </div>
              ) : null}
            </div>
          ) : null}
          {inc && r.settle?.receivableIds?.length ? (
            <button type="button" className="settle-chip" aria-pressed={c.settle} onClick={() => setChoice(r.line, { settle: !c.settle })}>
              <span className="grow">{r.settle.label || `Repayment from ${r.settle.person}?`}</span>
              <span className="settle-tick" aria-hidden>{c.settle ? '✓' : ''}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** A row that matched something already in Sumry. */
function MatchRow({ r, status, compact }: { r: ImportRow; status: ImportStatus; compact?: boolean }) {
  const fx = fxNote(r);
  return (
    <div className={`imp-row match ${compact ? 'compact' : ''}`}>
      <div className="imp-top">
        <div className="imp-main">
          <div className="imp-meta tiny faint">{formatShortDate(r.date)}{fx ? ` · ${fx}` : ''}</div>
          <div className="truncate">{maskIbansIn(r.description)}</div>
          {status === 'logged' && r.matchNote && !compact ? <div className="tiny faint truncate">= {r.matchNote}</div> : null}
        </div>
        <Amount r={r} />
      </div>
    </div>
  );
}

function MatchInfo({ r, rows, group }: { r: ImportRow; rows?: ImportRow[]; group?: boolean }) {
  const parts: string[] = [];
  if (r.reason && !group) parts.push(r.reason);
  if (r.diff != null && Math.abs(r.diff) >= 0.005) {
    // Rows in a group share one diff against one entry: compare the group's total.
    const bank = bankAmount(r, rows ?? [r]);
    parts.push(`bank ${formatAmount(bank)} vs logged ${formatAmount(bank - r.diff)}`);
  }
  if (!parts.length && !(r.matchNote && !group)) return null;
  return (
    <div className="small imp-why">
      {r.matchNote && !group ? <div>Matches <strong>{r.matchNote}</strong></div> : null}
      {parts.length ? <div className="muted">{parts.join(' · ')}</div> : null}
    </div>
  );
}

/** Confirm / Not this for probable rows, Book anyway for logged ones; a group moves as one. */
function MatchActions({ rows, status, choice, setBlock }: { rows: ImportRow[]; status: ImportStatus; choice: RowChoice | undefined; setBlock: (rows: ImportRow[], patch: Partial<RowChoice>) => void }) {
  const r = rows[0];
  if (status === 'logged') {
    return (
      <div className="imp-actions quiet">
        <button className="btn sm ghost" onClick={() => setBlock(rows, { verdict: 'rejected', include: true })}>Not logged · book it</button>
      </div>
    );
  }
  if (choice?.verdict === 'confirmed') {
    return (
      <div className="imp-actions">
        <span className="small pos grow">✓ Confirmed{r.diff != null && Math.abs(r.diff) >= 0.005 && rows.length === 1 ? ` · logged amount becomes ${formatAmount(r.amount)}` : ''}</span>
        <button className="btn sm ghost" onClick={() => setBlock(rows, { verdict: 'pending' })}>Undo</button>
      </div>
    );
  }
  return (
    <div className="imp-actions">
      <button className="btn primary" onClick={() => setBlock(rows, { verdict: 'confirmed' })}>Confirm</button>
      <button className="btn" onClick={() => setBlock(rows, { verdict: 'rejected', include: true })}>Not this</button>
    </div>
  );
}

/** The backend's redacted parser output, ready to hand to whoever adapts the parser. */
function DiagnosticsBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  return (
    <div className="diag">
      <div className="row-between" style={{ marginBottom: 6 }}>
        <div>
          <strong className="small">Redacted diagnostics</strong>
          <span className="tag pos" style={{ marginLeft: 8 }}>safe to paste to an agent</span>
        </div>
        <button className="btn sm" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
      <p className="tiny faint" style={{ marginBottom: 6 }}>Sumry could not read this layout. IBANs, account and card numbers, the holder's name and address were removed before this left the server; dates, amounts and booking texts stay so the parser can be fixed.</p>
      <pre className="mono">{text}</pre>
    </div>
  );
}

