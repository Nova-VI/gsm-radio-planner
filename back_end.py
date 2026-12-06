"""GSM radio-planning tool back-end (computation core).

This module has no graphical interface: it reads / validates / saves
``params.json`` and implements the radio planning models:

* link budget and cell radius (§4.1);
* reuse distance (§4.2);
* signal-to-interference ratio, first tier of 6 cells (§4.3);
* channels and capacity per cell (§4.4);
* contiguous / interleaved frequency allocation (§4.5);
* generation of a hexagonal map in which every cell carries its group and
  the exact list of its channels.

Run directly: ``python back_end.py`` prints a summary and the
N = 3, 7, 9 comparison table.
"""

from __future__ import annotations

import colorsys
import json
import math
from itertools import combinations
from pathlib import Path
from typing import Any

PARAMS_PATH = Path(__file__).with_name("params.json")

G_ANT_DB = 2.0
"""Lump-sum antenna gain (transmit + receive)."""

N_INTERFERERS = 6
"""Number of interfering cells in the first tier."""

FSPL_CONST_DB = 20 * math.log10(4 * math.pi * 1e9 / 299_792_458)
"""Free-space constant for d in km and f in MHz (≈ 32.45 dB)."""

ENVIRONMENTS: dict[str, dict[str, Any]] = {
    "urban": {"label": "Urban", "n": 4.0},
    "suburban": {"label": "Suburban", "n": 3.5},
    "rural": {"label": "Rural", "n": 3.0},
}

ALLOCATIONS = {"contiguous": "Contiguous", "interleaved": "Interleaved (round-robin)"}

COMPARISON_MOTIFS = (3, 4, 7, 9, 12, 13)

PALETTE = (
    "#4C78F0", "#F28E2B", "#2CB67D", "#E15759", "#9467F0", "#17A9C4",
    "#EDB120", "#E377C2", "#7F9F3A", "#B5763B", "#5C6B7A", "#12B5A6",
)

# --------------------------------------------------------------------------
# Parameters: schema, loading, validation, saving
# --------------------------------------------------------------------------

