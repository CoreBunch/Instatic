/** Only controlled messages may reach the UI. Raw transport errors can echo credentials. */
export class TransferError extends Error {}

export interface Remote {
  directory(path: string, create: boolean): Promise<void>
  put(local: string, path: string): Promise<void>
  rename(source: string, destination: string): Promise<void>
  remove(path: string): Promise<void>
  close(): void
}

/** Bound individual DNS and SSH operations even when an idle channel stays
 * open with keepalives. Progress refreshes the deadline during a large file. */
export async function withinTimeout<T>(
  timeout: number,
  operation: (progress: () => void) => Promise<T>,
  abort?: () => void,
): Promise<T> {
  const expired = Promise.withResolvers<never>()
  let timer: ReturnType<typeof setTimeout> | undefined
  function progress() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      expired.reject(new TransferError('The destination timed out.'))
      abort?.()
    }, timeout)
  }
  progress()
  try {
    return await Promise.race([expired.promise, operation(progress)])
  } finally {
    clearTimeout(timer)
  }
}
