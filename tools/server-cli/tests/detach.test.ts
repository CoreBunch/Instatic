import { expect, test } from 'bun:test'
import { caddyfile } from '../src/domains'
import { detachedRoutes } from '../src/proxy'
import { domainChange, restoreRoutes, rollbackPlan } from '../src/proxyJournal'
import { domainCommand } from '../src/domainCommands'

const one = { id: 'one', hostname: 'one.example.test' }
const two = { id: 'two', hostname: 'two.example.test' }
const hosts = [one, two]
const current = caddyfile(hosts)

test('detach preserves every other route and keeps the reject-only proxy for an empty inventory', () => {
  expect(detachedRoutes('one', one.hostname, hosts, current)).toBe(caddyfile([two]))
  expect(detachedRoutes('two', two.hostname, hosts, current)).toBe(caddyfile([one]))
  const empty = detachedRoutes('two', two.hostname, [two], caddyfile([two]))
  expect(empty).toBe(caddyfile([]))
  expect(empty).not.toContain('reverse_proxy')
  expect(empty).toContain('respond 421')
})

test('detach requires exact host, site and canonical managed configuration', async () => {
  for (const host of ['ONE.example.test', two.hostname, 'new.example.test', '', 'https://one.example.test']) {
    expect(() => detachedRoutes('one', host, hosts, current)).toThrow()
  }
  expect(() => detachedRoutes('missing', one.hostname, hosts, current)).toThrow()
  expect(() => detachedRoutes('one', one.hostname, hosts, current + '# drift')).toThrow('differs')
  expect(() => detachedRoutes('one', one.hostname, hosts, caddyfile([one]))).toThrow('differs')
  await expect(
    domainCommand(['domain', 'detach', 'one', one.hostname], {
      hostname: one.hostname,
      value: 'proof',
    })
  ).rejects.toThrow('host administrator')
})

test('reload failure restores the original routes without disrupting the site', async () => {
  const env = 'PUBLIC_ORIGIN=https://' + one.hostname
  const plan = domainChange('one', '1.0.0', hosts, null, env, current)
  const rollback = rollbackPlan(plan.journal('routes'), 'one', '1.0.0', hosts, env, plan.final, true)
  const events: string[] = []
  await restoreRoutes(rollback, {
    isolate() {
      events.push('isolate')
    },
    async checkSite() {
      events.push('check')
    },
    async restoreSite() {
      events.push('restart')
    },
    publish(config) {
      expect(config).toBe(current)
      events.push('publish')
    },
  })
  expect(events).toEqual(['check', 'publish'])
})

test('interrupted restart leaves only the sibling route online until the original CMS is healthy', async () => {
  const env = 'PUBLIC_ORIGIN=https://' + one.hostname
  const plan = domainChange('one', '1.0.0', hosts, null, env, current)
  const rollback = rollbackPlan(plan.journal('site'), 'one', '1.0.0', [two], plan.env, plan.final, false)
  for (const fails of [true, false]) {
    const events: string[] = []
    const action = restoreRoutes(rollback, {
      isolate(config) {
        expect(config).toBe(caddyfile([two]))
        events.push('isolate')
      },
      async checkSite() {
        events.push('check')
      },
      async restoreSite(original) {
        expect(original).toBe(env)
        events.push('restart')
        if (fails) throw new Error('restart failed')
      },
      publish(config) {
        expect(config).toBe(current)
        events.push('publish')
      },
    })
    if (fails) await expect(action).rejects.toThrow('restart failed')
    else await action
    expect(events).toEqual(['isolate', 'restart', ...(fails ? [] : ['publish'])])
  }
})
