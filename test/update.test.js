import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  Config,
  classifyInstallKind,
  compareVersions,
  createStatusReader,
  findPackageRoot,
  normalizeOptions,
  packumentUrl,
  parsePackument,
  parseVersion,
  requestStatus,
  resolveInstallation,
  upgradeCommand,
} from '../index.js'

const REGISTRY = 'https://registry.npmjs.org'
const INSTALLATION = {
  version: '0.2.2-rc.5',
  installDir: '/usr/local/lib/node_modules/@deepseek-ai/dsh',
  installKind: 'npm',
  resolvedVia: 'process.argv[1]',
}

function temporaryDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-npm-update-notifier-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function writeManifest(directory, manifest) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'package.json'), JSON.stringify(manifest, null, 2))
}

function options(overrides = {}) {
  return {
    packageName: '@deepseek-ai/dsh',
    registryUrl: REGISTRY,
    checkIntervalMinutes: 60,
    timeoutMs: 10_000,
    notifyTag: 'latest',
    ...overrides,
  }
}

function fakePackument({ latest = '0.2.2-rc.5', tags = {}, versions, publishedAt = '2026-11-20T09:00:00.000Z' } = {}) {
  const distTags = { latest, ...tags }
  const allVersions = versions ?? Object.fromEntries(
    [...new Set([latest, ...Object.values(distTags)])].map((version) => [version, {}]),
  )
  const time = { created: '2026-11-01T00:00:00.000Z', modified: '2026-11-20T09:00:00.000Z' }
  for (const version of new Set([...Object.keys(allVersions), ...Object.values(distTags)])) time[version] = publishedAt
  return { 'dist-tags': distTags, time, versions: allVersions }
}

test('Config exposes a volatile notifyTag with latest as its default', () => {
  assert.equal(Config({}).notifyTag.get(), 'latest')
  assert.equal(Config({ notifyTag: 'alpha' }).notifyTag.get(), 'alpha')
  assert.equal(normalizeOptions(Config({ notifyTag: 'alpha' })).notifyTag, 'alpha')
  assert.throws(() => Config({ notifyTag: 42 }), /notifyTag/)
})

test('parseVersion accepts release and prerelease versions', () => {
  assert.deepEqual(parseVersion('0.2.2'), { major: 0, minor: 2, patch: 2, prerelease: [] })
  assert.deepEqual(parseVersion('v1.0.0-rc.5'), { major: 1, minor: 0, patch: 0, prerelease: ['rc', '5'] })
  assert.deepEqual(parseVersion('1.0.0+build.7'), { major: 1, minor: 0, patch: 0, prerelease: [] })
  assert.equal(parseVersion('not-a-version'), undefined)
  assert.equal(parseVersion(undefined), undefined)
})

test('compareVersions follows semver ordering', () => {
  assert.equal(compareVersions('0.2.2-rc.5', '0.2.2-rc.5'), 0)
  assert.equal(compareVersions('0.2.2-rc.5', '0.2.2-rc.6'), -1)
  assert.equal(compareVersions('0.2.2-rc.10', '0.2.2-rc.9'), 1)
  assert.equal(compareVersions('0.2.2', '0.2.2-rc.5'), 1)
  assert.equal(compareVersions('0.2.2-rc.5', '0.2.2'), -1)
  assert.equal(compareVersions('0.3.0', '0.2.9'), 1)
  assert.equal(compareVersions('0.2.2-alpha.1', '0.2.2-beta.1'), -1)
  assert.equal(compareVersions('1.0.0+build.1', '1.0.0+build.2'), 0)
  assert.equal(compareVersions('nope', '1.0.0'), undefined)
})

test('packumentUrl encodes scoped names without escaping the scope marker', () => {
  assert.equal(packumentUrl('https://registry.npmjs.org', '@deepseek-ai/dsh'), 'https://registry.npmjs.org/@deepseek-ai%2Fdsh')
  assert.equal(packumentUrl('https://registry.example.test/npm/', 'plain-package'), 'https://registry.example.test/npm/plain-package')
})

