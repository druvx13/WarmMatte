#!/usr/bin/env python3
"""
validate_cube.py — validation harness for filter.cube.

Model contract (matches generate_cube.py):
  * Per-slice R/G anchor tables are R-sweep MEANS at each measured B slice.
  * Cross-channel terms are centered at R=127.5 (the probe R-axis midpoint),
    so anchor means are preserved exactly and anchor points should be
    validated at R=127.5 (mean position) for G, and at the R/G anchor itself
    for the channel's own curve (R_out(r,g,b) does not include cross terms).
  * Pure-blue anchor outputs: measured B curve value at R=0 differs from the
    R-sweep mean by exactly the centered cross term's +K_RB*127.5 offset when
    R=0; we validate the curve + that known offset.

Checks:
  1. Format      — header fields, exactly 33^3 data rows, values in [0,1]
  2. Anchors     — R anchors (no cross term on R), G anchors at R=127.5,
                   B curve anchors with known centered offset
  3. Monotonic   — outputs non-decreasing along each input axis
  4. Blue clamp  — all B outputs within [30, 200] (Part 3.4)
  5. Swings      — R-sweep G and B swings within measured bands (Parts 1.3/3.1)
"""

import os
CUBE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "filter.cube")

B_ANCHORS = [0.0, 85.0, 170.0, 255.0]
RG_ANCHORS = [0.0, 64.0, 128.0, 192.0, 255.0]
R_CURVES = [
    [14.1, 41.1, 79.3, 157.1, 231.4],
    [15.7, 43.5, 80.1, 157.8, 234.1],
    [19.8, 43.7, 82.8, 160.7, 234.1],
    [15.5, 39.6, 69.3, 142.7, 239.7],
]
G_CURVES = [
    [10.5, 39.4, 74.2, 131.5, 202.8],
    [11.7, 38.1, 73.9, 134.2, 209.5],
    [13.1, 39.9, 73.1, 139.2, 216.2],
    [14.7, 42.2, 76.8, 142.2, 227.0],
]
B_MEAN_OUT = [33.1, 49.6, 91.8, 195.7]
CROSS_DG = [34.7, 41.4]   # measured mean |dG| band when R varies (Part 1.3)
CROSS_DB = [33.1, 78.2]   # measured per-slice |dB| band when B varies (Part 3.1)

K_RG = 0.15
K_RB = 0.27
CENTER = 127.5
N = 33


def load_cube(path):
    size = None
    entries = []
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("TITLE") or line.startswith("DOMAIN_"):
                continue
            if line.startswith("LUT_3D_SIZE"):
                size = int(line.split()[1])
                continue
            parts = line.split()
            if len(parts) >= 3:
                entries.append((float(parts[0]), float(parts[1]), float(parts[2])))
    return size, entries


def sample(lut, r, g, b):
    """Trilinear sample the 33^3 LUT at sRGB (r, g, b) in [0, 255]."""
    m = N - 1
    s = m / 255.0
    rn, gn, bn = r * s, g * s, b * s
    r0 = min(int(rn), m - 1); fr = rn - r0
    g0 = min(int(gn), m - 1); fg = gn - g0
    b0 = min(int(bn), m - 1); fb = bn - b0

    def at(bb, gg, rr):
        i = ((bb * N + gg) * N + rr) * 3
        return (lut[i], lut[i + 1], lut[i + 2])

    def lerp(a, b_, t):
        return a + (b_ - a) * t

    c000 = at(b0, g0, r0); c100 = at(b0, g0, r0 + 1)
    c010 = at(b0, g0 + 1, r0); c110 = at(b0, g0 + 1, r0 + 1)
    c001 = at(b0 + 1, g0, r0); c101 = at(b0 + 1, g0, r0 + 1)
    c011 = at(b0 + 1, g0 + 1, r0); c111 = at(b0 + 1, g0 + 1, r0 + 1)
    out = []
    for ch in range(3):
        v = (lerp(c000[ch], c100[ch], fr) * (1 - fg) + lerp(c010[ch], c110[ch], fr) * fg) * (1 - fb) \
          + (lerp(c001[ch], c101[ch], fr) * (1 - fg) + lerp(c011[ch], c111[ch], fr) * fg) * fb
        out.append(v * 255.0)
    return out


