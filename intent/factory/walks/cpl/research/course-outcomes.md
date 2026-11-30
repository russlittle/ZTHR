# SUNY Empire course outcomes: what public sources give

Retrieved 2026-11-30. Data: `course-outcomes.json`.

## Result

| Measure | Count |
|---|---|
| Courses in curricular-map.json | 360 |
| Map courses with their own course-level outcomes from a public source | **0** |
| Map courses with GE-category outcomes attached (`applies: "category"`) | 27 (41 course-by-category entries) |
| Courses outside the map with course-level outcomes | 1 (MRKT 4050, via its single-course microcredential page) |
| GE categories with verbatim outcomes stored (`categories`) | 25 (13 SUNY GE 2023+, 12 SUNY GER pre-2023) |

By source kind: gen-ed 41, other 1, department 0, transfer-path 0, course-page 0, syllabus 0.

GE entries by area: Social Sciences (GE 15, GER 10), Critical Thinking and Reasoning 4, Diversity 4, and one each for Mathematics (GE and GER), US History and Civic Engagement, American History (GER), Humanities (GER), Civic Discourse, World History and Global Awareness, Information Literacy.

## Where course outcomes actually live

The outcomes exist. They are just not on any public page that can be fetched.

- **Course Catalog and Cross Listing Policy 100.001** requires every catalog listing to carry "At least three common learning outcomes", and that listing text is to be "stated verbatim in course syllabi".
- **Course Syllabus Policy 100.137 (2025)** says syllabus outcomes must be "consistent with the course learning outcomes listed in the university course catalog."
- The IT help article "Course Catalog vs Term Guide" says the **Banner Browse Course Catalog** "displays course descriptions, learning outcomes, course attributes, and course restrictions."
- That Banner catalog (`banner.esc.edu/StudentRegistrationSsb/ssb/term/termSelection?mode=courseSearch`) cannot be fetched by automated tools because its robots.txt disallows it. The help article also routes users to it through a login at my.sunyempire.edu.
- The public CourseLeaf catalog (catalog.sunyempire.edu) leaves the outcomes field out. This was checked again for ACCT and BUSN, and catalog.esc.edu/courses/nurs was also checked.

```mermaid
flowchart LR
  CIM[Course proposal<br/>curriculum committee] --> BAN[(Banner course catalog<br/>outcomes stored)]
  BAN --> SSB[Banner Browse Course Catalog<br/>shows outcomes<br/>robots-blocked / login]
  BAN --> CL[CourseLeaf public catalog<br/>descriptions only]
  BAN --> EXP[explore.suny.edu<br/>descriptions only]
  BAN --> SYL[Syllabi<br/>outcomes verbatim by policy]
  GE[SUNY GE framework] --> CAT[GE category outcomes<br/>public, verbatim]
```

## Richest sources

1. **SUNY Empire catalog, General Education page.** It gives verbatim outcomes for every SUNY GE (2023+) area and competency and for every SUNY GER (pre-2023) area. Attach them by catalog attribute. Policy 100.149 says "Partial general education designations are not permitted", so a GE-designated course carries its whole category.
2. **Microcredential pages** ("What you'll learn"). They state outcomes with "Students will be able to". These become course-level only when the microcredential is a single course, as with MRKT 4050.
3. **Division of Human Services PLA guides** (`suny-empire.sunyempire.edu/media/academic-affairs/division-human-services/*-PLA.pdf`, about 37 course titles listed on the CFS degree-planning-resources page). Each guide gives a course's level, liberal or non-liberal status and credits, plus the questions the portfolio must answer. They state no outcomes, but they are the closest thing to official iCPL exemplars, one per course.

## Dead ends

- explore.suny.edu course entries: description only, no outcomes field. Some descriptions contain "Students will…" sentences, but those are not catalog outcomes.
- The SUNY Transfer Paths core-course pages, the STEP Core Course Navigator and the STEP catalog detail pages show descriptions only. The Transfer Path FAQ says core courses have faculty-set outcomes, but no public page shows them.
- SUNY Empire transfer path pages and community-college transfer guides (for example Rockland Business Administration) map courses only.
- School and department course pages (health-human-services, child-family-studies, computer-science-tech) and the area-of-study course map PDFs (BME, Social Science) list codes and titles only.
- The RN-to-BSN course pages (residencies.esc.edu, terminalfour) give descriptions only.
- The old CDL catalog (empire2.esc.edu) and the Learning Opportunities Inventory archive (empire1.esc.edu) have pre-2018 descriptions and no outcomes.
- Labor Studies course pages state goals in prose but give no course codes.
- The PLE search (plesearch.sunyempire.edu) gives credit recommendations without outcomes. The library's "learning objectives" guide is about writing outcomes, not a list of them.
- No public faculty syllabi were found for any map course.
- Two pages could not be read because their fetch permission timed out: the iPLA "Guides for Frequently Requested Subjects" page on www.esc.edu and the PLA guide .docx files. The terminalfour mirror of the index page loaded and lists seven guides (Administrative Services, Business Communication, Data Management Tools, Diversity in the Workplace, Leadership, Management, Public Speaking). Their contents are still unverified.

## Recommendation: outcome sourcing order for the tool

1. **Banner course catalog export from the Registrar.** These are the authoritative "common learning outcomes" for each course: one data request covers all 360 courses and stays current each term. Ask for a scheduled export, or for API access to the Banner self-service catalog, keyed by subject, number and term.
2. **CourseLeaf CIM course records** (Registrar or curriculum office). Use these when a course is new or revised and Banner lags behind, and to check that Banner is current.
3. **SUNY GE and GER category outcomes**, already loaded, attached by catalog attribute with `applies: "category"`. Show them with a "category" label, never as the course's own outcomes. Pick the framework from the student's matriculation date.
4. **Program and area-of-study outcomes** (already in curricular-map.json) and certificate or microcredential outcomes. Use them as the frame when a course has none.
5. **Division PLA guides** as evaluator prompts and as an example of how level and liberal status are written up for each course. They are not an outcome source.
6. **Fallback: a department lead uploads the current syllabus.** By policy the catalog outcomes appear verbatim in it, so the tool extracts them and flags them for the lead to confirm. Use this only when sources 1 and 2 have nothing for the course.

Open questions for SUNY Empire:
- Confirm the starred and unstarred GE attribute reading.
- Confirm whether Banner `learning outcomes` are the same text as the CourseLeaf CIM field.
- Ask whether the Banner catalog can be opened to a service account.