test('normalizeOptions fills defaults and clamps bad values', () => {
  assert.deepEqual(normalizeOptions(undefined), {
    packageName: '@deepseek-ai/dsh',
    registryUrl: 'https://registry.npmjs.org',
    checkIntervalMinutes: 60,
    timeoutMs: 10_000,
    notifyTag: 'latest',
  })
  const tuned = normalizeOptions({
    checkIntervalMinutes: 5,
    timeoutMs: 500,
    registryUrl: 'https://mirror.test/npm/',
    packageName: '@scope/pkg',
    notifyTag: ' alpha ',
  })
  assert.equal(tuned.checkIntervalMinutes, 5)
  assert.equal(tuned.timeoutMs, 1_000)
  assert.equal(tuned.registryUrl, 'https://mirror.test/npm')
  assert.equal(tuned.packageName, '@scope/pkg')
  assert.equal(tuned.notifyTag, 'alpha')
  assert.equal(normalizeOptions({ checkIntervalMinutes: -10 }).checkIntervalMinutes, 0)
  assert.equal(normalizeOptions({ registryUrl: 'not a url' }).registryUrl, 'https://registry.npmjs.org')
  assert.equal(normalizeOptions({ timeoutMs: 10 * 60_000 }).timeoutMs, 60_000)
  assert.equal(normalizeOptions({ notifyTag: '   ' }).notifyTag, 'latest')
  assert.equal(normalizeOptions({ notifyTag: 'bad tag' }).notifyTag, 'latest')
  assert.equal(normalizeOptions({ notifyTag: 42 }).notifyTag, 'latest')
})

test('classifyInstallKind reads global install layouts', () => {
  assert.equal(classifyInstallKind('/usr/local/lib/node_modules/@deepseek-ai/dsh'), 'npm')
  assert.equal(classifyInstallKind('/home/me/.local/share/pnpm/global/5/node_modules/@deepseek-ai/dsh'), 'pnpm')
  assert.equal(classifyInstallKind('/home/me/.local/share/pnpm/global/5/.pnpm/@deepseek-ai+dsh@0.2.2/node_modules/@deepseek-ai/dsh'), 'pnpm')
  assert.equal(classifyInstallKind('/home/me/.config/yarn/global/node_modules/@deepseek-ai/dsh'), 'yarn')
  assert.equal(classifyInstallKind('/home/me/projects/deepseek-harness/apps/cli'), 'unknown')
})

test('upgradeCommand matches the detected package manager and selected tag', () => {
  assert.equal(upgradeCommand('npm'), 'npm install -g @deepseek-ai/dsh@latest')
  assert.equal(upgradeCommand('pnpm'), 'pnpm add -g @deepseek-ai/dsh@latest')
  assert.equal(upgradeCommand('yarn'), 'yarn global add @deepseek-ai/dsh@latest')
  assert.equal(upgradeCommand('unknown'), 'npm install -g @deepseek-ai/dsh@latest')
  assert.equal(upgradeCommand('npm', '@deepseek-ai/dsh', 'alpha'), 'npm install -g @deepseek-ai/dsh@alpha')
  assert.equal(upgradeCommand('pnpm', '@deepseek-ai/dsh', 'alpha'), 'pnpm add -g @deepseek-ai/dsh@alpha')
})

test('findPackageRoot walks up from a nested file', (t) => {
  const root = temporaryDirectory(t)
  const packageDirectory = join(root, 'prefix', 'lib', 'node_modules', '@deepseek-ai', 'dsh')
  writeManifest(packageDirectory, { name: '@deepseek-ai/dsh', version: '0.2.2-rc.5' })
  const found = findPackageRoot(join(packageDirectory, 'lib', 'bin.js'), '@deepseek-ai/dsh')
  assert.equal(found?.directory, packageDirectory)
  assert.equal(found?.version, '0.2.2-rc.5')
  assert.equal(findPackageRoot(join(root, 'somewhere', 'else.js'), '@deepseek-ai/dsh'), undefined)
})

test('resolveInstallation falls back to DSH_INSTALL_DIR', (t) => {
  const root = temporaryDirectory(t)
  const packageDirectory = join(root, 'lib', 'node_modules', '@deepseek-ai', 'dsh')
  writeManifest(packageDirectory, { name: '@deepseek-ai/dsh', version: '1.2.3' })

  const installation = resolveInstallation('@deepseek-ai/dsh', {
    argv: ['/usr/bin/node', join(root, 'missing-bin.js')],
    env: { DSH_INSTALL_DIR: packageDirectory },
  })
  assert.equal(installation.version, '1.2.3')
  assert.equal(installation.installKind, 'npm')
  assert.equal(installation.resolvedVia, 'DSH_INSTALL_DIR')

  const missing = resolveInstallation('@deepseek-ai/dsh', {
    argv: ['/usr/bin/node', join(root, 'missing-bin.js')],
    env: {},
  })
  assert.match(missing.error, /Could not find @deepseek-ai\/dsh/)
})

