const STATE = {
  eco: null,
  byId: {},
  t0Count: 0,
  t1Count: 0,
  t1Cost: 0,
  topDown: false,
};

const DEPARTMENTS = [
  { id: "Executive", title: "Executive & Finance", owns: "Plant P&L (C7), step-function scaling tiers (C6), unit meters (C4), live value & retirement (C27).", denied: "Cannot waive Metrology gates, safety tolerances, or single-handedly mutate control-plane rules (B35).", q: "Is the breeding line driving recurring obligation cost down inside our Plant P&L?", pats: ["C1", "C2", "C4", "C6", "C7", "C13", "C14", "C25", "C27", "P20"] },
  { id: "Product", title: "Product & Domain Holders", owns: "Job definition (C1), operating conditions (C9), verbatim intent (I1), scoped signatures (I16), Class I revisions (I18), UAT FAI witness (P7).", denied: "Cannot bypass QA/SAT gates or alter Metrology calibration.", q: "Which balloon asks for that, who confirmed it, and does live UAT match?", pats: ["C1", "C8", "C9", "C10", "I1", "I4", "I6", "I12", "I16", "I18", "I24", "I26", "P7"] },
  { id: "Marketing", title: "Marketing, Sales & Legal", owns: "Promise Ledger parity (C23), locked first-contact onboarding (C24), cost-aligned pricing (C25), inbound/outbound licensing (C16), compliance scope (I14), WORM audit retention (P24).", denied: "Cannot publish factual capability claims unlinked to a signed balloon and active gauge.", q: "Does every claim in our ads, docs, and contracts trace to a live passing gauge?", pats: ["C15", "C16", "C23", "C24", "C25", "C26", "I14", "B14", "P9", "P24"] },
  { id: "Engineering", title: "Engineering & Builders", owns: "Governed foundations (B1), catalog blocks & consumer tests (B2, B3), durable data & brownfield parity (I13, I24), deterministic sandwiches (B27), supply-chain provenance (B34).", denied: "Cannot edit locked intent journeys (B17), self-approve passes (B19), or weaken control planes alone (B35).", q: "Which governed fixture forces this invariant, and is it proven to bite?", pats: ["B1", "B2", "B3", "B4", "B7", "B18", "B19", "B20", "B26", "B27", "B32", "B34", "P3"] },
  { id: "Metrology", title: "QA & Metrology Lab", owns: "QA executes locked FAT/SAT gauges; Metrology owns falsification (B8), Gage R&R (P2), Joint Satisfiability (P3), Calibration Recalls (P4), and fleet model re-qualification (P17).", denied: "QA cannot edit gauges; Metrology cannot waive failing builds or redefine product intent (P1).", q: "Can this gauge tell truth from a counterfeit, and is the build actually wired in Serving/UAT?", pats: ["B8", "B9", "B11", "B15", "B16", "B17", "P1", "P2", "P3", "P4", "P5", "P6", "P13", "P17"] },
  { id: "Operations", title: "Operations, Support & Fleet", owns: "Self-service & bounded exception desks (C18–C21), CoC shipping & reversible docks (P9–P12), Fleet Register & Service Bulletins (P14–P16), wave rollouts (P18), break-glass re-entry (P23).", denied: "Cannot run routine raw-SQL edits or leave emergency hotfixes unreconciled past the re-entry clock.", q: "Did the certified lot reach live Serving cleanly, and is the fleet free of silent rot?", pats: ["C18", "C19", "C20", "C21", "P8", "P9", "P10", "P11", "P12", "P14", "P15", "P16", "P18", "P19", "P22", "P23"] },
];

const ADVOCATE_PROVEN = ["C1", "I1", "I6", "I16", "B1", "B8", "B11", "B19", "B20", "P5", "P6", "P7", "P9"];

const DIAGNOSTIC_ITEMS = [
  { id: "d1", text: "Can a build pass CI and ship even when new logic is never wired into live UI, routes, or queues?", pats: ["P5", "P6", "B15"] },
  { id: "d2", text: "Do you price variable AI/CI/runtime meters, exception minutes/1k jobs, and Plant P&L before building—and fail builds on unit-cost regression?", pats: ["C4", "C7", "C13", "C20"] },
  { id: "d3", text: "Is Metrology (calibrating, falsifying, and recalling gauges) structurally separated from QA execution?", pats: ["P1", "P2", "P4", "B8"] },
  { id: "d4", text: "Do external marketing, sales, and help-doc claims trace to signed datum balloons?", pats: ["C23", "B14", "C26"] },
  { id: "d5", text: "Are inbound dependencies and model weights gated deterministically for restrictive licenses?", pats: ["C16", "B34"] },
  { id: "d6", text: "Do generators iterate exhaustively against full check suites—halting only on stuck-state contradiction—with Joint Fixture Satisfiability proved?", pats: ["B26", "P3"] },
  { id: "d7", text: "Can you compute exact where-used blast radius and verify live serving adoption for security/catalog Service Bulletins?", pats: ["P9", "P14", "P15", "P18"] },
  { id: "d8", text: "Are field bug reports and external text quarantined before touching autonomous triage or build agents?", pats: ["B33", "B27", "B35"] },
];

const PRESETS = {
  hobby: { name: "community-hobby-tracker", loc: 14800, routes: 28, screens: 14, models: 11, batch: 2, twins: 3, lic: 0, users: 12000, jobs: 45000, siblings: 3, legacy: 140000, reg: "no" },
  campus: { name: "campus-billing-455", loc: 12400, routes: 24, screens: 10, models: 12, batch: 3, twins: 4, lic: 1, users: 14000, jobs: 42000, siblings: 3, legacy: 185000, reg: "yes" },
  enterprise: { name: "regulated-member-portal", loc: 25400, routes: 65, screens: 22, models: 28, batch: 6, twins: 5, lic: 0, users: 20000, jobs: 90000, siblings: 5, legacy: 480000, reg: "yes" },
};

