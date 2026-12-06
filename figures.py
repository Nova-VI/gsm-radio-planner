"""Annotated PNG export of the cell plan (matplotlib, off-screen rendering)."""

from __future__ import annotations

import math
import textwrap
from pathlib import Path
from typing import IO, Any

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.patches import FancyArrowPatch, Polygon  # noqa: E402

from back_end import ALLOCATIONS  # noqa: E402

INK = "#1F2937"
MUTED = "#6B7280"


def fmt_num(value: float, digits: int = 2) -> str:
    """Number in English format (decimal point, comma thousands separator)."""
    return f"{value:,.{digits}f}"


def _tint(hex_color: str, amount: float) -> tuple[float, float, float]:
    """Blend the colour with white (amount = share of white)."""
    r, g, b = (int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5))
    return tuple(c + (1 - c) * amount for c in (r, g, b))


def _hex_vertices(x: float, y: float, radius: float) -> list[tuple[float, float]]:
    return [(x + radius * math.cos(math.radians(90 + 60 * k)),
             y + radius * math.sin(math.radians(90 + 60 * k))) for k in range(6)]


def render_cell_plan(res: dict[str, Any], out: str | Path | IO[bytes], dpi: int = 200) -> None:
    """Draw the hexagonal map from ``back_end.compute`` and write it as PNG to ``out``."""
    p, core, cmap, groups = res["params"], res["core"], res["map"], res["groups"]
    radius = cmap["radius_km"]
    colors = {g["group"]: g["color"] for g in groups}

    fig = plt.figure(figsize=(13, 8.2), dpi=dpi, facecolor="white")
    ax = fig.add_axes((0.04, 0.10, 0.62, 0.76))
    side = fig.add_axes((0.68, 0.10, 0.30, 0.76))
    side.axis("off")

    # Cells (y inverted: row 1 at the top, as in the interface).
    edge_count: dict[tuple, int] = {}
    for cell in cmap["cells"]:
        x, y = cell["x"], -cell["y"]
        verts = _hex_vertices(x, y, radius)
        ax.add_patch(Polygon(verts, closed=True, facecolor=_tint(colors[cell["group"]], 0.35),
                             edgecolor="white", linewidth=1.6))
        ax.text(x, y + radius * 0.12, f"G{cell['group']}", ha="center", va="center",
                fontsize=10, fontweight="bold", color=INK)
        ax.text(x, y - radius * 0.32, f"{len(cell['channels'])} ch.", ha="center", va="center",
                fontsize=6.5, color=INK, alpha=0.75)
        if cell["ref"]:
            for a, b in zip(verts, verts[1:] + verts[:1]):
                key = tuple(sorted((tuple(round(v, 6) for v in a), tuple(round(v, 6) for v in b))))
                edge_count[key] = edge_count.get(key, 0) + 1

    # Reference cluster outline: edges not shared between its cells.
    for (a, b), count in edge_count.items():
        if count == 1:
            ax.plot([a[0], b[0]], [a[1], b[1]], color=INK, linewidth=2.4, solid_capstyle="round")

    # Reuse distance: central cell → nearest co-channel cell.
    center = next(c for c in cmap["cells"] if c["q"] == 0 and c["r"] == 0)
    twins = [c for c in cmap["cells"] if c["group"] == center["group"] and c is not center]
    if twins:
        twin = min(twins, key=lambda c: math.hypot(c["x"] - center["x"], c["y"] - center["y"]))
        arrow = FancyArrowPatch((center["x"], -center["y"]), (twin["x"], -twin["y"]),
                                arrowstyle="<|-|>", mutation_scale=14, color="#B91C1C",
                                linewidth=1.8, shrinkA=6, shrinkB=6, zorder=5)
        ax.add_patch(arrow)
        mx, my = (center["x"] + twin["x"]) / 2, -(center["y"] + twin["y"]) / 2
        ax.text(mx, my, f"D = {fmt_num(core['D_km'])} km", ha="center", va="center", fontsize=9,
                color="#B91C1C", fontweight="bold", zorder=6,
                bbox={"boxstyle": "round,pad=0.3", "fc": "white", "ec": "#B91C1C", "lw": 0.8})

    xs = [c["x"] for c in cmap["cells"]]
    ys = [-c["y"] for c in cmap["cells"]]
    pad = radius * 1.2
    ax.set_xlim(min(xs) - pad, max(xs) + pad)
    ax.set_ylim(min(ys) - pad, max(ys) + pad)
    ax.set_aspect("equal")
    ax.set_xlabel("x (km)", color=MUTED, fontsize=9)
    ax.set_ylabel("y (km)", color=MUTED, fontsize=9)
    ax.tick_params(colors=MUTED, labelsize=8)
    for spine in ax.spines.values():
        spine.set_color("#E5E7EB")

    # Header.
    ok = core["SIR_ok"]
    fig.text(0.04, 0.95, f"Cell plan — cluster N = {p['N']} (i = {res['cluster']['i']}, "
             f"j = {res['cluster']['j']}) · {cmap['rows']} × {cmap['cols']} grid",
             fontsize=16, fontweight="bold", color=INK)
    fig.text(0.04, 0.905,
             f"R = {fmt_num(core['R_km'])} km   ·   D = {fmt_num(core['D_km'])} km   ·   "
             f"SIR = {fmt_num(core['SIR_dB'])} dB ({'≥' if ok else '<'} {fmt_num(p['SIR_min_dB'], 1)} dB: "
             f"{'compliant' if ok else 'non-compliant'})   ·   "
             f"N_f = {p['N_f']} channels, {ALLOCATIONS[p['allocation']].lower()} allocation",
             fontsize=10.5, color="#15803D" if ok else "#B91C1C")

    # Legend: group, colour, exact channel list.
    side.text(0, 1.0, "Frequency groups", fontsize=12, fontweight="bold", color=INK,
              va="top", transform=side.transAxes)
    wrap = 44 if len(groups) <= 9 else 52
    font = 8.5 if len(groups) <= 9 else 7
    y = 0.94
    line_h = 0.026 if len(groups) <= 9 else 0.021
    for g in groups:
        lines = textwrap.wrap(g["label"], wrap) or ["—"]
        side.scatter([0.025], [y - 0.012], s=170, marker="h", transform=side.transAxes,
                     facecolor=_tint(g["color"], 0.35), edgecolor=g["color"], linewidth=1.2,
                     clip_on=False)
        side.text(0.065, y, f"G{g['group']} — {g['count']} channels", fontsize=font + 0.5,
                  fontweight="bold", color=INK, va="top", transform=side.transAxes)
        y -= line_h
        for line in lines:
            side.text(0.065, y, line, fontsize=font, color=MUTED, va="top", transform=side.transAxes)
            y -= line_h * 0.85
        y -= line_h * 0.45
    side.plot([0.0, 0.05], [y - 0.01, y - 0.01], color=INK, linewidth=2.4, transform=side.transAxes)
    side.text(0.065, y + 0.002, "Reference cluster (N cells)", fontsize=font, color=INK,
              va="top", transform=side.transAxes)
    y -= line_h * 1.2
    side.annotate("", xy=(0.05, y - 0.01), xytext=(0.0, y - 0.01), xycoords="axes fraction",
                  arrowprops={"arrowstyle": "<|-|>", "color": "#B91C1C", "lw": 1.5})
    side.text(0.065, y + 0.002, "Co-channel reuse distance", fontsize=font, color=INK,
              va="top", transform=side.transAxes)

    fig.text(0.04, 0.012, f"Nearest co-channel cells on the map: "
             f"{fmt_num(cmap['min_cochannel_km'] or 0)} km (≥ D: "
             f"{'yes' if res['map']['cochannel_ok'] else 'no'})  ·  "
             f"PL(d₀) {res['link']['PL_d0_mode']}, n = {fmt_num(p['Pathloss_exp'], 1)}, "
             f"MAPL = {fmt_num(res['link']['MAPL'], 1)} dB", fontsize=8.5, color=MUTED)

    fig.savefig(out, format="png", dpi=dpi, facecolor="white")
    plt.close(fig)
