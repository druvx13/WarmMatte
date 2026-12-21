# Warm Matte Film — Offline Color-Grading Camera & Editor

A self-contained, browser-only web application in pure hand-written HTML, CSS, and ES5 JavaScript with zero frameworks, zero libraries, zero build step, and zero external dependencies.

## Features
- **Input sources:** Upload any JPEG/PNG/WebP image, capture directly via mobile camera (`<input type="file" accept="image/*" capture="environment">`), use the live camera preview (`getUserMedia` with legacy vendor-prefix fallbacks), or load the built-in offline test chart.
- **Two color pipelines:**
  - **3D LUT (default):** 33³ RGB LUT with trilinear interpolation (WebGL 2D strip-atlas shader on GPU, or chunked trilinear loop on Canvas 2D CPU). Synthesized in-memory from the measured specification tables, with an option to load any external `.cube` file (such as `filter.cube` or the original `snapchat_filter_v2.cube`).
  - **Parametric (fast):** 1D 256-entry tone curve LUTs with centered cross-channel mixing.
- **Optional adjustments:** Pre/post Warm/Cool, Contrast, Extra Matte Lift, and Saturation controls.
- **Comparison:** Split slider, Side-by-Side view, and After-Only view.
- **Safe exports:** JPEG/PNG downloads via `toBlob` + `URL.createObjectURL` + `<a download>`, falling back to `toDataURL`, and finally an inline `<img>` with long-press / right-click save instructions. Includes a separate **Export Full Resolution** action.
- **Offline & lightweight:** 18.8 KB gzipped initial payload (`index.html` + `style.css` + `app.js`).

## File Structure
- `index.html` — Semantic, accessible HTML shell with `<noscript>` fallback.
- `style.css` — Mobile-first CSS with legacy fallbacks before CSS variables and flex rules.
- `app.js` — Pure ES5 application logic (camera, upload, WebGL + chunked Canvas 2D, `.cube` parser, downloads).
- `filter.cube` — Standalone 33³ Adobe/Resolve `.cube` 3D LUT synthesized from `filter_specification.txt`.
- `generate_cube.py` — Deterministic generator script for `filter.cube`.
- `FILTER.md`, `COMPATIBILITY.md`, `PERFORMANCE.md`, `CHANGELOG.md` — Technical documentation.

## Usage
1. Open `index.html` directly in any browser, or serve the directory from any static host (note: live `getUserMedia` camera access requires `https://` or `localhost` on modern browsers; `file://` still works for uploads and `<input capture>`).
2. Choose **Upload Photo** or **Live Camera**.
3. Pick **3D LUT** (default) or **Parametric**, adjust **Max Processing Size** for older devices, and compare before/after.
4. Click **Download JPEG**, **Download PNG**, or **Export Full Resolution**.

## Deployment
Copy `index.html`, `style.css`, `app.js`, and optionally `filter.cube` to any static host (GitHub Pages, Netlify, Cloudflare Pages, Nginx, or S3). No build step required.
