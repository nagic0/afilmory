import type { PhotoViewerPreview } from '@afilmory/typing'
import type { ImageViewerRef, ImageViewportState } from '@afilmory/webgl-viewer'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { ProgressiveImage } from './ProgressiveImage'
import type { ProgressiveImageProps } from './types'
import type { ViewerSource } from './viewer-resolution'
import { chooseViewerSource, fittedPhotoPixels, getViewerSources } from './viewer-resolution'

interface Props extends ProgressiveImageProps {
  viewerPreviews?: PhotoViewerPreview[]
  originalBytes: number
  requestOriginal?: object
}

interface LayerProps {
  source: ViewerSource
  photo: ProgressiveImageProps
  viewerRef: React.RefObject<ImageViewerRef | null>
  hidden: boolean
  autoPlay: boolean
  onReady: (source: ViewerSource, blobSrc: string, hdr: boolean) => void
  onFailure: (source: ViewerSource) => void
  onViewportChange: (source: ViewerSource, viewport: ImageViewportState) => void
}

function ResolutionLayer({ source, photo, viewerRef, hidden, autoPlay, onReady, onFailure, onViewportChange }: LayerProps) {
  const silentIndicatorRef = useRef(null)
  const handleLoad = useCallback((src: string, hdr: boolean) => onReady(source, src, hdr), [onReady, source])
  const handleError = useCallback(() => onFailure(source), [onFailure, source])
  const handleViewport = useCallback(
    (viewport: ImageViewportState) => onViewportChange(source, viewport),
    [onViewportChange, source],
  )

  return (
    <div
      className="absolute inset-0"
      style={{ visibility: hidden ? 'hidden' : undefined }}
      data-viewer-source={source.original ? 'original' : Math.max(source.width, source.height)}
      aria-hidden={hidden || undefined}
    >
      <ProgressiveImage
        {...photo}
        src={source.url}
        width={source.width}
        height={source.height}
        referenceWidth={photo.width}
        viewerRef={viewerRef}
        onBlobSrcChange={undefined}
        onError={handleError}
        onViewerLoad={handleLoad}
        onViewportChange={handleViewport}
        onVisualReadyChange={hidden ? undefined : photo.onVisualReadyChange}
        onZoomChange={hidden ? undefined : photo.onZoomChange}
        loadingIndicatorRef={hidden ? silentIndicatorRef : photo.loadingIndicatorRef}
        enablePan={hidden ? false : photo.enablePan}
        shouldAutoPlayVideoOnce={autoPlay && photo.shouldAutoPlayVideoOnce}
      />
    </div>
  )
}

export function ViewerResolutionImage({ viewerPreviews, originalBytes, requestOriginal, ...photo }: Props) {
  if (!viewerPreviews?.length || !photo.width || !photo.height || photo.videoSource?.type === 'motion-photo') {
    return <ProgressiveImage {...photo} />
  }
  if (!photo.isCurrentImage || !photo.shouldRenderHighRes) {
    return <ProgressiveImage {...photo} isCurrentImage={false} />
  }
  return (
    <ProgressiveResolutionImage
      {...photo}
      viewerPreviews={viewerPreviews}
      originalBytes={originalBytes}
      requestOriginal={requestOriginal}
    />
  )
}

