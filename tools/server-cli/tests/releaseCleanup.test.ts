import { expect, test } from 'bun:test'
import { checkCleanupPaths } from '../src/releaseCleanup'

test('cleanup preserves external archives and refuses nested filesystems', () => {
  const root = '/opt/instatic/releases/1.0.0'
  const base = '10 1 8:1 / / rw - ext4 /dev/vda rw\n'
  const external = [root + '-alpha/backup', '/srv/backup']
  checkCleanupPaths(root, external, base)
  for (const path of [root, root + '/dist']) {
    expect(() => checkCleanupPaths(root, [...external, path], base)).toThrow('Preserve')
    expect(() =>
      checkCleanupPaths(root, external, base + '11 10 8:2 / ' + path + ' rw - ext4 /dev/vdb rw')
    ).toThrow('mount')
  }
  for (const raw of ['', 'unexpected']) expect(() => checkCleanupPaths(root, external, raw)).toThrow('mount')
})
