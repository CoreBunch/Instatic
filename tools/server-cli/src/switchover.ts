/** The new version itself failed, rather than a step on the host. */
export class VersionRejected extends Error {}

/**
 * The steps of an update that its visitors could notice, apart from what each
 * one does to the host. The order decides whether a failure or a power loss at
 * any point still ends on a working site with its last write.
 */
export interface SwitchableSite {
  /** The durable hold: systemd does not start the site, not even after a reboot. */
  isHeld(): boolean
  hold(): void
  /** Lift the hold. Requires a complete `version`. */
  release(version: string): void
  /** The release the site starts with. */
  runs(version: string): boolean
  pin(version: string): void
  /** The durable marker that keeps a running site private. */
  visitorsHeld(): boolean
  holdVisitors(): void
  admitVisitors(): void
  /** Let open requests finish. New ones wait in the web server. */
  pauseVisitors(): Promise<void>
  stop(): void
  start(): void
  saveDatabase(): void
  /** Without a saved copy the site never ran anything newer, and keeps its files. */
  putBackDatabase(): void
  /** Wait for the new version. Throws VersionRejected as soon as it crashes. */
  firstStart(version: string): Promise<void>
  /** Wait for a version that has worked before. */
  healthy(version: string): Promise<void>
  admitted(): Promise<void>
  /** From here on, an interruption continues with goBack. */
  decideReturn(rejected: boolean): void
  finish(): void
}

/** Return to the old release and to the database it left behind. Every step can be repeated. */
export async function goBack(site: SwitchableSite, from: string, to: string) {
  if (!site.isHeld() && site.runs(to)) site.hold()
  if (site.isHeld()) {
    site.stop()
    site.putBackDatabase()
    site.pin(from)
  }
  site.admitVisitors()
  site.release(from)
  site.start()
  await site.healthy(from)
  site.finish()
}

/**
 * The old release stops, its last writes are kept, the new one starts and has
 * to answer before anyone is let in. If it does not, nobody has used it yet,
 * and the old release continues with the kept database. Repeat this after an
 * interruption.
 */
export async function switchOver(site: SwitchableSite, from: string, to: string) {
  if (!site.isHeld() && site.runs(from)) site.hold()
  if (site.isHeld() || site.visitorsHeld()) {
    try {
      if (site.isHeld()) {
        await site.pauseVisitors()
        site.stop()
        site.saveDatabase()
        site.pin(to)
        site.holdVisitors()
      }
      site.release(to)
      site.start()
      await site.firstStart(to)
    } catch (cause) {
      const rejected = cause instanceof VersionRejected
      site.decideReturn(rejected)
      await goBack(site, from, to)
      const reason = rejected ? 'Version ' + to + ' did not start properly' : 'The update was interrupted'
      throw new Error(reason + '. The site is back on ' + from + '.', { cause })
    }
    site.admitVisitors()
  }
  // From here on visitors may have written to the new version. A failure
  // keeps the journal, and only update-recover returns to the export.
  site.release(to)
  site.start()
  await site.healthy(to)
  await site.admitted()
  site.finish()
}
