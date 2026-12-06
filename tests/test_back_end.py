import math
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import back_end as be  # noqa: E402


class LinkBudgetTest(unittest.TestCase):
    def test_worst_link_and_mapl(self):
        lb = be.link_budget(be.validate_params({"P_BTS_dBm": 43, "P_MS_dBm": 23, "P_sens_dBm": -100}))
        self.assertEqual(lb["P_TX"], 23)
        self.assertAlmostEqual(lb["MAPL"], 125.0)

    def test_downlink_limited_when_bts_weaker(self):
        lb = be.link_budget(be.validate_params({"P_BTS_dBm": 20, "P_MS_dBm": 33}))
        self.assertEqual(lb["P_TX"], 20)
        self.assertIn("downlink", lb["limiting_link"])

    def test_radius_solves_pl_equals_mapl(self):
        for n in (2.5, 3.5, 4.2):
            r = be.cell_radius_km(125, 91.5, n, 1.0)
            self.assertAlmostEqual(be.path_loss_db(r, 91.5, n, 1.0), 125, places=9)

    def test_fixed_pl_d0_overrides_free_space(self):
        free = be.compute_core(be.validate_params({}))
        fixed = be.compute_core(be.validate_params({"PL_d0_dB": 100}))
        self.assertAlmostEqual(fixed["R_km"], 10 ** ((125 - 100) / 35))
        self.assertGreater(free["R_km"], fixed["R_km"])


class InterferenceTest(unittest.TestCase):
    def test_sir_reference_values(self):
        # 10·n·log10(√(3N)) − 10·log10(6) with n = 4: N = 7 → 18.66 dB
        self.assertAlmostEqual(be.sir_db(7, 4.0), 18.66, places=2)
        self.assertAlmostEqual(be.sir_db(9, 3.5), 17.27, places=2)

    def test_min_cluster_meets_threshold(self):
        self.assertEqual(be.min_cluster_for_sir(17, 3.5), 9)
        self.assertEqual(be.min_cluster_for_sir(17, 4.0), 7)

    def test_cluster_indices(self):
        self.assertEqual(be.cluster_indices(7), (2, 1))
        self.assertEqual(be.cluster_indices(9), (3, 0))
        self.assertIsNone(be.cluster_indices(5))


class AllocationTest(unittest.TestCase):
    def assert_partition(self, groups, n_f):
        flat = sorted(c for g in groups for c in g)
        self.assertEqual(flat, list(range(1, n_f + 1)))
        sizes = [len(g) for g in groups]
        self.assertLessEqual(max(sizes) - min(sizes), 1)
        self.assertEqual(sizes, sorted(sizes, reverse=True), "leftovers must go to the first groups")

    def test_both_strategies_partition_all_channels(self):
        for strategy in be.ALLOCATIONS:
            for n_f, n in ((124, 7), (124, 3), (124, 9), (10, 10), (13, 4)):
                self.assert_partition(be.allocate_channels(n_f, n, strategy), n_f)

    def test_contiguous_blocks_and_interleaved_cycle(self):
        self.assertEqual(be.allocate_channels(10, 3, "contiguous"), [[1, 2, 3, 4], [5, 6, 7], [8, 9, 10]])
        self.assertEqual(be.allocate_channels(10, 3, "interleaved"), [[1, 4, 7, 10], [2, 5, 8], [3, 6, 9]])

    def test_format_channels(self):
        self.assertEqual(be.format_channels([1, 2, 3, 4, 7, 8, 10]), "1–4, 7, 8, 10")


class CellMapTest(unittest.TestCase):
    def test_cochannel_cells_are_exactly_d_apart(self):
        for n in (3, 4, 7, 9, 12, 13):
            groups = be.allocate_channels(124, n, "contiguous")
            cmap = be.build_cell_map(11, 11, n, 2.0, groups)
            self.assertAlmostEqual(cmap["min_cochannel_km"], 2.0 * math.sqrt(3 * n), places=9, msg=f"N={n}")

    def test_center_cluster_holds_every_group_once(self):
        for n in (3, 7, 9):
            cmap = be.build_cell_map(7, 7, n, 1.0, be.allocate_channels(124, n, "interleaved"))
            center = next(c for c in cmap["cells"] if c["q"] == 0 and c["r"] == 0)
            self.assertEqual(center["group"], 1)
            self.assertEqual({c["group"] for c in cmap["cells"]}, set(range(1, n + 1)))

    def test_cell_channels_match_its_group(self):
        res = be.compute({"N": 7, "N_f": 124})
        by_group = {g["group"]: g["channels"] for g in res["groups"]}
        for cell in res["map"]["cells"]:
            self.assertEqual(cell["channels"], by_group[cell["group"]])
        self.assertEqual(len(res["map"]["cells"]), 49)
        self.assertTrue(res["map"]["cochannel_ok"])


class ParamsTest(unittest.TestCase):
    def test_invalid_values_are_reported_per_field(self):
        with self.assertRaises(be.ParamsError) as ctx:
            be.validate_params({"N": 5, "T_act": 1.5, "P_BTS_dBm": "abc"})
        self.assertEqual(set(ctx.exception.errors), {"N", "T_act", "P_BTS_dBm"})

    def test_more_groups_than_channels_rejected(self):
        with self.assertRaises(be.ParamsError) as ctx:
            be.validate_params({"N": 7, "N_f": 4})
        self.assertIn("N_f", ctx.exception.errors)

    def test_save_load_round_trip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "params.json"
            be.save_params({**be.DEFAULT_PARAMS, "N": 9, "Dst_ab": 55}, path)
            loaded = be.load_params(path)
            self.assertEqual(loaded["N"], 9)
            self.assertEqual(loaded["Dst_ab"], 55)


if __name__ == "__main__":
    unittest.main()
