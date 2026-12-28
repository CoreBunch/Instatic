import { afterEach, describe, expect, it } from 'bun:test'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { TagInput } from '@ui/components/TagInput'

const IN_USE = [{ tag: 'pro', note: '3 members' }, { tag: 'founder' }, { tag: 'beta' }]

function Host({ maxTags, start = [], suggestions = IN_USE }: { maxTags?: number; start?: string[]; suggestions?: typeof IN_USE }) {
  const [tags, setTags] = useState(start)
  return (
    <>
      <TagInput value={tags} onChange={setTags} ariaLabel="Tags" suggestions={suggestions} maxTags={maxTags} normalize={(raw) => raw.trim().toLowerCase()} validate={(tag) => (tag.includes('!') ? 'No' : null)} />
      <output>{tags.join(',')}</output>
    </>
  )
}
const options = () => screen.queryAllByRole('option').map((option) => option.textContent)
const chosen = () => document.querySelector('output')?.textContent
const type = (text: string) => fireEvent.change(screen.getByLabelText('Tags'), { target: { value: text } })
const press = (key: string) => fireEvent.keyDown(screen.getByLabelText('Tags'), { key })

describe('TagInput suggestions', () => {
  afterEach(cleanup)

  it('offers the tags in use as soon as the field is entered, and adds the one that is picked', () => {
    render(<Host />)
    fireEvent.focus(screen.getByLabelText('Tags'))
    expect(options()).toEqual(['pro3 members', 'founder', 'beta'])
    fireEvent.click(screen.getByRole('option', { name: 'founder' }))
    expect(chosen()).toBe('founder')
    expect(options()).toEqual(['pro3 members', 'beta'])
  })

  it('narrows down while typing, and offers to create only a tag that is new and allowed', () => {
    render(<Host />)
    type('fo')
    expect(options()).toEqual(['founder', 'Create “fo”'])
    type('beta')
    expect(options()).toEqual(['beta'])
    type('fo!')
    expect(options()).toEqual([])
  })

  it('is worked with the arrow keys, and Enter without them adds what is typed', () => {
    render(<Host />)
    type('fo')
    press('Enter')
    expect(chosen()).toBe('fo')
    press('ArrowUp')
    press('Enter')
    expect(chosen()).toBe('fo,beta')
    press('ArrowDown')
    press('Enter')
    expect(chosen()).toBe('fo,beta,pro')
  })

  it('does not make a tag of a half-typed one when the field is left, but keeps one that is like no other', () => {
    render(<Host />)
    type('found')
    fireEvent.blur(screen.getByLabelText('Tags'))
    expect(chosen()).toBe('')
    expect(screen.getByRole('alert').textContent).toContain('Press Enter to create it')
    type('founder')
    fireEvent.blur(screen.getByLabelText('Tags'))
    expect(chosen()).toBe('founder')
    type('vip')
    fireEvent.blur(screen.getByLabelText('Tags'))
    expect(chosen()).toBe('founder,vip')
  })

  it('gives way to the tag once there is no room for another', () => {
    render(<Host maxTags={1} start={['pro']} />)
    expect(screen.queryByLabelText('Tags')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove pro' }))
    expect(screen.getByLabelText('Tags')).toBeTruthy()
  })

  it('is a plain field without suggestions', () => {
    render(<Host suggestions={[]} />)
    type('new')
    expect(options()).toEqual([])
    press('Enter')
    expect(chosen()).toBe('new')
  })
})
