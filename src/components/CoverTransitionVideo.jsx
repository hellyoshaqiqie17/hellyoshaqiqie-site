import React, { useEffect, useRef, useState } from 'react'

// ---------------------------------------------------------------------------
// Global prioritized download queue so Hero videos start immediately without
// below-the-fold cards fighting for initial bandwidth.
// ---------------------------------------------------------------------------
const MAX_CONCURRENT_LOADS = 2
const SLOT_MAX_HOLD_MS = 1800
const activeLoads = new Map() // id -> timeoutId
const pendingLoads = []

function pumpVideoQueue() {
  while (activeLoads.size < MAX_CONCURRENT_LOADS && pendingLoads.length > 0) {
    pendingLoads.sort((a, b) => a.order - b.order)
    const next = pendingLoads.shift()
    if (!next) return
    const timer = setTimeout(() => {
      releaseVideoSlot(next.id)
    }, SLOT_MAX_HOLD_MS)
    activeLoads.set(next.id, timer)
    next.grant()
  }
}

function enqueueVideoSlot(id, order, grant) {
  if (activeLoads.has(id)) {
    grant()
    return
  }
  if (pendingLoads.some((item) => item.id === id)) return
  pendingLoads.push({ id, order, grant })
  pumpVideoQueue()
}

function releaseVideoSlot(id) {
  const idx = pendingLoads.findIndex((item) => item.id === id)
  if (idx !== -1) pendingLoads.splice(idx, 1)
  if (activeLoads.has(id)) {
    clearTimeout(activeLoads.get(id))
    activeLoads.delete(id)
    pumpVideoQueue()
  }
}

let nextSlotCounter = 0

function isSaveDataEnabled() {
  try {
    return Boolean(typeof navigator !== 'undefined' && navigator.connection?.saveData)
  } catch {
    return false
  }
}

/**
 * Ensures the video has enough decoded buffer ahead to play smoothly without
 * immediately stalling on Frame 0. Never allows playback on readyState <= 2.
 */
function hasSafeBuffer(video, minAheadSec = 1.2) {
  if (!video || video.error) return false
  if (video.readyState >= 4) return true // HAVE_ENOUGH_DATA (canplaythrough)
  if (video.readyState < 3) return false // HAVE_CURRENT_DATA (only 1 frame) is NOT safe
  try {
    const dur = video.duration
    if (!Number.isFinite(dur) || dur <= 0) return false
    const ct = video.currentTime || 0
    const requiredAhead = Math.min(dur - 0.15, ct + minAheadSec)
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= ct + 0.15 && video.buffered.end(i) >= requiredAhead) {
        return true
      }
    }
  } catch {
    return false
  }
  return false
}

/**
 * Displays a crisp UI mockup cover image and transitions smoothly into the playing
 * showcase video ONLY once enough buffer is loaded and frames are actively advancing
 * (zero blank/stuck flash).
 *
 * When `instantPlay` is true, preloading begins immediately and playback reveals
 * on the first advancing frame (~150-250ms) with continuous looping.
 * Otherwise, holds the mockup cover for `coverDurationMs` (default 2000ms) first.
 */
