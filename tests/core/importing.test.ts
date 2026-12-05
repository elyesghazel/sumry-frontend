import { describe, expect, it } from 'vitest';
import {
  balanceCheck,
  fxNote,
  importFormatFor,
  importSections,
  initialChoices,
  planCommit,
  bankAmount,
  reconcileOffer,
  rowStatus,
  rowsForCheck,
  splitImportWarnings,
  statementFileKind,
  type ImportPreview,
  type ImportRow,
} from '../../core';

describe('statementFileKind', () => {
  it('reads the extension first, then the mime type', () => {
    expect(statementFileKind('Kontoauszug.PDF')).toBe('pdf');
    expect(statementFileKind('camt053.xml')).toBe('xml');
    expect(statementFileKind('export.csv')).toBe('csv');
    expect(statementFileKind('statement', 'application/pdf')).toBe('pdf');
    expect(statementFileKind('photo.jpg', 'image/jpeg')).toBeNull();
  });

  it('maps a kind to the format sent to the backend', () => {
    expect(importFormatFor('pdf')).toBe('postfinance-pdf');
    expect(importFormatFor('xml')).toBe('camt053');
    expect(importFormatFor('csv')).toBe('auto');
  });
});

describe('splitImportWarnings', () => {
  it('separates the redacted diagnostics block from plain notes', () => {
    const block = 'Diagnostics, redacted (PDF text, first 2 of 2 lines):\nKontoinhaber: [hidden]\n01.11.26 Coop 12.50';
    const r = splitImportWarnings(['Line 4: no amount', block]);
    expect(r.notes).toEqual(['Line 4: no amount']);
    expect(r.diagnostics).toEqual([block]);
    expect(splitImportWarnings(undefined)).toEqual({ notes: [], diagnostics: [] });
  });
});

describe('reconcileOffer', () => {
  it('compares the closing balance with the account', () => {
    expect(reconcileOffer({ statementClosingBalance: null }, 10)).toBeNull();
    expect(reconcileOffer({ statementClosingBalance: 612.4 }, 600)).toEqual({
      statementBalance: 612.4,
      recordedBalance: 600,
      difference: 12.4,
      matches: false,
    });
    expect(reconcileOffer({ statementClosingBalance: 100.001 }, 100)?.matches).toBe(true);
  });
});

describe('older statements', () => {
  const today = new Date('2026-11-13T14:00:00');
  it('does not offer a reconcile against a closing balance from weeks ago', () => {
    expect(reconcileOffer({ statementClosingBalance: 475.09, statementTo: '2026-10-31' }, 352.97, today)).toBeNull();
  });
  it('still offers it for a statement that ended a day ago', () => {
    expect(reconcileOffer({ statementClosingBalance: 100, statementTo: '2026-11-12' }, 90, today)?.difference).toBe(10);
  });
  it('lists only unmatched rows for the Claude check', () => {
    const row = { line: 1, date: '2026-10-01', description: 'x', rawDescription: 'x', amount: 5, kind: 'EXPENSE' as const, currency: null, categoryLabel: null, duplicate: false, duplicateOfId: null, currencyMismatch: false };
    expect(rowsForCheck([row, { ...row, line: 2, duplicate: true }]).map((r) => r.line)).toEqual([1]);
  });
});

