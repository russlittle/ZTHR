#!/usr/bin/env python3
"""
ZTHR Catalog Block: economics-estimator@2.0.0
Pure, zero-network deterministic calculator converting repository topology JSON
(emitted by the existing ZTHR AST scanner block) + load parameters into:
  - One-time AI/CI factory rebuild compute (DeepSeek off-peak/peak cache-aware + B20 frontier review)
  - Ongoing monthly automated maintenance, runtime, and deterministic-sandwich (B27) meters
  - Explicit C7 Plant P&L share separation
  - Honest C6 step-function scaling tier and irreducible human judgment bounds
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, Optional

DEFAULT_PRICING: Dict[str, float] = {
    "deepseek_in_miss_per_1m": 0.15,
    "deepseek_in_hit_per_1m": 0.003,
    "deepseek_out_per_1m": 0.60,
    "deepseek_pro_in_miss_per_1m": 0.66,
    "deepseek_pro_in_hit_per_1m": 0.022,
    "deepseek_pro_out_per_1m": 1.98,
    "prompt_cache_hit_ratio": 0.72,
    "review_family_in_per_1m": 3.00,
    "review_family_out_per_1m": 15.00,
    "ci_compute_per_min": 0.008,
    "runtime_base_usd_mo": 35.0,
    "runtime_per_1k_users_mo": 4.50,
}

RUNTIME_AI_RE = re.compile(r"\b(?:llm|ai|openai|anthropic|deepseek|gemini|bedrock)\b", re.IGNORECASE)


def _blended_input_rate(miss_rate: float, hit_rate: float, hit_ratio: float) -> float:
    r = max(0.0, min(1.0, hit_ratio))
    return (1.0 - r) * miss_rate + r * hit_rate


def estimate_factory_rebuild(
    topology: Dict[str, Any],
    *,
    active_users: int = 5000,
    jobs_per_month: int = 25000,
    sibling_apps_inheriting: int = 1,
    regulated: bool = False,
    peak_schedule: bool = False,
    legacy_annual_spend_usd: Optional[float] = None,
    plant_annual_opex_usd: Optional[float] = None,
    fleet_apps_in_plant: Optional[int] = None,
    pricing: Optional[Dict[str, float]] = None,
) -> Dict[str, Any]:
    p = {**DEFAULT_PRICING, **(pricing or {})}
    peak_mult = 2.0 if peak_schedule else 1.0

    ds_in = _blended_input_rate(
        p["deepseek_in_miss_per_1m"] * peak_mult,
        p["deepseek_in_hit_per_1m"] * peak_mult,
        p["prompt_cache_hit_ratio"],
    )
    ds_out = p["deepseek_out_per_1m"] * peak_mult
    pro_in = _blended_input_rate(
        p["deepseek_pro_in_miss_per_1m"] * peak_mult,
        p["deepseek_pro_in_hit_per_1m"] * peak_mult,
        p["prompt_cache_hit_ratio"],
    )
    pro_out = p["deepseek_pro_out_per_1m"] * peak_mult

    prod_loc = max(500, int(topology.get("prod_loc", 500)))
    routes = int(topology.get("routes", 0))
    ui_screens = int(topology.get("ui_screens", 0))
    db_models = int(topology.get("db_models", 0))
    batch_jobs = int(topology.get("batch_jobs", 0))
    externals = list(topology.get("external_dependencies", []))
    twins_needed = len(externals)
    uses_runtime_ai = any(RUNTIME_AI_RE.search(e) for e in externals)
    defects = dict(topology.get("defect_signals", {}))
    license_alerts = list(topology.get("inbound_license_alerts", []))

    balloons = max(
        8,
        int(round(routes * 1.4 + ui_screens * 1.2 + db_models * 1.5 + batch_jobs * 2.0 + twins_needed * 2.5)),
    )
    recurring_balloons = int(round(balloons * 0.55))
    novel_balloons = max(4, balloons - recurring_balloons)

    cap_in = int(prod_loc * 22 + balloons * 2_500)
    cap_out = int(balloons * 1_200)
    stage1_primary = (cap_in / 1e6) * ds_in + (cap_out / 1e6) * ds_out
    stage1_secondary = ((cap_in * 0.35) / 1e6) * p["review_family_in_per_1m"] + ((cap_out * 0.50) / 1e6) * p["review_family_out_per_1m"]
    stage1_usd = round(stage1_primary + stage1_secondary, 2)

    total_passes = novel_balloons * 10 + recurring_balloons * 3
    pro_passes = int(round(novel_balloons * 1.5))
    fast_passes = max(1, total_passes - pro_passes)

    build_fast_in, build_fast_out = fast_passes * 45_000, fast_passes * 4_000
    build_pro_in, build_pro_out = pro_passes * 45_000, pro_passes * 4_000
    builder_usd = (
        (build_fast_in / 1e6) * ds_in
        + (build_fast_out / 1e6) * ds_out
        + (build_pro_in / 1e6) * pro_in
        + (build_pro_out / 1e6) * pro_out
    )

    rev_in, rev_out = balloons * 22_000, balloons * 2_800
    multifamily_review_usd = (rev_in / 1e6) * p["review_family_in_per_1m"] + (rev_out / 1e6) * p["review_family_out_per_1m"]
    stage2_usd = round(builder_usd + multifamily_review_usd, 2)

    twin_in, twin_out = twins_needed * 120_000, twins_needed * 35_000
    twin_usd = (twin_in / 1e6) * ds_in + (twin_out / 1e6) * ds_out
    ci_mins = int(45 + balloons * 4.5 + twins_needed * 15)
    ci_usd = ci_mins * p["ci_compute_per_min"]
    stage3_usd = round(twin_usd + ci_usd, 2)

    total_rebuild_usd = round(stage1_usd + stage2_usd + stage3_usd, 2)
    total_tokens_m = round(
        (cap_in + cap_out + build_fast_in + build_fast_out + build_pro_in + build_pro_out + rev_in + rev_out + twin_in + twin_out) / 1e6,
        2,
    )
    elapsed_hrs = round(max(1.5, balloons * 0.12 + twins_needed * 0.6), 1)

    monthly_ci_mins = int(120 + balloons * 6)
    monthly_bulletin_ai = round(max(3.0, balloons * 0.18 + twins_needed * 1.2), 2)
    monthly_maint_usd = round(monthly_ci_mins * p["ci_compute_per_min"] + monthly_bulletin_ai, 2)
    monthly_runtime_usd = round(p["runtime_base_usd_mo"] + (active_users / 1000.0) * p["runtime_per_1k_users_mo"], 2)
    monthly_runtime_ai_usd = (
        round(
            ((jobs_per_month * 0.30 * 1_800) / 1e6) * ds_in
            + ((jobs_per_month * 0.30 * 350) / 1e6) * ds_out,
            2,
        )
        if uses_runtime_ai
        else 0.0
    )
    monthly_total_usd = round(monthly_maint_usd + monthly_runtime_usd + monthly_runtime_ai_usd, 2)
    annual_marginal_usd = round(monthly_total_usd * 12.0, 2)

    if regulated or active_users >= 50_000 or twins_needed >= 6:
        tier = "Tier 3 — Multi-Domain / Regulated Enterprise Plant"
        def_opex, def_fleet = 2_400_000.0, 60
    elif active_users >= 5_000 or balloons >= 35 or twins_needed >= 3:
        tier = "Tier 2 — Industrial Plant (5-20 plant/metrology FTEs across 15-60 apps)"
        def_opex, def_fleet = 1_200_000.0, 30
    else:
        tier = "Tier 1 — Micro-Plant (1-3 engineers + Domain Holder across 1-8 apps)"
        def_opex, def_fleet = 240_000.0, 6

    eff_opex = float(plant_annual_opex_usd) if plant_annual_opex_usd is not None else def_opex
    eff_fleet = max(1, int(fleet_apps_in_plant) if fleet_apps_in_plant is not None else def_fleet)
    plant_share_annual = round(eff_opex / eff_fleet, 2)
    fully_loaded_annual = round(annual_marginal_usd + plant_share_annual, 2)

    holder_hrs = round(max(2.0, novel_balloons * 0.25 + 1.5), 1)
    metrology_hrs = round(max(1.5, twins_needed * 1.5 + (2.0 if regulated else 0.5)), 1)
    exc_mins_per_1k = 0.80 if regulated else 0.35
    monthly_exc_hrs = round((jobs_per_month / 1000.0) * exc_mins_per_1k / 60.0, 1)

    risk_index = (
        int(defects.get("silent_exception_swallows", 0)) * 2
        + int(defects.get("float_currency_drifts", 0)) * 5
        + int(defects.get("hardcoded_secrets", 0)) * 8
        + len(license_alerts) * 10
        + (10 if not topology.get("has_mutation_testing", False) else 0)
        + (8 if not topology.get("has_e2e_journeys", False) else 0)
    )

    reuse_mult = max(1, int(sibling_apps_inheriting))
    if prod_loc > 15_000 or twins_needed >= 4:
        rec = "STRANGLER-FIG DUAL-RUN PARITY (I24)"
        reason = "Surface size or external coupling favors slicing domain-by-domain with shadow parity verification before cutover."
    elif balloons <= 15 and reuse_mult == 1 and not regulated:
        rec = "DISPOSABLE PROBE OR RENT CHECK (C5 / C14)"
        reason = "Small standalone surface—validate Rent vs. Roll Your Own (C14) before investing Metrology calibration time."
    else:
        rec = "FULL ZTHR FACTORY REBUILD (GREENLIGHT)"
        reason = "Legacy defect risk paired with low factory AI compute and strong breeding-line inheritance favors rebuild."

    verdict: Dict[str, Any] = {
        "recommendation": rec,
        "rationale": reason,
        "legacy_risk_index": risk_index,
        "license_gate_c16": (
            f"BLOCKER AT C16: {len(license_alerts)} inbound license alert(s) must be resolved before catalog reuse."
            if license_alerts
            else "CLEAR: No restrictive inbound license alerts detected."
        ),
        "amortized_rebuild_per_app_usd": round(total_rebuild_usd / reuse_mult, 2),
        "annual_marginal_runrate_usd": annual_marginal_usd,
        "fractional_plant_share_annual_usd": plant_share_annual,
        "fully_loaded_annual_usd": fully_loaded_annual,
        "plant_allocation_basis": f"${eff_opex:,.0f}/yr Plant P&L ÷ {eff_fleet} active fleet apps (C7)",
    }

    if legacy_annual_spend_usd is not None:
        loaded_delta = round(float(legacy_annual_spend_usd) - fully_loaded_annual, 2)
        marginal_delta = round(float(legacy_annual_spend_usd) - annual_marginal_usd, 2)
        verdict["legacy_vs_fully_loaded_delta_usd"] = loaded_delta
        verdict["ai_compute_payback_days"] = (
            max(1, int(round((total_rebuild_usd / marginal_delta) * 365))) if marginal_delta > 0 else None
        )

    return {
        "block": "economics-estimator@2.0.0",
        "repo_name": topology.get("repo_name", "unnamed-repo"),
        "pricing_schedule": "Peak (2x)" if peak_schedule else "Off-Peak (DeepSeek cache-aware + B20 review)",
        "obligations": {
            "total_balloons": balloons,
            "recurring_catalog_balloons": recurring_balloons,
            "novel_domain_balloons": novel_balloons,
            "digital_twins_required": twins_needed,
        },
        "rebuild_compute": {
            "stage1_datum_capture_usd": stage1_usd,
            "stage2_build_and_review_usd": stage2_usd,
            "stage3_twins_and_ci_usd": stage3_usd,
            "total_one_time_usd": total_rebuild_usd,
            "total_tokens_millions": total_tokens_m,
            "ci_compute_minutes": ci_mins,
            "autonomous_elapsed_hours": elapsed_hrs,
        },
        "monthly_meters": {
            "automated_maintenance_usd": monthly_maint_usd,
            "cloud_runtime_usd": monthly_runtime_usd,
            "runtime_ai_sandwich_usd": monthly_runtime_ai_usd,
            "total_monthly_usd": monthly_total_usd,
            "unit_cost_per_active_user_mo": round(monthly_total_usd / max(1, active_users), 4),
            "unit_cost_per_1k_jobs": round((monthly_total_usd / max(1, jobs_per_month)) * 1000.0, 3),
        },
        "human_bounds": {
            "domain_holder_signoff_fai_hours": holder_hrs,
            "metrology_novel_twin_hours": metrology_hrs,
            "exception_mins_per_1k_jobs": exc_mins_per_1k,
            "monthly_exception_desk_hours": monthly_exc_hrs,
            "scaling_tier": tier,
        },
        "verdict": verdict,
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: estimator.py <repo_topology.json>", file=sys.stderr)
        raise SystemExit(2)
    topo = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    print(json.dumps(estimate_factory_rebuild(topo), indent=2))
