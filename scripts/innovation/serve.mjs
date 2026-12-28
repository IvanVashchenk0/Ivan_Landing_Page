import { prefix, login } from '../../server/innovation-login.js'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { build, createServer } from 'vite'

const root = fileURLToPath(new URL('../../', import.meta.url))
const cookieName = 'innovation_session'
const hour = 60 * 60 * 1000
const evidenceDir = resolve(root, '.cache/innovation-evidence')
const output = resolve(root, '.cache/innovation-build')
const port = Number(process.env.INNOVATION_PORT || 4178)
const host = `127.0.0.1:${port}`
const origin = `http://${host}`
const sessions = new Map()
let failedAttempts = 0
let attemptWindow = 0

await mkdir(evidenceDir, { recursive: true, mode: 0o700 })
await chmod(evidenceDir, 0o700)
const credentialPath = resolve(evidenceDir, 'access.local')
await writeFile(credentialPath, randomBytes(24).toString('base64url') + '\n', { flag: 'wx', mode: 0o600 }).catch(error => {
  if (error.code !== 'EEXIST') throw error
})
await chmod(credentialPath, 0o600)
const credential = Buffer.from((await readFile(credentialPath, 'utf8')).trim())
if (credential.length < 32) throw new Error('The local access key must contain at least 32 characters.')
await mkdir(output, { recursive: true, mode: 0o700 })
await chmod(output, 0o700)
const content = await readFile(resolve(evidenceDir, 'presentation.json'), 'utf8')
const files = JSON.parse(await readFile(resolve(evidenceDir, 'files.json'), 'utf8'))
JSON.parse(content)

await build({
  configFile: false,
  root: resolve(root, 'src/innovation'),
  publicDir: false,
  plugins: [react()],
  define: { 'import.meta.env.VITE_MEDIA_BASE_URL': JSON.stringify('/__media') },
  build: { outDir: output, emptyOutDir: true, assetsDir: 'private/innovation/assets' },
})

// Local HTTP is confined to loopback. A hosted version requires its own TLS and identity integration.
const cookieOptions = `Path=${prefix}; HttpOnly; Secure; SameSite=Strict`
function page(response, status, message = '') {
  response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' })
  response.end(login.replace('%%MESSAGE%%', message ? `<p role="alert">${message}</p>` : ''))
}

function send(response, status, body = '') {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
  response.end(body)
}

