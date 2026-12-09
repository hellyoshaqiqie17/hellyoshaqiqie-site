import React, { useEffect, useRef, useState } from 'react'

function isSaveDataEnabled() {
  try {
    return Boolean(typeof navigator !== 'undefined' && navigator.connection?.saveData)
  } catch {
    return false
  }
}

/**
 * Ensures the video has enough decoded buffer ahead to start smoothly without
 * freezing on Frame 0. With +faststart H.264 (2s GOP), 0.6s buffered ahead is
 * typically ~35-70 KB and ready within ~100-250ms on normal connections.
 */
function hasSafeBuffer(video, minAheadSec = 0.6) {
  if (!video || video.error) return false
  if (video.readyState >= 4) return true // HAVE_ENOUGH_DATA (canplaythrough)
  if (video.readyState < 3) return false // HAVE_CURRENT_DATA (1 frame only)
  try {
    const dur = video.duration
    if (!Number.isFinite(dur) || dur <= 0) return false
    const ct = video.currentTime || 0
    const requiredAhead = Math.min(dur - 0.1, ct + minAheadSec)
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
 * High-efficiency progressive video showcase component:
 * - Renders a crisp WebP mockup cover immediately (zero blank white flash, zero CLS).
 * - Above-the-fold (`eager`) videos start streaming immediately on mount (`preload="auto"`).
 * - Below-the-fold cards use two-stage IntersectionObserver preloading:
 *     1) Near-viewport (420px ahead): warms up MP4 metadata/header (`preload="metadata"`)
 *     2) Entering viewport (120px ahead): switches to `preload="auto"` and begins playback
 *     3) Off-screen: pauses immediately so GPU/CPU never decode invisible videos
 * - Reveals video smoothly as soon as frames genuinely advance (`currentTime >= 0.03s`).
 * - Falls back seamlessly to the crisp mockup cover on Save-Data, autoplay block, or stalls.
 */
