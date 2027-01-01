import { copyDatabase } from './liveSite'
import { installCli } from './cliUpgrade'
import { inspectRequest, type Response } from './contract'
import { inspectHost } from './inspect'
import { inventory } from './inventory'
import { administer } from './administer'
import { download } from './download'
import { removal } from './removal'
import { rebind } from './rebind'
import { createOnce, exclusive, HostBusy } from './host'
import { paths, requireIdle } from './service'
import { InstallationConflict, installStatus, operationId } from './installationReceipt'
import { installSite, probeSite } from './install'
import { claimSite, ownerInput } from './claim'
import { handleBackup } from './backupCommands'
import { domainCommand } from './domainCommands'
import { reloadProxy, resumeDomain } from './proxy'
import { recover } from './startupRecovery'
import { renew } from './systemUpdates'
import { postgresGuard } from './postgresIdentity'
import { deviceCommand, pairing } from './deviceCommands'
import { lifecycle } from './lifecycle'
import { rehearse } from './rehearse'
import { boundedInput } from './privateInput'
import { firstCopy } from './firstCopy'
import { update, resumeUpdate } from './update'
import { cleanupRelease } from './releaseCleanup'
import { recoverUpdate, restore, resumeRestore } from './restore'
import { policyCommand } from './updatePolicy'

const help = `Usage: instatic <inspect|status|doctor> [--json]
  inspect   Check compatibility before installing
  status    List installed sites and host details
  doctor    Exit with a failure if this host has installation blockers
These commands do not change the host.

  instatic upgrade-cli VERSION RELEASE_DIR
  instatic sites list
  instatic sites inspect SITE
  instatic sites rename SITE LABEL
  instatic sites remove-check SITE
  instatic sites remove SITE --keep-data CONFIRMATION
  instatic sites reactivate SITE --export REMOVAL_EXPORT_ID
  instatic install SITE VERSION RELEASE_DIR [PRIVATE_POSTGRES_URL_FILE] [--operation ID]
  instatic install-status SITE OPERATION
  instatic first-copy SITE OPERATION info|open|chunk|commit|abort < PRIVATE_REQUEST
  instatic health SITE
  instatic start|stop|restart|logs SITE
  instatic update SITE VERSION RELEASE_DIR [--postgres-file PATH]
  instatic release-cleanup VERSION RELEASE_DIR [--remove ARCHIVE_SHA256]
  instatic update-resume SITE
  instatic recover
  instatic update-recover-check SITE [--postgres-file PATH]
  instatic update-recover SITE --replace CONFIRMATION [--postgres-file PATH]
  instatic update-policy SITE [manual|security HTTPS_ORIGIN]
  instatic security-check SITE
  instatic restore-check SITE EXPORT_ID [--postgres-file PATH]
  instatic restore SITE EXPORT_ID --replace CONFIRMATION [--postgres-file PATH]
  instatic restore-resume SITE
  instatic claim SITE < OWNER_JSON
  instatic administer < PRIVATE_REQUEST
  instatic rebind < PRIVATE_REQUEST
  instatic download < PRIVATE_REQUEST > PRIVATE_FRAMED_STREAM
  instatic pair enroll SITE [--tunnel] [--domains] [--edits] [--monitor] < DEVICE_PUBLIC_KEY
  instatic pair list
  instatic pair revoke DEVICE
  instatic domain prepare SITE HOSTNAME
  instatic domain status SITE
  instatic domain resume SITE
  instatic domain attach SITE
  instatic domain detach SITE EXACT_HOSTNAME
  instatic backup init SITE
  instatic backup create|schedule SITE [KEEP_DAYS]
  instatic backup list|verify SITE
  instatic backup stage SITE SNAPSHOT_ID
  instatic backup export SITE SNAPSHOT_ID
  instatic backup import SITE EXPORT_ID
  instatic backup s3-enable|s3-copy|s3-list SITE
  instatic backup s3-stage SITE SNAPSHOT_ID
  instatic rehearse SITE SNAPSHOT_ID [STAGED_VERSION]
Install requires root and an independently trusted /etc/instatic/release.pub.`

