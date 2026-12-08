import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildAssets } from './build.ts'
import { validateSvg } from './image.ts'
import { MAINNET_CHAIN_ID, MAX_DESCRIPTION_LENGTH, MAX_SVG_BYTES } from './schema.ts'
import { loadAndValidate } from './validate.ts'

const ADDR_A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const ADDR_B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'numen-assets-test-'))
  tempDirs.push(dir)
  return dir
}

function writeTree(root: string, files: Record<string, string | Uint8Array>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }
}

function makeSvgOfSize(totalBytes: number): Uint8Array {
  const prefix = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M0 0"/><!--'
  const suffix = '--></svg>'
  const padLen = totalBytes - Buffer.byteLength(prefix) - Buffer.byteLength(suffix)
  if (padLen < 0) throw new Error('target size too small')
  return Buffer.from(`${prefix}${'a'.repeat(padLen)}${suffix}`, 'utf8')
}

const VALID_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><title>Token</title><defs><linearGradient id="g"><stop offset="0%" stop-color="#000"/></linearGradient><circle id="c" cx="32" cy="32" r="30"/></defs><use href="#c" fill="url(#g)"/></svg>'

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('validateSvg rules', () => {
  it('accepts a square vector SVG with local #id references and title', () => {
    expect(validateSvg(Buffer.from(VALID_SVG, 'utf8'))).toEqual([])
  })

  it('enforces the exact SVG byte size limit', () => {
    expect(validateSvg(makeSvgOfSize(MAX_SVG_BYTES))).toEqual([])
    const tooLarge = validateSvg(makeSvgOfSize(MAX_SVG_BYTES + 1))
    expect(tooLarge).toHaveLength(1)
    expect(tooLarge[0]).toContain(`${MAX_SVG_BYTES}`)
  })

  it('rejects missing, non-square, and non-positive viewBox', () => {
    const noVb = '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="1" cy="1" r="1"/></svg>'
    const rectVb = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 101"></svg>'
    const zeroVb = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 0"></svg>'

    expect(validateSvg(Buffer.from(noVb))).toEqual(['root <svg> must declare a viewBox'])
    expect(validateSvg(Buffer.from(rectVb))).toEqual(['viewBox must be square, got 100x101'])
    expect(validateSvg(Buffer.from(zeroVb))).toEqual([
      'viewBox dimensions must be positive ("0 0 0 0")',
    ])
  })

  it.each([
    ['script element', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script></svg>', 'disallowed SVG element <script>'],
    ['foreignObject element', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><foreignObject/></svg>', 'disallowed SVG element <foreignObject>'],
    ['image element', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><image href="#a"/></svg>', 'disallowed SVG element <image>'],
    ['event attribute', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"/>', 'disallowed event attribute "onload"'],
    ['style attribute', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle style="fill:red"/></svg>', 'disallowed "style" attribute'],
    ['DOCTYPE declaration', '<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>', 'DOCTYPE'],
    ['xml-stylesheet PI', '<?xml-stylesheet href="https://evil.example/a.css"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>', 'xml-stylesheet'],
    ['external href', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><use href="https://evil.example/a.svg#x"/></svg>', 'local #id reference'],
    ['custom namespaced attribute smuggling', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><use x:href="/evil.svg#x"/></svg>', 'disallowed namespaced attribute "x:href"'],
    ['non-local url() in fill', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect fill="url(/evil.svg#g)"/></svg>', 'url() in "fill"'],
    ['numeric entity in attribute', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect fill="&#114;ed"/></svg>', 'external or encoded reference'],
    ['malformed XML', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle></svg>', 'malformed XML'],
  ])('rejects unsafe SVG with %s', (_label, xml, expectedFragment) => {
    const errors = validateSvg(Buffer.from(xml, 'utf8'))
    expect(errors.length).toBeGreaterThan(0)
    expect(errors.join('\n')).toContain(expectedFragment)
  })
})

describe('loadAndValidate directory and schema contracts', () => {
  it('returns an empty mainnet manifest when tokens/ does not exist', async () => {
    const dir = makeTempDir()
    const result = await loadAndValidate(dir)
    expect(result).toEqual({
      manifest: { chainId: MAINNET_CHAIN_ID, tokens: {} },
      logos: [],
      errors: [],
    })
  })

  it('loads tokens with optional SVG logos into a sorted manifest', async () => {
    const dir = makeTempDir()
    writeTree(dir, {
      [`tokens/${ADDR_A}/info.json`]: '{"type":"erc20"}',
      [`tokens/${ADDR_B}/info.json`]: '{"type":"erc20"}',
      [`tokens/${ADDR_B}/logo.svg`]: VALID_SVG,
    })

    const result = await loadAndValidate(dir)
    expect(result.errors).toEqual([])
    expect(result.manifest.chainId).toBe(MAINNET_CHAIN_ID)
    expect(Object.keys(result.manifest.tokens)).toEqual([ADDR_A, ADDR_B])
    expect(result.manifest.tokens[ADDR_B]?.logo).toMatch(
      new RegExp(`^logos/${ADDR_B}\\.[0-9a-f]{8}\\.svg$`),
    )
    expect(result.manifest.tokens[ADDR_A]).toEqual({ type: 'erc20' })
  })

  it('enforces token description length boundary and strict info.json schema', async () => {
    const dir = makeTempDir()
    writeTree(dir, {
      [`tokens/${ADDR_A}/info.json`]: JSON.stringify({
        type: 'erc20',
        description: 'x'.repeat(MAX_DESCRIPTION_LENGTH),
        links: { website: 'https://example.org', email: 'team@example.org' },
      }),
      [`tokens/${ADDR_B}/info.json`]: JSON.stringify({
        type: 'erc20',
        description: 'x'.repeat(MAX_DESCRIPTION_LENGTH + 1),
        links: { website: 'http://insecure.example.org' },
        extraField: true,
      }),
    })

    const result = await loadAndValidate(dir)
    expect(result.errors.some((e) => e.includes(ADDR_A))).toBe(false)
    expect(result.errors.some((e) => e.includes(`${ADDR_B}/info.json`) && e.includes('description'))).toBe(true)
    expect(result.errors.some((e) => e.includes(`${ADDR_B}/info.json`) && e.includes('links.website'))).toBe(true)
    expect(result.errors.some((e) => e.includes(`${ADDR_B}/info.json`) && e.includes('extraField'))).toBe(true)
  })

  it('rejects non-SVG logos, stray files, and uppercase token folders', async () => {
    const dir = makeTempDir()
    const upperAddr = '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    writeTree(dir, {
      [`tokens/${upperAddr}/info.json`]: '{"type":"erc20"}',
      [`tokens/${ADDR_A}/info.json`]: '{"type":"erc20"}',
      [`tokens/${ADDR_A}/logo.png`]: 'not-allowed',
      [`tokens/${ADDR_A}/notes.txt`]: 'stray',
      'tokens/stray.json': '{}',
    })

    const result = await loadAndValidate(dir)
    expect(result.errors.some((e) => e.includes(upperAddr) && e.includes('lowercase'))).toBe(true)
    expect(result.errors.some((e) => e.includes('logo.png') && e.includes('unexpected file'))).toBe(true)
    expect(result.errors.some((e) => e.includes('notes.txt') && e.includes('unexpected file'))).toBe(true)
    expect(result.errors.some((e) => e.includes('stray.json') && e.includes('unexpected file'))).toBe(true)
  })
})

describe('loadAndValidate --check-chain RPC verification', () => {
  it('verifies token contract bytecode on chain', async () => {
    const dir = makeTempDir()
    writeTree(dir, {
      [`tokens/${ADDR_A}/info.json`]: '{"type":"erc20"}',
      [`tokens/${ADDR_B}/info.json`]: '{"type":"erc20"}',
    })

    const queried: string[] = []
    const mockFetch: typeof fetch = async (_input, init) => {
      const req = JSON.parse(String(init?.body)) as { method: string; params: string[] }
      if (req.method === 'eth_chainId') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x7d1a' }))
      }
      if (req.method === 'eth_getCode') {
        queried.push(req.params[0]!)
        const code = req.params[0] === ADDR_A ? '0x60806040' : '0x'
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: code }))
      }
      throw new Error(`unexpected RPC method ${req.method}`)
    }

    const result = await loadAndValidate(dir, {
      checkChain: true,
      rpcUrl: 'https://rpc.test',
      fetchFn: mockFetch,
    })

    expect(queried.sort()).toEqual([ADDR_A, ADDR_B])
    expect(result.errors).toEqual([`tokens/${ADDR_B}: no contract bytecode found on chain`])
  })

  it('fails when RPC chain id disagrees with mainnet', async () => {
    const dir = makeTempDir()
    writeTree(dir, {
      [`tokens/${ADDR_A}/info.json`]: '{"type":"erc20"}',
    })

    const mockFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }))

    const result = await loadAndValidate(dir, {
      checkChain: true,
      rpcUrl: 'https://rpc.test',
      fetchFn: mockFetch,
    })

    expect(result.errors).toEqual([
      `RPC https://rpc.test answered chain id 1, expected ${MAINNET_CHAIN_ID}`,
    ])
  })
})

describe('buildAssets output contract', () => {
  it('writes tokens.json, content-hashed logo, _headers, and removes stale build files', async () => {
    const dir = makeTempDir()
    const outDir = path.join(dir, 'dist')
    writeTree(dir, {
      [`tokens/${ADDR_A}/info.json`]: '{"type":"erc20"}',
      [`tokens/${ADDR_A}/logo.svg`]: VALID_SVG,
      'dist/stale.txt': 'old artifact',
    })

    await buildAssets(dir, outDir)

    expect(existsSync(path.join(outDir, 'stale.txt'))).toBe(false)
    const headers = readFileSync(path.join(outDir, '_headers'), 'utf8')
    expect(headers).toContain('Access-Control-Allow-Origin: *')
    expect(headers).toContain('/tokens.json')
    expect(headers).toContain('/logos/*')
    expect(headers).toContain('Cache-Control: public, max-age=31536000, immutable')

    const manifest = JSON.parse(readFileSync(path.join(outDir, 'tokens.json'), 'utf8')) as {
      chainId: number
      tokens: Record<string, { logo?: string }>
    }
    expect(manifest.chainId).toBe(MAINNET_CHAIN_ID)
    const logoRel = manifest.tokens[ADDR_A]?.logo
    expect(logoRel).toMatch(new RegExp(`^logos/${ADDR_A}\\.[0-9a-f]{8}\\.svg$`))
    expect(readFileSync(path.join(outDir, logoRel!), 'utf8')).toBe(VALID_SVG)
  })

  it('refuses to write output when validation fails', async () => {
    const dir = makeTempDir()
    const outDir = path.join(dir, 'dist')
    writeTree(dir, {
      [`tokens/${ADDR_A}/info.json`]: '{"type":"invalid"}',
    })

    await expect(buildAssets(dir, outDir)).rejects.toThrow('validation failed')
    expect(existsSync(outDir)).toBe(false)
  })
})
