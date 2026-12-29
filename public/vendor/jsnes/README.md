# jsnes (self-hosted vendor)

- **Package**: `jsnes` v3.1.0
- **Upstream**: https://github.com/bfirsh/jsnes
- **License**: Apache-2.0 (see `LICENSE`)
- **Bundle**: `jsnes.esm.min.js` — zero-dependency pure-JS ESM wrapper around upstream `dist/jsnes.min.js` (no `eval`, no WASM, compatible with strict `script-src 'self'` CSP).
- **Demo Cartridge**: `neon-pong-2p.nes` — original 24 KB iNES NROM-128 (Mapper 0) 2-player test ROM (CC0 / MIT) built specifically for verifying 60fps PPU rendering, APU audio, and 1P/2P controller netplay.
