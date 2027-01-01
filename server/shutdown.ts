/**
 * Ending the process without cutting visitors off: streams that never end by
 * themselves are closed first, then open requests get a moment to finish.
 */
const shutdown = new AbortController()

/**
 * Aborts when the process starts to exit. Every response that stays open until
 * its client leaves must end on it: the drain below cannot tell such a stream
 * from a page that is still loading, and would wait for it in vain.
 */
export const shutdownSignal: AbortSignal = shutdown.signal

interface Listener {
  stop(): unknown
  readonly pendingRequests: number
}

/**
 * Accept no new connection, end the endless streams and wait for the other
 * requests. The bound leaves room for the final saves within the ten seconds
 * a container gets.
 */
export async function drainRequests(listeners: readonly Listener[], limitMs = 5000): Promise<void> {
  for (const listener of listeners) void listener.stop()
  shutdown.abort()
  const deadline = Date.now() + limitMs
  while (listeners.some((listener) => listener.pendingRequests > 0) && Date.now() < deadline) {
    await Bun.sleep(20)
  }
}
