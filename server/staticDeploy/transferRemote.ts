/** Only controlled messages may reach the UI. Raw transport errors can echo credentials. */
export class TransferError extends Error {}

/** An exclusive create failed. No cleanup is allowed at this path. */
export class TemporaryFileError extends TransferError {}

export interface Remote {
  directory(path: string, create: boolean): Promise<void>
  put(data: Buffer, path: string): Promise<void>
  rename(source: string, destination: string): Promise<void>
  remove(path: string): Promise<void>
  close(): void
}

/** Bound each network operation even if a channel stays open with keepalives. */
export async function withinTimeout<T>(
  timeout: number,
  operation: () => Promise<T>,
  abort?: () => void,
): Promise<T> {
  const expired = Promise.withResolvers<never>()
  const timer = setTimeout(() => {
    expired.reject(new TransferError('The destination timed out.'))
    abort?.()
  }, timeout)
  try {
    return await Promise.race([expired.promise, operation()])
  } finally {
    clearTimeout(timer)
  }
}
