import { boundedBytes } from './privateInput'
import { join } from 'node:path'
import { exclusive, protectedText } from './host'
import { managerConnection } from './install'
import { assertCopyIntent, projectFingerprint } from './installationReceipt'
import { lifecycle } from './lifecycle'
import { environmentValue, paths } from './service'
import { checkSpace } from './storage'
import {
  check,
  Committed,
  filePath,
  Info,
  manifestLimit,
  Opened,
  readCopyRequest,
  Received,
} from './firstCopyProtocol'

type CopyInput = Awaited<ReturnType<typeof readCopyRequest>>
type Target = ReturnType<typeof assertCopyIntent> & {
  fingerprint: string
  connect: () => ReturnType<typeof managerConnection>
  restart: () => Promise<unknown>
}

function refuse(): never {
  throw new Error('First copy refused. Check the original installation, project and transfer status.')
}

// The caller never supplies a URL, method, authentication header, or restart
// command. Never relay HTTP error text or arbitrary Manager fields over SSH.
async function send(target: Target, path: string, method: string, body?: string | Uint8Array<ArrayBuffer>) {
  const { unix, token } = target.connect()
  const response = await fetch('http://localhost/_instatic/manager/v1/' + path, {
    unix,
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(path === 'info' ? 5000 : 75000),
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': typeof body === 'string' ? 'application/json' : 'application/octet-stream',
    },
    body,
  })
  if (!response.body) refuse()
  const bytes = await boundedBytes(response.body, path === 'transfers' ? manifestLimit : 1024 * 1024)
  const value: unknown = JSON.parse(bytes.toString('utf8'))
  if (
    method === 'PUT' &&
    response.status === 409 &&
    value &&
    typeof value === 'object' &&
    'error' in value &&
    value.error === 'offset-mismatch'
  )
    return value
  if (!response.ok) refuse()
  return value
}

async function status(target: Target) {
  const info = check(Info, await send(target, 'info', 'GET'))
  const { transfer, firstCopy, pendingRestore, needsSetup, empty, uploads } = info
  if (
    target.version !== info.version ||
    target.fingerprint !== info.secretKeyFingerprint ||
    (transfer && transfer.firstCopyOperation !== target.operation)
  )
    refuse()
  if (firstCopy) {
    if (firstCopy.operation !== target.operation || needsSetup || pendingRestore || transfer) refuse()
  } else if (
    !needsSetup ||
    !empty ||
    uploads.sizeBytes ||
    uploads.fileCount ||
    (pendingRestore && !transfer) ||
    (transfer?.committed && !pendingRestore)
  )
    refuse()
  return {
    copied: !!firstCopy,
    copiedTransfer: firstCopy?.id ?? null,
    info: {
      apiVersion: 1,
      version: target.version,
      secretKeyFingerprint: target.fingerprint,
      database: info.database,
      uploads,
      needsSetup,
      pendingRestore,
      restoreError: null,
      transfer: transfer && {
        id: transfer.id,
        committed: transfer.committed,
        expiresAt: transfer.expiresAt,
      },
    },
  }
}

export async function transfer(target: Target, { request, raw }: CopyInput) {
  if (!target.completed || request.host !== target.host || request.identity !== target.identity) refuse()
  const state = await status(target)
  if (request.verb === 'info') return state
  if (state.copied) {
    if (request.verb === 'commit' && request.body.id === state.copiedTransfer) return { ok: true }
    refuse()
  }

  const { transfer, pendingRestore } = state.info
  if (request.verb === 'open') {
    const { source, files } = request.body
    if (
      pendingRestore ||
      source.secretKeyFingerprint !== target.fingerprint ||
      source.version.split('+')[0] !== target.version
    )
      refuse()
    const body = JSON.stringify({ ...request.body, firstCopyOperation: target.operation })
    if (Buffer.byteLength(body) > manifestLimit) refuse()
    const opened = check(Opened, await send(target, 'transfers', 'POST', body))
    if (opened.firstCopyOperation !== target.operation) refuse()
    const paths = new Set(files.map((item) => item.path))
    for (const path of opened.missing) if (!paths.delete(path)) refuse()
    return { id: opened.id, chunkBytes: opened.chunkBytes, missing: opened.missing }
  }

  if (!transfer && request.verb === 'abort') return { ok: true }
  if (request.body.id !== transfer?.id || (pendingRestore && request.verb !== 'commit')) refuse()
  const base = 'transfers/' + request.body.id
  if (request.verb === 'chunk') {
    const { offset, path } = request.body
    const item = path === null ? 'database' : 'files/' + filePath(path)
    const result = await send(target, base + '/' + item + '?offset=' + offset, 'PUT', raw)
    return { receivedBytes: check(Received, result).receivedBytes }
  }
  if (request.verb === 'abort') {
    await send(target, base, 'DELETE')
    return { ok: true }
  }

  // Explicit restart keeps the socket response reliable and lets a retry
  // finish a committed transfer after the SSH connection was interrupted.
  if (!pendingRestore) {
    const options = JSON.stringify({ restart: false, revokeSessions: true })
    check(Committed, await send(target, base + '/commit', 'POST', options))
  }
  await target.restart()
  if ((await status(target)).copiedTransfer !== request.body.id) refuse()
  return { ok: true }
}

export async function firstCopy(args: string[]) {
  const [command, site, operation, verb] = args
  if (command !== 'first-copy' || !site || !operation || !verb || args.length !== 4 || process.stdin.isTTY)
    refuse()
  try {
    const input = await readCopyRequest(verb, Bun.stdin.stream())
    return await exclusive(async () => {
      const receipt = assertCopyIntent(site, operation)
      const { configDir, dataDir } = paths(site)
      const env = protectedText(join(configDir, 'site.env'))
      if (environmentValue(env, 'PUBLIC_ORIGIN')) refuse()
      if (input.request.verb === 'open') {
        const { database, files } = input.request.body
        checkSpace(
          dataDir,
          2 * (database.sizeBytes + files.reduce((total, file) => total + file.sizeBytes + 4096, 0))
        )
      }
      if (input.request.verb === 'chunk') checkSpace(dataDir, input.raw.length)
      return transfer(
        {
          ...receipt,
          fingerprint: projectFingerprint(environmentValue(env, 'INSTATIC_SECRET_KEY')).slice(0, 16),
          connect: () => managerConnection(site),
          restart: () => lifecycle(['restart', site]),
        },
        input
      )
    })
  } catch {
    // Includes parser and socket failures, which could contain credentials.
    refuse()
  }
}
