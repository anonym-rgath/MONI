import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { ApiError } from '../api/client'
import { Confirm } from './Messages'

// A browser takes the focus from a button that becomes disabled, and it does not come back when the action fails.
test('the confirm button keeps the focus while the action runs and after it failed', async () => {
  let fail = () => {}
  const onConfirm = vi.fn(() => new Promise<void>((_, reject) => { fail = () => reject(new ApiError(409, 'Still in use.')) }))
  const onClose = vi.fn()
  const user = userEvent.setup()
  render(<Confirm title="Delete" text="Delete web?" action="Delete" isOpen onClose={onClose} onConfirm={onConfirm} />)
  const button = screen.getByRole('button', { name: 'Delete' })
  button.focus()

  await user.keyboard('{Enter}')
  expect(button).toHaveAttribute('aria-disabled', 'true')
  expect(button).toBeEnabled() // the attribute disabled would drop the focus
  expect(button).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(onConfirm).toHaveBeenCalledOnce()

  fail()
  expect(await screen.findByRole('alert')).toHaveTextContent('Still in use.')
  expect(button).toHaveAttribute('aria-disabled', 'false')
  expect(button).toHaveFocus()
  expect(onClose).not.toHaveBeenCalled()

  await user.keyboard('{Enter}')
  expect(onConfirm).toHaveBeenCalledTimes(2)
})
