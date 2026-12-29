import { expect, test } from 'bun:test'
import { handleBackup } from '../src/backupCommands'
import { paths, serviceUnit } from '../src/service'

const id = 'alpha'
const site = paths(id)
const unitPath = '/etc/systemd/system/' + site.unit
const timer = 'instatic-backup@alpha.timer'
const service = 'instatic-backup@alpha.service'
const servicePath = '/etc/systemd/system/' + service
const timerPath = '/etc/systemd/system/' + timer
const s3Override = servicePath + '.d/instatic-s3.conf'
const snapshot = { id: 'a'.repeat(64), time: '2026-01-01', version: '1.0.0', database: 'sqlite' as const }

function harness(initial = 'active') {
  const calls: string[] = []
  const files = new Map([
    [unitPath, serviceUnit(id, 'sqlite')],
    [site.configDir + '/site.env', 'DATABASE_URL=sqlite:' + site.dataDir + '/site.db'],
    ['/etc/instatic/backup-keys/alpha', ''],
    ['/var/backups/instatic/alpha', ''],
  ])
  let state = initial
  const host: NonNullable<Parameters<typeof handleBackup>[1]> = {
    protectedText: (path) => files.get(path)!,
    managedDirectory: (path, mode) => {
      expect(mode).toBe(
        path === '/var/backups/instatic' ? undefined : path.endsWith('.service.d') ? 0o755 : 0o700
      )
      calls.push('dir ' + path)
    },
    exists: (path) => files.has(path),
    dropIns: (path) => [...files.keys()].filter((name) => name.startsWith(path + '.d/')),
    replaceUnit: (path, previous, next) => {
      if (files.get(path) !== previous) throw new Error('Unexpected backup service')
      files.set(path, next)
      calls.push('replace ' + path)
    },
    checkSpace: () => {},
    checkPostgresTools: () => {
      calls.push('check-pg')
    },
    checkCli: () => {
      calls.push('check-cli')
    },
    s3Backup: (_, action) => {
      calls.push(action)
      return { verified: 1, recoveryPasswordFile: 'alpha.s3' }
    },
    initRepository: () => {
      calls.push('initialize')
    },
    clearIntent: (path) => {
      files.delete(path)
    },
    createOnce: (path, content) => {
      if (files.has(path)) expect(files.get(path)).toBe(content)
      files.set(path, content)
    },
    systemctl: (...args) => {
      calls.push(args.join(' '))
      const target = args.at(-1)
      if (args[0] === 'show' && (target === service || target === timer)) {
        switch (args[1]) {
          case '--property=LoadState':
            return 'loaded'
          case '--property=FragmentPath':
            return '/etc/systemd/system/' + target
          case '--property=NeedDaemonReload':
            return 'no'
          case '--property=DropInPaths':
            return target === service && files.has(s3Override) ? s3Override : ''
          case '--property=ActiveState':
            return target === service ? 'inactive' : 'active'
          case '--property=UnitFileState':
            return 'enabled'
        }
      }
      if (args[0] === 'stop') state = 'inactive'
      if (args[0] === 'start') state = 'active'
      return args[0] === 'show' ? state : ''
    },
    waitForSite: async (target) => {
      calls.push('health ' + target)
      return { version: '1.0.0', needsSetup: false }
    },
    captureBackup: (options, days) => {
      expect(state).toBe('inactive')
      expect(options).toEqual({
        id,
        repository: '/var/backups/instatic/alpha',
        passwordFile: '/etc/instatic/backup-keys/alpha',
      })
      calls.push('capture ' + days)
      return {
        finish(copy) {
          copy?.()
          calls.push('verify and prune')
          return snapshot
        },
      }
    },
    listBackups: () => [snapshot],
    exportSnapshot: (_, key) => {
      calls.push('export')
      return {
        exportId: 'b'.repeat(64),
        sourceSnapshotId: key,
        directory: '/export',
        recoveryPasswordFile: '/key',
        version: snapshot.version,
        database: snapshot.database,
      }
    },
    importSnapshot: (_, key) => {
      calls.push('import')
      return { ...snapshot, id: key, directory: '/isolated' }
    },
    verifyBackups: () => {
      calls.push('verify')
    },
    stageRestore: (_, key, directory) => {
      expect(key).toBe(snapshot.id)
      return { ...snapshot, directory: directory + '/restore-temp' }
    },
  }
  const run = (...args: string[]) => handleBackup(['backup', ...args], host)
  return { calls, files, host, run }
}

