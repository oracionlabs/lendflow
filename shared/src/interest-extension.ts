import { daysBetween, manilaToday } from './advance'

export type InterestExtension =
  | { mode: 'custom' | 'disabled' }
  | { mode: 'days' | 'weeks'; duration: number }

export function parseInterestExtension(value: unknown): InterestExtension | null {
  if (!value || typeof value !== 'object' || !('mode' in value)) return null
  const { mode } = value
  if (mode === 'custom' || mode === 'disabled') return { mode }
  if ((mode !== 'days' && mode !== 'weeks') || !('duration' in value)) return null
  const { duration } = value
  if (typeof duration !== 'number' || !Number.isInteger(duration) || duration < 1 ||
    duration > (mode === 'days' ? 3650 : 520)) return null
  return { mode, duration }
}

export function interestExtensionBase(currentDue: string, today = manilaToday()): string {
  return currentDue > today ? currentDue : today
}

export function addCalendarDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
}

export function isCalendarDate(date: string): boolean {
  const timestamp = Date.parse(`${date}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(timestamp) && addCalendarDays(date, 0) === date
}

export function quoteExtensionInterest(principal: number, annualRate: number, from: string, due: string) {
  const days = isCalendarDate(due) ? Math.max(0, daysBetween(from, due)) : 0
  const rate = Number.isFinite(annualRate) ? Math.max(0, annualRate) : 0
  return { days, interest: Math.round(Math.max(0, principal) * rate * days / 365) }
}

export function fixedInterestExtensionDate(rule: InterestExtension | null | undefined, currentDue: string): string | null {
  if (rule?.mode !== 'days' && rule?.mode !== 'weeks') return null
  return addCalendarDays(interestExtensionBase(currentDue), rule.duration * (rule.mode === 'weeks' ? 7 : 1))
}

export function interestExtensionError(rule: InterestExtension | null | undefined, currentDue: string, due: string): string | null {
  if (rule?.mode === 'disabled') return 'Your lender has disabled interest-only extensions'
  if (!isCalendarDate(due)) {
    return 'Choose a valid new due date'
  }
  const fixed = fixedInterestExtensionDate(rule, currentDue)
  if (fixed && due !== fixed) return 'The new due date must match the extension set by your lender'
  if (daysBetween(currentDue, due) <= 0) return 'Choose a date after the current due date'
  return null
}

export function lastOpenPrincipalDue(rows: ReadonlyArray<{
  due_date: string
  status: string
  principal_due: number
  principal_paid?: number | null
}>): string | undefined {
  return rows.filter(row => !['paid', 'waived'].includes(row.status) && row.principal_due > (row.principal_paid ?? 0))
    .at(-1)?.due_date
}
