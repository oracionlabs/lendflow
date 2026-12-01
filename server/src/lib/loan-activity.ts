import { supabaseAdmin } from './supabase'
import type { User } from '@lendflow/shared'

export async function canReadLoan(db: ReturnType<typeof supabaseAdmin>, user: User, loan: { id: string; borrower_id: string }) {
  if (user.role === 'admin') return true
  if (user.role === 'borrower') return loan.borrower_id === user.id
  if (user.role !== 'lender') return false
  const { data, error } = await db.from('funding_commitments').select('id')
    .eq('loan_id', loan.id).eq('lender_id', user.id).maybeSingle()
  if (error) throw error
  return Boolean(data)
}

export function completedLoanStatement(loan: { id: string; currency: string }, rows: Array<{
  installment_number: number
  due_date: string
  paid_at: string | null
  principal_paid: number | null
  interest_paid: number | null
  total_paid: number | null
}>) {
  const csv = [['Loan ID', 'Currency', 'Installment', 'Due date', 'Last recorded payment', 'Principal paid', 'Interest paid', 'Total paid']]
  const money = (cents: number | null) => ((cents ?? 0) / 100).toFixed(2)
  const totals = rows.reduce((sum, row) => ({
    principal: sum.principal + (row.principal_paid ?? 0),
    interest: sum.interest + (row.interest_paid ?? 0),
    paid: sum.paid + (row.total_paid ?? 0),
  }), { principal: 0, interest: 0, paid: 0 })
  const currency = /^[A-Z]{3}$/.test(loan.currency) ? loan.currency : ''
  for (const row of rows) {
    csv.push([loan.id, currency, String(row.installment_number), row.due_date, row.paid_at ?? '',
      money(row.principal_paid), money(row.interest_paid), money(row.total_paid)])
  }
  csv.push([loan.id, currency, 'Total', '', '', money(totals.principal), money(totals.interest), money(totals.paid)])
  return csv.map(columns => columns.map(value => '"' + value.replaceAll('"', '""') + '"').join(',')).join('\r\n') + '\r\n'
}
