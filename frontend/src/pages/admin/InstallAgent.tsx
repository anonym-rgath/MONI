import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { queryKeys } from '../../api/queries'
import { api } from '../../api/client'
import type { NewEnrollment } from '../../api/types'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Button } from '../../ui/Button'
import { instant } from './helpers'

type Os = 'linux' | 'windows'

function download(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 0) // after the click, otherwise the download can abort
}

// The script holds the one-time token: it lives only in this component's state (D5), never in the query cache.
function Ready({ result, onDone }: { result: NewEnrollment; onDone: () => void }) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), []) // announce the view change
  const linux = result.os === 'linux'
  return (
    <section className="flex flex-col gap-4">
      <h2 ref={title} tabIndex={-1} className="text-title font-semibold tracking-tight">{t('admin.installReadyTitle', { name: result.name })}</h2>
      <p>{t('admin.installReadyText', { file: result.filename })}</p>
      <pre className="code overflow-x-auto rounded-lg bg-bg p-3">{t(linux ? 'admin.installLinuxRun' : 'admin.installWindowsRun')}</pre>
      <p className="text-sm text-muted">{t(linux ? 'admin.installLinuxNeeds' : 'admin.installWindowsNeeds')}</p>
      <p className="text-sm">{t('admin.installValid', { until: instant(result.expires_at) })}</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => download(result.filename, result.script)}>{t('admin.installDownloadAgain')}</Button>
        <Button kind="primary" onClick={onDone}>{t('admin.installDone')}</Button>
      </div>
    </section>
  )
}

export function InstallAgent({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [os, setOs] = useState<Os>('linux')
  const [url, setUrl] = useState('')
  const [managerUrl, setManagerUrl] = useState(location.origin)
  const [result, setResult] = useState<NewEnrollment | null>(null)
  const create = useMutation({ mutationFn: (body: object) => api.post<NewEnrollment>('/agent-enrollments', body), gcTime: 0 })

  async function send() {
    const r = await create.mutateAsync({ name: name.trim(), os, url: url.trim(), manager_url: managerUrl.trim() })
    download(r.filename, r.script)
    setResult(r)
    await qc.invalidateQueries({ queryKey: queryKeys.enrollments, exact: true })
  }

  if (result) return <Ready result={result} onDone={onDone} />
  return (
    <>
      <p className="text-sm text-muted">{t('admin.installIntro')}</p>
      <Form onSubmit={send} submit={t('admin.installCreate')}>
        <Field label={t('admin.fName')} value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" />
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="mb-1 p-0 text-sm font-medium">{t('admin.installOs')}</legend>
          {(['linux', 'windows'] as const).map((o) => (
            <label key={o} className="flex min-h-11 cursor-pointer items-center gap-3">
              <input type="radio" name="install-os" checked={os === o} onChange={() => setOs(o)} className="size-5 accent-[var(--primary)]" />
              {t(o === 'linux' ? 'admin.installLinux' : 'admin.installWindows')}
            </label>
          ))}
        </fieldset>
        <Field label={t('admin.installUrl')} notice={t('admin.installUrlHint')} value={url} onChange={(e) => setUrl(e.target.value)}
          placeholder={`https://${name.trim() || 'server'}:9810`} required inputMode="url" autoComplete="off" spellCheck={false} />
        <Field label={t('admin.installManagerUrl')} notice={t('admin.installManagerUrlHint')} value={managerUrl}
          onChange={(e) => setManagerUrl(e.target.value)} required inputMode="url" autoComplete="off" spellCheck={false} />
      </Form>
      <Button onClick={onCancel}>{t('admin.cancel')}</Button>
    </>
  )
}
