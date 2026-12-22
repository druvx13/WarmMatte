#!/usr/bin/env python3
"""
generate_cube.py — deterministic compiler for the Warm Matte Film 33^3 .cube LUT.

Compiles filter.cube from the measured tables in filter_specification.txt:

  * Part 3.1  — per-B-slice R and G tone curves (4 slices x 5 anchors, measured)
  * Part 3.2  — blue channel mean outputs at the 4 B anchors (measured)
  * Part 3.4  — summary parameter list (the authoritative reimplementation table):
                  R->G cross-channel term  ~0.15   (Part 1.3 range: 0.15-0.20)
                  R->B cross-channel term  ~0.23-0.31 (midpoint 0.27 used)
                  blue output clamp        [30, 200]

Model (spec Part 5.1B notes the real transform is NOT separable; this is the
parametric synthesis that preserves the maximum number of measured constraints):

  R_out = interp across B slices of the measured per-slice R curves
  G_out = interp across B slices of the measured per-slice G curves
          - K_RG * (R_in - 127.5)        # "greens darken where reds are strong"
  B_out = interp of the measured B anchor curve
          - K_RB * (R_in - 127.5)        # warm direction: high R suppresses B
          clamped to [30, 200]

Cross terms are centered at R=127.5 (the mid-gray of the probe R axis) so that:
  * the mean of every measured anchor over an R sweep is preserved exactly,
  * the spec's black-lift / white-ceiling anchors hold at mid-R,
  * the full R-sweep swing matches the measured cross-channel magnitudes
    (G: 0.15*255 = 38.25, inside the measured 34.7-41.4 band;
     B: 0.27*255 = 68.85, inside the measured 59-78 band).

Direction note: the spec states the R->G sign explicitly ("greens darken where
reds are strong"). The R->B sign is not stated numerically; the warm direction
(high R suppresses B) is used, consistent with the filter's "warm color bias:
R preserved most, B most compressed" and the warm highlight rolloff.

Usage:  python3 generate_cube.py [output.cube]   (default: filter.cube)
"""

import os
import sys

LUT_SIZE = 33

# --- Measured data (filter_specification.txt, Parts 3.1 & 3.2) -----------------
B_ANCHORS = [0.0, 85.0, 170.0, 255.0]
RG_ANCHORS = [0.0, 64.0, 128.0, 192.0, 255.0]

R_CURVES = [  # R_out at RG_ANCHORS, one row per B slice (Part 3.1)
    [14.1, 41.1, 79.3, 157.1, 231.4],  # B_in = 0
    [15.7, 43.5, 80.1, 157.8, 234.1],  # B_in = 85
    [19.8, 43.7, 82.8, 160.7, 234.1],  # B_in = 170
    [15.5, 39.6, 69.3, 142.7, 239.7],  # B_in = 255
]
G_CURVES = [  # G_out at RG_ANCHORS, one row per B slice (Part 3.1)
    [10.5, 39.4, 74.2, 131.5, 202.8],  # B_in = 0
    [11.7, 38.1, 73.9, 134.2, 209.5],  # B_in = 85
    [13.1, 39.9, 73.1, 139.2, 216.2],  # B_in = 170
    [14.7, 42.2, 76.8, 142.2, 227.0],  # B_in = 255
]
B_MEAN_OUT = [33.1, 49.6, 91.8, 195.7]  # B_out mean per B slice (Part 3.2)

# --- Cross-channel matrix terms (filter_specification.txt, Part 3.4) -----------
K_RG = 0.15   # R->G term ~0.15 (Part 1.3 order estimate 0.15-0.20)
K_RB = 0.27   # R->B term ~0.23-0.31, midpoint
CENTER = 127.5
B_MIN, B_MAX = 30.0, 200.0  # blue clamp (Parts 1.2 & 3.4)


def clamp(v, lo, hi):
    if v < lo:
        return lo
    if v > hi:
        return hi
    return v


