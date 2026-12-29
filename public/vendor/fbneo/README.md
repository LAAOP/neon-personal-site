# FinalBurn Neo · Neo Geo Single-Threaded WASM (self-hosted vendor)

- **Package**: `@mantou/fbneo` v0.0.4 (`fbneo-neogeo.js` + `fbneo-neogeo.wasm`)
- **Upstream**: https://github.com/finalburnneo/FBNeo & https://github.com/mantou132/nesbox
- **License**: FinalBurn Neo non-commercial open-source license (see `LICENSE.md` and upstream `src/license.txt`)
- **Characteristics**:
  - Single-threaded Emscripten ESM build (zero `SharedArrayBuffer`, zero `Atomics`, zero `eval` / `new Function`).
  - Works on both plain HTTP and HTTPS contexts with `script-src 'self' 'wasm-unsafe-eval'`.
  - Dedicated Neo Geo MVS/AES driver subset (~2.08 MB `.wasm`), supporting `mslug` / `mslug2` / `mslugx` / `mslug3` / `kof97` / `kof98` and other Neo Geo ROMs provided locally by the user alongside `neogeo.zip` BIOS (zero copyrighted ROM/BIOS hosted on server).
