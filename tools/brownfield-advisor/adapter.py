#!/usr/bin/env python3
"""
ZTHR Brownfield Rebuild Advisor — Strict Block-Composition CLI (B2 / B18 / B27 / I24).
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "blocks" / "economics-estimator"))
from estimator import estimate_factory_rebuild  # noqa: E402


def format_markdown_report(topo: dict, econ: dict) -> str:
    r = econ["rebuild_compute"]
    m = econ["monthly_meters"]
    hb = econ["human_bounds"]
    v = econ["verdict"]
    d = topo.get("defect_signals", {})

    lines = [
        f"# ZTHR Brownfield Rebuild & Factory Economics Report — `{econ['repo_name']}`",
        "",
        f"**Verdict:** `{v['recommendation']}`  ",
        f"**Rationale:** {v['rationale']}  ",
        f"**Plant Scaling Tier (`C6`):** {hb['scaling_tier']}  ",
        f"**License Gate (`C16`):** {v['license_gate_c16']}  ",
        f"**Pricing Schedule:** {econ['pricing_schedule']}",
        "",
        "## 1. Repository Topology (Consumed From Existing ZTHR AST Block · Cost: $0.00)",
        f"- **Production LOC:** {topo.get('prod_loc', 0):,} · **Routes:** {topo.get('routes', 0)} · **UI Screens:** {topo.get('ui_screens', 0)} · **DB Models:** {topo.get('db_models', 0)} · **Batch Jobs:** {topo.get('batch_jobs', 0)}",
        f"- **Estimated Datum Scope (`ZTHR II`):** ~{econ['obligations']['total_balloons']} balloons ({econ['obligations']['recurring_catalog_balloons']} recurring catalog / {econ['obligations']['novel_domain_balloons']} novel)",
        f"- **External Dependencies Requiring Twins (`B32`):** {', '.join(topo.get('external_dependencies', [])) or 'None'}",
        f"- **AST Defect Signals (Risk Index `{v['legacy_risk_index']}`):** {d.get('silent_exception_swallows', 0)} silent swallows · {d.get('float_currency_drifts', 0)} float currency drifts · {d.get('hardcoded_secrets', 0)} hardcoded secrets",
        "",
        "## 2. One-Time Factory Rebuild Compute (AI Tokens + CI — Not Craft Dev Payroll)",
        "| Stage | Governing Volume | Estimated Compute |",
        "| :--- | :--- | ---: |",
        f"| Baseline Extraction & Dual-Family Read (`I2`, `I24`) | ZTHR II | **${r['stage1_datum_capture_usd']:.2f}** |",
        f"| Autonomous Construction & Multi-Family Review (`B20`, `B26`) | ZTHR III | **${r['stage2_build_and_review_usd']:.2f}** |",
        f"| Digital Twins, Mutation & Commissioning CI (`B32`, `P5–P7`) | ZTHR III / IV | **${r['stage3_twins_and_ci_usd']:.2f}** |",
        f"| **Total One-Time Factory Compute** | **~{r['total_tokens_millions']}M tokens · {r['ci_compute_minutes']} CI mins · ~{r['autonomous_elapsed_hours']} hrs** | **${r['total_one_time_usd']:.2f}** |",
        f"- **Amortized Rebuild Compute per App (`C2`):** `${v['amortized_rebuild_per_app_usd']:.2f}`",
        "",
        "## 3. Ongoing Monthly Operating & Maintenance Meters (`C4`, `C13`)",
        f"- **Automated Maintenance, Mutation & Service Bulletins (`P15`, `P17`):** `${m['automated_maintenance_usd']:.2f} / mo`",
        f"- **Cloud Runtime Floor:** `${m['cloud_runtime_usd']:.2f} / mo`",
        f"- **Runtime AI Deterministic Sandwich (`B27`):** `${m['runtime_ai_sandwich_usd']:.2f} / mo`",
        f"- **Total Monthly Marginal AI + Infra Meter:** **`${m['total_monthly_usd']:.2f} / mo`** (`${m['unit_cost_per_active_user_mo']:.4f}`/user/mo · `${m['unit_cost_per_1k_jobs']:.3f}`/1k jobs)",
        "",
        "## 4. Irreducible Human Judgment Bounds & `C7` Plant P&L Honesty",
        f"- **One-Time Domain Holder Sign-Off & UAT FAI Witness (`I16`, `P7`):** ~{hb['domain_holder_signoff_fai_hours']} hrs",
        f"- **One-Time Metrology Novel Twin Calibration (`P1`, `B32`):** ~{hb['metrology_novel_twin_hours']} hrs",
        f"- **Ongoing Exception Desk (`C20`):** ~{hb['exception_mins_per_1k_jobs']} min / 1,000 jobs (~{hb['monthly_exception_desk_hours']} hrs/mo)",
        f"- **Marginal Annual Run-Rate:** `${v['annual_marginal_runrate_usd']:,.2f}/yr` · **Fractional Plant P&L (`C7`):** `${v['fractional_plant_share_annual_usd']:,.2f}/yr` ({v['plant_allocation_basis']})",
        f"- **Fully Loaded Annual Cost:** **`${v['fully_loaded_annual_usd']:,.2f}/yr`**",
    ]
    if "legacy_vs_fully_loaded_delta_usd" in v:
        lines.append(f"- **Annual Delta vs. Legacy Spend (Fully Loaded):** `${v['legacy_vs_fully_loaded_delta_usd']:,.2f}/yr` (marginal compute payback: ~{v['ai_compute_payback_days']} day(s))")
    return "\n".join(lines)


def synthesize_optional_deepseek(econ_payload: dict) -> str:
    """
    TODO(REPO_AGENT): Wire this function strictly to the repository's existing
    `guardrail-sandwich` block (B27) configured with DeepSeek (`deepseek-chat` / `deepseek-flash`),
    capped at <= 380 output tokens, sending ONLY `econ_payload` (never raw source code).
    """
    raise NotImplementedError("Wire to existing catalog `guardrail-sandwich` block before enabling --use-deepseek.")


def main() -> int:
    ap = argparse.ArgumentParser(description="ZTHR Brownfield Rebuild Advisor (Block-Composed CLI)")
    ap.add_argument("topology_json", type=Path, help="Path to topology JSON emitted by the existing ZTHR AST scanner block")
    ap.add_argument("--users", type=int, default=5000)
    ap.add_argument("--jobs", type=int, default=25000)
    ap.add_argument("--siblings", type=int, default=1)
    ap.add_argument("--regulated", action="store_true")
    ap.add_argument("--peak", action="store_true")
    ap.add_argument("--legacy-annual-usd", type=float, default=None)
    ap.add_argument("--plant-annual-opex", type=float, default=None)
    ap.add_argument("--fleet-apps", type=int, default=None)
    ap.add_argument("--json-out", type=Path, default=None)
    args = ap.parse_args()

    topo = json.loads(args.topology_json.read_text(encoding="utf-8"))
    econ = estimate_factory_rebuild(
        topo,
        active_users=args.users,
        jobs_per_month=args.jobs,
        sibling_apps_inheriting=args.siblings,
        regulated=args.regulated,
        peak_schedule=args.peak,
        legacy_annual_spend_usd=args.legacy_annual_usd,
        plant_annual_opex_usd=args.plant_annual_opex,
        fleet_apps_in_plant=args.fleet_apps,
    )
    if args.json_out:
        args.json_out.write_text(json.dumps(econ, indent=2) + "\n", encoding="utf-8")
    print(format_markdown_report(topo, econ))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