function format(result: Response) {
  if (!result.ok) return 'Cannot inspect host: ' + result.error
  const { host, blockers, warnings } = result
  return [
    `Host: ${host.os} ${host.release} (${host.arch})`,
    'systemd: ' + (host.systemd ? 'running' : 'unavailable'),
    'Free space: ' +
      (host.availableBytes === null ? 'unknown' : Math.floor(host.availableBytes / 1024 ** 2) + ' MiB'),
    'Occupied web ports: ' +
      (host.occupiedPorts === null ? 'unknown' : host.occupiedPorts.join(', ') || 'none'),
    'Sites: ' + (host.sites === null ? 'unknown' : host.sites.join(', ') || 'none'),
    ...blockers.map((reason) => 'Blocker: ' + reason),
    ...warnings.map((reason) => 'Warning: ' + reason),
  ].join('\n')
}

declare const INSTATIC_CLI_RELEASE: string
const args = Bun.argv.slice(2)
async function siteAction() {
  const [command, id, version, dir, db] = args
  if ((command === 'install-cli' || command === 'upgrade-cli') && id && version && args.length === 3)
    return exclusive(async () => installCli(id, version, command === 'upgrade-cli'))
  if (command === 'proxy-reload' && args.length === 1) return reloadProxy()
  if (command === 'recover' && args.length === 1) return exclusive(recover, true)
  if (command === 'renew' && args.length === 1) return exclusive(renew, true)
  if (command === 'rebind' && args.length === 1) {
    const raw = await boundedInput()
    return exclusive(() => rebind(raw))
  }
  if (command === 'download' && args.length === 1) {
    if (process.stdout.isTTY) throw new Error('Private output required')
    const raw = await boundedInput()
    return exclusive(() => download(raw))
  }
  if (command === 'administer' && args.length === 1) {
    const raw = await boundedInput(16384)
    return exclusive(() => administer(raw))
  }
  if (!id) throw new Error(help)
  if (
    command === 'release-cleanup' &&
    version &&
    (args.length === 3 || (args.length === 5 && dir === '--remove'))
  )
    return exclusive(async () => cleanupRelease(id, version, db))
  if (command === 'postgres-guard' && args.length === 2) return postgresGuard(id)
  if (command === 'copy-database' && args.length === 2) return copyDatabase(id)
  if (command === 'sites' && ['remove-check', 'remove', 'reactivate'].includes(id))
    return exclusive(() => removal(args))
  if (command === 'sites') return exclusive(() => inventory(args))
  const change = <T>(site: string, fn: () => Promise<T>) =>
    exclusive(() => {
      requireIdle(site)
      return fn()
    })
  const withFile = (length: number) =>
    args.length === length ||
    (args.length === length + 2 && args[length] === '--postgres-file' && !!args[length + 1])
  if (command === 'update' && version && dir && withFile(4))
    return change(id, () => update(id, version, dir, args[5] ? { file: args[5] } : undefined))
  if (command === 'update-resume' && args.length === 2) return exclusive(() => resumeUpdate(id))
  if (command === 'update-recover-check' && withFile(2))
    return exclusive(() => recoverUpdate(id, undefined, args[3]))
  if (command === 'update-recover' && version === '--replace' && dir && withFile(4))
    return exclusive(() => recoverUpdate(id, dir, args[5]))
  if (command === 'update-policy' || command === 'security-check') return exclusive(() => policyCommand(args))
  if (command === 'restore-check' && version && withFile(3))
    return change(id, () => restore(id, version, undefined, args[4]))
  if (command === 'restore' && version && dir === '--replace' && db && withFile(5))
    return change(id, () => restore(id, version, db, args[6]))
  if (command === 'restore-resume' && args.length === 2) return exclusive(() => resumeRestore(id))
  if (command && ['start', 'stop', 'restart', 'logs'].includes(command))
    return command === 'logs' ? exclusive(() => lifecycle(args)) : change(id, () => lifecycle(args))
  if (command === 'pair') return pairing(args)
  if (command === 'first-copy') return firstCopy(args)
  if (command === 'rehearse' && version && args.length <= 4)
    return exclusive(() => rehearse(id, version, dir))
  if (command === 'device') return deviceCommand(args)
  if (command === 'backup') {
    if (id === 'scheduled' && version && dir && args.length === 4)
      return exclusive(() => {
        requireIdle(version)
        return handleBackup(['backup', 'create', version, dir])
      }, true)
    if (version && ['create', 'schedule', 'init', 's3-enable'].includes(id))
      return change(version, () => handleBackup(args))
    return exclusive(() => handleBackup(args))
  }
  if (command === 'domain' && id === 'resume' && version && args.length === 3)
    return exclusive(() => resumeDomain(version))
  if (command === 'domain' && version) return change(version, () => domainCommand(args))
  if (command === 'health' && args.length === 2) return probeSite(id)
  if (command === 'claim' && args.length === 2) {
    if (process.stdin.isTTY) throw new Error('Supply private owner JSON on standard input.')
    const raw = await boundedInput(16384)
    return change(id, () => claimSite(id, ownerInput(raw)))
  }
  if (command === 'install-status' && version && args.length === 3)
    return exclusive(async () => installStatus(id, version))
  if (command === 'install' && version && dir) {
    const operation = args.at(-2) === '--operation' ? operationId(args.at(-1)!) : undefined
    const fields = args.length - (operation ? 2 : 0)
    if (fields < 4 || fields > 5 || (db === '--operation' && !operation)) throw new Error(help)
    const input = process.env.INSTATIC_PROJECT_KEY_STDIN
    if (input !== undefined && (!operation || input !== '1')) throw new InstallationConflict()
    const projectKey = input === undefined ? undefined : await boundedInput(44)
    return change(id, async () => {
      const result = await installSite(id, version, dir, fields === 5 ? db : undefined, operation, projectKey)
      if (!operation) return result
      await handleBackup(['backup', 'init', id])
      createOnce(paths(id).configDir + '/bootstrap-complete', operation)
      return installStatus(id, operation)
    })
  }
  throw new Error(help)
}
if (args.length === 1 && args[0] === 'cli-version') {
  process.stdout.write((typeof INSTATIC_CLI_RELEASE === 'string' ? INSTATIC_CLI_RELEASE : 'development') + '\n')
} else if (
  args[0] &&
  [
    'install-cli',
    'upgrade-cli',
    'sites',
    'proxy-reload',
    'recover',
    'renew',
    'postgres-guard',
    'copy-database',
    'administer',
    'rebind',
    'download',
    'install',
    'update',
    'release-cleanup',
    'update-resume',
    'update-recover',
    'update-recover-check',
    'update-policy',
    'security-check',
    'restore',
    'restore-check',
    'restore-resume',
    'install-status',
    'first-copy',
    'claim',
    'health',
    'start',
    'stop',
    'restart',
    'logs',
    'rehearse',
    'backup',
    'domain',
    'pair',
    'device',
  ].includes(args[0])
) {
  try {
    const result = await siteAction()
    if (args[0] !== 'download' && result !== undefined) process.stdout.write(JSON.stringify(result) + '\n')
  } catch (error) {
    const message =
      args[0] === 'administer' || args[0] === 'download' || args[0] === 'rebind'
        ? 'Administrator request rejected. Check pairing and site state.'
        : args[0] === 'device'
        ? 'Device request rejected'
        : error instanceof Error
        ? error.message
        : 'Host operation failed'
    process.stderr.write(message + '\n')
    process.exitCode =
      error instanceof HostBusy ? 75 : args[0] === 'install' && error instanceof InstallationConflict ? 47 : 1
  }
} else if (!args.length || args[0] === '--help') {
  process.stdout.write(help + '\n')
} else {
  const json = args.includes('--json')
  const [command, ...extra] = args.filter((arg) => arg !== '--json')
  const result = inspectRequest(extra.length ? null : { apiVersion: 1, command }, 'host', inspectHost)
  process.stdout.write((json ? JSON.stringify(result) : format(result)) + '\n')
  if (!result.ok) process.exitCode = 2
  else if (command === 'doctor' && result.blockers.length) process.exitCode = 1
}
