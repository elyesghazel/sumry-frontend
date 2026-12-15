import { describe, expect, it } from 'vitest';
import {
  chargeStrip,
  createApi,
  filterSubscriptions,
  groupSubscriptions,
  normaliseSubscriptions,
  planPrefill,
  stepInterval,
  subscriptionCharges,
  subscriptionRowKey,
  subscriptionTotals,
  type FetchLike,
  type Subscription,
  type Subscriptions,
} from '../../core';

const sub = (over: Partial<Subscription>): Subscription => ({
  name: 'Thing',
  interval: 'MONTHLY',
  medianAmount: 10,
  monthlyEquivalent: 10,
  occurrences: 4,
  firstDate: '2026-08-01',
  lastDate: '2026-12-01',
  nextExpected: '2027-01-01',
  active: true,
  categoryLabel: 'Abos',
  categoryColor: null,
  accountId: 'acc',
  accountName: 'PostFinance',
  paidLast12Months: 40,
  planned: false,
  key: 'thing',
  source: 'DETECTED',
  status: 'DETECTED',
  perMonth: 10,
  amount: 10,
  confidence: 'HIGH',
  reason: 'Paid 4 times at a steady interval',
  plannedId: null,
  trialEnds: null,
  thenAmount: null,
  ...over,
});

const max = sub({ name: 'Claude Max', key: 'claude max', source: 'PLANNED', status: 'PLANNED', planned: true, plannedId: 'p1', occurrences: 0, amount: 94.7, perMonth: 94.7, nextExpected: '2027-01-07' });
const shop = sub({ name: 'Shopify', key: 'shopify', source: 'PLANNED', status: 'PLANNED', planned: true, plannedId: 'p2', amount: 33.75, perMonth: 33.75, nextExpected: '2026-12-23' });
const pro = sub({ name: 'Claude Pro', key: 'claude pro', amount: 18.27, perMonth: 18.27, nextExpected: '2026-12-24' });
const avec = sub({ name: 'Avec', key: 'avec', interval: 'YEARLY', amount: 2.8, perMonth: 0.23, nextExpected: '2027-09-24', confidence: 'LOW' });
const cloud = sub({ name: 'myCloud', key: 'mycloud', status: 'ENDED', active: false, amount: 9.9, perMonth: 9.9, lastDate: '2026-02-08', nextExpected: '2026-03-08' });
const skyr = sub({ name: 'Skyr', key: 'skyr', status: 'ENDED', active: false, amount: 1.85, perMonth: 1.85, lastDate: '2026-05-24', nextExpected: '2026-06-24' });
const all = [cloud, avec, max, pro, skyr, shop];

const TODAY = new Date(2026, 11, 15);

describe('grouping', () => {
  it('puts detected first, then planned by cost, and ended apart', () => {
    const g = groupSubscriptions(all);
    expect(g.running.map((s) => s.name)).toEqual(['Claude Pro', 'Avec', 'Claude Max', 'Shopify']);
    expect(g.ended.map((s) => s.name)).toEqual(['Skyr', 'myCloud']);
    expect(g.planned.map((s) => s.name)).toEqual(['Claude Max', 'Shopify']);
    expect(g.detected.map((s) => s.name)).toEqual(['Claude Pro', 'Avec']);
  });

  it('filters the running list', () => {
    const { running } = groupSubscriptions(all);
    expect(filterSubscriptions(running, 'all')).toHaveLength(4);
    expect(filterSubscriptions(running, 'planned').map((s) => s.name)).toEqual(['Claude Max', 'Shopify']);
    expect(filterSubscriptions(running, 'detected').map((s) => s.name)).toEqual(['Claude Pro', 'Avec']);
  });

  it('keys rows by payee and plan, since a payee can back two plans', () => {
    const a = sub({ key: 'netflix', plannedId: 'p1' });
    const b = sub({ key: 'netflix', plannedId: 'p2' });
    expect(subscriptionRowKey(a)).not.toBe(subscriptionRowKey(b));
    expect(subscriptionRowKey(sub({ key: 'netflix' }))).toBe('netflix|');
  });
});

describe('totals', () => {
  it('counts planned ones, keeps detected apart and ignores ended', () => {
    const t = subscriptionTotals(all);
    expect(t.perMonth).toBe(128.45);
    expect(t.unconfirmedPerMonth).toBe(18.5);
    expect(t.next12Months).toBe(1541.4);
    expect(t.plannedCount).toBe(2);
    expect(t.detectedCount).toBe(2);
  });

  it('is zero when nothing runs', () => {
    expect(subscriptionTotals([cloud])).toEqual({ perMonth: 0, unconfirmedPerMonth: 0, next12Months: 0, plannedCount: 0, detectedCount: 0 });
  });
});