export default function CoverTransitionVideo({
  poster,
  videoSrc,
  webmSrc,
  alt,
  coverDurationMs = 0,
  instantPlay = true,
  eager = false,
  imagePosition = 'object-center',
  hoverScaleClass = 'group-hover:scale-[1.035]',
  className = 'w-full h-full',
}) {
  const containerRef = useRef(null)
  const videoRef = useRef(null)
  const imgRef = useRef(null)
  const resetTimerRef = useRef(null)
  const stallTimerRef = useRef(null)
  const lastTimeRef = useRef(0)

  const saveData = isSaveDataEnabled()
  const effectiveCoverMs = instantPlay ? 0 : coverDurationMs
  const minBufferAheadSec = instantPlay ? 0.6 : 1.0

  const [isInView, setIsInView] = useState(eager)
  const [preloadMode, setPreloadMode] = useState(eager && !saveData ? 'auto' : 'none')
  const [imgLoaded, setImgLoaded] = useState(false)
  const [coverElapsed, setCoverElapsed] = useState(effectiveCoverMs <= 0)
  const [videoError, setVideoError] = useState(false)
  const [phase, setPhase] = useState('cover') // 'cover' | 'video'

  // Reset state if media source changes
  useEffect(() => {
    setPhase('cover')
    setCoverElapsed(effectiveCoverMs <= 0)
    setVideoError(false)
    setPreloadMode(eager && !saveData ? 'auto' : 'none')
    lastTimeRef.current = 0
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setImgLoaded(true)
    } else {
      setImgLoaded(false)
    }
  }, [videoSrc, webmSrc, poster, eager, saveData, effectiveCoverMs])

  // Stage 1: Near-viewport pre-warm (downloads ~15KB header/first segment before user arrives)
  useEffect(() => {
    if (saveData || videoError || eager) return
    const el = containerRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setPreloadMode('auto')
      return
    }

    const warmObserver = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setPreloadMode((prev) => (prev === 'none' ? 'metadata' : prev))
        }
      },
      { rootMargin: '420px 0px', threshold: 0 }
    )

    const primeObserver = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setPreloadMode('auto')
        }
      },
      { rootMargin: '160px 0px', threshold: 0 }
    )

    warmObserver.observe(el)
    primeObserver.observe(el)
    return () => {
      warmObserver.disconnect()
      primeObserver.disconnect()
    }
  }, [eager, saveData, videoError])

  // Stage 2: Active viewport playback & off-screen GPU pause
  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setIsInView(true)
      if (!saveData) setPreloadMode('auto')
      return
    }

    const playObserver = new IntersectionObserver(
      ([entry]) => {
        const visible = entry.isIntersecting
        setIsInView(visible)
        if (visible) {
          if (!saveData) setPreloadMode('auto')
        } else {
          clearTimeout(resetTimerRef.current)
          clearTimeout(stallTimerRef.current)
          setPhase('cover')
          if (!instantPlay) setCoverElapsed(false)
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
      { rootMargin: '40px 0px', threshold: 0.05 }
    )

    playObserver.observe(el)
    return () => {
      playObserver.disconnect()
      clearTimeout(resetTimerRef.current)
      clearTimeout(stallTimerRef.current)
    }
  }, [instantPlay, saveData])

  // Optional cover countdown (skipped immediately when instantPlay / effectiveCoverMs === 0)
  useEffect(() => {
    if (saveData || videoError || !isInView || phase !== 'cover') {
      if (effectiveCoverMs > 0) setCoverElapsed(false)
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
  }, [isInView, imgLoaded, phase, effectiveCoverMs, saveData, videoError])

  // Ensure browser starts fetching immediately when preloadMode upgrades to 'auto'
  useEffect(() => {
    if (saveData || videoError || preloadMode !== 'auto') return
    const video = videoRef.current
    if (!video) return
    if (video.readyState === 0 && video.networkState === 0) {
      video.load()
    }
  }, [preloadMode, saveData, videoError, videoSrc, webmSrc])

  // Safe instant playback + 16ms rAF reveal gate (never exposes blank frame 0)
  useEffect(() => {
    if (saveData || videoError || !isInView || phase !== 'cover' || !coverElapsed || preloadMode !== 'auto') {
      return
    }

    const video = videoRef.current
    if (!video) return

    let cancelled = false
    let playRequested = false
    let rafId = 0

    const revealOnceAdvancing = () => {
      if (cancelled) return
      if (!video.paused && !video.ended && video.currentTime >= 0.03) {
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
      if (cancelled) return
      if (!video.paused && !video.ended) {
        revealOnceAdvancing()
        return
      }
      if (playRequested || !hasSafeBuffer(video, minBufferAheadSec)) return
      playRequested = true

      if (!instantPlay) {
        try {
          if (video.currentTime > 0.2) video.currentTime = 0
        } catch {
          // ignore seek errors
        }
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
            playRequested = false
            if (!cancelled) setPhase('cover')
          })
      } else {
        video.addEventListener('timeupdate', revealOnceAdvancing)
        revealOnceAdvancing()
      }
    }

    const onMediaReady = () => {
      if (hasSafeBuffer(video, minBufferAheadSec)) {
        tryStartPlayback()
      }
    }

    const cleanupListeners = () => {
      cancelAnimationFrame(rafId)
      video.removeEventListener('loadeddata', onMediaReady)
      video.removeEventListener('canplay', onMediaReady)
      video.removeEventListener('canplaythrough', onMediaReady)
      video.removeEventListener('progress', onMediaReady)
      video.removeEventListener('playing', revealOnceAdvancing)
      video.removeEventListener('timeupdate', revealOnceAdvancing)
    }

    if (!video.paused && !video.ended) {
      revealOnceAdvancing()
    } else if (hasSafeBuffer(video, minBufferAheadSec)) {
      tryStartPlayback()
    } else {
      video.addEventListener('loadeddata', onMediaReady)
      video.addEventListener('canplay', onMediaReady)
      video.addEventListener('canplaythrough', onMediaReady)
      video.addEventListener('progress', onMediaReady)
      video.addEventListener('playing', revealOnceAdvancing)
      if (video.readyState === 0) {
        video.load()
      }
    }

    return () => {
      cancelled = true
      cleanupListeners()
    }
  }, [isInView, phase, coverElapsed, preloadMode, saveData, videoError, instantPlay, minBufferAheadSec])

  // Mid-playback stall watchdog: gracefully crossfade back to crisp mockup cover instead of freezing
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
    }, 1000)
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
    }, 650)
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
            autoPlay={instantPlay && isInView && preloadMode === 'auto'}
            loop={instantPlay}
            muted
            playsInline
            preload={preloadMode}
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
