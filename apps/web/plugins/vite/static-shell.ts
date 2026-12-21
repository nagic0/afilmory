import { cpSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { escapeJsonForScript } from '@afilmory/utils/escape-json-for-script'
import type { Plugin } from 'vite'

import { MANIFEST_PATH } from './__internal__/constants'

export const shellEntry = 'virtual:afilmory-static-shell'

// Only the immutable client bundle and an empty HTML template are reused.
// The normal Vite public files, OG image, feeds and PWA plugins still run.
export function staticShellPlugin(directory: string, ogImage: () => string): Plugin {
  return {
    name: 'afilmory-static-shell',
    apply: 'build',
    resolveId(id) {
      return id === shellEntry ? `\0${id}` : null
    },
    load(id) {
      return id === `\0${shellEntry}` ? 'export default null' : null
    },
    generateBundle(_, bundle) {
      for (const [name, file] of Object.entries(bundle)) {
        if (file.type === 'chunk' && file.facadeModuleId === `\0${shellEntry}`) {
          delete bundle[name]
        }
      }
      const image = ogImage()
      const template = readFileSync(join(directory, 'index.html'), 'utf8')
      const placeholder = '<script id="manifest"></script>'
      if (!image || template.split(placeholder).length !== 2 || !template.includes('__AFILMORY_OG_IMAGE__')) {
        throw new Error('Incomplete static shell or OG image')
      }
      const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))
      const json = escapeJsonForScript(JSON.stringify(manifest))
      const source = template
        .replaceAll('__AFILMORY_OG_IMAGE__', image)
        .replace(placeholder, () => `<script id="manifest">window.__MANIFEST__=${json};</script>`)
      this.emitFile({ type: 'asset', fileName: 'index.html', source })
    },
    writeBundle({ dir }) {
      if (!dir) {
        throw new Error('Expected static output directory')
      }
      for (const name of ['assets', 'vendor']) {
        cpSync(join(directory, name), join(dir, name), { recursive: true })
      }
    },
  }
}