test('protection requires quiescence, preserves retention and makes an independent export', async () => {
  const protect = (host: ReturnType<typeof harness>['host']) =>
    handleBackup(['backup', 'create', id], host, 'protect')
  const running = harness()
  await expect(protect(running.host)).rejects.toThrow('Stop the site')
  expect(running.calls).not.toContain('stop ' + site.unit)
  const stopped = harness('inactive')
  expect(await protect(stopped.host)).toMatchObject({ sourceSnapshotId: snapshot.id })
  expect(stopped.calls).toContain('capture preserve')
  expect(stopped.calls.at(-1)).toBe('export')
})

test('create stops only the managed site, captures and waits for recovery', async () => {
  const { run, calls } = harness()
  expect(await run('create', id)).toEqual(snapshot)
  expect(calls.filter((call) => !call.startsWith('dir '))).toEqual([
    'show --property=ActiveState --value ' + site.unit,
    'stop ' + site.unit,
    'show --property=ActiveState --value ' + site.unit,
    'capture 7',
    'start ' + site.unit,
    'health alpha',
    'verify and prune',
  ])
})

test('portable snapshots can be imported without the original host', async () => {
  const { calls, run, files } = harness()
  await expect(run('export', id, snapshot.id)).resolves.toHaveProperty('sourceSnapshotId', snapshot.id)
  files.clear()
  await expect(run('import', id, 'b'.repeat(64))).resolves.toHaveProperty('directory', '/isolated')
  await expect(run('import', id, '../foreign')).rejects.toThrow('Expected backup')
  expect(calls.filter((item) => !item.startsWith('dir '))).toEqual(['export', 'import'])
})

test('preserves a stopped site and rejects ambiguous service state', async () => {
  const stopped = harness('inactive')
  await stopped.run('create', id, '21')
  expect(stopped.calls.slice(-2)).toEqual(['capture 21', 'verify and prune'])
  const busy = harness('activating')
  await expect(busy.run('create', id)).rejects.toThrow('active or inactive')
  expect(busy.calls).not.toContain('stop ' + site.unit)
})

test('failed capture restarts a previously active site and failed health checks are reported', async () => {
  const failed = harness()
  failed.host.captureBackup = () => {
    throw new Error('disk full')
  }
  await expect(failed.run('create', id)).rejects.toThrow('disk full')
  expect(failed.calls.slice(-2)).toEqual(['start ' + site.unit, 'health alpha'])
  const unhealthy = harness()
  unhealthy.host.waitForSite = async () => {
    throw new Error('health check failed')
  }
  await expect(unhealthy.run('create', id)).rejects.toThrow('health check failed')
})

test('invalid inputs and repository, database or unit conflicts never interrupt a site', async () => {
  const { run, calls, host, files } = harness()
  for (const args of [
    ['stage', id, 'latest'],
    ['create', '../beta'],
    ['schedule', id, '0'],
    ['schedule', id, '1\nExecStart=x'],
    ['list', id, '/some/path'],
    ['verify', id, '--help'],
    ['remote', id],
  ])
    await expect(run(...args)).rejects.toThrow()
  expect(calls).toEqual([])
  host.listBackups = () => {
    throw new Error('repository locked')
  }
  await expect(run('create', id)).rejects.toThrow('repository locked')
  files.set(site.configDir + '/site.env', 'DATABASE_URL=postgresql://db.example.org/site')
  await expect(run('create', id)).rejects.toThrow('PostgreSQL')
  files.set(site.configDir + '/site.env', 'DATABASE_URL=sqlite:' + site.dataDir + '/site.db')
  files.set(unitPath, 'foreign')
  await expect(run('schedule', id)).rejects.toThrow('installed Instatic')
  expect(calls).not.toContain('stop ' + site.unit)
})

