import { expect, test } from 'bun:test'
import { caddyfile, standbyCaddyfile } from '../src/domains'
import { proxyUnit, standbyService, standbyUnit } from '../src/proxy'
import { needrestartRule, renewalService, renewalTimer, usesRemovedCode } from '../src/systemUpdates'

test('Ubuntu leaves every Instatic service to the nightly renewal', () => {
  const pattern = new RegExp(/qr\((.+)\)\}/.exec(needrestartRule)![1]!)
  for (const unit of [proxyUnit, standbyUnit, 'instatic-shop.service', 'instatic-backup@shop.service'])
    expect(pattern.test(unit)).toBe(true)
  for (const unit of ['ssh.service', 'my-instatic.service', 'instaticx.service']) expect(pattern.test(unit)).toBe(false)
  expect(renewalService).toContain('ExecStart=/usr/local/bin/instatic renew\n')
  expect(renewalTimer).toContain('OnCalendar=*-*-* 04:30:00')
})

test('only running code that an update removed asks for a restart', () => {
  const line = (perms: string, path: string) => `7f10a000-7f10b000 ${perms} 00000000 fc:01 1234      ${path}\n`
  expect(usesRemovedCode(line('r-xp', '/usr/lib/x86_64-linux-gnu/libc.so.6 (deleted)'))).toBe(true)
  expect(usesRemovedCode(line('r-xp', '/usr/bin/caddy (deleted)'))).toBe(true)
  for (const quiet of [
    line('r-xp', '/usr/lib/x86_64-linux-gnu/libc.so.6'),
    line('r--p', '/usr/share/zoneinfo/tzdata.zi (deleted)'),
    line('rwxs', '/memfd:jit (deleted)'),
    line('r-xp', '/opt/instatic/releases/1.1.0/instatic-server'),
    '7f10a000-7f10b000 rwxp 00000000 00:00 0 \n',
  ])
    expect(usesRemovedCode(quiet)).toBe(false)
})

test('the second web server serves the same sites but shares nothing that only one can own', () => {
  const config = caddyfile([{ id: 'shop', hostname: 'shop.example.org' }])
  const standby = standbyCaddyfile(config)
  expect(standby).toContain('admin off')
  expect(standby).not.toContain('admin.sock')
  expect(standby).toContain('protocols h1 h2')
  expect(standby.slice(standby.indexOf('http://'))).toBe(config.slice(config.indexOf('http://')))
  expect(() => standbyCaddyfile('{\n\tother\n}\n')).toThrow('Unexpected')

  expect(standbyService).toContain('--config /run/instatic.standby/Caddyfile')
  // Certificates are shared. The control socket directory belongs to the main one.
  expect(standbyService).toContain('StateDirectory=instatic.proxy\n')
  for (const absent of ['RuntimeDirectory=', 'ExecReload=', '[Install]', '/etc/instatic/Caddyfile'])
    expect(standbyService).not.toContain(absent)
})