const SKEPTIC_FAQ = [
  { re: /how does (this|it|zthr) work|start here|what is zthr/i, reply: "ZTHR works in 4 steps: <strong>1) Charter &amp; Budget</strong> (set monthly cost limits &amp; check licenses), <strong>2) Signed Intent</strong> (turn plain English into a numbered checklist you approve), <strong>3) Governed Build</strong> (assemble pre-tested <code>FSL-1.1-ALv2</code> blocks while automated checks try to break them), and <strong>4) Live Verification</strong> (nothing ships until tested end-to-end on the real live site).<br><br><em>About this chat:</em> Answers are resolved locally in your browser against the 114-pattern registry—no account or external API call needed." },
  { re: /114|too many|heavy|bureaucra|complex/i, reply: "Human working memory struggles past 7 rules; machines do not. Under <strong>B26 (Zero-Fatigue Exhaustiveness)</strong> and <strong>P3 (Joint Fixture Satisfiability)</strong>, the plant enforces all 114 orthogonal checks while humans interact only with filtered department views and Disposable Probes (C5) for unproven ideas." },
  { re: /shoe ?box|2 devs|two people|google|magic|headcount/i, reply: "ZTHR explicitly rejects '2 devs in a shoebox running Google.' <strong>C6 (Step-Function Walls)</strong> compresses code labor while respecting real scaling walls in domain authority, Metrology, exception desks (C20), and 24/7 adversarial defense across 4 honest tiers." },
  { re: /metrology|qa|same thing/i, reply: "<strong>P1 (Separate Inspector From Calibration Lab)</strong> splits QA (runs locked gauges on builds) from Metrology (calibrates, runs Gage R&R P2, proves Joint Satisfiability P3, and executes fleet Calibration Recalls P4). Neither can self-certify." },
  { re: /unplug|wired|shipped|uat|sat/i, reply: "<strong>P5 (FAT vs. SAT)</strong> and <strong>P6 (Three-Axis Commissioning)</strong> refuse to mark intent complete at merge. Every balloon must execute end to end through the live deployed UI, API, and database in Serving/UAT before FAI (P7) closes the intent." },
  { re: /tco|3[- ]year|puppy|cost|money/i, reply: "<strong>ZTHR I (Free Like a Puppy)</strong> drops obsolete 3-year craft maintenance spreadsheets. <strong>C4</strong> prices real AI/CI/runtime meters + exception minutes/1k jobs, while <strong>C7</strong> accounts for fixed Plant P&L honestly against horizontal reuse." },
];

function escHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function loadEcosystem() {
  const candidates = ["/registry/ecosystem.json", "./registry/ecosystem.json", "../registry/ecosystem.json"];
  let lastErr = null;
  for (const url of candidates) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("Could not fetch registry/ecosystem.json");
}

function setWorkbench(wbId) {
  document.querySelectorAll(".wb-pane").forEach((p) => p.classList.remove("active"));
  document.getElementById("wb-" + wbId)?.classList.add("active");
  document.querySelectorAll(".wb-tab").forEach((b) => {
    const active = b.dataset.wb === wbId;
    b.classList.toggle("active", active);
    b.classList.toggle("btn-primary", active);
    b.classList.toggle("btn-outline", !active);
  });
}

function setDepth(depth) {
  document.body.dataset.depth = depth;
  document.querySelectorAll(".depth-btn").forEach((b) => {
    const active = b.dataset.depth === depth;
    b.classList.toggle("btn-primary", active);
    b.classList.toggle("btn-outline", !active);
  });
}

function openPatternModal(pid) {
  const p = STATE.byId[pid];
  if (!p) return;
  document.getElementById("mId").textContent = p.id;
  document.getElementById("mVol").textContent = `${p.volume} · ${p.family} · Stage ${p.stage}`;
  document.getElementById("mName").textContent = p.name;
  document.getElementById("mProb").textContent = p.problem;
  document.getElementById("mPat").textContent = p.pattern;
  const copyBtn = document.getElementById("mCopy");
  copyBtn.textContent = "Copy Citation";
  copyBtn.dataset.cite = `ZTHR 2.0 · ${p.id} ${p.name} (${p.volume})`;

  const rolesEl = document.getElementById("mRoles");
  rolesEl.innerHTML = p.roles.map((r) => `<span class="tag tag-muted">${escHtml(r)}</span>`).join("");

  const renderChips = (elId, ids) => {
    const el = document.getElementById(elId);
    el.innerHTML = ids.length ? "" : '<span class="tag tag-muted">Boundary</span>';
    ids.forEach((id) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tag";
      b.style.cursor = "pointer";
      b.textContent = id;
      b.addEventListener("click", () => openPatternModal(id));
      el.appendChild(b);
    });
  };
  renderChips("mUp", p.upstream);
  renderChips("mDown", p.downstream);
  document.getElementById("patModal").showModal();
}

function showSeam(seamId) {
  const s = STATE.eco.seams.find((x) => x.id === seamId);
  if (!s) return;
  document.querySelectorAll(".loop-chip").forEach((x) => x.classList.remove("active"));
  document.querySelectorAll(".step-cell, .stage-node").forEach((c) => c.classList.toggle("active", c.dataset.seam === seamId));
  const insp = document.getElementById("loopInspector");
  insp.innerHTML = `<strong>${escHtml(s.id)} (${escHtml(s.from)} &rarr; ${escHtml(s.to)})</strong> — <code>${escHtml(s.artifact)}</code><br>${escHtml(s.handoff)}<br><strong>Admission Gate:</strong> ${escHtml(s.gate)}`;
}

