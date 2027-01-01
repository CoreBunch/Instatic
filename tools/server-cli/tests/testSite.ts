import { Database } from 'bun:sqlite'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { LiveSite } from '../src/liveSite'
import { paths } from '../src/service'

/** Stands in for systemd on a test root: the archiver sees the same files at the same places. */
export function testSite(root: string, restic: string): LiveSite {
  return {
    copyDatabase(id, target) {
      const db = new Database(join(root, paths(id).dataDir, 'site.db'))
      db.query('VACUUM INTO ?').run(target)
      db.close()
    },
    archive({ id, args, database }) {
      const { dataDir, configDir } = paths(id)
      const view = mkdtempSync(join(root, 'view-'))
      try {
        for (const dir of [dataDir, configDir]) cpSync(join(root, dir), join(view, dir), { recursive: true })
        const place = database.endsWith('/site.db') ? join(dataDir, 'site.db') : relative(root, database)
        mkdirSync(dirname(join(view, place)), { recursive: true })
        copyFileSync(database, join(view, place))
        const child = Bun.spawnSync([restic, ...args], { cwd: view, stderr: 'ignore', env: { PATH: '/usr/bin:/bin' } })
        return { exitCode: child.exitCode, output: child.stdout.toString() }
      } finally {
        rmSync(view, { recursive: true, force: true })
      }
    },
  }
}
