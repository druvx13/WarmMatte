# Performance & Memory Guide (`PERFORMANCE.md`)

## Measured Initial Payload
| File | Raw Size | Gzipped Size | Loaded on Startup? |
| --- | ---: | ---: | --- |
| `index.html` | 14,473 B | 4,027 B | Yes |
| `style.css` | 12,281 B | 2,778 B | Yes |
| `app.js` | 48,195 B | 12,428 B | Yes |
| **Total initial app** | **74,949 B (~73.2 KB)** | **19,233 B (~18.8 KB)** | **Yes** |
| `filter.cube` (optional external) | 970,536 B (~947.8 KB) | 170,026 B (~166.0 KB) | No (optional) |

Synthesizing the 33³ RGB LUT in memory from the compact measured anchor tables avoids downloading ~948 KB on initial page load while keeping full 33³ trilinear precision.

## Runtime Optimizations
- **GPU preference:** WebGL 1 2D strip-atlas LUT shader performs hardware bilinear R/G sampling and a single Z mix per pixel.
- **Chunked CPU fallback:** Canvas 2D processes ~80,000 pixels per `setTimeout(0)` slice, keeping the UI responsive and updating a live ARIA progress bar.
- **Safe downscaling:** Modern phone photos (e.g. `4000×3000`, 12 MP ≈ 48 MB RGBA buffer) are downscaled to **1600 px** max dimension by default (configurable to **1280 px**, **2048 px**, or **Original**).
- **Memory release:** Temporary offscreen canvases are explicitly cleared (`canvas.width = 0; canvas.height = 0;`) after snapshots/exports, and revoked object URLs are freed after download.
- **Live camera throttling:** Preview renders at max 640 px (WebGL) or 360 px (Canvas 2D) using `requestAnimationFrame` with a `66 ms` (~15 fps) `setTimeout` fallback.
