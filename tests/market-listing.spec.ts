import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = new URL('../', import.meta.url)
const read = (name: string): string => readFileSync(fileURLToPath(new URL(name, repoRoot)), 'utf8')
const exists = (name: string): boolean => existsSync(fileURLToPath(new URL(name, repoRoot)))
const HAN = /\p{Script=Han}/u

describe('plugin market readiness', () => {
  it('uses the plain English plugin name in package metadata and both locale titles', () => {
    const pkg = JSON.parse(read('package.json')) as { displayName?: string }
    expect(pkg.displayName).toBe('DSH Connect Qoder')
    expect(pkg.displayName).not.toMatch(HAN)
    for (const file of ['locale/en.json', 'locale/zh.json']) {
      const title = (JSON.parse(read(file)) as { meta?: { title?: string } }).meta?.title
      expect(title, file).toBe('DSH Connect Qoder')
      expect(title, file).not.toMatch(HAN)
    }
  })

  it('declares the installable dsh.bundle manifest required by awesome-dsh-plugin', () => {
    const pkg = JSON.parse(read('package.json')) as {
      name: string
      repository?: { url?: string }
      dsh?: { bundle?: { patch?: string } }
    }
    expect(pkg.name).toBe('@moyuboy2026/dsh-connect-qoder')
    expect(pkg.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(pkg.repository?.url?.replace(/^git\+/, '').replace(/\.git$/, ''))
      .toBe('https://github.com/moyuboy/dsh-connect-qoder')
    const patch = read('cordis.patch.yml')
    expect(patch).toContain('- id: dsh-connect-qoder')
    expect(patch).toContain(`name: '${pkg.name}'`)
  })

  it('ships an accurate submission entry for moyuboy/dsh-connect-qoder', () => {
    const path = 'awesome-dsh-plugin-submission/moyuboy__dsh-connect-qoder.yml'
    expect(exists(path)).toBe(true)
    const entry = read(path)
    expect(entry).toContain('url: https://github.com/moyuboy/dsh-connect-qoder')
    expect(entry).toContain('name: moyuboy/dsh-connect-qoder')
    expect(entry).toContain('category: model')
    expect(entry).toContain('icon: https://raw.githubusercontent.com/moyuboy/dsh-connect-qoder/main/icons/dsh-connect-qoder-128.png')
    expect(entry).not.toMatch(/^\s*#/mu)
    expect(entry).not.toContain('npm:')
    expect([...entry.matchAll(/^([a-z]+):/gmu)].map(match => match[1]))
      .toEqual(['url', 'name', 'category', 'icon', 'description'])

    const en = /^  en: (.+)$/mu.exec(entry)?.[1]
    const zh = /^  zh: (.+)$/mu.exec(entry)?.[1]
    expect(en, 'description.en').toBeDefined()
    expect(zh, 'description.zh').toBeDefined()
    expect(en!.endsWith('.')).toBe(true)
    expect(zh!.endsWith('。')).toBe(true)
    expect(entry).not.toContain(':  ')
  })

  it('has valid GitHub-hosted raster icon and existing screenshot declarations', () => {
    const icon = 'icons/dsh-connect-qoder-128.png'
    expect(exists(icon)).toBe(true)
    const bytes = readFileSync(fileURLToPath(new URL(icon, repoRoot)))
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(bytes.readUInt32BE(16)).toBe(128)
    expect(bytes.readUInt32BE(20)).toBe(128)
    const chunks: string[] = []
    for (let offset = 8; offset + 8 <= bytes.length;) {
      const length = bytes.readUInt32BE(offset)
      const type = bytes.subarray(offset + 4, offset + 8).toString('ascii')
      chunks.push(type)
      if (type === 'IEND') break
      offset += length + 12
    }
    expect(chunks[0]).toBe('IHDR')
    expect(chunks).toContain('IDAT')
    expect(chunks.at(-1)).toBe('IEND')
    expect(read('awesome-dsh-plugin-submission/moyuboy__dsh-connect-qoder.yml'))
      .toContain('https://raw.githubusercontent.com/moyuboy/dsh-connect-qoder/main/icons/dsh-connect-qoder-128.png')

    const screenshots = JSON.parse(read('screenshots.json')) as unknown
    const paths = Array.isArray(screenshots)
      ? screenshots
      : (screenshots as { screenshots?: unknown }).screenshots
    expect(Array.isArray(paths)).toBe(true)
    expect((paths as string[]).length).toBeGreaterThanOrEqual(1)
    expect((paths as string[]).length).toBeLessThanOrEqual(8)
    for (const path of paths as string[]) {
      expect(path.startsWith('/')).toBe(false)
      expect(path.includes('..')).toBe(false)
      expect(exists(path), path).toBe(true)
    }
  })

  it('points the bilingual READMEs at this fork submission and removes the upstream draft', () => {
    expect(exists('awesome-dsh-plugin-submission/dingminhua__dsh-connect-qoder.yml')).toBe(false)
    for (const file of ['README.md', 'README.en.md']) {
      const doc = read(file)
      expect(doc, file).toContain('awesome-dsh-plugin-submission/moyuboy__dsh-connect-qoder.yml')
      expect(doc, file).not.toContain('awesome-dsh-plugin-submission/dingminhua__dsh-connect-qoder.yml')
    }
  })
})
