# Changelog (`CHANGELOG.md`)

## 1.0.0 — 2026-12-21
- Initial release of **Warm Matte Film — Offline Filter Tool**.
- Added zero-dependency, ES5-compatible `index.html`, `style.css`, and `app.js`.
- Synthesized 33³ `filter.cube` and `generate_cube.py` from `filter_specification.txt` (Parts 3.1 & 3.2).
- Implemented dual pipelines: 3D LUT (WebGL 1 strip-atlas shader + Canvas 2D trilinear loop) and Parametric (1D curves + cross-channel bleed).
- Added modern + legacy `getUserMedia` camera capture with `<input type="file" accept="image/*" capture="environment">` fallback.
- Added chunked CPU processing with progress bar, configurable downscaling, before/after split & side-by-side comparison, custom `.cube` loader, and multi-tier download fallbacks.
- Added complete documentation (`README.md`, `FILTER.md`, `COMPATIBILITY.md`, `PERFORMANCE.md`, `CHANGELOG.md`).
