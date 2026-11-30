import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixedInterestExtensionDate, interestExtensionError, parseInterestExtension, quoteExtensionInterest } from './interest-extension'

describe('interest extension rules', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T17:30:00Z'))
  })

  afterEach(() => vi.useRealTimers())

  it('adds days to the current principal due date and requires that exact date', () => {
    const rule = { mode: 'days', duration: 3 } as const
    expect(fixedInterestExtensionDate(rule, '2026-12-30')).toBe('2027-01-02')
    expect(interestExtensionError(rule, '2026-12-30', '2027-01-02')).toBeNull()
    expect(interestExtensionError(rule, '2026-12-30', '2027-01-03')).toContain('match')
  })

  it('adds weeks from the Manila date if the loan is overdue', () => {
    expect(fixedInterestExtensionDate({ mode: 'weeks', duration: 2 }, '2026-11-30')).toBe('2026-12-16')
  })

  it('keeps custom dates for existing loans and rejects invalid or unchanged dates', () => {
    expect(interestExtensionError(null, '2026-12-04', '2026-12-05')).toBeNull()
    expect(interestExtensionError(null, '2026-12-04', '2026-12-04')).toContain('after')
    expect(interestExtensionError({ mode: 'custom' }, '2026-12-04', '2027-02-30')).toContain('valid')
  })

  it('quotes annual interest in cents for the new period across calendar boundaries', () => {
    expect(quoteExtensionInterest(100000, 0.365, '2026-12-30', '2027-01-04'))
      .toEqual({ days: 5, interest: 500 })
    expect(quoteExtensionInterest(100000, 0.365, '2026-12-02', '2026-12-16'))
      .toEqual({ days: 14, interest: 1400 })
    expect(quoteExtensionInterest(100000, 0.365, '2027-02-01', '2027-02-30'))
      .toEqual({ days: 0, interest: 0 })
  })

  it('rejects disabled requests and malformed lender rules', () => {
    expect(interestExtensionError({ mode: 'disabled' }, '2026-12-04', '2026-12-05')).toContain('disabled')
    expect(parseInterestExtension({ mode: 'weeks', duration: 2 })).toEqual({ mode: 'weeks', duration: 2 })
    expect(parseInterestExtension({ mode: 'days', duration: 1.5 })).toBeNull()
    expect(parseInterestExtension({ mode: 'weeks', duration: 0 })).toBeNull()
  })
})
