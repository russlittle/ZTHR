#!/usr/bin/env python3
"""Deterministic unit & falsification tests for economics-estimator@2.0.0 (B3, B8)."""
import unittest
from estimator import estimate_factory_rebuild

SAMPLE_TOPO = {
    "repo_name": "legacy-campus-billing",
    "prod_loc": 12400,
    "routes": 24,
    "ui_screens": 10,
    "db_models": 12,
    "batch_jobs": 3,
    "external_dependencies": ["Stripe", "Twilio", "Legacy ERP Batch", "SMTP"],
    "defect_signals": {
        "silent_exception_swallows": 7,
        "float_currency_drifts": 5,
        "hardcoded_secrets": 1,
    },
    "inbound_license_alerts": [],
    "has_mutation_testing": False,
    "has_e2e_journeys": False,
}

class TestEconomicsEstimator(unittest.TestCase):
    def test_off_peak_vs_peak_monotonic(self):
        off_peak = estimate_factory_rebuild(SAMPLE_TOPO, active_users=14000, jobs_per_month=42000, regulated=True, peak_schedule=False)
        peak = estimate_factory_rebuild(SAMPLE_TOPO, active_users=14000, jobs_per_month=42000, regulated=True, peak_schedule=True)
        self.assertGreater(peak["rebuild_compute"]["total_one_time_usd"], off_peak["rebuild_compute"]["total_one_time_usd"])
        self.assertEqual(off_peak["verdict"]["recommendation"], "STRANGLER-FIG DUAL-RUN PARITY (I24)")

    def test_c16_license_alert_blocks_clear_verdict(self):
        tainted = {**SAMPLE_TOPO, "inbound_license_alerts": [{"file": "package.json", "finding": "GPL-3.0"}]}
        res = estimate_factory_rebuild(tainted)
        self.assertTrue(res["verdict"]["license_gate_c16"].startswith("BLOCKER AT C16"))

    def test_c7_plant_pnl_separation(self):
        res = estimate_factory_rebuild(SAMPLE_TOPO, plant_annual_opex_usd=1_200_000, fleet_apps_in_plant=30)
        self.assertEqual(res["verdict"]["fractional_plant_share_annual_usd"], 40_000.0)
        self.assertAlmostEqual(
            res["verdict"]["fully_loaded_annual_usd"],
            res["verdict"]["annual_marginal_runrate_usd"] + 40_000.0,
            places=2,
        )

    def test_small_standalone_triggers_rent_or_probe_check(self):
        tiny = {
            "repo_name": "tiny-form",
            "prod_loc": 600,
            "routes": 3,
            "ui_screens": 2,
            "db_models": 1,
            "batch_jobs": 0,
            "external_dependencies": [],
            "defect_signals": {},
            "inbound_license_alerts": [],
            "has_mutation_testing": True,
            "has_e2e_journeys": True,
        }
        res = estimate_factory_rebuild(tiny, active_users=120, jobs_per_month=500, sibling_apps_inheriting=1, regulated=False)
        self.assertEqual(res["verdict"]["recommendation"], "DISPOSABLE PROBE OR RENT CHECK (C5 / C14)")

    def test_breeding_line_amortization(self):
        one = estimate_factory_rebuild(SAMPLE_TOPO, sibling_apps_inheriting=1)
        four = estimate_factory_rebuild(SAMPLE_TOPO, sibling_apps_inheriting=4)
        self.assertAlmostEqual(four["verdict"]["amortized_rebuild_per_app_usd"], round(one["rebuild_compute"]["total_one_time_usd"] / 4.0, 2), places=2)

    def test_email_does_not_false_trigger_runtime_ai(self):
        topo = {**SAMPLE_TOPO, "external_dependencies": ["SMTP (Email)", "OAuth (Identity)"]}
        res = estimate_factory_rebuild(topo, jobs_per_month=50000)
        self.assertEqual(res["monthly_meters"]["runtime_ai_sandwich_usd"], 0.0)

    def test_llm_dependency_triggers_runtime_ai_meter(self):
        topo = {**SAMPLE_TOPO, "external_dependencies": ["DeepSeek LLM", "SMTP (Email)"]}
        res = estimate_factory_rebuild(topo, jobs_per_month=50000)
        self.assertGreater(res["monthly_meters"]["runtime_ai_sandwich_usd"], 0.0)

if __name__ == "__main__":
    unittest.main(verbosity=2)
