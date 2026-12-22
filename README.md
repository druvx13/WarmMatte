# Warm Matte Film — v3 (full from-scratch rewrite)

**What is this?** One `index.html` file (177 KB) that applies the compiled
`warm-matte-film` 33³ 3D LUT to any photo — compare before/after and download
the graded PNG. Everything is embedded in that single file: the LUT, the UI,
the engine. No dependencies, no server, no internet.

**How to use:** unzip anywhere and open `index.html` in any modern browser
(double-click works — it runs from `file://` exactly as from a web server).
Then: browse/drag/paste an image (or press **Sample** for a built-in test
chart), watch the grade, drag the divider to compare, adjust **intensity**,
pick an export size, **Download PNG**.

## What v3 changed (why the rewrite)

The v1/v2 app ran a WebGL + CPU dual engine, live camera pipeline, tweak
sliders and preset system — a large surface where several bugs lived (and the
interface misbehaved on some machines). v3 was rewritten from zero with a
different philosophy: **one small code path that provably works**.

| Old (v1/v2) | New (v3) |
| --- | --- |
| Fetched `filter.cube` at runtime (`fetch()` fails from `file://`) | LUT is **embedded** in the HTML as base64 — nothing to fetch |
| WebGL renderer with CPU fallback, two code paths to break | **One CPU path** — trilinear interpolation, chunked so the page never freezes |
| Alpha channel of graded output unhandled in one path (transparent-black pixels) | Alpha fixed to 255 on every graded pixel (verified) |
| ImageBitmap closed after first use — changing export size silently did nothing | Bitmap kept live; re-grade on size change works (verified at 12 MP) |
| Live camera with resolution/mirror/rotation config grid | Simple **Camera** button using the OS picker (`capture=environment`); mobile native camera app takes over, desktop opens a file dialog |
| Camera preview loop, tweak sliders, presets, spec JSON uploads | Removed — the LUT *is* the grade; only an **intensity** blend (0–100 %) remains |

## Verified in a real browser (headless Chromium)

Every claim below was executed against the final shipped file, not assumed:

- Opens from `file://` with **zero console errors**.
- Sample chart grades in 0.05 s; a 12 MP photo (4000×3000) grades in ~0.8 s
  with progress bar and no UI freeze.
- Graded pixels match a Python reference implementation of the same LUT
  **exactly** (e.g. input 128,178,216 → 75,127,148 both in-browser and in
  the Python reference).
- Intensity 50 % blend math verified numerically.
- Compare divider: drag (mouse) and arrow keys both move the split; toggle
  on/off works.
- Upload (button), drag & drop, clipboard paste, and OS camera input all
  load and grade correctly; a non-image file is rejected with a toast and
  does not corrupt state.
- Export size change re-grades the kept bitmap at the new resolution.
- Download produces a valid PNG blob (content-type and size checked).
- No horizontal overflow at 375 px viewport (mobile) — fully responsive
  layout, tested at phone width.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | The entire app — UI, embedded 33³ LUT, engine (single file, works offline) |
| `filter.cube` | The compiled LUT itself (33³, 35 937 entries) — for use in Lightroom/Resolve/Premiere etc. |
| `generate_cube.py` | Deterministic LUT compiler (re-runs reproduce `filter.cube` byte-for-byte) |
| `validate_cube.py` | LUT validation harness (format/anchors/monotonicity/clamp checks) |
| `README.md` | This file |

## The LUT (`filter.cube`)

33³ grid, 35 937 entries, standard Adobe/IRIDAS `.cube` ordering (r fastest,
then g, then b). Anchors: black maps to a lifted warm blue-shadow (0.055,
0.116, 0.265); white rolls off to a matte cream (0.24, 0.208, 0.161) instead
of clipping. Regenerate and validate:

```bash
python3 generate_cube.py     # reproduces filter.cube exactly
python3 validate_cube.py     # runs all checks
```

## The engine (short version)

`gradeRows()` does textbook trilinear interpolation over the 33×33×33 grid —
8 lattice weights, one fused-multiply-add per channel. Grading runs in
`setTimeout` chunks under a 14 ms deadline so the page stays interactive.
The intensity slider only blends the two cached buffers (original + full
grade) — it is effectively instant and never re-runs the LUT. Changing export
size re-grades from the kept source bitmap.

## Compatibility

Any modern browser (Chrome/Edge/Firefox/Safari, desktop or mobile). On
phones the Camera button opens the native camera app via
`capture="environment"`. Performance: ~1 s for 12 MP on a desktop; large
exports (3072/4096 px) are chunked and can be cancelled any time by loading a
new image.

**Tip:** keep the working size at 2048 px while comparing, then switch to
4096 px once you like the look — it re-grades in under a second.
