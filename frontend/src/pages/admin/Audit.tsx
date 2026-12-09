import { useAudit } from '../../api/queries'
import { t, type StringKey } from '../../strings/en'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { errorText } from '../../ui/Messages'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { Table, Cell } from '../../ui/Table'
import { instant } from './helpers'

const COLUMNS: StringKey[] = ['admin.colTime', 'admin.colActor', 'admin.colAction', 'admin.colTarget', 'admin.colIp', 'admin.colDetails']
const without = () => t('admin.none')

// All fields are server data and appear only as text (D5): JSX escapes, the details as JSON text in <code>.
export function Audit() {
  const audit = useAudit()
  const entries = audit.data?.pages.flatMap((p) => p.entries) ?? []
  return (
    <div className="flex flex-col gap-4">
      {audit.isError && <Notice kind="error">{errorText(audit.error)}</Notice>}
      {audit.isPending && <Loading text={t('admin.loading')} />}
      {audit.data && entries.length === 0 && <EmptyState text={t('admin.auditEmpty')} />}
      {entries.length > 0 && (
        <Table id="audit-h" title={t('admin.auditList')} header={COLUMNS.map((k) => t(k))}>
          {entries.map((e) => (
            <tr key={e.id} className="border-t border-border">
              <Cell num>{instant(e.ts)}</Cell>
              <Cell>{e.actor ?? without()}</Cell>
              <Cell><code className="num">{e.action}</code></Cell>
              <Cell><span className="break-all">{e.target ?? without()}</span></Cell>
              <Cell num>{e.ip ?? without()}</Cell>
              <Cell>{e.details ? <code className="num text-sm break-all">{JSON.stringify(e.details)}</code> : without()}</Cell>
            </tr>
          ))}
        </Table>
      )}
      {audit.hasNextPage && (
        <div>
          <Button disabled={audit.isFetchingNextPage} onClick={() => void audit.fetchNextPage()}>
            {audit.isFetchingNextPage ? t('admin.loading') : t('admin.loadOlder')}
          </Button>
        </div>
      )}
    </div>
  )
}
