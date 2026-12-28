import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { login, prefix } from './innovation-login.js'

const hash = value => createHash('sha256').update(value).digest()
const lifetime = 4 * 3600
const cookie = '__Host-innovation'
const flags = 'Path=/; Secure; HttpOnly; SameSite=Strict'
const cachePolicy = 'private, no-store, max-age=0'
const releasePattern = /^[a-f0-9]{64}$/

function response(status, body = null, headers = {}) {
  return new Response(body, { status, headers: {
    'Cache-Control': cachePolicy,
    'CDN-Cache-Control': 'no-store',
    'Vercel-CDN-Cache-Control': 'no-store',
    'Vary': 'Cookie',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Referrer-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...headers,
  } })
}

function loginPage(status, message = '') {
  return response(status, login.replace('%%MESSAGE%%', message ? `<p role="alert">${message}</p>` : ''), {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    ...(status === 429 ? { 'Retry-After': '60' } : {}),
  })
}

// Atomic writes share the ten login slots across all function instances.
// Apply a one-day R2 lifecycle rule to state/ to remove expired objects.
async function reserveAttempt(store, now) {
  const minute = Math.floor(now / 60000)
  for (let slot = 0; slot < 10; slot++) {
    const result = await store(`state/attempts/${minute}/${slot}`, {
      method: 'PUT', headers: { 'If-None-Match': '*' }, body: '1',
    })
    await result.body?.cancel()
    if (result.ok) return true
    if (result.status !== 412) throw new Error('Limit unavailable')
  }
  return false
}

async function serveFile(store, release, path, request, mediaOrigin) {
  const manifest = await store(`releases/${release}.json`)
  if (!manifest.ok) return response(503)
  const bytes = await manifest.arrayBuffer()
  if (hash(Buffer.from(bytes)).toString('hex') !== release) return response(503)
  const files = JSON.parse(new TextDecoder().decode(bytes))
  if (!Object.hasOwn(files, path)) return response(404)
  const file = files[path]
  if (!/^objects\/[a-f0-9]{64}\.[a-z0-9]+$/.test(file.key)) return response(503)
  const headers = { 'Content-Type': file.mime }
  if (file.mime === 'text/html') {
    headers['Content-Security-Policy'] = `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; media-src 'self' ${mediaOrigin}; connect-src 'self' ${mediaOrigin}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`
  }
  if (file.mime === 'application/pdf') headers['Content-Disposition'] = 'inline'
  const range = request.headers.get('range')
  const partial = range && request.method === 'GET' && /^(video\/|application\/pdf)/.test(file.mime)
  if (partial && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return response(416)
  const object = await store(file.key, {
    method: request.method, headers: partial ? { Range: range } : {},
    signal: request.signal,
  })
  if (!object.ok) {
    await object.body?.cancel()
    return object.status === 416 ? response(416, null, { 'Content-Range': `bytes */${file.size}` }) : response(503)
  }
  for (const name of ['content-length', 'content-range', 'accept-ranges']) {
    if (object.headers.has(name)) headers[name] = object.headers.get(name)
  }
  return response(object.status, object.body, headers)
}

async function route(request, env, signedFetch, now) {
  const url = new URL(request.url)
  if (env.VERCEL_ENV !== 'production' || url.protocol !== 'https:' || url.origin !== env.INNOVATION_ORIGIN) return response(404)
  const key = env.INNOVATION_ACCESS_KEY
  const sessionSecret = env.INNOVATION_SESSION_SECRET
  const bucket = env.INNOVATION_R2_BUCKET
  const release = env.INNOVATION_RELEASE
  if (!key || !/^[a-zA-Z0-9_-]{32,128}$/.test(key) ||
      !sessionSecret || !/^[a-zA-Z0-9_-]{43,128}$/.test(sessionSecret) || sessionSecret === key ||
      !releasePattern.test(release) ||
      !/^[a-z0-9-]{3,63}$/.test(bucket ?? '') || !env.INNOVATION_R2_ACCESS_KEY_ID ||
      !env.INNOVATION_R2_SECRET_ACCESS_KEY || !/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(env.R2_ENDPOINT)) {
    return response(503)
  }
  const media = new URL(env.VITE_MEDIA_BASE_URL)
  if (media.protocol !== 'https:') return response(503)
  const store = (path, init = {}) => signedFetch(`${env.R2_ENDPOINT}/${bucket}/${path}`, { ...init, redirect: 'error' })
  // Some runtimes expose the rewritten URL. Both paths go through the same gate.
  const path = url.pathname === '/api/innovation' ? url.searchParams.get('resource') || ''
    : url.pathname === prefix ? '' : url.pathname.slice(prefix.length + 1)
  const token = /(?:^|;\s*)__Host-innovation=([\w-]{43})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1]
  // Bind sessions to both credentials so rotating either invalidates existing cookies.
  const sessionKey = value => 'state/sessions/' + createHmac('sha256', sessionSecret)
    .update(hash(key)).update(value).digest('hex')
  const revoke = async () => {
    if (!token) return
    const deleted = await store(sessionKey(token), { method: 'DELETE' })
    if (!deleted.ok && deleted.status !== 404) throw new Error('Revocation unavailable')
  }
  if (request.method === 'POST') {
    if (request.headers.get('origin') !== url.origin) return response(403)
    if (path === 'logout') {
      await revoke()
      return response(303, null, { Location: prefix, 'Set-Cookie': `${cookie}=; ${flags}; Max-Age=0` })
    }
    if (path !== 'session') return response(405)
    if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return response(415)
    if (!(await reserveAttempt(store, now))) return loginPage(429, 'Too many attempts. Try again in a minute.')
    const form = await request.text()
    if (form.length > 1024) return response(413)
    const candidate = new URLSearchParams(form).get('key') ?? ''
    if (!timingSafeEqual(hash(candidate), hash(key))) return loginPage(401, 'That access key did not match.')
    await revoke()
    const session = randomBytes(32).toString('base64url')
    const created = await store(sessionKey(session), { method: 'PUT', body: String(now + lifetime * 1000) })
    if (!created.ok) return response(503)
    return response(303, null, { Location: prefix, 'Set-Cookie': `${cookie}=${session}; ${flags}; Max-Age=${lifetime}` })
  }
  if (!['GET', 'HEAD'].includes(request.method)) return response(405)
  if (token) {
    const session = await store(sessionKey(token))
    if (session.ok && Number(await session.text()) > now) {
      return serveFile(store, release, path, request, media.origin)
    }
    if (!session.ok && session.status !== 404) return response(503)
  }
  return path || request.method === 'HEAD' ? response(401) : loginPage(401)
}

export async function handlePrivateRequest(request, env, signedFetch, now = Date.now()) {
  try {
    return await route(request, env, signedFetch, now)
  } catch {
    // Storage errors may include signed request details.
    return response(503)
  }
}