# Each entry describes one parameter; the front-end builds its form from this
# schema (single source of truth for labels, units and bounds).
PARAM_SCHEMA: list[dict[str, Any]] = [
    {"key": "P_BTS_dBm", "group": "Power", "label": "BTS power", "unit": "dBm",
     "min": -30, "max": 70, "step": 1, "default": 43,
     "help": "Base station transmit power (downlink)."},
    {"key": "P_MS_dBm", "group": "Power", "label": "Mobile power", "unit": "dBm",
     "min": -30, "max": 50, "step": 1, "default": 23,
     "help": "Mobile station transmit power (uplink)."},
    {"key": "P_sens_dBm", "group": "Power", "label": "Receiver sensitivity", "unit": "dBm",
     "min": -150, "max": -40, "step": 1, "default": -100,
     "help": "Minimum usable received level (P_sens)."},
    {"key": "N_f", "group": "Radio", "label": "Available channels", "unit": "channels",
     "min": 1, "max": 5000, "step": 1, "integer": True, "default": 124,
     "help": "Total number of channels in the band allocated to the network (N_f)."},
    {"key": "f_port_MHz", "group": "Radio", "label": "Carrier frequency", "unit": "MHz",
     "min": 30, "max": 6000, "step": 1, "default": 900,
     "help": "Used for the free-space reference loss PL(d₀)."},
    {"key": "N", "group": "Cluster", "label": "Cluster size N", "unit": "cells",
     "min": 1, "max": 49, "step": 1, "integer": True, "default": 7,
     "help": "Cells per reuse cluster; N = i² + i·j + j²."},
    {"key": "SIR_min_dB", "group": "Interference", "label": "Minimum SIR", "unit": "dB",
     "min": 0, "max": 40, "step": 0.5, "default": 17,
     "help": "Required signal-to-interference threshold."},
    {"key": "Dst_ab", "group": "Traffic", "label": "Subscriber density", "unit": "subs/km²",
     "min": 0, "max": 100000, "step": 1, "default": 20,
     "help": "Number of subscribers per km² in the covered area."},
    {"key": "T_act", "group": "Traffic", "label": "Activity rate", "unit": "",
     "min": 0, "max": 1, "step": 0.01, "default": 0.1,
     "help": "Fraction of subscribers active at the same time (0 to 1)."},
    {"key": "zone_km2", "group": "Traffic", "label": "Service area", "unit": "km²",
     "min": 1, "max": 1000000, "step": 10, "default": 1000,
     "help": "Total area to serve, used to estimate the number of sites."},
    {"key": "Pathloss_exp", "group": "Propagation", "label": "Exponent n", "unit": "",
     "min": 2, "max": 6, "step": 0.1, "default": 3.5,
     "help": "Path-loss exponent of the log-distance model."},
    {"key": "d0_km", "group": "Propagation", "label": "Reference distance d₀", "unit": "km",
     "min": 0.001, "max": 10, "step": 0.1, "default": 1,
     "help": "Reference distance of the log-distance model."},
    {"key": "PL_d0_dB", "group": "Propagation", "label": "Fixed PL(d₀)", "unit": "dB",
     "min": 0, "max": 200, "step": 0.1, "default": None, "nullable": True,
     "help": "Empty: PL(d₀) computed in free space. Otherwise, the value is imposed."},
    {"key": "allocation", "group": "Plan", "label": "Allocation", "choices": list(ALLOCATIONS),
     "default": "interleaved", "help": "How the N_f channels are split across the N groups."},
    {"key": "grid_rows", "group": "Plan", "label": "Rows", "unit": "",
     "min": 7, "max": 25, "step": 1, "integer": True, "default": 7,
     "help": "Number of hexagon rows in the map (≥ 7)."},
    {"key": "grid_cols", "group": "Plan", "label": "Columns", "unit": "",
     "min": 7, "max": 25, "step": 1, "integer": True, "default": 7,
     "help": "Number of hexagon columns in the map (≥ 7)."},
]

_SCHEMA_BY_KEY = {spec["key"]: spec for spec in PARAM_SCHEMA}
DEFAULT_PARAMS: dict[str, Any] = {spec["key"]: spec["default"] for spec in PARAM_SCHEMA}


class ParamsError(ValueError):
    """Invalid parameters; ``errors`` maps each offending key to a message."""

    def __init__(self, errors: dict[str, str]):
        super().__init__("; ".join(f"{k}: {v}" for k, v in errors.items()))
        self.errors = errors


def validate_params(raw: dict[str, Any]) -> dict[str, Any]:
    """Return a typed, checked copy of the parameters or raise ParamsError.

    Missing keys take their default value; unknown keys are ignored.
    """
    clean: dict[str, Any] = {}
    errors: dict[str, str] = {}
    for spec in PARAM_SCHEMA:
        key = spec["key"]
        value = raw.get(key, spec["default"])
        if "choices" in spec:
            if value not in spec["choices"]:
                errors[key] = f"expected one of {', '.join(spec['choices'])}"
            clean[key] = value
            continue
        if value is None or value == "":
            if spec.get("nullable"):
                clean[key] = None
            else:
                errors[key] = "value required"
            continue
        try:
            number = float(value)
        except (TypeError, ValueError):
            errors[key] = "number expected"
            continue
        if not math.isfinite(number):
            errors[key] = "number expected"
            continue
        if spec.get("integer"):
            if number != int(number):
                errors[key] = "integer expected"
                continue
            number = int(number)
        if number < spec["min"] or number > spec["max"]:
            errors[key] = f"must be between {spec['min']} and {spec['max']}"
        clean[key] = number

    if "N" not in errors and cluster_indices(clean["N"]) is None:
        valid = ", ".join(str(n) for n in valid_cluster_sizes(28))
        errors["N"] = f"N must equal i² + i·j + j² ({valid}, …)"
    if "N" not in errors and "N_f" not in errors and clean["N_f"] < clean["N"]:
        errors["N_f"] = "at least one channel per group is required (N_f ≥ N)"
    if errors:
        raise ParamsError(errors)
    return clean


