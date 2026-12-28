import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { parseEnv } from 'node:util'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
import { synchronize, uploadEnvironment } from '../media/lib/sync.mjs'

process.umask(0o077)
const env = await uploadEnvironment()
const media = new URL(env.R2_PUBLIC_BASE_URL)
if (media.protocol !== 'https:' || media.username || media.password || media.search || media.hash) {
  throw new Error('Expected a public HTTPS media URL.')
}
const source = resolve('.cache/innovation-evidence')
const output = resolve('.cache/innovation-release')
const prefix = '/private/innovation'
const types = {
  '.js': 'text/javascript', '.css': 'text/css', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.json': 'application/json', '.html': 'text/html',
}

await build({
  configFile: false,
  envFile: false,
  root: resolve('src/innovation'),
  publicDir: false,
  plugins: [react()],
  logLevel: 'error',
  define: { 'import.meta.env.VITE_MEDIA_BASE_URL': JSON.stringify(media.href.replace(/\/$/, '')) },
  build: { outDir: output, emptyOutDir: true, assetsDir: 'private/innovation/assets', sourcemap: false },
})

const assets = {}
const routes = {}
const localKey = (await readFile(resolve(source, 'access.local'), 'utf8')).trim()
async function register(route, file, expectedType) {
  const ext = extname(file).toLowerCase()
  const mime = types[ext]
  if (!mime || mime !== expectedType) throw new Error('Unexpected release file type')
  const bytes = await readFile(file)
  if (bytes.includes(localKey)) throw new Error('Access key found in release input')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const remotePath = route === null ? `releases/${sha256}.json` : `objects/${sha256}${ext}`
  assets[remotePath] = { sourcePath: file, remotePath, mime, sha256, size: bytes.length, cacheControl: 'private, no-store' }
  if (route !== null) routes[route] = { key: remotePath, mime, size: bytes.length }
  return sha256
}

await register('', resolve(output, 'index.html'), 'text/html')
const dir = output + prefix + '/assets'
for (const asset of (await readdir(dir)).sort()) {
  if (!/^[\w-]+\.(js|css|woff2?)$/.test(asset)) throw new Error('Unexpected build artifact')
  await register('assets/' + asset, resolve(dir, asset), types[extname(asset)])
}
await register('presentation.json', resolve(source, 'presentation.json'), 'application/json')
const files = JSON.parse(await readFile(resolve(source, 'files.json'), 'utf8'))
for (const [id, { file, type }] of Object.entries(files)) {
  if (!/^[\w-]+$/.test(id) || !/^(application\/pdf|image\/|video\/)/.test(type)) throw new Error('Unexpected evidence')
  await register('evidence/' + id, file, type)
}
const manifest = resolve(output, 'release.json')
await writeFile(manifest, JSON.stringify(routes))
const release = await register(null, manifest, 'application/json')
await writeFile(resolve(output, 'release-id'), release)
console.log(`Prepared ${Object.keys(assets).length} private objects, including ${Object.keys(files).length} evidence files.`)

if (process.argv.includes('--upload')) {
  const bucket = env.INNOVATION_R2_BUCKET
  const account = /^https:\/\/([a-f0-9]{32})\.r2\.cloudflarestorage\.com$/.exec(env.R2_ENDPOINT)?.[1]
  if (!account || !/^[a-z0-9-]{3,63}$/.test(bucket ?? '') || bucket === env.R2_BUCKET || bucket === env.MEDIA_BUCKET) {
    throw new Error('Configure a separate private R2 bucket in .env.media.local')
  }
  const local = parseEnv(await readFile('.env.innovation.local', 'utf8'))
  if (!local.CLOUDFLARE_API_TOKEN) throw new Error('A local R2 read token is required for verifying domain settings')
  async function domains(kind) {
    const url = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/domains/${kind}`
    const result = await fetch(url, {
      headers: { Authorization: 'Bearer ' + local.CLOUDFLARE_API_TOKEN }, redirect: 'error',
    })
    if (!result.ok) throw new Error('Unable to verify bucket privacy')
    const body = await result.json()
    if (!body.success) throw new Error('Unable to verify bucket privacy')
    return body.result
  }
  const managed = await domains('managed')
  const custom = await domains('custom')
  if (managed.enabled !== false || !Array.isArray(custom.domains) || custom.domains.length) {
    throw new Error('Private bucket must have r2.dev disabled and no custom domains')
  }
  // Each asset is verified before the release manifest becomes available.
  await synchronize({ assets }, {
    env: { ...env, R2_BUCKET: bucket, R2_AWS_PROFILE: 'ivan-r2-private' },
    source: '/', log: () => {},
  })
  console.log('Private release verified. The release identifier is in .cache/innovation-release/release-id.')
}