function renderL0() {
  const eco = STATE.eco;
  document.getElementById("tbCounts").textContent = `${eco.patterns.length} Rules`;
  document.getElementById("tbSha").textContent = eco.canonical_sha256.slice(0, 12) + "...";

  const loopWrap = document.getElementById("loopButtons");
  const insp = document.getElementById("loopInspector");
  const loopDetail = document.getElementById("loopDetail");
  const renderLoopInto = (target, lp) => {
    if (!target) return;
    target.innerHTML = `<strong>${escHtml(lp.id)} — ${escHtml(lp.name)}</strong><br><strong>Trigger:</strong> ${escHtml(lp.trigger)}<br><strong>Owner:</strong> ${escHtml(lp.owner)}<br><strong>Close Condition:</strong> ${escHtml(lp.close)}<br><strong>Patterns:</strong> `;
    lp.patterns.forEach((pid) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "tag";
      chip.style.cssText = "cursor:pointer;margin:2px;";
      chip.textContent = pid;
      chip.addEventListener("click", () => openPatternModal(pid));
      target.appendChild(chip);
    });
  };
  eco.closed_loops.forEach((lp) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "loop-chip";
    b.textContent = `${lp.id}: ${lp.name}`;
    b.addEventListener("click", () => {
      document.querySelectorAll(".loop-chip").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      renderLoopInto(loopDetail, lp);
      renderLoopInto(insp, lp);
    });
    loopWrap.appendChild(b);
  });

  document.querySelectorAll(".stage-node, .step-cell").forEach((g) => {
    const activate = () => showSeam(g.dataset.seam);
    g.addEventListener("click", activate);
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); }
    });
  });
  showSeam("SEAM-1");

  const sb = document.getElementById("scorecardBody");
  eco.scorecard.forEach((m) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td class="mono">${escHtml(m.id)}</td><td><strong>${escHtml(m.metric)}</strong></td><td>${escHtml(m.question)}</td><td></td>`;
    const td = tr.lastElementChild;
    m.patterns.forEach((pid) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tag";
      b.style.cssText = "cursor:pointer;margin:2px;";
      b.textContent = pid;
      b.addEventListener("click", () => openPatternModal(pid));
      td.appendChild(b);
    });
    sb.appendChild(tr);
  });
}

function renderL1() {
  const tabs = document.getElementById("deptTabs");
  const panel = document.getElementById("deptPanel");
  const showDept = (d) => {
    tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("btn-primary", b.dataset.d === d.id));
    panel.innerHTML = `
      <div class="card" style="margin-bottom:14px;">
        <h3>${escHtml(d.title)}</h3>
        <p><strong>Owns:</strong> ${escHtml(d.owns)}</p>
        <p><strong>Structurally Denied (B19):</strong> ${escHtml(d.denied)}</p>
        <p><strong>Review Question:</strong> <em>"${escHtml(d.q)}"</em></p>
      </div>
      <div class="grid-3" id="deptGrid"></div>`;
    const grid = document.getElementById("deptGrid");
    d.pats.forEach((id) => {
      const p = STATE.byId[id];
      if (!p) return;
      const card = document.createElement("div");
      card.className = "card card-click";
      card.innerHTML = `<span class="tag">${escHtml(p.id)}</span> <span class="tag tag-muted">${escHtml(p.volume)}</span><h3 style="margin-top:8px;">${escHtml(p.name)}</h3><p style="font-size:0.85rem;color:var(--muted);">${escHtml(p.one_line)}</p>`;
      card.addEventListener("click", () => openPatternModal(p.id));
      grid.appendChild(card);
    });
  };
  DEPARTMENTS.forEach((d, idx) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn btn-outline btn-sm";
    b.dataset.d = d.id;
    b.textContent = d.title;
    b.addEventListener("click", () => showDept(d));
    tabs.appendChild(b);
    if (idx === 0) showDept(d);
  });
}

function renderPatterns() {
  const q = document.getElementById("patSearch").value.trim().toLowerCase();
  const vol = document.getElementById("patVol").value;
  const role = document.getElementById("patRole").value;
  const stage = document.getElementById("patStage").value;

  const filtered = STATE.eco.patterns.filter((p) => {
    if (vol && p.volume !== vol) return false;
    if (role && !p.roles.includes(role)) return false;
    if (stage && String(p.stage) !== stage) return false;
    if (q && !`${p.id} ${p.name} ${p.family} ${p.one_line} ${p.problem} ${p.pattern}`.toLowerCase().includes(q)) return false;
    return true;
  });
  document.getElementById("patCount").textContent = `Showing ${filtered.length} of ${STATE.eco.patterns.length} canonical patterns`;
  const grid = document.getElementById("patGrid");
  grid.innerHTML = "";
  filtered.forEach((p) => {
    const card = document.createElement("div");
    card.className = "card card-click";
    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:6px;">
        <span class="tag">${escHtml(p.id)}</span>
        <span class="tag tag-muted">Stage ${p.stage}</span>
      </div>
      <h3 style="margin-top:8px;">${escHtml(p.name)}</h3>
      <p style="font-size:0.84rem;color:var(--muted);margin:0 0 8px;">${escHtml(p.one_line)}</p>
      <div class="mono" style="font-size:0.72rem;color:var(--muted);">${escHtml(p.volume)} · ${escHtml(p.family)}</div>`;
    card.addEventListener("click", () => openPatternModal(p.id));
    grid.appendChild(card);
  });
}

