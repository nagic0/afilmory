import type { PhotoViewerPreview } from '@afilmory/typing'

export interface ViewerSource extends PhotoViewerPreview {
  original?: true
}

export function getViewerSources(
  previews: PhotoViewerPreview[] | undefined,
  original: ViewerSource,
): ViewerSource[] {
  const edge = Math.max(original.width, original.height)
  const valid = (previews ?? []).filter(
    preview =>
      preview.width > 0
      && preview.height > 0
      && Math.max(preview.width, preview.height) < edge
      && preview.bytes > 0
      && preview.bytes < original.bytes,
  ).sort((a, b) => Math.max(a.width, a.height) - Math.max(b.width, b.height))
  return [...valid, original]
}

export function chooseViewerSource(
  sources: ViewerSource[],
  requiredPixels: number,
  allowOriginal: boolean,
  tolerance = 1.1,
): ViewerSource {
  const available = allowOriginal || sources.length === 1 ? sources : sources.slice(0, -1)
  return available.find(source => Math.max(source.width, source.height) * tolerance >= requiredPixels)
    ?? available.at(-1)!
}

export function fittedPhotoPixels(
  containerWidth: number,
  containerHeight: number,
  width: number,
  height: number,
  pixelRatio: number,
) {
  return Math.min(containerWidth / width, containerHeight / height) * Math.max(width, height) * pixelRatio
}
