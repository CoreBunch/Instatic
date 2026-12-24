import { afterEach, describe, expect, it } from 'bun:test'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Audience } from '@core/mail'
import { AudienceEditor } from '@admin/pages/email/campaigns/AudienceEditor'

function Host({ start }: { start: Audience }) {
  const [audience, setAudience] = useState(start)
  return (
    <>
      <AudienceEditor audience={audience} onChange={setAudience} options={{ tags: [], profile: [], broadcasts: [] }} everyone="Everyone" />
      <button type="button" onClick={() => setAudience(start)}>Undo</button>
    </>
  )
}
const shown = () => screen.getAllByRole<HTMLInputElement>('spinbutton').map((input) => input.value)

describe('the days of a condition', () => {
  afterEach(cleanup)
  const start: Audience = { match: 'all', conditions: [{ field: 'joined', op: 'within', days: 7 }, { field: 'active', op: 'within', days: 60 }] }

  it('belong to the row they are shown in after another row is removed', () => {
    render(<Host start={start} />)
    fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '8' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove this condition' })[0])
    expect(shown()).toEqual(['60'])
  })

  it('follow changes that are undone, and are left alone while they are typed', () => {
    render(<Host start={start} />)
    const [first] = screen.getAllByRole('spinbutton')
    fireEvent.change(first, { target: { value: '' } })
    expect(shown()).toEqual(['', '60'])
    fireEvent.change(first, { target: { value: '12' } })
    fireEvent.click(screen.getByText('Undo'))
    expect(shown()).toEqual(['7', '60'])
  })
})
