"""Approximate accent / semantic pixel share per screenshot (docs/ui-craft.md §2, §6.2)."""

import glob
import json
import os
import sys

import numpy as np
from PIL import Image


def near(px, color, tol):
    c = np.array(color, dtype=np.float32)
    return np.sqrt(((px - c) ** 2).sum(axis=1)) <= tol


def analyze(path):
    im = Image.open(path).convert("RGB")
    px = np.asarray(im).astype(np.float32).reshape(-1, 3)
    total = float(px.shape[0])
    accent = (
        near(px, (208, 138, 75), 38)
        | near(px, (227, 165, 103), 34)
        | near(px, (224, 154, 90), 34)
    )
    success = near(px, (95, 185, 138), 34) | near(px, (126, 205, 163), 30) | near(px, (134, 211, 166), 26)
    danger = near(px, (224, 112, 95), 34) | near(px, (236, 139, 125), 30) | near(px, (240, 149, 138), 30)
    warn = near(px, (212, 160, 73), 30) | near(px, (224, 179, 106), 26)
    diff_add = near(px, (23, 42, 32), 11) | near(px, (35, 54, 47), 11)
    diff_del = near(px, (51, 30, 28), 11) | near(px, (64, 42, 41), 11)
    semantic = (success | danger | warn | diff_add | diff_del) & ~accent
    chroma = (px.max(axis=1) - px.min(axis=1)) > 22
    return {
        "file": os.path.basename(path),
        "accentPct": round(float(accent.sum()) / total * 100, 3),
        "semanticPct": round(float(semantic.sum()) / total * 100, 3),
        "semanticNoDiffPct": round(float(((success | danger | warn) & ~accent).sum()) / total * 100, 3),
        "chromaticPct": round(float(chroma.sum()) / total * 100, 3),
    }


def main():
    folder = sys.argv[1] if len(sys.argv) > 1 else "experiments/shell/ui-craft/after"
    rows = [analyze(p) for p in sorted(glob.glob(os.path.join(folder, "*.png")))]
    print(json.dumps(rows, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
