/**
 * Every shape the Sumry backend sends or accepts, shared by the web app and the phone app.
 * Field names follow the Kotlin DTOs under backend/src/main/kotlin; money arrives as numbers.
 */

export type CategoryType = 'INCOME' | 'EXPENSE';
export type TransactionKind = 'INCOME' | 'EXPENSE' | 'TRANSFER_IN' | 'TRANSFER_OUT';
export type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY' | 'ONCE';
export type BudgetPeriod = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type MatchType = 'CONTAINS' | 'STARTS_WITH' | 'EQUALS' | 'REGEX';

export type Account = {
  id: string;
  userId: string | null;
  accountName: string;
  currentBalance: number;
  currency: string;
  /** Counts toward safe-to-spend; off for savings. */
  spending: boolean;
  /** The balance in the user's base currency at today's rate. */
  baseBalance: number;
  baseCurrency: string;
  /**
   * When the balance was last checked against the bank (ISO datetime). Null = never;
   * undefined = a backend that does not report it yet.
   */
  lastReconciledAt?: string | null;
};

export type Category = {
  id: string;
  label: string;
  parentGroup: string | null;
  color: string | null;
  icon: string | null;
  categoryType: CategoryType;
  isActive: boolean | null;
  userId: string | null;
};

export type Transaction = {
  id: string;
  /** Always positive; `kind` says which way it moves the balance. */
  amount: number;
  description: string | null;
  categoryId: string | null;
  categoryLabel: string | null;
  kind: TransactionKind;
  transferGroupId: string | null;
  date: string;
  userAccountId: string | null;
  userId: string | null;
  balanceBefore: number | null;
  balanceAfter: number | null;
  currency: string;
  fxRate: number;
  /** The amount in the user's base currency — what reports add up. */
  baseAmount: number;
  /** Expense: the part people pay back (open or settled receivables). 0 or missing when none. */
  reimbursable?: number;
  /** Income / transfer in: the part used to settle receivables. 0 or missing when none. */
  repayment?: number;
  /**
   * amount − reimbursable (expense) or amount − repayment (income), account currency. What
   * spending and income statistics count; balances keep using `amount`. Missing on older servers.
   */
  ownAmount?: number;
  /** Receivables on this expense (who pays what back). Missing on older servers. */
  receivables?: TxReceivable[];
};

/** The short receivable shape that rides on a transaction. */
export type TxReceivable = { id: string; person: string; amount: number; open: number };

export type TransactionPage = {
  items: Transaction[];
  page: number;
  size: number;
  total: number;
  totalPages: number;
  sums: { income: number; expense: number; net: number; count: number };
};

export type SearchParams = {
  q?: string;
  accountId?: string;
  categoryLabel?: string;
  kind?: 'INCOME' | 'EXPENSE' | 'TRANSFER' | '';
  from?: string;
  to?: string;
  min?: number;
  max?: number;
  page?: number;
  size?: number;
  sort?: 'date' | 'amount';
  dir?: 'asc' | 'desc';
};

/** Income and expenses of one account in the current calendar month, base currency. */
export type Cashflow = { income: number; expenses: number };

export type Budget = {
  id: string;
  limitAmount: number;
  categoryLabel: string;
  categoryColor: string | null;
  period: BudgetPeriod;
  rollover: boolean;
  startDay: number;
  /** When rollover was switched on; carry starts with that period. Null while off, missing on older servers. */
  rolloverSince?: string | null;
};

export type BudgetProgress = {
  budgetId: string;
  categoryLabel: string;
  categoryColor: string | null;
  limitAmount: number;
  spentAmount: number;
  remaining: number;
  /** The real share spent, e.g. 143.0; older servers capped it at 100. */
  percentage: number;
  /** How far spending is past the effective limit (≥ 0). Missing on older servers. */
  overBy?: number;
  period: BudgetPeriod;
  periodStart: string;
  periodEnd: string;
  daysLeft: number;
  rollover: boolean;
  rolloverSince?: string | null;
  carry: number;
  effectiveLimit: number;
  pace: 'under' | 'on' | 'over';
  perDayLeft: number;
};

