import { GlobeSolidIcon } from 'pixel-art-icons/icons/globe-solid'
import type { DashboardWidgetRendererProps } from '@core/dashboard'
import { Widget } from '@ui/components/Widget'
import { useDomainStats } from '../hooks/useDashboardStats'
import { WidgetLoadError, WidgetRetry } from './WidgetLoadError'
import styles from './widgets.module.css'

export function DomainWidget({ span, editing }: DashboardWidgetRendererProps) {
  const { data, loading, error, refresh } = useDomainStats()
  const publicOrigin = data?.publicOrigin

  return (
    <Widget
      widgetId="domain"
      title="Domain"
      icon={GlobeSolidIcon}
      tint="sky"
      span={span}
      editing={editing}
      loading={loading}
      action={<WidgetRetry error={error} editing={editing} onRetry={refresh} />}
    >
      <WidgetLoadError message={error} />
      {publicOrigin && (
        <>
          <p className={styles.domainName}>{publicOrigin.replace(/^https?:\/\//, '')}</p>
          <p className={styles.widgetHint}>
            {publicOrigin.startsWith('https://') ? 'HTTPS configured' : 'Configured public URL'}
          </p>
        </>
      )}
      {publicOrigin === null && (
        <>
          <p className={styles.widgetHint}>Public URL not configured.</p>
          <p className={styles.widgetHint}>Set <code>PUBLIC_ORIGIN</code> on your server.</p>
        </>
      )}
    </Widget>
  )
}