test('parsePackument extracts publication facts and every valid tag', () => {
  const packument = fakePackument({
    latest: '0.2.2-rc.6',
    tags: { next: '0.2.2-rc.6', alpha: '0.2.3-alpha.3' },
    versions: { '0.2.2-rc.5': {}, '0.2.2-rc.6': {}, '0.2.3-alpha.3': {} },
  })
  const parsed = parsePackument(packument, '0.2.2-rc.5')
  assert.deepEqual(parsed.latest, { version: '0.2.2-rc.6', publishedAt: '2026-11-20T09:00:00.000Z' })
  assert.deepEqual(parsed.notify, {
    requested: 'latest',
    available: true,
    tag: 'latest',
    version: '0.2.2-rc.6',
    publishedAt: '2026-11-20T09:00:00.000Z',
  })
  assert.deepEqual(parsed.availableTags.map((tag) => tag.tag), ['latest', 'alpha', 'next'])
  assert.equal(parsed.installedPublished, true)
  assert.deepEqual(parsed.installedTags, [])
  assert.equal(parsed.installedPublishedAt, '2026-11-20T09:00:00.000Z')

  const alpha = parsePackument(packument, '0.2.3-alpha.3', 'alpha')
  assert.deepEqual(alpha.notify, {
    requested: 'alpha',
    available: true,
    tag: 'alpha',
    version: '0.2.3-alpha.3',
    publishedAt: '2026-11-20T09:00:00.000Z',
  })
  assert.deepEqual(alpha.installedTags, ['alpha'])
})

test('parsePackument reports unknown or false publication instead of guessing', () => {
  const noVersions = parsePackument(
    { 'dist-tags': { latest: '1.0.0' }, time: { '1.0.0': '2026-11-20T09:00:00.000Z' } },
    '0.9.0',
  )
  assert.equal(noVersions.installedPublished, undefined)
  assert.equal(noVersions.installedPublishedAt, undefined)

  const absent = parsePackument(
    fakePackument({ latest: '1.0.0', versions: { '1.0.0': {} } }),
    '0.9.0',
  )
  assert.equal(absent.installedPublished, false)
  assert.equal(absent.installedPublishedAt, undefined)
})

test('parsePackument reports an unavailable selected tag', () => {
  const packument = fakePackument({
    latest: '0.2.2-rc.5',
    tags: { alpha: '0.2.3-alpha.3' },
    versions: { '0.2.2-rc.5': {}, '0.2.3-alpha.3': {} },
  })
  const beta = parsePackument(packument, '0.2.2-rc.5', 'beta')
  assert.deepEqual(beta.notify, {
    requested: 'beta',
    available: false,
    reason: 'missing',
    error: 'registry response has no "beta" dist-tag',
  })
  assert.deepEqual(beta.availableTags.map((tag) => tag.tag), ['latest', 'alpha'])

  const unpublished = parsePackument(
    fakePackument({ latest: '0.2.2-rc.5', tags: { alpha: '0.2.3-alpha.3' }, versions: { '0.2.2-rc.5': {} } }),
    '0.2.2-rc.5',
    'alpha',
  )
  assert.equal(unpublished.notify.available, false)
  assert.equal(unpublished.notify.reason, 'unpublished')
  assert.match(unpublished.notify.error, /not published/)
})

test('parsePackument rejects malformed latest metadata', () => {
  assert.throws(() => parsePackument({ 'dist-tags': {}, versions: {} }, '0.2.2'), /latest/)
  assert.throws(() => parsePackument({ 'dist-tags': { latest: 'wat' }, versions: {} }, '0.2.2'), /valid version/)
})

test('requestStatus reports an available update and its command', async () => {
  const calls = []
  const status = await requestStatus({
    options: options(),
    installation: INSTALLATION,
    now: () => Date.parse('2026-11-20T16:00:00.000Z'),
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return {
        ok: true,
        status: 200,
        json: async () => fakePackument({
          latest: '0.2.2-rc.6',
          versions: { '0.2.2-rc.5': {}, '0.2.2-rc.6': {} },
        }),
      }
    },
  })
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /^https:\/\/registry\.npmjs\.org\/@deepseek-ai%2Fdsh$/)
  assert.equal(status.checkedAt, '2026-11-20T16:00:00.000Z')
  assert.equal(status.relation, 'behind')
  assert.equal(status.updateAvailable, true)
  assert.equal(status.upgradeCommand, 'npm install -g @deepseek-ai/dsh@latest')
  assert.equal(status.latest.version, '0.2.2-rc.6')
  assert.equal(status.notify.requested, 'latest')
  assert.equal(status.notify.tag, 'latest')
  assert.equal(status.notify.version, '0.2.2-rc.6')
  assert.equal(status.installed.version, '0.2.2-rc.5')
  assert.equal(status.installed.published, true)
  assert.deepEqual(status.installed.distTags, [])
  assert.equal(status.error, null)
})