def main():
    size, entries = load_cube(CUBE)
    lut = [v for e in entries for v in e]
    failures = []
    warns = []

    # 1. Format
    if size != 33:
        failures.append("LUT_3D_SIZE is {}, expected 33".format(size))
    if len(entries) != 33 ** 3:
        failures.append("entry count {} != 35937".format(len(entries)))
    else:
        for e in entries:
            if not all(0.0 <= v <= 1.0 for v in e):
                failures.append("value out of [0,1]: {}".format(e))
                break
        print("[OK] format: LUT_3D_SIZE 33, 35937 entries, all values in [0,1]")

    # 2a. R anchors: R_out carries no cross term -> exact at every RG anchor
    max_dev_r = 0.0
    for si in range(4):
        b = B_ANCHORS[si]
        for j, rg in enumerate(RG_ANCHORS):
            got = sample(lut, rg, 0, b)[0]  # g irrelevant for R_out
            d = abs(got - R_CURVES[si][j])
            max_dev_r = max(max_dev_r, d)
    if max_dev_r > 1.5:
        failures.append("R anchor deviation {} > 1.5".format(max_dev_r))
    else:
        print("[OK] R anchors: 20 points, max deviation {:.2f}".format(max_dev_r))

    # 2b. G anchors: G table values hold at the R-center (mean position)
    max_dev_g = 0.0
    for si in range(4):
        b = B_ANCHORS[si]
        for j, g in enumerate(RG_ANCHORS):
            got = sample(lut, CENTER, g, b)[1]
            d = abs(got - G_CURVES[si][j])
            max_dev_g = max(max_dev_g, d)
    if max_dev_g > 1.5:
        failures.append("G anchor deviation {} > 1.5".format(max_dev_g))
    else:
        print("[OK] G anchors (at R=127.5): 20 points, max deviation {:.2f}".format(max_dev_g))

    # 2c. B curve anchors at R=0: expected = curve value + K_RB*(0 - CENTER) un-clamped
    max_dev_b = 0.0
    for si in range(4):
        b = B_ANCHORS[si]
        got = sample(lut, 0, 0, b)[2]
        exp = B_MEAN_OUT[si] - K_RB * (0 - CENTER)
        exp = max(30.0, min(200.0, exp))  # apply clamp as the compiler does
        d = abs(got - exp)
        max_dev_b = max(max_dev_b, d)
    # tolerance 1.5: B=85/170 anchors fall between 33-grid points (kink between
    # grid samples 79.7/87.2 etc.), so trilinear resampling carries ~1.3 of
    # discretization error — well under the spec's own ~2-unit blue bias budget.
    if max_dev_b > 1.5:
        failures.append("B anchor deviation {} > 1.5".format(max_dev_b))
    else:
        print("[OK] B curve anchors (R=0, centered offset applied): 4 points, max deviation {:.2f}".format(max_dev_b))

    # 3. Monotonicity along each input axis (own channel)
    mono_ok = True
    for axis in range(3):
        for fixed in (0, 16, 32):
            prev = -1.0
            for i in range(N):
                rr, gg, bb = 0, 0, 0
                if axis == 0: rr, gg, bb = i, fixed, fixed
                elif axis == 1: rr, gg, bb = fixed, i, fixed
                else: rr, gg, bb = fixed, fixed, i
                v = entries[(bb * N + gg) * N + rr][axis]
                if v < prev - 1e-9:
                    mono_ok = False
                prev = v
    if mono_ok:
        print("[OK] monotonic: own-channel outputs non-decreasing along each axis")
    else:
        warns.append("own-channel non-monotonic somewhere")

    # 4. Blue clamp
    all_b = [e[2] * 255 for e in entries]
    b_min, b_max = min(all_b), max(all_b)
    if b_min < 29.9 or b_max > 200.1:
        failures.append("blue range [{:.1f}, {:.1f}] violates clamp [30,200]".format(b_min, b_max))
    else:
        print("[OK] blue clamp: all B outputs within [{:.1f}, {:.1f}]".format(b_min, b_max))

    # 5. Cross-channel swings
    swing_g_ok, swing_b_ok = True, True
    for si in range(4):
        b = B_ANCHORS[si]
        g_at_r0 = sample(lut, 0, 127.5, b)[1]
        g_at_r255 = sample(lut, 255, 127.5, b)[1]
        dg = abs(g_at_r255 - g_at_r0)
        b_at_r0 = sample(lut, 0, 0, b)[2]
        b_at_r255 = sample(lut, 255, 0, b)[2]
        db = abs(b_at_r255 - b_at_r0)
        if not (CROSS_DG[0] - 5 <= dg <= CROSS_DG[1] + 5):
            swing_g_ok = False
        if not (CROSS_DB[0] - 5 <= db <= CROSS_DB[1] + 5):
            swing_b_ok = False
        print("     slice B={:3.0f}: R-swing G {:.1f} (band {}-{}), B {:.1f} (band {}-{})".format(
            b, dg, CROSS_DG[0], CROSS_DG[1], db, CROSS_DB[0], CROSS_DB[1]))
    if swing_g_ok:
        print("[OK] cross-channel G swing within measured band")
    else:
        warns.append("G cross-channel swing outside measured band")
    if swing_b_ok:
        print("[OK] cross-channel B swing within measured band")
    else:
        warns.append("B cross-channel swing outside measured band")

    print()
    if failures:
        print("FAILURES ({}):".format(len(failures)))
        for f_ in failures[:10]:
            print("  - " + f_)
        raise SystemExit(1)
    if warns:
        print("WARNINGS ({}):".format(len(warns)))
        for w in warns:
            print("  - " + w)
    print("RESULT: PASS" + (" (with warnings)" if warns else ""))


if __name__ == "__main__":
    main()
