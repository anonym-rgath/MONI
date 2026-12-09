import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { OneTimeValues } from './OneTimeValues'

const values = ['aaaa-1111', 'bbbb-2222']

afterEach(() => vi.restoreAllMocks())

describe('One-time values', () => {
  test('Continue works only after confirmation', async () => {
    const done = vi.fn()
    const user = userEvent.setup()
    render(<OneTimeValues title="Recovery codes" values={values} onDone={done} />)
    expect(screen.getByText('aaaa-1111')).toBeInTheDocument()
    const next = screen.getByRole('button', { name: 'Continue' })
    expect(next).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'I have stored the codes safely' }))
    expect(next).toBeEnabled()
    await user.click(next)
    expect(done).toHaveBeenCalledOnce()
  })

  test('copy writes all values to the clipboard', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    render(<OneTimeValues title="Codes" values={values} onDone={() => {}} />)
    // userEvent.setup() replaces navigator.clipboard; override only after that
    vi.stubGlobal('navigator', { clipboard: { writeText: write } })
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(write).toHaveBeenCalledWith('aaaa-1111\nbbbb-2222')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Copied to the clipboard.'))
  })

  test('the status region is permanent; a second copy clears and sets the text again', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
    render(<OneTimeValues title="Codes" values={values} onDone={() => {}} />)
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('')
    const copy = () => screen.getByRole('button', { name: 'Copy' }).click()
    copy()
    await waitFor(() => expect(status).toHaveTextContent('Copied to the clipboard.'))
    copy()
    await waitFor(() => expect(status).toHaveTextContent(/^$/))
    await waitFor(() => expect(status).toHaveTextContent('Copied to the clipboard.'))
    expect(screen.getByRole('status')).toBe(status)
  })

  test('on appearing, focus is on the heading', () => {
    render(<OneTimeValues title="Codes" values={values} onDone={() => {}} />)
    expect(screen.getByRole('heading', { name: 'Codes' })).toHaveFocus()
  })

  test('without a clipboard a notice appears instead of an error', async () => {
    const user = userEvent.setup()
    render(<OneTimeValues title="Codes" values={values} onDone={() => {}} />)
    vi.stubGlobal('navigator', {})
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Copying is not possible here'))
  })

  test('save as file: blob, filename, the object URL is released again', async () => {
    const generate = vi.fn(() => 'blob:moni-test')
    const release = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: generate, revokeObjectURL: release }))
    let filename = ''
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { filename = this.download })
    const user = userEvent.setup()
    render(<OneTimeValues title="Codes" values={values} onDone={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Save as file' }))
    const blob = (generate.mock.calls[0] as unknown as [Blob])[0]
    expect(await blob.text()).toBe('aaaa-1111\nbbbb-2222\n')
    expect(filename).toBe('moni-recovery-codes.txt')
    await waitFor(() => expect(release).toHaveBeenCalledWith('blob:moni-test'))
  })
})