async function streamFile(request, response, file, type) {
  const info = await stat(file)
  if (!info.isFile()) return send(response, 404)
  const headers = { 'Content-Type': type, 'Content-Length': info.size }
  let range
  if (type.startsWith('video/')) {
    headers['Accept-Ranges'] = 'bytes'
    const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '')
    if (match && (match[1] || match[2])) {
      const start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]))
      const end = match[1] && match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1
      if (start > end) {
        response.setHeader('Content-Range', 'bytes */' + info.size)
        return send(response, 416)
      }
      range = { start, end }
      headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`
      headers['Content-Length'] = end - start + 1
    }
  }
  response.writeHead(range ? 206 : 200, headers)
  if (request.method === 'HEAD') return response.end()
  const stream = createReadStream(file, range)
  response.on('close', () => stream.destroy())
  stream.on('error', () => response.destroy())
  stream.pipe(response)
}

async function accessKey(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return Buffer.alloc(0)
  let value = ''
  for await (const chunk of request) {
    value += chunk
    if (value.length > 1024) return Buffer.alloc(0)
  }
  return Buffer.from(new URLSearchParams(value).get('key') ?? '')
}

function sessionToken(request) {
  return /(?:^|;\s*)innovation_session=([\w-]{43})(?:;|$)/.exec(request.headers.cookie ?? '')?.[1]
}

const privatePresentation = {
  name: 'local-innovation-presentation',
  configureServer(server) {
    server.middlewares.use(async (request, response, next) => {
      let pathname
      try {
        pathname = decodeURIComponent(new URL(request.url, origin).pathname)
      } catch { return next() }
      if (pathname !== prefix && !pathname.startsWith(prefix + '/')) return next()

      response.setHeader('Cache-Control', 'private, no-store, max-age=0')
      response.setHeader('Vary', 'Cookie')
      response.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive')
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader('Referrer-Policy', 'same-origin')
      response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; media-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")

      if (request.headers.host !== host) return send(response, 403)
      const now = Date.now()
      for (const [token, expiry] of sessions) if (expiry <= now) sessions.delete(token)
      const token = sessionToken(request)
      const authenticated = sessions.has(token)
      try {
        if (request.method === 'POST') {
          if (request.headers.origin !== origin) return send(response, 403)
          if (pathname === prefix + '/logout') {
            if (authenticated) sessions.delete(token)
            response.writeHead(303, { Location: prefix, 'Set-Cookie': `${cookieName}=; ${cookieOptions}; Max-Age=0` })
            return response.end()
          }
          if (pathname !== prefix + '/session') return send(response, 405)
          if (now - attemptWindow > 60_000) { attemptWindow = now; failedAttempts = 0 }
          if (failedAttempts >= 10) {
            response.setHeader('Retry-After', '60')
            return page(response, 429, 'Too many attempts. Try again in a minute.')
          }
          const candidate = await accessKey(request)
          if (candidate.length !== credential.length || !timingSafeEqual(candidate, credential)) {
            failedAttempts++
            return page(response, 401, 'That access key did not match.')
          }
          failedAttempts = 0
          if (authenticated) sessions.delete(token)
          const newToken = randomBytes(32).toString('base64url')
          sessions.set(newToken, now + 4 * hour)
          response.writeHead(303, { Location: prefix, 'Set-Cookie': `${cookieName}=${newToken}; ${cookieOptions}; Max-Age=14400` })
          return response.end()
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') return send(response, 405)
        const entry = pathname === prefix || pathname === prefix + '/'
        if (!authenticated) return entry ? page(response, 401) : send(response, 401)
        if (entry) return await streamFile(request, response, resolve(output, 'index.html'), 'text/html; charset=utf-8')
        if (pathname === prefix + '/presentation.json') {
          response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          return response.end(request.method === 'HEAD' ? undefined : content)
        }
        const asset = /^\/private\/innovation\/assets\/([\w-]+\.(js|css|woff2?))$/.exec(pathname)
        if (asset) {
          const types = { js: 'text/javascript', css: 'text/css', woff: 'font/woff', woff2: 'font/woff2' }
          return await streamFile(request, response, resolve(output, 'private/innovation/assets', asset[1]), types[asset[2]])
        }
        const attachment = /^\/private\/innovation\/evidence\/([\w-]+)$/.exec(pathname)?.[1]
        if (attachment && Object.hasOwn(files, attachment)) {
          const { file, type } = files[attachment]
          if (!isAbsolute(file) || !['application/pdf', 'image/webp', 'image/jpeg', 'image/png', 'video/mp4', 'video/webm'].includes(type)) {
            return send(response, 404)
          }
          if (type === 'application/pdf') {
            const name = encodeURIComponent(basename(file)).replaceAll("'", '%27')
            response.setHeader('Content-Disposition', `inline; filename*=UTF-8''${name}`)
          }
          return await streamFile(request, response, file, type)
        }
        return send(response, 404)
      } catch (error) {
        if (response.headersSent) return response.destroy()
        return send(response, error.code === 'ENOENT' ? 404 : 500)
      }
    })
  },
}

// The full publication opens in the public reader served by this same preview.
process.env.VITE_USE_LOCAL_MEDIA = 'true'
process.env.VITE_MEDIA_BASE_URL = '/__media'
const server = await createServer({
  root,
  mode: 'development',
  base: '/',
  plugins: [privatePresentation],
  server: { host: '127.0.0.1', port, strictPort: true },
})
await server.listen()
console.log(`Private presentation: ${origin}${prefix}\nLocal access key: ${credentialPath}`)
