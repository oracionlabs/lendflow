import { describe, expect, it } from 'vitest'
import { quoteAsOfToday, manilaToday } from './advance'
import { summarizeLoan, type SummaryScheduleRow } from './loan-summary'

const RATE = 0.365 // 0.1% per day keeps the math easy to read

function row(over: Partial<SummaryScheduleRow> & { due_date: string }): SummaryScheduleRow {
  return {
    installment_number: 1,
    principal_due: 100_000,
    principal_paid: 0,
    interest_due: 3_650,
    interest_paid: 0,
    total_due: 103_650,
    total_paid: 0,
    late_fee: 0,
    status: 'upcoming',
    ...over,
  }
}

const loan = { status: 'active', interest_rate: RATE }

describe('summarizeLoan', () => {
  it('single bullet loan not yet due', () => {
    const s = summarizeLoan(loan, [row({ due_date: '2026-01-31' })], '2026-01-01')
    expect(s.state).toBe('upcoming')
    expect(s.progressPct).toBe(0)
    expect(s.principalRemaining).toBe(100_000)
    expect(s.scheduledRemaining).toBe(103_650)
    expect(s.nextDue).toMatchObject({ date: '2026-01-31', amount: 103_650, daysTo: 30 })
    expect(s.overdue).toBeNull()
  })

  it('monthly loan with 3 of 12 paid', () => {
    const rows = Array.from({ length: 12 }, (_, i) =>
      row({
        installment_number: i + 1,
        due_date: `2026-${String(i + 1).padStart(2, '0')}-15`,
        principal_due: 10_000, interest_due: 0, total_due: 10_000,
        total_paid: i < 3 ? 10_000 : 0, principal_paid: i < 3 ? 10_000 : 0,
        status: i < 3 ? 'paid' : 'upcoming',
        paid_at: i < 3 ? `2026-0${i + 1}-14T00:00:00Z` : undefined,
      }))
    const s = summarizeLoan({ status: 'repaying', interest_rate: 0 }, rows, '2026-04-01')
    expect(s.progressPct).toBe(25)
    expect(s.nextDue?.installmentNumber).toBe(4)
    expect(s.paymentsMade).toBe(3)
    expect(s.paid).toBe(30_000)
  })

  it('partial payment counts toward progress and next amount is the remainder', () => {
    const r = row({ due_date: '2026-01-31', status: 'partial', interest_paid: 3_650, total_paid: 3_650 })
    const s = summarizeLoan(loan, [r], '2026-01-01')
    expect(s.paid).toBe(3_650)
    expect(s.progressPct).toBe(4) // 3650 / 103650
    expect(s.nextDue?.amount).toBe(100_000)
    expect(s.nextDue?.paidSoFar).toBe(3_650)
  })

  it('early payoff is cheaper than scheduled by the interest saved', () => {
    const s = summarizeLoan(loan, [row({ due_date: '2026-01-31' })], '2026-01-01')
    expect(s.payoffToday).toBe(100_650) // 30 days early saves 3000 of the 3650 interest
    expect(s.payoffToday).toBeLessThan(s.scheduledRemaining)
  })

  it('overdue by 2 days while still in grace', () => {
    const s = summarizeLoan(loan, [row({ due_date: '2026-01-01', status: 'due' })], '2026-01-03', 5)
    expect(s.state).toBe('overdue')
    expect(s.overdue).toMatchObject({ days: 2, graceLeft: 3, amount: 103_650, lateFees: 0 })
    expect(s.payoffToday).toBe(103_650 + 200) // 2 days of late interest
  })

  it('late status with late fee includes the fee and has no grace countdown', () => {
    const s = summarizeLoan(loan, [row({ due_date: '2026-01-01', status: 'late', late_fee: 2_500 })], '2026-01-10', 5)
    expect(s.overdue).toMatchObject({ days: 9, graceLeft: null, lateFees: 2_500, amount: 106_150 })
    expect(s.nextDue?.amount).toBe(106_150)
  })

  it('classifies due today, tomorrow and 40 days out', () => {
    const r = [row({ due_date: '2026-02-10' })]
    expect(summarizeLoan(loan, r, '2026-02-10').state).toBe('due_today')
    expect(summarizeLoan(loan, r, '2026-02-09')).toMatchObject({ state: 'upcoming', nextDue: { daysTo: 1 } })
    expect(summarizeLoan(loan, r, '2026-01-01')).toMatchObject({ state: 'upcoming', nextDue: { daysTo: 40 } })
  })

  it('default asOf is the Manila date, not the UTC date', () => {
    // 2026-01-01T23:30Z is already 2026-01-02 in Manila
    expect(manilaToday(new Date('2026-01-01T23:30:00Z'))).toBe('2026-01-02')
    const s = summarizeLoan(loan, [row({ due_date: '2026-01-02' })], manilaToday(new Date('2026-01-01T23:30:00Z')))
    expect(s.state).toBe('due_today')
  })

  it('interest-only roll then extension keeps progress within 0-100 and paid unchanged', () => {
    const rolled = row({ due_date: '2026-03-31', status: 'partial', interest_due: 7_300, total_due: 107_300, interest_paid: 3_650, total_paid: 3_650 })
    const s = summarizeLoan(loan, [rolled], '2026-02-01')
    expect(s.paid).toBe(3_650)
    expect(s.progressPct).toBeGreaterThanOrEqual(0)
    expect(s.progressPct).toBeLessThanOrEqual(99)
  })

  it('paid off: completed status or no open rows', () => {
    const done = row({ due_date: '2026-01-31', status: 'paid', total_paid: 103_650, principal_paid: 100_000, interest_paid: 3_650, paid_at: '2026-01-20T00:00:00Z' })
    const a = summarizeLoan({ status: 'completed', interest_rate: RATE }, [done], '2026-02-01')
    expect(a).toMatchObject({ state: 'paid_off', progressPct: 100, nextDue: null, payoffToday: 0, interestPaid: 3_650, lastPaidAt: '2026-01-20T00:00:00Z' })
    const b = summarizeLoan(loan, [row({ due_date: '2026-01-31', status: 'waived' })], '2026-02-01')
    expect(b).toMatchObject({ state: 'paid_off', progressPct: 100, nextDue: null })
  })

  it('non-live loans are pending with no ring progress', () => {
    const s = summarizeLoan({ status: 'funding', interest_rate: RATE }, [], '2026-02-01')
    expect(s.state).toBe('pending')
    expect(s.progressPct).toBe(0)
  })

  it('does not throw on zero rate, empty schedule or NaN rate', () => {
    expect(() => summarizeLoan({ status: 'active', interest_rate: 0 }, [row({ due_date: '2026-01-31' })], '2026-01-01')).not.toThrow()
    expect(summarizeLoan(loan, [], '2026-01-01').nextDue).toBeNull()
    expect(summarizeLoan(loan, null, '2026-01-01').paid).toBe(0)
    const s = summarizeLoan({ status: 'active', interest_rate: NaN }, [row({ due_date: '2026-01-31' })], '2026-01-01')
    expect(Number.isFinite(s.payoffToday)).toBe(true)
  })

  it('payoffToday always equals quoteAsOfToday().payment_today (Pay now parity)', () => {
    const cases: [SummaryScheduleRow[], string][] = [
      [[row({ due_date: '2026-01-31' })], '2026-01-01'],
      [[row({ due_date: '2026-01-01', status: 'due' })], '2026-01-09'],
      [[row({ due_date: '2026-01-31', status: 'partial', total_paid: 3_650, interest_paid: 3_650 })], '2026-01-31'],
    ]
    for (const [rows, asOf] of cases) {
      expect(summarizeLoan(loan, rows, asOf).payoffToday).toBe(quoteAsOfToday(rows, RATE, asOf)!.payment_today)
    }
  })
})
