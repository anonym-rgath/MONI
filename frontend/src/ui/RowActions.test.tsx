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

test('where the menu fits neither below nor above, it takes the larger side and scrolls inside', async () => {
  const user = userEvent.setup()
  vi.stubGlobal('innerHeight', 300)
  const rect = vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(200, 180, 44, 40))
  render(<RowActions name="web" main={{ text: 'Edit', onClick: vi.fn() }} more={['A', 'B', 'C', 'Delete'].map((text) => ({ text, onClick: vi.fn() }))} />)
  await user.click(screen.getByRole('button', { name: 'More actions for web' }))
  const menu = screen.getByRole('list')
  expect(menu).toHaveStyle({ bottom: '126px', maxHeight: '166px' })
  menu.dispatchEvent(new Event('scroll'))
  expect(screen.getByRole('button', { name: 'Delete web' })).toBeInTheDocument()
  rect.mockRestore()
})
