import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { MAX_SVG_BYTES } from './schema.ts'

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'title',
  'desc',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'mask',
  'pattern',
  'symbol',
  'use',
  'filter',
  'feGaussianBlur',
  'feOffset',
  'feBlend',
  'feColorMatrix',
  'feComponentTransfer',
  'feFuncR',
  'feFuncG',
  'feFuncB',
  'feFuncA',
  'feComposite',
  'feFlood',
  'feMerge',
  'feMergeNode',
  'feDropShadow',
])

const TEXT_ALLOWED_TAGS = new Set(['title', 'desc'])
const LOCAL_REF_RE = /^#[A-Za-z_][\w.-]*$/
const URL_CALL_RE = /url\(\s*([^)]+?)\s*\)/gi
const FORBIDDEN_SCHEME_RE = /(?:https?:|data:|javascript:|vbscript:|\/\/|&#)/i
const FORBIDDEN_XML_PROLOG_RE = /<!(?:DOCTYPE|ENTITY|\[CDATA\[)|<\?xml-stylesheet/i
const VIEWBOX_SPLIT_RE = /[\s,]+/

const svgParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  allowBooleanAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: false,
  ignoreDeclaration: false,
  ignorePiTags: false,
  commentPropName: '#comment',
})

type OrderedNode = Record<string, unknown>

function parseSquareViewBox(raw: unknown): string | null {
  if (typeof raw !== 'string') return 'root <svg> must declare a viewBox'
  const parts = raw.trim().split(VIEWBOX_SPLIT_RE).map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return `invalid viewBox "${raw}"`
  }
  const width = parts[2]!
  const height = parts[3]!
  if (width <= 0 || height <= 0) return `viewBox dimensions must be positive ("${raw}")`
  if (width !== height) return `viewBox must be square, got ${width}x${height}`
  return null
}

function validateSvgAttr(tag: string, name: string, value: string, errors: string[]): void {
  const lower = name.toLowerCase()
  if (lower.startsWith('on')) {
    errors.push(`disallowed event attribute "${name}" on <${tag}>`)
    return
  }
  if (lower === 'style') {
    errors.push(`disallowed "style" attribute on <${tag}>, use presentation attributes instead`)
    return
  }
  if (lower === 'href' || lower === 'xlink:href') {
    if (!LOCAL_REF_RE.test(value.trim())) {
      errors.push(`attribute "${name}" on <${tag}> must be a local #id reference`)
    }
    return
  }
  if (lower === 'xmlns' || lower === 'xmlns:xlink') {
    const expected = lower === 'xmlns' ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xlink'
    if (value !== expected) errors.push(`disallowed XML namespace "${name}=${value}" on <${tag}>`)
    return
  }
  if (lower.includes(':') && lower !== 'xml:space') {
    errors.push(`disallowed namespaced attribute "${name}" on <${tag}>`)
    return
  }
  if (FORBIDDEN_SCHEME_RE.test(value)) {
    errors.push(`disallowed external or encoded reference in "${name}" on <${tag}>`)
    return
  }
  for (const match of value.matchAll(URL_CALL_RE)) {
    const target = match[1]?.trim().replace(/^['"]|['"]$/g, '') ?? ''
    if (!LOCAL_REF_RE.test(target)) {
      errors.push(`url() in "${name}" on <${tag}> must reference a local #id`)
    }
  }
}

function walkSvgNodes(nodes: OrderedNode[], parentTag: string | null, errors: string[]): void {
  for (const node of nodes) {
    const tag = Object.keys(node).find((k) => k !== ':@')
    if (!tag || tag === '#comment') continue
    if (tag === '#text') {
      const text = String(node[tag] ?? '').trim()
      if (text && (!parentTag || !TEXT_ALLOWED_TAGS.has(parentTag))) {
        errors.push(`unexpected text content inside <${parentTag ?? 'root'}>`)
      }
      continue
    }
    if (!ALLOWED_SVG_TAGS.has(tag)) {
      errors.push(`disallowed SVG element <${tag}>`)
      continue
    }
    const attrs = (node[':@'] ?? {}) as Record<string, string>
    for (const [name, value] of Object.entries(attrs)) {
      validateSvgAttr(tag, name, String(value), errors)
    }
    const children = node[tag]
    if (Array.isArray(children)) {
      walkSvgNodes(children as OrderedNode[], tag, errors)
    }
  }
}

export function validateSvg(bytes: Uint8Array): string[] {
  if (bytes.byteLength === 0) return ['SVG file is empty']
  if (bytes.byteLength > MAX_SVG_BYTES) {
    return [`SVG exceeds ${MAX_SVG_BYTES} bytes (${bytes.byteLength} bytes)`]
  }
  if (bytes.includes(0)) return ['SVG contains null bytes']

  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return ['SVG is not valid UTF-8']
  }

  if (FORBIDDEN_XML_PROLOG_RE.test(text)) {
    return ['SVG must not contain DOCTYPE, ENTITY, CDATA, or xml-stylesheet declarations']
  }

  const valid = XMLValidator.validate(text, { allowBooleanAttributes: false })
  if (valid !== true) {
    return [`malformed XML: ${valid.err.msg}`]
  }

  const parsed = svgParser.parse(text) as OrderedNode[]
  const rootNodes = parsed.filter((node) => {
    const key = Object.keys(node).find((k) => k !== ':@')
    return key !== '?xml' && key !== '#comment'
  })

  if (rootNodes.length !== 1 || !('svg' in rootNodes[0]!)) {
    return ['SVG must have a single root <svg> element']
  }

  const errors: string[] = []
  const rootAttrs = (rootNodes[0]![':@'] ?? {}) as Record<string, string>
  const viewBoxErr = parseSquareViewBox(rootAttrs['viewBox'])
  if (viewBoxErr) errors.push(viewBoxErr)

  walkSvgNodes(rootNodes, null, errors)
  return errors
}
