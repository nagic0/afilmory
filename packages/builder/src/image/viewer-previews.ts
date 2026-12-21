import type { Buffer } from 'node:buffer'
import path from 'node:path'

import type { PhotoManifestItem, PhotoViewerPreview } from '@afilmory/typing'
import sharp from 'sharp'

import { workdir } from '../path.js'
import type { ThumbnailSettings } from '../types/config.js'
import { generateBlurhash } from './blurhash.js'
import { atomicWrite, cacheKey, getThumbnailRuntime, readThumbnailCache, storeThumbnailCache } from './thumbnail-cache.js'
import { digest } from './thumbnail-config.js'
import { encodeThumbnail } from './thumbnail-encoder.js'

export interface ViewerPreviewSettings {
  longEdge: number
  avifGainMapScale?: 1 | 2
  avifEncoderThreads?: number
}

export function previewVariants(
  photo: Pick<PhotoManifestItem, 'width' | 'height'>,
  thumbnailSettings: ThumbnailSettings,
  previews: ViewerPreviewSettings[],
) {
  const variants: ThumbnailSettings[] = []
  const sourceEdge = Math.max(photo.width, photo.height)

  for (const { longEdge, avifGainMapScale, avifEncoderThreads } of previews) {
    if (!Number.isInteger(longEdge) || longEdge < 2 || longEdge > 4096) {
      throw new Error('Viewer preview long edge must be an integer between 2 and 4096')
    }
    if (sourceEdge <= longEdge) {
      continue
    }
    const settings = {
      ...thumbnailSettings,
      mode: 'avif-gainmap' as const,
      width: Math.max(2, 2 * Math.round((longEdge * photo.width) / (sourceEdge * 2))),
      avifGainMapScale,
      avifEncoderThreads,
    }
    // The long edge bounds very narrow panoramas too, even when rounding width to even pixels.
    if (settings.width / photo.width * photo.height > longEdge + 2) {
      settings.width = Math.max(2, settings.width - 2)
    }
    variants.push(settings)
  }
  return variants
}

export async function generateViewerPreviews(
  photo: Pick<PhotoManifestItem, 'width' | 'height' | 'size' | 'isHDR'>,
  sourceDigest: string,
  readSource: () => Promise<Buffer>,
  thumbnailSettings: ThumbnailSettings,
  previews: ViewerPreviewSettings[],
): Promise<PhotoViewerPreview[]> {
  const result: PhotoViewerPreview[] = []
  const sourceEdge = Math.max(photo.width, photo.height)
  let source: Buffer | undefined

  for (const settings of previewVariants(photo, thumbnailSettings, previews)) {
    const { recipe } = await getThumbnailRuntime(settings)
    const cached = await readThumbnailCache(recipe, sourceDigest)
    let image: Buffer | undefined = cached?.buffer
    if (!image) {
      source ??= await readSource()
      const encoded = await encodeThumbnail(source, source, settings)
      if (encoded.hdr !== !!photo.isHDR) {
        throw new Error('Viewer preview did not preserve the source HDR mode')
      }
      image = encoded.buffer
      const fingerprint = digest(image)
      const thumbHash = await generateBlurhash(image)
      if (!thumbHash) {
        throw new Error('Could not hash viewer preview')
      }
      await storeThumbnailCache(cacheKey(recipe, sourceDigest), {
        fileName: `${fingerprint}.avif`,
        sha256: fingerprint,
        hdr: encoded.hdr,
        thumbHash: Array.from(thumbHash),
      }, image)
    }
    else if (cached?.entry.hdr !== !!photo.isHDR) {
      throw new Error('Cached viewer preview HDR mode does not match the source')
    }

    if (image.byteLength >= photo.size || image.byteLength >= 4 * 1024 * 1024) {
      continue
    }
    const { width, height } = await sharp(image).metadata()
    if (Math.max(width, height) >= sourceEdge || result.some(p => p.width === width && p.height === height)) {
      continue
    }
    const name = `${digest(image)}.avif`
    await atomicWrite(path.join(workdir, 'public/viewer-previews', name), image)
    result.push({ url: `/viewer-previews/${name}`, width, height, bytes: image.byteLength })
  }
  return result.sort((a, b) => Math.max(a.width, a.height) - Math.max(b.width, b.height))
}
