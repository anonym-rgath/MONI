import { useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '../../api/queries'

// After each sign-in step only reload the session. Navigation does not happen here: the guard (P6-R13) redirects from every page
// to the page of the new stage, with full to the return target `weiter` or to /.
export function useAfterStep() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: queryKeys.session })
}
