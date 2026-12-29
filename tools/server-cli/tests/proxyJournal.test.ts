import { expect, test } from 'bun:test'
import { caddyfile } from '../src/domains'
import { domainChange, rollbackPlan } from '../src/proxyJournal'

const version = '1.0.0'
const other = { id: 'two', hostname: 'other.example.test' }
const previous = 'one.example.test'
const replacement = 'new.example.test'
const hosts = (name: string | null) => (name ? [{ id: 'one', hostname: name }, other] : [other])
const env = (name: string | null) =>
  'TOKEN=private-value\nPUBLIC_ORIGIN=' + (name ? 'https://' + name : '') + '\n'
const config = caddyfile(hosts(previous))

test('first activation can roll back issuance without restarting the CMS or creating a proxy configuration', () => {
  const plan = domainChange('one', version, [], previous, env(null), null)
  const raw = plan.journal('routes')
  expect(raw).not.toContain('private-value')
  for (const file of [null, plan.candidate]) {
    const rollback = rollbackPlan(raw, 'one', version, [], env(null), file, false)
    expect(rollback).toMatchObject({ previous: null, env: env(null), original: null, changingSite: false })
  }
  expect(() => rollbackPlan(raw, 'one', version, [], env(null), plan.final, false)).toThrow()
  expect(() => rollbackPlan(raw, 'one', version, [], env(null), plan.candidate, true)).toThrow()
  expect(() => rollbackPlan(raw, 'one', version, [], env(previous), plan.candidate, false)).toThrow()
  expect(() => rollbackPlan(raw, 'one', version, [other], env(null), null, false)).toThrow()
})

test('interrupted attach, replacement, detach and repeated rollback preserve original settings and sibling routes', () => {
  for (const [from, to] of [
    [null, previous],
    [previous, replacement],
    [previous, null],
  ] as const) {
    const before = caddyfile(hosts(from))
    const plan = domainChange('one', version, hosts(from), to, env(from), before)
    expect(plan.env).toBe(env(to))
    expect(plan.final).toBe(caddyfile(hosts(to)))
    for (const file of [before, plan.candidate, plan.isolated, plan.final]) {
      for (const name of [from, to]) {
        for (const access of [!!from, !!to]) {
          const rollback = rollbackPlan(
            plan.journal('site'),
            'one',
            version,
            hosts(name),
            env(name),
            file,
            access
          )
          expect(rollback).toEqual({
            previous: from,
            env: env(from),
            original: before,
            isolated: caddyfile([other]),
            changingSite: true,
          })
        }
      }
    }
  }
})

test('refuse journal, environment, service access and sibling route drift before recovery', () => {
  const plan = domainChange('one', version, hosts(previous), replacement, env(previous), config)
  const raw = plan.journal('site')
  const resume = (
    options: {
      raw?: string
      env?: string
      version?: string
      id?: string
      file?: string
      access?: boolean
      hosts?: ReturnType<typeof hosts>
    } = {}
  ) =>
    rollbackPlan(
      options.raw ?? raw,
      options.id ?? 'one',
      options.version ?? version,
      options.hosts ?? hosts(previous),
      options.env ?? env(previous),
      options.file ?? config,
      options.access ?? true
    )
  const journal = JSON.parse(raw)
  expect(() => resume({ raw: '{' })).toThrow('Unreadable domain change')
  expect(() => resume({ raw: 'null' })).toThrow('Invalid domain change')
  expect(() => resume({ raw: JSON.stringify({ ...journal, other: 1 }) })).toThrow('Invalid domain change')
  for (const changed of [{ phase: 'routes' }, { next: 'other-name.example.test' }]) {
    expect(() => resume({ raw: JSON.stringify({ ...journal, ...changed }) })).toThrow(
      'Unexpected configuration during domain recovery'
    )
  }
  expect(() => resume({ id: 'two' })).toThrow()
  expect(() => resume({ version: '1.0.1' })).toThrow()
  expect(() => resume({ env: env(previous) + 'INJECTED=true' })).toThrow()
  expect(() => resume({ env: env(null) })).toThrow()
  expect(() => resume({ file: config + '# unexpected' })).toThrow()
  expect(() => resume({ access: false })).toThrow()
  expect(() => resume({ hosts: [] })).toThrow()
  expect(() => domainChange('one', version, hosts(previous), replacement, env(previous), null)).toThrow()
  expect(() =>
    domainChange('one', version, hosts(previous), replacement, env(previous), config + '# drift')
  ).toThrow()
})