export type Planned = {
  id: string;
  name: string;
  amount: number;
  description: string | null;
  startDate: string;
  endDate: string | null;
  frequency: Frequency;
  kind: TransactionKind;
  categoryLabel: string | null;
  categoryColor: string | null;
  accountId: string;
  accountName: string;
  toAccountId: string | null;
  toAccountName: string | null;
  autoBook: boolean;
  isActive: boolean;
  lastBookedOn: string | null;
  nextDate: string | null;
  monthlyEquivalent: number;
};

export type Occurrence = {
  plannedId: string;
  name: string;
  amount: number;
  kind: TransactionKind;
  date: string;
  categoryLabel: string | null;
  categoryColor: string | null;
  accountId: string;
  accountName: string;
  currency: string;
  toAccountName: string | null;
  autoBook: boolean;
  overdue: boolean;
};

export type SafeToSpend = {
  balance: number;
  accountId: string | null;
  /** The accounts whose balance went into `balance` (the spending accounts by default). */
  accountIds: string[];
  today: string;
  horizon: string;
  daysToHorizon: number;
  horizonReason: string;
  upcomingExpenses: number;
  upcomingTransfersOut: number;
  safeToSpend: number;
  perDay: number;
  upcoming: Occurrence[];
};

export type Goal = {
  id: string;
  name: string;
  targetAmount: number;
  targetDate: string | null;
  accountId: string | null;
  accountName: string | null;
  current: number;
  remaining: number;
  percentage: number;
  monthsLeft: number | null;
  requiredPerMonth: number | null;
  onTrack: boolean | null;
  achieved: boolean;
  color: string | null;
  icon: string | null;
  isActive: boolean;
  createdAt: string;
};

export type GoalInput = {
  name: string;
  targetAmount: number;
  targetDate?: string | null;
  accountId?: string | null;
  /** Starting point for an unlinked goal (money already set aside). */
  savedAmount?: number | null;
  color?: string | null;
  icon?: string | null;
};

export type GoalPatch = {
  name?: string;
  targetAmount?: number;
  targetDate?: string | null;
  clearTargetDate?: boolean;
  accountId?: string | null;
  clearAccount?: boolean;
  savedAmount?: number;
  isActive?: boolean;
  color?: string;
  icon?: string;
};

export type Rule = {
  id: string;
  pattern: string;
  matchType: MatchType;
  categoryLabel: string;
  categoryColor: string | null;
  categoryType: CategoryType;
  accountId: string | null;
  accountName: string | null;
  priority: number;
  isActive: boolean;
  hits: number;
};

export type RuleApplyResult = {
  dryRun: boolean;
  examined: number;
  changed: number;
  skippedKindMismatch: number;
  changes: {
    transactionId: string;
    date: string | null;
    description: string | null;
    fromCategory: string | null;
    toCategory: string;
    rulePattern: string;
  }[];
};

export type Subscription = {
  name: string;
  interval: 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'YEARLY';
  medianAmount: number;
  monthlyEquivalent: number;
  occurrences: number;
  firstDate: string;
  lastDate: string;
  nextExpected: string;
  active: boolean;
  categoryLabel: string | null;
  categoryColor: string | null;
  accountId: string | null;
  accountName: string | null;
  paidLast12Months: number;
  planned: boolean;

  /** The normalised payee: what dismissal works on. Not unique: two plans can share one. */
  key: string;
  /** PLANNED when a planned transaction backs it, DETECTED when only the history does. */
  source: SubscriptionSource;
  /** TRIAL is reserved; the backend does not send it yet. */
  status: SubscriptionStatus;
  /** Cost per month in the base currency (same figure as monthlyEquivalent). */
  perMonth: number;
  /** One charge in the base currency: the plan's amount when planned, else the median. */
  amount: number;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  /** One line on why it is listed, shown under the name. */
  reason: string;
  plannedId: string | null;
  /** Always null for now; shown when ever set. */
  trialEnds: string | null;
  thenAmount: number | null;
};

