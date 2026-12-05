import type { ImportCommitInput, ImportCommitRow, ImportFormat, ImportPreview, ImportRow, ImportStatus } from './types';
import { formatAmount } from './format';
import { maskIbansIn } from './iban';

/**
 * Statement import helpers shared by both apps: which kind of file was picked, how the
 * preview's warnings split into plain notes and the redacted diagnostics block, and
 * whether the account should be reconciled after a commit.
 */

/** Upload limit for a statement file (PDF, camt.053 XML or CSV). */
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

export type StatementFileKind = 'csv' | 'pdf' | 'xml';

/** From the file name (and MIME type when the name has no extension); null when unsupported. */
export function statementFileKind(fileName: string, mimeType?: string | null): StatementFileKind | null {
  const ext = fileName.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'xml' || ext === '053') return 'xml';
  if (ext === 'csv' || ext === 'txt') return 'csv';
  const mime = (mimeType ?? '').toLowerCase();
  if (mime === 'application/pdf') return 'pdf';
  if (mime.includes('xml')) return 'xml';
  if (mime.startsWith('text/')) return 'csv';
  return null;
}

/** The `format` to send for a picked file: the backend sniffs CSVs itself. */
export function importFormatFor(kind: StatementFileKind): ImportFormat {
  return kind === 'pdf' ? 'postfinance-pdf' : kind === 'xml' ? 'camt053' : 'auto';
}

const DIAGNOSTICS = /^\s*diagnostics\b/i;

/** True for the redacted diagnostics block the backend adds when it could not read a file. */
export const isDiagnosticsWarning = (warning: string): boolean => DIAGNOSTICS.test(warning);

/**
 * Splits preview warnings into short notes and diagnostics blocks. The diagnostics are
 * already redacted by the backend (IBANs, account numbers, holder name and address), so a
 * UI may offer them for copying.
 */
export function splitImportWarnings(warnings: string[] | null | undefined): { notes: string[]; diagnostics: string[] } {
  const notes: string[] = [];
  const diagnostics: string[] = [];
  for (const w of warnings ?? []) (isDiagnosticsWarning(w) ? diagnostics : notes).push(w);
  return { notes, diagnostics };
}

export type ReconcileOffer = {
  /** What the statement says the account closed at. */
  statementBalance: number;
  /** What Sumry shows after the import. */
  recordedBalance: number;
  /** statementBalance − recordedBalance. */
  difference: number;
  /** The two agree to the cent: a reconcile only stamps "checked". */
  matches: boolean;
};

/**
 * After a commit: compare the statement's closing balance with the account. Null when the
 * statement carries no closing balance.
 */
export function reconcileOffer(
  preview: Pick<ImportPreview, 'statementClosingBalance' | 'statementTo'>,
  recordedBalance: number,
  today: Date = new Date(),
): ReconcileOffer | null {
  const closing = preview.statementClosingBalance;
  if (closing === null || closing === undefined || !Number.isFinite(closing)) return null;
  // An older statement closed at an older balance; reconciling today's account to it would
  // book a wrong adjustment. Only offer it when the statement ends within the last few days.
  if (preview.statementTo && !statementIsRecent(preview.statementTo, today)) return null;
  const difference = Math.round((closing - recordedBalance) * 100) / 100;
  return { statementBalance: closing, recordedBalance, difference, matches: Math.abs(difference) < 0.005 };
}

/** True when a statement ending on `to` (ISO date) is recent enough to compare with today's balance. */
export function statementIsRecent(to: string, today: Date = new Date(), days = 3): boolean {
  const end = new Date(`${to}T23:59:59`);
  return today.getTime() - end.getTime() <= days * 86_400_000;
}

/** The rows still unmatched, in the shape the Claude check expects. */
export function rowsForCheck(rows: ImportPreview['rows'], skip: Set<number> = new Set()) {
  return rows
    .filter((r) => !r.duplicate && !skip.has(r.line))
    .map((r) => ({ line: r.line, date: r.date, bookingDate: r.bookingDate ?? null, description: r.description, amount: r.amount, kind: r.kind }));
}

// ------------------------------------------------------------------ review (import v2)

/** A row's status; older servers only send `duplicate`. */
export const rowStatus = (r: Pick<ImportRow, 'status' | 'duplicate'>): ImportStatus =>
  r.status === 'logged' || r.status === 'probable' || r.status === 'new' ? r.status : r.duplicate ? 'logged' : 'new';

/** Money comes in on this row. */
export const isIncoming = (r: Pick<ImportRow, 'kind'>): boolean => r.kind === 'INCOME' || r.kind === 'TRANSFER_IN';

