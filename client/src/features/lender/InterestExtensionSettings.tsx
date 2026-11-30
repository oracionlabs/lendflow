import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { parseInterestExtension, type InterestExtension } from '@lendflow/shared'
import api from '@/lib/api'
import { toast } from 'sonner'

interface Props {
  commitmentId: string
  rule?: InterestExtension | null
}

export function InterestExtensionSettings({ commitmentId, rule }: Props) {
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<InterestExtension['mode']>(rule?.mode ?? 'custom')
  const [duration, setDuration] = useState(rule && 'duration' in rule ? String(rule.duration) : '')
  const fixed = mode === 'days' || mode === 'weeks'
  const nextRule = parseInterestExtension({ mode, duration: Number(duration) })
  const save = useMutation({
    mutationFn: (value: InterestExtension) => api.put(`/api/lender/commitments/${commitmentId}/interest-extension`, value),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['commitment', commitmentId] })
      toast.success('Interest extension option saved')
    },
    onError: (error: { response?: { data?: { error?: string } } }) =>
      toast.error(error.response?.data?.error ?? 'Could not save the interest extension option'),
  })

  return (
    <form
      className="card-base space-y-3 p-4 md:p-6"
      onSubmit={event => {
        event.preventDefault()
        if (nextRule) save.mutate(nextRule)
      }}
    >
      <h2 className="font-semibold">Pay interest and extend</h2>
      <p className="text-sm text-muted-foreground">Choose how the borrower can move the principal due date when they pay interest.</p>
      <label className="block text-sm font-medium" htmlFor="interest-extension-mode">Extension option</label>
      <select
        id="interest-extension-mode"
        className="min-h-11 w-full rounded-lg border bg-background px-3 sm:w-auto"
        value={mode}
        onChange={event => setMode(event.target.value as InterestExtension['mode'])}
        disabled={save.isPending}
      >
        <option value="days">Fixed number of days</option>
        <option value="weeks">Fixed number of weeks</option>
        <option value="custom">Borrower chooses a date</option>
        <option value="disabled">Disabled</option>
      </select>
      {fixed && (
        <>
          <label className="block text-sm font-medium" htmlFor="interest-extension-duration">Number of {mode}</label>
          <input
            id="interest-extension-duration"
            type="number"
            min={1}
            max={mode === 'days' ? 3650 : 520}
            required
            className="min-h-11 w-full rounded-lg border bg-background px-3 sm:w-auto"
            value={duration}
            onChange={event => setDuration(event.target.value)}
            disabled={save.isPending}
          />
          <p className="text-sm text-muted-foreground">The extension starts from the later of today and the current principal due date.</p>
        </>
      )}
      <div>
        <button type="submit" className="button-primary min-h-11 px-4" disabled={!nextRule || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save extension option'}
        </button>
      </div>
    </form>
  )
}
