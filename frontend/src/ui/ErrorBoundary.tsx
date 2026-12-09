import { Component, type ReactNode } from 'react'
import { t } from '../strings/en'
import { Button } from './Button'

// Catches load and render errors (e.g. React.lazy after a deploy or on network loss) so the whole app does not disappear.
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: boolean }> {
  state = { error: false }
  static getDerivedStateFromError() { return { error: true } }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 card px-5 py-4">
        <p className="m-0">{t('error.pageLoad')}</p>
        <Button kind="primary" onClick={() => location.reload()}>{t('error.reload')}</Button>
      </div>
    )
  }
}
