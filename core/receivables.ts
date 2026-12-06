import type { Account, Receivable, ReceivableList, RepayRule, SettleInput, Transaction } from './types';
import { formatAmount } from './format';

/**
 * "Paid for someone": the pure bits both apps need around receivables. Person names are
 * free text, merged case-insensitively ("mama" == "Mama"), shown in their first spelling.
 */

export const personKey = (name: string): string => name.trim().toLocaleLowerCase();

export const samePerson = (a: string, b: string): boolean => personKey(a) === personKey(b);

/** "146" for whole francs, "23.50" otherwise: short enough for a marker. */
export const formatCompact = (n: number): string => {
  const s = formatAmount(n);
  return s.endsWith('.00') ? s.slice(0, -3) : s;
};

/** Rounds to cents; money in the API has two decimals. */
export const cents = (n: number): number => Math.round(n * 100) / 100;

/** The quick buttons in the editor: half or all of the amount, in cents. */
export function repayQuick(amount: number, how: 'half' | 'all'): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return how === 'all' ? cents(amount) : cents(amount / 2);
}

/**
 * Everyone the user has lent to, most used first, from receivables, the short receivable
 * lists on transactions and repayment rules. First spelling wins.
 */
export function knownPeople(
  list?: ReceivableList | null,
  transactions: Pick<Transaction, 'receivables'>[] = [],
  rules: Pick<RepayRule, 'person'>[] = [],
): string[] {
  const seen = new Map<string, { name: string; n: number }>();
  const add = (name: string | null | undefined, weight = 1) => {
    if (!name || !name.trim()) return;
    const k = personKey(name);
    const e = seen.get(k);
    if (e) e.n += weight;
    else seen.set(k, { name: name.trim(), n: weight });
  };
  for (const p of list?.people ?? []) add(p.person, p.count || 1);
  for (const r of list?.items ?? []) add(r.person, 0);
  for (const t of transactions) for (const r of t.receivables ?? []) add(r.person);
  for (const r of rules) add(r.person);
  return [...seen.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).map((e) => e.name);
}

export type PersonGroup = { person: string; open: number; total: number; items: Receivable[] };

/** Receivables per person, the one owing most first; items newest first. */
export function groupByPerson(items: Receivable[]): PersonGroup[] {
  const map = new Map<string, PersonGroup>();
  for (const r of items) {
    const k = personKey(r.person);
    const g = map.get(k) ?? { person: r.person.trim(), open: 0, total: 0, items: [] };
    g.open = cents(g.open + (r.open ?? 0));
    g.total = cents(g.total + (r.amount ?? 0));
    g.items.push(r);
    map.set(k, g);
  }
  for (const g of map.values()) g.items.sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
  return [...map.values()].sort((a, b) => b.open - a.open || b.total - a.total || a.person.localeCompare(b.person));
}

const dateOf = (r: Receivable): string => r.transaction?.date ?? r.createdAt ?? '';

/**
 * The small marker on a ledger row: "owed: Levin 146", "owed: Levin 50, Mama 20", or
 * "paid back: Levin" once nothing is open. Null when nobody owes anything on it.
 */
export function owedMarker(tx: Pick<Transaction, 'receivables'>): { text: string; open: boolean } | null {
  const list = (tx.receivables ?? []).filter((r) => r && r.person);
  if (!list.length) return null;
  const open = list.filter((r) => (r.open ?? 0) > 0.005);
  if (open.length) return { text: `owed: ${open.map((r) => `${r.person} ${formatCompact(r.open)}`).join(', ')}`, open: true };
  return { text: `paid back: ${[...new Set(list.map((r) => r.person))].join(', ')}`, open: false };
}

/** What Today shows beside safe-to-spend. 0 when the server has no receivables. */
export const expectedBack = (list?: ReceivableList | null): number =>
  list && Number.isFinite(list.totalOpen) ? Math.max(0, list.totalOpen) : 0;

/** "100%", "50%", "33%": a rule's share for a list. */
export const shareLabel = (share: number): string => (share >= 0.999 ? 'all' : `${Math.round(share * 100)}%`);

/**
 * Where the money of a "Mark paid" went: booked now on an account (the default), an incoming
 * entry already in Sumry, or nowhere (forgiven, not received).
 */
export type SettleWhere =
  | { kind: 'account'; accountId: string; categoryLabel?: string | null; date?: string | null }
  | { kind: 'entry'; transactionId: string }
  | { kind: 'forgiven'; date?: string | null };

/**
 * The POST /api/receivables/settle body for "Mark paid" / "All paid". `amount` is used only
 * for a single open receivable (a partial payment); several are always settled in full.
 */
export function settleInput(items: Receivable[], where: SettleWhere, opts: { amount?: number | null; note?: string | null } = {}): SettleInput {
  const open = items.filter((r) => (r.open ?? 0) > 0.005);
  const single = open.length === 1;
  const amount = opts.amount;
  const allocations = single && amount != null && Number.isFinite(amount)
    ? [{ receivableId: open[0].id, amount: cents(amount) }]
    : open.map((r) => ({ receivableId: r.id }));
  const note = opts.note?.trim() || null;
  switch (where.kind) {
    case 'account': {
      const label = where.categoryLabel?.trim();
      return {
        allocations,
        note,
        deposit: { accountId: where.accountId, ...(label ? { categoryLabel: label } : {}), ...(where.date ? { date: where.date } : {}) },
      };
    }
    case 'entry':
      return { transactionId: where.transactionId, allocations, note };
    case 'forgiven':
      return { transactionId: null, allocations, note, ...(where.date ? { date: where.date } : {}) };
  }
}

/**
 * The account repaid money most likely arrived on: the expense's own account when it is still
 * there, else the first account in the same currency, else the first account.
 */
export function defaultDepositAccount(items: Receivable[], accounts: Pick<Account, 'id' | 'currency'>[]): string | null {
  const tx = items.find((r) => r.transaction?.accountId)?.transaction;
  if (tx?.accountId && accounts.some((a) => a.id === tx.accountId)) return tx.accountId;
  const currency = tx?.currency?.toUpperCase();
  return (currency && accounts.find((a) => a.currency?.toUpperCase() === currency)?.id) || accounts[0]?.id || null;
}

/** "PostFinance · Rückzahlung": where the server booked a deposit settle, from its answer. Null when nothing was booked. */
export function bookedInto(result: Receivable[]): string | null {
  const s = result.flatMap((r) => r.settlements ?? []).filter((x) => x.booked).at(-1);
  if (!s) return null;
  return [s.accountName, s.categoryLabel].filter(Boolean).join(' · ') || null;
}
