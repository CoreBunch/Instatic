import { test, expect } from 'bun:test'
import { SQL } from 'bun'
import { assertEmptyDatabase } from '../../src/install'

const url = process.env.INSTATIC_DISPOSABLE_PG
test.skipIf(!url)('accept an empty dedicated database, refuse a populated one', async () => {
  if (!url || !url.includes('@127.0.0.1:') || new URL(url).pathname !== '/disposable')
    throw new Error('Use an isolated test database')
  await assertEmptyDatabase(url)
  const db = new SQL(url)
  try {
    await db`create table install_fixture (id integer primary key)`
    await expect(assertEmptyDatabase(url)).rejects.toThrow('empty PostgreSQL')
    expect(await db`select id from install_fixture`).toHaveLength(0)
  } finally {
    await db.close()
  }
})
