import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SnowflakeDriver } from './snowflake'
import type { ConnectionConfig, Driver } from './types'

const CONNECTIONS_TOML = path.join(os.homedir(), '.snowflake', 'connections.toml')

/**
 * Minimal reader for the flat `[profile]` + `key = "value"` shape that
 * `~/.snowflake/connections.toml` actually uses. Deliberately not a real TOML
 * parser — no arrays, nesting or multi-line strings — because pulling a TOML
 * dependency in to read six keys isn't worth it. If a profile ever needs those,
 * swap in a parser rather than growing this.
 */
function parseConnectionsToml(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  let section = ''
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const header = line.match(/^\[(.+)\]$/)
    if (header) {
      section = header[1].trim().replace(/^"|"$/g, '')
      out[section] = {}
      continue
    }
    const kv = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.*)$/)
    if (kv && section) {
      out[section][kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '')
    }
  }
  return out
}

/** Connections discovered on this machine. Empty if the CLI profile is absent. */
export function loadConnections(): ConnectionConfig[] {
  let text: string
  try {
    text = fs.readFileSync(CONNECTIONS_TOML, 'utf8')
  } catch {
    return [] // no Snowflake CLI profile on this machine
  }
  const parsed = parseConnectionsToml(text)
  const configs: ConnectionConfig[] = []
  for (const [name, kv] of Object.entries(parsed)) {
    // Key-pair auth only. A password/SSO profile would need interactive auth,
    // which this console has nowhere to prompt for.
    if (!kv.private_key_file || !kv.account || !kv.user) continue
    configs.push({
      id: name,
      engine: 'snowflake',
      label: name,
      account: kv.account,
      username: kv.user,
      privateKeyFile: kv.private_key_file.replace(/^~/, os.homedir()),
      role: kv.role || undefined,
      warehouse: kv.warehouse || undefined
    })
  }
  return configs
}

/**
 * One live driver per connection id, shared by every SQL tab pointed at it.
 * Connecting takes ~350ms, so tabs reuse a connection rather than each opening
 * their own; `use role`/`use warehouse` therefore apply to all tabs on that
 * connection, which matches how a DataGrip data source behaves.
 */
/**
 * Snowflake terminates idle sessions server-side (and network blips happen);
 * the SDK surfaces that as an error on the next call rather than a proactive
 * disconnect event, so there's nothing to listen for — we can only recognize
 * it after the fact, by message, at the call site.
 */
function isDeadConnectionError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e)
  return /terminated connection|not connected/i.test(msg)
}

class Registry {
  private drivers = new Map<string, Driver>()
  private connecting = new Map<string, Promise<Driver>>()

  async get(id: string): Promise<Driver> {
    const live = this.drivers.get(id)
    if (live) return live
    // Single-flight: two tabs opening at once must not race two connections.
    const pending = this.connecting.get(id)
    if (pending) return pending

    const cfg = loadConnections().find((c) => c.id === id)
    if (!cfg) throw new Error(`Unknown connection: ${id}`)

    const p = (async () => {
      const driver = new SnowflakeDriver(cfg)
      await driver.connect()
      this.drivers.set(id, driver)
      this.connecting.delete(id)
      return driver
    })().catch((e) => {
      this.connecting.delete(id)
      throw e
    })
    this.connecting.set(id, p)
    return p
  }

  /**
   * Run an operation against connection `id`, transparently reconnecting once
   * if the cached driver's connection turns out to have died server-side.
   * Every db.* IPC handler should go through this rather than `get()` directly,
   * so a stale session self-heals on the next query instead of failing forever
   * with "terminated connection" until something explicitly disconnects it.
   */
  async run<T>(id: string, fn: (driver: Driver) => Promise<T>): Promise<T> {
    const driver = await this.get(id)
    try {
      return await fn(driver)
    } catch (e) {
      if (!isDeadConnectionError(e)) throw e
      await this.disconnect(id)
      const fresh = await this.get(id)
      return fn(fresh)
    }
  }

  async disconnect(id: string): Promise<void> {
    const d = this.drivers.get(id)
    this.drivers.delete(id)
    if (d) await d.close()
  }

  async closeAll(): Promise<void> {
    const ids = [...this.drivers.keys()]
    await Promise.all(ids.map((id) => this.disconnect(id)))
  }
}

export const registry = new Registry()
export type { ConnectionConfig, Driver } from './types'
