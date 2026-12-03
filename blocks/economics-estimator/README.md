# Catalog Block: `economics-estimator@2.0.0`

**ZTHR Pattern Alignment:** `B2` (Parts Catalog with Purpose Notes), `B3` (Test the Part Where It Lives), `C4` (Metered Unit Economics), `C6` (Step-Function Walls), `C7` (Pay for the Plant Explicitly), `C13` (Cost-to-Serve Tolerance), `C16` (License Boundary), `I24` (Brownfield Baselines).

## Purpose
Pure, zero-network deterministic calculator transforming standardized repository topology JSON (emitted by the existing ZTHR AST scanner block) and operating load parameters into factory-scale AI compute rebuild estimates, ongoing monthly meters, separate `C7` Plant P&L allocations, and irreducible human judgment bounds.

## Explicit Non-Goals (Reuse Boundaries — `B2`)
- **Do NOT duplicate AST/regex parsing here:** extend the existing ZTHR AST scanner block (`intent/blocks/library-scan`) with a lightweight topology visitor to emit `topology_schema.json`.
- **Do NOT duplicate guardrails here:** optional DeepSeek executive synthesis routes strictly through the `guardrail-sandwich` block (`B27`).
