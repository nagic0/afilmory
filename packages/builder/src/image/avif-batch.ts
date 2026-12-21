import type { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import type { PhotoAnalysis } from '@afilmory/typing'
import sharp from 'sharp'

import type { ThumbnailSettings } from '../types/config.js'
import { analysisRuntime, cachedAnalysis, storeAnalysis } from './analysis.js'
import { generateBlurhash } from './blurhash.js'
import type { ThumbnailRuntime } from './thumbnail-cache.js'
import { cacheKey, getThumbnailRuntime, readThumbnailCache, storeThumbnailCache } from './thumbnail-cache.js'
import { digest, thumbnailQuality } from './thumbnail-config.js'
import type { ViewerPreviewSettings } from './viewer-previews.js'
import { previewVariants } from './viewer-previews.js'

const exec = promisify(execFile)

// Opt-in for verified gain-map AVIF sources. The regular pipeline still handles
// source metadata, manifest generation, cache validation and public output.
export async function planAvifBatch(
  photo: { width: number, height: number, sourceDigest: string },
  readSource: () => Promise<Buffer>,
  settings: ThumbnailSettings,
  previews: ViewerPreviewSettings[],
) {
  if (settings.mode !== 'avif-gainmap' || settings.onUnsupported !== 'error' || previews.length > 2) {
    return
  }
  const { sourceDigest } = photo
  const missing = new Map<string, ThumbnailRuntime>()
  for (const variant of [settings, ...previewVariants(photo, settings, previews)]) {
    const runtime = await getThumbnailRuntime(variant)
    if (!await readThumbnailCache(runtime.recipe, sourceDigest)) {
      missing.set(runtime.recipe, runtime)
    }
  }
  if (!missing.size) {
    return
  }
  const { recipe, encoderPath } = await analysisRuntime(settings)
  const analyze = !await cachedAnalysis(recipe, sourceDigest)
  const outputs = Array.from(missing.values()).sort((a, b) => b.settings.width - a.settings.width)
  return async (threads: number) => {
    const original = await readSource()
    if (digest(original) !== sourceDigest) {
      throw new Error('AVIF batch source digest mismatch')
    }
    const dir = await mkdtemp(path.join(os.tmpdir(), 'afilmory-avif-'))
    try {
      const input = path.join(dir, 'original')
      await writeFile(input, original)
      const args = ['--avif-batch', input, '268402689', String(threads), analyze ? 'analyze' : 'skip']
      for (const { recipe, settings: variant } of outputs) {
        args.push(
          path.join(dir, recipe),
          String(variant.width),
          String(thumbnailQuality(variant)),
          String(variant.gainMapQuality),
          String(variant.avifGainMapScale ?? 1),
        )
      }
      const { stdout } = await exec(encoderPath, args, { timeout: 300_000, maxBuffer: 1024 * 1024 })
      if (analyze) {
        const data: PhotoAnalysis = JSON.parse(stdout)
        if (data.status !== 'complete' || !data.sdr || !data.hdr) {
          throw new Error('Incomplete AVIF batch analysis')
        }
        await storeAnalysis({ ...data, recipe, sourceDigest })
      }
      for (const { recipe } of outputs) {
        const buffer = await readFile(path.join(dir, recipe))
        const metadata = await sharp(buffer).metadata()
        const thumbHash = await generateBlurhash(buffer)
        if (!thumbHash || metadata.compression !== 'av1') {
          throw new Error('Invalid AVIF batch output')
        }
        const sha256 = digest(buffer)
        await storeThumbnailCache(cacheKey(recipe, sourceDigest), {
          fileName: `${sha256}.avif`,
          sha256,
          hdr: true,
          thumbHash: Array.from(thumbHash),
        }, buffer)
      }
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}