test('listing, verification and isolated staging work independently of an installed site', async () => {
  const { run, files, calls } = harness()
  files.delete(unitPath)
  expect(await run('list', id)).toEqual([snapshot])
  expect(await run('verify', id)).toEqual({ verified: true })
  expect(await run('stage', id, snapshot.id)).toHaveProperty(
    'directory',
    '/var/lib/instatic/restores/alpha/restore-temp'
  )
  expect(calls.every((call) => call.startsWith('dir ') || call === 'verify')).toBe(true)
})

test('daily scheduling is opt-in, repeatable and contains only validated identifiers and days', async () => {
  const { run, files, calls } = harness()
  for (let i = 0; i < 2; i++) expect(await run('schedule', id, '14')).toEqual({ timer, keepDays: 14 })
  expect(files.get('/etc/systemd/system/' + timer)).toContain('OnCalendar=*-*-* 03:00:00\n')
  expect(files.get('/etc/systemd/system/' + service)).toContain(
    'ExecStart=/usr/local/bin/instatic backup scheduled alpha 14\n'
  )
  expect(calls).not.toContain('stop ' + site.unit)
  expect(calls.filter((action) => action.startsWith('enable'))).toEqual(['enable --now ' + timer])
  await expect(run('schedule', id)).rejects.toThrow('Conflicting backup unit')
})

test('conflicts in either local or vendor units prevent all schedule writes', async () => {
  const collision = harness()
  collision.files.set('/etc/systemd/system/' + timer, 'foreign')
  await expect(collision.run('schedule', id)).rejects.toThrow('Conflicting')
  expect(collision.files.has('/etc/systemd/system/' + service)).toBe(false)
  const vendor = harness()
  vendor.host.systemctl = () => 'instatic-backup@.service static -'
  await expect(vendor.run('schedule', id)).rejects.toThrow('Conflicting')
  expect(vendor.files.has('/etc/systemd/system/' + timer)).toBe(false)
})

test('init verifies the first capture before enabling seven-day daily backups', async () => {
  const { host, calls, run, files } = harness()
  files.delete('/etc/instatic/backup-keys/alpha')
  files.delete('/var/backups/instatic/alpha')
  host.listBackups = () => []
  const result = await run('init', id)
  expect(result).toEqual({
    timer,
    keepDays: 7,
    snapshot,
    recoveryPasswordFile: '/etc/instatic/backup-keys/alpha',
  })
  expect(calls.indexOf('initialize')).toBeLessThan(calls.indexOf('stop ' + site.unit))
  expect(calls.indexOf('health alpha')).toBeLessThan(calls.indexOf('verify and prune'))
  expect(calls.indexOf('verify and prune')).toBeLessThan(calls.indexOf('enable --now ' + timer))
  expect(files.get('/etc/systemd/system/' + service)).toContain('backup scheduled alpha 7')
  calls.length = 0
  host.listBackups = () => [snapshot]
  expect(await run('init', id)).toEqual(result)
  expect(calls).toContain('verify')
  expect(calls).not.toContain('stop ' + site.unit)
})

test('conflicts, invalid sites and setup failures never stop a site or enable a schedule', async () => {
  for (const reason of ['timer', 'database', 'unit', 'repository', 'argument']) {
    const { host, calls, run, files } = harness()
    if (reason === 'timer') files.set('/etc/systemd/system/' + timer, 'another task')
    if (reason === 'database')
      files.set(site.configDir + '/site.env', 'DATABASE_URL=postgres://example.org/db')
    if (reason === 'unit') files.set(unitPath, 'foreign')
    if (reason === 'repository')
      host.initRepository = () => {
        throw new Error('conflicting setup')
      }
    const args = reason === 'argument' ? ['init', id, '3'] : ['init', id]
    await expect(run(...args)).rejects.toThrow()
    expect(calls).not.toContain('stop ' + site.unit)
    expect(calls).not.toContain('enable --now ' + timer)
    expect(calls).not.toContain('initialize')
  }
})

test('failed verification leaves the site running and never enables a schedule', async () => {
  const { host, calls, run } = harness()
  host.listBackups = () => []
  host.captureBackup = () => ({
    finish() {
      throw new Error('checksum failure')
    },
  })
  await expect(run('init', id)).rejects.toThrow('checksum failure')
  expect(calls.at(-1)).toBe('health alpha')
  expect(calls).not.toContain('enable --now ' + timer)
})

