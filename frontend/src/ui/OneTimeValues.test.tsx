import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Einmalwerte } from './OneTimeValues'

const werte = ['aaaa-1111', 'bbbb-2222']

afterEach(() => vi.restoreAllMocks())

describe('Einmalwerte', () => {
  test('Weiter geht erst nach der Bestätigung', async () => {
    const fertig = vi.fn()
    const user = userEvent.setup()
    render(<Einmalwerte titel="Recovery codes" werte={werte} onFertig={fertig} />)
    expect(screen.getByText('aaaa-1111')).toBeInTheDocument()
    const weiter = screen.getByRole('button', { name: 'Continue' })
    expect(weiter).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'I have stored the codes safely' }))
    expect(weiter).toBeEnabled()
    await user.click(weiter)
    expect(fertig).toHaveBeenCalledOnce()
  })

  test('Kopieren schreibt alle Werte in die Zwischenablage', async () => {
    const schreiben = vi.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    render(<Einmalwerte titel="Codes" werte={werte} onFertig={() => {}} />)
    // userEvent.setup() ersetzt navigator.clipboard; erst danach überschreiben
    vi.stubGlobal('navigator', { clipboard: { writeText: schreiben } })
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(schreiben).toHaveBeenCalledWith('aaaa-1111\nbbbb-2222')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Copied to the clipboard.'))
  })

  test('Statusbereich steht dauerhaft; ein zweites Kopieren leert und setzt den Text neu', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
    render(<Einmalwerte titel="Codes" werte={werte} onFertig={() => {}} />)
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('')
    const kopieren = () => screen.getByRole('button', { name: 'Copy' }).click()
    kopieren()
    await waitFor(() => expect(status).toHaveTextContent('Copied to the clipboard.'))
    kopieren()
    await waitFor(() => expect(status).toHaveTextContent(/^$/))
    await waitFor(() => expect(status).toHaveTextContent('Copied to the clipboard.'))
    expect(screen.getByRole('status')).toBe(status)
  })

  test('der Fokus liegt beim Erscheinen auf der Überschrift', () => {
    render(<Einmalwerte titel="Codes" werte={werte} onFertig={() => {}} />)
    expect(screen.getByRole('heading', { name: 'Codes' })).toHaveFocus()
  })

  test('ohne Zwischenablage erscheint ein Hinweis statt eines Fehlers', async () => {
    const user = userEvent.setup()
    render(<Einmalwerte titel="Codes" werte={werte} onFertig={() => {}} />)
    vi.stubGlobal('navigator', {})
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Copying is not possible here'))
  })

  test('Als Datei speichern: Blob, Dateiname, Object-URL wird wieder freigegeben', async () => {
    const erzeugen = vi.fn(() => 'blob:moni-test')
    const freigeben = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: erzeugen, revokeObjectURL: freigeben }))
    let dateiname = ''
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { dateiname = this.download })
    const user = userEvent.setup()
    render(<Einmalwerte titel="Codes" werte={werte} onFertig={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Save as file' }))
    const blob = (erzeugen.mock.calls[0] as unknown as [Blob])[0]
    expect(await blob.text()).toBe('aaaa-1111\nbbbb-2222\n')
    expect(dateiname).toBe('moni-recovery-codes.txt')
    await waitFor(() => expect(freigeben).toHaveBeenCalledWith('blob:moni-test'))
  })
})
