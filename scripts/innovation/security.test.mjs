import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { handlePrivateRequest } from '../../server/innovation.js'

const origin = 'https://example.invalid'
const prefix = '/private/innovation'
const object = 'objects/' + 'b'.repeat(64) + '.mp4'
const manifest = JSON.stringify({
  '': { key: object, mime: 'text/html' },
  'evidence/sample': { key: object, mime: 'video/mp4' },
})
function harness() {
  const env = {
    VERCEL_ENV: 'production',
    INNOVATION_ORIGIN: origin,
    INNOVATION_ACCESS_KEY: randomBytes(32).toString('base64url'),
    INNOVATION_SESSION_SECRET: randomBytes(32).toString('base64url'),
    INNOVATION_RELEASE: createHash('sha256').update(manifest).digest('hex'),
    R2_ENDPOINT: 'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com',
    INNOVATION_R2_BUCKET: 'fixture',
    INNOVATION_R2_ACCESS_KEY_ID: 'fixture',
    INNOVATION_R2_SECRET_ACCESS_KEY: 'fixture',
    VITE_MEDIA_BASE_URL: 'https://media.example.invalid',
  }
  const state = new Map()
  const store = async (url, { method, headers, body }) => {
    const path = new URL(url).pathname.slice('/fixture/'.length)
    if (path === 'releases/' + env.INNOVATION_RELEASE + '.json') return new Response(manifest)
    if (path === object) {
      if (headers.Range) return new Response('abc', { status: 206, headers: { 'content-range': 'bytes 0-2/5' } })
      return new Response(method === 'HEAD' ? null : 'abcde')
    }
    if (method === 'PUT') {
      if (headers?.['If-None-Match'] && state.has(path)) return new Response(null, { status: 412 })
      state.set(path, body)
      return new Response()
    }
    if (method === 'DELETE') state.delete(path)
    return state.has(path) ? new Response(state.get(path)) : new Response(null, { status: 404 })
  }
  const send = async (path, { method = 'GET', cookie = '', key, now = 0, host = origin, from = origin, headers } = {}) => {
    const request = new Request(host + path, {
      method, headers: { cookie, origin: from, ...headers },
      body: key ? new URLSearchParams({ key }) : undefined,
    })
    const response = await handlePrivateRequest(request, env, store, now)
    assert.match(response.headers.get('cache-control'), /no-store/)
    assert.equal(response.headers.get('vercel-cdn-cache-control'), 'no-store')
    return response
  }
  const login = async () => {
    const res = await send(prefix + '/session', { method: 'POST', key: env.INNOVATION_ACCESS_KEY })
    assert.equal(res.status, 303)
    const header = res.headers.get('set-cookie')
    assert.ok(header.includes('Secure; HttpOnly; SameSite=Strict'))
    return header.split(';')[0]
  }
  return { env, send, login }
}

test('fail closed for anonymous, alternate origin, preview and missing configuration', async () => {
  const { send, env } = harness()
  for (const path of [prefix, prefix + '/assets/a.js', prefix + '/presentation.json', prefix + '/evidence/sample', '/api/innovation?resource=evidence/sample']) {
    for (const method of ['GET','HEAD']) assert.equal((await send(path, { method })).status, 401)
  }
  assert.equal((await send(prefix, { host: 'https://other.invalid' })).status, 404)
  assert.equal((await send(prefix + '/session', { method: 'POST', from: 'https://other.invalid' })).status, 403)
  env.VERCEL_ENV = 'preview'
  assert.equal((await send(prefix)).status, 404)
  env.VERCEL_ENV = 'production'
  delete env.INNOVATION_ACCESS_KEY
  assert.equal((await send(prefix)).status, 503)
})

test('32-character passwords require an independent session secret', async () => {
  const { env, send, login } = harness()
  env.INNOVATION_ACCESS_KEY = randomBytes(24).toString('base64url')
  const cookie = await login()
  assert.equal((await send(prefix, { cookie })).status, 200)
  env.INNOVATION_SESSION_SECRET = randomBytes(32).toString('base64url')
  assert.equal((await send(prefix, { cookie })).status, 401)
  env.INNOVATION_ACCESS_KEY = env.INNOVATION_ACCESS_KEY.slice(1)
  assert.equal((await send(prefix)).status, 503)
  env.INNOVATION_ACCESS_KEY = env.INNOVATION_SESSION_SECRET
  assert.equal((await send(prefix)).status, 503)
  delete env.INNOVATION_SESSION_SECRET
  assert.equal((await send(prefix)).status, 503)
})

test('authenticated streaming, allowlist, expiration, key rotation and logout', async () => {
  const { send, env, login } = harness()
  const cookie = await login()
  assert.equal((await send(prefix, { cookie })).status, 200)
  const file = prefix + '/evidence/sample'
  const chunk = await send(file, { cookie, headers: { Range: 'bytes=0-2' } })
  assert.equal(chunk.status, 206)
  assert.equal(await chunk.text(), 'abc')
  assert.equal((await send(file, { cookie, method: 'HEAD' })).status, 200)
  assert.equal((await send(prefix + '/files.json', { cookie })).status, 404)
  assert.equal((await send(file, { cookie, now: 14400000 })).status, 401)
  assert.equal((await send(prefix + '/logout', { cookie, method: 'POST' })).status, 303)
  assert.equal((await send(file, { cookie })).status, 401)
  const other = await login()
  env.INNOVATION_ACCESS_KEY = randomBytes(32).toString('base64url')
  assert.equal((await send(file, { cookie: other })).status, 401)
})

test('concurrent attempts share a ten-per-minute limit', async () => {
  const { send } = harness()
  const attempt = now => send(prefix + '/session', { method: 'POST', key: 'fixture', now })
  const results = await Promise.all(Array.from({length: 12}, () => attempt(0)))
  assert.equal(results.filter(r => r.status === 401).length, 10)
  assert.equal(results.filter(r => r.status === 429).length, 2)
  assert.equal((await attempt(60000)).status, 401)
})
