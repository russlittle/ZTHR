{
// Every figure is counted from the repository when the site is built. Where an area has nothing to show, it says so
// rather than showing a zero that looks like a measurement. The plant model and where each area stands is written in
// by the build from src/console/plant-model.ts and tools/plant-facts.ts.
const MODEL = {"asOf":{"revision":"273473ed10","date":"2026-12-03"},"groups":[{"key":"office","label":"Front office","does":"Runs the plant: sets priorities, gives approvals, stops the line and holds the spend, and holds what waits on a person."},{"key":"engineering","label":"Engineering","does":"Defines the product, then defines how to build it."},{"key":"line","label":"The line","does":"Builds to the package, inspects, reworks what fails, and ships what passes."},{"key":"field","label":"The field","does":"Runs what shipped, takes updates over the air, and reports back."},{"key":"support","label":"Support","does":"Crews that keep each part of the plant working and improving."}],"flows":[{"from":"intent","to":"design","kind":"work","carries":"Signed intent package"},{"from":"design","to":"process","kind":"work","carries":"Product spec"},{"from":"process","to":"factory","kind":"work","carries":"Build package"},{"from":"factory","to":"qa","kind":"work","carries":"Built product"},{"from":"qa","to":"rework","kind":"rework","carries":"Failed product and its evidence"},{"from":"rework","to":"qa","kind":"work","carries":"Fixed product"},{"from":"qa","to":"shipping","kind":"work","carries":"Passed product"},{"from":"shipping","to":"fleet","kind":"air","carries":"Signed release, over the air"},{"from":"fleet","to":"mission","kind":"report","carries":"What the field shows"}],"areas":[{"key":"mission","label":"Mission control","group":"office","discipline":"Plant management and production control","standard":"ISA-95 level 4","who":"person and agent","page":"mission","takes":"Every area’s evidence feed, and reports from the field","gives":"Priorities, approvals and stop-the-line to every area","does":"Runs the plant: sets priorities, gives approvals, stops the line when it must and holds the spend. It sees every product line and product, where each stands, and what waits on a person.","needs":["A live feed from every area","Stop-the-line authority over the plant","The queue of decisions waiting on a person","A spend budget per crew and per product"],"lamp":"part","state":"The office is open, but results reach it only from a published build feed, and none is published yet.","facts":[["Stop-the-line","Built: tools/stop-line.ts"],["Acts only a person may do","7"],["Spend budget per crew and product","Not recorded"]],"met":[false,true,true,false],"open":"/mission","how":"/line/mission/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/site/mission.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/mission.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"lines","label":"Product lines","group":"office","inside":"mission","discipline":"Product line management","standard":"APQP planning","who":"person","page":"lines","takes":"The plant’s priorities","gives":"Products to define, each with its family’s defaults","does":"Each product family: who it serves and the defaults every product in it starts from. A family holds many products, each built separately on the line, and each product line has its own Intent studio.","needs":["A registry of families and their products, held centrally","Defaults per family","A reference system per product to measure against"],"lamp":"part","state":"One family runs: file services, with one product, Files, measured against Nextcloud 32.0.15.","facts":[["Defaults a family sets","7"],["Registry","Kept in each browser; none held centrally"],["Reference system","Nextcloud 32.0.15"]],"met":[false,true,true],"open":"/lines","how":"/line/lines/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/site/lines.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/lines.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"intent","label":"Intent studio","group":"office","inside":"lines","discipline":"Voice of the customer","standard":"Quality function deployment","who":"person and agent","page":"intent","station":"intent","takes":"A person’s own words about what the product must do","gives":"A signed intent package to product engineering","does":"Defines the thing: rough words become a numbered schematic, the questions that change the build are settled, and the person signs it as what they mean.","needs":["Parsing by two model families, compared field by field","Held-out phrasings, sealed","The person’s signature on the signed intent package"],"lamp":"part","state":"Works end to end in the browser, from rough words to a signed intent package.","facts":[["Steps","Rough intent, read, questions, review, signed, released"],["Held-out phrasings","None sealed yet"]],"met":[true,false,true],"open":"/intent","how":"/line/intent/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/studio/index.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/intent.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"design","label":"Product engineering","group":"engineering","discipline":"Design engineering","standard":"Design FMEA and design review","who":"agent","page":"engineering","station":"design","takes":"The signed intent package","gives":"The product spec to manufacturing engineering","does":"Designs the app and its blocks: outcomes, data, compliance, operations, measures, journeys and tests, drawn from the block library, and hands on the product spec.","needs":["A library of 300 or more tested blocks","Journeys locked by hash","A spec every later area can check against"],"lamp":"go","state":"Designs from a library of 317 tested blocks; the plan calls for 300 or more.","facts":[["Blocks built","317, plus 15 that run the plant"],["Block tests","8,624 written"],["Top 50 app needs","38 of 50 covered, 12 partly"]],"met":[true,true,true],"open":"/engineering","how":"/line/engineering/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/studio/index.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/engineering.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"process","label":"Manufacturing engineering","group":"engineering","serves":["factory","qa","shipping"],"serving":"also improves the line: its routing, fixtures and gates","discipline":"Manufacturing engineering","standard":"Process FMEA, control plan, APQP","who":"agent","page":"process","station":"process","takes":"The product spec","gives":"The build package to the line: routing, fixtures, gates and required checks","does":"Defines how to build the thing, then sets up the line to build it, and keeps improving the line and the process from what the line measures.","needs":["A routing for every product","Gates proven able to fail","Required checks enforced on the branch","Process capability measured from the line"],"lamp":"part","state":"The routing has 8 stages and 10 required checks run on every change; the branch rules are recorded and compared with GitHub on every change, and process capability is not yet measured.","facts":[["Routing stages defined","8"],["Gates proven able to fail","8"],["Required checks","10"],["Branch rules recorded","Yes"],["Process capability","Not measured"]],"met":[true,true,true,false],"open":"/process","how":"/line/process/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/site/process.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/process.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"factory","label":"Factory floor","group":"line","discipline":"Production","standard":"Work instructions under a control plan","who":"agent","page":"factory","station":"build","takes":"The build package, driven along the line by its operator agent","gives":"The built product, with its measurements, to QA","does":"An operator agent drives each product down the line, station by station, building to the build package and measuring what was built.","needs":["An operator agent per line, within its budget","The model router: the cheapest model that passes","Reproducible builds","A published build feed"],"lamp":"part","state":"Files is built, with 76 tests of its own, and builds are checked for byte-for-byte reproduction. No operator agent is recorded and no build feed is published.","facts":[["Files tests","76"],["Reproducible builds","Checked by tools/same-bytes.ts"],["Model router","Built and tested; not yet driving a line"],["Build feed","Not published"]],"met":[false,true,true,false],"open":"/factory","how":"/line/factory/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/site/factory.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/factory.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"qa","label":"QA","group":"line","discipline":"Quality control and inspection","standard":"First article inspection, AS9102","who":"agent","page":"qa","station":"qa","takes":"The built product","gives":"A pass to shipping, or a fail to rework with the failing evidence","does":"Inspects every product as a person would use it: every journey walked, measured against its reference system, every gate proven able to fail.","needs":["Only certified gauges","Journeys walked as a person would","A first article against the reference system","Review by a second model family"],"lamp":"part","state":"Files has a recorded reference to be inspected against (Nextcloud 32.0.15, 30 scripted steps); 0 of 317 gauges are certified, so QA cannot yet certify a product.","facts":[["Gauges certified","0 of 317"],["First article reference","Nextcloud 32.0.15"],["Review families","3"]],"met":[false,true,true,true],"open":"/qa","how":"/line/qa/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/site/qa.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/qa.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"rework","label":"Rework","group":"line","discipline":"Nonconformance and rework","standard":"ISO 9001 clause 8.7, corrective action","who":"agent","page":"rework","station":"rework","takes":"A failed product with its failing evidence","gives":"The fixed product back to QA","does":"Takes back what fails inspection. The fix starts from a failing test, and the whole product goes through QA again.","needs":["The failing journey attached to every return","A failing test before every fix","Re-inspection of the whole product, not only the fix"],"lamp":"part","state":"No return is recorded in the repository: the first article runs in CI, and its failures are read from there.","facts":[["Returns recorded","None"],["Fix test-first gate","Built for mutation work orders"]],"met":[true,true,false],"open":"/rework","how":"/line/rework/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/site/rework.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/rework.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"shipping","label":"Shipping","group":"line","discipline":"Shipping, release and configuration management","standard":"AS9100 configuration management","who":"agent","page":"shipping","station":"release","takes":"A product that passed QA","gives":"A signed release in the repository, on the sites, and in production","does":"Packages the code, the tests, the docs and the version history into a signed release, publishes it to the repository and the sites, and deploys it to production with a person approving.","needs":["A release package: code, tests, docs, SBOM, licences","A signed version tag","Docs built and checked from the source","Staged deploys with a person approving production"],"lamp":"part","state":"Ships the plant’s own site: zthr.ai is packaged, checked and deployed from main. No product of the line has shipped.","facts":[["Products shipped","0"],["Signed version tags","0"],["Packaging checks","SBOM and licence check in tools/supply"]],"met":[true,false,true,false],"open":"/shipping","how":"/line/shipping/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/site/shipping.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/shipping.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"fleet","label":"Fleet","group":"field","discipline":"Field service and the installed base","standard":"Service bulletins and field updates","who":"agent","page":"fleet","station":"fleet","takes":"Releases, delivered over the air","gives":"What the field shows, back to mission control","does":"Everything in service: each app, the blocks it draws on and the data it keeps. Apps are updated over the air, with rollback, and the field reports back to Mission control.","needs":["Updates over the air, with rollback","Live walks of every product in service","Telemetry back to mission control"],"lamp":"off","state":"Nothing from the line is in service yet.","facts":[["In service","0"],["Over-the-air updates","None recorded"]],"met":[false,false,false],"open":"/fleet","how":"/line/fleet/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/site/fleet.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/fleet.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"maintenance","label":"Maintenance","group":"support","serves":["factory"],"serving":"keeps the factory floor running","discipline":"Maintenance","standard":"Total productive maintenance","who":"crew","page":"maintenance","takes":"Work orders, from tags anyone raises","gives":"A factory floor that keeps running and gets better","does":"Keeps the factory floor running. The night shift works the backlog within its budget, through the same gates as day work, and reports each morning.","needs":["A budget per shift","Work orders with their acceptance test","The same gates as day work"],"lamp":"go","state":"No shift has run yet; 41,795 work orders wait for the night shift.","facts":[["Work orders waiting","41,795"],["Work orders accepted","0"],["Shifts logged","0"],["Crew","Runs as sub-agents until the Vertex crew is live"]],"met":[true,true,true],"open":"/maintenance","how":"/line/maintenance/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/site/maintenance.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/maintenance.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"metrology","label":"Metrology","group":"support","serves":["qa"],"serving":"keeps QA’s gauges and process true","discipline":"Metrology","standard":"ISO/IEC 17025, AIAG MSA","who":"crew","page":"metrology","takes":"Every gauge QA uses","gives":"Certified gauges, and a better QA process","does":"The lab behind QA: defines every measure, traces it to a reference, certifies every gauge before QA may use it, and fixes QA’s quality and process.","needs":["Planted-defect calibration of every gauge","Repeatability and reproducibility measured","Every claim audited against its evidence"],"lamp":"stop","state":"306 of 317 blocks are calibrated by planting defects in them; 0 are certified, because certification needs every planted defect caught.","facts":[["Gauges certified","0 of 317"],["Median mutation score","82.0%"],["Surviving planted defects","41,795"],["Claims audited","10 proven, 43 partial, 20 unproven"]],"met":[false,false,true],"open":"/metrology","how":"/line/metrology/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/site/metrology.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/metrology.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"},{"key":"deploy","label":"Deployment engineering","group":"support","serves":["shipping","fleet"],"serving":"keeps shipping and the fleet deploying and updated","discipline":"Installation and field engineering","standard":"Commissioning and site acceptance","who":"crew","page":"deployment","takes":"Releases from shipping","gives":"Products running in production, updated over the air","does":"The cloud and field engineers: stand up where products run, deploy them, send updates over the air, watch them in service and bring back what the field shows.","needs":["Environments as code","Deploys a person approves","Over-the-air updates with rollback","Monitoring of everything in service"],"lamp":"part","state":"Runs the live site: zthr.ai deploys from main and is walked and security-scanned on a schedule. No product of the line is deployed.","facts":[["Products deployed","0"],["Live-walk workflow","Present"],["Delivery stages defined","8"]],"met":[true,false,false,true],"open":"/deployment","how":"/line/deployment/","srcOpen":"https://github.com/russlittle/ZTHR/blob/main/intent/site/deployment.html","srcHow":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/deployment.md","srcIndex":"https://github.com/russlittle/ZTHR/blob/main/intent/docs/line/README.md"}],"queue":{"workOrders":41795,"done":0},"survivors":41795,"shifts":0};
const AREAS = MODEL.areas;
const GROUP = Object.fromEntries(MODEL.groups.map((g) => [g.key, g.label]));
const LABEL = Object.fromEntries(AREAS.map((a) => [a.key, a.label]));
const list = (xs) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
for (const a of AREAS) a.where = a.inside ? `Inside ${LABEL[a.inside]}` : a.group === 'support' ? `Support: ${a.serving}` : GROUP[a.group];

const live = /(^|\.)zthr\.ai$/.test(location.hostname) || location.hostname === 'localhost';
// Where an area opens, and where its doc is, come from the model: on zthr.ai the pages, anywhere else their source in the repository.
const hrefOpen = (a) => (live ? a.open : a.srcOpen);
const hrefHow = (a) => (live ? a.how : a.srcHow);
if (!live) document.getElementById('how-line').href = MODEL.areas[0].srcIndex;

// ---------------------------------------------------------------- isometric drawing
const svg = document.getElementById('plant');
const NS = 'http://www.w3.org/2000/svg';
const U = 18, OX = 500, OY = 72;
const P = (x, y, z = 0) => [OX + (x - y) * U, OY + (x + y) * U / 2 - z * U];
const pts = (a) => a.map(([x, y, z]) => P(x, y, z).join(',')).join(' ');
const mk = (tag, attrs, parent = svg) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent.appendChild(e); return e; };
const layer = (name) => mk('g', { id: name });
const L = { ground: layer('ground'), slabs: layer('slabs'), objs: layer('objs'), zones: layer('zones'), tags: layer('tags') };
const objs = [];
const box = (x, y, z, w, d, h, cls) => objs.push({ x, y, z, w, d, h, cls });
function drawBox({ x, y, z, w, d, h, cls }, parent) {
  const g = mk('g', { class: cls }, parent);
  mk('polygon', { class: 'f t', points: pts([[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]]) }, g);
  mk('polygon', { class: 'f l', points: pts([[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]]) }, g);
  mk('polygon', { class: 'f r', points: pts([[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]]) }, g);
  return g;
}
const flat = (x, y, w, d, cls, parent, z = 0) => mk('polygon', { class: cls, points: pts([[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]]) }, parent);

// The ground, the road out to the field, and the painted aisles.
const g0 = flat(-3, -3, 49, 38, 'road', L.ground); g0.setAttribute('style', 'fill:var(--ground)');
flat(36.4, 2.6, 6.6, 2.8, 'road', L.ground);
flat(40.4, 2.6, 2.6, 19, 'road', L.ground);
mk('polyline', { class: 'dash', points: pts([[36.4, 4, 0], [41.7, 4, 0], [41.7, 21.6, 0]]) }, L.ground);

// Buildings: a floor slab, tall back walls, low front walls. The roofs are off so the work shows.
const building = (x, y, w, d, wallH) => {
  flat(x, y, w, d, 'slab', L.slabs);
  box(x - .3, y - .3, 0, w + .3, .3, wallH, 'wall');
  box(x - .3, y, 0, .3, d, wallH, 'wall');
  box(x, y + d, 0, w, .25, .45, 'wall');
  box(x + w, y, 0, .25, d + .25, .45, 'wall');
};
building(0, 0, 12, 9, 2.4);      // the front office
building(14, 0, 13, 9, 2.0);     // engineering
building(0, 11, 27, 11, 2.8);    // the production hall
building(29, 11, 7, 9, 2.2);     // QA
building(29, 0, 7, 9, 2.2);      // shipping
building(0, 24, 12, 7, 2.0);     // the maintenance shop, off the hall
building(29, 22, 7, 9, 2.0);     // the metrology lab, behind QA

const room = (x, y, w, d) => flat(x, y, w, d, 'room', L.slabs, 0.02);
room(0.4, 0.4, 5.2, 8.2); room(6.2, 0.4, 5.4, 8.2); room(8.8, 0.8, 2.6, 7.4);
room(14.4, 0.4, 6.0, 8.2); room(21, 0.4, 5.6, 8.2);
room(29.4, 11.4, 6.2, 8.2); room(29.4, 0.4, 6.2, 8.2);

// Mission control: a wall of screens and the desks that watch the whole plant.
box(0.6, 0.6, 0, 4.8, .3, .2, 'steel'); for (let i = 0; i < 4; i++) box(0.8 + i * 1.15, 0.65, .3, 1, .12, .9, 'scr');
for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) box(1 + c * 2.2, 3 + r * 2.6, 0, 1.8, 1.1, .55, 'desk');
// Product lines, each family a table; inside each line its intent studio, where the product is defined.
box(6.6, 1, 0, 1.9, 2.8, .55, 'desk'); box(6.6, 5, 0, 1.9, 2.8, .55, 'empty');
box(9.1, 1.2, 0, 2, 1.4, .7, 'desk'); box(9.3, 1.4, .7, 1.6, 1, .05, 'glass'); box(9.1, 4.2, 0, 2, 1.4, .7, 'desk'); box(9.3, 4.4, .7, 1.6, 1, .05, 'glass');
// Product engineering: drafting desks and the racks of standard blocks; empty slots are specced, not yet built.
for (let i = 0; i < 2; i++) box(14.8 + i * 2.4, 1, 0, 1.9, 1.2, .6, 'desk');
for (let lvl = 0; lvl < 3; lvl++) for (let c = 0; c < 6; c++) for (let r = 0; r < 5; r++) {
  const n = lvl * 30 + c * 5 + r;
  box(14.9 + c * .9, 4.2 + r * .78, lvl * .62, .7, .62, .55, n < 26 ? 'crate' : 'empty');
}
// Manufacturing engineering: the build plan and a fixture being proven.
box(21.5, 1, 0, 4.6, 2.2, .55, 'desk'); box(21.9, 1.3, .55, 3.8, 1.6, .05, 'glass');
box(22, 4.6, 0, 3.2, 2.6, .35, 'granite'); box(22.4, 5, .35, .4, .4, 1.1, 'yel'); box(24.4, 5, .35, .4, .4, 1.1, 'yel'); box(22.4, 6.4, .35, .4, .4, 1.1, 'yel'); box(24.4, 6.4, .35, .4, .4, 1.1, 'yel'); box(22.4, 5, 1.45, 2.4, 1.8, .2, 'yel');
// The production hall: the line runs the length of the hall into QA, cells along it.
box(1, 16, 0, 33.5, 1.2, .55, 'steel');
box(1, 16, .55, 33.5, .12, .08, 'yel'); box(1, 17.08, .55, 33.5, .12, .08, 'yel');
for (let i = 0; i < 4; i++) { const x = 2.5 + i * 6.2; box(x, 12, 0, 3.4, 2.8, 1.5, 'steel'); box(x + .4, 12.4, 1.5, 2.6, 2, .35, 'yel'); box(x + 1.2, 14.8, 0, .9, .9, 1.9, 'steel'); }
for (let i = 0; i < 3; i++) box(4 + i * 7.5, 18.8, 0, 4, 2, .8, 'steel');
// QA: the coordinate measuring machine straddles the line at the end of the hall.
box(30, 15.2, 0, 4.6, 2.8, .45, 'granite'); box(30.3, 15.2, .45, .5, .5, 2.4, 'steel'); box(33.8, 15.2, .45, .5, .5, 2.4, 'steel'); box(30.3, 15.2, 2.85, 4, .5, .4, 'yel');
box(30, 12, 0, 2.4, 1.6, .9, 'desk'); box(32.8, 12, 0, 2.4, 1.6, .9, 'desk');
// Shipping: packing benches for the code, the tests and the docs; the version shelf; the release desk; the dock.
[['crate', 1], ['yel', 3.4], ['glass', 5.8]].forEach(([c, y]) => { box(29.6, y, 0, 2.4, 1.6, .8, 'desk'); box(30.2, y + .3, .8, 1.1, 1, .7, c); });
box(32.8, 0.5, 0, 2.8, .7, 2, 'steel'); for (let i = 0; i < 5; i++) box(33 + i * .5, 0.6, 1.2, .35, .4, .35, 'yel');
box(32.8, 2.4, 0, 2.6, 1.4, .8, 'desk'); box(33.1, 2.5, .8, 2, .1, .7, 'scr');
for (let i = 0; i < 3; i++) box(33.2 + (i % 2) * .9, 5.4 + Math.floor(i / 2) * .9, 0, .8, .8, .7, 'crate');
for (let i = 0; i < 2; i++) box(36, 2.2 + i * 1.8, 0, .25, 1.3, 1.6, 'steel');
box(37.2, 2.8, 0, 3, 1.5, 1.6, 'wall'); box(37.2 + 3, 2.8, 0, .8, 1.5, 1.1, 'wall');
// The field: sites where products run, updated over the air from the mast. None in service yet.
for (let i = 0; i < 3; i++) box(37.4, 8 + i * 4.2, 0, 2.6, 2.6, 1.2, 'empty');
box(37.2, 6.3, 0, .5, .5, 3.6, 'steel');
// The rework lane: back along the hall from QA to the rework cell.
flat(1, 17.45, 28.4, .8, 'rw', L.slabs, 0.03);
for (let x = 26; x > 2; x -= 3) mk('polyline', { class: 'rwc', points: pts([[x + .6, 17.55, .05], [x, 17.85, .05], [x + .6, 18.15, .05]]) }, L.slabs);
box(0.6, 18.6, 0, 3, 2.6, .9, 'redc'); box(1, 19, .9, 2.2, 1.8, .2, 'steel');
// The line's operator agent, at the head of the line where the build package comes in.
box(0.8, 14.4, 0, .9, .9, 1.4, 'scr'); box(0.7, 14.3, 1.4, 1.1, 1.1, .15, 'steel');
// The maintenance shop: tool cabinets, the bench, and the crew's carts.
for (let i = 0; i < 4; i++) box(0.6 + i * 1.3, 24.4, 0, 1, .7, 1.4, 'redc');
box(1, 27, 0, 4.5, 1.4, .8, 'desk'); box(7, 26.4, 0, 3.6, 2.6, .8, 'steel');
// The metrology lab: granite tables and the reference standards.
box(29.6, 22.6, 0, 2.6, 2.4, .8, 'granite'); box(30, 23, .8, .8, .6, .5, 'glass'); box(31, 23, .8, .9, .9, .3, 'steel');
box(32.8, 22.6, 0, 2.6, 2.4, .8, 'granite'); box(33.1, 23, .8, 2, .3, .9, 'steel');
box(29.6, 27.6, 0, 5.8, .8, 1.1, 'desk');

objs.sort((a, b) => (a.x + a.y + a.z * .01) - (b.x + b.y + b.z * .01) || a.z - b.z);
for (const o of objs) drawBox(o, L.objs);

// Updates over the air: arcs from the mast to the field.
{ const [mx, my] = P(37.45, 6.55, 3.7); for (let r = 1; r <= 3; r++) mk('path', { class: 'air', d: `M ${mx - 14 * r} ${my + 4 * r} A ${16 * r} ${10 * r} 0 0 0 ${mx + 14 * r} ${my + 4 * r}`, transform: `rotate(180 ${mx} ${my})` }, L.objs); }

// The product: Files, in its crate, travels its route and waits at QA.
const route = [[9.9, 1.9, .75], [13, 4.5, 0], [17.5, 0.9, .6], [23.6, 2.1, .6], [27.6, 10, 0], [1.2, 10, 0], [1.2, 16.6, .63], [31.6, 16.6, .63]];
const crate = mk('g', { 'aria-hidden': 'true' }, L.objs);
drawBox({ x: -.55, y: -.5, z: 0, w: 1.1, d: 1, h: .8, cls: 'crate' }, crate);
const [cx0, cy0] = P(0, 0, 0);
const ct = mk('text', { x: cx0, y: cy0 - 30, 'text-anchor': 'middle', style: 'font:600 14px var(--letter);fill:var(--label);paint-order:stroke;stroke:var(--label-bg);stroke-width:4px' }, crate); ct.textContent = 'Files';
const [ox0, oy0] = P(0, 0, 0);
const placeAt = (g, [x, y, z]) => { const [a, b] = P(x, y, z); g.setAttribute('transform', `translate(${a - ox0} ${b - oy0})`); };
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
placeAt(crate, route[route.length - 1]);
const along = (p, d) => {
  const lens = p.slice(1).map((q, j) => Math.hypot(q[0] - p[j][0], q[1] - p[j][1]));
  let j = 0; while (j < lens.length - 1 && d > lens[j]) { d -= lens[j]; j++; }
  const a = p[j], b = p[j + 1], f = lens[j] ? Math.min(1, d / lens[j]) : 1;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * f];
};
const lengthOf = (p) => p.slice(1).reduce((s, q, j) => s + Math.hypot(q[0] - p[j][0], q[1] - p[j][1]), 0);
if (!still) {
  const total = lengthOf(route), t0 = performance.now(), dur = 4200;
  const step = (now) => { const k = Math.min(1, (now - t0) / dur); placeAt(crate, along(route, (1 - Math.pow(1 - k, 2)) * total)); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

// The night crew: carts leave the shop for the hall and come back.
const carts = mk('g', { class: 'cart', 'aria-hidden': 'true' }, L.objs);
const cartPaths = [[[3, 23.6], [3, 18.3], [12, 18.3], [12, 15.3]], [[8.5, 23.6], [8.5, 22.7], [26.2, 22.7], [26.2, 15.3]], [[5.6, 23.6], [5.6, 10.1], [20, 10.1], [20, 15.3]]];
const cartEls = cartPaths.map(() => { const g = mk('g', {}, carts); drawBox({ x: -.4, y: -.35, z: 0, w: .8, d: .7, h: .5, cls: 'redc' }, g); mk('circle', { cx: 0, cy: -16, r: 3.5, fill: '#f2c230' }, g); return g; });
let night = false, nightT0 = 0;
function crew(now) {
  if (!night) return;
  cartPaths.forEach((p, i) => { const total = lengthOf(p); let ph = ((now - nightT0) / 1000 * 1.5 + i * 6) % (total * 2); if (ph > total) ph = total * 2 - ph; placeAt(cartEls[i], along(p, ph)); });
  if (!still) requestAnimationFrame(crew);
}

// ---------------------------------------------------------------- areas: hit zones, lamps and tags
const ZONES = {
  mission: { at: [0.4, 0.4, 5.2, 8.2], tag: [2.4, 4.2, 3.4] },
  lines: { at: [6.2, 0.4, 2.6, 8.2], tag: [7.4, 6.4, 2.2] },
  intent: { at: [8.8, 0.8, 2.6, 7.4], tag: [10.2, 3, 4.4] },
  design: { at: [14.4, 0.4, 6.0, 8.2], tag: [16.8, 2.4, 3.6] },
  process: { at: [21, 0.4, 5.6, 8.2], tag: [23.8, 3.6, 2.4] },
  factory: { at: [0.4, 11.4, 26.2, 10.2], tag: [14, 19.6, 3] },
  qa: { at: [29.4, 11.4, 6.2, 8.2], tag: [32, 13, 4.2] },
  rework: { at: [0.5, 17.4, 3.4, 4], tag: [2, 19.8, 3.2] },
  shipping: { at: [29.4, 0.4, 6.2, 8.2], tag: [31.4, 2.4, 3.6] },
  fleet: { at: [37.2, 7.8, 3.2, 12.6], tag: [38.6, 12.8, 2.6] },
  deploy: { at: [36.9, 5.8, 1.2, 1.4], tag: [37.45, 6.55, 4.6] },
  maintenance: { at: [0.4, 24.4, 11.2, 6.2], tag: [6, 27.4, 2.4] },
  metrology: { at: [29.4, 22.4, 6.2, 8.2], tag: [32.4, 26.4, 2.4] },
};
const zoneEls = {};
const order = AREAS.map((a) => a.key);
const lampWord = { go: 'Running, with evidence', part: 'Running, partly proven', stop: 'Stopped on a defect', off: 'Not started' };
for (const a of AREAS) {
  const z = ZONES[a.key];
  const g = mk('g', { class: 'zone', tabindex: '0', role: 'button', 'aria-pressed': 'false', 'aria-label': `${a.label}, ${a.where}. ${lampWord[a.lamp]}.` }, L.zones);
  const [x, y, w, d] = z.at;
  flat(x, y, w, d, 'hit', g, 0.03);
  g.addEventListener('click', () => select(a.key, true));
  g.addEventListener('keydown', (e) => {
    const i = order.indexOf(a.key);
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(a.key, true); }
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); zoneEls[order[(i + 1) % order.length]].focus(); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); zoneEls[order[(i - 1 + order.length) % order.length]].focus(); }
  });
  zoneEls[a.key] = g;
  const [tx, ty, th] = z.tag, [px, py] = P(tx, ty, 0), [qx, qy] = P(tx, ty, th);
  const tg = mk('g', { class: 'tag', 'aria-hidden': 'true' }, L.tags);
  mk('line', { x1: px, y1: py, x2: qx, y2: qy, stroke: 'var(--label)', 'stroke-width': 1.2 }, tg);
  const rect = mk('rect', { x: qx - 6, y: qy - 24, height: 26, rx: 4 }, tg);
  const t = mk('text', { x: qx + 4, y: qy - 6 }, tg); t.textContent = a.label;
  const wdt = Math.ceil(t.getComputedTextLength()) + 40;
  rect.setAttribute('width', wdt);
  const col = `var(--${a.lamp})`;
  if (a.lamp !== 'off') { const h = mk('circle', { cx: qx + wdt - 18, cy: qy - 11, r: 9, fill: col, class: 'halo' }, tg); if (a.lamp === 'stop') h.classList.add('blink'); }
  mk('circle', { cx: qx + wdt - 18, cy: qy - 11, r: 5.5, fill: a.lamp === 'off' ? 'none' : col, stroke: a.lamp === 'off' ? 'var(--off)' : 'rgba(0,0,0,.3)', 'stroke-width': a.lamp === 'off' ? 2 : 1 }, tg);
}

