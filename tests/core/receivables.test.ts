import { describe, expect, it } from 'vitest';
import {
  createApi,
  expectedBack,
  formatCompact,
  groupByPerson,
  knownPeople,
  owedMarker,
  repayQuick,
  bookedInto,
  defaultDepositAccount,
  settleInput,
  shareLabel,
  type FetchLike,
  type Receivable,
} from '../../core';

const rec = (over: Partial<Receivable> = {}): Receivable => ({
  id: 'r1',
  transactionId: 't1',
  person: 'Levin',
  amount: 146,
  settled: 0,
  open: 146,
  status: 'OPEN',
  note: null,
  createdAt: '2026-12-04T10:00:00',
  transaction: { id: 't1', date: '2026-12-04', description: 'AS Moto Sport', amount: 146, categoryLabel: 'Moto', accountId: 'a1', accountName: 'PostFinance' },
  settlements: [],
  ...over,
});

describe('receivable helpers', () => {
  it('formats short amounts', () => {
    expect(formatCompact(146)).toBe('146');
    expect(formatCompact(23.5)).toBe('23.50');
  });

  it('quick repay amounts', () => {
    expect(repayQuick(29.95, 'half')).toBe(14.98);
    expect(repayQuick(29.95, 'all')).toBe(29.95);
    expect(repayQuick(Number.NaN, 'all')).toBe(0);
  });

  it('merges people case-insensitively, first spelling wins, most used first', () => {
    const people = knownPeople(
      { totalOpen: 0, people: [{ person: 'Mama', open: 23.5, count: 3 }], items: [] },
      [{ receivables: [{ id: 'x', person: 'levin', amount: 5, open: 5 }] }, { receivables: [{ id: 'y', person: 'mama', amount: 1, open: 0 }] }],
      [{ person: 'Levin' }],
    );
    expect(people).toEqual(['Mama', 'levin']);
  });

  it('groups by person, biggest debt first', () => {
    const groups = groupByPerson([
      rec(),
      rec({ id: 'r2', person: 'Mama', amount: 23.5, open: 23.5 }),
      rec({ id: 'r3', person: 'levin', amount: 10, open: 0, settled: 10, status: 'SETTLED' }),
    ]);
    expect(groups.map((g) => [g.person, g.open, g.items.length])).toEqual([
      ['Levin', 146, 2],
      ['Mama', 23.5, 1],
    ]);
  });

  it('marks ledger rows', () => {
    expect(owedMarker({})).toBeNull();
    expect(owedMarker({ receivables: [] })).toBeNull();
    expect(owedMarker({ receivables: [{ id: 'a', person: 'Levin', amount: 146, open: 146 }] })).toEqual({ text: 'owed: Levin 146', open: true });
    expect(owedMarker({ receivables: [{ id: 'a', person: 'Levin', amount: 50, open: 50 }, { id: 'b', person: 'Mama', amount: 20, open: 0 }] })!.text).toBe('owed: Levin 50');
    expect(owedMarker({ receivables: [{ id: 'b', person: 'Mama', amount: 20, open: 0 }] })).toEqual({ text: 'paid back: Mama', open: false });
  });

  it('expected back and share labels', () => {
    expect(expectedBack(null)).toBe(0);
    expect(expectedBack({ totalOpen: 169.5, people: [], items: [] })).toBe(169.5);
    expect(shareLabel(1)).toBe('all');
    expect(shareLabel(0.5)).toBe('50%');
  });
});

