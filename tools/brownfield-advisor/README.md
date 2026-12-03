# ZTHR Brownfield Rebuild Advisor (`tools/brownfield-advisor/`)

Strict block-composition adapter (`B2` / `C2`) answering *"Is rebuilding this brownfield repo in our ZTHR factory worth it?"* using **factory-scale AI compute meters** rather than legacy craft developer payroll.

## Composition Architecture (Zero Duplication)
1. **Input (`topology_schema.json`):** Produced by extending `intent/blocks/library-scan` with a lightweight topology visitor.
2. **Core Math (`blocks/economics-estimator`):** Pure zero-network deterministic calculator (`$0.00`).
3. **Optional Executive Synthesis:** Route output JSON strictly through a `guardrail-sandwich` block (`B27`) configured with DeepSeek (`deepseek-chat` / `deepseek-flash`, max 380 output tokens, telemetry-only payload).