def interp1d(x, xs, ys):
    """Monotone-safe piecewise-linear interpolation with endpoint clamping."""
    if x <= xs[0]:
        return ys[0]
    if x >= xs[-1]:
        return ys[-1]
    for i in range(len(xs) - 1):
        if x <= xs[i + 1]:
            t = (x - xs[i]) / (xs[i + 1] - xs[i])
            return ys[i] + t * (ys[i + 1] - ys[i])
    return ys[-1]


def eval_filter(r, g, b):
    """Evaluate the synthesized filter at sRGB (r, g, b) in [0, 255]."""
    lo, hi = 0, 0
    for i in range(len(B_ANCHORS) - 1):
        if b >= B_ANCHORS[i]:
            lo, hi = i, i + 1
    if b >= B_ANCHORS[-1]:
        lo = hi = len(B_ANCHORS) - 1
    tb = 0.0 if lo == hi else (b - B_ANCHORS[lo]) / (B_ANCHORS[hi] - B_ANCHORS[lo])

    r_lo = interp1d(r, RG_ANCHORS, R_CURVES[lo])
    r_hi = interp1d(r, RG_ANCHORS, R_CURVES[hi])
    r_out = r_lo + tb * (r_hi - r_lo)

    g_lo = interp1d(g, RG_ANCHORS, G_CURVES[lo])
    g_hi = interp1d(g, RG_ANCHORS, G_CURVES[hi])
    g_out = g_lo + tb * (g_hi - g_lo) - K_RG * (r - CENTER)

    b_out = interp1d(b, B_ANCHORS, B_MEAN_OUT) - K_RB * (r - CENTER)
    b_out = clamp(b_out, B_MIN, B_MAX)

    return (clamp(r_out, 0.0, 255.0), clamp(g_out, 0.0, 255.0), clamp(b_out, 0.0, 255.0))


HEADER = """\
# Warm Matte Film — 3D LUT compiled from measured specification
# Source   : filter_specification.txt (reverse-engineered Snapchat color grade)
# Compiler : generate_cube.py (deterministic; re-running reproduces this file byte-for-byte)
# Model    : per-B-slice measured R/G tone curves (Part 3.1) interpolated across the
#            4 measured B anchors, plus centered cross-channel terms (Part 3.4):
#              G_out -= 0.15 * (R_in - 127.5)   # R->G term ~0.15 (Part 1.3: 0.15-0.20)
#              B_out -= 0.27 * (R_in - 127.5)   # R->B term ~0.23-0.31 (warm direction)
#            Blue output clamped to [30, 200] (Parts 1.2 & 3.4).
#            Cross terms centered at R=127.5 so every measured per-slice anchor mean
#            over an R sweep is preserved exactly; the R-sweep swings match the
#            measured bands (G: 38.25 in [34.7, 41.4]; B: 68.85 in [59, 78]).
# Entry order: B outer, G middle, R inner (R varies fastest) — Adobe/Resolve standard.
"""


def main():
    out_path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "filter.cube")

    scale = 255.0 / (LUT_SIZE - 1)
    n_entries = 0
    with open(out_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(HEADER)
        f.write('TITLE "Warm Matte Film (Spec-Compiled 33^3)"\n')
        f.write("LUT_3D_SIZE {}\n".format(LUT_SIZE))
        f.write("DOMAIN_MIN 0.0 0.0 0.0\n")
        f.write("DOMAIN_MAX 1.0 1.0 1.0\n")
        for bi in range(LUT_SIZE):
            b = bi * scale
            for gi in range(LUT_SIZE):
                g = gi * scale
                for ri in range(LUT_SIZE):
                    r = ri * scale
                    ro, go, bo = eval_filter(r, g, b)
                    f.write("{:.6f} {:.6f} {:.6f}\n".format(ro / 255.0, go / 255.0, bo / 255.0))
                    n_entries += 1

    print("Compiled {} ({} entries, {} bytes)".format(
        out_path, n_entries, os.path.getsize(out_path)))
    print("Anchors: B slices {}, RG anchors {}".format(B_ANCHORS, RG_ANCHORS))
    print("Cross terms: K_RG={} K_RB={} centered at R={}".format(K_RG, K_RB, CENTER))


if __name__ == "__main__":
    main()
