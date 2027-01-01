import { expect, test } from 'bun:test'
import { archivePlan, copyPlan } from '../src/liveSite'
import { openRequests, proxyAccess } from '../src/proxy'
import { copyArguments } from '../src/savedDatabase'

const capture = {
  id: 'alpha',
  repository: '/var/backups/instatic/alpha',
  passwordFile: '/etc/instatic/backup-keys/alpha',
  database: '/var/lib/instatic/backup-work/alpha/site.db',
  args: ['--no-cache', 'backup'],
}
const nonce = 'a'.repeat(24)

test('the archiver sees one site and its repository, and only the repository is writable', () => {
  const args = archivePlan(capture, '/jail', nonce)
  const field = (name: string) =>
    args.filter((arg) => arg.startsWith('--property=' + name + '=')).map((arg) => arg.slice(name.length + 12))
  expect(field('RootDirectory')).toEqual(['/jail'])
  expect(field('MountAPIVFS')).toEqual(['no'])
  expect(field('BindPaths')).toEqual([capture.repository])
  expect(field('CapabilityBoundingSet')).toEqual(['CAP_DAC_READ_SEARCH'])
  expect(field('PrivateNetwork')).toEqual(['yes'])
  expect(field('BindReadOnlyPaths')).toEqual([
    '/usr/lib -/usr/lib64 /usr/bin/restic /etc/instatic/sites/alpha/site.env /var/lib/instatic/sites/alpha ' +
      '/etc/instatic/backup-keys/alpha ' +
      '/var/lib/instatic/backup-work/alpha/site.db:/var/lib/instatic/sites/alpha/site.db',
  ])
  expect(args.slice(-3)).toEqual(['/usr/bin/restic', '--no-cache', 'backup'])
  const dump = '/var/lib/instatic/backup-work/alpha/database.dump'
  expect(archivePlan({ ...capture, database: dump }, '/jail', nonce).join('\n')).toContain(' ' + dump + '\n')
  expect(() => archivePlan({ ...capture, id: '../beta' }, '/jail', nonce)).toThrow('Invalid site ID')
  expect(() => archivePlan(capture, '/jail', 'x y')).toThrow('Invalid capture ID')
})

test('the database is copied by the site account, in a unit that ends with everything it started', () => {
  const args = copyPlan('alpha', nonce)
  for (const property of [
    'User=inst-alpha',
    'Group=inst-alpha',
    'ProtectSystem=strict',
    'ReadWritePaths=/var/lib/instatic/sites/alpha /var/lib/instatic/tmp/alpha',
    'CapabilityBoundingSet=',
    'NoNewPrivileges=yes',
    'PrivateNetwork=yes',
    'RuntimeMaxSec=30min',
  ])
    expect(args).toContain('--property=' + property)
  expect(args.join()).not.toContain('KillMode')
  expect(args).toContain('--wait')
  expect(args.slice(-3)).toEqual(['/usr/local/bin/instatic', 'copy-database', 'alpha'])
  expect(() => copyPlan('../beta', nonce)).toThrow('Invalid site ID')
  expect(() => copyPlan('alpha', 'x y')).toThrow('Invalid copy ID')
})

test('a kept database replaces a planted link instead of writing through it', () => {
  const args = copyArguments('/kept/site.db', '/site/site.db')
  expect(args).toContain('--remove-destination')
  expect(args).toContain('--no-dereference')
  expect(args.slice(-3)).toEqual(['--', '/kept/site.db', '/site/site.db'])
})

test('only connected visitors of one site count as open requests', () => {
  const table = `Num       RefCount Protocol Flags    Type St Inode Path
0000000000000000: 00000002 00000000 00010000 0001 01 21501 /run/instatic-alpha/cms.sock
0000000000000000: 00000003 00000000 00000000 0001 03 21777 /run/instatic-alpha/cms.sock
0000000000000000: 00000003 00000000 00000000 0001 03 21778
0000000000000000: 00000003 00000000 00000000 0001 03 21779 /run/instatic-beta/cms.sock
0000000000000000: 00000003 00000000 00000000 0001 03 21780 /run/instatic-alpha/cms.sock.site`
  expect(openRequests(table, '/run/instatic-alpha/cms.sock')).toBe(1)
})

test('visitors are admitted by the site account only after an update lets them', () => {
  const rule = proxyAccess('alpha')
  expect(rule).toContain('! test -e /var/lib/instatic/hold/alpha')
  expect(rule).toMatch(/cms\.sock && \S+ -sfn cms\.sock \/run\/instatic-alpha\/gate\.sock'/)
  // Changing an ACL as root would follow a link planted by the site.
  expect(rule).not.toMatch(/Exec\w+=[+!-]/)
})
