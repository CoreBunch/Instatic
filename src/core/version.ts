/**
 * The Instatic release this build came from, read from `package.json` at build
 * time. The server reports it through the Manager API, and the admin shows it
 * in Settings so an owner can tell which release is running.
 */
import { version } from '../../package.json' with { type: 'json' }

export const INSTATIC_VERSION: string = version
