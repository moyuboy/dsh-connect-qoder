/**
 * 诊断脱敏的客户端规则：与宿主 `redactSensitiveText` 的强规则保持同一份
 * 结果，再加上账号名打码、已知账号名与本机主目录路径的处理。
 */
import { describe, expect, it } from 'vitest'
import { maskAccountName, redactDiagnosticText } from '../src/client/diagnostics.ts'
import { redactSensitiveText } from '../src/upstream.ts'

describe('诊断文案脱敏', () => {
  it('账号名只留首字符 + 固定省略号（Unicode 按码点取首字）', () => {
    expect(maskAccountName('Alpha')).toBe('A…')
    expect(maskAccountName('Alpha')).not.toContain('lpha')
    expect(maskAccountName('  acct-demo  ')).toBe('a…')
    expect(maskAccountName('张三的账号')).toBe('张…')
    expect(maskAccountName('😀smile')).toBe('😀…')
    expect(maskAccountName('')).toBe('')
    expect(maskAccountName('   ')).toBe('')
  })

  it('与宿主强 redactor 对同一输入得到同一结果（不是弱化版）', () => {
    const samples = [
      'Authorization: Bearer abc.DEF-123_456~789',
      '{"access_token":"secret-value","accountName":"Alpha","email":"a@example.com"}',
      'token=abc123&code=110&subCode=RESOURCE_LIMIT',
      'headers={"Authorization":"Bearer zzz","personal_token":"xyz"}',
      'pt-abcdef123456 drt-refresh-token jt-job-token',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature',
      'contact someone@example.com or blank@example.org',
      'HTTP 503 upstream is kaput',
    ]
    for (const sample of samples) {
      expect(redactDiagnosticText(sample), sample).toBe(redactSensitiveText(sample))
    }
  })

  it('替换已知账号名，并隐藏 Windows / macOS / Linux 主目录中的用户名', () => {
    expect(redactDiagnosticText('login failed for Alpha', ['Alpha'])).toBe('login failed for A…')
    // Build fake home paths at runtime so this fixture never embeds a real-looking absolute path in source.
    const winPath = ['C:', 'Users', 'alice', 'Qoder', 'runtime-info.exe'].join('\\')
    const macPath = ['', 'Users', 'alice', 'Library', 'Application Support', 'Qoder', 'umid'].join('/')
    const linuxPath = ['', 'home', 'alice', '.config', 'qoder'].join('/')
    const win = redactDiagnosticText(`spawn ${winPath} failed`)
    expect(win).not.toContain('alice')
    expect(win).toContain('~\\Qoder\\runtime-info.exe')
    const mac = redactDiagnosticText(`open ${macPath} failed`)
    expect(mac).not.toContain('alice')
    expect(mac).toContain('~/Library/Application Support/Qoder/umid')
    const linux = redactDiagnosticText(`at ${linuxPath}: permission denied`)
    expect(linux).not.toContain('alice')
    expect(linux).toContain('~/.config/qoder')
  })

  it('不误伤业务码等诊断事实', () => {
    const text = redactDiagnosticText('HTTP 403 code=10605 subCode=RESOURCE_LIMIT retryAfterSeconds=30')
    expect(text).toBe('HTTP 403 code=10605 subCode=RESOURCE_LIMIT retryAfterSeconds=30')
  })
})