/** "USD 21.62 + fee 0.28", "EUR 5.00", "fee 0.08"; null when the row has neither. */
export function fxNote(r: Pick<ImportRow, 'original' | 'fee'>): string | null {
  const parts: string[] = [];
  if (r.original && Number.isFinite(r.original.amount)) parts.push(`${r.original.currency} ${formatAmount(r.original.amount)}`);
  if (r.fee != null && Number.isFinite(r.fee) && Math.abs(r.fee) >= 0.005) parts.push(`fee ${formatAmount(r.fee)}`);
  return parts.length ? parts.join(' + ') : null;
}

export type BalanceCheck = {
  opening: number;
  credits: number;
  debits: number;
  computed: number;
  closing: number;
  /** closing − computed; 0 when every booking was read. */
  diff: number;
  ok: boolean;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Opening + credits − debits against the statement's closing balance. Uses the server's
 * `balance` block, or rebuilds it from the older fields and the rows. Null without balances.
 */
export function balanceCheck(p: ImportPreview): BalanceCheck | null {
  const b = p.balance;
  if (b && Number.isFinite(b.closing) && Number.isFinite(b.opening)) {
    const computed = Number.isFinite(b.computedClosing) ? b.computedClosing : round2(b.opening + b.credits - b.debits);
    const diff = Number.isFinite(b.diff) ? b.diff : round2(b.closing - computed);
    return { opening: b.opening, credits: b.credits, debits: b.debits, computed, closing: b.closing, diff, ok: b.ok ?? Math.abs(diff) < 0.005 };
  }
  const opening = p.statementOpeningBalance;
  const closing = p.statementClosingBalance;
  if (opening == null || closing == null || !Number.isFinite(opening) || !Number.isFinite(closing)) return null;
  let credits = 0;
  let debits = 0;
  for (const r of p.rows) {
    if (isIncoming(r)) credits += r.amount;
    else debits += r.amount;
  }
  credits = round2(credits);
  debits = round2(debits);
  const computed = p.computedClosingBalance != null && Number.isFinite(p.computedClosingBalance) ? p.computedClosingBalance : round2(opening + credits - debits);
  const diff = round2(closing - computed);
  return { opening, credits, debits, computed, closing, diff, ok: p.balanceOk ?? Math.abs(diff) < 0.005 };
}

/** What the user decided about one row on the review screen. */
export type RowChoice = {
  /** Book it (only rows that end up `new`). */
  include: boolean;
  category: string;
  description: string;
  /** Paid for someone: a receivable is created with the booking. */
  repay: { person: string; amount: number } | null;
  /** Incoming row: settle `row.settle.receivableIds` with it. */
  settle: boolean;
  /** For probable rows: not decided yet, it is that entry, or it is not (then it is new). */
  verdict: 'pending' | 'confirmed' | 'rejected';
};

export function initialChoice(r: ImportRow): RowChoice {
  const status = rowStatus(r);
  return {
    include: status === 'new',
    category: r.categoryLabel ?? '',
    description: maskIbansIn(r.description ?? ''),
    repay: r.repay && r.repay.person && r.kind === 'EXPENSE' ? { person: r.repay.person, amount: r.repay.amount } : null,
    settle: false,
    verdict: 'pending',
  };
}

export const initialChoices = (rows: ImportRow[]): Record<number, RowChoice> =>
  Object.fromEntries(rows.map((r) => [r.line, initialChoice(r)]));

/** Where the row sits now: a probable row the user rejected is new, a logged one they reopened too. */
export function effectiveStatus(r: ImportRow, c?: RowChoice): ImportStatus {
  const s = rowStatus(r);
  if (c?.verdict === 'rejected') return 'new';
  return s;
}

export type RowBlock = {
  /** The group id, or `line:<n>` for a row on its own. */
  key: string;
  rows: ImportRow[];
  /** For a group: what the rows add up to and what they matched. */
  reason: string | null;
};

export type ImportSection = { status: ImportStatus; rows: ImportRow[]; blocks: RowBlock[] };

/** Rows by status (new, probable, logged), rows of one group kept together in statement order. */
export function importSections(rows: ImportRow[], choices: Record<number, RowChoice>): ImportSection[] {
  const order: ImportStatus[] = ['new', 'probable', 'logged'];
  return order.map((status) => {
    const list = rows.filter((r) => effectiveStatus(r, choices[r.line]) === status);
    const blocks: RowBlock[] = [];
    const byGroup = new Map<string, RowBlock>();
    for (const r of list) {
      if (r.group) {
        const b = byGroup.get(r.group);
        if (b) { b.rows.push(r); continue; }
        const nb: RowBlock = { key: r.group, rows: [r], reason: null };
        byGroup.set(r.group, nb);
        blocks.push(nb);
      } else blocks.push({ key: `line:${r.line}`, rows: [r], reason: null });
    }
    for (const b of blocks) if (b.rows.length > 1 || b.key === b.rows[0].group) b.reason = groupReason(b.rows);
    return { status, rows: list, blocks };
  });
}

/** "4 rows · 12.54 = ADs · 3 Nov" from the rows' reason and match note. */
export function groupReason(rows: ImportRow[]): string | null {
  const reason = rows.map((r) => r.reason).find(Boolean) ?? null;
  const note = rows.map((r) => r.matchNote).find(Boolean) ?? null;
  const sum = rows.reduce((s, r) => s + (isIncoming(r) ? r.amount : -r.amount), 0);
  const head = rows.length > 1 ? `${rows.length} rows · ${formatAmount(sum)}` : null;
  let out = head ?? '';
  if (note) out = out ? `${out} = ${note}` : `= ${note}`;
  if (reason && reason !== note) out = out ? `${out} · ${reason}` : reason;
  return out || null;
}

/** The logged entry a probable row matched (to fix its amount). Null for sums of several. */
export function matchedEntryId(r: ImportRow): string | null {
  const ids = r.matchIds ?? [];
  if (ids.length > 1) return null;
  return ids[0] ?? r.duplicateOfId ?? null;
}

export type CommitPlan = {
  input: ImportCommitInput;
  /** Rows to book. */
  book: number;
  /** Logged amounts to fix (confirmed probable rows with a difference). */
  fix: number;
  /** Rows to book that still need a category (no default for their kind). */
  missingCategory: number;
  /** Probable rows nobody confirmed or rejected; they are left alone. */
  pending: number;
};

/** What the bank booked for a match: the row, or the total of the rows a group logged as one entry. */
export function bankAmount(r: ImportRow, rows: ImportRow[]): number {
  const same = rows.filter((x) => x.kind === r.kind);
  return Math.round(same.reduce((sum, x) => sum + x.amount, 0) * 100) / 100;
}

/** Turns the review screen's choices into the commit request. */
export function planCommit(
  preview: ImportPreview,
  choices: Record<number, RowChoice>,
  defaults: { expense?: string | null; income?: string | null } = {},
): CommitPlan {
  const rows: ImportCommitRow[] = [];
  const adjust = new Map<string, number>();
  let missingCategory = 0;
  let pending = 0;
  for (const r of preview.rows) {
    const c = choices[r.line] ?? initialChoice(r);
    const status = effectiveStatus(r, c);
    if (rowStatus(r) === 'probable' && c.verdict === 'pending') pending++;
    if (status === 'probable' && c.verdict === 'confirmed' && r.diff != null && Math.abs(r.diff) >= 0.005) {
      const id = matchedEntryId(r);
      if (id) adjust.set(id, bankAmount(r, r.group ? preview.rows.filter((x) => x.group === r.group) : [r]));
    }
    if (status !== 'new' || !c.include) continue;
    const category = c.category || null;
    if (!category && !(isIncoming(r) ? defaults.income : defaults.expense)) missingCategory++;
    const row: ImportCommitRow = {
      line: r.line,
      date: r.date,
      description: maskIbansIn(c.description.trim() || r.description || '') || null,
      amount: r.amount,
      kind: r.kind,
      categoryLabel: category,
    };
    if (r.kind === 'EXPENSE' && c.repay && c.repay.person.trim() && c.repay.amount > 0) {
      row.repay = { person: c.repay.person.trim(), amount: round2(Math.min(c.repay.amount, r.amount)) };
    }
    if (isIncoming(r) && c.settle && r.settle?.receivableIds?.length) row.settle = { receivableIds: [...r.settle.receivableIds] };
    const note = fxNote(r);
    if (note) row.note = note;
    rows.push(row);
  }
  const input: ImportCommitInput = {
    accountId: preview.accountId,
    rows,
    defaultExpenseCategory: defaults.expense || null,
    defaultIncomeCategory: defaults.income || null,
  };
  if (adjust.size) input.adjust = [...adjust.entries()].map(([entryId, amount]) => ({ entryId, amount }));
  return { input, book: rows.length, fix: adjust.size, missingCategory, pending };
}

/** Counts per status for the filter chips; prefers the server's, falls back to the rows. */
export function importCounts(p: ImportPreview): { logged: number; probable: number; new: number; unread: number } {
  const c = { logged: 0, probable: 0, new: 0, unread: p.unread?.length ?? 0 };
  for (const r of p.rows) c[rowStatus(r)]++;
  return p.counts ? { ...c, unread: p.counts.unread ?? c.unread } : c;
}
