import { daysBetween, manilaToday, quoteAsOfToday } from './advance'

export interface SummaryScheduleRow {
  id?: string
  installment_number?: number
  due_date: string
  principal_due: number
  principal_paid?: number | null
  interest_due: number
  interest_paid?: number | null
  total_due: number
  total_paid?: number | null
  late_fee?: number | null
  status: string
  paid_at?: string | null
}

export interface SummaryLoan {
  status: string
  interest_rate?: number | null
}

export type LoanSummaryState = 'upcoming' | 'due_today' | 'overdue' | 'paid_off' | 'pending'

export interface LoanSummary {
  status: string
  state: LoanSummaryState
  principalRemaining: number
  /** Principal plus interest through `asOf`. Same number as the Pay now button. */
  payoffToday: number
  scheduledRemaining: number
  paid: number
  /** Interest actually paid so far. */
  interestPaid: number
  /** 0-100, whole number. */
  progressPct: number
  paymentsMade: number
  lastPaidAt: string | null
  nextDue: { date: string; amount: number; paidSoFar: number; totalDue: number; daysTo: number; installmentNumber: number | null } | null
  overdue: { amount: number; lateFees: number; days: number; graceLeft: number | null } | null
}

const CLOSED_ROW = ['paid', 'waived']
const ACTIVE_STATUSES = ['active', 'repaying']

function n(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Single source of truth for the borrower dashboard, the loan page and Pay now.
 * Pure: pass `asOf` (Manila date, YYYY-MM-DD) for deterministic results.
 */
export function summarizeLoan(
  loan: SummaryLoan,
  schedule: SummaryScheduleRow[] | null | undefined,
  asOf: string = manilaToday(),
  graceDays?: number | null,
): LoanSummary {
  const rows = schedule ?? []
  const open = rows
    .filter(row => !CLOSED_ROW.includes(row.status) && n(row.total_due) - n(row.total_paid) > 0)
    .sort((a, b) => a.due_date.localeCompare(b.due_date))

  const rate = n(loan.interest_rate)
  const quote = open.length ? quoteAsOfToday(open, rate, asOf) : null
  const principalRemaining = open.reduce((sum, row) => sum + Math.max(0, n(row.principal_due) - n(row.principal_paid)), 0)
  const scheduledRemaining = open.reduce((sum, row) => sum + Math.max(0, n(row.total_due) - n(row.total_paid)), 0)
  const payoffToday = quote?.payment_today ?? 0
  const paid = rows.reduce((sum, row) => sum + Math.max(0, n(row.total_paid)), 0)
  const interestPaid = rows.reduce((sum, row) => sum + Math.max(0, n(row.interest_paid)), 0)
  const paidRows = rows.filter(row => row.paid_at || n(row.total_paid) > 0)
  const lastPaidAt = paidRows.map(row => row.paid_at).filter((v): v is string => !!v).sort().pop() ?? null

  const paidOff = loan.status === 'completed' || (rows.length > 0 && open.length === 0 && ACTIVE_STATUSES.includes(loan.status))
  const live = ACTIVE_STATUSES.includes(loan.status)

  let progressPct = 0
  if (paidOff) progressPct = 100
  else {
    const total = paid + scheduledRemaining
    if (total > 0) progressPct = Math.min(99, Math.max(0, Math.round((paid / total) * 100)))
  }

  const first = open[0]
  const nextDue = first
    ? {
        date: first.due_date.slice(0, 10),
        amount: Math.max(0, n(first.total_due) - n(first.total_paid)) + n(first.late_fee),
        paidSoFar: Math.max(0, n(first.total_paid)),
        totalDue: n(first.total_due),
        daysTo: daysBetween(asOf, first.due_date),
        installmentNumber: first.installment_number ?? null,
      }
    : null

  const lateRows = open.filter(row => row.due_date.slice(0, 10) < asOf.slice(0, 10))
  let overdue: LoanSummary['overdue'] = null
  if (lateRows.length) {
    const lateFees = lateRows.reduce((sum, row) => sum + n(row.late_fee), 0)
    const days = -daysBetween(asOf, lateRows[0].due_date)
    const graceRow = lateRows.find(row => row.status === 'due')
    overdue = {
      amount: lateRows.reduce((sum, row) => sum + Math.max(0, n(row.total_due) - n(row.total_paid)), 0) + lateFees,
      lateFees,
      days,
      graceLeft: graceRow && typeof graceDays === 'number' && graceDays >= 0
        ? Math.max(0, graceDays - -daysBetween(asOf, graceRow.due_date))
        : null,
    }
  }

  let state: LoanSummaryState
  if (paidOff) state = 'paid_off'
  else if (!live || !nextDue) state = 'pending'
  else if (overdue) state = 'overdue'
  else if (nextDue.daysTo === 0) state = 'due_today'
  else state = 'upcoming'

  return {
    status: loan.status,
    state,
    principalRemaining,
    payoffToday,
    scheduledRemaining,
    paid,
    interestPaid,
    progressPct,
    paymentsMade: paidRows.length,
    lastPaidAt,
    nextDue,
    overdue,
  }
}
