/** Broadcasts: every email written to many members at once, and the one that is open. */
import { useState } from 'react'
import { useAsyncResource } from '@admin/lib/useAsyncResource'
import { useConfirmDelete } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import directory from '@admin/shared/Directory/Directory.module.css'
import { WorkspaceSection } from '@admin/shared/SettingsWorkspace/WorkspaceSection'
import { Alert } from '@ui/components/Alert'
import { Button } from '@ui/components/Button'
import { cn } from '@ui/cn'
import { DataTable, DataTableBody, DataTableCell, DataTableHead, DataTableHeader, DataTableRow } from '@ui/components/DataTable'
import { EmptyState } from '@ui/components/EmptyState'
import { SearchBar } from '@ui/components/SearchBar'
import { pushToast } from '@ui/components/Toast'
import { Copy2SolidIcon } from 'pixel-art-icons/icons/copy-2-solid'
import { PlusIcon } from 'pixel-art-icons/icons/plus'
import { SendSolidIcon } from 'pixel-art-icons/icons/send-solid'
import { TrashSolidIcon } from 'pixel-art-icons/icons/trash-solid'
import type { BroadcastSummary, CampaignOverview } from '@core/mail'
import { createCmsBroadcast, deleteCmsBroadcast, getCmsBroadcast, getCmsCampaignHistory, listCmsBroadcasts, runCmsBroadcastAction, type CmsBroadcast } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import { Blockers, type SetupSection } from './Blockers'
import { BroadcastComposer } from './BroadcastComposer'
import { BroadcastReportView } from './BroadcastReportView'
import { BroadcastStats } from './campaignStats'
import { broadcastStatus, broadcastWhen, plural, share } from './labels'
import { Meter, StatTilesLoading } from './StatTiles'
import { Mark } from '../DetailHeader'
import { broadcastMark } from '../marks'
import styles from './Campaigns.module.css'

/** Fewer than this are seen at a glance. */
const SEARCH_FROM = 8

export function BroadcastsTab({ overview, error, openId, onOpen, onOpenSetup, onConsentChanged }: {
  overview: CampaignOverview | null
  error: string | null
  openId: string | null
  onOpen: (id: string | null) => void
  onOpenSetup: (section: SetupSection) => void
  /** Members were subscribed: the overview counts them. */
  onConsentChanged: () => void
}) {
  const list = useAsyncResource((signal) => listCmsBroadcasts(signal), [openId], { fallbackError: 'Could not load the broadcasts.' })
  if (error ?? list.error) return <Alert tone="danger">{error ?? list.error}</Alert>
  if (!overview || !list.data) return <EmptyState variant="centered" title="Loading…" />
  return openId === null
    ? <BroadcastList overview={overview} broadcasts={list.data} onOpen={onOpen} onOpenSetup={onOpenSetup} onChanged={list.refresh} />
    : <OpenBroadcast key={openId} id={openId} overview={overview} broadcasts={list.data} onOpen={onOpen} onOpenSetup={onOpenSetup} onConsentChanged={onConsentChanged} />
}

function OpenBroadcast({ id, overview, broadcasts, onOpen, onOpenSetup, onConsentChanged }: {
  id: string
  overview: CampaignOverview
  broadcasts: BroadcastSummary[]
  onOpen: (id: string | null) => void
  onOpenSetup: (section: SetupSection) => void
  onConsentChanged: () => void
}) {
  const loaded = useAsyncResource((signal) => getCmsBroadcast(id, signal), [id], { fallbackError: 'Could not load the broadcast.' })
  // What an action or a refresh returned, newer than what was loaded.
  const [newer, setNewer] = useState<CmsBroadcast | null>(null)
  const broadcast = newer ?? loaded.data

  if (loaded.error) {
    return <Alert tone="danger" action={<Button variant="secondary" size="sm" onClick={() => onOpen(null)}>Back to broadcasts</Button>}>{loaded.error}</Alert>
  }
  if (!broadcast) return <EmptyState variant="centered" title="Loading…" />

  const names = {
    profile: overview.profileFields,
    broadcasts: broadcasts.filter((item) => item.startedAt !== null).map(({ id: value, name }) => ({ id: value, name })),
  }
  if (broadcast.status === 'draft') {
    return (
      <BroadcastComposer
        // A draft put back or loaded afresh starts over from the server's copy.
        key={broadcast.revision}
        broadcast={broadcast}
        overview={overview}
        options={{ tags: overview.tags, ...names }}
        onBack={() => onOpen(null)}
        onChanged={setNewer}
        onReload={() => {
          getCmsBroadcast(id).then(setNewer).catch((err: unknown) => {
            console.error('[BroadcastsTab] reload failed:', err)
            pushToast({ kind: 'error', title: 'Could not load the broadcast', body: getErrorMessage(err, 'Unknown error') })
          })
        }}
        onOpenSetup={onOpenSetup}
        onConsentChanged={onConsentChanged}
      />
    )
  }
  return <BroadcastReportView broadcast={broadcast} overview={overview} names={names} onBack={() => onOpen(null)} onChanged={setNewer} onOpenOther={onOpen} />
}