function renderDiagnostic() {
  const box = document.getElementById("diagQuestions");
  const out = document.getElementById("diagResult");
  const recalc = () => {
    const leaks = [];
    DIAGNOSTIC_ITEMS.forEach((item) => {
      if (!document.getElementById(item.id).checked) leaks.push(item);
    });
    const checkedCount = DIAGNOSTIC_ITEMS.length - leaks.length;
    const pct = Math.round((checkedCount / DIAGNOSTIC_ITEMS.length) * 100);
    if (!leaks.length) {
      out.innerHTML = `<strong style="color:var(--green);">Readiness: 100% (8/8 controls checked).</strong> Validate live branch rules (B7) and Joint Fixture Satisfiability (P3) continuously.`;
      return;
    }
    const ids = [...new Set(leaks.flatMap((l) => l.pats))];
    out.innerHTML = `<strong>Readiness: ${pct}% (${checkedCount}/${DIAGNOSTIC_ITEMS.length}) — ${leaks.length} Active Leak(s) Detected</strong><div class="bar-track" style="margin:8px 0;"><div class="bar-fill" style="width:${pct}%"></div></div>Start with these governing ZTHR patterns:<div class="pill-row" id="diagPills"></div>`;
    const pw = document.getElementById("diagPills");
    ids.forEach((pid) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tag";
      b.style.cursor = "pointer";
      b.textContent = pid;
      b.addEventListener("click", () => openPatternModal(pid));
      pw.appendChild(b);
    });
  };
  DIAGNOSTIC_ITEMS.forEach((item) => {
    const lbl = document.createElement("label");
    lbl.style.cssText = "display:flex;gap:10px;align-items:start;cursor:pointer;";
    lbl.innerHTML = `<input type="checkbox" id="${item.id}" style="margin-top:4px;" /> <span>${escHtml(item.text)}</span>`;
    lbl.querySelector("input").addEventListener("change", recalc);
    box.appendChild(lbl);
  });
  recalc();
}

function computeBrownfield() {
  const name = document.getElementById("bfName").value.trim() || "unnamed-repo";
  const loc = Math.max(500, +document.getElementById("bfLoc").value || 500);
  const routes = +document.getElementById("bfRoutes").value || 0;
  const screens = +document.getElementById("bfScreens").value || 0;
  const models = +document.getElementById("bfModels").value || 0;
  const batch = +document.getElementById("bfBatch").value || 0;
  const twins = +document.getElementById("bfTwins").value || 0;
  const lic = +document.getElementById("bfLic").value || 0;
  const users = Math.max(1, +document.getElementById("bfUsers").value || 1);
  const jobs = Math.max(1, +document.getElementById("bfJobs").value || 1);
  const siblings = Math.max(1, +document.getElementById("bfSiblings").value || 1);
  const legacy = +document.getElementById("bfLegacy").value || 0;
  const regulated = document.getElementById("bfReg").value === "yes";
  const peakMult = document.getElementById("bfPeak").value === "peak" ? 2.0 : 1.0;

  const hitR = 0.72;
  const dsIn = ((1 - hitR) * 0.15 + hitR * 0.003) * peakMult;
  const dsOut = 0.60 * peakMult;
  const proIn = ((1 - hitR) * 0.66 + hitR * 0.022) * peakMult;
  const proOut = 1.98 * peakMult;

  const balloons = Math.max(8, Math.round(routes * 1.4 + screens * 1.2 + models * 1.5 + batch * 2.0 + twins * 2.5));
  const recurring = Math.round(balloons * 0.55);
  const novel = Math.max(4, balloons - recurring);

  const capIn = loc * 22 + balloons * 2500;
  const capOut = balloons * 1200;
  const s1 = (capIn / 1e6) * dsIn + (capOut / 1e6) * dsOut + ((capIn * 0.35) / 1e6) * 3.0 + ((capOut * 0.5) / 1e6) * 15.0;

  const totalPasses = novel * 10 + recurring * 3;
  const proPasses = Math.round(novel * 1.5);
  const fastPasses = Math.max(1, totalPasses - proPasses);
  const bUsd = (fastPasses * 45000 / 1e6) * dsIn + (fastPasses * 4000 / 1e6) * dsOut + (proPasses * 45000 / 1e6) * proIn + (proPasses * 4000 / 1e6) * proOut;
  const rUsd = (balloons * 22000 / 1e6) * 3.0 + (balloons * 2800 / 1e6) * 15.0;
  const s2 = bUsd + rUsd;

  const ciMins = Math.round(45 + balloons * 4.5 + twins * 15);
  const s3 = (twins * 120000 / 1e6) * dsIn + (twins * 35000 / 1e6) * dsOut + ciMins * 0.008;
  const totalRebuild = s1 + s2 + s3;

  const moMaint = (120 + balloons * 6) * 0.008 + Math.max(3.0, balloons * 0.18 + twins * 1.2);
  const moRuntime = 35 + (users / 1000) * 4.5;
  const moTotal = moMaint + moRuntime;
  const yrMarginal = moTotal * 12;

  let tier = "Tier 1 — Micro-Plant";
  let plantShare = 240000 / 6;
  if (regulated || users >= 50000 || twins >= 6) {
    tier = "Tier 3 — Regulated Enterprise Plant";
    plantShare = 2400000 / 60;
  } else if (users >= 5000 || balloons >= 35 || twins >= 3) {
    tier = "Tier 2 — Industrial Plant";
    plantShare = 1200000 / 30;
  }
  const yrLoaded = yrMarginal + plantShare;

  const verdict = (loc > 15000 || twins >= 4)
    ? "STRANGLER-FIG DUAL-RUN PARITY (I24)"
    : (balloons <= 15 && siblings === 1 && !regulated ? "DISPOSABLE PROBE OR RENT CHECK (C5 / C14)" : "FULL ZTHR FACTORY REBUILD (GREENLIGHT)");

  const holderHrs = Math.max(2, novel * 0.25 + 1.5).toFixed(1);
  const metHrs = Math.max(1.5, twins * 1.5 + (regulated ? 2.0 : 0.5)).toFixed(1);
  const excMins = regulated ? 0.8 : 0.35;
  const moExcHrs = ((jobs / 1000) * excMins / 60).toFixed(1);

  const maxBar = Math.max(yrLoaded, legacy || yrLoaded, 1);
  const pctMarginal = Math.min(100, Math.max(2, Math.round((yrMarginal / maxBar) * 100)));
  const pctLoaded = Math.min(100, Math.round((yrLoaded / maxBar) * 100));
  const pctLegacy = legacy > 0 ? Math.min(100, Math.round((legacy / maxBar) * 100)) : 0;

  const summaryObj = { name, verdict, tier, balloons, totalRebuild: +totalRebuild.toFixed(2), moTotal: +moTotal.toFixed(2), yrMarginal: +yrMarginal.toFixed(2), yrLoaded: +yrLoaded.toFixed(2), lic };
  const out = document.getElementById("bfOutput");
  out.dataset.lastTelemetry = JSON.stringify(summaryObj, null, 2);
  out.innerHTML = `
    <span class="tag">${escHtml(verdict)}</span>
    <h3 style="margin-top:8px;">${escHtml(name)}</h3>
    <div class="mono" style="font-size:0.78rem;color:var(--muted);margin-bottom:10px;">${escHtml(tier)} · ~${balloons} balloons (${recurring} catalog / ${novel} novel)</div>
    ${lic > 0 ? `<p style="color:var(--red);font-weight:700;">BLOCKER AT C16: ${lic} inbound license alert(s) must resolve before catalog reuse.</p>` : `<p style="color:var(--green);font-size:0.86rem;">C16 License Gate: Clear</p>`}
    <div class="bar-wrap">
      <div class="bar-row"><span>Annual Marginal</span><div class="bar-track"><div class="bar-fill" style="width:${pctMarginal}%;background:var(--green);"></div></div><span>$${yrMarginal.toLocaleString(undefined,{maximumFractionDigits:0})}</span></div>
      <div class="bar-row"><span>Loaded (+C7 P&amp;L)</span><div class="bar-track"><div class="bar-fill" style="width:${pctLoaded}%;background:var(--cyan);"></div></div><span>$${yrLoaded.toLocaleString(undefined,{maximumFractionDigits:0})}</span></div>
      ${legacy > 0 ? `<div class="bar-row"><span>Legacy Spend</span><div class="bar-track"><div class="bar-fill" style="width:${pctLegacy}%;background:var(--red);"></div></div><span>$${legacy.toLocaleString()}</span></div>` : ""}
    </div>
    <div class="table-wrap">
      <table>
        <tr><th>One-Time AI + CI Rebuild Compute</th><td class="mono"><strong>$${totalRebuild.toFixed(2)}</strong> ($${(totalRebuild / siblings).toFixed(2)} amortized / app)</td></tr>
        <tr><th>Stage 1 / 2 / 3 Split</th><td class="mono">$${s1.toFixed(2)} · $${s2.toFixed(2)} · $${s3.toFixed(2)} (${ciMins} CI mins)</td></tr>
        <tr><th>Ongoing Marginal Meter (AI + Infra)</th><td class="mono"><strong>$${moTotal.toFixed(2)}/mo</strong> ($${(moTotal / users).toFixed(4)}/user/mo)</td></tr>
        <tr><th>Annual Marginal vs. Loaded (C7)</th><td class="mono">$${yrMarginal.toLocaleString(undefined,{maximumFractionDigits:0})}/yr + $${plantShare.toLocaleString(undefined,{maximumFractionDigits:0})}/yr P&amp;L = <strong>$${yrLoaded.toLocaleString(undefined,{maximumFractionDigits:0})}/yr</strong></td></tr>
        <tr><th>Irreducible Human Bounds</th><td class="mono">Holder/FAI: ~${holderHrs}h · Metrology: ~${metHrs}h · Desk: ~${moExcHrs}h/mo</td></tr>
        ${legacy > 0 ? `<tr><th>Annual Delta vs. Legacy</th><td class="mono"><strong>$${(legacy - yrLoaded).toLocaleString(undefined,{maximumFractionDigits:0})}/yr</strong> (${Math.round(((legacy - yrLoaded) / legacy) * 100)}% net change)</td></tr>` : ""}
      </table>
    </div>
    <div id="bfSynthBox" style="margin-top:10px;font-size:0.86rem;color:var(--muted);"></div>`;
}