export type SubscriptionSource = 'PLANNED' | 'DETECTED';
export type SubscriptionStatus = 'PLANNED' | 'DETECTED' | 'TRIAL' | 'ENDED';

/** A payee ruled out with "Not a subscription". */
export type DismissedSubscription = { key: string; name: string; dismissedAt: string };

export type NextCharge = { key: string; name: string; date: string; amount: number };

export type Subscriptions = {
  subscriptions: Subscription[];
  activeCount: number;
  monthlyTotal: number;
  yearlyTotal: number;
  dismissed: DismissedSubscription[];
  /** Charges of running subscriptions from today through today + 30 days. */
  next30Days: number;
  nextCharge: NextCharge | null;
};

export type Forecast = {
  monthStart: string;
  monthEnd: string;
  today: string;
  daysElapsed: number;
  daysLeft: number;
  spentSoFar: number;
  incomeSoFar: number;
  plannedExpensesRemaining: number;
  plannedIncomeRemaining: number;
  baselineDailyPace: number;
  currentDailyPace: number;
  projectedSpend: number;
  projectedIncome: number;
  projectedNet: number;
  lastMonthSpend: number;
  sameMonthLastYearSpend: number;
  verdict: 'under' | 'on' | 'over';
};

export type QuickEntry = {
  parsed: {
    amount: number | null;
    description: string;
    date: string;
    kind: TransactionKind;
    accountId: string | null;
    accountName: string | null;
    toAccountId: string | null;
    toAccountName: string | null;
    categoryLabel: string | null;
    categoryColor: string | null;
    categorySource: 'explicit' | 'rule' | null;
  };
  missing: string[];
  ready: boolean;
  booked: Transaction | null;
  transferGroupId: string | null;
};

export type ImportFormat = 'auto' | 'postfinance' | 'revolut' | 'generic' | 'postfinance-pdf' | 'camt053';

/**
 * Either `csv` (text) or `fileBase64` + `fileName` (a PDF or camt.053 XML statement).
 * The file path needs the statement-upload backend; the csv path works everywhere.
 */
export type ImportPreviewInput = {
  accountId: string;
  format?: ImportFormat | string;
  csv?: string;
  fileBase64?: string;
  fileName?: string;
  /** Today's balance in the bank app; the preview then says how much is still unlogged. */
  currentBalance?: number | null;
};

/** green: already in Sumry · yellow: probably this entry, confirm · red: not in Sumry. */
export type ImportStatus = 'logged' | 'probable' | 'new';

export type ImportRow = {
  line: number;
  date: string;
  /** IBANs in here arrive masked. */
  description: string;
  rawDescription: string;
  amount: number;
  kind: TransactionKind;
  currency: string | null;
  categoryLabel: string | null;
  duplicate: boolean;
  duplicateOfId: string | null;
  currencyMismatch: boolean;
  /** Entries this row matched: one, or several when the row is their sum. */
  matchIds?: string[];
  matchKind?: 'same-day' | 'near' | 'split' | null;
  /** "Kebab · 9 Oct", or "Top-up 100 + Fee 0.35 · 2 Oct" for a split. */
  matchNote?: string | null;
  /** The bank's booking day when `date` is the earlier purchase day. */
  bookingDate?: string | null;
  /** Missing on older servers: then `duplicate` decides (logged / new). */
  status?: ImportStatus | null;
  /** Why it is probable: "FX fee 0.05", "sum of 4 rows", "netted with line 212". */
  reason?: string | null;
  /** Rows sharing one match (a sum, a netted pair) share this id. */
  group?: string | null;
  /** Bank minus logged amount for a probable match, signed. */
  diff?: number | null;
  /** The foreign amount ("USD 21.62") or the CHF amount before the fee. */
  original?: { amount: number; currency: string } | null;
  /** Foreign-currency processing fee included in `amount`. */
  fee?: number | null;
  /** "PAYPAL *FACEBOOK"; also part of `description`. */
  merchant?: string | null;
  /** A repayment rule says someone pays (part of) this expense back. */
  repay?: { person: string; amount: number; ruleId?: string | null } | null;
  /** This incoming row looks like it repays these receivables. */
  settle?: { receivableIds: string[]; person: string; total: number; label: string } | null;
};

