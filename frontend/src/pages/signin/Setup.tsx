import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Navigate } from 'react-router'
import { queryKeys } from '../../api/queries'
import { api } from '../../api/client'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { useTitle } from '../../ui/useTitle'
import { SignInFrame, Heading } from './SignInFrame'
import { useAfterStep } from './next'

export function Setup() {
  useTitle(t('pages.setup'))
  const qc = useQueryClient()
  const afterStep = useAfterStep()
  const [f, setF] = useState({ setup_token: '', name: '', email: '', password: '' })
  const setup = useQuery({ queryKey: queryKeys.setup, retry: false, queryFn: () => api.get<{ required: boolean }>('/setup') })
  const field = (name: keyof typeof f) => ({ value: f[name], onChange: (e: { target: { value: string } }) => setF({ ...f, [name]: e.target.value }), required: true })

  if (setup.data && !setup.data.required) return <Navigate to="/login" replace />
  return (
    <SignInFrame>
      <Heading>{t('pages.setup')}</Heading>
      {setup.isPending ? (
        <p role="status">{t('guard.loading')}</p>
      ) : (
        <Form
          submit={t('setup.create')}
          onSubmit={async () => {
            await api.post('/setup', f)
            qc.removeQueries({ queryKey: queryKeys.setup }) // otherwise the login sends back with the old value
            await afterStep()
          }}
        >
          <Field label={t('setup.setupToken')} notice={t('setup.setupTokenHint')} autoComplete="off" spellCheck={false} {...field('setup_token')} />
          <Field label={t('setup.name')} autoComplete="name" {...field('name')} />
          <Field label={t('setup.email')} type="email" autoComplete="username" spellCheck={false} {...field('email')} />
          <Field label={t('setup.password')} type="password" autoComplete="new-password" {...field('password')} />
        </Form>
      )}
    </SignInFrame>
  )
}
