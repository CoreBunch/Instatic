/**
 * Posts widget — total post count + daily-publish histogram for the
 * last 28 days. Data comes from `usePostsStats()` (server-side
 * aggregated from `data_rows.published_at` across every
 * `kind: 'postType'` table).
 *
 * Skeleton: `loading={stats === null}` and the Widget primitive
 * handles the rest.
 */
import { PenSquareSolidIcon } from 'pixel-art-icons/icons/pen-square-solid'
import { Bars, StatValue } from '@ui/components/charts'
import type { DashboardWidgetRendererProps } from '@core/dashboard'
import { Widget } from '@ui/components/Widget'
import { usePostsStats } from '../hooks/useDashboardStats'
import { WidgetLoadError, WidgetRetry } from './WidgetLoadError'

// The last six days of the 28-day histogram are highlighted.
const ACCENT_INDEXES = [22, 23, 24, 25, 26, 27]

export function PostsWidget({ span, editing }: DashboardWidgetRendererProps) {
  const { data: stats, loading, error, refresh } = usePostsStats()
  return (
    <Widget
      widgetId="posts"
      title="Posts"
      icon={PenSquareSolidIcon}
      tint="peach"
      span={span}
      editing={editing}
      loading={loading}
      action={<WidgetRetry error={error} editing={editing} onRetry={refresh} />}
    >
      <WidgetLoadError message={error} />
      {stats && (
        <>
          <StatValue
            value={stats.total.toLocaleString()}
            sub={(
              stats.categories === 0
                ? <span>Total · no categories yet</span>
                : <span>Total · {stats.categories} categor{stats.categories === 1 ? 'y' : 'ies'}</span>
            )}
          />
          <Bars data={stats.daily28} accentIndexes={ACCENT_INDEXES} />
        </>
      )}
    </Widget>
  )
}
