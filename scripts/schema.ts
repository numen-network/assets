import { z } from 'zod'

export const ADDRESS_RE = /^0x[0-9a-f]{40}$/
export const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/

export const MAX_DESCRIPTION_LENGTH = 500
export const MAX_SVG_BYTES = 32 * 1024
export const LOGO_FILENAME = 'logo.svg'

export const MAINNET_CHAIN_ID = 32026
export const MAINNET_RPC = 'https://rpc.numen-network.org'

function isHttpsUrl(raw: string): boolean {
  if (raw !== raw.trim()) return false
  try {
    const url = new URL(raw)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.hostname.includes('.') &&
      !url.hostname.startsWith('.') &&
      !url.hostname.endsWith('.')
    )
  } catch {
    return false
  }
}

const httpsUrlSchema = z.string().refine(isHttpsUrl, 'must be a valid https:// URL')
const emailSchema = z.string().regex(EMAIL_RE, 'must be a valid email address')

const trimmedText = (max: number) =>
  z
    .string()
    .min(1, 'must not be empty')
    .max(max, `must be at most ${max} characters`)
    .refine((s) => s === s.trim(), 'must not have leading or trailing whitespace')

export const tokenTypeSchema = z.enum(['erc20', 'lp', 'erc721', 'erc1155'])
export type TokenType = z.infer<typeof tokenTypeSchema>

export const tokenLinksSchema = z
  .strictObject({
    website: httpsUrlSchema.optional(),
    whitePaper: httpsUrlSchema.optional(),
    email: emailSchema.optional(),
    github: httpsUrlSchema.optional(),
    x: httpsUrlSchema.optional(),
    telegram: httpsUrlSchema.optional(),
    discord: httpsUrlSchema.optional(),
    medium: httpsUrlSchema.optional(),
    reddit: httpsUrlSchema.optional(),
    facebook: httpsUrlSchema.optional(),
    youtube: httpsUrlSchema.optional(),
  })
  .refine((links) => Object.keys(links).length > 0, 'links must not be empty when provided')

export type TokenLinks = z.infer<typeof tokenLinksSchema>

export const tokenInfoSchema = z.strictObject({
  type: tokenTypeSchema,
  description: trimmedText(MAX_DESCRIPTION_LENGTH).optional(),
  links: tokenLinksSchema.optional(),
})

export type TokenInfo = z.infer<typeof tokenInfoSchema>

export interface PublishedToken {
  type: TokenType
  logo?: string
  description?: string
  links?: TokenLinks
}

export interface TokenManifest {
  chainId: number
  tokens: Record<string, PublishedToken>
}
