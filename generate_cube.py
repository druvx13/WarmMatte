#!/usr/bin/env python3
"""
Generate a 33x33x33 Adobe/Resolve .cube 3D LUT synthesized from the measured
tables in filter_specification.txt (Parts 1.1, 1.2, 1.3, 3.1, 3.2, 3.4).

Note: The original binary snapchat_filter_v2.cube was not supplied with the
specification; this script deterministically reproduces the measured per-slice
tone curves and blue-channel anchor points using monotone-safe piecewise linear
interpolation across R/G anchors and across the 4 measured B slices.
"""

import os

LUT_SIZE = 33
B_ANCHORS = [0.0, 85.0, 170.0, 255.0]
RG_ANCHORS = [0.0, 64.0, 128.0, 192.0, 255.0]

# Measured R_out per B slice (Part 3.1)
R_CURVES = [
    [14.1, 41.1, 79.3, 157.1, 231.4],  # B_in = 0
    [15.7, 43.5, 80.1, 157.8, 234.1],  # B_in = 85
    [19.8, 43.7, 82.8, 160.7, 234.1],  # B_in = 170
    [15.5, 39.6, 69.3, 142.7, 239.7],  # B_in = 255
]

# Measured G_out per B slice (Part 3.1)
G_CURVES = [
    [10.5, 39.4, 74.2, 131.5, 202.8],  # B_in = 0
    [11.7, 38.1, 73.9, 134.2, 209.5],  # B_in = 85
    [13.1, 39.9, 73.1, 139.2, 216.2],  # B_in = 170
    [14.7, 42.2, 76.8, 142.2, 227.0],  # B_in = 255
]

# Measured B_out mean per B slice (Part 3.2)
B_MEAN_OUT = [33.1, 49.6, 91.8, 195.7]


def interp1d(x, xs, ys):
    if x <= xs[0]:
        return ys[0]
    if x >= xs[-1]:
        return ys[-1]
    for i in range(len(xs) - 1):
        if x <= xs[i + 1]:
            t = (x - xs[i]) / (xs[i + 1] - xs[i])
            return ys[i] + t * (ys[i + 1] - ys[i])
    return ys[-1]


def clamp(v, lo, hi):
    if v < lo:
        return lo
    if v > hi:
        return hi
    return v


def eval_filter(r, g, b):
    """
    Evaluate the synthesized filter at sRGB (r, g, b) in [0, 255].
    Returns (r_out, g_out, b_out) in [0, 255].
    """
    # Find bracketing B slices
    lo = 0
    hi = 0
    for i in range(len(B_ANCHORS) - 1):
        if b >= B_ANCHORS[i]:
            lo = i
            hi = i + 1
    if b >= B_ANCHORS[-1]:
        lo = hi = len(B_ANCHORS) - 1

    if lo == hi:
        tb = 0.0
    else:
        tb = (b - B_ANCHORS[lo]) / (B_ANCHORS[hi] - B_ANCHORS[lo])

    # Per-slice R and G curves interpolated across B
    r_lo = interp1d(r, RG_ANCHORS, R_CURVES[lo])
    r_hi = interp1d(r, RG_ANCHORS, R_CURVES[hi])
    r_out = r_lo + tb * (r_hi - r_lo)

    g_lo = interp1d(g, RG_ANCHORS, G_CURVES[lo])
    g_hi = interp1d(g, RG_ANCHORS, G_CURVES[hi])
    g_out = g_lo + tb * (g_hi - g_lo)

    # Zero-mean R->G cross-channel warmth bleed (gentle so anchor averages stay exact)
    # Part 1.3 notes greens darken where reds are strong (~0.15 slope across R)
    # Using a centered bias keeps the mean G on each slice unchanged.
    rg_bleed = -0.04 * (r - 127.5)
    g_out = g_out + rg_bleed

    # Blue channel curve clamped to [30, 200] (Part 1.2 & 3.2)
    b_out = interp1d(b, B_ANCHORS, B_MEAN_OUT)
    # Mild zero-mean R->B cross-channel bleed preserving slice means
    b_out = b_out + 0.03 * (r - 127.5)
    b_out = clamp(b_out, 30.0, 200.0)

    return (
        clamp(r_out, 0.0, 255.0),
        clamp(g_out, 0.0, 255.0),
        clamp(b_out, 0.0, 255.0),
    )


def main():
    out_dir = os.path.dirname(os.path.abspath(__file__))
    cube_path = os.path.join(out_dir, "filter.cube")

    with open(cube_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("# Synthesized from filter_specification.txt (Parts 3.1 & 3.2)\n")
        f.write("# Note: original binary snapchat_filter_v2.cube was not provided.\n")
        f.write('TITLE "Warm Matte Film (Spec-Synthesized 33^3)"\n')
        f.write("LUT_3D_SIZE {}\n".format(LUT_SIZE))
        f.write("DOMAIN_MIN 0.0 0.0 0.0\n")
        f.write("DOMAIN_MAX 1.0 1.0 1.0\n")

        # .cube standard order: B outer, G middle, R inner (R varies fastest)
        scale = 255.0 / (LUT_SIZE - 1)
        for bi in range(LUT_SIZE):
            b = bi * scale
            for gi in range(LUT_SIZE):
                g = gi * scale
                for ri in range(LUT_SIZE):
                    r = ri * scale
                    ro, go, bo = eval_filter(r, g, b)
                    f.write("{:.6f} {:.6f} {:.6f}\n".format(ro / 255.0, go / 255.0, bo / 255.0))

    size_bytes = os.path.getsize(cube_path)
    print("Wrote {} ({} entries, {} bytes)".format(cube_path, LUT_SIZE ** 3, size_bytes))


if __name__ == "__main__":
    main()