export default function CoverTransitionVideo({
  poster,
  videoSrc,
  webmSrc,
  alt,
  coverDurationMs = 2000,
  instantPlay = false,
  eager = false,
  loadOrder = 10,
  imagePosition = 'object-center',
  hoverScaleClass = 'group-hover:scale-[1.035]',
  className = 'w-full h-full',
}) {
  const containerRef = useRef(null)
  const videoRef = useRef(null)
  const imgRef = useRef(null)
  const resetTimerRef = useRef(null)
  const stallTimerRef = useRef(null)
  const slotIdRef = useRef(`vid-${++nextSlotCounter}`)
  const lastTimeRef = useRef(0)

  const saveData = isSaveDataEnabled()
  const immediatePreload = Boolean(!saveData && eager && (instantPlay || loadOrder === 0))
  const effectiveCoverMs = instantPlay ? 0 : coverDurationMs
  const minBufferAheadSec = instantPlay ? 0.75 : 1.2

  const [isInView, setIsInView] = useState(eager)
  const [imgLoaded, setImgLoaded] = useState(false)
  const [hasPreloaded, setHasPreloaded] = useState(immediatePreload)
  const [coverElapsed, setCoverElapsed] = useState(instantPlay)
  const [videoError, setVideoError] = useState(false)
  const [phase, setPhase] = useState('cover') // 'cover' | 'video'

  // Reset state if media source changes
  useEffect(() => {
    setPhase('cover')
    setCoverElapsed(instantPlay)
    setHasPreloaded(immediatePreload)
    setVideoError(false)
    lastTimeRef.current = 0
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setImgLoaded(true)
    } else {
      setImgLoaded(false)
    }
  }, [videoSrc, webmSrc, poster, instantPlay, immediatePreload])

  // Track viewport visibility so below-the-fold cards stay paused offscreen
  useEffect(() => {
    const el = containerRef.current
    const slotId = slotIdRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setIsInView(true)
      return
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        const visible = entry.isIntersecting
        setIsInView(visible)
        if (!visible) {
          clearTimeout(resetTimerRef.current)
          clearTimeout(stallTimerRef.current)
          releaseVideoSlot(slotId)
          setPhase('cover')
          setCoverElapsed(instantPlay)
          const video = videoRef.current
          if (video) {
            video.pause()
            if (!instantPlay) {
              try {
                video.currentTime = 0
              } catch {
                // ignore seek errors before metadata loads
              }
            }
          }
        }
      },
      { threshold: 0.2 }
    )

    observer.observe(el)
    return () => {
      observer.disconnect()
      clearTimeout(resetTimerRef.current)
      clearTimeout(stallTimerRef.current)
      releaseVideoSlot(slotId)
    }
  }, [instantPlay])

  // Enqueue video download prioritized by loadOrder (instantPlay starts immediately on view with zero queue wait)
  useEffect(() => {
    if (saveData || videoError || !isInView || hasPreloaded) return

    if (instantPlay) {
      setHasPreloaded(true)
      return
    }

    const slotId = slotIdRef.current
    const initialYieldMs = eager ? (imgLoaded ? 80 : 180) : 120
    const timer = setTimeout(() => {
      enqueueVideoSlot(slotId, loadOrder, () => {
        setHasPreloaded(true)
      })
    }, initialYieldMs)

    return () => {
      clearTimeout(timer)
      if (!hasPreloaded) {
        releaseVideoSlot(slotId)
      }
    }
  }, [isInView, hasPreloaded, eager, instantPlay, imgLoaded, loadOrder, saveData, videoError])

  // Trigger preload once queue slot is granted; release slot as soon as buffered enough
  useEffect(() => {
    if (!hasPreloaded || saveData) return
    const video = videoRef.current
    if (!video) return

    const checkRelease = () => {
      if (hasSafeBuffer(video, minBufferAheadSec) || video.error) {
        releaseVideoSlot(slotIdRef.current)
      }
    }

    video.addEventListener('canplay', checkRelease)
    video.addEventListener('canplaythrough', checkRelease)
    video.addEventListener('progress', checkRelease)
    video.addEventListener('error', checkRelease)

    if (video.readyState === 0) {
      video.load()
    } else {
      checkRelease()
    }

    return () => {
      video.removeEventListener('canplay', checkRelease)
      video.removeEventListener('canplaythrough', checkRelease)
      video.removeEventListener('progress', checkRelease)
      video.removeEventListener('error', checkRelease)
    }
  }, [hasPreloaded, videoSrc, webmSrc, saveData, minBufferAheadSec])

  // Run the mockup cover countdown (skipped immediately when instantPlay / effectiveCoverMs === 0)
  useEffect(() => {
    if (saveData || videoError || !isInView || phase !== 'cover') {
      if (!instantPlay) setCoverElapsed(false)
      return
    }

    if (effectiveCoverMs <= 0) {
      setCoverElapsed(true)
      return
    }

    if (!imgLoaded) {
      setCoverElapsed(false)
      return
    }

    const timer = setTimeout(() => {
      setCoverElapsed(true)
    }, effectiveCoverMs)

    return () => clearTimeout(timer)
  }, [isInView, imgLoaded, phase, effectiveCoverMs, instantPlay, saveData, videoError])

  // 3-Gate playback reveal: wait for safe buffer -> start play silently -> reveal on first advancing frame!
  useEffect(() => {
    if (saveData || videoError || !isInView || phase !== 'cover' || !coverElapsed || !hasPreloaded) return

    const video = videoRef.current
    if (!video) return

    let cancelled = false
    let playStarted = false
    let rafId = 0

    const revealOnceAdvancing = () => {
      if (cancelled) return
      if (!video.paused && !video.ended && video.currentTime >= 0.04) {
        cleanupListeners()
        lastTimeRef.current = video.currentTime
        setPhase('video')
        return
      }
      if (!video.paused && !video.ended) {
        rafId = requestAnimationFrame(revealOnceAdvancing)
      }
    }

    const tryStartPlayback = () => {
      if (cancelled || playStarted || !hasSafeBuffer(video, minBufferAheadSec)) return
      playStarted = true
      releaseVideoSlot(slotIdRef.current)

      if (!instantPlay) {
        try {
          if (video.currentTime > 0.2) video.currentTime = 0
        } catch {
          // ignore seek errors
        }
      }

      // Already playing via native autoPlay attribute
      if (!video.paused && !video.ended) {
        video.addEventListener('timeupdate', revealOnceAdvancing)
        revealOnceAdvancing()
        return
      }

      const playPromise = video.play()
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (cancelled) return
            video.addEventListener('timeupdate', revealOnceAdvancing)
            revealOnceAdvancing()
          })
          .catch(() => {
            // Autoplay blocked by browser policy: stay gracefully on crisp mockup cover
            playStarted = false
            if (!cancelled) setPhase('cover')
          })
      } else {
        video.addEventListener('timeupdate', revealOnceAdvancing)
        revealOnceAdvancing()
      }
    }

    const onBufferUpdate = () => {
      if (hasSafeBuffer(video, minBufferAheadSec)) {
        tryStartPlayback()
      }
    }

    const cleanupListeners = () => {
      cancelAnimationFrame(rafId)
      video.removeEventListener('canplay', onBufferUpdate)
      video.removeEventListener('canplaythrough', onBufferUpdate)
      video.removeEventListener('loadeddata', onBufferUpdate)
      video.removeEventListener('progress', onBufferUpdate)
      video.removeEventListener('playing', revealOnceAdvancing)
      video.removeEventListener('timeupdate', revealOnceAdvancing)
    }

    if (hasSafeBuffer(video, minBufferAheadSec)) {
      tryStartPlayback()
    } else {
      video.addEventListener('canplay', onBufferUpdate)
      video.addEventListener('canplaythrough', onBufferUpdate)
      video.addEventListener('loadeddata', onBufferUpdate)
      video.addEventListener('progress', onBufferUpdate)
      video.addEventListener('playing', revealOnceAdvancing)
      if (video.readyState === 0) {
        video.load()
      }
    }

    return () => {
      cancelled = true
      cleanupListeners()
    }
  }, [isInView, phase, coverElapsed, hasPreloaded, saveData, videoError, instantPlay, minBufferAheadSec])

  // Stall / buffering watchdog while playing: fade gracefully back to mockup cover instead of freezing blank
  const handleWaiting = () => {
    if (phase !== 'video') return
    clearTimeout(stallTimerRef.current)
    stallTimerRef.current = setTimeout(() => {
      const video = videoRef.current
      if (!video || video.paused || video.ended) return
      if (!hasSafeBuffer(video, minBufferAheadSec)) {
        video.pause()
        setPhase('cover')
        if (!instantPlay) setCoverElapsed(false)
      }
    }, instantPlay ? 900 : 700)
  }

  const handlePlayingOrProgress = () => {
    const video = videoRef.current
    if (!video) return
    if (
      phase === 'cover' &&
      coverElapsed &&
      isInView &&
      !video.paused &&
      !video.ended &&
      video.currentTime >= 0.03
    ) {
      lastTimeRef.current = video.currentTime
      setPhase('video')
      return
    }
    if (video.currentTime > lastTimeRef.current + 0.02 || video.currentTime < lastTimeRef.current) {
      lastTimeRef.current = video.currentTime
      clearTimeout(stallTimerRef.current)
    }
  }

  const handleError = () => {
    clearTimeout(stallTimerRef.current)
    releaseVideoSlot(slotIdRef.current)
    setVideoError(true)
    setPhase('cover')
  }

  const handleEnded = () => {
    if (instantPlay) return
    clearTimeout(stallTimerRef.current)
    setPhase('cover')
    setCoverElapsed(false)
    lastTimeRef.current = 0
    clearTimeout(resetTimerRef.current)
    // Wait until cover image finishes fading back in before resetting video frame to 0
    resetTimerRef.current = setTimeout(() => {
      const video = videoRef.current
      if (video) {
        video.pause()
        try {
          video.currentTime = 0
        } catch {
          // ignore
        }
      }
    }, 750)
  }

  const transitionDurationClass = instantPlay ? 'duration-300' : 'duration-700'

  return (
    <div ref={containerRef} className={`relative overflow-hidden ${className}`}>
      <div
        className={`w-full h-full relative transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] ${hoverScaleClass}`}
      >
        <div
          aria-hidden="true"
          className={`absolute inset-0 skeleton skeleton-shimmer transition-opacity duration-500 ${
            imgLoaded || phase === 'video' ? 'opacity-0 pointer-events-none' : 'opacity-100'
          }`}
        />

        {!saveData && !videoError && (
          <video
            key={`${webmSrc || ''}|${videoSrc}`}
            ref={videoRef}
            poster={poster}
            autoPlay={instantPlay && isInView}
            loop={instantPlay}
            muted
            playsInline
            preload={hasPreloaded ? 'auto' : 'none'}
            onEnded={handleEnded}
            onWaiting={handleWaiting}
            onStalled={handleWaiting}
            onPlaying={handlePlayingOrProgress}
            onTimeUpdate={handlePlayingOrProgress}
            onError={handleError}
            aria-label={alt}
            className={`absolute inset-0 w-full h-full object-cover object-center will-change-[opacity,transform] transition-[opacity,transform] ${transitionDurationClass} ease-[cubic-bezier(0.22,1,0.36,1)] ${
              phase === 'video' ? 'opacity-100 scale-100' : 'opacity-0 scale-[1.015]'
            }`}
          >
            {webmSrc && <source src={webmSrc} type="video/webm" />}
            <source src={videoSrc} type="video/mp4" />
          </video>
        )}

        <img
          ref={imgRef}
          src={poster}
          alt={alt}
          loading={eager ? 'eager' : 'lazy'}
          fetchPriority={eager ? 'high' : undefined}
          decoding="async"
          onLoad={() => setImgLoaded(true)}
          onError={() => setImgLoaded(true)}
          className={`absolute inset-0 w-full h-full object-cover ${imagePosition} will-change-[opacity,transform] transition-[opacity,transform] ${transitionDurationClass} ease-[cubic-bezier(0.22,1,0.36,1)] ${
            phase === 'video'
              ? 'opacity-0 scale-[1.02] pointer-events-none'
              : imgLoaded
                ? 'opacity-100 scale-100'
                : 'opacity-0 scale-[1.015]'
          }`}
        />
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-black/[0.07] dark:ring-white/[0.08]"
      />
    </div>
  )
}
