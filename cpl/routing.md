# Routing: Credit for Prior Learning at Empire State University (SUNY Empire), revision 0 (pilot)

```mermaid
flowchart LR
  pkg["Build package"] --> sk["Product skeleton<br><small>1 order</small>"]
  sk --> w["Wire standard assemblies<br><small>101 orders</small>"]
  sk --> e["Extend library blocks<br><small>34 orders</small>"]
  sk --> m["Make catalogued blocks<br><small>6 orders</small>"]
  e --> lib["Block library, held to mutation floors"]
  m --> lib
  lib --> p["Make custom assemblies<br><small>84 orders</small>"]
  w --> p
  p --> j["Journeys from the package pass"]
```

| Kind | Orders |
| --- | --- |
| scaffold | 1 |
| wire | 101 |
| extend-block | 34 |
| make-block | 6 |
| make-part | 84 |

| Seq | Order | Kind | After |
| --- | --- | --- | --- |
| 0 | Product skeleton | scaffold | — |
| 1 | Audit log | wire | 000-scaffold |
| 2 | Configuration and secrets inventory | wire | 000-scaffold |
| 3 | Configuration drift check | wire | 000-scaffold |
| 4 | Cost meter and budgets | wire | 000-scaffold |
| 5 | Defect from ticket | wire | 000-scaffold |
| 6 | Delivery pipeline | wire | 000-scaffold |
| 7 | Dependency upkeep | wire | 000-scaffold |
| 8 | Environment badge | wire | 000-scaffold |
| 9 | Error monitoring | wire | 000-scaffold |
| 10 | Expiry watch | wire | 000-scaffold |
| 11 | Feature flags | wire | 000-scaffold |
| 12 | Health and readiness | wire | 000-scaffold |
| 13 | Incidents and postmortems | wire | 000-scaffold |
| 14 | Is it me or is it down? | wire | 000-scaffold |
| 15 | Load and soak checks | wire | 000-scaffold |
| 16 | Log retention and redaction | wire | 000-scaffold |
| 17 | Logging | wire | 000-scaffold |
| 18 | Product analytics | wire | 000-scaffold |
| 19 | Receipts | wire | 000-scaffold |
| 20 | Safety router | wire | 000-scaffold |
| 21 | Service levels and alerts | wire | 000-scaffold |
| 22 | Status page | wire | 000-scaffold |
| 23 | Tamper-evident audit chain | wire | 000-scaffold |
| 24 | Triage board | wire | 000-scaffold |
| 25 | Why am I seeing this? | wire | 000-scaffold |
| 26 | Compliance evidence | extend-block | 000-scaffold |
| 27 | Confidence walkthrough | extend-block | 000-scaffold |
| 28 | Evidence, intents first | extend-block | 000-scaffold |
| 29 | Feature registry console | extend-block | 000-scaffold |
| 30 | Housekeeping console | extend-block | 000-scaffold |
| 31 | Metrics and tracing | extend-block | 000-scaffold |
| 32 | Request tracer | extend-block | 000-scaffold |
| 33 | Security scanning | extend-block | 000-scaffold |
| 34 | Account lifecycle | wire | 000-scaffold |
| 35 | Act as a user | wire | 000-scaffold |
| 36 | Authentication | wire | 000-scaffold |
| 37 | Authorization | wire | 000-scaffold |
| 38 | Break-glass access | wire | 000-scaffold |
| 39 | Data gate | wire | 000-scaffold |
| 40 | Organizations and teams | wire | 000-scaffold |
| 41 | Permission explainer | wire | 000-scaffold |
| 42 | Roles and permissions (RBAC) | wire | 000-scaffold |
| 43 | Secret rotation | wire | 000-scaffold |
| 44 | Security headers and CSRF | wire | 000-scaffold |
| 45 | Session expiry warning | wire | 000-scaffold |
| 46 | Terms and consent versions | wire | 000-scaffold |
| 47 | User accounts | wire | 000-scaffold |
| 48 | Rate limiting and abuse protection | extend-block | 000-scaffold |
| 49 | Row-level security controls | extend-block | 000-scaffold |
| 50 | Single sign-on | extend-block | 000-scaffold |
| 51 | Backfills | wire | 000-scaffold |
| 52 | Backup restore drills | wire | 000-scaffold |
| 53 | Configuration and secrets | wire | 000-scaffold |
| 54 | Data retention sweeper | wire | 000-scaffold |
| 55 | Data store and migrations | wire | 000-scaffold |
| 56 | Edit conflicts | wire | 000-scaffold |
| 57 | Lists: paging, sorting and filters | wire | 000-scaffold |
| 58 | Money and rounding | wire | 000-scaffold |
| 59 | Names, addresses and phone numbers | wire | 000-scaffold |
| 60 | Privacy: consent, export, erasure | wire | 000-scaffold |
| 61 | Query console | wire | 000-scaffold |
| 62 | Reference data | wire | 000-scaffold |
| 63 | Sensitive data inventory | wire | 000-scaffold |
| 64 | Test data generator | wire | 000-scaffold |
| 65 | Trash and restore | wire | 000-scaffold |
| 66 | UAT overrides | wire | 000-scaffold |
| 67 | Validation | wire | 000-scaffold |
| 68 | Your whole record | wire | 000-scaffold |
| 69 | Data dictionary | extend-block | 000-scaffold |
| 70 | Data pipeline | extend-block | 000-scaffold |
| 71 | Feature explorer | extend-block | 000-scaffold |
| 72 | Field provenance | extend-block | 000-scaffold |
| 73 | Object viewer | extend-block | 000-scaffold |
| 74 | Record inspector | extend-block | 000-scaffold |
| 75 | What-if editing | extend-block | 000-scaffold |
| 76 | AI model gateway | wire | 000-scaffold |
| 77 | Bounces and unsubscribes | wire | 000-scaffold |
| 78 | Cron watchdog | wire | 000-scaffold |
| 79 | Dead letters and replay | wire | 000-scaffold |
| 80 | Document parsing | wire | 000-scaffold |
| 81 | Email | wire | 000-scaffold |
| 82 | Graceful shutdown | wire | 000-scaffold |
| 83 | Idempotent requests | wire | 000-scaffold |
| 84 | Long tasks with progress | wire | 000-scaffold |
| 85 | Notification preferences and digests | wire | 000-scaffold |
| 86 | Notifications | wire | 000-scaffold |
| 87 | Outbound HTTP | wire | 000-scaffold |
| 88 | Timeouts, retries and circuit breakers | wire | 000-scaffold |
| 89 | Webhooks | wire | 000-scaffold |
| 90 | API contracts | extend-block | 000-scaffold |
| 91 | Background jobs and scheduling | extend-block | 000-scaffold |
| 92 | Chat | extend-block | 000-scaffold |
| 93 | File upload and storage | extend-block | 000-scaffold |
| 94 | HTTP API and routing | extend-block | 000-scaffold |
| 95 | Model guard | extend-block | 000-scaffold |
| 96 | Payments | extend-block | 000-scaffold |
| 97 | Runs | extend-block | 000-scaffold |
| 98 | Upload safety | extend-block | 000-scaffold |
| 99 | Contextual help | wire | 000-scaffold |
| 100 | Internationalization | wire | 000-scaffold |
| 101 | Readability for the audience | wire | 000-scaffold |
| 102 | Surface registry | wire | 000-scaffold |
| 103 | What's new | wire | 000-scaffold |
| 104 | Your language | wire | 000-scaffold |
| 105 | Content registry | extend-block | 000-scaffold |
| 106 | Generated documentation | extend-block | 000-scaffold |
| 107 | Training modules | extend-block | 000-scaffold |
| 108 | Dates and time zones | wire | 000-scaffold |
| 109 | First run | wire | 000-scaffold |
| 110 | Friendly error pages | wire | 000-scaffold |
| 111 | Loading, empty and error states | wire | 000-scaffold |
| 112 | Maintenance mode and notices | wire | 000-scaffold |
| 113 | Pick up where you left off | wire | 000-scaffold |
| 114 | Print and save as PDF | wire | 000-scaffold |
| 115 | Progressive web features | wire | 000-scaffold |
| 116 | Reading comfort | wire | 000-scaffold |
| 117 | Report a problem | wire | 000-scaffold |
| 118 | Smart defaults | wire | 000-scaffold |
| 119 | Teaching empty states | wire | 000-scaffold |
| 120 | UI kit and accessibility | wire | 000-scaffold |
| 121 | Undo anything | wire | 000-scaffold |
| 122 | Accessibility conformance | extend-block | 000-scaffold |
| 123 | Admin console | extend-block | 000-scaffold |
| 124 | High contrast | make-block | 000-scaffold |
| 125 | Layouts | make-block | 000-scaffold |
| 126 | Light and dark modes | make-block | 000-scaffold |
| 127 | Low vision mode | make-block | 000-scaffold |
| 128 | Feature reports | wire | 000-scaffold |
| 129 | Improvement brief | wire | 000-scaffold |
| 130 | Journey analytics | wire | 000-scaffold |
| 131 | Leaving with your data | wire | 000-scaffold |
| 132 | Operations reports | wire | 000-scaffold |
| 133 | Quarantine and repair | wire | 000-scaffold |
| 134 | Report builder | wire | 000-scaffold |
| 135 | Report delivery | wire | 000-scaffold |
| 136 | Report templates | wire | 000-scaffold |
| 137 | Ingest connectors | extend-block | 000-scaffold |
| 138 | Locked datum | wire | 000-scaffold |
| 139 | Intent completion from the state graph | extend-block | 000-scaffold |
| 140 | Decision tables | make-block | 000-scaffold |
| 141 | Independent second implementation | make-block | 000-scaffold |
| 142 | Custom assembly: A FERPA view, for the auditor and the provost's office: every disclosure of a student's record (who saw it, when, why), every model call with proof that no identifying detail went out (the leak check's result for that call), and the model provider agreements on file. | make-part | 000-scaffold |
| 143 | Custom assembly: A final synthesis pass: one more model receives the three reviews, the passages and the curricular map for the program and its courses, makes its own review in that context, summarizes where the three agree and differ, and recommends credit, level and liberal arts status course by course. Every point it makes cites the student's own passages as the source, and every course it names comes from the curricular map; plain code rejects a citation or a course that does not exist. The synthesis recommends; it never awards. | make-part | 000-scaffold |
| 144 | Custom assembly: A fit for purpose view: why the tool is built this way, from the research brief (the standards it follows, the peers it learned from and where it chose differently), and how well it is doing against its measures. | make-part | 000-scaffold |
| 145 | Custom assembly: A fully working copy with sample programs, students and essays runs on our server for review, and a download sets it up in SUNY Empire's own Azure subscription to run and test | make-part | 000-scaffold |
| 146 | Custom assembly: A mapping layer lines up the learning against different programs and courses side by side, showing the outcomes each piece of learning meets and the gaps it leaves | make-part | 000-scaffold |
| 147 | Custom assembly: A student enters the essay as typed or pasted text, or uploads any standard text file (Word, PDF, rich text, Markdown, OpenDocument or plain text), and sees it shown back exactly as received | make-part | 000-scaffold |
| 148 | Custom assembly: A student front end: the student signs in, writes or uploads the essay, attaches evidence, picks the program they want to start, and follows the request to the end. | make-part | 000-scaffold |
| 149 | Custom assembly: A student tells their story in their own words, attaches evidence of what they learned (documents, certificates, work samples, letters), and sees how it could count toward the program they want to start | make-part | 000-scaffold |
| 150 | Custom assembly: All three AI scores are shown side by side; if they disagree by more than an agreed amount the review reruns, and a remaining split is shown as a split | make-part | 000-scaffold |
| 151 | Custom assembly: An AI fairness view: the same essay with only its identifying details changed must score the same, checked by plain code on every request and shown; award rates and AI–evaluator agreement across groups of students, with small groups hidden; anything outside the agreed tolerance is flagged to the Office of Prior Learning. | make-part | 000-scaffold |
| 152 | Custom assembly: An evaluator can score before seeing the AI review | make-part | 000-scaffold |
| 153 | Custom assembly: An outbound API sends awarded credit to the student information system (Banner today): title, credits, level, liberal arts status, General Education category, placement, term and SUNY source and method, sent once, retried safely, confirmed back and logged | make-part | 000-scaffold |
| 154 | Custom assembly: Anyone entitled to see a decision can see why every number is what it is | make-part | 000-scaffold |
| 155 | Custom assembly: auditors must be able to explain any award from the stored record, without help. | make-part | 000-scaffold |
| 156 | Custom assembly: Awarded credit is in place when the student starts their program, so they begin already part of the way there | make-part | 000-scaffold |
| 157 | Custom assembly: Blind matching: each request is matched to a faculty reviewer in the right discipline, by subject expertise, load and conflict of interest. The reviewer gets only the knowledge to be assessed: the cleaned essay passages, the evidence with identifying details removed, the decomposition and the target outcomes, never the student's name, demographics, employer or anything else that could invite cultural or racial bias. Identity is revealed only where the process needs it (for example the real-time interview SUNY Empire requires), and only after the blind score is recorded. | make-part | 000-scaffold |
| 158 | Custom assembly: CAEL Ten Standards for Assessing Learning (the national quality standard SUNY Empire's own policy cites): credit for evidence of learning, not experience or time; criteria for outcomes clearly stated and shared; awards decided by subject matter experts; assessment that advances equity and access; guidance and support for learners; policies made by inclusive deliberation and shared; fees for the service, not the credits; trained assessors; regular review of the whole program. | make-part | 000-scaffold |
| 159 | Custom assembly: continuing education program staff must be able to see which learning in a package counts toward each course of their program. | make-part | 000-scaffold |
| 160 | Custom assembly: Course equivalents are a framework, never a requirement to allow or refuse a request | make-part | 000-scaffold |
| 161 | Custom assembly: Credit goes to the student information system only after the committee awards it, and only once | make-part | 000-scaffold |
| 162 | Custom assembly: Delivery: a fully working copy on our server, with sample programs, sample students and sample essays, for the IT leader to review; and a download that SUNY Empire's IT can set up in their own Azure subscription with one set of instructions and run and test there, with nothing hard-wired to our server. | make-part | 000-scaffold |
| 163 | Custom assembly: Each request is matched to a faculty reviewer in the right discipline who receives only the knowledge to be assessed, never the student's identity, until the blind score is recorded | make-part | 000-scaffold |
| 164 | Custom assembly: Evaluators are qualified to teach at that level, trained, have no conflict of interest and do not assess an excessive amount of credit for one student | make-part | 000-scaffold |
| 165 | Custom assembly: evaluators must be able to produce the forms for the next step, including a signed form for the registrar's office when Banner is not connected. | make-part | 000-scaffold |
| 166 | Custom assembly: evaluators must be able to pull up the student they are assigned to after the blind score is recorded, and interview them with the essay, scores, evidence and recommendations on one screen. | make-part | 000-scaffold |
| 167 | Custom assembly: Every AI claim cites essay passages that exist; every outcome named exists in that program or course | make-part | 000-scaffold |
| 168 | Custom assembly: Every AI claim cites the exact essay passages it rests on, and plain code rejects any answer whose citations or outcomes do not exist or whose scores fall outside the rubric | make-part | 000-scaffold |
| 169 | Custom assembly: Every model provider signs a FERPA school official agreement, never trains on the data and deletes it on request | make-part | 000-scaffold |
| 170 | Custom assembly: Every open request, past report and committee decision in Lotus Notes is carried over with its history before Notes is turned off | make-part | 000-scaffold |
| 171 | Custom assembly: Every recommendation, AI and human, every version, is stored with the rubric and curriculum version it used | make-part | 000-scaffold |
| 172 | Custom assembly: Every screen and generated form meets WCAG 2.1 AA | make-part | 000-scaffold |
| 173 | Custom assembly: Every view, change and decision is recorded with who, when and why in a log nobody can edit or delete | make-part | 000-scaffold |
| 174 | Custom assembly: Everything faculty, mentors, the Office of Prior Learning and the committee do in the Lotus Notes tool today can be done in the new tool, in the same words, with less typing and fewer steps, and without training beyond a short guide | make-part | 000-scaffold |
| 175 | Custom assembly: Everything is configurable without changing code: which models sit in each seat and from which provider, how far apart scores may be before a rerun, rubrics and curricula, programs and courses, matching rules, which steps are on (AI tier, interview, committee batch actions), forms and notices, sign-in, storage, email and the student information system connection. | make-part | 000-scaffold |
| 176 | Custom assembly: Experience alone never earns credit; only learning does | make-part | 000-scaffold |
| 177 | Custom assembly: Faculty choose whether to use the AI tier; nothing in the tool evaluates, ranks or disciplines faculty; changes to faculty terms of work go through UUP and shared governance | make-part | 000-scaffold |
| 178 | Custom assembly: Federal law: FERPA (every model provider signs an agreement as a school official under the university's direct control, uses the data only for this, never trains on it, and deletes it on request, even though models get the essay without identifying details); ADA Title II (every screen and every generated form meets WCAG 2.1 AA, by the 26 April 2027 compliance date). | make-part | 000-scaffold |
| 179 | Custom assembly: Fees are for the assessment service, never per credit awarded | make-part | 000-scaffold |
| 180 | Custom assembly: Follows SUNY Policy 2023-8, CAEL Ten Standards for Assessing Learning, Middle States prior learning policy and NYSED guidance | make-part | 000-scaffold |
| 181 | Custom assembly: information technology staff must be able to retire Lotus Notes once every record is moved and checked. | make-part | 000-scaffold |
| 182 | Custom assembly: Learning can be put together as one holistic package for credit across several courses as part of a continuing education program, moving through evaluation, award, forms and the student information system as one request with its parts kept separate | make-part | 000-scaffold |
| 183 | Custom assembly: Meets the CAEL Ten Standards, Middle States' transfer and prior learning policy and Standards for Accreditation, SUNY Policy 2023-8, the SUNY Systemwide AI Policy, NYSED's expectations for credit for experience and the State's acceptable use of AI policy | make-part | 000-scaffold |
| 184 | Custom assembly: Middle States (SUNY Empire's accreditor): the Transfer of Credit, Prior Learning and Articulation Agreements policy holds the university to consistency, fairness and transparency in credit decisions and to minimizing lost credit; the Standards for Accreditation (fifteenth edition, in effect from 1 July 2026) expect learning to be assessed by qualified professionals and assessment results to be looked at by student group and used to improve. The tool keeps the evidence an accreditation visit would ask for. | make-part | 000-scaffold |
| 185 | Custom assembly: Models never see student information; identifying details are removed by plain code before any model call | make-part | 000-scaffold |
| 186 | Custom assembly: Models, thresholds, rubrics, curricula, matching, steps, forms, sign-in, storage, email and the student information system connection are all configurable without code changes | make-part | 000-scaffold |
| 187 | Custom assembly: No grades and not counted in the GPA; credit represents learning at C or better (B or better for graduate) | make-part | 000-scaffold |
| 188 | Custom assembly: No work is lost if the connection drops | make-part | 000-scaffold |
| 189 | Custom assembly: Nothing a faculty member can do in Notes today is lost | make-part | 000-scaffold |
| 190 | Custom assembly: Nothing is hard-wired to one cloud or one model provider | make-part | 000-scaffold |
| 191 | Custom assembly: Office of Prior Learning staff must be able to check a request, post the fee and assign a qualified evaluator from one screen. | make-part | 000-scaffold |
| 192 | Custom assembly: One clear rubric, tied directly to the program and course curriculum, is used by everyone who judges a request | make-part | 000-scaffold |
| 193 | Custom assembly: Only deconstructed data reaches a model: each model gets the numbered, de-identified passages it needs, never the whole essay as written and never anything that identifies the student. At least three models from different families review those passages independently. | make-part | 000-scaffold |
| 194 | Custom assembly: Only the faculty committee awards credit | make-part | 000-scaffold |
| 195 | Custom assembly: Reviewers never see student identity before their blind score is recorded | make-part | 000-scaffold |
| 196 | Custom assembly: Runs on either cloud from the same code: our Google Cloud server for review and demonstration, and Microsoft Azure where SUNY Empire will host it. It fits their Microsoft world: sign-in with Microsoft Entra ID (their SUNY Empire accounts), notices by Outlook email and Teams, forms as Word and PDF, and model seats that can use Azure OpenAI and the other Azure AI models as well as Google's. Banner is the student information system it sends awarded credit to. | make-part | 000-scaffold |
| 197 | Custom assembly: Sign in with SUNY Empire accounts | make-part | 000-scaffold |
| 198 | Custom assembly: staff see only what the student chooses to share, and only after the student grants it; information flows one way, from the student to staff | make-part | 000-scaffold |
| 199 | Custom assembly: staff who see this information must see only the requests they are assigned to. | make-part | 000-scaffold |
| 200 | Custom assembly: Student records are FERPA protected and seen only by people in the request | make-part | 000-scaffold |
| 201 | Custom assembly: Students are told credit may not transfer to other institutions | make-part | 000-scaffold |
| 202 | Custom assembly: Students can appeal through the Student Academic Appeals policy | make-part | 000-scaffold |
| 203 | Custom assembly: SUNY: Policy 2023-8 on Award of Academic Credit by Evaluation (faculty oversight, credit applying to General Education, Transfer Paths and majors, the yearly inventory, fees by service); Seamless Transfer and the General Education framework; and the SUNY Systemwide AI Policy, which puts ultimate accountability for anything AI touches on people, calls for bias reviews of higher-risk uses, asks that people affected understand how AI shaped a decision about them, and requires each campus to publish its AI policy by the end of 2026. The AI tier is built to pass SUNY Empire's review under that policy. | make-part | 000-scaffold |
| 204 | Custom assembly: The AI tier recommends; it never awards credit | make-part | 000-scaffold |
| 205 | Custom assembly: The audit log cannot be edited or deleted by anyone | make-part | 000-scaffold |
| 206 | Custom assembly: The curricular map is the source of truth for matching: programs, their courses, each course's learning outcomes, level, credits, liberal arts and General Education status, kept in the tool, versioned, and imported from the SUNY Empire catalog. | make-part | 000-scaffold |
| 207 | Custom assembly: The essay as received is kept unchanged; every later layer points back to it | make-part | 000-scaffold |
| 208 | Custom assembly: The essay is shown decomposed, passage by passage, into learning (knowledge, skills, abilities) and experience (what was done, where, for how long), so everyone can see what can earn credit and what is context | make-part | 000-scaffold |
| 209 | Custom assembly: The evaluator sees the essay, its decomposition, the mapping, evidence, degree plan and any AI review side by side, interviews the student in real time, and submits a recommendation report that starts pre-filled and cannot be sent without every required section | make-part | 000-scaffold |
| 210 | Custom assembly: The faculty committee approves, changes or declines recommendations and packages, one or many at a time, sets level, liberal arts status, General Education status and placement in the degree, and the reasons are kept | make-part | 000-scaffold |
| 211 | Custom assembly: The faculty committee, after reviewing the evaluator's report; only then is credit sent to Banner, once, and the student is notified | make-part | 000-scaffold |
| 212 | Custom assembly: the outside service and its owner must receive only what the agreement allows: essays without identifying details, never a student's record. | make-part | 000-scaffold |
| 213 | Custom assembly: The provost can pause the AI tier at once | make-part | 000-scaffold |
| 214 | Custom assembly: the provost's office must be able to run the standard reports and export them. | make-part | 000-scaffold |
| 215 | Custom assembly: the registrar must receive each award once, with every field Banner needs, and confirms it back. | make-part | 000-scaffold |
| 216 | Custom assembly: The rubric and the AI's instructions are owned and approved by the faculty | make-part | 000-scaffold |
| 217 | Custom assembly: The same code runs on Google Cloud and on Microsoft Azure, with Entra ID sign-in, Outlook and Teams notices, Word and PDF forms, Azure or Google model seats, and Banner as the student information system | make-part | 000-scaffold |
| 218 | Custom assembly: The same learning is never credited twice, within a package or across requests | make-part | 000-scaffold |
| 219 | Custom assembly: The student can see where the request stands at every step | make-part | 000-scaffold |
| 220 | Custom assembly: the student can withdraw permission at any time, and staff stop seeing it at once | make-part | 000-scaffold |
| 221 | Custom assembly: The tool produces every form needed to process an award: the student request, the evaluator report, the committee decision, the award notice with the transfer notice, the fee notice, the appeal form and the registrar record | make-part | 000-scaffold |
| 222 | Custom assembly: The yearly SUNY credit for prior learning inventory is produced from the system | make-part | 000-scaffold |
| 223 | Custom assembly: Three models from different families deconstruct the essay and three review it, cheap by default and upgradeable seat by seat | make-part | 000-scaffold |
| 224 | Custom assembly: Two panels of three models: three models from different families do the deconstruction (story into learning and experience, learning into skills, abilities and knowledge), and three models do the review (alignment with outcomes, rubric scores, recommendation with cited evidence), so no single model's read decides anything. Cheap models by default so the cost stays low; the college can upgrade any seat to a stronger model. | make-part | 000-scaffold |
| 225 | Custom assembly: When the university turns on the AI review tier, the essay is stripped of identifying details by plain code, decomposed by three models from different families, aligned with program and course outcomes, and scored against the rubric | make-part | 000-scaffold |
