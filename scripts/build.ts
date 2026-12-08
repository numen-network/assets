import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TokenManifest } from './schema.ts'
import { loadAndValidate, type LogoAsset } from './validate.ts'

const HEADERS = `/*
  Access-Control-Allow-Origin: *
  X-Content-Type-Options: nosniff

/tokens.json
  Cache-Control: public, max-age=300

/logos/*
  Cache-Control: public, max-age=31536000, immutable
`

export interface BuildSummary {
  manifest: TokenManifest
  logos: LogoAsset[]
}

export async function buildAssets(rootDir: string, outDir: string): Promise<BuildSummary> {
  const result = await loadAndValidate(rootDir)
  if (result.errors.length > 0) {
    throw new Error(`validation failed:\n${result.errors.join('\n')}`)
  }

  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  writeFileSync(path.join(outDir, '_headers'), HEADERS, 'utf8')

  if (result.logos.length > 0) {
    mkdirSync(path.join(outDir, 'logos'), { recursive: true })
    for (const logo of result.logos) {
      copyFileSync(logo.srcPath, path.join(outDir, logo.outRelPath))
    }
  }

  writeFileSync(
    path.join(outDir, 'tokens.json'),
    `${JSON.stringify(result.manifest, null, 2)}\n`,
    'utf8',
  )

  return { manifest: result.manifest, logos: result.logos }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const outDir = path.join(rootDir, 'dist')
  try {
    const { manifest, logos } = await buildAssets(rootDir, outDir)
    console.log(
      `Built tokens.json (${Object.keys(manifest.tokens).length} tokens, ${logos.length} logos)`,
    )
  } catch (err) {
    console.error((err as Error).message)
    process.exit(1)
  }
}
