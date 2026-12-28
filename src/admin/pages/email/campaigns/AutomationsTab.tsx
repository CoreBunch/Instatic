/** Automations: emails that send themselves when something happens to a member, and the one that is open. */
import { hasCapability } from '@admin/access'
import { useCurrentAdminUser } from '@admin/sessionContext'
import { useState } from 'react'
import { useAsyncResource } from '@admin/lib/useAsyncResource'
import { useConfirmDelete } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import directory from '@admin/shared/Directory/Directory.module.css'
import { WorkspaceSection } from '@admin/shared/SettingsWorkspace/WorkspaceSection'
import { Alert } from '@ui/components/Alert'
import { Button } from '@ui/components/Button'
import { cn } from '@ui/cn'
import { DataTable, DataTableBody, DataTableCell, DataTableHead, DataTableHeader, DataTableRow } from '@ui/components/DataTable'
import { Dialog } from '@ui/components/Dialog'
import { EmptyState } from '@ui/components/EmptyState'
import { pushToast } from '@ui/components/Toast'
import { Copy2SolidIcon } from 'pixel-art-icons/icons/copy-2-solid'
import { PlusIcon } from 'pixel-art-icons/icons/plus'
import { TrashSolidIcon } from 'pixel-art-icons/icons/trash-solid'
import type { AutomationSummary, BroadcastSummary, CampaignOverview } from '@core/mail'
import { createCmsAutomation, deleteCmsAutomation, duplicateCmsAutomation, getCmsAutomation, getCmsCampaignHistory, listCmsAutomations, listCmsBroadcasts, type CmsAutomation } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import { AutomationEditor } from './AutomationEditor'
import { AUTOMATION_RECIPES, type AutomationRecipe } from './automationRecipes'
import { Blockers, type SetupSection } from './Blockers'
import { AutomationStats } from './campaignStats'
import { automationStatus, plural, share, triggerSentence } from './labels'
import { Meter, StatTilesLoading } from './StatTiles'
import { Mark } from '../DetailHeader'
import { automationMark } from '../marks'
import styles from './Campaigns.module.css'

export function AutomationsTab({ overview, error, openId, onOpen, onOpenSetup }: {
  overview: CampaignOverview | null
  error: string | null
  openId: string | null
  onOpen: (id: string | null) => void
  onOpenSetup: (section: SetupSection) => void
}) {
  const list = useAsyncResource((signal) => listCmsAutomations(signal), [openId], { fallbackError: 'Could not load the automations.' })
  const broadcasts = useAsyncResource((signal) => listCmsBroadcasts(signal), [], { fallbackError: 'Could not load the broadcasts.' })
  const failed = error ?? list.error ?? broadcasts.error
  if (failed) return <Alert tone="danger">{failed}</Alert>
  if (!overview || !list.data || !broadcasts.data) return <EmptyState variant="centered" title="Loading…" />
  return openId === null
    ? <AutomationList automations={list.data} overview={overview} onOpen={onOpen} onOpenSetup={onOpenSetup} onChanged={list.refresh} />
    : <OpenAutomation key={openId} id={openId} overview={overview} broadcasts={broadcasts.data} onOpen={onOpen} onOpenSetup={onOpenSetup} />
}

function OpenAutomation({ id, overview, broadcasts, onOpen, onOpenSetup }: {
  id: string
  overview: CampaignOverview
  broadcasts: BroadcastSummary[]
  onOpen: (id: string | null) => void
  onOpenSetup: (section: SetupSection) => void
}) {
  const loaded = useAsyncResource((signal) => getCmsAutomation(id, signal), [id], { fallbackError: 'Could not load the automation.' })
  const [reloaded, setReloaded] = useState<{ automation: CmsAutomation; time: number } | null>(null)
  if (loaded.error) {
    return <Alert tone="danger" action={<Button variant="secondary" size="sm" onClick={() => onOpen(null)}>Back to automations</Button>}>{loaded.error}</Alert>
  }
  const automation = reloaded?.automation ?? loaded.data
  if (!automation) return <EmptyState variant="centered" title="Loading…" />
  return (
    <AutomationEditor
      key={reloaded?.time ?? 0}
      automation={automation}
      overview={overview}
      options={{
        tags: overview.tags,
        profile: overview.profileFields,
        broadcasts: broadcasts.filter((item) => item.startedAt !== null).map(({ id: value, name }) => ({ id: value, name })),
      }}
      onBack={() => onOpen(null)}
      onReload={() => {
        getCmsAutomation(id).then((next) => setReloaded({ automation: next, time: Date.now() })).catch((err: unknown) => {
          console.error('[AutomationsTab] reload failed:', err)
          pushToast({ kind: 'error', title: 'Could not load the automation', body: getErrorMessage(err, 'Unknown error') })
        })
      }}
      onOpenSetup={onOpenSetup}
    />
  )
}