function ProgressiveResolutionImage({ viewerPreviews, originalBytes, requestOriginal, ...photo }: Props) {
  const { src, width = 0, height = 0, shouldRenderHighRes, isCurrentImage, onBlobSrcChange, onError } = photo
  const enabled = Boolean(isCurrentImage && shouldRenderHighRes)
  const hostRef = useRef<HTMLDivElement>(null)
  const sources = useMemo(() => getViewerSources(viewerPreviews, {
    url: src,
    width,
    height,
    bytes: originalBytes,
    original: true,
  }), [src, width, height, originalBytes, viewerPreviews])
  const [layers, setLayers] = useState<{ active: ViewerSource, pending?: ViewerSource }>()
  const [explicitPending, setExplicitPending] = useState(false)
  const stateRef = useRef(layers)
  const activeHDRRef = useRef(false)
  const viewersRef = useRef(new Map<string, React.RefObject<ImageViewerRef | null>>())
  const attemptedRef = useRef(new Set<string>())
  const automaticRef = useRef(new Set<string>())
  const firstSourceRef = useRef<string | undefined>(undefined)
  const initialFallbackRef = useRef(false)
  const timerRef = useRef<number | undefined>(undefined)
  const blobCallbackRef = useRef(onBlobSrcChange)
  blobCallbackRef.current = onBlobSrcChange

  const updateLayers = useCallback((next: typeof layers) => {
    for (const source of [next?.active, next?.pending]) {
      if (source && !viewersRef.current.has(source.url)) {
        viewersRef.current.set(source.url, { current: null })
      }
    }
    stateRef.current = next
    setLayers(next)
  }, [])

  useLayoutEffect(() => {
    if (!enabled || !hostRef.current) {
      return
    }
    const { width: cssWidth, height: cssHeight } = hostRef.current.getBoundingClientRect()
    const demand = fittedPhotoPixels(cssWidth, cssHeight, width, height, devicePixelRatio || 1)
    const source = chooseViewerSource(sources, demand, false)
    firstSourceRef.current = source.url
    initialFallbackRef.current = false
    attemptedRef.current.add(source.url)
    updateLayers({ active: source })

    const attempts = attemptedRef.current
    const auto = automaticRef.current
    const refs = viewersRef.current
    return () => {
      clearTimeout(timerRef.current)
      stateRef.current = undefined
      attempts.clear()
      auto.clear()
      refs.clear()
      activeHDRRef.current = false
      blobCallbackRef.current?.(null)
    }
  }, [enabled, width, height, sources, updateLayers])

  const handleViewport = useCallback((source: ViewerSource, viewport: ImageViewportState) => {
    if (stateRef.current?.active.url !== source.url || source.original || stateRef.current.pending
      || !Number.isFinite(viewport.relativeScale)) {
      return
    }
    clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      if (stateRef.current?.active.url !== source.url || stateRef.current.pending) {
        return
      }
      const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
      const allowOriginal = viewport.relativeScale > 1.05 && !saveData
      const demand = fittedPhotoPixels(
        viewport.containerWidth,
        viewport.containerHeight,
        width,
        height,
        devicePixelRatio || 1,
      ) * viewport.relativeScale
      const next = chooseViewerSource(sources, demand, allowOriginal, 1.15)
      if (
        Math.max(next.width, next.height) > Math.max(source.width, source.height)
        && !attemptedRef.current.has(next.url)
      ) {
        attemptedRef.current.add(next.url)
        automaticRef.current.add(next.url)
        updateLayers({ active: source, pending: next })
      }
    }, 180)
  }, [sources, width, height, updateLayers])

  const handleFailure = useCallback((source: ViewerSource) => {
    const current = stateRef.current
    if (current?.pending?.url === source.url) {
      if (!automaticRef.current.has(source.url)) {
        onError?.()
        setExplicitPending(false)
      }
      viewersRef.current.delete(source.url)
      updateLayers({ active: current.active })
    }
    else if (current?.active.url === source.url && !source.original && !initialFallbackRef.current) {
      initialFallbackRef.current = true
      const smaller = sources.find(candidate => candidate.width < source.width && !attemptedRef.current.has(candidate.url))
      if (smaller) {
        viewersRef.current.delete(source.url)
        attemptedRef.current.add(smaller.url)
        firstSourceRef.current = smaller.url
        updateLayers({ active: smaller })
      }
    }
  }, [onError, sources, updateLayers])

  const handleReady = useCallback((source: ViewerSource, blob: string, hdr: boolean) => {
    const current = stateRef.current
    if (current?.active.url === source.url) {
      activeHDRRef.current = hdr
      blobCallbackRef.current?.(blob)
    }
    else if (current?.pending?.url === source.url) {
      if (automaticRef.current.has(source.url) && activeHDRRef.current && !hdr) {
        handleFailure(source)
        return
      }
      const viewport = viewersRef.current.get(current.active.url)?.current?.getViewport()
      if (viewport) {
        viewersRef.current.get(source.url)?.current?.restoreViewport(viewport)
      }
      activeHDRRef.current = hdr
      viewersRef.current.delete(current.active.url)
      updateLayers({ active: source })
      setExplicitPending(false)
      blobCallbackRef.current?.(blob)
    }
  }, [handleFailure, updateLayers])

  useEffect(() => {
    const current = stateRef.current
    const original = sources.at(-1)!
    if (!requestOriginal || !current || current.active.original) {
      return
    }
    clearTimeout(timerRef.current)
    if (current.pending && !current.pending.original) {
      viewersRef.current.delete(current.pending.url)
    }
    attemptedRef.current.add(original.url)
    automaticRef.current.delete(original.url)
    setExplicitPending(true)
    updateLayers({ active: current.active, pending: original })
  }, [requestOriginal, sources, updateLayers])

  const visibleLayers = enabled && layers ? [layers.active, layers.pending].filter(s => !!s) : []
  return (
    <div ref={hostRef} className="relative size-full" aria-busy={explicitPending || undefined}>
      {!visibleLayers.length && <ProgressiveImage {...photo} isCurrentImage={false} shouldRenderHighRes={false} />}
      {visibleLayers.map((source, index) => (
        <ResolutionLayer
          key={source.url}
          source={source}
          photo={photo}
          viewerRef={viewersRef.current.get(source.url)!}
          onReady={handleReady}
          onFailure={handleFailure}
          onViewportChange={handleViewport}
          hidden={index > 0}
          autoPlay={source.url === firstSourceRef.current}
        />
      ))}
    </div>
  )
}