test('requestStatus reports same and unpublished-ahead installations without an update', async () => {
  const same = await requestStatus({
    options: options(),
    installation: { ...INSTALLATION, version: '0.2.2-rc.6' },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => fakePackument({ latest: '0.2.2-rc.6' }) }),
  })
  assert.equal(same.relation, 'current')
  assert.equal(same.updateAvailable, false)
  assert.equal(same.upgradeCommand, undefined)
  assert.equal(same.installed.published, true)

  const ahead = await requestStatus({
    options: options(),
    installation: { ...INSTALLATION, version: '0.3.0' },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => fakePackument({ latest: '0.2.2-rc.5' }) }),
  })
  assert.equal(ahead.relation, 'ahead')
  assert.equal(ahead.updateAvailable, false)
  assert.equal(ahead.installed.published, false)
})

test('requestStatus treats a published alpha as ahead, not as a local build', async () => {
  const packument = fakePackument({
    latest: '0.2.2-rc.5',
    tags: { alpha: '0.2.3-alpha.3' },
    versions: { '0.2.2-rc.5': {}, '0.2.3-alpha.3': {} },
  })
  const status = await requestStatus({
    options: options({ notifyTag: 'latest' }),
    installation: { ...INSTALLATION, version: '0.2.3-alpha.3' },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => packument }),
  })
  assert.equal(status.relation, 'ahead')
  assert.equal(status.updateAvailable, false)
  assert.equal(status.upgradeCommand, undefined)
  assert.equal(status.installed.published, true)
  assert.deepEqual(status.installed.distTags, ['alpha'])
  assert.equal(status.installed.publishedAt, '2026-11-20T09:00:00.000Z')
})

test('requestStatus follows the selected notification tag', async () => {
  const packument = fakePackument({
    latest: '0.2.2-rc.5',
    tags: { alpha: '0.2.3-alpha.4' },
    versions: { '0.2.2-rc.5': {}, '0.2.3-alpha.3': {}, '0.2.3-alpha.4': {} },
  })
  const behind = await requestStatus({
    options: options({ notifyTag: 'alpha' }),
    installation: { ...INSTALLATION, version: '0.2.3-alpha.3' },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => packument }),
  })
  assert.equal(behind.relation, 'behind')
  assert.equal(behind.updateAvailable, true)
  assert.equal(behind.notify.tag, 'alpha')
  assert.equal(behind.notify.version, '0.2.3-alpha.4')
  assert.equal(behind.upgradeCommand, 'npm install -g @deepseek-ai/dsh@alpha')

  const current = await requestStatus({
    options: options({ notifyTag: 'alpha' }),
    installation: { ...INSTALLATION, version: '0.2.3-alpha.4' },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => packument }),
  })
  assert.equal(current.relation, 'current')
  assert.equal(current.updateAvailable, false)
  assert.equal(current.upgradeCommand, undefined)

  const newerPackument = fakePackument({
    latest: '0.2.2-rc.5',
    tags: { alpha: '0.2.3-alpha.4' },
    versions: { '0.2.2-rc.5': {}, '0.2.3-alpha.4': {}, '0.2.3-alpha.5': {} },
  })
  const newer = await requestStatus({
    options: options({ notifyTag: 'alpha' }),
    installation: { ...INSTALLATION, version: '0.2.3-alpha.5' },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => newerPackument }),
  })
  assert.equal(newer.relation, 'ahead')
  assert.equal(newer.updateAvailable, false)
  assert.equal(newer.upgradeCommand, undefined)
})

test('requestStatus does not fall back when the selected tag is unavailable', async () => {
  const packument = fakePackument({
    latest: '0.2.2-rc.5',
    tags: { alpha: '0.2.3-alpha.3' },
    versions: { '0.2.2-rc.5': {}, '0.2.3-alpha.3': {} },
  })
  const status = await requestStatus({
    options: options({ notifyTag: 'beta' }),
    installation: { ...INSTALLATION, version: '0.2.2-rc.5' },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => packument }),
  })
  assert.equal(status.error, null)
  assert.equal(status.relation, 'unknown')
  assert.equal(status.updateAvailable, false)
  assert.equal(status.upgradeCommand, undefined)
  assert.equal(status.notify.requested, 'beta')
  assert.equal(status.notify.available, false)
  assert.equal(status.notify.reason, 'missing')
  assert.match(status.notify.error, /beta/)
  assert.equal(status.latest.version, '0.2.2-rc.5')
  assert.deepEqual(status.availableTags.map((tag) => tag.tag), ['latest', 'alpha'])
})