// ---------------------------------------------------------------- shifts
const yard = document.getElementById('yard'), caption = document.getElementById('caption');
const fmt = (n) => n.toLocaleString('en-US');
const qa = AREAS.find((x) => x.key === 'qa'), mt = AREAS.find((x) => x.key === 'maintenance'), fl = AREAS.find((x) => x.key === 'fleet');
const DAY = 'Day shift: work moves from Front Office and Engineering down the Production Hall into QA, Shipping, and Field.';
const NIGHT = 'Night shift: maintenance crews sweep the backlog, run scheduled checks, and prepare the morning report.';
const setShift = (n) => {
  night = n; yard.classList.toggle('night', n);
  document.getElementById('day').setAttribute('aria-pressed', String(!n));
  document.getElementById('night').setAttribute('aria-pressed', String(n));
  caption.textContent = n ? NIGHT : DAY;
  if (n) { nightT0 = performance.now(); if (still) { cartEls.forEach((c, i) => placeAt(c, cartPaths[i][cartPaths[i].length - 1])); } else requestAnimationFrame(crew); }
};
document.getElementById('day').addEventListener('click', () => setShift(false));
document.getElementById('night').addEventListener('click', () => setShift(true));
setShift(false);

// ---------------------------------------------------------------- the traveler
const $ = (id) => document.getElementById(id);
let inspectorCollapsed = false;
const setInspector = (collapsed) => {
  inspectorCollapsed = collapsed;
  document.body.classList.toggle('inspector-collapsed', collapsed);
  const btn = $('toggle-inspector');
  if (btn) {
    btn.setAttribute('aria-pressed', String(collapsed));
    btn.textContent = collapsed ? '◀ Show inspector' : 'Hide inspector ▶';
  }
};
$('toggle-inspector')?.addEventListener('click', () => setInspector(!inspectorCollapsed));
function select(k, fromUser) {
  if (fromUser && inspectorCollapsed) setInspector(false);
  const a = AREAS.find((x) => x.key === k);
  for (const [key, g] of Object.entries(zoneEls)) g.setAttribute('aria-pressed', String(key === k));
  $('t-where').textContent = a.where;
  $('t-name').replaceChildren(document.createTextNode(a.label));
  $('t-does').textContent = a.does;
  const rows = [['Discipline', `${a.discipline} (${a.standard})`], ['Takes', a.takes], ['Gives', a.gives], ['Who does the work', ({ person: 'A person', agent: 'An agent', crew: 'A crew of agents', 'person and agent': 'A person, with an agent' })[a.who]]];
  $('t-facts').replaceChildren(...rows.flatMap(([d, v]) => [Object.assign(document.createElement('dt'), { textContent: d }), Object.assign(document.createElement('dd'), { textContent: v })]));
  $('t-gaps').replaceChildren(...a.needs.map((n) => {
    const li = document.createElement('li');
    const m = Object.assign(document.createElement('span'), { className: 'm y', textContent: '•' });
    li.append(m, document.createTextNode(n));
    return li;
  }));
  $('t-open').href = hrefOpen(a); $('t-open').textContent = `Open ${a.label}`;
  $('t-how').href = hrefHow(a);
  if (fromUser) history.replaceState(null, '', `#${k}`);
}
const first = location.hash.slice(1);
select(order.includes(first) ? first : 'qa', false);
$('foot').textContent = 'Interactive conceptual map of the 13 ZTHR plant areas. Click any building or station to see what it takes, what it gives, and how it fits on the line.';
}
