import type { ReactNode } from 'react'
import { useInfo } from '../../api/queries'
import { t, type StringKey } from '../../strings/en'
import { Loading } from '../../ui/Loading'
import { errorText } from '../../ui/Messages'
import { Notice } from '../../ui/Notice'

const REPO = 'https://github.com/anonym-rgath/MONI'
const DOCS: [string, StringKey][] = [
  ['installation', 'help.installation'],
  ['pairing', 'help.pairing'],
  ['alerts', 'help.alerts'],
  ['checks', 'help.checks'],
  ['operations', 'help.operations'],
  ['backup', 'help.backup'],
  ['upgrade', 'help.upgrade'],
  ['api', 'help.api'],
]

const External = ({ to, children }: { to: string; children: ReactNode }) =>
  <a href={to} target="_blank" rel="noreferrer" className="text-accent underline underline-offset-3">{children}</a>

const Card = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <section aria-labelledby={id} className="card flex max-w-3xl flex-col gap-2 p-5">
    <h2 id={id} className="m-0 text-title font-semibold tracking-tight">{title}</h2>
    {children}
  </section>
)

// Running version and links; the documentation is that of the running version, not the latest.
export function Help() {
  const info = useInfo()
  const version = info.data?.version
  const files = `${REPO}/blob/v${version}`
  return (
    <div className="flex flex-col gap-4">
      {info.isPending && <Loading />}
      {info.isError && <Notice kind="error">{errorText(info.error)}</Notice>}
      {version && (
        <>
          <Card id="help-version" title={t('help.version')}>
            <p className="num m-0">{t('help.running', { version })}</p>
            <p className="m-0"><External to={`${files}/CHANGELOG.md`}>{t('help.changes')}</External></p>
          </Card>
          <Card id="help-docs" title={t('help.docs')}>
            <p className="m-0 text-sm text-muted">{t('help.docsText')}</p>
            <ul className="m-0 grid list-none gap-x-6 gap-y-2 p-0 sm:grid-cols-2">
              {DOCS.map(([file, text]) => <li key={file}><External to={`${files}/docs/${file}.md`}>{t(text)}</External></li>)}
            </ul>
          </Card>
        </>
      )}
      <Card id="help-problem" title={t('help.problem')}>
        <p className="m-0"><External to={`${REPO}/issues`}>{t('help.issue')}</External></p>
      </Card>
    </div>
  )
}