export type ImportUnread = { line: number; reason: string; text: string };

export type ImportBalance = {
  opening: number;
  credits: number;
  debits: number;
  computedClosing: number;
  closing: number;
  diff: number;
  ok: boolean;
};

export type ImportCurrent = {
  bankBalance: number;
  sumryBalance: number;
  /** bankBalance − sumryBalance. */
  gap: number;
  /** Net of the rows with status new. */
  newRowsNet: number;
  /** gap − newRowsNet: still unlogged after the statement ends. */
  unexplained: number;
};

export type ImportPreview = {
  format: string;
  accountId: string;
  accountCurrency: string;
  rows: ImportRow[];
  newCount: number;
  duplicateCount: number;
  uncategorisedCount: number;
  /** May include a redacted diagnostics block when a statement could not be parsed. */
  warnings: string[];
  statementClosingBalance: number | null;
  /** Statement period (ISO dates) and opening balance, when the file states them. */
  statementFrom?: string | null;
  statementTo?: string | null;
  statementOpeningBalance?: number | null;
  /** Opening plus every row; equals the closing balance when nothing was misread. */
  computedClosingBalance?: number | null;
  /** true: rows add up to the closing balance, false: they don't, null: no balances in the file. */
  balanceOk?: boolean | null;
  /** The server can ask Claude about unmatched rows (POST /api/import/check). */
  aiCheckAvailable?: boolean;
  /** Lines that looked like bookings but could not be read (redacted text). */
  unread?: ImportUnread[];
  balance?: ImportBalance | null;
  /** Only when `currentBalance` was sent. */
  current?: ImportCurrent | null;
  counts?: { logged: number; probable: number; new: number; unread: number };
};

export type ImportCheckInput = {
  accountId: string;
  rows: { line: number; date: string; bookingDate?: string | null; description: string; amount: number; kind: TransactionKind }[];
  matchedIds?: string[];
  statementFrom?: string | null;
  statementTo?: string | null;
};

export type ImportCheckSuggestion = {
  line: number;
  verdict: 'logged' | 'new' | 'suspicious';
  matchIds: string[];
  categoryLabel: string | null;
  reason: string;
};

export type ImportCheck = {
  suggestions: ImportCheckSuggestion[];
  /** Hand-made reconcile adjustments ("Abgleich") the new rows would count twice. */
  adjustments: { id: string; note: string }[];
  summary: string;
};

export type ImportCommitRow = {
  line: number;
  date: string;
  description: string | null;
  amount: number;
  kind: TransactionKind;
  categoryLabel: string | null;
  /** Creates a receivable on the booked expense. */
  repay?: { person: string; amount: number };
  /** Settles these receivables with the booked incoming entry. */
  settle?: { receivableIds: string[] };
  /** e.g. "USD 21.62 + fee 0.28". */
  note?: string;
};

export type ImportCommitInput = {
  accountId: string;
  rows: ImportCommitRow[];
  defaultExpenseCategory?: string | null;
  defaultIncomeCategory?: string | null;
  /** Confirmed probable matches: set the logged entry to the bank amount. */
  adjust?: { entryId: string; amount: number }[];
};

export type ImportCommit = {
  booked: number;
  skipped: { line: number; reason: string }[];
  transactions: Transaction[];
};

// ---- receivables ("paid for someone", GET /api/receivables)

export type ReceivableStatus = 'OPEN' | 'SETTLED';
export type ReceivableFilter = 'open' | 'settled' | 'all';