function AutomationList({ automations, overview, onOpen, onOpenSetup, onChanged }: {
  automations: AutomationSummary[]
  overview: CampaignOverview
  onOpen: (id: string) => void
  onOpenSetup: (section: SetupSection) => void
  onChanged: () => void
}) {
  const canChangeTags = hasCapability(useCurrentAdminUser(), 'members.manage')
  const confirmDelete = useConfirmDelete()
  const [choosing, setChoosing] = useState(false)
  const [creating, setCreating] = useState(false)
  const history = useAsyncResource((signal) => getCmsCampaignHistory(signal), [], { fallbackError: 'Could not load the last thirty days.' })

  async function handleCreate(recipe: AutomationRecipe) {
    setCreating(true)
    try {
      onOpen((await createCmsAutomation(recipe.draft())).id)
    } catch (err) {
      console.error('[AutomationsTab] create failed:', err)
      pushToast({ kind: 'error', title: 'Could not start an automation', body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setCreating(false)
    }
  }

  async function handleDuplicate(id: string) {
    setCreating(true)
    try {
      onOpen((await duplicateCmsAutomation(id)).id)
    } catch (err) {
      console.error('[AutomationsTab] duplicate failed:', err)
      pushToast({ kind: 'error', title: 'Could not copy the automation', body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setCreating(false)
    }
  }

  async function handleDelete(id: string) {
    try {
      await deleteCmsAutomation(id)
      onChanged()
    } catch (err) {
      console.error('[AutomationsTab] delete failed:', err)
      pushToast({ kind: 'error', title: 'Could not delete the automation', body: getErrorMessage(err, 'Unknown error') })
    }
  }

  const recipes = (
    <div className={styles.recipes}>
      {AUTOMATION_RECIPES.map((recipe) => (
        <Button key={recipe.id} type="button" variant="ghost" className={styles.recipe} disabled={creating} data-testid={`recipe-${recipe.id}`} onClick={() => void handleCreate(recipe)}>
          <strong>{recipe.title}</strong>
          <span>{recipe.text}</span>
        </Button>
      ))}
    </div>
  )

  return (
    <WorkspaceSection
      title="Automations"
      actions={automations.length > 0 && (
        <Button type="button" variant="primary" size="md" onClick={() => setChoosing(true)} data-testid="new-automation">
          <PlusIcon size={14} aria-hidden="true" />
          <span>New automation</span>
        </Button>
      )}
    >
      <div className={styles.campaign}>
        <Blockers blockers={overview.blockers} onOpen={onOpenSetup} />
        {automations.length === 0 ? (
          <section className={styles.tile}>
            <h2>Emails that send themselves</h2>
            <p className={styles.hint}>An automation starts when something happens to a member, such as joining, and works through its steps for each of them. Pick one to start from. Nothing is sent until you switch it on.</p>
            {recipes}
          </section>
        ) : (
          <>
            {history.error && <Alert tone="danger">{history.error}</Alert>}
            {history.data ? <AutomationStats automations={automations} history={history.data} /> : !history.error && <StatTilesLoading />}
            <section className={directory.list}>
              <DataTable className={directory.table} aria-label="Automations">
                <DataTableHead>
                  <DataTableRow>
                    <DataTableHeader>Automation</DataTableHeader>
                    <DataTableHeader className={cn(styles.stateColumn, styles.wideColumn)}>Status</DataTableHeader>
                    <DataTableHeader className={cn(styles.numberColumn, styles.wideColumn)}>In it now</DataTableHeader>
                    <DataTableHeader className={cn(styles.numberColumn, styles.wideColumn)}>Finished</DataTableHeader>
                    <DataTableHeader className={cn(styles.numberColumn, styles.wideColumn)}>Sent</DataTableHeader>
                    <DataTableHeader className={cn(styles.numberColumn, styles.wideColumn)}>Clicked</DataTableHeader>
                    <DataTableHeader className={styles.actionColumn}><span className={styles.visuallyHidden}>Actions</span></DataTableHeader>
                  </DataTableRow>
                </DataTableHead>
                <DataTableBody>
                  {automations.map((item) => {
                    const status = automationStatus(item)
                    const running = item.status === 'active'
                    return (
                      <DataTableRow key={item.id}>
                        <DataTableCell>
                          <Button variant="ghost" className={directory.select} onClick={() => onOpen(item.id)}>
                            <span className={directory.identity}>
                              <Mark mark={automationMark(item.trigger)} size="sm" />
                              <span className={directory.identityText}>
                                <strong>{item.name}</strong>
                                <small>{triggerSentence(item.trigger)}. {plural(item.emails, 'email')}.</small>
                                <span className={styles.phoneFacts}>
                                  <span className={directory.status} data-tone={status.tone}>{status.label}</span>
                                  <span>{item.members.active.toLocaleString()} in it, {item.stats.sent.toLocaleString()} sent</span>
                                </span>
                              </span>
                            </span>
                          </Button>
                        </DataTableCell>
                        <DataTableCell className={cn(styles.stateColumn, styles.wideColumn)}><span className={directory.status} data-tone={status.tone}>{status.label}</span></DataTableCell>
                        <DataTableCell className={cn(styles.numberColumn, styles.wideColumn)}>{item.members.active.toLocaleString()}</DataTableCell>
                        <DataTableCell className={cn(styles.numberColumn, styles.wideColumn)}>{item.members.finished.toLocaleString()}</DataTableCell>
                        <DataTableCell className={cn(styles.numberColumn, styles.wideColumn)}>{item.stats.sent.toLocaleString()}</DataTableCell>
                        <DataTableCell className={cn(styles.numberColumn, styles.wideColumn)}>
                          {share(item.stats.clicked, item.stats)}
                          {item.stats.sent > 0 && <Meter part={item.stats.clicked} whole={item.stats.sent} tint="var(--accent-4)" />}
                        </DataTableCell>
                        <DataTableCell className={styles.actionColumn}>
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            aria-label={`Duplicate ${item.name}`}
                            tooltip={item.changesTags && !canChangeTags ? 'It changes member tags, which needs permission to manage members' : 'Duplicate'}
                            disabled={creating || (item.changesTags && !canChangeTags)}
                            className={styles.rowAction}
                            onClick={() => void handleDuplicate(item.id)}
                          >
                            <Copy2SolidIcon size={14} aria-hidden="true" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            aria-label={`Delete ${item.name}`}
                            tooltip={running ? 'Pause it before you delete it' : 'Delete'}
                            disabled={running}
                            className={styles.rowAction}
                            onClick={() => confirmDelete({
                              title: `Delete “${item.name}”?`,
                              description: item.members.active > 0
                                ? `${plural(item.members.active, 'member')} still in it will get nothing more from it.`
                                : 'Its numbers are deleted too.',
                              alwaysConfirm: true,
                              commit: () => void handleDelete(item.id),
                            })}
                          >
                            <TrashSolidIcon size={14} aria-hidden="true" />
                          </Button>
                        </DataTableCell>
                      </DataTableRow>
                    )
                  })}
                </DataTableBody>
              </DataTable>
            </section>
          </>
        )}
      </div>
      <Dialog open={choosing} size="lg" title="New automation" onClose={() => setChoosing(false)}>{recipes}</Dialog>
    </WorkspaceSection>
  )
}
