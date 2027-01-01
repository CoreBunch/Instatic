import { useEffect, useEffectEvent, useSyncExternalStore, type CSSProperties } from 'react'
import { useEditorStore } from '@site/store/store'
import type { LeftSidebarPanelId } from '@site/store/slices/leftDock'
import type { IconComponent } from 'pixel-art-icons/types'
import { AiSettingsSolidIcon } from 'pixel-art-icons/icons/ai-settings-solid'
import { DatabaseSolidIcon } from 'pixel-art-icons/icons/database-solid'
import { BoxStackSolidIcon } from 'pixel-art-icons/icons/box-stack-solid'
import { PaintBucketSolidIcon } from 'pixel-art-icons/icons/paint-bucket-solid'
import { ColorsSwatchSolidIcon } from 'pixel-art-icons/icons/colors-swatch-solid'
import { Button } from '@ui/components/Button'
import { pushToast } from '@ui/components/Toast'
import { getErrorMessage } from '@core/utils/errorMessage'
import { cn } from '@ui/cn'
import { assignRailAccents, railTintVar, type RailAccent } from '@ui/railAccent'
import { pluginRuntime } from '@core/plugins/runtime'
import { subscribePanelReveal } from '@core/plugins/panelReveal'
import { resolvePluginPanelIcon } from './pluginPanelIcons'
import styles from './PanelRail.module.css'

interface PrimaryRailItem {
  id: LeftSidebarPanelId
  label: string
  icon: IconComponent
  iconName: string
}

interface RailItem {
  id: string
  label: string
  icon: IconComponent
  iconName: string
  accent: RailAccent
  open?: boolean
  detached?: boolean
  disabled?: boolean
  onToggle: () => void
  disabledTitle?: string
  /** Plugin-supplied shortcut hint shown in the button tooltip. */
  shortcutLabel?: string
}

const PRIMARY_RAIL_ITEMS: PrimaryRailItem[] = [
  {
    id: 'explorer',
    label: 'Explorer',
    icon: DatabaseSolidIcon,
    iconName: 'database-solid',
  },
  {
    id: 'framework',
    label: 'Framework',
    icon: ColorsSwatchSolidIcon,
    iconName: 'colors-swatch',
  },
  {
    id: 'selectors',
    label: 'Selectors',
    icon: PaintBucketSolidIcon,
    iconName: 'paint-bucket',
  },
  {
    id: 'dependencies',
    label: 'Dependencies',
    icon: BoxStackSolidIcon,
    iconName: 'box-stack',
  },
]

const EMAIL_RAIL_IDS = new Set<LeftSidebarPanelId>(['explorer', 'selectors'])

const GLOBAL_RAIL_ITEMS: PrimaryRailItem[] = [
  {
    id: 'agent',
    label: 'AI assistant',
    icon: AiSettingsSolidIcon,
    iconName: 'ai-settings-solid',
  },
]

interface PanelRailProps {
  workspace?: 'site' | 'content' | 'media' | 'email'
  editable?: boolean
  canUseAiChat?: boolean
  railOnly?: boolean
}

const subscribePluginRuntime = (cb: () => void) => pluginRuntime.subscribe(cb)
const getPluginPanelsSnapshot = () => pluginRuntime.getPanels()
// Reuse the same empty array on the server so useSyncExternalStore doesn't
// detect a snapshot mismatch.
const SERVER_PLUGIN_PANELS_SNAPSHOT: ReturnType<typeof getPluginPanelsSnapshot> = []

const getDockCommands = () => pluginRuntime.getSiteDockCommands()
const NO_DOCK_COMMANDS: ReturnType<typeof getDockCommands> = []

