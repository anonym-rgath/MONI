import { render } from '@testing-library/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { api, type ApiError } from '../api/client'
import { AppRoutes } from '../App'
import { SessionProvider } from '../auth/Session'
import { FocusOnNavigate } from '../ui/FocusOnNavigate'
import { AppearanceProvider } from '../ui/Appearance'

function Location() {
  const { pathname, search } = useLocation()
  return <output data-testid="location">{pathname + search}</output>
}

// Test probe in the session context: fires requests through the real client and shows the cache.
export function Probe() {
  const qc = useQueryClient()
  const [value, setValue] = useState('')
  const q = useQuery<unknown, ApiError>({ queryKey: ['probe'], queryFn: () => api.get('/alerts'), enabled: false })
  return (
    <div>
      <button type="button" onClick={() => void q.refetch()}>Send request</button>
      <button type="button" onClick={() => void api.post('/sonde', {}).catch(() => {})}>Writing</button>
      <button type="button" onClick={() => qc.setQueryData(['x'], 'set')}>Set value</button>
      <button type="button" onClick={() => setValue(String(qc.getQueryData(['x'])))}>Read value</button>
      <output data-testid="value">{value}</output>
      <output data-testid="error">{q.error?.detail ?? ''}</output>
    </div>
  )
}

export const showApp = (path: string, extra?: ReactNode) =>
  render(
    <AppearanceProvider>
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <FocusOnNavigate />
          <AppRoutes />
          {extra}
        </SessionProvider>
        <Location />
      </MemoryRouter>
    </AppearanceProvider>,
  )
