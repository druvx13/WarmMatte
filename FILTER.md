# Filter Specification & Implementation (`FILTER.md`)

## Character
The target effect (from `filter_specification.txt`) is a **purely per-pixel color-grading transform** with no spatial components (no vignette, no bloom, no grain, no facial mask):
- **Black lift:** R `+14`, G `+12`, B `+33` (0–255 scale)
- **White ceiling:** R `~235` (92%), G `~210` (82%), B `~196` (77%)
- **Blue clamp:** compressed into roughly `[30, 200]`
- **S-curve contrast:** shadow slope `~0.42`, midtone `~0.56`, upper-mid boost `~1.20` (knee `~180–200`), highlight slope `~1.27` (R) / `~1.16` (G)
- **Cross-channel mixing:** non-trivial `R→G` bleed (`~40` mean shift across R, `~0.15` order estimate) and `R→B` bleed (`~59–78`, `~0.23–0.31` order estimate), reducing overall saturation.

## Measured Tables (Synthesized into `filter.cube` & `app.js`)
Per-slice curves from `filter_specification.txt` Part 3.1 & 3.2:
- `B_in = 0`: R `[14.1, 41.1, 79.3, 157.1, 231.4]`, G `[10.5, 39.4, 74.2, 131.5, 202.8]`, B mean `33.1`
- `B_in = 85`: R `[15.7, 43.5, 80.1, 157.8, 234.1]`, G `[11.7, 38.1, 73.9, 134.2, 209.5]`, B mean `49.6`
- `B_in = 170`: R `[19.8, 43.7, 82.8, 160.7, 234.1]`, G `[13.1, 39.9, 73.1, 139.2, 216.2]`, B mean `91.8`
- `B_in = 255`: R `[15.5, 39.6, 69.3, 142.7, 239.7]`, G `[14.7, 42.2, 76.8, 142.2, 227.0]`, B mean `195.7`

## Validation & Limitations
- **Synthesized LUT note:** Because the original binary `snapchat_filter_v2.cube` file was not attached, both `filter.cube` and the in-memory 33³ LUT in `app.js` are deterministically synthesized from the measured anchor tables above. Users who possess the original `.cube` file can load it directly via **Load .cube**.
- **Reference validation (from spec):** 4-slice LUT reproduced the original export to 1.4% mean absolute error (`3.52/255`), SSIM `0.9952`, with `~2.3` blue-channel mean bias due to 4 B-slices.
- **Color space:** Assumes sRGB input and sRGB output. Convert Display P3 or Adobe RGB images to sRGB before loading for accurate results.
- **Sharpness not replicated:** The spec notes social-app exports are softened by internal downscale+re-encode (`720×1280 → 1440×2560`). That blur is intentionally omitted so output remains crisp.