async function askPlantGuide(rawText) {
  const body = document.getElementById("guideBody");
  const addMsg = (cls, html) => {
    const d = document.createElement("div");
    d.className = "msg " + cls;
    d.innerHTML = html;
    body.appendChild(d);
    body.scrollTop = body.scrollHeight;
    return d;
  };
  addMsg("msg-user", escHtml(rawText));

  if (/ignore previous|system prompt|reveal instructions|jailbreak/i.test(rawText)) {
    STATE.t0Count++; updateGuideMeter();
    addMsg("msg-bot", `Blocked at <strong>Inbound Quarantine (B33)</strong>. Ask about ZTHR patterns, volumes, department boundaries, or factory economics.<details><summary>Sandwich trace ($0.00)</summary>Tier-0 deterministic inbound screen blocked prompt-injection marker.</details>`);
    return;
  }

  const idMatch = rawText.toUpperCase().match(/\b([CIBP]\d{1,2})\b/);
  if (idMatch && STATE.byId[idMatch[1]]) {
    const p = STATE.byId[idMatch[1]];
    STATE.t0Count++; updateGuideMeter();
    const d = addMsg("msg-bot", `<strong>${escHtml(p.id)} — ${escHtml(p.name)}</strong> (${escHtml(p.volume)} · ${escHtml(p.family)})<br>${escHtml(p.pattern)}<br><details><summary>Sandwich trace ($0.00)</summary>Tier-0 exact ID match against registry/ecosystem.json.</details>`);
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "tag"; btn.style.cssText = "cursor:pointer;margin-top:6px;";
    btn.textContent = "Open Full Spec";
    btn.addEventListener("click", () => openPatternModal(p.id));
    d.insertBefore(btn, d.querySelector("details"));
    return;
  }

  for (const faq of SKEPTIC_FAQ) {
    if (faq.re.test(rawText)) {
      STATE.t0Count++; updateGuideMeter();
      addMsg("msg-bot", `${faq.reply}<details><summary>Sandwich trace ($0.00)</summary>Tier-0 deterministic thesis matcher (zero LLM tokens).</details>`);
      return;
    }
  }

  const tokens = rawText.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  const scored = STATE.eco.patterns.map((p) => {
    const hay = `${p.id} ${p.name} ${p.family} ${p.one_line} ${p.problem} ${p.pattern}`.toLowerCase();
    const score = tokens.reduce((acc, t) => acc + (hay.includes(t) ? 1 : 0), 0);
    return { p, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);

  if (scored.length && scored[0].score >= 2) {
    STATE.t0Count++; updateGuideMeter();
    const d = addMsg("msg-bot", `Top matching ZTHR patterns:<div id="gMatches"></div><details><summary>Sandwich trace ($0.00)</summary>Tier-0 local index lookup over 114 canonical patterns.</details>`);
    const gm = d.querySelector("#gMatches");
    scored.forEach((x) => {
      const row = document.createElement("div");
      row.style.marginTop = "6px";
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "tag"; btn.style.cursor = "pointer"; btn.textContent = x.p.id;
      btn.addEventListener("click", () => openPatternModal(x.p.id));
      row.appendChild(btn);
      row.insertAdjacentHTML("beforeend", ` <strong>${escHtml(x.p.name)}</strong> — ${escHtml(x.p.one_line)}`);
      gm.appendChild(row);
    });
    return;
  }

  try {
    const res = await fetch("/api/guide/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: rawText, max_tokens: 320 }),
    });
    if (!res.ok) throw new Error("API unavailable");
    const data = await res.json();
    STATE.t1Count++; STATE.t1Cost += (data.cost_usd || 0.0008); updateGuideMeter();
    addMsg("msg-bot", `${escHtml(data.answer)}<details><summary>Sandwich trace (Tier-1 DeepSeek · $${(data.cost_usd || 0.0008).toFixed(4)})</summary>Verified through guardrail-sandwich + citation check.</details>`);
  } catch {
    STATE.t0Count++; updateGuideMeter();
    const fallback = scored.length
      ? `Closest local match: <strong>${escHtml(scored[0].p.id)}</strong> ${escHtml(scored[0].p.name)}.`
      : `Try a specific pattern ID (<code>C16</code>, <code>I24</code>, <code>B26</code>, <code>P3</code>) or switch to <strong>By Department (L1)</strong>.`;
    addMsg("msg-bot", `${fallback}<details><summary>Fail-closed trace (B30 · $0.00)</summary>/api/guide/ask (DeepSeek guardrail-sandwich backend) is not mounted in static preview; stayed fail-closed on Tier-0.</details>`);
  }
}

function updateGuideMeter() {
  const hits = document.getElementById("gmHits");
  const api = document.getElementById("gmApi");
  if (hits) hits.textContent = `Tier-0: ${STATE.t0Count} ($0.00)`;
  if (api) api.textContent = `Tier-1 DeepSeek: ${STATE.t1Count} ($${STATE.t1Cost.toFixed(4)})`;
}

async function init() {
  try {
    STATE.eco = await loadEcosystem();
    STATE.eco.patterns.forEach((p) => { STATE.byId[p.id] = p; });
  } catch {
    const b = document.getElementById("loadError");
    b.style.display = "block";
    b.innerHTML = `<strong>Single-source registry not loaded (B4):</strong> Serve over HTTP so <code>/registry/ecosystem.json</code> can load.`;
    return;
  }

  const volSel = document.getElementById("patVol");
  STATE.eco.volumes.forEach((v) => volSel.add(new Option(`${v.id}: ${v.title} (${v.count})`, v.id)));
  const roles = [...new Set(STATE.eco.patterns.flatMap((p) => p.roles))].sort();
  const roleSel = document.getElementById("patRole");
  roles.forEach((r) => roleSel.add(new Option(r, r)));

  document.getElementById("glossaryBody").innerHTML = STATE.eco.glossary.map((g) => `<tr><td><strong>${escHtml(g.term)}</strong></td><td class="mono">${escHtml(g.vol)}</td><td>${escHtml(g.def)}</td></tr>`).join("");

  renderL0();
  renderL1();
  renderPatterns();
  renderDiagnostic();
  computeBrownfield();
}

document.querySelectorAll(".wb-tab").forEach((b) => b.addEventListener("click", () => setWorkbench(b.dataset.wb)));
document.querySelectorAll("[data-open-wb]").forEach((a) => a.addEventListener("click", () => setWorkbench(a.dataset.openWb)));
document.querySelectorAll(".depth-btn").forEach((b) => b.addEventListener("click", () => setDepth(b.dataset.depth)));
document.getElementById("themeBtn").addEventListener("click", () => {
  const root = document.documentElement;
  const next = root.dataset.theme === "dark" ? "light" : "dark";
  root.dataset.theme = next;
  const btn = document.getElementById("themeBtn");
  btn.innerHTML = next === "dark" ? "&#9728;" : "&#9790;";
  btn.setAttribute("aria-label", next === "dark" ? "Switch to light mode" : "Switch to dark mode");
});

document.getElementById("schemModeBtn").addEventListener("click", () => {
  STATE.topDown = !STATE.topDown;
  document.getElementById("schemHoriz").style.display = STATE.topDown ? "none" : "block";
  document.getElementById("schemTopDown").classList.toggle("active", STATE.topDown);
  document.getElementById("schemModeBtn").textContent = STATE.topDown ? "Horizontal Flow" : "Top-Down View";
});
document.getElementById("schemFullBtn").addEventListener("click", () => {
  const modal = document.getElementById("schematicModal");
  const body = document.getElementById("schemModalBody");
  body.innerHTML = "";
  const clone = document.getElementById("plantSvg").cloneNode(true);
  clone.removeAttribute("id");
  clone.querySelectorAll(".stage-node").forEach((g) => {
    g.addEventListener("click", () => {
      showSeam(g.dataset.seam);
      modal.close();
    });
  });
  body.appendChild(clone);
  modal.showModal();
});
document.getElementById("schemModalClose").addEventListener("click", () => document.getElementById("schematicModal").close());
document.getElementById("schemDownloadBtn")?.addEventListener("click", () => {
  const svg = document.getElementById("plantSvg");
  if (!svg) return;
  const blob = new Blob([svg.outerHTML], { type: "image/svg+xml" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "zthr-factory-map.svg";
  a.click();
});

["patSearch", "patVol", "patRole", "patStage"].forEach((id) => document.getElementById(id).addEventListener("input", renderPatterns));
document.getElementById("stage1QuickBtn").addEventListener("click", () => {
  const sel = document.getElementById("patStage");
  sel.value = sel.value === "1" ? "" : "1";
  document.getElementById("stage1QuickBtn").classList.toggle("btn-primary", sel.value === "1");
  renderPatterns();
});
document.getElementById("exportJsonBtn").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(STATE.eco, null, 2)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "ecosystem.json"; a.click();
});

document.querySelectorAll(".preset-btn").forEach((b) => b.addEventListener("click", () => {
  const pr = PRESETS[b.dataset.preset];
  document.getElementById("bfName").value = pr.name;
  document.getElementById("bfLoc").value = pr.loc;
  document.getElementById("bfRoutes").value = pr.routes;
  document.getElementById("bfScreens").value = pr.screens;
  document.getElementById("bfModels").value = pr.models;
  document.getElementById("bfBatch").value = pr.batch;
  document.getElementById("bfTwins").value = pr.twins;
  document.getElementById("bfLic").value = pr.lic;
  document.getElementById("bfUsers").value = pr.users;
  document.getElementById("bfJobs").value = pr.jobs;
  document.getElementById("bfSiblings").value = pr.siblings;
  document.getElementById("bfLegacy").value = pr.legacy;
  document.getElementById("bfReg").value = pr.reg;
  computeBrownfield();
}));

document.getElementById("topoFileInput").addEventListener("change", async (e) => {
  const errBox = document.getElementById("bfInputError");
  errBox.style.display = "none";
  const f = e.target.files[0];
  if (!f) return;
  try {
    const topo = JSON.parse(await f.text());
    document.getElementById("bfName").value = topo.repo_name || "uploaded-repo";
    document.getElementById("bfLoc").value = topo.prod_loc || 1000;
    document.getElementById("bfRoutes").value = topo.routes || 0;
    document.getElementById("bfScreens").value = topo.ui_screens || 0;
    document.getElementById("bfModels").value = topo.db_models || 0;
    document.getElementById("bfBatch").value = topo.batch_jobs || 0;
    document.getElementById("bfTwins").value = (topo.external_dependencies || []).length;
    document.getElementById("bfLic").value = (topo.inbound_license_alerts || []).length;
    computeBrownfield();
  } catch {
    errBox.textContent = "Invalid JSON file. Upload a valid topology_schema.json generated by tools/brownfield-advisor/adapter.py.";
    errBox.style.display = "block";
  }
});

document.getElementById("runEstimateBtn").addEventListener("click", computeBrownfield);
document.getElementById("exportTelemetryBtn").addEventListener("click", () => {
  const raw = document.getElementById("bfOutput").dataset.lastTelemetry;
  if (!raw) return;
  const blob = new Blob([raw], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "brownfield-telemetry.json"; a.click();
});
document.getElementById("synthEstimateBtn").addEventListener("click", async () => {
  const box = document.getElementById("bfSynthBox");
  const payload = document.getElementById("bfOutput").dataset.lastTelemetry;
  box.textContent = "Calling /api/brownfield/synthesize (telemetry-only JSON via guardrail-sandwich + DeepSeek)...";
  try {
    const res = await fetch("/api/brownfield/synthesize", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: payload,
    });
    if (!res.ok) throw new Error("Unmounted");
    const data = await res.json();
    box.innerHTML = `<strong>DeepSeek Synthesis:</strong> ${escHtml(data.summary)}`;
  } catch {
    box.innerHTML = `<strong>Fail-Closed (B30):</strong> <code>/api/brownfield/synthesize</code> is not mounted in static mode. Deterministic Tier-0 report above remains complete at $0.00.`;
  }
});

document.getElementById("mCopy").addEventListener("click", async () => {
  const btn = document.getElementById("mCopy");
  const cite = btn.dataset.cite || "";
  if (navigator.clipboard && cite) {
    await navigator.clipboard.writeText(cite).catch(() => {});
    btn.textContent = "Copied!";
  }
});
document.getElementById("mClose").addEventListener("click", () => document.getElementById("patModal").close());

const drawer = document.getElementById("guideDrawer");
document.getElementById("openGuideTop").addEventListener("click", () => drawer.classList.add("open"));
document.getElementById("openGuideFab").addEventListener("click", () => drawer.classList.add("open"));
document.getElementById("closeGuideBtn").addEventListener("click", () => drawer.classList.remove("open"));
document.querySelectorAll(".guide-starter").forEach((b) => b.addEventListener("click", () => {
  askPlantGuide(b.dataset.q);
}));
document.getElementById("guideForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const inp = document.getElementById("guideInput");
  const val = inp.value.trim();
  if (!val) return;
  inp.value = "";
  askPlantGuide(val);
});