describe('receivables api', () => {
  function fakeApi(response: unknown) {
    const calls: { url: string; method: string; body?: string }[] = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      return { ok: true, status: 200, text: async () => JSON.stringify(response) };
    };
    return { api: createApi({ baseUrl: 'https://sumry.test', fetch }), calls };
  }

  it('lists by status and settles with allocations', async () => {
    const { api, calls } = fakeApi({});
    await api.receivables('tok', 'settled');
    await api.settleReceivables('tok', { transactionId: 'in1', allocations: [{ receivableId: 'r1' }] });
    await api.undoSettlement('tok', 's1');
    await api.testRepayRule('tok', 'TWINT ALAA ISMAIL');
    expect(calls[0]).toMatchObject({ url: 'https://sumry.test/api/receivables?status=settled', method: 'GET' });
    expect(calls[1]).toMatchObject({ url: 'https://sumry.test/api/receivables/settle', method: 'POST' });
    expect(JSON.parse(calls[1].body!)).toEqual({ transactionId: 'in1', allocations: [{ receivableId: 'r1' }] });
    expect(calls[2]).toMatchObject({ url: 'https://sumry.test/api/receivables/settlements/s1', method: 'DELETE' });
    expect(calls[3].url).toBe('https://sumry.test/api/receivables/rules/test?description=TWINT%20ALAA%20ISMAIL');
  });

  it('reads and replaces a person\'s bank names', async () => {
    const { api, calls } = fakeApi([]);
    await api.receivablePeople('tok');
    await api.setPersonAliases('tok', 'Mama Ismail', ['ismail alaa']);
    expect(calls[0]).toMatchObject({ url: 'https://sumry.test/api/receivables/people', method: 'GET' });
    expect(calls[1]).toMatchObject({ url: 'https://sumry.test/api/receivables/people/Mama%20Ismail', method: 'PUT' });
    expect(JSON.parse(calls[1].body!)).toEqual({ aliases: ['ismail alaa'] });
  });

  it('sends repay with a new entry', async () => {
    const { api, calls } = fakeApi({});
    await api.createTransaction('tok', { amount: 146, description: 'AS Moto Sport', categoryLabel: 'Moto', date: '2026-12-04T12:00:00Z', userAccountId: 'a1', repay: { person: 'Levin', share: 1 } });
    expect(JSON.parse(calls[0].body!).repay).toEqual({ person: 'Levin', share: 1 });
  });
});

describe('mark paid request', () => {
  const two = [rec({ id: 'r1', open: 146 }), rec({ id: 'r2', open: 20, transaction: { ...rec().transaction!, id: 't2', accountId: 'a2' } })];

  it('books a single partial payment on the chosen account, letting the server pick the category', () => {
    expect(settleInput([rec()], { kind: 'account', accountId: 'a1', categoryLabel: '  ', date: '2026-12-06' }, { amount: 100.004 })).toEqual({
      allocations: [{ receivableId: 'r1', amount: 100 }],
      note: null,
      deposit: { accountId: 'a1', date: '2026-12-06' },
    });
  });

  it('sends a picked category and settles all open items in full for All paid', () => {
    const settled = rec({ id: 'r3', open: 0, status: 'SETTLED' });
    expect(settleInput([...two, settled], { kind: 'account', accountId: 'a1', categoryLabel: 'Rückzahlung' }, { amount: 5, note: ' TWINT ' })).toEqual({
      allocations: [{ receivableId: 'r1' }, { receivableId: 'r2' }],
      note: 'TWINT',
      deposit: { accountId: 'a1', categoryLabel: 'Rückzahlung' },
    });
  });

  it('uses an existing incoming entry without booking anything', () => {
    const body = settleInput([rec()], { kind: 'entry', transactionId: 'in1' });
    expect(body).toEqual({ transactionId: 'in1', allocations: [{ receivableId: 'r1' }], note: null });
    expect(body).not.toHaveProperty('deposit');
  });

  it('books nothing when forgiven', () => {
    const body = settleInput([rec()], { kind: 'forgiven', date: '2026-12-01' }, { amount: 146 });
    expect(body).toEqual({ transactionId: null, allocations: [{ receivableId: 'r1', amount: 146 }], note: null, date: '2026-12-01' });
    expect(body).not.toHaveProperty('deposit');
  });

  it('defaults the deposit account to the expense account, else the same currency', () => {
    expect(defaultDepositAccount([rec()], [{ id: 'a0', currency: 'CHF' }, { id: 'a1', currency: 'CHF' }])).toBe('a1');
    const eur = rec({ transaction: { ...rec().transaction!, accountId: 'gone', currency: 'EUR' } });
    expect(defaultDepositAccount([eur], [{ id: 'a0', currency: 'CHF' }, { id: 'a9', currency: 'eur' }])).toBe('a9');
    expect(defaultDepositAccount([rec({ transaction: null })], [{ id: 'a0', currency: 'CHF' }])).toBe('a0');
    expect(defaultDepositAccount([rec()], [])).toBeNull();
  });

  it('reads back where the server booked it', () => {
    const answer = rec({ settlements: [{ id: 's1', transactionId: 'in1', amount: 146, date: '2026-12-06', note: null, booked: true, accountName: 'PostFinance', categoryLabel: 'Rückzahlung' }] });
    expect(bookedInto([answer])).toBe('PostFinance · Rückzahlung');
    expect(bookedInto([rec({ settlements: [{ id: 's1', transactionId: null, amount: 1, date: '2026-12-06', note: null }] })])).toBeNull();
  });
});