export type ReceivableSettlement = {
  id: string;
  /** The incoming transaction that paid it; null when settled outside Sumry (cash, forgiven). */
  transactionId: string | null;
  amount: number;
  date: string;
  note: string | null;
  /** True when "Mark paid" booked the incoming money itself; undo takes it back out. Missing on older servers. */
  booked?: boolean;
  /** The incoming entry's account and category; null without one. */
  accountName?: string | null;
  categoryLabel?: string | null;
};

export type Receivable = {
  id: string;
  transactionId: string;
  person: string;
  amount: number;
  /** Settled so far. */
  settled: number;
  /** Still owed. */
  open: number;
  status: ReceivableStatus;
  note: string | null;
  createdAt: string;
  transaction: {
    id: string;
    date: string;
    description: string | null;
    amount: number;
    categoryLabel: string | null;
    accountId: string | null;
    accountName: string | null;
    currency?: string | null;
  } | null;
  settlements: ReceivableSettlement[];
};

export type ReceivableList = {
  totalOpen: number;
  people: { person: string; open: number; count: number }[];
  items: Receivable[];
};

export type ReceivableInput = { transactionId: string; person: string; amount?: number; share?: number };
export type ReceivablePatch = { person?: string; amount?: number; note?: string | null };

export type SettleInput = {
  /**
   * The incoming transaction that paid it. Leave out with `deposit` to book the money now;
   * leave out without it for "forgiven / outside Sumry" (nothing is booked).
   */
  transactionId?: string | null;
  allocations: { receivableId: string; amount?: number }[];
  note?: string | null;
  /** Settlement day when paid outside Sumry (default today); otherwise the incoming entry's date. */
  date?: string | null;
  /** Books the repaid money as income on this account (not counted as income) and settles against it. */
  deposit?: SettleDeposit | null;
};

export type SettleDeposit = {
  accountId: string;
  /** An income category; leave out and the server picks (the last repayment's, else a "Rückzahlung"-like one). */
  categoryLabel?: string | null;
  /** YYYY-MM-DD; default today. */
  date?: string | null;
  description?: string | null;
};

/** The bank names a person pays from ("bargellesi claudia"), learnt from settlements or set by hand. */
export type ReceivablePerson = { person: string; aliases: string[] };

/** An incoming payment that looks like it repays open receivables. */
export type ReceivableSuggestion = {
  transactionId: string;
  date: string;
  description: string | null;
  amount: number;
  person: string;
  receivableIds: string[];
  total: number;
  label: string;
  confidence: 'high' | 'medium';
};

/** A rule that marks matching expenses as paid for someone ("ALAA ISMAIL" → Mama, all). */
export type RepayRule = {
  id: string;
  pattern: string;
  matchType: MatchType;
  person: string;
  /** 0 < share ≤ 1 of the expense. */
  share: number;
  active: boolean;
  /** How often it fired; missing on older servers. */
  hits?: number;
};

export type RepayRuleInput = { pattern: string; matchType?: MatchType; person: string; share: number; active?: boolean };
export type RepayRuleTest = { rule: RepayRule | null; person: string | null; share: number | null };

/** On a new expense: who pays (part of) it back. `amount` or `share`; neither = all of it. */
export type RepayInput = { person: string; amount?: number; share?: number };

export type ExportParams = { from?: string; to?: string; accountId?: string };

export type Statement = {
  month: string;
  from: string;
  to: string;
  baseCurrency: string;
  income: number;
  expense: number;
  net: number;
  savingsRate: number | null;
  previousIncome: number;
  previousExpense: number;
  byCategory: { label: string; amount: number; share: number; color: string | null }[];
  largest: { date: string; description: string | null; category: string | null; account: string | null; amount: number }[];
  budgets: { category: string; limit: number; spent: number; over: boolean }[];
  subscriptionsMonthly: number;
  accounts: { name: string; currency: string; balance: number; baseBalance: number; change: number }[];
  netWorth: number;
  netWorthChange: number;
  entryCount: number;
};