describe('next 30 days', () => {
  it('lists the charges in the window by date, ended ones left out', () => {
    const cs = subscriptionCharges(all, TODAY, 30);
    expect(cs.map((c) => [c.sub.name, c.date, c.confirmed])).toEqual([
      ['Shopify', '2026-12-23', true],
      ['Claude Pro', '2026-12-24', false],
      ['Claude Max', '2027-01-07', true],
    ]);
  });

  it('repeats weekly ones and counts a late one as due today', () => {
    const coffee = sub({ name: 'Coffee', interval: 'WEEKLY', nextExpected: '2026-12-10', amount: 1.35 });
    expect(subscriptionCharges([coffee], TODAY, 30).map((c) => c.date)).toEqual(['2026-12-15', '2026-12-22', '2026-12-29', '2027-01-05', '2027-01-12']);
  });

  it('builds one strip cell per day with the day total', () => {
    const strip = chargeStrip(subscriptionCharges(all, TODAY, 30), TODAY, 30);
    expect(strip).toHaveLength(31);
    expect(strip[0].date).toBe('2026-12-15');
    const d23 = strip.find((d) => d.date === '2026-12-23')!;
    expect(d23.total).toBe(33.75);
    expect(d23.confirmed).toBe(true);
    const d24 = strip.find((d) => d.date === '2026-12-24')!;
    expect(d24.confirmed).toBe(false);
  });

  it('clamps month steps to the end of shorter months', () => {
    const jan31 = new Date(2027, 0, 31);
    expect(stepInterval(jan31, 'MONTHLY', 1).getDate()).toBe(28);
    expect(stepInterval(jan31, 'MONTHLY', 2).getDate()).toBe(31);
    expect(stepInterval(new Date(2026, 10, 30), 'QUARTERLY', 1).getMonth()).toBe(1);
    expect(stepInterval(new Date(2026, 1, 28), 'YEARLY', 1).getFullYear()).toBe(2027);
  });
});

describe('plan it', () => {
  it('prefills a plan from a detected subscription', () => {
    expect(planPrefill(pro)).toEqual({ name: 'Claude Pro', amount: 18.27, frequency: 'MONTHLY', categoryLabel: 'Abos', accountId: 'acc', startDate: '2026-12-24' });
    expect(planPrefill(sub({ interval: 'QUARTERLY' })).frequency).toBe('MONTHLY');
    expect(planPrefill(sub({ accountId: null })).accountId).toBeUndefined();
  });
});

describe('older backends', () => {
  it('fills the fields an older answer lacks', () => {
    const old = {
      subscriptions: [{ name: 'Netflix', interval: 'MONTHLY', medianAmount: 12, monthlyEquivalent: 12, active: true, planned: true }],
      activeCount: 1, monthlyTotal: 12, yearlyTotal: 144,
    } as unknown as Subscriptions;
    const n = normaliseSubscriptions(old);
    expect(n.dismissed).toEqual([]);
    expect(n.nextCharge).toBeNull();
    expect(n.subscriptions[0]).toMatchObject({ key: 'netflix', status: 'PLANNED', source: 'PLANNED', perMonth: 12, amount: 12, plannedId: null });
  });
});

describe('dismiss and undo', () => {
  function fakeApi(status: number, response?: unknown) {
    const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, ...init });
      return { ok: status < 400, status, text: async () => (response === undefined ? '' : JSON.stringify(response)) };
    };
    return { api: createApi({ baseUrl: 'https://sumry.test', fetch }), calls };
  }

  it('posts the key to dismiss', async () => {
    const { api, calls } = fakeApi(201, { key: 'avec', name: 'Avec', dismissedAt: '2026-12-15T10:00:00Z' });
    await expect(api.dismissSubscription('tok', 'avec')).resolves.toMatchObject({ key: 'avec' });
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe('https://sumry.test/api/insights/subscriptions/dismissed');
    expect(JSON.parse(calls[0].body!)).toEqual({ key: 'avec' });
    expect(calls[0].headers.Authorization).toBe('Bearer tok');
  });

  it('deletes with the key in the query to undo', async () => {
    const { api, calls } = fakeApi(204);
    await expect(api.undismissSubscription('tok', 'claude pro & co')).resolves.toBeNull();
    expect(calls[0].method).toBe('DELETE');
    expect(calls[0].url).toBe('https://sumry.test/api/insights/subscriptions/dismissed?key=claude%20pro%20%26%20co');
    expect(calls[0].body).toBeUndefined();
  });
});
