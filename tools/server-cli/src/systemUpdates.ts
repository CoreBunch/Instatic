import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createOnce, managedDirectory, run } from './host'
import { inspectHost } from './inspect'
import { lifecycle } from './lifecycle'
import { isActive, proxyUnit, renewProxy, standbyUnit } from './proxy'
import { paths, requireIdle } from './service'

const units = '/etc/systemd/system'
const name = 'instatic.renewal'
const ctl = (...args: string[]) => run('/usr/bin/systemctl', args)

// Ubuntu restarts every service that uses a replaced library, all at once and
// at a time of its choosing. Visitors were refused meanwhile. Leave these
// services to the renewal below, which nobody notices.
export const needrestartRule = `# Managed by Instatic. instatic.renewal.timer restarts these without an interruption.
$nrconf{override_rc}{qr(^instatic[.-])} = 0;
`

// If the tool is killed half way, the second web server still has to go, but
// only once the main one is back.
export const renewalService = `[Unit]
Description=Move Instatic to updated system libraries

[Service]
Type=oneshot
UMask=0077
PrivateTmp=yes
ProtectHome=yes
NoNewPrivileges=yes
ExecStart=/usr/local/bin/instatic renew
ExecStopPost=-/usr/bin/timeout 30 /bin/sh -c 'until /usr/bin/systemctl is-active --quiet ${proxyUnit}; do sleep 1; done; exec /usr/bin/systemctl stop ${standbyUnit}'
`

// After the daily backups, which start between three and four.
export const renewalTimer = `[Unit]
Description=Nightly check for updated system libraries used by Instatic

[Timer]
OnCalendar=*-*-* 04:30:00
RandomizedDelaySec=30min

[Install]
WantedBy=timers.target
`

export function installRenewal() {
  managedDirectory('/etc/needrestart/conf.d')
  createOnce('/etc/needrestart/conf.d/instatic.conf', needrestartRule, 0o644)
  createOnce(join(units, name + '.service'), renewalService, 0o644)
  createOnce(join(units, name + '.timer'), renewalTimer, 0o644)
  ctl('daemon-reload')
  ctl('enable', '--now', name + '.timer')
}

/** A package update replaces files on disk. The running process keeps the removed ones. */
export const usesRemovedCode = (maps: string) =>
  maps.split('\n').some((line) => /^\S+ \S\Sx\S \S+ \S+ \d+ +\/(?:usr|lib|lib64)\/.* \(deleted\)$/.test(line))

function outdated(unit: string) {
  if (!isActive(unit)) return false
  const pid = ctl('show', '--property=MainPID', '--value', unit)
  return usesRemovedCode(readFileSync('/proc/' + pid + '/maps', 'utf8'))
}

/** One service never blocks another. A stopped site stays stopped. */
export async function renew() {
  const ids = inspectHost().sites
  if (!ids) throw new Error('Cannot read site inventory')
  const renewed: string[] = []
  const failed: string[] = []
  const attempt = async (label: string, due: () => boolean, action: () => Promise<unknown>) => {
    try {
      if (!due()) return
      await action()
      renewed.push(label)
    } catch (error) {
      failed.push(label + ': ' + (error instanceof Error ? error.message : 'Renewal failed'))
    }
  }
  const proxyInstalled = !!lstatSync(join(units, proxyUnit), { throwIfNoEntry: false })
  if (proxyInstalled)
    await attempt(
      'web server',
      () => outdated(proxyUnit) || isActive(standbyUnit),
      renewProxy
    )
  for (const id of ids)
    await attempt(
      id,
      () => outdated(paths(id).unit),
      async () => {
        requireIdle(id)
        await lifecycle(['restart', id])
      }
    )
  if (failed.length) throw new Error(failed.join('\n'))
  return { renewed }
}