/** Account-level settings stored on the server (device-only settings stay local). */
export type Preferences = {
  preferredCurrency: string;
  theme: 'system' | 'light' | 'dark';
  language: string;
  privacy: 'off' | 'balances' | 'all';
  appLock: boolean;
  lockDelaySeconds: number;
  timeframe: string;
};

export type FxRates = { base: string; rates: Record<string, number>; fetchedAt: string; stale: boolean };

export type Me = { id: string; username: string; email: string };

/** Who may create an account on the instance: nobody, invite holders, or anyone. */
export type RegistrationMode = 'closed' | 'invite' | 'open';

/** Public instance settings, readable before sign-in. */
export type PublicConfig = { registrationMode: RegistrationMode };

export type Session = { token: string; email: string };

export type ShortcutToken = { token: string; expiresAt: string };

// ---- plan (GET /api/users/me)

export type Plan = 'FREE' | 'PREMIUM';

/** The `limit` field of a 403 `{"error":"plan_limit"}` response. */
export type PlanLimitName = 'accounts' | 'statement_import' | 'statement_email';

/** What the effective plan allows. `maxAccounts: null` = unlimited. */
export type PlanLimits = {
  maxAccounts: number | null;
  statementImport: boolean;
  statementEmail: boolean;
};

/**
 * GET /api/users/me: the user plus what this instance lets them do. With
 * `limitsEnabled: false` (self-hosted default) the plan is always PREMIUM.
 */
export type Profile = Me & {
  plan: Plan;
  limitsEnabled: boolean;
  limits: PlanLimits;
  /** On the AI allowlist and the Claude bridge is configured. */
  aiEnabled: boolean;
  /** Missing on older backends. Only decides whether admin screens are shown; the server checks anyway. */
  role?: Role;
};

// ---- admin (/api/admin, role ADMIN). Counts and profile fields only, never finance data.

export type Role = 'USER' | 'ADMIN' | 'DEBUG';

export type AdminUser = {
  id: string;
  username: string;
  email: string;
  role: Role;
  /** The stored plan, whether or not limits are enabled. */
  plan: Plan;
  status: 'active' | 'locked';
  createdAt: string | null;
  lastLoginAt: string | null;
  lockedAt: string | null;
  /** Last characters of the invite code used to sign up. */
  inviteCodeHint: string | null;
  accountCount: number;
  transactionCount: number;
};

export type AdminStats = {
  totalUsers: number;
  lockedUsers: number;
  premiumUsers: number;
  /** 12 ISO weeks, oldest first; the last one is the current week. */
  signupsPerWeek: { weekStart: string; signups: number }[];
  databaseSizeBytes: number;
};

export type AuditAction =
  | 'PLAN_SET'
  | 'LOCK'
  | 'UNLOCK'
  | 'DELETE_USER'
  | 'PASSWORD_RESET'
  | 'INVITE_CREATE'
  | 'INVITE_REVOKE';

export type AuditEntry = {
  id: string;
  action: AuditAction;
  adminId: string;
  /** null once the admin's account is gone. */
  adminUsername: string | null;
  targetUserId: string | null;
  /** null for invite rows and for deleted users. */
  targetUsername: string | null;
  detail: Record<string, unknown>;
  createdAt: string;
};

export type AuditPage = { items: AuditEntry[]; page: number; size: number; totalItems: number; totalPages: number };

export type PlanSetResult = { userId: string; plan: Plan; effectivePlan: Plan; limits: PlanLimits };

/** The token is returned only by this call; nothing can read it again. */
export type PasswordResetToken = { userId: string; token: string; expiresAt: string };

export type InviteStatus = 'active' | 'used' | 'revoked' | 'expired';

export type Invite = {
  id: string;
  /** The full code, only in the response to creating it. */
  code: string | null;
  codeHint: string;
  note: string | null;
  status: InviteStatus;
  createdAt: string;
  expiresAt: string | null;
  usedAt: string | null;
  revokedAt: string | null;
};

/** `expiresInDays` 1 to 365, or null for a code that never expires. */
export type InviteInput = { expiresInDays?: number | null; note?: string | null };
