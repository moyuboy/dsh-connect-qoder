/**
 * CLI 子命令与参数校验（`dsh-connect-qoder doctor|status|logout`）。
 *
 * 这里既测纯函数（`commandArgOf` / `regionArgOf` / `isDirectRun` / `safeMessage`），
 * 也用临时 `$DSH_HOME` 启真子进程测 `logout` 的退出码与文件行为——参数写错时
 * 会在碰任何文件之前以 exitCode 2 终止，不能靠「只校验纯函数」来证明。
 */

import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  collectDoctorReport,
  collectStatus,
  commandArgOf,
  displayPath,
  formatDoctorReport,
  formatStatusReport,
  isDirectRun,
  regionArgOf,
  safeMessage,
} from '../src/bin.ts'
import { QODER_PAT_ENV_VARS } from '../src/credentials.ts'
import { QoderUpstreamError } from '../src/upstream.ts'

const BIN = fileURLToPath(new URL('../src/bin.ts', import.meta.url))
const TEMP_ROOTS: string[] = []

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'qoder-bin-'))
  TEMP_ROOTS.push(root)
  return root
}

function allDataFiles(home: string): string[] {
  return [
    join(home, '.qoder-accounts.cn.json'),
    join(home, '.qoder-pool.cn.json'),
    join(home, '.qoder-accounts.global.json'),
    join(home, '.qoder-pool.global.json'),
  ]
}

