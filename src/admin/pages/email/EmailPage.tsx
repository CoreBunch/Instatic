/**
 * EmailPage — `/admin/email`.
 *
 * The workspace for the site's outgoing mail: broadcasts (an email to many
 * members), automations (emails that send themselves), templates (the
 * wording of the site's own emails), activity (the delivery log), connectors
 * (the accounts mail is sent through) and settings. Gated by `mail.manage`.
 */
import { useState } from 'react'
import { Tab, TabList, TabPanel, Tabs } from '@ui/components/Tabs'
import { AdminPageLayout } from '@admin/layouts/AdminPageLayout'
import { useAsyncResource } from '@admin/lib/useAsyncResource'
import { askBeforeLeaving } from '@admin/lib/routing'
import { useInitialQueryParams, useUrlQuerySync } from '@admin/lib/urlState'
import { getCmsCampaignOverview, getCmsMailOverview } from '@core/persistence'
import directory from '@admin/shared/Directory/Directory.module.css'
import { senderLine } from './editor/senderLine'
import { AutomationsTab } from './campaigns/AutomationsTab'
import { BroadcastsTab } from './campaigns/BroadcastsTab'
import { CampaignSettingsForm } from './campaigns/CampaignSettingsForm'
import { ConnectorsTab } from './tabs/ConnectorsTab'
import { SettingsTab } from './tabs/SettingsTab'
import { TemplatesTab } from './tabs/TemplatesTab'
import { ActivityTab } from './tabs/ActivityTab'

const SECTIONS = ['broadcasts', 'automations', 'templates', 'activity', 'connectors', 'settings'] as const
type Section = (typeof SECTIONS)[number]

const SECTION_LABELS: Record<Section, string> = {
  broadcasts: 'Broadcasts',
  automations: 'Automations',
  templates: 'Templates',
  activity: 'Activity',
  connectors: 'Connectors',
  settings: 'Settings',
}

export function EmailPage() {
  const params = useInitialQueryParams()
  const [section, setSection] = useState<Section>(() => SECTIONS.find((item) => item === params.get('section')) ?? 'broadcasts')
  // The broadcast or automation that is open.
  const [openId, setOpenId] = useState<string | null>(() => params.get('id'))
  // Set when Activity opens a template, so the Templates tab lands on it.
  const [templateKey, setTemplateKey] = useState<string | null>(null)
  useUrlQuerySync({ section, id: section === 'broadcasts' || section === 'automations' ? openId : null })
  // Several sections read the same two overviews; load them once here so
  // moving between them is instant and they never disagree.
  const overview = useAsyncResource((signal) => getCmsMailOverview(signal), [], {
    fallbackError: 'Could not load the email settings.',
  })
  const campaigns = useAsyncResource((signal) => getCmsCampaignOverview(signal), [], {
    fallbackError: 'Could not load what broadcasts need.',
  })

  /** Go to a section, unless something open there has unsaved changes and its author stays. */
  function open(next: Section) {
    if (next === section && openId === null) return
    askBeforeLeaving(() => {
      setSection(next)
      setOpenId(null)
    })
  }
  function refresh() {
    overview.refresh()
    campaigns.refresh()
  }

  return (
    <AdminPageLayout workspace="email" mode="workspace">
      <Tabs value={section} onChange={open}>
        <div className={directory.workspace}>
          <TabList ariaLabel="Email sections">
            {SECTIONS.map((item) => (
              <Tab key={item} value={item} testId={`email-nav-${item}`}>{SECTION_LABELS[item]}</Tab>
            ))}
          </TabList>
          <TabPanel value="broadcasts">
            <BroadcastsTab overview={campaigns.data} error={campaigns.error} openId={openId} onOpen={setOpenId} onOpenSetup={open} onConsentChanged={campaigns.refresh} />
          </TabPanel>
          <TabPanel value="automations">
            <AutomationsTab overview={campaigns.data} error={campaigns.error} openId={openId} onOpen={setOpenId} onOpenSetup={open} />
          </TabPanel>
          <TabPanel value="templates"><TemplatesTab initialKey={templateKey} from={senderLine(overview.data?.defaults.fromName ?? '', overview.data?.defaults.fromAddress ?? '')} /></TabPanel>
          <TabPanel value="activity">
            <ActivityTab
              capturing={overview.data?.mode === 'capture'}
              onOpenConnectors={() => open('connectors')}
              onOpenTemplate={(key) => {
                setTemplateKey(key)
                open('templates')
              }}
            />
          </TabPanel>
          <TabPanel value="connectors">
            <ConnectorsTab
              overview={overview.data}
              loading={overview.loading}
              error={overview.error}
              onChanged={refresh}
              onNavigateToSettings={() => open('settings')}
            />
          </TabPanel>
          <TabPanel value="settings">
            <SettingsTab
              overview={overview.data}
              error={overview.error}
              onChanged={refresh}
              onNavigateToConnectors={() => open('connectors')}
            >
              {campaigns.data && <CampaignSettingsForm overview={campaigns.data} onSaved={campaigns.refresh} />}
            </SettingsTab>
          </TabPanel>
        </div>
      </Tabs>
    </AdminPageLayout>
  )
}
