import { LOAN_PURPOSE_LABELS, summarizeLoan } from '@lendflow/shared'
import type { LoanSummary, SummaryScheduleRow } from '@lendflow/shared'

export interface LoanLabelSource {
  purpose: string
  purpose_description?: string | null
  loan_kind?: string | null
  product_name?: string | null
}

export function loanTitle(loan: LoanLabelSource): string {
  if (loan.loan_kind === 'product' && loan.product_name?.trim()) return loan.product_name.trim()
  const formula = (loan.purpose_description ?? '')
    .split('. ')
    .map(part => part.trim())
    .find(part => part.includes('='))
  if (formula) return formula.split(' due ')[0]
  return LOAN_PURPOSE_LABELS[loan.purpose] ?? loan.purpose
}

export interface ScheduleBit {
  due_date: string
  total_due: number
  total_paid?: number | null
  status: string
  // Present on the borrower list embed; needed for the shared summary.
  principal_due?: number
  principal_paid?: number | null
  interest_due?: number
  interest_paid?: number | null
  late_fee?: number | null
  installment_number?: number
  paid_at?: string | null
}

/** Shared borrower figures for one loan (dashboard, list, totals). */
export function borrowerLoanSummary(
  loan: { status: string; interest_rate?: number | null; loan_schedule?: ScheduleBit[] },
  asOf?: string,
  graceDays?: number | null,
): LoanSummary {
  const rows: SummaryScheduleRow[] = (loan.loan_schedule ?? []).map(row => ({
    ...row,
    principal_due: row.principal_due ?? row.total_due,
    interest_due: row.interest_due ?? 0,
  }))
  return summarizeLoan(loan, rows, asOf, graceDays)
}

export function loanBalance(rows: ScheduleBit[] | undefined) {
  const open = (rows ?? []).filter(row => !['paid', 'waived'].includes(row.status))
  const remaining = open.reduce((sum, row) => sum + Math.max(0, row.total_due - (row.total_paid ?? 0)), 0)
  const paid = (rows ?? []).reduce((sum, row) => sum + Math.max(0, row.total_paid ?? 0), 0)
  const next = [...open].sort((a, b) => a.due_date.localeCompare(b.due_date))[0]
  return { remaining, paid, nextDue: next?.due_date }
}

const OPEN_STATUSES = ['active', 'repaying', 'approved', 'funding', 'fully_funded']

function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date())
}

export function scheduleDisplayStatus(row: { status: string; due_date: string; total_paid?: number | null }, today = manilaToday()) {
  if (row.due_date > today && ['due', 'late', 'missed'].includes(row.status)) {
    return (row.total_paid ?? 0) > 0 ? 'partial' : 'upcoming'
  }
  return row.status
}

function addIsoDays(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export type CollectionBucket = 'overdue' | 'today' | 'upcoming'

export function collectionBucket(due: string, today = manilaToday()): CollectionBucket | null {
  if (due < today) return 'overdue'
  if (due === today) return 'today'
  if (due <= addIsoDays(today, 7)) return 'upcoming'
  return null
}

export function borrowerSnapshot(loans: { status: string; currency?: string; interest_rate?: number | null; loan_schedule?: ScheduleBit[] }[]) {
  const today = manilaToday()
  const soon = addIsoDays(today, 7)
  const open = loans.filter(loan => OPEN_STATUSES.includes(loan.status))
  const currency = open.find(loan => loan.currency)?.currency
  let owed = 0
  let paid = 0
  let overdue = 0
  let dueSoon = 0
  for (const loan of open) {
    if (currency && loan.currency && loan.currency !== currency) continue
    const summary = borrowerLoanSummary(loan, today)
    owed += summary.payoffToday
    paid += summary.paid
    if (!summary.nextDue) continue
    if (summary.nextDue.date < today) overdue += summary.overdue?.amount ?? summary.payoffToday
    else if (summary.nextDue.date <= soon) dueSoon += summary.nextDue.amount
  }
  return { owed, paid, overdue, dueSoon, openCount: open.length, currency }
}

export function personName(users: { name?: string } | { name?: string }[] | null | undefined): string {
  if (!users) return ''
  const row = Array.isArray(users) ? users[0] : users
  return row?.name ?? ''
}
