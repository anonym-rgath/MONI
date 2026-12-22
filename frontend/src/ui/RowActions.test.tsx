import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { axe } from 'vitest-axe'
import { expect, test, vi } from 'vitest'
import { RowActions } from './RowActions'

test('one action stays visible, the others are behind the menu button', async () => {
  const user = userEvent.setup()
  const edit = vi.fn()
  const remove = vi.fn()
  const { container } = render(<RowActions name="web" main={{ text: 'Edit', onClick: edit }} more={[false, { text: 'Disable', onClick: vi.fn(), disabled: true }, { text: 'Delete', onClick: remove, danger: true }]} />)
  await user.click(screen.getByRole('button', { name: 'Edit web' }))
  expect(edit).toHaveBeenCalledOnce()
  const more = screen.getByRole('button', { name: 'More actions for web' })
  expect(more).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByRole('button', { name: 'Delete web' })).not.toBeInTheDocument()

  await user.click(more)
  expect(more).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('button', { name: 'Disable web' })).toBeDisabled()
  expect(await axe(container)).toHaveNoViolations()
  await user.click(screen.getByRole('button', { name: 'Delete web' }))
  expect(remove).toHaveBeenCalledOnce()
  expect(more).toHaveAttribute('aria-expanded', 'false')
  expect(more).toHaveFocus() // so that a dialog opened by the action returns the focus here
})

test('Escape, a click outside, scrolling and leaving with Tab close the menu', async () => {
  const user = userEvent.setup()
  render(<><RowActions name="web" main={{ text: 'Edit', onClick: vi.fn() }} more={[{ text: 'Delete', onClick: vi.fn() }]} /><button>next</button></>)
  const more = screen.getByRole('button', { name: 'More actions for web' })
  const closed = () => expect(screen.queryByRole('button', { name: 'Delete web' })).not.toBeInTheDocument()
  await user.click(more)
  await user.keyboard('{Escape}')
  closed()
  expect(more).toHaveFocus()
  await user.click(more)
  await user.click(document.body)
  closed()
  await user.click(more)
  await user.tab()
  expect(screen.getByRole('button', { name: 'Delete web' })).toHaveFocus()
  await user.tab()
  closed()
  await user.click(more)
  window.dispatchEvent(new Event('scroll'))
  await vi.waitFor(closed)
})
