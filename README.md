# Warm Matte Film — v4

**What is this?** One `index.html` file (200 KB) with the full tool: live
webcam with a graded real-time preview, filter settings (exposure, contrast,
saturation, warmth, grain + presets), custom `.cube` LUT loading, split
before/after compare, and PNG export. Everything is embedded in that single
file: the LUT, the UI, the engine. No dependencies, no server, no internet.

**How to use:** unzip anywhere and open `index.html` in any modern browser.
Double-clicking works (`file://`) — but for the **Live camera** tab you need
`https://` or `localhost` (browsers block camera access on plain `file://`
pages; that's a platform rule, not an app bug). On a phone served over
https, the camera tab gives a real live graded viewfinder.

## The tool

**Photo tab** — open / drag & drop / paste an image (or press **Sample** for
a built-in test chart), then:

- **Presets** — Warm Matte, Matte+, Soft Portrait, Cinematic, Mono Matte.
- **Adjust sliders** — Exposure (±, in stops), Contrast, Saturation, Warmth,
  Grain (deterministic film grain — same pixel, same grain, every run).
- **Grade intensity** — 0–100 % blend between original and full grade.
- **Split compare** — draggable divider (mouse or arrow keys).
- **3D LUT** — load any custom `.cube` file (2³–129³ supported, clamped to
  valid range) or restore the embedded warm-matte 33³ LUT. Drop a `.cube`
  file straight onto the page.
- **Working/export size** — 1024–4096 px; changing it re-grades instantly.
- **Download PNG.**

**Live camera tab** — Start camera, watch the **graded** preview in real
time (LUT + adjust settings + intensity, exactly what the photo tab would
produce), Flip front/rear (front defaults to mirrored, toggle with Mirror
preview), pick 10/15/24 fps, press the shutter to capture a full-resolution
still into the Photo tab. The camera auto-pauses when the tab is hidden.

## Engine

One deterministic CPU path (no WebGL): trilinear interpolation over the
33³ grid → adjust ops → intensity blend. Photo grading is chunked (~14 ms
slices) with a progress bar, so the UI never freezes; a 12 MP image takes
about a second. The intensity slider blends two cached buffers and never
re-runs the LUT; adjust sliders re-grade debounced at 220 ms. The live
preview caps at 720 px and applies the same exact pixel pipeline per frame.

## Verified in a real browser (headless Chromium)

Every claim was executed against the shipped file:

- `file://` load, zero console errors; identity defaults reproduce the
  exact v3 graded pixels (75,127,148 for the reference sky pixel).
- Each adjust slider verified numerically against hand-computed expected
  values: exposure ×2^(v/100), contrast ×(1+v/200) around 128, saturation
  toward luma (0.2126 R + 0.7152 G + 0.0722 B), warmth ±20 units, grain
  deterministic hash — all match (±1 rounding on one channel at most).
- Presets arm the exact slider sets; Warm Matte restores baseline pixels.
- Custom 9³ identity `.cube` loads (badge/name update, pixels come back
  unchanged), restore-embedded returns the warm matte output, a malformed
  `.cube` is rejected with a toast and state stays intact.
- Live camera (fake media stream): preview animates with the grade, the
  full-grade and 50 % intensity frames match hand-computed blends
  ([231,0,30] full, [243,0,15] half for pure red), Flip switches facing
  and mirror defaults, shutter captures full resolution into the Photo tab,
  Stop tears down, and the three error paths (no API / permission denied /
  no camera) all report cleanly.
- Drag & drop, clipboard paste, `.cube` dropped onto the page, invalid
  files rejected, upload, size re-grade at 12 MP, download blob valid,
  no horizontal overflow at 375 px.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | The entire app — UI, embedded 33³ LUT, engine (single file, works offline) |
| `filter.cube` | The compiled LUT itself (33³, 35 937 entries) — for Lightroom/Resolve/Premiere etc. |
| `generate_cube.py` | Deterministic LUT compiler (re-runs reproduce `filter.cube` byte-for-byte) |
| `validate_cube.py` | LUT validation harness (format/anchors/monotonicity/clamp checks) |
| `README.md` | This file |

## The LUT (`filter.cube`)

33³ grid, 35 937 entries, standard Adobe/IRIDAS `.cube` ordering (r fastest,
then g, then b). Black maps to a lifted warm blue-shadow (0.055, 0.116,
0.265); white rolls off to a matte cream instead of clipping. Regenerate
and validate:

```bash
python3 generate_cube.py     # reproduces filter.cube exactly
python3 validate_cube.py     # runs all checks
```

## Compatibility

Any modern browser (Chrome/Edge/Firefox/Safari, desktop or mobile). Camera
needs https or localhost. Keep the working size at 2048 px while comparing,
then switch to 4096 px before download — it re-grades in under a second.
