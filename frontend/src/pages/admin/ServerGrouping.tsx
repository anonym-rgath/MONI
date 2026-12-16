import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../../api/client'
import { queryKeys, useServer } from '../../api/queries'
import type { Server } from '../../api/types'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Selection, commaList } from '../alerts/fields'

// Tags and "depends on" of one server; the API refuses loops and names the reason.
export function ServerGrouping({ server, onDone }: { server: Server; onDone: () => void }) {
  const qc = useQueryClient()
  const others = (useServer().data ?? []).filter((s) => s.id !== server.id)
  const [tags, setTags] = useState((server.tags ?? []).join(', '))
  const [parent, setParent] = useState(server.parent_id == null ? '' : String(server.parent_id))

  async function send() {
    await api.patch(`/servers/${server.id}`, { tags: commaList(tags), parent_id: parent ? Number(parent) : null })
    await Promise.all([qc.invalidateQueries({ queryKey: queryKeys.server }), qc.invalidateQueries({ queryKey: queryKeys.alerts })])
    onDone()
  }
  return (
    <Form onSubmit={send} submit={t('admin.save')}>
      <Field label={t('admin.tags')} notice={t('admin.tagsHint')} value={tags} onChange={(e) => setTags(e.target.value)} autoComplete="off" spellCheck={false} />
      <Selection label={t('admin.dependsOn')} notice={t('admin.dependsOnHint')} value={parent} onChange={(e) => setParent(e.target.value)}>
        <option value="">{t('admin.dependsOnNone')}</option>
        {others.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </Selection>
    </Form>
  )
}
