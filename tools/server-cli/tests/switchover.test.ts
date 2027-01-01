import { expect, test } from 'bun:test'
import { goBack, switchOver, VersionRejected, type SwitchableSite } from '../src/switchover'

const from = '1.1.0'
const to = '1.2.0'
class PowerLoss extends Error {}

/** A host in memory. Disk survives a power loss, processes and open requests do not. */
function host(works: boolean) {
  const disk = {
    journal: 'switch' as 'switch' | 'return' | null,
    rejected: false,
    hold: false,
    visitorHold: false,
    pin: from,
    /** Which version wrote the files last, and every write that a visitor made. */
    database: { schema: from, writes: ['before'] },
    saved: null as null | { schema: string; writes: string[] },
  }
  let running: string | null = from
  let connected = true
  let on = true
  let calls = 0
  let interrupt = { at: 0, kind: 'none' as 'none' | 'error' | 'power' }

  // Visitors write whenever they reach a running version.
  const visit = () => {
    if (on && running && connected) disk.database.writes.push(running)
  }
  const boot = (version: string) => {
    running = version
    connected = !disk.visitorHold
    if (version === to) disk.database.schema = to
    if (version === to && !works) {
      disk.database.schema = 'broken'
      running = null
    }
  }
  const step = <T>(action: () => T): T => {
    if (!on) throw new PowerLoss()
    visit()
    calls++
    if (calls === interrupt.at) {
      const { kind } = interrupt
      interrupt = { at: 0, kind: 'none' }
      if (kind === 'power') {
        // Half of the time the step itself still reached the disk.
        if (calls % 2) action()
        on = false
        throw new PowerLoss()
      }
      throw new Error('failed step')
    }
    const result = action()
    visit()
    return result
  }
  const site: SwitchableSite = {
    isHeld: () => step(() => disk.hold),
    hold: () => step(() => void (disk.hold = true)),
    release: (version) =>
      step(() => {
        if (disk.pin !== version) throw new Error('Release change incomplete')
        disk.hold = false
      }),
    runs: (version) => step(() => disk.pin === version),
    pin: (version) =>
      step(() => {
        if (running) throw new Error('Expected a stopped site')
        disk.pin = version
      }),
    visitorsHeld: () => step(() => disk.visitorHold),
    holdVisitors: () => step(() => void (disk.visitorHold = true)),
    admitVisitors: () =>
      step(() => {
        disk.visitorHold = false
        if (running) connected = true
      }),
    pauseVisitors: async () => step(() => void (connected = false)),
    stop: () => step(() => void (running = null)),
    start: () =>
      step(() => {
        if (disk.hold) throw new Error('held')
        if (!running) boot(disk.pin)
      }),
    saveDatabase: () =>
      step(() => {
        if (running) throw new Error('Saved a database in use')
        disk.saved = structuredClone(disk.database)
      }),
    putBackDatabase: () =>
      step(() => {
        if (running) throw new Error('Replaced a database in use')
        if (disk.saved) disk.database = structuredClone(disk.saved)
      }),
    firstStart: async (version) =>
      step(() => {
        if (running !== version) throw new VersionRejected()
      }),
    healthy: async (version) =>
      step(() => {
        if (running !== version) throw new Error('crashed')
      }),
    admitted: async () =>
      step(() => {
        if (!connected) throw new Error('unreachable')
      }),
    decideReturn: (rejected) => step(() => void Object.assign(disk, { journal: 'return', rejected })),
    finish: () =>
      step(() => {
        disk.journal = null
        disk.saved = null
      }),
  }
  return {
    disk,
    site,
    calls: () => calls,
    interrupt: (at: number, kind: 'error' | 'power') => void (interrupt = { at, kind }),
    reboot() {
      on = true
      running = null
      if (!disk.hold) boot(disk.pin)
      visit()
    },
    state: () => ({ running, connected }),
  }
}

async function resume({ disk, site }: ReturnType<typeof host>) {
  if (disk.journal === 'switch') await switchOver(site, from, to)
  if (disk.journal === 'return') await goBack(site, from, to)
}

async function attempt(action: () => Promise<unknown>) {
  try {
    await action()
  } catch {
    // Every outcome is judged by the state it leaves.
  }
}

for (const works of [true, false])
  for (const kind of ['error', 'power'] as const)
    test(`an update to a ${works ? 'good' : 'broken'} version survives a ${kind} at every step`, async () => {
      const whole = host(works)
      await attempt(() => switchOver(whole.site, from, to))
      const steps = whole.calls()
      expect(steps).toBeGreaterThan(12)

      for (let at = 1; at <= steps; at++) {
        const world = host(works)
        world.interrupt(at, kind)
        await attempt(() => switchOver(world.site, from, to))
        if (kind === 'power') world.reboot()
        // What update-resume or the recovery service does after that.
        for (let n = 0; n < 2 && world.disk.journal; n++) await attempt(() => resume(world))

        const { disk } = world
        const label = `step ${at}: ${JSON.stringify(disk)}`
        expect(disk.journal, label).toBeNull()
        expect(world.state(), label).toEqual({ running: disk.pin, connected: true })
        expect([disk.hold, disk.visitorHold], label).toEqual([false, false])
        // The version that runs is the one its database was written for.
        expect(disk.database.schema, label).toBe(disk.pin)
        if (!works) expect(disk.pin, label).toBe(from)
        // A problem of the host says nothing about the version.
        if (works) expect(disk.rejected, label).toBe(false)
        // Nobody writes to a version that can still be rolled back.
        const firstNew = disk.database.writes.indexOf(to)
        if (disk.pin === from) expect(firstNew, label).toBe(-1)
        expect(disk.database.writes[0], label).toBe('before')
      }
    })

test('a broken version returns the last write made before the switch', async () => {
  const world = host(false)
  await expect(switchOver(world.site, from, to)).rejects.toThrow('The site is back on 1.1.0')
  const { disk } = world
  expect(disk.pin).toBe(from)
  expect(disk.rejected).toBe(true)
  expect(disk.database.schema).toBe(from)
  expect(disk.database.writes.filter((write) => write === from).length).toBeGreaterThan(3)
  expect(disk.database.writes).not.toContain(to)
})