describe('import review (v2)', () => {
  const row = (over: Partial<ImportRow> = {}): ImportRow => ({
    line: 1,
    date: '2026-11-03',
    description: 'COOP-4512 ZUERICH',
    rawDescription: 'COOP-4512 ZUERICH',
    amount: 23.4,
    kind: 'EXPENSE',
    currency: 'CHF',
    categoryLabel: 'Groceries',
    duplicate: false,
    duplicateOfId: null,
    currencyMismatch: false,
    ...over,
  });
  const preview = (rows: ImportRow[], over: Partial<ImportPreview> = {}): ImportPreview => ({
    format: 'postfinance-pdf',
    accountId: 'pf',
    accountCurrency: 'CHF',
    rows,
    newCount: 0,
    duplicateCount: 0,
    uncategorisedCount: 0,
    warnings: [],
    statementClosingBalance: null,
    ...over,
  });

  it('falls back to duplicate when the server sends no status', () => {
    expect(rowStatus({ duplicate: true })).toBe('logged');
    expect(rowStatus({ duplicate: false })).toBe('new');
    expect(rowStatus({ duplicate: true, status: 'probable' })).toBe('probable');
  });

  it('describes FX rows', () => {
    expect(fxNote({ original: { amount: 21.62, currency: 'USD' }, fee: 0.28 })).toBe('USD 21.62 + fee 0.28');
    expect(fxNote({ original: { amount: 5, currency: 'EUR' }, fee: null })).toBe('EUR 5.00');
    expect(fxNote({})).toBeNull();
  });

  it('checks the balance from the server block or the old fields', () => {
    const p = preview([row({ amount: 10 }), row({ line: 2, kind: 'INCOME', amount: 100 })], {
      statementOpeningBalance: 50,
      statementClosingBalance: 140,
    });
    expect(balanceCheck(p)).toEqual({ opening: 50, credits: 100, debits: 10, computed: 140, closing: 140, diff: 0, ok: true });
    const off = balanceCheck({ ...p, balance: { opening: 50, credits: 100, debits: 10, computedClosing: 140, closing: 152.35, diff: 12.35, ok: false } });
    expect(off?.ok).toBe(false);
    expect(off?.diff).toBe(12.35);
    expect(balanceCheck(preview([]))).toBeNull();
  });

  it('groups rows by status and keeps groups together', () => {
    const rows = [
      row({ line: 1 }),
      row({ line: 2, duplicate: true, status: 'probable', group: 'g1', amount: 3, reason: 'sum of 2 rows', matchNote: 'ADs · 3 Nov' }),
      row({ line: 3, duplicate: true, status: 'logged' }),
      row({ line: 4, duplicate: true, status: 'probable', group: 'g1', amount: 2.04 }),
    ];
    const choices = initialChoices(rows);
    const [fresh, probable, logged] = importSections(rows, choices);
    expect(fresh.rows.map((r) => r.line)).toEqual([1]);
    expect(probable.blocks).toHaveLength(1);
    expect(probable.blocks[0].rows.map((r) => r.line)).toEqual([2, 4]);
    expect(probable.blocks[0].reason).toBe('2 rows · 5.04 = ADs · 3 Nov · sum of 2 rows');
    expect(logged.rows.map((r) => r.line)).toEqual([3]);
    // "Not this" moves a probable row to new.
    const rejected = { ...choices, 2: { ...choices[2], verdict: 'rejected' as const, include: true } };
    expect(importSections(rows, rejected)[0].rows.map((r) => r.line)).toEqual([1, 2]);
  });

  it('plans the commit with repay, settle, notes and adjustments', () => {
    const rows = [
      row({ line: 1, description: 'AS MOTO SPORT CH12 3456 7890 1234 5678 9', amount: 146, repay: { person: 'Levin', amount: 146, ruleId: 'r' } }),
      row({ line: 2, kind: 'INCOME', description: 'TWINT ALAA ISMAIL', amount: 23.5, categoryLabel: null, settle: { receivableIds: ['rc1'], person: 'Mama', total: 23.5, label: 'Repayment for Alaa Ismail 17 Nov?' } }),
      row({ line: 3, description: 'PAYPAL *FACEBOOK', amount: 5.08, original: { amount: 5, currency: 'EUR' }, fee: 0.08, duplicate: true, status: 'probable', diff: 0.08, matchIds: ['e9'] }),
      row({ line: 4, duplicate: true, status: 'probable', diff: 0.05, matchIds: ['e10'] }),
      row({ line: 5, duplicate: true, status: 'logged' }),
    ];
    const c = initialChoices(rows);
    c[2] = { ...c[2], settle: true };
    c[3] = { ...c[3], verdict: 'confirmed' };
    const plan = planCommit(preview(rows), c, { income: 'Other income' });
    expect(plan.book).toBe(2);
    expect(plan.fix).toBe(1);
    expect(plan.pending).toBe(1);
    expect(plan.missingCategory).toBe(0);
    expect(plan.input.adjust).toEqual([{ entryId: 'e9', amount: 5.08 }]);
    expect(plan.input.rows[0]).toMatchObject({ line: 1, repay: { person: 'Levin', amount: 146 } });
    expect(plan.input.rows[0].description).not.toContain('3456');
    expect(plan.input.rows[1]).toMatchObject({ line: 2, settle: { receivableIds: ['rc1'] } });
    // Rejecting the FX match books it with its note instead.
    c[3] = { ...c[3], verdict: 'rejected', include: true };
    const again = planCommit(preview(rows), c, { income: 'Other income' });
    expect(again.fix).toBe(0);
    expect(again.input.adjust).toBeUndefined();
    expect(again.input.rows.find((r) => r.line === 3)?.note).toBe('EUR 5.00 + fee 0.08');
  });

  it('sets a summed entry to the group total when a group is confirmed', () => {
    // Four Meta charges 12.71 logged as one 12.54 entry; every row carries the group's diff.
    const g = (line: number, amount: number) => row({ line, amount, duplicate: true, status: 'probable', group: 'g1', diff: 0.17, matchIds: ['e1'] });
    const rows = [g(1, 3.57), g(2, 2.03), g(3, 2.03), g(4, 5.08)];
    expect(bankAmount(rows[0], rows)).toBe(12.71);
    const c = initialChoices(rows);
    for (const r of rows) c[r.line] = { ...c[r.line], verdict: 'confirmed' };
    expect(planCommit(preview(rows), c).input.adjust).toEqual([{ entryId: 'e1', amount: 12.71 }]);
  });

  it('counts rows still missing a category', () => {
    const rows = [row({ categoryLabel: null }), row({ line: 2, kind: 'INCOME', categoryLabel: null })];
    expect(planCommit(preview(rows), initialChoices(rows)).missingCategory).toBe(2);
    expect(planCommit(preview(rows), initialChoices(rows), { expense: 'Misc' }).missingCategory).toBe(1);
  });
});
