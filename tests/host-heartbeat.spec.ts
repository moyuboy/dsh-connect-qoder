// Isolate the heartbeat path: point $DSH_HOME at a fresh temp dir BEFORE the
// module under test (which reads it via resolveDshHome) is imported.
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-connect-qoder-test-'))

import { describe, expect, it } from 'vitest'
import {
  PROCESS_PROBE_OPTIONS,
  clearHostHeartbeat,
  isHeartbeatProcessAlive,
  processStartProbe,
  processStartTimeMs,
  qoderHostHeartbeatPath,
  readHostHeartbeat,
  type QoderHostHeartbeat,
  writeHostHeartbeat,
} from '../src/host-heartbeat.ts'

const currentProcessStartedAt = processStartTimeMs(process.pid) ?? Date.now()

function heartbeat(overrides: Partial<QoderHostHeartbeat>): QoderHostHeartbeat {
  return {
    version: 1,
    package: 'dsh-connect-qoder',
    pluginVersion: 'test',
    registeredAt: Date.now(),
    pid: process.pid,
    processStartedAtMs: currentProcessStartedAt,
    ...overrides,
  }
}

describe('processStartProbe', () => {
  /**
   * Windows-only spawn defects cannot be reproduced on the macOS development
   * machine (docs/WINDOWS.md §0: not "unreproduced" but "impossible to
   * reproduce"), so they are pinned as DATA instead: the platform branch and
   * the spawn options are asserted directly, and both run on any host.
   */
  it('probes Windows through PowerShell and POSIX through ps', () => {
    const win = processStartProbe(4321, 'win32')
    expect(win.file).toBe('powershell')
    expect(win.args).toContain('-NoProfile')
    expect(win.args.join(' ')).toContain('Get-Process -Id 4321')

    const posix = processStartProbe(4321, 'linux')
    expect(posix.file).toBe('ps')
    expect(posix.args).toContain('lstart=')
    expect(processStartProbe(4321, 'darwin').file).toBe('ps')
  })

  it('hides the console window, because the host is a GUI process with none', () => {
    // THE regression guard. On Windows a console-program child gets a NEW,
    // VISIBLE console window whenever its parent has none — and the parent
    // here is the Electron Desktop host (`MainWindowHandle = 0`, verified on
    // the live host). Verified on real Windows 11 by starting a console-less
    // parent through the WMI service and having the child report the console it
    // owns: without `windowsHide` it received `NEW-console hwnd=… visible=True`,
    // with it `no-console`.
    //
    // Without this assertion the defect is INVISIBLE on macOS — `windowsHide`
    // is ignored there — so nothing in the suite would notice its removal.
    expect(PROCESS_PROBE_OPTIONS.windowsHide).toBe(true)
  })
})

describe('processStartTimeMs', () => {
  it('resolves the current process start time on the host platform', () => {
    // POSIX reads `ps -o lstart=`; Windows answers via PowerShell
    // Get-Process StartTime. Either must yield a finite epoch-ms value.
    const startedAt = processStartTimeMs(process.pid)
    expect(typeof startedAt).toBe('number')
    expect(Number.isFinite(startedAt as number)).toBe(true)
    expect(startedAt as number).toBeGreaterThan(0)
  })

  it('returns undefined for an unqueryable pid instead of throwing', () => {
    // A pid that cannot exist keeps the caller on the graceful path.
    expect(processStartTimeMs(2_147_483_647)).toBeUndefined()
  })
})

describe('isHeartbeatProcessAlive', () => {
  it('reports a matching current-process heartbeat as alive', () => {
    const startedAt = processStartTimeMs(process.pid) ?? Date.now()
    expect(isHeartbeatProcessAlive(heartbeat({ registeredAt: Date.now(), processStartedAtMs: startedAt }))).toBe(true)
  })

  it('reports alive when the host process started long before the plugin registered', () => {
    const startedAt = processStartTimeMs(process.pid) ?? Date.now()
    // The natural case for an installed/reloaded plugin: host uptime > 60s at registration.
    expect(isHeartbeatProcessAlive(heartbeat({
      registeredAt: startedAt + 120_000,
      processStartedAtMs: startedAt,
    }))).toBe(true)
  })

  it('reports stale when the recorded process start differs from the live process', () => {
    const startedAt = processStartTimeMs(process.pid) ?? Date.now()
    expect(isHeartbeatProcessAlive(heartbeat({ processStartedAtMs: startedAt + 120_000 }))).toBe(false)
    expect(isHeartbeatProcessAlive(heartbeat({ processStartedAtMs: startedAt - 120_000 }))).toBe(false)
    expect(isHeartbeatProcessAlive(heartbeat({ processStartedAtMs: Number.NaN }))).toBe(false)
  })

  it('falls back to registeredAt for legacy heartbeats without processStartedAtMs', () => {
    const startedAt = processStartTimeMs(process.pid) ?? Date.now()
    const legacyOn = heartbeat({ registeredAt: startedAt })
    delete legacyOn.processStartedAtMs
    expect(isHeartbeatProcessAlive(legacyOn)).toBe(true)
    const legacyOff = heartbeat({ registeredAt: startedAt + 120_000 })
    delete legacyOff.processStartedAtMs
    expect(isHeartbeatProcessAlive(legacyOff)).toBe(false)
  })

  it('reports an absent pid as dead', () => {
    expect(isHeartbeatProcessAlive(heartbeat({ pid: 2_147_483_647 }))).toBe(false)
  })

  it('rejects a pid that is not a positive integer', () => {
    expect(isHeartbeatProcessAlive(heartbeat({ pid: 0 }))).toBe(false)
    expect(isHeartbeatProcessAlive(heartbeat({ pid: Number.NaN }))).toBe(false)
  })
})

describe('write / read / clear heartbeat', () => {
  it('creates a missing DSH_HOME directory and records the process start time', async () => {
    const previous = process.env['DSH_HOME']
    const fresh = join(dirname(qoderHostHeartbeatPath()), 'fresh-home')
    process.env['DSH_HOME'] = fresh
    try {
      await expect(writeHostHeartbeat()).resolves.toBeUndefined()
      const written = await readHostHeartbeat()
      expect(written?.pid).toBe(process.pid)
      expect(typeof written?.processStartedAtMs).toBe('number')
      expect(written?.processStartedAtMs).toBeGreaterThan(0)
    } finally {
      if (previous === undefined) delete process.env['DSH_HOME']
      else process.env['DSH_HOME'] = previous
      await rm(fresh, { recursive: true, force: true })
    }
  })

  it('clears a heartbeat when the home directory is already missing', async () => {
    const previous = process.env['DSH_HOME']
    process.env['DSH_HOME'] = join(dirname(qoderHostHeartbeatPath()), 'never-created-home')
    try {
      await expect(clearHostHeartbeat()).resolves.toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env['DSH_HOME']
      else process.env['DSH_HOME'] = previous
    }
  })
})
