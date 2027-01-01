import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { createOnce, run } from './host'
import { inspectHost } from './inspect'
import { resumeDomain } from './proxy'
import { resumeRestore } from './restore'
import { paths } from './service'
import { resumeUpdate } from './update'

// The dots keep these names apart from every site unit.
const unit = 'instatic.recovery.service'
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })
const ctl = (...args: string[]) => run('/usr/bin/systemctl', args)

// A restore can replace an unfinished update, and both decide which version a
// domain change has to expect.
const journals = [
  { name: 'restore.json', resume: resumeRestore },
  { name: 'update.json', resume: resumeUpdate },
  { name: 'domain-change.json', resume: resumeDomain },
]

export const recoveryUnit = `[Unit]
Description=Finish Instatic changes that a restart interrupted
After=network-online.target instatic.proxy.service
Wants=network-online.target
${journals.map(({ name }) => `ConditionPathExistsGlob=|/etc/instatic/sites/*/${name}`).join('\n')}
StartLimitIntervalSec=30min
StartLimitBurst=5

[Service]
Type=oneshot
UMask=0077
PrivateTmp=yes
ProtectHome=yes
NoNewPrivileges=yes
ExecStart=/usr/local/bin/instatic recover
Restart=on-failure
RestartSec=30s

[Install]
WantedBy=multi-user.target
`

/** A site that waits for a decision must not depend on somebody opening an app. */
export function installRecovery() {
  createOnce(join('/etc/systemd/system', unit), recoveryUnit, 0o644)
  ctl('daemon-reload')
  ctl('enable', unit)
}

type Journal = { pending: () => boolean; resume: () => Promise<unknown> }

/**
 * Settle one journal. An update that returns to the old version reports the
 * failed one, but leaves nothing to do.
 */
export async function settle({ pending, resume }: Journal) {
  if (!pending()) return null
  try {
    await resume()
  } catch (error) {
    if (pending()) throw error
    return error instanceof Error ? error.message : 'Returned to the earlier state'
  }
  return 'Finished'
}

/** Every step was approved and recorded before the interruption. One site never blocks another. */
export async function recover() {
  const ids = inspectHost().sites
  if (!ids) throw new Error('Cannot read site inventory')
  const settled: { id: string; result: string }[] = []
  const failed: string[] = []
  for (const id of ids) {
    try {
      for (const { name, resume } of journals) {
        const path = join(paths(id).configDir, name)
        const result = await settle({ pending: () => present(path), resume: () => resume(id) })
        if (result) settled.push({ id, result })
      }
    } catch (error) {
      failed.push(id + ': ' + (error instanceof Error ? error.message : 'Recovery failed'))
    }
  }
  if (failed.length) throw new Error(failed.join('\n'))
  return { settled }
}
