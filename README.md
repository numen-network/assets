# Numen Assets

Canonical off-chain token metadata and SVG logos for Numen mainnet (`32026`). Published statically at https://assets.numen-network.org and consumed by Numen Wallet, Numen Explorer, and ecosystem apps.

On-chain fields such as `name`, `symbol`, and `decimals` belong to the contract and stay out of this repository. Listing a token here provides off-chain metadata only and is not an endorsement.

## Directory Layout

```text
tokens/
  <lowercase-0x-address>/
    info.json               Token type, description, and official links
    logo.svg                Optional square SVG logo
```

## Adding a Token

1. Create `tokens/<lowercase-0x-address>/info.json`.
2. Set `type` to one of `erc20`, `lp`, `erc721`, or `erc1155`. Add optional `description` (up to 500 characters) and `links`.
3. Optionally add a square vector `logo.svg` in the same folder.
4. Run `pnpm validate` locally and open a pull request titled `<Add|Update|Remove> <Name> (<SYMBOL>)`, such as `Add Example Token (EXM)`.

Example `info.json`

```json
{
  "type": "erc20",
  "description": "Short project summary.",
  "links": {
    "website": "https://example.com",
    "x": "https://x.com/example",
    "github": "https://github.com/example"
  }
}
```

Supported link keys are `website`, `whitePaper`, `email`, `github`, `x`, `telegram`, `discord`, `medium`, `reddit`, `facebook`, and `youtube`. Web links require `https://`.

### Logo Requirements

- Format is SVG only, named `logo.svg`.
- Maximum size is 32 KiB with a positive square `viewBox`.
- Only safe vector elements and presentation attributes are permitted. Scripts, event handlers, inline `style` attributes, `<foreignObject>`, `<image>`, and external URLs are rejected.

## Consuming Published Data

The build outputs a single manifest at `https://assets.numen-network.org/tokens.json` with `chainId` (`32026`) and `tokens`.

Logo paths inside `tokens.json` (for example `logos/0x....a1b2c3d4.svg`) are relative to `https://assets.numen-network.org/` and include a content hash for immutable caching.

## Local Commands

```bash
pnpm install
pnpm validate
pnpm validate:chain
pnpm build
pnpm test
```
