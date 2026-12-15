import { addDays } from './analytics';
import { isoDay, startOfDay } from './format';
import type { Frequency, Planned, Subscription, Subscriptions } from './types';

/**
 * The subscriptions page: everything that charges on repeat, planned or detected in the
 * history. The backend does the detection; this groups, totals and dates it for display.
 */

export type SubscriptionFilter = 'all' | 'planned' | 'detected';

/** Keys are not unique (two plans can share a payee), so a list key needs the plan too. */
export const subscriptionRowKey = (s: Pick<Subscription, 'key' | 'plannedId'>): string => `${s.key}|${s.plannedId ?? ''}`;

/** Planned (and trials) count in the totals; detected ones wait for a decision. */
export const isConfirmed = (s: Pick<Subscription, 'status'>): boolean => s.status === 'PLANNED' || s.status === 'TRIAL';

/** Fills the fields an older backend does not send, so the page works against both. */
export function normaliseSubscriptions(data: Subscriptions): Subscriptions {
  return {
    ...data,
    dismissed: data.dismissed ?? [],
    next30Days: data.next30Days ?? 0,
    nextCharge: data.nextCharge ?? null,
    subscriptions: data.subscriptions.map((s) => ({
      ...s,
      key: s.key ?? s.name.toLowerCase(),
      source: s.source ?? (s.planned ? 'PLANNED' : 'DETECTED'),
      status: s.status ?? (!s.active ? 'ENDED' : s.planned ? 'PLANNED' : 'DETECTED'),
      perMonth: s.perMonth ?? s.monthlyEquivalent,
      amount: s.amount ?? s.medianAmount,
      confidence: s.confidence ?? 'HIGH',
      reason: s.reason ?? '',
      plannedId: s.plannedId ?? null,
      trialEnds: s.trialEnds ?? null,
      thenAmount: s.thenAmount ?? null,
    })),
  };
}

export type SubscriptionGroups = {
  /** Everything not ended: detected first (they need a decision), then by cost. */
  running: Subscription[];
  /** Ended ones, latest first; they do not count in any total. */
  ended: Subscription[];
  planned: Subscription[];
  detected: Subscription[];
};

const order = (s: Subscription) => (s.status === 'DETECTED' ? 0 : s.status === 'PLANNED' ? 1 : 2);

export function groupSubscriptions(list: Subscription[]): SubscriptionGroups {
  const running = list
    .filter((s) => s.status !== 'ENDED')
    .sort((a, b) => order(a) - order(b) || b.perMonth - a.perMonth || a.name.localeCompare(b.name));
  const ended = list.filter((s) => s.status === 'ENDED').sort((a, b) => b.lastDate.localeCompare(a.lastDate) || a.name.localeCompare(b.name));
  return {
    running,
    ended,
    planned: running.filter(isConfirmed),
    detected: running.filter((s) => s.status === 'DETECTED'),
  };
}

export function filterSubscriptions(running: Subscription[], filter: SubscriptionFilter): Subscription[] {
  if (filter === 'planned') return running.filter(isConfirmed);
  if (filter === 'detected') return running.filter((s) => s.status === 'DETECTED');
  return running;
}

export type SubscriptionTotals = {
  /** Per month of the planned ones. */
  perMonth: number;
  /** Per month the detected ones would add if they are real. */
  unconfirmedPerMonth: number;
  /** Twelve times the planned per-month figure: approximate, it ignores start and end dates. */
  next12Months: number;
  plannedCount: number;
  detectedCount: number;
};

const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

export function subscriptionTotals(list: Subscription[]): SubscriptionTotals {
  const { planned, detected } = groupSubscriptions(list);
  const perMonth = sum(planned.map((s) => s.perMonth));
  return {
    perMonth,
    unconfirmedPerMonth: sum(detected.map((s) => s.perMonth)),
    next12Months: Math.round(perMonth * 12 * 100) / 100,
    plannedCount: planned.length,
    detectedCount: detected.length,
  };
}

const MONTHS: Record<Subscription['interval'], number> = { WEEKLY: 0, MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };

const parseDay = (iso: string): Date => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
};

/** `anchor` moved by `n` intervals; month steps keep the day and clamp it to the month's end. */
export function stepInterval(anchor: Date, interval: Subscription['interval'], n: number): Date {
  if (interval === 'WEEKLY') return addDays(anchor, 7 * n);
  const months = anchor.getMonth() + MONTHS[interval] * n;
  const y = anchor.getFullYear() + Math.floor(months / 12);
  const m = ((months % 12) + 12) % 12;
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(anchor.getDate(), last));
}

export type SubscriptionCharge = { sub: Subscription; date: string; amount: number; confirmed: boolean };

/**
 * Charges from today through today + `days`, stepped from each running subscription's next
 * expected date. A detected one that is late counts as due today, as on the backend.
 */
export function subscriptionCharges(list: Subscription[], today: Date = new Date(), days = 30): SubscriptionCharge[] {
  const from = startOfDay(today);
  const until = isoDay(addDays(from, days));
  const out: SubscriptionCharge[] = [];
  for (const s of list) {
    if (s.status === 'ENDED') continue;
    const expected = parseDay(s.nextExpected);
    const anchor = expected < from ? from : expected;
    for (let n = 0; n < 400; n++) {
      const iso = isoDay(stepInterval(anchor, s.interval, n));
      if (iso > until) break;
      out.push({ sub: s, date: iso, amount: s.amount, confirmed: isConfirmed(s) });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
}

export type StripDay = { date: string; total: number; charges: SubscriptionCharge[]; confirmed: boolean };

/** One cell per day from today through today + `days`, for the next-30-days strip. */
export function chargeStrip(charges: SubscriptionCharge[], today: Date = new Date(), days = 30): StripDay[] {
  const from = startOfDay(today);
  return Array.from({ length: days + 1 }, (_, i) => {
    const date = isoDay(addDays(from, i));
    const cs = charges.filter((c) => c.date === date);
    return { date, total: sum(cs.map((c) => c.amount)), charges: cs, confirmed: cs.some((c) => c.confirmed) };
  });
}

/** What a detected subscription fills into a new planned item. Quarterly has no plan frequency; it starts as monthly to edit. */
export function planPrefill(s: Subscription): Partial<Planned> {
  const frequency: Frequency = s.interval === 'QUARTERLY' ? 'MONTHLY' : s.interval;
  return {
    name: s.name,
    amount: s.amount ?? s.medianAmount,
    frequency,
    categoryLabel: s.categoryLabel,
    accountId: s.accountId ?? undefined,
    startDate: s.nextExpected,
  };
}
