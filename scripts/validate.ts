import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { z } from 'zod'
import { validateSvg } from './image.ts'
import {
  ADDRESS_RE,
  LOGO_FILENAME,
  MAINNET_CHAIN_ID,
  MAINNET_RPC,
  tokenInfoSchema,
  type PublishedToken,
  type TokenManifest,
} from './schema.ts'

export interface LogoAsset {
  srcPath: string
  outRelPath: string
}

export interface ValidationResult {
  manifest: TokenManifest
  logos: LogoAsset[]
  errors: string[]
}

export interface ValidateOptions {
  checkChain?: boolean
  rpcUrl?: string
  fetchFn?: typeof fetch
}

const RPC_CONCURRENCY = 8
const RPC_TIMEOUT_MS = 10_000

function formatZodIssues(relPath: string, error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const loc = issue.path.length > 0 ? issue.path.join('.') : '(root)'
    return `${relPath}: ${loc} ${issue.message}`
  })
}

function readJsonFile(absPath: string, relPath: string, errors: string[]): unknown | undefined {
  let raw: string
  try {
    raw = readFileSync(absPath, 'utf8')
  } catch (err) {
    errors.push(`${relPath}: failed to read file (${(err as Error).message})`)
    return undefined
  }
  try {
    return JSON.parse(raw) as unknown
  } catch (err) {
    errors.push(`${relPath}: invalid JSON (${(err as Error).message})`)
    return undefined
  }
}

function contentHash8(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 8)
}

function validateTokensDir(
  tokensDir: string,
  errors: string[],
): { tokens: Record<string, PublishedToken>; logos: LogoAsset[] } {
  const tokens: Record<string, PublishedToken> = {}
  const logos: LogoAsset[] = []
  if (!existsSync(tokensDir)) return { tokens, logos }

  const entries = readdirSync(tokensDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )

  for (const entry of entries) {
    const relAddrDir = `tokens/${entry.name}`
    if (!entry.isDirectory()) {
      errors.push(`${relAddrDir}: unexpected file inside tokens/`)
      continue
    }
    if (!ADDRESS_RE.test(entry.name)) {
      errors.push(`${relAddrDir}: directory name must be a lowercase 0x EVM address`)
      continue
    }

    const addrDir = path.join(tokensDir, entry.name)
    const files = readdirSync(addrDir).sort()
    let hasInfo = false
    let hasLogo = false

    for (const file of files) {
      if (file === 'info.json') {
        hasInfo = true
      } else if (file === LOGO_FILENAME) {
        hasLogo = true
      } else {
        errors.push(`${relAddrDir}/${file}: unexpected file in token directory`)
      }
    }

    if (!hasInfo) {
      errors.push(`${relAddrDir}: missing info.json`)
      continue
    }

    const parsedJson = readJsonFile(
      path.join(addrDir, 'info.json'),
      `${relAddrDir}/info.json`,
      errors,
    )
    if (parsedJson === undefined) continue

    const result = tokenInfoSchema.safeParse(parsedJson)
    if (!result.success) {
      errors.push(...formatZodIssues(`${relAddrDir}/info.json`, result.error))
      continue
    }

    const published: PublishedToken = { type: result.data.type }
    if (result.data.description !== undefined) published.description = result.data.description
    if (result.data.links !== undefined) published.links = result.data.links

    if (hasLogo) {
      const logoAbs = path.join(addrDir, LOGO_FILENAME)
      const bytes = readFileSync(logoAbs)
      const logoErrors = validateSvg(bytes)
      for (const msg of logoErrors) {
        errors.push(`${relAddrDir}/${LOGO_FILENAME}: ${msg}`)
      }
      if (logoErrors.length === 0) {
        const outRelPath = `logos/${entry.name}.${contentHash8(bytes)}.svg`
        published.logo = outRelPath
        logos.push({ srcPath: logoAbs, outRelPath })
      }
    }

    tokens[entry.name] = published
  }

  return { tokens, logos }
}

async function jsonRpc(
  rpcUrl: string,
  method: string,
  params: unknown[],
  fetchFn: typeof fetch,
): Promise<string> {
  const res = await fetchFn(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = (await res.json()) as { result?: unknown; error?: { message?: string } }
  if (body.error) throw new Error(body.error.message ?? 'RPC error')
  if (typeof body.result !== 'string') throw new Error('unexpected RPC result')
  return body.result
}

async function verifyContracts(
  tokenAddrs: string[],
  rpcUrl: string,
  fetchFn: typeof fetch,
  errors: string[],
): Promise<void> {
  if (tokenAddrs.length === 0) return

  try {
    const hexId = await jsonRpc(rpcUrl, 'eth_chainId', [], fetchFn)
    const remoteId = Number.parseInt(hexId, 16)
    if (remoteId !== MAINNET_CHAIN_ID) {
      errors.push(`RPC ${rpcUrl} answered chain id ${remoteId}, expected ${MAINNET_CHAIN_ID}`)
      return
    }
  } catch (err) {
    errors.push(`failed to query eth_chainId from ${rpcUrl} (${(err as Error).message})`)
    return
  }

  for (let i = 0; i < tokenAddrs.length; i += RPC_CONCURRENCY) {
    const batch = tokenAddrs.slice(i, i + RPC_CONCURRENCY)
    await Promise.all(
      batch.map(async (addr) => {
        try {
          const code = await jsonRpc(rpcUrl, 'eth_getCode', [addr, 'latest'], fetchFn)
          if (!/^0x[0-9a-fA-F]{2,}$/.test(code)) {
            errors.push(`tokens/${addr}: no contract bytecode found on chain`)
          }
        } catch (err) {
          errors.push(`tokens/${addr}: eth_getCode failed (${(err as Error).message})`)
        }
      }),
    )
  }
}

export async function loadAndValidate(
  rootDir: string,
  options: ValidateOptions = {},
): Promise<ValidationResult> {
  const errors: string[] = []
  const { tokens, logos } = validateTokensDir(path.join(rootDir, 'tokens'), errors)
  const manifest: TokenManifest = { chainId: MAINNET_CHAIN_ID, tokens }

  if (options.checkChain && errors.length === 0) {
    await verifyContracts(
      Object.keys(tokens),
      options.rpcUrl ?? MAINNET_RPC,
      options.fetchFn ?? fetch,
      errors,
    )
  }

  return { manifest, logos, errors }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const checkChain = process.argv.includes('--check-chain')
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const result = await loadAndValidate(rootDir, { checkChain })

  if (result.errors.length > 0) {
    for (const err of result.errors) console.error(`ERROR ${err}`)
    process.exit(1)
  }

  const tokenCount = Object.keys(result.manifest.tokens).length
  console.log(`OK ${tokenCount} tokens (${result.logos.length} logos)`)
}
