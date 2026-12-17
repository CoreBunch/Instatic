/**
 * `@instatic-cms/plugin-sdk/host-ui` — the named-export host UI surface plugins import.
 *
 *   import { Button, Stack, Card, Text } from '@instatic-cms/plugin-sdk/host-ui'
 *
 *   export default function MyPanel() {
 *     return <Stack gap={12}><Button variant="primary">Hi</Button></Stack>
 *   }
 *
 * Plugins compile against these named exports. Which of them are Stable and
 * which Experimental is recorded in `PLUGIN_SURFACE.hostUi`. The
 * runtime resolution at editor mount time is handled by the host's import
 * map (see `public/runtime/host-ui.js`) — the plugin's bundle treats this
 * package as an external. That means:
 *
 *   • Plugin bundles never ship the host's design system code.
 *   • The host can refactor its primitives freely; this file's named
 *     exports are the contract.
 *   • One copy of every component runs in the editor: identical theming,
 *     identical accessibility wiring, identical event semantics.
 *
 * The components are the wrappers from `PluginAdminUiComponents.tsx` —
 * already battle-tested by the existing plugin admin pages. Re-exporting
 * them here under stable names is the migration path from the curated
 * `ui` namespace to a proper React component package.
 */
import { Sparkline as HostSparkline, Bars as HostBars, StackedBar as HostStackedBar, StatValue as HostStatValue, Delta as HostDelta } from '@ui/components/charts'
import { Widget as HostWidget } from '@ui/components/Widget'
import { RangeTabs as HostRangeTabs } from '@ui/components/RangeTabs'
import { Tabs as HostTabs, TabList as HostTabList, Tab as HostTab, TabPanel as HostTabPanel } from '@ui/components/Tabs'
import { WidgetList as HostWidgetList, WidgetListRow as HostWidgetListRow } from '@ui/components/WidgetList'
import { SkeletonBlock as HostSkeletonBlock, SkeletonCards as HostSkeletonCards, SkeletonRows as HostSkeletonRows } from '@ui/components/Skeleton'
import { SegmentedControl as HostSegmentedControl } from '@ui/components/SegmentedControl'
import { TagPill as HostTagPill } from '@ui/components/TagPill'
import { Kbd as HostKbd, ShortcutKeys as HostShortcutKeys } from '@ui/components/Kbd'

export {
  PluginAlert as Alert,
  PluginButton as Button,
  PluginCard as Card,
  PluginCheckbox as Checkbox,
  PluginCode as Code,
  PluginEmptyState as EmptyState,
  PluginHeading as Heading,
  PluginInput as Input,
  PluginSearchBar as SearchBar,
  PluginSelect as Select,
  PluginSeparator as Separator,
  PluginStack as Stack,
  PluginSwitch as Switch,
  PluginText as Text,
  PluginTextarea as Textarea,
} from '@plugins/components/PluginAdminUi/PluginAdminUiComponents'

/**
 * Everything below this line is Experimental (`PLUGIN_SURFACE.hostUi`): these
 * are the editor's own components, with the editor's own prop types, and
 * both can change in any minor release. Each is bound to a local name so the
 * `@experimental` tag is what a plugin author's editor shows.
 */

/**
 * Chart primitive. The same chart shapes as first-party dashboard widgets,
 * achromatic by default; tint colors come from the widget chrome via the
 * standard `--accent-*` tokens.
 *
 * @experimental May change in any minor release.
 */
export const Sparkline = HostSparkline
/** Chart primitive. @experimental May change in any minor release. */
export const Bars = HostBars
/** Chart primitive. @experimental May change in any minor release. */
export const StackedBar = HostStackedBar
/** Chart primitive. @experimental May change in any minor release. */
export const StatValue = HostStatValue
/** Chart primitive. @experimental May change in any minor release. */
export const Delta = HostDelta

/**
 * Dashboard widget chrome: the same card surface, tint-dot title row,
 * drag handle and customize-mode outline as first-party widgets. The widget
 * body owns the content.
 *
 * @experimental May change in any minor release.
 */
export const Widget = HostWidget
/**
 * The small inline segmented control used in dashboard headers and widget
 * action slots. Typed on its option value union.
 *
 * @experimental May change in any minor release.
 */
export const RangeTabs = HostRangeTabs
/** @experimental May change in any minor release. */
export const Tabs = HostTabs
/** @experimental May change in any minor release. */
export const TabList = HostTabList
/** @experimental May change in any minor release. */
export const Tab = HostTab
/** @experimental May change in any minor release. */
export const TabPanel = HostTabPanel
/** @experimental May change in any minor release. */
export const WidgetList = HostWidgetList
/** @experimental May change in any minor release. */
export const WidgetListRow = HostWidgetListRow
/** @experimental May change in any minor release. */
export const SkeletonBlock = HostSkeletonBlock
/** @experimental May change in any minor release. */
export const SkeletonCards = HostSkeletonCards
/** @experimental May change in any minor release. */
export const SkeletonRows = HostSkeletonRows

/**
 * Small editor controls: the same toggles, chips and key caps the editor's
 * own panels and dialogs use.
 *
 * @experimental May change in any minor release.
 */
export const SegmentedControl = HostSegmentedControl
/** @experimental May change in any minor release. */
export const TagPill = HostTagPill
/** @experimental May change in any minor release. */
export const Kbd = HostKbd
/** @experimental May change in any minor release. */
export const ShortcutKeys = HostShortcutKeys

export type { SegmentedControlOption, SegmentedControlProps } from '@ui/components/SegmentedControl'
export type { TagPillProps, TagPillTone } from '@ui/components/TagPill'
export type { KbdProps, ShortcutKeysProps } from '@ui/components/Kbd'
export type { WidgetProps, WidgetTint, WidgetIcon } from '@ui/components/Widget'
export type { RangeTabsProps } from '@ui/components/RangeTabs'
export type { TabsProps, TabListProps, TabProps, TabPanelProps } from '@ui/components/Tabs'
export type { WidgetListProps, WidgetListRowProps } from '@ui/components/WidgetList'
export type {
  SkeletonBlockProps,
  SkeletonCardsProps,
  SkeletonRowsProps,
} from '@ui/components/Skeleton'

export type {
  PluginUiAlertProps as AlertProps,
  PluginUiButtonProps as ButtonProps,
  PluginUiCardProps as CardProps,
  PluginUiCheckboxProps as CheckboxProps,
  PluginUiCodeProps as CodeProps,
  PluginUiEmptyStateProps as EmptyStateProps,
  PluginUiHeadingProps as HeadingProps,
  PluginUiInputProps as InputProps,
  PluginUiSearchBarProps as SearchBarProps,
  PluginUiSelectProps as SelectProps,
  PluginUiSeparatorProps as SeparatorProps,
  PluginUiStackProps as StackProps,
  PluginUiSwitchProps as SwitchProps,
  PluginUiTextProps as TextProps,
  PluginUiTextareaProps as TextareaProps,
} from '@core/plugin-sdk'

export type {
  SparklineProps,
  BarsProps,
  StackedBarProps,
  StackedBarSegment,
  StatValueProps,
  DeltaProps,
} from '@ui/components/charts'