export function PanelRail({
  workspace = 'site',
  editable = true,
  canUseAiChat = true,
  railOnly = false,
}: PanelRailProps) {
  const explorerOpen = useEditorStore((s) => s.explorerPanelOpen)
  const selectorsOpen = useEditorStore((s) => s.selectorsPanelOpen)
  const frameworkOpen = useEditorStore((s) => s.frameworkPanelOpen)
  const dependenciesOpen = useEditorStore((s) => s.dependenciesPanelOpen)
  const agentOpen = useEditorStore((s) => s.isAgentOpen)
  const leftPanelModes = useEditorStore((s) => s.leftPanelModes)
  const activePluginPanelId = useEditorStore((s) => s.activePluginPanelId)
  const pluginPanelMode = useEditorStore((s) => s.pluginPanelMode)
  const openBottomPanelIds = useEditorStore((s) => s.openBottomPanelIds)

  const toggleLeftSidebarPanel = useEditorStore((s) => s.toggleLeftSidebarPanel)
  const setLeftSidebarPanel = useEditorStore((s) => s.setLeftSidebarPanel)
  const toggleActivePluginPanel = useEditorStore((s) => s.toggleActivePluginPanel)
  const setActivePluginPanel = useEditorStore((s) => s.setActivePluginPanel)
  const setBottomPanelOpen = useEditorStore((s) => s.setBottomPanelOpen)
  const setPropertiesPanel = useEditorStore((s) => s.setPropertiesPanel)

  // Subscribe to the plugin runtime so newly-registered panels appear in the
  // rail without a manual refresh. The runtime emits on every register/reset
  // — same channel toolbar buttons and commands already use.
  const registeredPanels = useSyncExternalStore(
    subscribePluginRuntime,
    getPluginPanelsSnapshot,
    () => SERVER_PLUGIN_PANELS_SNAPSHOT,
  )

  const pluginPanels = workspace === 'email' ? SERVER_PLUGIN_PANELS_SNAPSHOT : registeredPanels
  const commands = useSyncExternalStore(subscribePluginRuntime, getDockCommands, () => NO_DOCK_COMMANDS)
  const dockCommands = editable && workspace === 'site' ? commands : NO_DOCK_COMMANDS

  const panelOpenById = {
    explorer: explorerOpen,
    agent: agentOpen,
    selectors: selectorsOpen,
    framework: frameworkOpen,
    dependencies: dependenciesOpen,
  } satisfies Record<LeftSidebarPanelId, boolean>

  // Read-only callers (Viewer / Client) see only the Explorer panel (the
  // Layers / Pages / Media navigation surfaces). Style/runtime editing panels
  // only appear when the user can edit structure. The AI assistant follows
  // `ai.chat`, independent of editability.
  const READ_ONLY_RAIL_IDS = new Set<LeftSidebarPanelId>(['explorer'])
  const visiblePrimaryItems = workspace === 'email'
    ? PRIMARY_RAIL_ITEMS.filter((item) => EMAIL_RAIL_IDS.has(item.id))
    : editable
    ? PRIMARY_RAIL_ITEMS
    : PRIMARY_RAIL_ITEMS.filter((item) => READ_ONLY_RAIL_IDS.has(item.id))
  const visibleGlobalItems = canUseAiChat ? GLOBAL_RAIL_ITEMS : []

  function railIdentity(item: PrimaryRailItem) {
    return `${workspace}:${item.id}:${item.label}`
  }

  function revealBuiltInPanel(panelId: LeftSidebarPanelId) {
    setPropertiesPanel({ collapsed: true })
    setLeftSidebarPanel(panelId)
  }

  function revealPluginPanel(panelId: string) {
    setPropertiesPanel({ collapsed: true })
    setActivePluginPanel(panelId)
  }

  // A plugin asked for one of its own panels (`editor.panels.reveal`).
  const handlePanelReveal = useEffectEvent((panelId: string) => {
    const panel = pluginRuntime.getPanel(panelId)
    if (!panel || !editable) return
    if (panel.placement === 'bottom') setBottomPanelOpen(panelId, true)
    else if (railOnly) revealPluginPanel(panelId)
    else setActivePluginPanel(panelId)
  })
  useEffect(() => subscribePanelReveal((panelId) => handlePanelReveal(panelId)), [])

  function toRailItem(item: PrimaryRailItem, accent: RailAccent): RailItem {
    return {
      ...item,
      open: panelOpenById[item.id] && !railOnly,
      detached: panelOpenById[item.id] && leftPanelModes[item.id] === 'floating',
      onToggle: () => {
        if (railOnly) {
          revealBuiltInPanel(item.id)
          return
        }
        toggleLeftSidebarPanel(item.id)
      },
      accent,
    }
  }

  // Explorer keeps the 'gold' accent the standalone Layers rail button used
  // to resolve to (identity hash of 'site:layers:Layers', first item, no
  // collision shift) — consolidating Layers/Site/Media into one rail button
  // shouldn't change its established color.
  const primaryAccents = assignRailAccents(
    visiblePrimaryItems,
    railIdentity,
    (item) => (item.id === 'explorer' ? 'gold' : null),
  )
  const globalAccents = assignRailAccents(
    visibleGlobalItems,
    (item) => `global:${item.id}:${item.label}`,
  )
  const primaryItems: RailItem[] = visiblePrimaryItems.map((item, index) => (
    toRailItem(item, primaryAccents[index] ?? 'mint')
  ))
  const globalItems: RailItem[] = visibleGlobalItems.map((item, index) => (
    toRailItem(item, globalAccents[index] ?? 'mint')
  ))

  // Plugin panels show up after the primary group when editing. Panels with an
  // explicit accent keep it; the rest get deterministic identity colors with
  // repeat avoidance within the plugin rail group.
  const pluginAccents = assignRailAccents(
    [...pluginPanels, ...dockCommands],
    (panel) => `plugin:${panel.id}:${panel.label}`,
    (panel) => 'accent' in panel ? panel.accent : undefined,
  )
  const pluginItems: RailItem[] = editable
    ? pluginPanels.map((panel, index) => {
        const item = {
          id: `plugin:${panel.id}`,
          label: panel.label,
          icon: resolvePluginPanelIcon(panel.iconName),
          iconName: panel.iconName,
          accent: pluginAccents[index] ?? 'mint',
          shortcutLabel: panel.shortcutLabel,
        }
        if (panel.placement === 'bottom') {
          const open = openBottomPanelIds.includes(panel.id)
          return { ...item, open, onToggle: () => setBottomPanelOpen(panel.id, !open) }
        }
        return {
          ...item,
          open: activePluginPanelId === panel.id && !railOnly,
          detached: activePluginPanelId === panel.id && pluginPanelMode === 'floating',
          onToggle: () => {
            if (railOnly) {
              revealPluginPanel(panel.id)
              return
            }
            toggleActivePluginPanel(panel.id)
          },
        }
      })
    : []

  for (const [index, command] of dockCommands.entries()) {
    const iconName = command.iconName ?? 'box'
    pluginItems.push({
      id: `command:${command.id}`,
      label: command.label,
      icon: resolvePluginPanelIcon(iconName),
      iconName,
      accent: pluginAccents[pluginPanels.length + index] ?? 'mint',
      onToggle: async () => {
        try {
          const result = await pluginRuntime.runCommand(command.id)
          if (result?.message) pushToast({ kind: 'success', title: result.message })
        } catch (err) {
          console.error('[PanelRail] Plugin command failed:', err)
          pushToast({ kind: 'error', title: command.label, body: getErrorMessage(err, 'Command failed') })
        }
      },
    })
  }

  return (
    <nav
      aria-label="Panel dock"
      className={styles.rail}
      data-testid="panel-rail"
    >
      <div className={styles.primaryStack}>
        <div className={styles.itemGroup} data-testid="panel-rail-primary">
          {primaryItems.map((item) => (
            <RailButton key={item.id} item={item} />
          ))}
        </div>
        {pluginItems.length > 0 && (
          <div className={styles.itemGroup} data-testid="panel-rail-plugins">
            {pluginItems.map((item) => (
              <RailButton key={item.id} item={item} />
            ))}
          </div>
        )}
      </div>
      {globalItems.length > 0 && (
        <div className={styles.globalGroup} data-testid="panel-rail-global">
          {globalItems.map((item) => (
            <RailButton key={item.id} item={item} />
          ))}
        </div>
      )}
    </nav>
  )
}

function RailButton({ item }: { item: RailItem }) {
  const RailIcon = item.icon
  const name = item.open === undefined ? item.label : `${item.label} panel`
  const accessibleName = item.open === undefined ? name : `${item.open ? 'Close' : 'Open'} ${name}`
  const style = {
    '--rail-icon-tint': railTintVar(item.accent),
  } as CSSProperties
  const title = item.disabled
    ? item.disabledTitle
    : item.shortcutLabel
      ? `${name} (${item.shortcutLabel})`
      : name

  return (
    <Button
      variant="ghost"
      size="md"
      iconOnly
      pressed={item.open && !item.detached}
      aria-label={accessibleName}
      disabled={item.disabled}
      tooltip={title}
      tooltipOpenOnFocus={!item.open}
      data-testid={`panel-rail-${item.id}`}
      data-icon={item.iconName}
      data-accent={item.accent}
      data-detached={item.detached ? 'true' : undefined}
      style={style}
      onClick={item.onToggle}
      className={cn(styles.railButton, item.detached && styles.railButtonDetached)}
    >
      <span className={styles.activeIndicator} aria-hidden="true" />
      <RailIcon size={16} className={styles.railIcon} />
    </Button>
  )
}
