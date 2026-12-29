/** A database in this process answers without ever waiting, so a long loop has to make room for visitors itself. */
export const letOthersRun = () => new Promise<void>((resolve) => setImmediate(resolve))