async function seedDataFiles(home: string): Promise<string[]> {
  await mkdir(home, { recursive: true })
  const paths = allDataFiles(home)
  await Promise.all(paths.map(path => writeFile(path, '{"version":1}\n', 'utf8')))
  return paths
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function runCli(
  args: readonly string[],
  home: string,
  envOverrides: Record<string, string | undefined> = {},
) {
  const env: NodeJS.ProcessEnv = { ...process.env, DSH_HOME: home }
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  return spawnSync(process.execPath, ['--experimental-strip-types', BIN, ...args], {
    encoding: 'utf8',
    env,
    windowsHide: true,
  })
}

/** Remove both CLI-visible PAT variables from the current process for a test. */
function withoutPatEnv(): Record<string, string | undefined> {
  return {
    [QODER_PAT_ENV_VARS.cn]: undefined,
    [QODER_PAT_ENV_VARS.global]: undefined,
  }
}

async function withEnv<T>(
  overrides: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const previous: Array<[string, string | undefined]> = []
  for (const [key, value] of Object.entries(overrides)) {
    previous.push([key, process.env[key]])
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await run()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

afterAll(async () => {
  await Promise.all(TEMP_ROOTS.map(root => rm(root, { recursive: true, force: true })))
})

describe('commandArgOf', () => {
  it('takes the command word on its own', () => {
    expect(commandArgOf(['doctor'])).toBe('doctor')
    expect(commandArgOf(['status'])).toBe('status')
    expect(commandArgOf(['logout'])).toBe('logout')
  })

  it('ignores --json anywhere in the argument list', () => {
    expect(commandArgOf(['doctor', '--json'])).toBe('doctor')
    expect(commandArgOf(['--json', 'status'])).toBe('status')
  })

  it('ignores the region flag and its value (both spellings)', () => {
    expect(commandArgOf(['--region', 'cn', 'doctor'])).toBe('doctor')
    expect(commandArgOf(['doctor', '--region', 'global', '--json'])).toBe('doctor')
    expect(commandArgOf(['--region=cn', 'status'])).toBe('status')
    expect(commandArgOf(['logout', '--region=global'])).toBe('logout')
  })

  it('is undefined when only flags and region values are given', () => {
    expect(commandArgOf([])).toBeUndefined()
    expect(commandArgOf(['--json'])).toBeUndefined()
    expect(commandArgOf(['--region', 'global'])).toBeUndefined()
    // 裸区域名也不是命令词。
    expect(commandArgOf(['cn'])).toBeUndefined()
  })

  it('REGRESSION: a command word must not be filtered out (the old bug)', () => {
    // 旧实现的等价写法只留 cn/global —— 它把 'doctor' 自己过滤掉了。
    const legacyFilter = (argv: readonly string[]): string | undefined =>
      argv.filter(arg => arg !== '--json' && arg !== '--region' && ['cn', 'global'].includes(arg))[0]
    expect(legacyFilter(['doctor'])).toBeUndefined()   // 旧实现：命令词消失
    expect(commandArgOf(['doctor'])).toBe('doctor')    // 新实现：命令词保留
  })
})

describe('regionArgOf (strict CLI parser)', () => {
  it('returns all regions only when --region is not given', () => {
    expect(regionArgOf(['logout'])).toEqual({ kind: 'all', regions: ['cn', 'global'] })
    expect(regionArgOf(['logout', '--json'])).toEqual({ kind: 'all', regions: ['cn', 'global'] })
  })

  it('supports both --region cn|global and --region=cn|global', () => {
    expect(regionArgOf(['logout', '--region', 'cn'])).toEqual({ kind: 'one', regions: ['cn'] })
    expect(regionArgOf(['logout', '--region', 'global'])).toEqual({ kind: 'one', regions: ['global'] })
    expect(regionArgOf(['logout', '--region=cn'])).toEqual({ kind: 'one', regions: ['cn'] })
    expect(regionArgOf(['logout', '--region=global', '--json'])).toEqual({ kind: 'one', regions: ['global'] })
    expect(regionArgOf(['doctor', '--region=cn'])).toEqual({ kind: 'one', regions: ['cn'] })
  })

  it('rejects missing, empty, flag-like or unknown region values instead of widening to all', () => {
    for (const argv of [
      ['logout', '--region'],
      ['logout', '--region='],
      ['logout', '--region', ''],
      ['logout', '--region', '--json'],
      ['logout', '--region', 'cN'],
      ['logout', '--region', 'bad'],
      ['logout', '--region=bad'],
      ['logout', '--region', 'cn', '--region', 'global'],
    ]) {
      expect(regionArgOf(argv).kind, JSON.stringify(argv)).toBe('invalid')
    }
  })

  it('rejects unknown/misspelled flags and extra positional arguments', () => {
    for (const argv of [
      ['logout', '--regin', 'cn'],
      ['logout', '--region', 'cn', 'cn'],
      ['logout', 'cn'],
      ['logout', 'doctor'],
      ['logout', '--json=1'],
      ['logout', '--region', 'cn', 'extra'],
    ]) {
      expect(regionArgOf(argv).kind, JSON.stringify(argv)).toBe('invalid')
    }
  })
})

describe('entrypoint guard and safeMessage', () => {
  it('recognizes direct execution using the real module path', () => {
    expect(isDirectRun(pathToFileURL(BIN).href, BIN)).toBe(true)
    expect(isDirectRun(pathToFileURL(BIN).href, join(tmpdir(), 'not-the-bin-entry.ts'))).toBe(false)
    expect(isDirectRun(pathToFileURL(BIN).href, undefined)).toBe(false)
  })

  it('importing bin.ts does not run main() or print usage', () => {
    const script = `import(${JSON.stringify(pathToFileURL(BIN).href)}).then(() => process.stdout.write('IMPORTED_OK\\n'))`
    const result = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script], {
      encoding: 'utf8',
      env: { ...process.env },
      windowsHide: true,
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toBe('IMPORTED_OK\n')
  })

  it('safeMessage redacts credentials, personal_token, JWT, email and uid while keeping codes', () => {
    const raw = 'HTTP 403 {"code":"110","token":"pt-example-secret","personal_token":"drt-example-secret","email":"account-a@example.com","uid":"uid-example","jwt":"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhIn0.sig-example"}'
    const safe = safeMessage(new Error(raw))
    expect(safe).not.toMatch(/pt-example-secret|drt-example-secret|account-a@example\.com|uid-example|eyJhbGciOiJIUzI1NiJ9/)
    expect(safe).toContain('HTTP 403')
    expect(safe).toContain('110')
    expect(safeMessage('plain diagnostic')).toBe('plain diagnostic')
    expect(safeMessage(new Error('personal_token=pt-example-secret token=abc123')).match(/pt-example-secret|abc123/)).toBeNull()
  })
})

describe('displayPath', () => {
  it('shortens paths under the user home to ~ and leaves other paths intact', () => {
    const home = join(tmpdir(), 'qoder-display-home')
    expect(displayPath(home, home)).toBe('~')
    expect(displayPath(join(home, '.dsh', '.qoder-accounts.cn.json'), home))
      .toBe(`~${sep}.dsh${sep}.qoder-accounts.cn.json`)
    const outside = join(tmpdir(), 'qoder-display-outside')
    expect(displayPath(outside, home)).toBe(outside)
  })

  it('shortens a DSH_HOME outside the user home when no explicit home is passed', () => {
    const previous = process.env.DSH_HOME
    const dshHome = join(tmpdir(), 'qoder-display-dsh-home')
    process.env.DSH_HOME = dshHome
    try {
      const shown = displayPath(join(dshHome, '.qoder-accounts.cn.json'))
      expect(shown.startsWith('~')).toBe(true)
      expect(shown.endsWith(`.qoder-accounts.cn.json`)).toBe(true)
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    }
  })
})

describe('status diagnostics', () => {
  it('records a usage read that returns no data as creditsError and marks the report not ok', async () => {
    const client = {
      fetchModels: async () => [{ key: 'm1' }],
      fetchUsage: async () => undefined,
    } as never
    const report = await withEnv({ [QODER_PAT_ENV_VARS.cn]: 'pt-example-live' }, () =>
      collectStatus(['cn'], () => client))
    expect(report.credentialScope).toBe('cli-env-vault')
    expect(report.ok).toBe(false)
    const entry = report.entries[0]!
    expect(entry.patSource).toBe('env')
    expect(entry.models).toBe(1)
    expect(entry.error).toBeUndefined()
    expect(entry.creditsError).toContain('no data')
    const text = formatStatusReport(report)
    expect(text).toContain('Credential scope:')
    expect(text).toContain('settings-page PATs are not visible to this CLI')
    expect(text).toContain('credits: FAILED')
    expect(text).toContain('Status: FAILED')
  })

  it('records a thrown usage read with its upstream category instead of swallowing it', async () => {
    const client = {
      fetchModels: async () => [],
      fetchUsage: async () => {
        throw new QoderUpstreamError('auth', 'refused test token', 401)
      },
    } as never
    const report = await withEnv({ [QODER_PAT_ENV_VARS.cn]: 'pt-example-live' }, () =>
      collectStatus(['cn'], () => client))
    expect(report.ok).toBe(false)
    expect(report.entries[0]!.error).toBeUndefined()
    expect(report.entries[0]!.creditsError).toContain('auth (HTTP 401)')
  })

  it('stays healthy when the model list and credits both read successfully', async () => {
    const client = {
      fetchModels: async () => [{ key: 'm1' }],
      fetchUsage: async () => ({ userQuota: { total: 5, used: 2 } }),
    } as never
    const report = await withEnv({ [QODER_PAT_ENV_VARS.cn]: 'pt-example-live' }, () =>
      collectStatus(['cn'], () => client))
    expect(report.ok).toBe(true)
    expect(report.entries[0]!.creditsTotal).toBe(3)
    expect(report.entries[0]!.creditsError).toBeUndefined()
  })

  it('explains that only env/vault are visible when the CLI sees no PAT at all', async () => {
    const report = await withEnv(withoutPatEnv(), () =>
      collectStatus(['cn'], () => {
        throw new Error('the client must not be created when no CLI-visible PAT exists')
      }))
    expect(report.ok).toBe(false)
    expect(report.entries).toHaveLength(1)
    expect(report.entries[0]!.patSource).toBe('none')
    const text = formatStatusReport(report)
    expect(text).toContain('No CLI-visible PAT (env or vault)')
    expect(text).toContain('settings-page PAT is managed inside the host')
  })
})

describe('doctor diagnostics', () => {
  it('shows CLI-visible PAT source and device-risk readiness without exposing a real path', async () => {
    const report = await withEnv({ [QODER_PAT_ENV_VARS.global]: 'pt-example-live' }, () =>
      collectDoctorReport(['global'], { probeDeviceRisk: async () => undefined }))
    expect(report.credentialScope).toBe('cli-env-vault')
    expect(report.ok).toBe(false)
    expect(report.issues).toContain('device-risk-missing:global')
    expect(report.entries[0]!.patSource).toBe('env')
    expect(report.entries[0]!.deviceRisk).toEqual({ required: true, component: 'missing' })
    const text = formatDoctorReport(report)
    expect(text).toContain('CLI-visible PAT: env')
    expect(text).toContain('device risk: MISSING')
    expect(text).toContain('Doctor health: FAILED')
    // vitest isolates homedir and DSH_HOME to the same temp directory.
    expect(text).toContain('~')
  })

  it('stays healthy when a required device-risk component is present', async () => {
    const report = await withEnv({ [QODER_PAT_ENV_VARS.global]: 'pt-example-live' }, () =>
      collectDoctorReport(['global'], { probeDeviceRisk: async () => '/example/umid/runtime-info' }))
    expect(report.ok).toBe(true)
    expect(report.issues).toEqual([])
    expect(report.entries[0]!.deviceRisk).toEqual({ required: true, component: 'present' })
  })
})

describe('doctor/status CLI exit codes (temp DSH_HOME only, no network)', () => {
  it('doctor exits 1 when there is no CLI-visible PAT and says why in JSON', async () => {
    const root = await makeTempRoot()
    const home = join(root, 'home')
    await mkdir(home, { recursive: true })
    const result = runCli(['doctor', '--json', '--region', 'cn'], home, withoutPatEnv())
    expect(result.status, result.stderr).toBe(1)
    const report = JSON.parse(result.stdout) as {
      ok: boolean
      credentialScope: string
      issues: string[]
      entries: Array<{ region: string, patSource: string }>
    }
    expect(report.credentialScope).toBe('cli-env-vault')
    expect(report.ok).toBe(false)
    expect(report.issues).toContain('no-cli-visible-pat')
    expect(report.entries.map(entry => entry.region)).toEqual(['cn'])
    expect(report.entries[0]!.patSource).toBe('none')
  })

  it('doctor exits 0 for a configured CN region with no stale heartbeat', async () => {
    const root = await makeTempRoot()
    const home = join(root, 'home')
    await mkdir(home, { recursive: true })
    const result = runCli(
      ['doctor', '--json', '--region', 'cn'],
      home,
      { ...withoutPatEnv(), [QODER_PAT_ENV_VARS.cn]: 'pt-example-live' },
    )
    expect(result.status, `stdout=${result.stdout}\nstderr=${result.stderr}`).toBe(0)
    const report = JSON.parse(result.stdout) as { ok: boolean, issues: string[] }
    expect(report.ok).toBe(true)
    expect(report.issues).toEqual([])
  })

  it('doctor exits 1 with the specific issue when the recorded heartbeat is stale', async () => {
    const root = await makeTempRoot()
    const home = join(root, 'home')
    await mkdir(home, { recursive: true })
    await writeFile(join(home, '.qoder-host-heartbeat.json'), JSON.stringify({
      version: 1,
      package: 'dsh-connect-qoder',
      pluginVersion: '1.29.1',
      registeredAt: Date.now(),
      pid: 0,
    }))
    const result = runCli(
      ['doctor', '--json', '--region', 'cn'],
      home,
      { ...withoutPatEnv(), [QODER_PAT_ENV_VARS.cn]: 'pt-example-live' },
    )
    expect(result.status, result.stderr).toBe(1)
    const report = JSON.parse(result.stdout) as { ok: boolean, issues: string[] }
    expect(report.ok).toBe(false)
    expect(report.issues).toContain('heartbeat-stale')
  })

  it('status exits 1 when no selected region has a CLI-visible PAT', async () => {
    const root = await makeTempRoot()
    const home = join(root, 'home')
    await mkdir(home, { recursive: true })
    const result = runCli(['status', '--json', '--region', 'cn'], home, withoutPatEnv())
    expect(result.status, result.stderr).toBe(1)
    const report = JSON.parse(result.stdout) as {
      ok: boolean
      credentialScope: string
      entries: Array<{ patSource: string }>
    }
    expect(report.credentialScope).toBe('cli-env-vault')
    expect(report.ok).toBe(false)
    expect(report.entries[0]!.patSource).toBe('none')
  })
})

describe('logout integration (temp DSH_HOME only)', () => {
  it('clears only cn for --region=cn', async () => {
    const root = await makeTempRoot()
    const home = join(root, 'home')
    const paths = await seedDataFiles(home)
    const result = runCli(['logout', '--region=cn', '--json'], home)
    expect(result.status, result.stderr).toBe(0)
    const parsed = JSON.parse(result.stdout) as { cleared: string[], absent: string[], failed: unknown[] }
    expect(parsed.failed).toEqual([])
    expect(parsed.cleared).toHaveLength(2)
    expect(await exists(paths[0]!)).toBe(false)
    expect(await exists(paths[1]!)).toBe(false)
    expect(await exists(paths[2]!)).toBe(true)
    expect(await exists(paths[3]!)).toBe(true)
  })

  it('clears both regions when --region is absent and warns on stderr', async () => {
    const root = await makeTempRoot()
    const home = join(root, 'home')
    const paths = await seedDataFiles(home)
    const result = runCli(['logout', '--json'], home)
    expect(result.status, result.stderr).toBe(0)
    const parsed = JSON.parse(result.stdout) as { cleared: string[], absent: string[], failed: unknown[] }
    expect(parsed.cleared).toHaveLength(4)
    expect(parsed.failed).toEqual([])
    expect(result.stderr).toContain('clearing ALL regions')
    for (const path of paths) expect(await exists(path)).toBe(false)
  })

  it('rejects invalid CLI args before touching files (exit 2)', async () => {
    for (const args of [
      ['logout', '--region=bad', '--json'],
      ['logout', '--regin', 'cn'],
      ['logout', 'cn'],
      ['logout', '--region', 'cn', 'extra'],
    ]) {
      const root = await makeTempRoot()
      const home = join(root, 'home')
      const paths = await seedDataFiles(home)
      const result = runCli(args, home)
      expect(result.status, `${args.join(' ')}: ${result.stderr}`).toBe(2)
      for (const path of paths) expect(await exists(path), `${args.join(' ')} deleted ${path}`).toBe(true)
    }
  })

  it('reports absent (not failed) when DSH_HOME directory does not exist', async () => {
    const root = await makeTempRoot()
    const home = join(root, 'missing-home')
    const result = runCli(['logout', '--region', 'cn', '--json'], home)
    expect(result.status, result.stderr).toBe(0)
    const parsed = JSON.parse(result.stdout) as { cleared: string[], absent: string[], failed: unknown[] }
    expect(parsed.cleared).toEqual([])
    expect(parsed.failed).toEqual([])
    expect(parsed.absent).toHaveLength(2)
    expect(await exists(home)).toBe(false)
  })

  it('exits 1 with failed entries when a real delete fails', async () => {
    const root = await makeTempRoot()
    const home = join(root, 'home')
    await mkdir(home, { recursive: true })
    // A directory where the accounts file should be: stat succeeds but rm fails (EISDIR/EPERM on Windows).
    await mkdir(join(home, '.qoder-accounts.cn.json'))
    const result = runCli(['logout', '--region', 'cn', '--json'], home)
    expect(result.status, result.stderr).toBe(1)
    const parsed = JSON.parse(result.stdout) as { cleared: string[], absent: string[], failed: Array<{ path: string, error: string }> }
    expect(parsed.failed).toHaveLength(1)
    expect(parsed.failed[0]!.path).toContain('.qoder-accounts.cn.json')
    expect(parsed.failed[0]!.error.length).toBeGreaterThan(0)
  })
})