test('a same-boot retry restores a previously interrupted active site', async () => {
  const { files, calls, run } = harness('inactive')
  const intent = '/run/instatic.admin/backup-alpha.restart'
  files.set(intent, site.unit)
  await run('init', id)
  expect(calls).toContain('start ' + site.unit)
  expect(calls.indexOf('health alpha')).toBeLessThan(calls.indexOf('initialize'))
  expect(files.has(intent)).toBe(false)
})

test('only PostgreSQL schedules need network access and site credentials stay out of units', async () => {
  const local = harness()
  await local.run('schedule', id)
  expect(local.files.get('/etc/systemd/system/' + service)).toContain('RestrictAddressFamilies=AF_UNIX\n')
  const pg = harness()
  pg.files.set(unitPath, serviceUnit(id, 'postgres'))
  pg.files.set(
    site.configDir + '/site.env',
    'DATABASE_URL=postgres://cms:example-secret@db.example.org/site?sslmode=verify-full'
  )
  await pg.run('schedule', id)
  const unit = pg.files.get('/etc/systemd/system/' + service)
  expect(unit).toContain('RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\n')
  expect(unit).not.toContain('example-secret')
  expect(pg.calls.join(' ')).not.toContain('example-secret')
})

test('missing PostgreSQL tools and interrupted dumps keep the running site online', async () => {
  const { host, calls, files, run } = harness()
  files.set(site.configDir + '/site.env', 'DATABASE_URL=postgres://cms:example-secret@db.example.org/site')
  files.set(unitPath, serviceUnit(id, 'postgres'))
  files.set('/var/lib/instatic/backup-work/alpha', '')
  await expect(run('create', id)).rejects.toThrow('interrupted PostgreSQL')
  files.delete('/var/lib/instatic/backup-work/alpha')
  await expect(run('create', id)).rejects.toThrow('INSTATIC_POSTGRES_ID')
  host.checkPostgresTools = () => {
    throw new Error('missing client')
  }
  await expect(run('init', id)).rejects.toThrow('missing client')
  expect(calls).not.toContain('stop ' + site.unit)
  expect(calls).not.toContain('initialize')
})

test('S3 is opt-in per site and remote failure blocks pruning after restart', async () => {
  const { host, calls, run, files } = harness()
  const drop = '/etc/systemd/system/' + service + '.d/instatic-s3.conf'
  await expect(run('s3-enable', id)).rejects.toThrow('local backup schedule')
  await run('schedule', id, '21')
  const base = files.get('/etc/systemd/system/' + service)
  host.s3Backup = () => {
    throw new Error('offline')
  }
  await expect(run('s3-enable', id)).rejects.toThrow('offline')
  expect(files.has(drop)).toBe(false)
  host.s3Backup = (_, action) => {
    calls.push(action)
    return { verified: 1, recoveryPasswordFile: 'alpha.s3' }
  }
  await run('s3-enable', id)
  expect(files.get(drop)).toContain('RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6')
  expect(files.get('/etc/systemd/system/' + service)).toBe(base)
  expect(calls.at(-1)).toBe('daemon-reload')
  await run('s3-enable', id)
  expect(calls).toContain('s3-copy')
  calls.length = 0
  host.s3Backup = (_, action) => {
    calls.push(action)
    throw new Error('unavailable')
  }
  await expect(run('create', id)).rejects.toThrow('unavailable')
  expect(calls.indexOf('health alpha')).toBeLessThan(calls.indexOf('scheduled'))
  expect(calls).not.toContain('verify and prune')
  files.set(drop, 'foreign')
  await expect(run('s3-enable', id)).rejects.toThrow('Conflicting')
  expect(files.get(drop)).toBe('foreign')
})

test('S3 listing and staging accept no caller-controlled paths and require no live site', async () => {
  const { calls, files, run } = harness()
  files.clear()
  await run('s3-list', id)
  await run('s3-stage', id, snapshot.id)
  expect(calls).toContain('s3-list')
  expect(calls).toContain('s3-stage')
  await expect(run('s3-stage', id, 'latest')).rejects.toThrow('Expected backup')
  await expect(run('s3-enable', id, 'https://other.invalid')).rejects.toThrow('Expected backup')
  expect(calls).not.toContain('stop ' + site.unit)
})