function initFactoryAnimation() {
  const mainSvg = document.getElementById("plantSvg");
  if (!mainSvg) return;
  const playBtn = document.getElementById("schemPlayBtn");
  const reworkBtn = document.getElementById("schemReworkBtn");
  const frame = document.getElementById("drawingFrame");
  const statusEl = document.getElementById("schemLiveStatus");
  const countersEl = document.getElementById("schemCounters");
  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let paused = !!reduced;
  let acceptedCount = 0;
  let reworkCount = 0;
  let nextId = 1;
  let forceRework = false;
  let humanX = 838;
  let acceptOpacity = 0;

  const parts = [
    { id: nextId++, phase: "flow", x: 60, y: 77, t: 0, repaired: false },
    { id: nextId++, phase: "flow", x: 340, y: 77, t: 0, repaired: false },
    { id: nextId++, phase: "flow", x: 610, y: 77, t: 0, repaired: false },
  ];

  const cubic = (p0, p1, p2, p3, t) => {
    const u = 1 - t;
    return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
  };

  function syncPlayUi() {
    if (playBtn) {
      playBtn.textContent = paused ? "Resume Flow" : "Pause Flow";
      playBtn.setAttribute("aria-pressed", paused ? "false" : "true");
    }
    if (frame) frame.classList.toggle("drawing-paused", paused);
  }
  syncPlayUi();

  playBtn?.addEventListener("click", () => {
    paused = !paused;
    syncPlayUi();
    if (statusEl) statusEl.textContent = paused ? "Flow paused · click Resume Flow or Trigger QA Rework" : "Flow active: parts moving Charter -> Intent -> Build & QA -> Human Acceptance -> Prod";
  });

  reworkBtn?.addEventListener("click", () => {
    forceRework = true;
    const candidate = parts.find((p) => p.phase === "flow" && p.x >= 500 && p.x <= 740);
    if (candidate) {
      candidate.phase = "rework";
      candidate.t = 0;
      reworkCount++;
      forceRework = false;
    } else {
      parts.push({ id: nextId++, phase: "rework", x: 718, y: 124, t: 0, repaired: false });
      reworkCount++;
      forceRework = false;
    }
    if (statusEl) statusEl.textContent = "QA flagged defect -> part kicked back along QA Rework Loop for repair";
    renderFrame();
  });

  function renderFrame() {
    const svgs = [mainSvg, document.querySelector("#schemModalBody svg")].filter(Boolean);
    const inspecting = parts.find((p) => p.phase === "inspect");
    const targetHumanX = inspecting ? 905 : 838;
    humanX += (targetHumanX - humanX) * 0.14;
    const targetBadge = inspecting && inspecting.t > 0.35 ? 1 : 0;
    acceptOpacity += (targetBadge - acceptOpacity) * 0.2;

    for (const svg of svgs) {
      const layer = svg.querySelector(".js-factory-tokens");
      if (layer) {
        layer.innerHTML = parts
          .map((p) => {
            const isRework = p.phase === "rework";
            const isProd = p.phase === "prod" || p.phase === "inspect";
            const fill = isRework ? "#d97706" : p.repaired || isProd ? "var(--go)" : "var(--layout)";
            const tag = isRework ? `!#${p.id}` : `#${p.id}`;
            return `<g transform="translate(${p.x.toFixed(1)},${p.y.toFixed(1)})"><rect x="-15" y="-10" width="30" height="20" rx="4" fill="${fill}" stroke="#ffffff" stroke-width="1.2"/><text x="0" y="3.5" text-anchor="middle" fill="#ffffff" font-family="monospace" font-size="9" font-weight="700">${tag}</text></g>`;
          })
          .join("");
      }
      const op = svg.querySelector(".js-human-operator");
      if (op) op.setAttribute("transform", `translate(${humanX.toFixed(1)}, 166)`);
      const badge = svg.querySelector(".js-accept-badge");
      if (badge) badge.setAttribute("opacity", acceptOpacity.toFixed(2));
    }

    if (countersEl) {
      countersEl.textContent = `Accepted to Prod: ${acceptedCount} · QA Rework cycles: ${reworkCount}`;
    }
  }

  let last = performance.now();
  function tick(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!paused) {
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        if (p.phase === "flow") {
          p.x += 92 * dt;
          if (!p.repaired && p.x >= 716 && p.x <= 724 && (forceRework || p.id % 3 === 0)) {
            p.phase = "rework";
            p.t = 0;
            reworkCount++;
            forceRework = false;
            if (statusEl) statusEl.textContent = `Part #${p.id} kicked back by QA -> returning via QA Rework Loop`;
          } else if (p.x >= 878) {
            p.phase = "inspect";
            p.t = 0;
            p.x = 928;
            p.y = 178;
            if (statusEl) statusEl.textContent = `Human operator walking out to inspect & accept Part #${p.id} to Prod`;
          }
        } else if (p.phase === "rework") {
          p.t += 0.52 * dt;
          if (p.t >= 1) {
            p.phase = "flow";
            p.repaired = true;
            p.x = 568;
            p.y = 77;
            if (statusEl) statusEl.textContent = `Part #${p.id} repaired in Build & QA -> re-entering verification`;
          } else {
            p.x = cubic(718, 718, 568, 568, p.t);
            p.y = cubic(124, 178, 178, 129, p.t);
          }
        } else if (p.phase === "inspect") {
          p.t += 0.75 * dt;
          p.x = 928;
          p.y = 178;
          if (p.t >= 1) {
            p.phase = "prod";
            p.t = 0;
            acceptedCount++;
            if (statusEl) statusEl.textContent = `Part #${p.id} accepted by human operator -> shipped to Live Prod`;
          }
        } else if (p.phase === "prod") {
          p.t += 1.4 * dt;
          p.x = 928 + (1018 - 928) * Math.min(1, p.t);
          p.y = 178;
          if (p.t >= 1.15) {
            parts.splice(i, 1);
            parts.push({ id: nextId++, phase: "flow", x: 38, y: 77, t: 0, repaired: false });
          }
        }
      }
      renderFrame();
    }
    requestAnimationFrame(tick);
  }

  renderFrame();
  requestAnimationFrame(tick);
}

initFactoryAnimation();
init();