function BroadcastList({ overview, broadcasts, onOpen, onOpenSetup, onChanged }: {
  overview: CampaignOverview
  broadcasts: BroadcastSummary[]
  onOpen: (id: string) => void
  onOpenSetup: (section: SetupSection) => void
  onChanged: () => void
}) {
  const confirmDelete = useConfirmDelete()
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const query = search.trim().toLowerCase()
  const shown = broadcasts.filter((item) => `${item.name} ${item.subject}`.toLowerCase().includes(query))
  const history = useAsyncResource((signal) => getCmsCampaignHistory(signal), [], { fallbackError: 'Could not load the last thirty days.' })

  async function handleCreate() {
    setCreating(true)
    try {
      const broadcast = await createCmsBroadcast({ name: 'Untitled broadcast' })
      onOpen(broadcast.id)
    } catch (err) {
      console.error('[BroadcastsTab] create failed:', err)
      pushToast({ kind: 'error', title: 'Could not start a broadcast', body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setCreating(false)
    }
  }

  async function handleDuplicate(id: string) {
    setCreating(true)
    try {
      onOpen((await runCmsBroadcastAction(id, 'duplicate')).id)
    } catch (err) {
      console.error('[BroadcastsTab] duplicate failed:', err)
      pushToast({ kind: 'error', title: 'Could not copy the broadcast', body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setCreating(false)
    }
  }

  async function handleDelete(id: string) {
    try {
      await deleteCmsBroadcast(id)
      onChanged()
    } catch (err) {
      console.error('[BroadcastsTab] delete failed:', err)
      pushToast({ kind: 'error', title: 'Could not delete the broadcast', body: getErrorMessage(err, 'Unknown error') })
    }
  }

  const create = (
    <Button type="button" variant="primary" size="md" busy={creating} onClick={() => void handleCreate()} data-testid="new-broadcast">
      <PlusIcon size={14} aria-hidden="true" />
      <span>New broadcast</span>
    </Button>
  )

  return (
    <WorkspaceSection title="Broadcasts" actions={broadcasts.length > 0 && create}>
      <div className={styles.campaign}>
        <Blockers blockers={overview.blockers} onOpen={onOpenSetup} />
        {history.error && <Alert tone="danger">{history.error}</Alert>}
        {history.data ? <BroadcastStats overview={overview} history={history.data} /> : !history.error && <StatTilesLoading />}
        {broadcasts.length === 0 ? (
          <EmptyState
            variant="centered"
            size="large"
            icon={<SendSolidIcon size={32} />}
            title="Write to your members"
            description="Send news, launches and offers to everyone who agreed to hear from you, or only to the members you choose."
            action={create}
          />
        ) : (
          <section className={directory.list}>
            {broadcasts.length > SEARCH_FROM && <div className={directory.toolbar}>
              <SearchBar className={directory.search} value={search} onValueChange={setSearch} placeholder="Search broadcasts" aria-label="Search broadcasts" />
            </div>}
            <DataTable className={directory.table} aria-label="Broadcasts">
              <DataTableHead>
                <DataTableRow>
                  <DataTableHeader>Broadcast</DataTableHeader>
                  <DataTableHeader className={cn(directory.statusColumn, styles.wideColumn)}>Status</DataTableHeader>
                  <DataTableHeader className={cn(styles.numberColumn, styles.wideColumn)}>Sent</DataTableHeader>
                  <DataTableHeader className={cn(styles.numberColumn, styles.wideColumn)}>Clicked</DataTableHeader>
                  <DataTableHeader className={styles.actionColumn}><span className={styles.visuallyHidden}>Actions</span></DataTableHeader>
                </DataTableRow>
              </DataTableHead>
              <DataTableBody>
                {shown.map((item) => {
                  const status = broadcastStatus(item)
                  const deletable = item.status === 'draft' || item.status === 'sent' || item.status === 'cancelled'
                  return (
                    <DataTableRow key={item.id}>
                      <DataTableCell>
                        <Button variant="ghost" className={directory.select} onClick={() => onOpen(item.id)}>
                          <span className={directory.identity}>
                            <Mark mark={broadcastMark(item.format)} size="sm" />
                            <span className={directory.identityText}>
                              <strong>{item.name}</strong>
                              <small>{item.subject || 'No subject yet'}</small>
                              <span className={styles.phoneFacts}>
                                <span className={directory.status} data-tone={status.tone}>{status.label}</span>
                                <span>{item.stats.recipients > 0 ? `${item.stats.sent.toLocaleString()} sent, ${share(item.stats.clicked, item.stats)} clicked` : broadcastWhen(item)}</span>
                              </span>
                            </span>
                          </span>
                        </Button>
                      </DataTableCell>
                      <DataTableCell className={cn(directory.statusColumn, styles.wideColumn)}>
                        <span className={directory.identityText}>
                          <span className={directory.status} data-tone={status.tone}>{status.label}</span>
                          <small>{broadcastWhen(item)}</small>
                        </span>
                      </DataTableCell>
                      <DataTableCell className={cn(styles.numberColumn, styles.wideColumn)}>
                        {item.status === 'draft' || item.status === 'scheduled' ? '–' : item.stats.sent.toLocaleString()}
                        {item.stats.recipients > 0 && <Meter part={item.stats.sent} whole={item.stats.recipients} tint="var(--accent-3)" />}
                      </DataTableCell>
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
                          tooltip="Duplicate"
                          disabled={creating}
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
                          tooltip={deletable ? 'Delete' : 'Stop it before you delete it'}
                          disabled={!deletable}
                          className={styles.rowAction}
                          onClick={() => confirmDelete({
                            title: `Delete “${item.name}”?`,
                            description: item.stats.sent > 0 ? `Its report, with ${plural(item.stats.sent, 'email')}, is deleted too.` : 'This cannot be undone.',
                            alwaysConfirm: item.stats.sent > 0,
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
            {shown.length === 0 && <EmptyState variant="centered" title="Nothing found" description="No broadcast has this name or subject." />}
          </section>
        )}
      </div>
    </WorkspaceSection>
  )
}