def load_params(path: Path = PARAMS_PATH) -> dict[str, Any]:
    """Read params.json; missing parameters are filled with defaults."""
    if not path.exists():
        return dict(DEFAULT_PARAMS)
    with path.open(encoding="utf-8") as fh:
        data = json.load(fh)
    return validate_params({**DEFAULT_PARAMS, **data})


def save_params(params: dict[str, Any], path: Path = PARAMS_PATH) -> dict[str, Any]:
    """Validate then write the parameters to params.json; return the validated version."""
    clean = validate_params(params)
    tidy = {k: int(v) if isinstance(v, float) and v.is_integer() else v for k, v in clean.items()}
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(tidy, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(path)
    return clean


# --------------------------------------------------------------------------
# Radio models (§4)
# --------------------------------------------------------------------------

def cluster_indices(n: int) -> tuple[int, int] | None:
    """Return (i, j) with N = i² + i·j + j², i ≥ j ≥ 0, or None if N is not a valid cluster size."""
    for i in range(1, n + 1):
        for j in range(0, i + 1):
            if i * i + i * j + j * j == n:
                return i, j
    return None


def valid_cluster_sizes(limit: int) -> list[int]:
    """Valid cluster sizes ≤ limit (3, 4, 7, 9, 12, 13, …), excluding N = 1."""
    return [n for n in range(2, limit + 1) if cluster_indices(n) is not None]


def free_space_loss_db(d_km: float, f_mhz: float) -> float:
    """Free-space path loss (Friis): 20·log10(d) + 20·log10(f) + 32.45."""
    return 20 * math.log10(d_km) + 20 * math.log10(f_mhz) + FSPL_CONST_DB


def link_budget(p: dict[str, Any]) -> dict[str, Any]:
    """MAPL = P_TX − P_sens + G_ant, with P_TX = min(P_BTS, P_MS) (worst-case direction)."""
    p_tx = min(p["P_BTS_dBm"], p["P_MS_dBm"])
    limiting = "uplink (mobile)" if p["P_MS_dBm"] <= p["P_BTS_dBm"] else "downlink (BTS)"
    mapl = p_tx - p["P_sens_dBm"] + G_ANT_DB
    if p["PL_d0_dB"] is None:
        pl_d0, pl_d0_mode = free_space_loss_db(p["d0_km"], p["f_port_MHz"]), "free space"
    else:
        pl_d0, pl_d0_mode = float(p["PL_d0_dB"]), "fixed"
    return {"P_TX": p_tx, "limiting_link": limiting, "G_ant": G_ANT_DB, "MAPL": mapl,
            "PL_d0": pl_d0, "PL_d0_mode": pl_d0_mode}


def path_loss_db(d_km: float, pl_d0: float, n: float, d0_km: float) -> float:
    """Log-distance model: PL(d) = PL(d₀) + 10·n·log10(d / d₀)."""
    return pl_d0 + 10 * n * math.log10(d_km / d0_km)


def cell_radius_km(mapl: float, pl_d0: float, n: float, d0_km: float) -> float:
    """Solve PL(R) = MAPL: R = d₀ · 10^((MAPL − PL(d₀)) / (10·n))."""
    return d0_km * 10 ** ((mapl - pl_d0) / (10 * n))


def reuse_ratio(n_cluster: int) -> float:
    """Reuse ratio q = D / R = √(3N)."""
    return math.sqrt(3 * n_cluster)


def sir_db(n_cluster: int, n_exp: float) -> float:
    """S/I (dB) = 10·n·log10(D/R) − 10·log10(6), first tier only."""
    return 10 * n_exp * math.log10(reuse_ratio(n_cluster)) - 10 * math.log10(N_INTERFERERS)


def min_cluster_for_sir(sir_min_db: float, n_exp: float, limit: int = 100) -> int | None:
    """Smallest valid cluster size whose SIR meets the threshold (None if none ≤ limit)."""
    for n in valid_cluster_sizes(limit):
        if sir_db(n, n_exp) >= sir_min_db - 1e-9:
            return n
    return None


def hex_area_km2(radius_km: float) -> float:
    """Area of a regular hexagon of radius R: (3√3 / 2) · R²."""
    return 3 * math.sqrt(3) / 2 * radius_km ** 2


# --------------------------------------------------------------------------
# Frequency allocation (§4.5)
# --------------------------------------------------------------------------

def group_color(index: int) -> str:
    """Stable colour for a (0-based) group; beyond the palette, golden-angle hues."""
    if index < len(PALETTE):
        return PALETTE[index]
    hue = (index * 0.618033988749895) % 1.0
    r, g, b = colorsys.hls_to_rgb(hue, 0.55, 0.6)
    return f"#{round(r * 255):02X}{round(g * 255):02X}{round(b * 255):02X}"


def allocate_channels(n_channels: int, n_groups: int, strategy: str) -> list[list[int]]:
    """Split channels 1..N_f into N groups (the N_f mod N leftovers go to the first groups).

    * ``contiguous``  : blocks of consecutive channel numbers;
    * ``interleaved`` : channel c → group (c − 1) mod N.
    """
    if strategy == "interleaved":
        return [list(range(g + 1, n_channels + 1, n_groups)) for g in range(n_groups)]
    if strategy == "contiguous":
        base, extra = divmod(n_channels, n_groups)
        groups, start = [], 1
        for g in range(n_groups):
            size = base + (1 if g < extra else 0)
            groups.append(list(range(start, start + size)))
            start += size
        return groups
    raise ValueError(f"unknown allocation strategy: {strategy}")


def format_channels(channels: list[int]) -> str:
    """Compact form: consecutive runs as ranges ("1–18"), otherwise a list ("1, 8, 15")."""
    parts, i = [], 0
    while i < len(channels):
        j = i
        while j + 1 < len(channels) and channels[j + 1] == channels[j] + 1:
            j += 1
        parts.append(f"{channels[i]}–{channels[j]}" if j - i >= 2 else
                     ", ".join(str(c) for c in channels[i:j + 1]))
        i = j + 1
    return ", ".join(parts)


# --------------------------------------------------------------------------
# Hexagonal map
# --------------------------------------------------------------------------

def _cluster_classifier(n_cluster: int):
    """Map (q, r) → group 0..N−1 in axial coordinates, group 0 at the centre.

    Co-channel cells form the lattice spanned by a = (i, j) and
    b = (−j, i + j) (a rotated by 60°). Each cell is reduced to its
    representative in the fundamental parallelogram, then classes are numbered
    by walking cells in order of increasing distance from the centre, so the
    reference cluster is compact (centre + neighbours). Returns the classifier
    function and the set of cells of that reference cluster.
    """
    i, j = cluster_indices(n_cluster)

    def representative(q: int, r: int) -> tuple[int, int]:
        # Coordinates in the (a, b) basis multiplied by N = det: exact integers.
        k1 = ((i + j) * q + j * r) // n_cluster
        k2 = (-j * q + i * r) // n_cluster
        return q - (i * k1 - j * k2), r - (j * k1 + (i + j) * k2)

    order: dict[tuple[int, int], int] = {}
    reference: set[tuple[int, int]] = set()
    radius = 0
    while len(order) < n_cluster:
        ring = [(q, r) for q in range(-radius, radius + 1) for r in range(-radius, radius + 1)
                if _hex_distance(q, r) == radius]
        ring.sort(key=lambda c: math.atan2(*_axial_to_xy(c[0], c[1], 1.0)[::-1]) % (2 * math.pi))
        for q, r in ring:
            rep = representative(q, r)
            if rep not in order and len(order) < n_cluster:
                order[rep] = len(order)
                reference.add((q, r))
        radius += 1
    return (lambda q, r: order[representative(q, r)]), reference


def _hex_distance(q: int, r: int) -> int:
    return (abs(q) + abs(r) + abs(q + r)) // 2


def _axial_to_xy(q: float, r: float, radius: float) -> tuple[float, float]:
    """Pointy-top hexagons: adjacent centres are √3·R apart; y points down."""
    return math.sqrt(3) * radius * (q + r / 2), 1.5 * radius * r


def build_cell_map(rows: int, cols: int, n_cluster: int, radius_km: float,
                   groups: list[list[int]]) -> dict[str, Any]:
    """rows × cols grid (odd rows offset); every cell gets its group and its channels.

    (x, y) coordinates are in km, centred on the central cell.
    """
    classify, reference = _cluster_classifier(n_cluster)
    c_row, c_col = rows // 2, cols // 2
    c_q = c_col - (c_row - (c_row & 1)) // 2
    cells = []
    for row in range(rows):
        for col in range(cols):
            q = col - (row - (row & 1)) // 2 - c_q
            r = row - c_row
            g = classify(q, r)
            x, y = _axial_to_xy(q, r, radius_km)
            cells.append({"id": f"{row + 1}-{col + 1}", "row": row, "col": col, "q": q, "r": r,
                          "x": x, "y": y, "group": g + 1, "channels": groups[g],
                          "ref": (q, r) in reference})

    min_d = math.inf
    by_group: dict[int, list[dict[str, Any]]] = {}
    for cell in cells:
        by_group.setdefault(cell["group"], []).append(cell)
    for members in by_group.values():
        for a, b in combinations(members, 2):
            min_d = min(min_d, math.hypot(a["x"] - b["x"], a["y"] - b["y"]))
    return {"rows": rows, "cols": cols, "radius_km": radius_km, "cells": cells,
            "min_cochannel_km": None if math.isinf(min_d) else min_d}


# --------------------------------------------------------------------------
# Full computation
# --------------------------------------------------------------------------

def compute_core(p: dict[str, Any], n_cluster: int | None = None,
                 n_exp: float | None = None) -> dict[str, Any]:
    """Scalar quantities (R, D, SIR, capacity, sites) for a given cluster size / exponent."""
    n_cluster = p["N"] if n_cluster is None else n_cluster
    n_exp = p["Pathloss_exp"] if n_exp is None else n_exp
    lb = link_budget(p)
    radius = cell_radius_km(lb["MAPL"], lb["PL_d0"], n_exp, p["d0_km"])
    q = reuse_ratio(n_cluster)
    sir = sir_db(n_cluster, n_exp)
    area = hex_area_km2(radius)
    subscribers = area * p["Dst_ab"]
    active = subscribers * p["T_act"]
    ch_exact = p["N_f"] / n_cluster
    ch_min = p["N_f"] // n_cluster
    ch_max = -(-p["N_f"] // n_cluster)
    demand_per_km2 = p["Dst_ab"] * p["T_act"]
    sites_coverage = math.ceil(p["zone_km2"] / area)
    sites_capacity = math.ceil(p["zone_km2"] * demand_per_km2 / ch_min) if demand_per_km2 > 0 else 0
    i, j = cluster_indices(n_cluster)
    return {
        "N": n_cluster, "i": i, "j": j, "n": n_exp, "R_km": radius, "D_km": radius * q, "q": q,
        "SIR_dB": sir, "SIR_lin": 10 ** (sir / 10), "SIR_ok": sir >= p["SIR_min_dB"] - 1e-9,
        "SIR_margin_dB": sir - p["SIR_min_dB"],
        "channels_exact": ch_exact, "channels_min": ch_min, "channels_max": ch_max,
        "area_km2": area, "subscribers": subscribers, "active": active,
        "capacity_ok": active <= ch_min, "load": active / ch_min,
        "max_density": ch_min / (area * p["T_act"]) if p["T_act"] > 0 else None,
        "max_radius_capacity_km": (math.sqrt(ch_min / (demand_per_km2 * 3 * math.sqrt(3) / 2))
                                   if demand_per_km2 > 0 else None),
        "sites_coverage": sites_coverage, "sites_capacity": sites_capacity,
        "sites_required": max(sites_coverage, sites_capacity),
    }


def compute(raw_params: dict[str, Any]) -> dict[str, Any]:
    """Single entry point: validate, compute everything and return a JSON-serialisable dict."""
    p = validate_params(raw_params)
    core = compute_core(p)
    groups = allocate_channels(p["N_f"], p["N"], p["allocation"])
    cell_map = build_cell_map(p["grid_rows"], p["grid_cols"], p["N"], core["R_km"], groups)
    min_d = cell_map["min_cochannel_km"]
    return {
        "params": p,
        "link": link_budget(p),
        "core": core,
        "cluster": {"i": cluster_indices(p["N"])[0], "j": cluster_indices(p["N"])[1],
                    "N_min_for_SIR": min_cluster_for_sir(p["SIR_min_dB"], p["Pathloss_exp"]),
                    "SIR_by_N": {n: sir_db(n, p["Pathloss_exp"]) for n in valid_cluster_sizes(28)}},
        "groups": [{"group": g + 1, "color": group_color(g), "channels": ch,
                    "count": len(ch), "label": format_channels(ch)} for g, ch in enumerate(groups)],
        "map": {**cell_map,
                "cochannel_ok": min_d is None or min_d >= core["D_km"] * (1 - 1e-9)},
        "comparison": {
            "motifs": [compute_core(p, n_cluster=n)
                       for n in sorted({*COMPARISON_MOTIFS, p["N"]}) if n <= p["N_f"]],
            "environments": [{"key": key, "label": env["label"], **compute_core(p, n_exp=env["n"])}
                             for key, env in ENVIRONMENTS.items()],
        },
    }


def schema() -> dict[str, Any]:
    """Metadata for the front-end (form, presets, valid cluster sizes)."""
    return {"params": PARAM_SCHEMA, "environments": ENVIRONMENTS, "allocations": ALLOCATIONS,
            "valid_N": valid_cluster_sizes(28), "G_ant_dB": G_ANT_DB, "defaults": DEFAULT_PARAMS}


def _print_summary() -> None:
    res = compute(load_params())
    lb, c = res["link"], res["core"]
    print(f"P_TX = {lb['P_TX']:g} dBm (limiting link: {lb['limiting_link']}), MAPL = {lb['MAPL']:.2f} dB, "
          f"PL(d0) = {lb['PL_d0']:.2f} dB ({lb['PL_d0_mode']})")
    print(f"R = {c['R_km']:.3f} km | D = {c['D_km']:.3f} km | SIR = {c['SIR_dB']:.2f} dB "
          f"({'OK' if c['SIR_ok'] else 'NON-COMPLIANT'})")
    print(f"Channels/cell = {c['channels_exact']:.2f} | Subscribers/cell = {c['subscribers']:,.0f} | "
          f"Active = {c['active']:,.0f}\n")
    print(f"{'N':>3} {'R (km)':>8} {'D (km)':>8} {'SIR (dB)':>9} {'Channels':>9} {'Subs':>8}")
    for row in res["comparison"]["motifs"]:
        if row["N"] in (3, 7, 9):
            print(f"{row['N']:>3} {row['R_km']:>8.2f} {row['D_km']:>8.2f} {row['SIR_dB']:>9.2f} "
                  f"{row['channels_exact']:>9.2f} {row['subscribers']:>8,.0f}")


if __name__ == "__main__":
    _print_summary()
