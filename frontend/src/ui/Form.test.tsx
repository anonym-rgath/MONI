import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import { ApiError } from '../api/client'
import { Field } from './Field'
import { Form } from './Form'

describe('Field', () => {
  test('label, hint and error are connected to the input', () => {
    render(<Field label="Name" notice="Dein Anzeigename" error="Pflichtfeld" />)
    const field = screen.getByLabelText('Name')
    expect(field).toHaveAccessibleDescription('Dein Anzeigename Pflichtfeld')
    expect(field).toBeInvalid()
  })

  test('without an error the field is valid and has no description', () => {
    render(<Field label="Name" />)
    expect(screen.getByLabelText('Name')).not.toHaveAttribute('aria-invalid')
    expect(screen.getByLabelText('Name')).not.toHaveAttribute('aria-describedby')
  })
})

describe('Form', () => {
  test('shows the API message as an alert at the top and keeps the inputs', async () => {
    const user = userEvent.setup()
    render(
      <Form submit="Send" onSubmit={() => Promise.reject(new ApiError(400, 'Wrong.'))}>
        <Field label="Value" defaultValue="" />
      </Form>,
    )
    await user.type(screen.getByLabelText('Value'), 'abc')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong.')
    expect(screen.getByLabelText('Value')).toHaveValue('abc')
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  test('locks double submit during the request', async () => {
    let done = () => {}
    const called = vi.fn(() => new Promise<void>((r) => { done = r }))
    const user = userEvent.setup()
    render(<Form submit="Send" onSubmit={called}><Field label="Value" /></Form>)
    const button = screen.getByRole('button', { name: 'Send' })
    await user.click(button)
    await user.click(button)
    expect(called).toHaveBeenCalledOnce()
    expect(button).toBeDisabled()
    done()
    await waitFor(() => expect(button).toBeEnabled())
  })
})
