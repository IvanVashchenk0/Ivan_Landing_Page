import { expect, test } from '@playwright/test'
import { projects } from '../../src/data/projects/index'

test.skip(() => !projects.some(project => project.id === 'quickscope'), 'Requires the public project listing and detail route.')

const label = 'QuickScope complete demonstration video'

test('ME preview loads on approach, plays only while visible, and opens the same asset on Explore', async ({ page }) => {
  const requests: string[] = []
  page.on('request', request => { if (request.url().includes('/quickscope/quickscope.') && request.url().endsWith('.mp4')) requests.push(request.url()) })
  await page.goto('/me')
  const section = page.locator('#quickscope')
  await expect(section.getByText('PREVIEW IN DEVELOPMENT')).toHaveCount(0)
  expect(requests).toEqual([])
  await section.scrollIntoViewIfNeeded()
  const preview = section.getByLabel(label)
  await expect(preview).toHaveAttribute('src', /quickscope\/quickscope\.[a-f0-9]{64}\.mp4$/)
  await expect(preview).toHaveAttribute('poster', /media\/projects\/quickscope\/poster\.webp$/)
  await expect(preview).toHaveJSProperty('muted', true)
  await expect(preview).toHaveAttribute('playsinline', '')
  await expect(preview).toHaveAttribute('loop', '')
  await expect.poll(() => preview.evaluate(node => (node as HTMLVideoElement).paused)).toBe(false)
  expect(requests).toHaveLength(1)
  const sharedUrl = await preview.getAttribute('src')
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await expect.poll(() => preview.evaluate(node => (node as HTMLVideoElement).paused)).toBe(true)
  await section.getByRole('link', { name: 'EXPLORE PROJECT' }).click()
  await expect(page).toHaveURL(/\/projects\/quickscope$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('QUICKSCOPE')
  await expect(page.getByText('PROJECT CASE STUDY IN DEVELOPMENT')).toHaveCount(0)
  await expect(page.getByText('Primary project media will live here.')).toHaveCount(0)
  await expect(page.getByText('Additional project material will be added here.')).toHaveCount(0)
  const projectVideo = page.getByLabel(label)
  await expect(projectVideo).toHaveCount(1)
  await expect(projectVideo).toHaveAttribute('src', sharedUrl!)
  await expect(page.getByRole('slider', { name: 'Seek QuickScope video' })).toBeVisible()
  await expect.poll(() => projectVideo.evaluate(node => (node as HTMLVideoElement).paused)).toBe(false)
})

test('project player supports manual pause, seeking, replay, and fullscreen', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(HTMLDivElement.prototype, 'requestFullscreen', { configurable: true, value() { (window as typeof window & { quickscopeFullscreen?: boolean }).quickscopeFullscreen = true; return Promise.resolve() } })
  })
  await page.goto('/projects/quickscope')
  const player = page.locator('.quickscope-video--primary')
  const video = player.getByLabel(label)
  await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(1)
  await player.getByRole('button', { name: 'PAUSE' }).click()
  await expect(video).toHaveJSProperty('paused', true)
  const duration = await video.evaluate(node => (node as HTMLVideoElement).duration)
  await player.getByRole('slider', { name: 'Seek QuickScope video' }).fill(String(duration / 2))
  await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).currentTime)).toBeGreaterThan(duration / 3)
  await player.getByRole('button', { name: 'REPLAY' }).click()
  expect(await video.evaluate(node => (node as HTMLVideoElement).currentTime)).toBeLessThan(0.5)
  await player.getByRole('button', { name: 'FULLSCREEN' }).click()
  await expect.poll(() => page.evaluate(() => (window as typeof window & { quickscopeFullscreen?: boolean }).quickscopeFullscreen)).toBe(true)
})

test('reduced motion retains poster until explicit play', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const requests: string[] = []
  page.on('request', request => { if (request.url().includes('/quickscope/quickscope.')) requests.push(request.url()) })
  await page.goto('/projects/quickscope')
  const video = page.getByLabel(label)
  await expect(video).not.toHaveAttribute('src')
  expect(requests).toEqual([])
  await page.getByRole('button', { name: 'PLAY', exact: true }).click()
  await expect(video).toHaveAttribute('src', /quickscope\/quickscope\.[a-f0-9]{64}\.mp4$/)
  await expect.poll(() => requests.length).toBe(1)
})

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`preview and project preserve 16:9 at ${viewport.width}px`, async ({ page }, info) => {
    await page.setViewportSize(viewport)
    for (const route of ['/me', '/projects/quickscope']) {
      await page.goto(route)
      if (route === '/me') await page.locator('#quickscope').scrollIntoViewIfNeeded()
      const player = route === '/me' ? page.locator('#quickscope .quickscope-video') : page.locator('.quickscope-video--primary')
      await player.scrollIntoViewIfNeeded()
      const video = player.getByLabel(label)
      const box = await video.boundingBox()
      expect(box).not.toBeNull()
      expect(Math.abs(box!.width / box!.height - 16 / 9)).toBeLessThan(0.02)
      await expect(video).toHaveCSS('object-fit', 'contain')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width)
      await player.screenshot({ path: info.outputPath(`quickscope-${route === '/me' ? 'preview' : 'project'}-${viewport.width}.png`) })
    }
  })
}

test('real QuickScope video retains its full source resolution and duration @real-media', async ({ page }) => {
  await page.goto('/projects/quickscope')
  const video = page.getByLabel(label)
  await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).readyState), { timeout: 30000 }).toBeGreaterThanOrEqual(2)
  const metadata = await video.evaluate(node => ({ width: (node as HTMLVideoElement).videoWidth, height: (node as HTMLVideoElement).videoHeight, duration: (node as HTMLVideoElement).duration }))
  expect(metadata.width).toBe(1280)
  expect(metadata.height).toBe(720)
  expect(Math.abs(metadata.duration - 49.12)).toBeLessThan(0.1)
})