test('requestStatus withholds the command for an unknown install layout', async () => {
  const status = await requestStatus({
    options: options(),
    installation: { version: '0.2.2-rc.5', installDir: '/opt/custom/dsh', installKind: 'unknown', resolvedVia: 'process.argv[1]' },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => fakePackument({ latest: '0.2.2-rc.6' }) }),
  })
  assert.equal(status.updateAvailable, true)
  assert.equal(status.upgradeCommand, undefined)
})

test('requestStatus suggests the matching command for pnpm installs', async () => {
  const status = await requestStatus({
    options: options(),
    installation: { version: '0.2.2-rc.5', installDir: '/home/me/.local/share/pnpm/global/5/node_modules/@deepseek-ai/dsh', installKind: 'pnpm', resolvedVia: 'process.argv[1]' },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => fakePackument({ latest: '0.2.2-rc.6' }) }),
  })
  assert.equal(status.upgradeCommand, 'pnpm add -g @deepseek-ai/dsh@latest')
})

test('requestStatus keeps install information when the registry fails', async () => {
  const status = await requestStatus({
    options: options(),
    installation: INSTALLATION,
    fetchImpl: async () => {
      throw new Error('getaddrinfo ENOTFOUND registry.npmjs.org')
    },
  })
  assert.equal(status.installed.version, '0.2.2-rc.5')
  assert.equal(status.installed.published, undefined)
  assert.deepEqual(status.installed.distTags, [])
  assert.match(status.error, /ENOTFOUND/)
  assert.equal(status.updateAvailable, false)
})

test('requestStatus reports an unlocatable installation as an error payload', async () => {
  let fetched = false
  const status = await requestStatus({
    options: options(),
    installation: { error: 'Could not find @deepseek-ai/dsh' },
    fetchImpl: async () => {
      fetched = true
      return { ok: true, status: 200, json: async () => fakePackument({ latest: '0.2.2-rc.6' }) }
    },
  })
  assert.equal(fetched, false)
  assert.match(status.error, /Could not find/)
  assert.equal(status.installed.version, undefined)
})

test('createStatusReader caches successful checks and honors refresh', async () => {
  let fetches = 0
  let clock = 1_000
  const readStatus = createStatusReader({
    options: options({ checkIntervalMinutes: 10 }),
    installation: INSTALLATION,
    now: () => clock,
    fetchImpl: async () => {
      fetches += 1
      return { ok: true, status: 200, json: async () => fakePackument({ latest: '0.2.2-rc.6' }) }
    },
  })

  const first = await readStatus(false)
  assert.equal(first.cached, false)
  assert.equal(fetches, 1)

  clock += 60_000
  const second = await readStatus(false)
  assert.equal(second.cached, true)
  assert.equal(fetches, 1)

  clock += 10 * 60_000
  const third = await readStatus(false)
  assert.equal(third.cached, false)
  assert.equal(fetches, 2)

  const forced = await readStatus(true)
  assert.equal(forced.cached, false)
  assert.equal(fetches, 3)
})

test('createStatusReader bypasses the cache when notifyTag changes', async () => {
  let fetches = 0
  let clock = 1_000
  let notifyTag = 'latest'
  const packument = fakePackument({
    latest: '0.2.2-rc.5',
    tags: { alpha: '0.2.3-alpha.3' },
    versions: { '0.2.2-rc.5': {}, '0.2.3-alpha.3': {} },
  })
  const readStatus = createStatusReader({
    options: () => options({ checkIntervalMinutes: 10, notifyTag }),
    installation: INSTALLATION,
    now: () => clock,
    fetchImpl: async () => {
      fetches += 1
      return { ok: true, status: 200, json: async () => packument }
    },
  })

  const latest = await readStatus(false)
  assert.equal(latest.notify.requested, 'latest')
  assert.equal(fetches, 1)

  clock += 60_000
  notifyTag = 'alpha'
  const alpha = await readStatus(false)
  assert.equal(alpha.cached, false)
  assert.equal(alpha.notify.requested, 'alpha')
  assert.equal(alpha.notify.available, true)
  assert.equal(fetches, 2)
})
