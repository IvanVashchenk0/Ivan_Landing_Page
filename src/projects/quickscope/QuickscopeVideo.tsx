import { useEffect, useRef, useState } from 'react'
import { QUICKSCOPE_POSTER, QUICKSCOPE_VIDEO } from './media'

type SafariVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void }

function clockTime(seconds: number) {
  const value = Number.isFinite(seconds) ? Math.floor(seconds) : 0
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
}

export function QuickscopeVideo({ primary = false }: { primary?: boolean }) {
  const frameRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const manuallyPaused = useRef(false)
  const [approached, setApproached] = useState(false)
  const [visible, setVisible] = useState(false)
  const [requested, setRequested] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const updateMotion = () => setReducedMotion(motion.matches)
    const approachObserver = new IntersectionObserver(([entry], observer) => {
      if (entry.isIntersecting) { setApproached(true); observer.disconnect() }
    }, { rootMargin: '600px 0px' })
    const visibilityObserver = new IntersectionObserver(([entry]) => {
      const nextVisible = entry.isIntersecting && entry.intersectionRatio >= 0.2
      setVisible(nextVisible)
      if (!nextVisible) videoRef.current?.pause()
    }, { threshold: [0, 0.2] })
    updateMotion()
    approachObserver.observe(frame)
    visibilityObserver.observe(frame)
    motion.addEventListener('change', updateMotion)
    return () => { approachObserver.disconnect(); visibilityObserver.disconnect(); motion.removeEventListener('change', updateMotion) }
  }, [])

  const shouldLoad = requested || (approached && !reducedMotion)

  useEffect(() => {
    const video = videoRef.current
    if (!video || !shouldLoad) return
    if (!video.hasAttribute('src')) { video.src = QUICKSCOPE_VIDEO; video.load() }
    if (visible && !document.hidden && !manuallyPaused.current) void video.play().catch(() => undefined)
  }, [shouldLoad, visible])

  useEffect(() => {
    const syncPlayback = () => {
      const video = videoRef.current
      if (!video) return
      if (document.hidden || !visible) video.pause()
      else if (shouldLoad && !manuallyPaused.current) void video.play().catch(() => undefined)
    }
    document.addEventListener('visibilitychange', syncPlayback)
    return () => document.removeEventListener('visibilitychange', syncPlayback)
  }, [shouldLoad, visible])

  const play = () => {
    const video = videoRef.current
    if (!video) return
    const retrying = failed
    manuallyPaused.current = false
    setRequested(true)
    setFailed(false)
    if (!video.hasAttribute('src')) { video.src = QUICKSCOPE_VIDEO; video.load() }
    else if (retrying) video.load()
    void video.play().catch(() => undefined)
  }

  const pause = () => {
    manuallyPaused.current = true
    videoRef.current?.pause()
  }

  const replay = () => {
    const video = videoRef.current
    if (!video) return
    const retrying = failed
    manuallyPaused.current = false
    setRequested(true)
    setFailed(false)
    if (!video.hasAttribute('src')) { video.src = QUICKSCOPE_VIDEO; video.load() }
    else if (retrying) video.load()
    video.currentTime = 0
    setCurrentTime(0)
    if (visible && !document.hidden) void video.play().catch(() => undefined)
  }

  const fullscreen = async () => {
    const frame = frameRef.current
    const video = videoRef.current as SafariVideo | null
    try {
      if (frame?.requestFullscreen) await frame.requestFullscreen()
      else video?.webkitEnterFullscreen?.()
    } catch {
      video?.webkitEnterFullscreen?.()
    }
  }

  const seek = (time: number) => {
    const video = videoRef.current
    if (!video || !duration) return
    video.currentTime = time
    setCurrentTime(time)
  }

  return <div ref={frameRef} className={`quickscope-video${primary ? ' quickscope-video--primary' : ''}`}>
    <video
      ref={videoRef}
      poster={QUICKSCOPE_POSTER}
      muted
      playsInline
      loop
      preload="none"
      aria-label="QuickScope complete demonstration video"
      onPlay={() => setPlaying(true)}
      onPause={() => setPlaying(false)}
      onLoadedMetadata={event => setDuration(event.currentTarget.duration)}
      onTimeUpdate={event => setCurrentTime(event.currentTarget.currentTime)}
      onError={() => { if (videoRef.current?.hasAttribute('src')) setFailed(true) }}
    />
    {failed && <div className="quickscope-video-error mono" role="status">VIDEO COULD NOT BE LOADED. <button type="button" onClick={play}>RETRY</button></div>}
    <div className="quickscope-video-controls mono">
      <button type="button" onClick={playing ? pause : play}>{playing ? 'PAUSE' : 'PLAY'}</button>
      {primary && <label className="quickscope-video-timeline">
        <span className="sr-only">Seek QuickScope video</span>
        <input type="range" min="0" max={duration || 0} step="0.1" value={Math.min(currentTime, duration || 0)} onChange={event => seek(Number(event.target.value))} disabled={!duration} aria-label="Seek QuickScope video" />
        <span aria-hidden="true">{clockTime(currentTime)} / {clockTime(duration)}</span>
      </label>}
      <button type="button" onClick={replay}>REPLAY</button>
      <button type="button" onClick={() => void fullscreen()}>FULLSCREEN</button>
    </div>
  </div>
}