test('explicit retention changes update only the job command for SQLite, PostgreSQL and S3 schedules', async () => {
  for (const mode of ['sqlite', 'postgres', 's3']) {
    const { run, files, calls } = harness()
    if (mode === 'postgres') {
      files.set(
        site.configDir + '/site.env',
        'DATABASE_URL=postgres://cms:example-secret@db.example.org/site'
      )
      files.set(unitPath, serviceUnit(id, 'postgres'))
    }
    await run('schedule', id, '7')
    if (mode === 's3') await run('s3-enable', id)
    const expected = new Map(files)
    calls.length = 0
    for (const days of ['9999', '1', '1']) {
      expect(await run('schedule', id, days)).toEqual({ timer, keepDays: Number(days) })
      expected.set(servicePath, expected.get(servicePath)!.replace(/ \d+\n$/, ' ' + days + '\n'))
      expect(files).toEqual(expected)
    }
    expect(calls.filter((action) => !/^(dir |show |check-|list-unit-files)/.test(action))).toEqual([
      'replace ' + servicePath,
      'daemon-reload',
      'replace ' + servicePath,
      'daemon-reload',
    ])
    await expect(run('init', id)).rejects.toThrow('Conflicting')
    expect(calls).not.toContain('initialize')
  }
})

test('retention changes reject foreign, partial, overridden or stale schedules without writes', async () => {
  for (const [file, text] of [
    [servicePath, '# unmanaged'],
    [timerPath, '# unmanaged'],
    [servicePath, ''],
    [timerPath, ''],
    [servicePath + '.d/foreign.conf', 'extra'],
    [timerPath + '.d/foreign.conf', 'extra'],
    ['/etc/systemd/system/instatic-backup@.service.d/other.conf', 'extra'],
    [s3Override, 'foreign'],
  ] as const) {
    const { run, calls, files } = harness()
    await run('schedule', id)
    if (text) files.set(file, (files.get(file) ?? '') + text)
    else files.delete(file)
    const before = new Map(files)
    calls.length = 0
    await expect(run('schedule', id, '14')).rejects.toThrow()
    expect(files).toEqual(before)
    expect(calls).not.toContain('daemon-reload')
  }
  for (const [unit, property, response] of [
    [service, 'FragmentPath', '/foreign'],
    [timer, 'LoadState', 'masked'],
    [timer, 'DropInPaths', '/foreign'],
    [service, 'DropInPaths', ''],
    [service, 'NeedDaemonReload', 'yes'],
    [timer, 'UnitFileState', 'disabled'],
    [service, 'ActiveState', 'activating'],
  ] as const) {
    const { host, calls, run, files } = harness()
    await run('schedule', id)
    await run('s3-enable', id)
    const before = new Map(files)
    calls.length = 0
    const ctl = host.systemctl
    host.systemctl = (...args) =>
      args[1] === '--property=' + property && args.at(-1) === unit ? response : ctl(...args)
    await expect(run('schedule', id, '14')).rejects.toThrow()
    expect(files).toEqual(before)
    expect(calls).not.toContain('daemon-reload')
  }
})

test('reload failures restore prior retention and do not overwrite intervening changes', async () => {
  for (const drift of [false, true]) {
    const { host, run, files } = harness()
    await run('schedule', id)
    const original = files.get(servicePath)
    const ctl = host.systemctl
    let reloads = 0
    host.systemctl = (...args) => {
      if (args[0] === 'daemon-reload' && !reloads++) {
        if (drift) files.set(servicePath, 'foreign')
        throw new Error('reload failed')
      }
      return ctl(...args)
    }
    await expect(run('schedule', id, '14')).rejects.toThrow(
      drift ? 'rollback incomplete' : 'Previous retention restored'
    )
    expect(files.get(servicePath)).toBe(drift ? 'foreign' : original)
    expect(reloads).toBe(drift ? 1 : 2)
  }
})
