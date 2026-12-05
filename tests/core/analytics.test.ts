import { describe, expect, it } from 'vitest';
import {
  accountDelta,
  calendarHeat,
  categoryBreakdown,
  monthlySeries,
  ownBaseOf,
  sankeyData,
  spendBuckets,
  totals,
  yearOverYear,
  type Account,
  type Range,
  type Transaction,
} from '../../core';

const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: 't',
  amount: 100,
  description: null,
  categoryId: null,
  categoryLabel: 'Food',
  kind: 'EXPENSE',
  transferGroupId: null,
  date: '2026-11-15T12:00:00',
  userAccountId: 'a1',
  userId: 'u',
  balanceBefore: null,
  balanceAfter: null,
  currency: 'CHF',
  fxRate: 1,
  baseAmount: 100,
  ...over,
});

const november: Range = { from: new Date('2026-11-01T00:00:00'), to: new Date('2026-11-30T23:59:59'), label: 'Nov', days: 30 };

describe('ownBaseOf', () => {
  it('falls back to the base amount on older servers', () => {
    expect(ownBaseOf(tx())).toBe(100);
    expect(ownBaseOf(tx({ ownAmount: undefined, baseAmount: 90 }))).toBe(90);
  });

  it('counts only the own share, scaled to base currency', () => {
    expect(ownBaseOf(tx({ ownAmount: 40 }))).toBe(40);
    // EUR 100 booked at 0.95: own EUR 50 is CHF 47.50.
    expect(ownBaseOf(tx({ currency: 'EUR', baseAmount: 95, ownAmount: 50 }))).toBeCloseTo(47.5);
    expect(ownBaseOf(tx({ ownAmount: 0 }))).toBe(0);
  });

  it('clamps nonsense to 0..amount', () => {
    expect(ownBaseOf(tx({ ownAmount: -5 }))).toBe(0);
    expect(ownBaseOf(tx({ ownAmount: 500 }))).toBe(100);
  });
});

describe('analytics use the own share', () => {
  // Paid 146 at the moto shop, Levin pays all of it back; Mama sends 23.50 that settles a debt.
  const list = [
    tx({ id: 'moto', amount: 146, baseAmount: 146, ownAmount: 0, reimbursable: 146, categoryLabel: 'Moto' }),
    tx({ id: 'coop', amount: 30, baseAmount: 30, ownAmount: 30, categoryLabel: 'Food' }),
    tx({ id: 'lohn', kind: 'INCOME', amount: 1724.35, baseAmount: 1724.35, ownAmount: 1724.35, categoryLabel: 'Salary' }),
    tx({ id: 'twint', kind: 'INCOME', amount: 23.5, baseAmount: 23.5, ownAmount: 0, repayment: 23.5, categoryLabel: 'Other income' }),
  ];

  it('totals', () => {
    const t = totals(list, november);
    expect(t.expense).toBe(30);
    expect(t.income).toBeCloseTo(1724.35);
  });

  it('categoryBreakdown drops what was paid back', () => {
    const slices = categoryBreakdown(list, november);
    expect(slices.find((s) => s.label === 'Food')?.value).toBe(30);
    expect(slices.find((s) => s.label === 'Moto')?.value ?? 0).toBe(0);
  });

  it('spendBuckets and calendarHeat', () => {
    expect(spendBuckets(list, november).reduce((s, b) => s + b.value, 0)).toBe(30);
    const heat = calendarHeat(list, 8, new Date('2026-11-20T12:00:00'));
    expect(heat.cells.reduce((s, c) => s + c.value, 0)).toBe(30);
  });

  it('monthlySeries and yearOverYear', () => {
    const now = new Date();
    const here = list.map((t) => ({ ...t, date: new Date(now.getFullYear(), now.getMonth(), 1, 12).toISOString() }));
    const last = monthlySeries(here, 1)[0];
    expect(last.expense).toBe(30);
    expect(last.income).toBeCloseTo(1724.35);
    expect(yearOverYear(here, now)[now.getMonth()].current).toBe(30);
  });

  it('sankey flows', () => {
    const s = sankeyData(list, november, () => null, () => '#fff');
    const into = s.links.filter((l) => s.nodes[l.target].name === 'Income').reduce((a, l) => a + l.value, 0);
    expect(into).toBeCloseTo(1724.35);
  });

  it('balances still move by the full amount', () => {
    const account = { id: 'a1' } as Account;
    expect(accountDelta(account, list, november)).toBeCloseTo(-146 - 30 + 1724.35 + 23.5);
  });
});
