# Research brief: Credit for Prior Learning at Empire State University (SUNY Empire)

Researched for `intent/factory/walks/cpl/ws` by the researcher seat (anthropic family), completed 2026-11-29. Every finding names its source and the day it was read, and says what it requires of the product. Each requirement goes onto the schematic as a statement supplied by research, for the holder to confirm or change before signing.

24 findings, 31 requirements, 5 peers, 6 fit-for-purpose choices and 6 open questions.

```mermaid
flowchart LR
  w["The read intent"] --> s["Standards and law"] & g["Governing bodies"] & k["Stakeholders"] & r["Existing resources"] & p["Peers"]
  s & g & k --> q["Requirements, each with its source"]
  r & p --> f["Why it is fit for purpose"]
  q --> sch["Statements on the schematic"]
  f --> sch
  sch --> h{{"The holder confirms or changes, and signs"}}
```

## Standards, law and regulation

_What applies to it, and what each requires of the product._

### SUNY Empire Credit for Prior Learning Policy (No. 100.101)

Source: [Credit for Prior Learning Policy](https://sunyempire.edu/policies/credit-for-prior-learning-policy.html), Empire State University, read 2026-11-29.

Effective 2 September 2025. Credit is for learning equivalent to a C or better (B or better for graduate), carries no grade and is not in the GPA, is awarded only once for the same learning within a degree, and may or may not transfer. Evaluators are subject matter experts credentialed to teach at the degree level, with no conflict of interest, and may not assess an excessive amount of credit for one student. Policies and fees are disclosed to students.

Requires of the product:

- `empire-cpl-policy.load` (constraint, significant): Assigning a request warns the Office of Prior Learning before one evaluator would assess more credit for one student than the limit the office sets
- `empire-cpl-policy.disclose` (constraint): Before a student submits, the tool shows the prior learning policies and the fee that applies to the request

### SUNY Empire Individualized Credit for Prior Learning (iCPL) process

Source: [Individualized Credit for Prior Learning (iCPL)](https://catalog.sunyempire.edu/undergraduate/cpl/icpl/), Empire State University catalog, read 2026-11-29.

The student and mentor write a learning description that identifies, describes and documents what the student knows. The mentor submits it in PLA Planner to the Office of Prior Learning, which accepts it, posts the fee and assigns an evaluator. The evaluator interviews the student; email is for first contact and follow-up only, not the interview. The evaluator may change the title and credits, and a faculty academic review committee reviews and approves the recommendation. Credit is not awarded for what has been done, however long or well.

Requires of the product:

- `empire-icpl.interview` (constraint): The evaluator's report records that the interview was held in real time, by video, phone or in person; an exchange by email is recorded only as first contact or follow-up
- `empire-icpl.fee-on-accept` (constraint): The assessment fee is posted to the student's account when the Office of Prior Learning accepts the request, not when it is submitted

### SUNY Policy 2023-8, Award of Academic Credit by Evaluation

Source: [Award of Academic Credit by Evaluation | CPL](https://system.suny.edu/academic-affairs/academic-policies/award-of-academic-credit-by-evaluation--cpl/), SUNY System Administration, read 2026-11-29.

Campuses set local policy and procedure. Evaluated credit can meet SUNY General Education, Transfer Path and major requirements. Campuses, not students, carry the main duty to find credit to award. Each year campuses submit an inventory of credit awarded in the prior year, verified against pre-populated data (the next is due 15 January 2027 for 2025-2026). Fees reflect the service performed, never the credits awarded, and fee schedules go to SUNY's Office of Finance and Budget for approval each year.

Requires of the product:

- `suny-2023-8.inventory` (measure): The yearly SUNY credit for prior learning inventory, exported from the tool, matches SUNY's pre-populated data for the year, held to every award reconciled; any difference explained before 15 January
- `suny-2023-8.fee-schedule` (constraint): Fees come from the fee schedule SUNY's Office of Finance and Budget approved for the year, with the schedule's year kept on every fee record
- `suny-2023-8.applies` (constraint): An award can be placed against a SUNY General Education area, a Transfer Path course or a major requirement, and the place is sent with the award

### SUNY Systemwide Artificial Intelligence Policy

Source: [SUNY Policies and Procedures, document 933: Artificial Intelligence](https://www.suny.edu/sunypp/documents.cfm?doc_id=933), State University of New York, read 2026-11-29.

Accountability for work done by or with AI rests with people. Systems that can control or meaningfully influence outcomes for people's rights or wellbeing warrant heightened scrutiny, which can include stricter approval, bias reviews and risk assessments. People affected by AI-driven processes are helped to understand how those processes affect decisions about them. Each SUNY institution publishes or updates its AI policy by 31 December 2026.

Requires of the product:

- `suny-ai-policy.explain` (constraint): A student can see, for their own request, what the AI review recommended, the passages it cited and how the evaluator and committee used it
- `suny-ai-policy.approval` (constraint, critical): The AI review tier can be turned on only after SUNY Empire's AI policy review has approved it, and the approval is recorded with its date

### NYS ITS Policy NYS-P24-001, Acceptable Use of Artificial Intelligence Technologies

Source: [NYS-P24-001 Acceptable Use of Artificial Intelligence Technologies](https://its.ny.gov/system/files/documents/2026/01/nys-p24-001-acceptable-use-of-ai.pdf), New York State Office of Information Technology Services, read 2026-11-29.

Issued 8 January 2024, updated 11 March 2025, for State Entities; others are encouraged to adopt it. Automated final decision systems are not permitted, and decisions affecting the public are made by appropriate staff. A risk assessment is done for each AI system in scope, covering security, privacy, legal, reputational and competency risks, and AI systems are inventoried. Personally identifiable information is not put into an AI system that learns from it or may disclose it.

Requires of the product:

- `nys-ai.no-final` (constraint, critical): Every award, change or decline is made by a named person; no step of the tool turns an AI recommendation into a decision on its own
- `nys-ai.risk` (constraint): A risk assessment of the AI review tier, covering security, privacy, legal, reputational and competency risk, is kept with the tier's settings and renewed when a model seat changes

### FERPA, the school official exception (34 CFR 99.31(a)(1)(i)(B))

Source: [Who is a "school official" under FERPA?](https://studentprivacy.ed.gov/faq/who-school-official-under-ferpa), U.S. Department of Education, Student Privacy Policy Office, read 2026-11-29.

An outside party may be a school official when it performs a service the institution would otherwise use employees for, is under the institution's direct control for the use and maintenance of education records, uses them only for the purposes of the disclosure, and meets the criteria in the institution's annual FERPA notification.

Requires of the product:

- `ferpa-school-official.notice` (constraint): Every outside service that receives essay text is one the university's annual FERPA notification counts as a school official, and the tool records which agreement covers each model seat

### ADA Title II web and mobile accessibility rule (28 CFR part 35, subpart H)

Source: [Federal Register, 20 April 2026: extension of compliance dates for the Title II web and mobile app accessibility rule](https://www.govinfo.gov/content/pkg/FR-2026-04-20/html/2026-07663.htm), U.S. Department of Justice, read 2026-11-29.

The 2024 rule requires state and local government web content and mobile apps to meet WCAG 2.1 Level AA. The April 2026 interim final rule moved the compliance dates by a year and changed nothing else: 26 April 2027 for public entities serving 50,000 or more, 26 April 2028 for smaller ones.

Requires of the product:

- `ada-title-ii.date` (constraint, critical): Every screen, generated form and document meets WCAG 2.1 AA by 26 April 2027, the Title II date for large public entities
- `ada-title-ii.check` (measure): Automated and assistive-technology checks of every screen and generated form against WCAG 2.1 AA, held to no failure at level A or AA

## Accrediting and governing bodies

_Who accredits or governs the organisation, and what they expect to see._

### CAEL Ten Standards for Assessing Learning

Source: [Ten Standards for Assessing Learning](https://www.cael.org/10-standards-for-assessing-learning), Council for Adult and Experiential Learning, read 2026-11-29.

Credit for evidence of learning, not experience or time; assessment that fuels further learning; clear outcome criteria agreed and shared; awards decided by subject matter experts; equity and access; learner support; policy made by inclusive deliberation and shared; fees for the service, not the credits; trained practitioners; regular review of the whole program.

Requires of the product:

- `cael-standards.criteria-first` (constraint): The student sees the outcomes and rubric criteria their learning will be judged against before they start writing
- `cael-standards.trained` (constraint): Each evaluator's training is recorded with its date, and an evaluator whose training is not current cannot be assigned
- `cael-standards.review` (measure): A yearly program review report from the tool: turnaround, award rates by student group, evaluator agreement and appeals, held to produced every academic year without hand assembly

### Middle States: Transfer of Credit, Prior Learning, and Articulation Agreements Policy

Source: [Transfer of Credit, Prior Learning, and Articulation Agreements Policy (effective 1 July 2022)](https://msche.box.com/shared/static/iy7dxzso6x0pgk36yldowhzea2bkl48l.pdf), Middle States Commission on Higher Education, read 2026-11-29.

SUNY Empire's accreditor holds institutions responsible for consistency, fairness and transparency in evaluating and accepting credit; policies must be clearly articulated, consistent and transparent, must address how credit for learning experiences is accepted or denied, and must seek to minimise the loss of credit for students wherever possible. Companion procedures and guidelines took effect the same day.

Requires of the product:

- `msche-cpl.reasons` (constraint): Every credit decision is shown to the student with the criteria it was made against and the committee's reason
- `msche-cpl.consistency` (measure): Evaluator recommendations on similar requests, compared each term, held to agreement within one credit and the same level on at least 80% of paired requests

### Middle States Standards for Accreditation and Requirements of Affiliation (fifteenth edition)

Source: [Standards for Accreditation and Requirements of Affiliation, Fifteenth Edition](https://www.msche.org/standards/standards-15/), Middle States Commission on Higher Education, read 2026-11-29.

Effective 1 July 2026; institutions entering self-study from fall 2026 are reviewed against it. Standard 3 requires learning experiences to be designed, delivered and regularly assessed by qualified professionals, with assessment results analysed and followed up. Standard 4 asks for fair, transparent and publicly disclosed credit policies that minimise loss of credit, and (4.6.1.e) written criteria for awarding credit for prior learning experience. Assessment no longer sits in a Standard V, as it did in the fourteenth edition.

Requires of the product:

- `msche-standards.evidence` (constraint): An accreditation evidence export gives, for any period, every award with its rubric, evaluator qualifications, committee decision and the improvement actions recorded
- `msche-standards.criteria` (constraint): The written criteria for awarding credit for prior learning are published from the rubrics and settings the tool runs on, with their version and date

### NYSED expectations for credit for experience

Source: [Department Expectations: Admissions, Academic Support Services, Credit for Experience (Application for Registration of a New Program, Task 2)](https://www.nysed.gov/college-university-evaluation/department-expectations-admissions-academic-support-services-credit), New York State Education Department, Office of College and University Evaluation, read 2026-11-29.

Credit for experience follows a written, defensible institutional policy, and a detailed written process for evaluation; credit is granted only for learning shown to be equivalent to the institution's curricula. Evaluators may be professionals in the field; evidence may be essays and other evidence of learning; data gathered is used to improve programs.

Requires of the product:

- `nysed-credit-experience.written` (constraint): The written evaluation process published to students and evaluators is generated from the tool's own configuration, so the process people follow is the process written down

## People and organisations with a stake

_Unions, shared governance, regulators and anyone else whose agreement or terms it touches._

### UUP: the 2026-2031 agreement with New York State, Article 44 on Artificial Intelligence

Source: [2026-31 UUP/NYS Agreement Overview](https://uupinfo.org/contract/pdf/26-31/Agreement%20Summary.pdf), United University Professions, read 2026-11-29.

Ratified in July 2026. Article 44 puts accountability for work done by or with AI on people, and keeps courses under the direction and responsibility of the assigned human instructor of record; UUP describes these as grievable AI protections.

Requires of the product:

- `uup-contract.of-record` (constraint, significant): Every recommendation names the faculty evaluator of record who is accountable for it, whether or not the AI review was used

### UUP Statement of Principles on Artificial Intelligence

Source: [UUP Statement of Principles on Artificial Intelligence (16 December 2024)](https://uupinfo.org/resources/pdf/UUPStatementPrinciplesAI.pdf), United University Professions, read 2026-11-29.

UUP will keep the most autonomy and discretion for members to do their jobs as they see fit, with or without AI, notes that members often decline to use these systems, and will retain every right to negotiate terms and conditions of employment as they relate to AI.

Requires of the product:

- `uup-principles.choice` (constraint): An evaluator can turn the AI review off for their own requests, and the tool works the same for them without it

### NYS Comptroller audit: Artificial Intelligence Governance at SUNY (Report 2024-S-33)

Source: [Artificial Intelligence Governance (State University of New York, Report 2024-S-33)](https://www.osc.ny.gov/state-agencies/audits/2026/08/11/artificial-intelligence-governance), Office of the New York State Comptroller, read 2026-11-29.

Issued 11 August 2026. SUNY System Administration had no effective AI governance framework or inventory of systems with AI capabilities, and none of the four sampled campuses required or carried out procedures to test their AI systems for accuracy or bias. The audit recommends an effective AI governance structure.

Requires of the product:

- `osc-ai-audit.tested` (measure): Accuracy and bias tests of the AI review tier, run each term on held-back requests with identities varied, with results kept, held to run every term; a failed test pauses the tier until a person signs it back on
- `osc-ai-audit.inventory` (constraint): The AI review tier is entered in SUNY Empire's inventory of AI systems, with its model seats and providers, before it is turned on

## Existing resources to build on

_Data sources, platforms, APIs and shared services it should use rather than rebuild._

### SUNY Transfer Equivalency Platform (STEP)

Source: [SUNY Transfer Equivalency Platform](https://transfer.suny.edu/faculty-staff/step/), SUNY Transfer, read 2026-11-29.

A central record of SUNY's transfer course equivalencies and transfer catalog data, system neutral so it works with several information systems; editor accounts on campus manage configuration, reporting and Transfer Path courses. No public API or bulk export is described.

Requires of the product:

- `suny-step.source` (constraint): Course equivalencies and Transfer Path courses are read from STEP, with the date they were read, rather than kept by hand in the tool

### SUNY Transfer Paths

Source: [SUNY Transfer Paths](https://www.suny.edu/attend/Get-Started/Transfer-Students/SUNY-Transfer-Paths/), State University of New York, read 2026-11-29.

Discipline-specific guides that summarise the common lower-division requirements shared by all SUNY campuses for similar majors; they guide course choice and guarantee neither admission nor transfer.

### SUNY General Education Framework (SUNY GE)

Source: [SUNY General Education Framework (SUNY GE)](https://system.suny.edu/academic-affairs/academic-policies/general-education/suny-ge/), SUNY System Administration, read 2026-11-29.

Ten knowledge and skills areas and three core competencies; the framework amended by Board resolution 2024-64 applies to students entering in or after fall 2026, with Information Literacy revised and Civic Discourse new from then.

Requires of the product:

- `suny-ge.version` (constraint): General Education areas are kept by framework version, and each award records the version that applies to the student's entry term

### Ellucian Banner through Ellucian Ethos

Source: [What is Ethos](https://iit.edu/ots/software/ethos), Illinois Institute of Technology, Office of Technology Services, read 2026-11-29.

A Banner campus's description of Ethos: one data model over Banner that powers its APIs and integrations, maintained by central IT for the departments writing Banner integrations. It shows the integration layer a Banner campus expects new systems to use; SUNY Empire's own arrangement is an open question.

Requires of the product:

- `banner-ethos.layer` (constraint): Awards go to Banner through the integration layer SUNY Empire's IT names, never by writing to Banner's tables directly

### Microsoft Entra ID sign-in (OpenID Connect)

Source: [OpenID Connect (OIDC) on the Microsoft identity platform](https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols-oidc), Microsoft Learn, read 2026-11-29.

Sign-in for Entra accounts through OpenID Connect, with endpoints discovered from each tenant's configuration document and ID tokens validated by signature, nonce and state.

Requires of the product:

- `entra-oidc.discovery` (constraint): Sign-in reads the SUNY Empire tenant's OpenID configuration document and validates every ID token's signature, nonce and state

## Peer examples and the best in class

_Who already does this job, what each does well, and where each falls short._

### PLA Planner on Lotus Notes (SUNY Empire, the system being replaced)

Source: [Individualized Credit for Prior Learning (iCPL)](https://catalog.sunyempire.edu/undergraduate/cpl/icpl/), Empire State University catalog, read 2026-11-29.

Where SUNY Empire's mentors review drafts and submit learning descriptions to the Office of Prior Learning today, with the evaluator and committee workflow on the same Domino servers.

Does well:

- Carries the whole iCPL process the faculty know, in their words
- Years of requests, reports and decisions are in it

Falls short:

- Runs on Lotus Notes, the last process at SUNY Empire not moved off it
- No side-by-side view of essay, evidence, degree plan and criteria; reports are typed from nothing
- No blind scoring, no bias checks, no SUNY inventory export

### Thomas Edison State University: portfolio assessment

Source: [Prior Learning Assessment](https://www.tesu.edu/pla), Thomas Edison State University, read 2026-11-29.

Each portfolio is matched to a specific course: the office supplies that course's learning outcomes, the student shows their learning is equivalent, and a course (PLA-1010) teaches the method. Some course types cannot be earned by portfolio and are pointed to exams instead.

Does well:

- Outcomes are given to the student before they write
- A course teaches how to write a portfolio
- Clear about which courses a portfolio cannot earn

Falls short:

- Learning must fit one existing course; learning that spans courses is split or lost
- No blind scoring of the portfolio

### Charter Oak State College: portfolio assessment

Source: [Portfolio Assessment](https://www.charteroak.edu/catalog/current/sources_credit/portfolio_assessment.php), Charter Oak State College catalog, read 2026-11-29.

A portfolio names a specific credit-bearing course and shows the learning with a narrative and documents, after a required eight-week course (IDS 102) passed with a C or better. Faculty recommend credit, ask for more within 30 days, or decline; one resubmission is allowed. Credit shows as P on the transcript; graduate CPL is capped at six credits.

Does well:

- The first portfolio is included with the portfolio course
- Faculty can ask for more evidence, with a deadline, before deciding
- Rules on resubmission and caps are explicit

Falls short:

- A course match is required
- A three-credit course stands between the student and their first request

### CAEL LearningCounts

Source: [What Happens When Learning Counts? Measuring the Benefits of Prior Learning Assessment for the Adult Learner (September 2017)](https://www.cael.org/hubfs/2017-Learning%20Counts%20Report.pdf), Council for Adult and Experiential Learning, read 2026-11-29.

A national online portfolio service run by CAEL for partner institutions: a portfolio course, then course-match portfolios assessed by CAEL-trained faculty with disciplinary credentials, whose credit recommendations partners have agreed to accept. In the study, portfolio credit earners completed degrees at 64% against 35% for those without (a correlation, not a cause).

Does well:

- Trained, credentialed assessors at national scale
- Standardised portfolios and recommendations
- Evidence that earning portfolio credit goes with completing a degree

Falls short:

- The assessor is outside the university, so the award rests on an outside recommendation rather than on the university's own faculty
- Course-match only
- Fees and data leave the university

### Excelsior University: transfer and evaluated credit

Source: [Transfer and Evaluated Credit Sources](https://www.excelsior.edu/policy/transfer-credit-sources/), Excelsior University, read 2026-11-29.

Credit for prior learning from elsewhere is accepted only when transcribed as course analogs with specific course titles, and block credit is not accepted except for law enforcement block credit.

Does well:

- Credit that names course analogs moves cleanly into a degree audit

Falls short:

- What does not fit a course analog does not move
- The page says nothing of how its own assessments are made

Requires of the product:

- `excelsior-cpl.analog` (constraint): Where an award meets a specific course, the award record names the course, so another institution can read it as a course analog

## Why it is fit for purpose

_For each choice in the design: why it fits these people and this context, what is adopted from peers and why, and what is deliberately different and why._

### Keep SUNY Empire's iCPL process as it is, and move it off Notes

The process is SUNY Empire's policy (100.101) and the one its accreditor has seen; the faculty who run it do not want to switch, so the tool must be an upgrade to the same process, not a new one.

Adopted:

- From SUNY Empire Individualized Credit for Prior Learning (iCPL) process: mentor, Office of Prior Learning, evaluator with a real-time interview, faculty committee and registrar, in that order and in those words. faculty keep every step they know; nothing has to be re-approved by governance
- From PLA Planner on Lotus Notes (SUNY Empire, the system being replaced): every open request, report and decision, with its history. nothing in Notes is lost when it is retired

Deliberately different:

- From PLA Planner on Lotus Notes (SUNY Empire, the system being replaced): essay, evidence, degree plan and criteria side by side, and the evaluator's report pre-filled from the request and the rubric. less typing and fewer steps is what makes it an upgrade rather than a lateral move

On the schematic through: `empire-icpl`, `Nothing a faculty member can do in Notes today is lost`, `Every open request, past report and committee decision in Lotus Notes is carried over`.

### Judge learning against program and course outcomes as a framework, not against one required course

SUNY Empire does not require a course equivalent to allow or refuse a request, and adult learning from work rarely fits one course; the mapping layer shows how the same learning meets several courses or programs.

Adopted:

- From Thomas Edison State University: portfolio assessment: the outcomes the learning will be judged against, given to the student before they write. CAEL's clear-outcomes standard, and the strongest practice among the peers
- From Excelsior University: transfer and evaluated credit: naming the course where an award does meet one. so the credit reads as a course analog when the student moves on

Deliberately different:

- From Thomas Edison State University: portfolio assessment: no required course match. a course-match rule would refuse learning SUNY Empire's own policy accepts
- From Charter Oak State College: portfolio assessment: no required portfolio course before the first request. the mentor already guides the learning description at SUNY Empire; a three-credit course would add cost and time the process does not need

On the schematic through: `Course equivalents are a framework`, `cael-standards.criteria-first`, `excelsior-cpl.analog`, `A mapping layer lines up the learning`.

### SUNY Empire's own faculty assess and award, rather than an outside assessment service

SUNY Policy 2023-8 keeps academic standards with campus faculty, UUP's contract keeps a human of record accountable, and Middle States expects learning assessed by qualified professionals the university answers for.

Adopted:

- From CAEL LearningCounts: trained, credentialed assessors, with training recorded. CAEL's trained-practitioners standard, which LearningCounts shows can be held at scale

Deliberately different:

- From CAEL LearningCounts: no outside assessor and no outside recommendation the university has agreed in advance to accept. the award must rest on the faculty committee's own decision, and the essay and fee stay with the university

On the schematic through: `Only the faculty committee awards credit`, `uup-contract.of-record`, `cael-standards.trained`.

### Score blind first, and reveal identity only after the score is recorded

No peer removes identity before scoring; CAEL's equity standard and the SUNY and State AI policies' bias reviews ask for exactly what blind scoring makes measurable: whether the same learning gets the same score whoever wrote it.

Adopted:

- From CAEL Ten Standards for Assessing Learning: assessment that advances equity and access. the standard SUNY Empire's own policy cites

Deliberately different:

- From Thomas Edison State University: portfolio assessment: the assessor never sees the student's name, employer or demographics before scoring. removes the chance for cultural or racial bias to enter the score, and lets the tool show it did

On the schematic through: `Reviewers never see student identity before their blind score is recorded`, `empire-icpl.interview`.

### An optional AI review: three model families inside a deterministic sandwich, seen by the evaluator after their own score

It gives evaluators a cited starting point without deciding anything: the State forbids automated final decisions, SUNY puts accountability on people and asks for bias review and explanation, the Comptroller found no SUNY campus testing AI for accuracy or bias, and UUP keeps the choice with faculty.

Adopted:

- From NYS ITS Policy NYS-P24-001, Acceptable Use of Artificial Intelligence Technologies: no automated final decision, and a risk assessment before use. the State's rule, and the safest reading for SUNY whether or not it is formally in scope
- From NYS Comptroller audit: Artificial Intelligence Governance at SUNY (Report 2024-S-33): accuracy and bias tests every term, kept with the tier. what the audit found missing at every campus it sampled

Deliberately different:

- From CAEL LearningCounts: the machine reads the essay with no identity and only recommends, with every claim citing the passages it rests on. a recommendation from outside the university is what SUNY Empire is not adopting; a cited, checkable recommendation inside it is different in kind
- From UUP Statement of Principles on Artificial Intelligence: the tier is off for any evaluator who does not want it. faculty autonomy with or without AI is UUP's first principle

On the schematic through: `The AI tier recommends; it never awards credit`, `An evaluator can score before seeing the AI review`, `nys-ai.no-final`, `osc-ai-audit.tested`, `uup-principles.choice`, `suny-ai-policy`.

### Build on SUNY's shared catalogue data, Banner's integration layer and Entra sign-in, rather than rebuilding them

STEP, Transfer Paths and SUNY GE are where course equivalencies, shared lower-division requirements and General Education areas already live; Banner and Entra are what SUNY Empire runs. Copying them into the tool would drift from the source of truth.

Adopted:

- From SUNY Transfer Equivalency Platform (STEP): course equivalencies and Transfer Path courses as the framework the mapping layer shows. one SUNY-wide source, kept by campus editors
- From SUNY General Education Framework (SUNY GE): General Education areas by framework version. the fall 2026 framework changes two competencies; awards must carry the version that applies

Deliberately different:

- From Ellucian Banner through Ellucian Ethos: the tool sends awards through the integration SUNY Empire's IT names, and never writes Banner's tables. the registrar's record stays the registrar's

On the schematic through: `suny-step.source`, `suny-ge.version`, `banner-ethos.layer`, `entra-oidc.discovery`, `Sign in with SUNY Empire accounts`.

## Open questions for the holder

_What the research could not settle, and what the answer changes._

| Question | What the answer changes | From |
| --- | --- | --- |
| Does NYS-P24-001 apply to SUNY Empire as a State Entity, or does the SUNY Systemwide AI Policy govern it alone? | If it applies, the risk assessment and the AI inventory entry are required, not only prudent; the design meets both either way. | NYS ITS Policy NYS-P24-001, Acceptable Use of Artificial Intelligence Technologies; SUNY Systemwide Artificial Intelligence Policy |
| Has SUNY Empire published its campus AI policy (due 31 December 2026), and what review does it require before the AI tier is turned on? | It sets who approves the tier and what the approval record must hold. | SUNY Systemwide Artificial Intelligence Policy; NYS Comptroller audit: Artificial Intelligence Governance at SUNY (Report 2024-S-33) |
| What limit does the Office of Prior Learning set on the credit one evaluator may assess for one student? | It is the number the assignment warning checks against. | SUNY Empire Credit for Prior Learning Policy (No. 100.101) |
| Which Banner integration does SUNY Empire's IT allow for awards: Ethos APIs, another API, or a file the registrar loads? | It decides the outbound connector and how an award is confirmed back. | Ellucian Banner through Ellucian Ethos |
| Can SUNY Empire's STEP editors export course equivalencies and Transfer Path courses, and how often? | STEP describes no public API; the mapping layer needs a dated feed. | SUNY Transfer Equivalency Platform (STEP); SUNY Transfer Paths |
| When should the UUP chapter and the faculty senate see the design: before a pilot, or before the AI tier is turned on? | Changes to faculty terms of work are bargained; seeing the design early avoids a grievance after launch. | UUP: the 2026-2031 agreement with New York State, Article 44 on Artificial Intelligence; UUP Statement of Principles on Artificial Intelligence |
