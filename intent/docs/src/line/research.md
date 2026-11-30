# R&D

> Find out the world the product will live in, outside the model: the standards and law that apply, the bodies that govern it, the people with a stake, what already exists to build on and the best peers, each with its source. Then make the case that the design is fit for purpose, not a copy of something else.

## TL;DR

R&D is the first area in engineering. It takes the read intent once both readings agree, and goes out to the sources: the law and policy the product must meet, the accreditors and regulators who will look at it, the unions and governance bodies whose terms it touches, the platforms and data it should use rather than rebuild, and the peers who already do the job. Every finding is cited with its address, its title and the day it was read, and says what it requires of the product. Those requirements go back onto the schematic as statements supplied by research, for the holder to confirm or change before signing. The brief also makes the fit-for-purpose case: for each choice in the design, why it fits these people and this context, what it adopts from peers and why, and what it does differently on purpose and why. The review grades the brief by rule, as one rater among the others, and the brief goes on to [product engineering](engineering.md) with the signed intent package.

{{diagram:research}}

## Explain it simply

Before a new school shelf is drawn, someone goes and looks. What do the safety rules for school furniture say? What does the school board check when it buys? Has the teachers' union agreed anything about classrooms? Is there a stock shelf the company already makes that would do half the job? And how do the best makers of school shelves do it: what do they get right, and where do their shelves fall short?

They write down where they read each thing and when, because rules change. Whatever a rule requires goes onto the order, so the customer sees it before signing. Then they write why this shelf is right for this school: what it borrows from the best makers and why, and what it does differently and why. A shelf that copies the first one to hand is a clone. A shelf that ignores every other maker has ignored the field.

## Engineer

### The research brief

A brief is one JSON document kept with the intent's workspace as `research.json`, defined in `src/research.ts` with its validator and its Markdown rendering. It has seven parts:

{{table:research-sections}}

Every finding names its source (address, title, publisher, the day it was read) and says, in plain words, what the source says. What it requires of the product is written as requirements: constraints, and measures with their tolerance, optionally marked critical or significant. A peer adds what it does well and where it falls short. A fit-for-purpose choice names what it adopts from findings, what it does differently and why, and traces to the schematic: a requirement, a finding, or the holder's own words. An open question names the findings it comes from; only the holder answers it.

{{diagram:research-erd}}

### From the brief to the schematic

The pipeline reads the brief last, once every answer is in. A requirement the holder has already written, in the same slot and nearly the same words, is carried by their statement and not added twice. Every other requirement becomes a statement supplied by research, with the finding and its source, in the state *assumed*: it is on the schematic for the holder to see and to confirm or change, and it is never their word until they do. The read-back cites the source beside each one. A brief that does not match the schema adds nothing, and the review says why.

### The R&D check

The review the studio runs before signing carries an R&D rater, rule-based like the others. It holds when:

- a valid brief exists, every finding cited;
- it covers the standards and law, the governing bodies, the people with a stake and the existing resources;
- two or more peers are compared, each with what it does well and where it falls short;
- every standard and governing body requires something of the product;
- the fit-for-purpose case adopts from peers and differs from them on purpose;
- every fit-for-purpose claim reaches a balloon on the schematic;
- every source was read within a year of the brief.

An intent with no brief fails every R&D check, and each failing check points to this area.

### Who gathers it

The researcher seat: an agent that reads the read intent (`research_context`) and submits the whole brief (`research_submit`). It may not submit a finding without its source, submit under another family, decide what the product does, or grade its own brief: its requirements reach the schematic as research, it has no tool that answers a question or issues a revision, and R&D's grade comes back computed. A person can add a brief too, with `intent research brief.json --workspace dir`, which checks it against the schema and prints it with R&D's check.

### Briefs on record

{{table:research-briefs}}

## Architect

- **Outside the model, on the record.** What a model remembers about a law or a policy is not evidence; a source read on a named day is. R&D's findings are citations a person can open, and their age is checked, because law, policy and contracts move.
- **Before signing, not after.** R&D sits between the studio and product engineering, but its requirements go back to the studio: the holder signs a schematic that already answers to what applies, rather than finding out in an audit. The signed intent package and the brief then travel together.
- **Fit for purpose is a claim to be traced.** The case for the design is not prose beside it. Each choice names what it adopts and what it rejects, from which peer, and the balloons it reaches; a claim that reaches no balloon fails the check, because it is not part of what is built, signed or tested.
- **Gathers and cites; never decides.** The researcher's limits are held by the API: everything it finds is a proposal to the holder, and its grade is computed by rule.
