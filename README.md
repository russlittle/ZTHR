# ZTHR — Zero Trust, High Reliability

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.23826734.svg)](https://doi.org/10.5281/zenodo.23826734) [![License: CC BY 4.0](https://img.shields.io/badge/License-CC%20BY%204.0-lightgrey.svg)](https://creativecommons.org/licenses/by/4.0/)

**AI writes code in seconds. ZTHR is the software factory that makes sure it works, stays safe, and is proven live before it ships.**

**Author:** Russ Little · **Edition:** ZTHR 2.0 (114 patterns across 4 volumes) · **DOI:** [10.5281/zenodo.23826734](https://doi.org/10.5281/zenodo.23826734) · **Site:** [zthr.ai](https://zthr.ai) · **Forum:** [GitHub Discussions](https://github.com/russlittle/ZTHR/discussions)

---

## Why ZTHR Matters

When AI generates thousands of lines of code at once, humans cannot read every diff carefully enough to catch subtle bugs, security holes, or drift. Moving authorship to AI while leaving quality in a human code-review queue simply moves the bottleneck.

ZTHR puts quality into the **environment around the AI** instead of relying on manual diff review:

1. **Free Like a Puppy (`ZTHR I`, `C1–C27`):** Charter the job, price real monthly AI/hosting meters, check inbound/outbound licenses (`C16`), and size human support before building.
2. **Intent as the Datum (`ZTHR II`, `I1–I28`):** Turn plain-English goals into numbered, human-signed requirements before code is written. Code is disposable; signed intent is the fixed datum.
3. **The Fixture Inversion (`ZTHR III`, `B1–B35`):** Build from pre-certified catalog blocks inside governed jigs, calibrated digital twins, and falsification-proven checks.
4. **Shipped Is Not Done (`ZTHR IV`, `P1–P24`):** Nothing passes until verified end-to-end in live Serving/UAT. An independent Metrology lab calibrates gauges and recalls drift.

---

## Live Evidence, Reference App & Tools

- **Web Front Door:** [zthr.ai](https://zthr.ai) (UAT preview: [zthr-ai--uat-iwz8px42.web.app](https://zthr-ai--uat-iwz8px42.web.app))
- **Live Reference App & Evidence:** **Student Advocate** (`FSL-1.1-ALv2`, Apache-2.0 in 2 years) — [Live App (`/studentadvocate`)](https://zthr.ai/studentadvocate) · [Evidence Map](docs/reference.html) · [App Preview](docs/advocate.html) · [`reference-implementation` branch](https://github.com/russlittle/ZTHR/tree/reference-implementation)
- **Intent Studio (`/intent`):** Captures plain-English requirements into a numbered, signed schematic (`intent/studio/`).
- **The Factory (`/plant`):** Tracks every station from Front Office and Engineering through Floor Build, QA, Rework, Metrology, Shipping, Fleet, and Night-Shift Maintenance (`intent/site/plant.html`).
- **14 Plant-Area Papers:** Illustrated PDF handbooks and interactive 3-depth guides at [zthr.ai/papers/](https://zthr.ai/papers/) (`intent/papers/pdf/` & `docs/papers/`).

---

## What Is in This Repository

| Path | Role |
| :--- | :--- |
| [`intent/`](intent/) | Intent Studio, 329-block catalog (`intent/catalog/`), factory stations (`intent/src/`), site builder (`intent/tools/build-site.ts`), and 8,900+ automated tests. |
| [`files/`](files/) | Clean-room ZTHR-built file-sharing product & WebDAV server built from governed blocks. |
| [`intake/`](intake/) | Public intake service for capturing structured product requests without exposing internal factory surfaces. |
| [`blocks/`](blocks/) | Standalone deterministic blocks—including `blocks/economics-estimator/` for pricing brownfield rebuilds. |
| [`registry/`](registry/) | Single-source canonical ZTHR 2.0 registry (`registry/ecosystem.json` — 114 patterns, 4 volumes, 8 closed loops, 4 seams, 6 scorecard metrics, 33/33 v1 crosswalk) + `validate_ecosystem.py`. |
| [`manuscripts/`](manuscripts/) | Full ZTHR 2.0 manuscripts (`ZTHR_I` through `ZTHR_IV` + `ZTHR_Series_Overview_v2.0.md`). |
| [`scripts/`](scripts/) | Registry & manuscript builders and link/freshness validators (`build_registry.py`, `build_papers.py`, `check_manuscript_links.py`). |
| [`tools/`](tools/) | Site link & CSP validator (`tools/linkcheck.py`) and `tools/brownfield-advisor/` (`adapter.py`, `topology_schema.json`). |
| [`docs/`](docs/) | Published `zthr.ai` site root (`docs/index.html`, `docs/assets/zthr-v2.js`, `docs/papers/`, `docs/registry/ecosystem.json`, `docs/legacy/home-v1/`). |
| [`control/`](control/) | Branch-protection expectations (`control/live-rules.json`) and factory control-plane state. |
| [`pdf/`](pdf/) | Published v1 paper editions (`ZTHR-paper.pdf`, `ZTHR-brief.pdf`, `ZTHR-executive-summary.pdf`). |
| [`.github/`](.github/) | CI gates (`Intent`, `Files`, `Supply chain`, `ZTHR v2.0 QMS Gates`), night-shift workflows, and Firebase Hosting deploy pipelines (`deploy.yml`, `deploy-uat.yml`). |

---

## Quick Verification Commands

```bash
# Validate the 114-pattern canonical registry and manuscript citations
python3 registry/validate_ecosystem.py
python3 scripts/check_manuscript_links.py

# Run the deterministic economics estimator & brownfield advisor
python3 blocks/economics-estimator/test_estimator.py
python3 tools/brownfield-advisor/adapter.py tools/brownfield-advisor/sample_topology.json

# Build the site, run Intent Studio & site contract tests, and check all links/CSP
cd intent && npm ci && npm run typecheck && npm test && npm run build
cd .. && python3 -I tools/linkcheck.py .
```

---

## Feedback & Discussions

Questions, experience reports, and sharp pushback are welcome in [GitHub Discussions](https://github.com/russlittle/ZTHR/discussions).

---

## Author's Note

Jigs, gauges, and datums are not only metaphors borrowed for software here. ZTHR grew out of practice: I first used this concept driving manufacturing robots from 3D models in the late 1990s, programming robot cells and verifying parts to tolerance in precision aerospace manufacturing. I had to keep changing the software to meet the physical gates of the real-world machine in a loop until the system locked in a quality result, then used that to calibrate the robot in a repeating process of accuracy improvement. The practical application of this in software development became clear when managing fleets of AI agents without spending eternity in PR review: AI can do the trial and error now, while we hold the measurement threshold and define success.

---

## Cite & License

Little, R. (2026). *ZTHR: Zero Trust – High Reliability* (Version 2.0 / Series Anchor). Zenodo. https://doi.org/10.5281/zenodo.23826734 (see [CITATION.cff](CITATION.cff)).

© 2026 Russ Little. Documentation, papers, and site content are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); software components and blocks use [`FSL-1.1-ALv2`](https://fsl.software/) (converts to `Apache-2.0` after 2 years).
