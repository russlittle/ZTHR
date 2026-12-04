/**
 * Every screen is titled with the intent it serves, in the holder's own words from the signed intent
 * (intent/factory/walks/cpl/intent.md); a test holds each title to that text. The guided demo walks the same screens
 * in the order a request travels, one titled step at a time.
 *
 * ```mermaid
 * flowchart LR
 *   S[Student: story] --> M[Mentor approves] --> O[Office: check, fee, assign] --> B[Evaluator: blind score]
 *   B --> A[AI review: three families + synthesis] --> I[Interview workspace and report] --> C[Committee decides]
 *   C --> R[Registrar: form or Banner] --> T[Student sees it on the record] --> U[Auditor: explain, FERPA, fairness, reports]
 * ```
 */
import type { Role } from '../parts/custom-assembly-a-fully-working-copy-with-sample/index.ts';

export type View = 'guide' | 'student' | 'mentor' | 'office' | 'lookup' | 'evaluator' | 'committee' | 'registrar' | 'audit' | 'ferpa' | 'fairness' | 'fit' | 'reports' | 'about' | 'training' | 'asbuilt';

/** The intent each screen serves, verbatim from the signed intent. */
export const INTENTS: Readonly<Record<View, readonly string[]>> = {
  guide: ['A fully working copy on our server, with sample programs, sample students and sample essays, for the IT leader to review'],
  student: [
    'give the student a guided place to write the essay against the criteria of the course or program they want the credit to count toward',
    'first the essay comes in, typed or pasted as text, or uploaded as any standard text file (Word, PDF, rich text, Markdown, OpenDocument or plain text), and is shown back exactly as received',
    'students know where their request stands at every step',
  ],
  mentor: ['The mentor reviews and submits it to the Office of Prior Learning'],
  office: ['Office of Prior Learning staff must be able to check a request, post the fee and assign a qualified evaluator from one screen.'],
  lookup: ['auditors and the Office of Prior Learning can search every request, award and decision, open its full history and the audit log behind it, and check that the log is unbroken'],
  evaluator: [
    'The reviewer gets only the knowledge to be assessed: the cleaned essay passages, the evidence with identifying details removed, the decomposition and the target outcomes',
    'All three scores are shown side by side for transparency.',
    'Every point it makes cites the student\'s own passages as the source, and every course it names comes from the curricular map',
    'evaluators must be able to pull up the student they are assigned to after the blind score is recorded, and interview them with the essay, scores, evidence and recommendations on one screen.',
  ],
  committee: ['Give the faculty committee a queue to approve, change or decline, with the reasons kept.'],
  registrar: ['the registrar must receive each award once, with every field Banner needs, and confirms it back.'],
  audit: ['auditors must be able to explain any award from the stored record, without help.'],
  ferpa: ['A FERPA view, for the auditor and the provost\'s office: every disclosure of a student\'s record (who saw it, when, why), every model call with proof that no identifying detail went out (the leak check\'s result for that call), and the model provider agreements on file.'],
  fairness: ['An AI fairness view: the same essay with only its identifying details changed must score the same, checked by plain code on every request and shown'],
  fit: ['A fit for purpose view: why the tool is built this way, from the research brief (the standards it follows, the peers it learned from and where it chose differently), and how well it is doing against its measures.'],
  reports: ['the provost\'s office must be able to run the standard reports and export them.'],
  about: ['End in mind: a better way for students to tell their story, provide evidence of the knowledge they have earned, and be awarded transfer credit so they start a program already part of the way there.'],
  training: ['easy to use for students, faculty and staff with no training beyond a short guide'],
  asbuilt: ['highly transparent, so a student, evaluator, committee member or auditor can see why every number is what it is'],
};

export const VIEW_LABEL: Readonly<Record<View, string>> = {
  guide: 'Guided demo',
  student: 'Student',
  mentor: 'Mentor',
  office: 'Office of Prior Learning',
  lookup: 'Admin lookup',
  evaluator: 'Evaluator workspace',
  committee: 'Faculty committee',
  registrar: 'Registrar',
  audit: 'Audit',
  ferpa: 'FERPA',
  fairness: 'AI fairness',
  fit: 'Fit for purpose',
  reports: 'Reports',
  about: 'About',
  training: 'Training',
  asbuilt: 'As built',
};

/** The role a screen acts as. Views that only read (about, training, as built) act as no one. */
export const VIEW_ROLE: Readonly<Partial<Record<View, Role>>> = {
  student: 'student',
  mentor: 'mentor',
  office: 'opl',
  lookup: 'opl',
  evaluator: 'evaluator',
  committee: 'committee',
  registrar: 'registrar',
  audit: 'auditor',
  ferpa: 'auditor',
  fairness: 'auditor',
  fit: 'auditor',
  reports: 'auditor',
};

export interface DemoStep {
  readonly view: View;
  readonly title: string;
  /** What to do on the screen, in the words of its buttons. */
  readonly does: string;
  /** The action "Do this step for me" takes, or none where the screen only shows. */
  readonly auto?: string;
}

/** The guided path: one new sample request from the student's first word to the auditor's explanation. */
export const DEMO: readonly DemoStep[] = [
  { view: 'student', title: 'A student tells their story in their own words', does: 'Press "Use the sample essay", then "Save my story". See the passages, the courses side by side and the package, then "Send to my mentor".', auto: 'demo.story' },
  { view: 'mentor', title: 'The mentor reviews and submits it to the Office of Prior Learning', does: 'Press "Approve and send to the Office".', auto: 'demo.mentor' },
  { view: 'office', title: 'Check a request, post the fee and assign a qualified evaluator from one screen', does: 'Read the checklist, press "Post the fee", "Record as paid", then "Assign" beside the recommended evaluator. The AI review runs then, hidden from the evaluator.', auto: 'demo.office' },
  { view: 'evaluator', title: 'An evaluator can score before seeing the AI review', does: 'Press "Open the blind view". Read the passages, pick a level for each criterion and the passages it rests on, then "Record my blind score".', auto: 'demo.blind' },
  { view: 'evaluator', title: 'All three AI scores side by side, and a synthesis that cites the passages', does: 'Press "Open the AI review". Compare the three families, then read the synthesis: every point cites passage numbers and courses from the curricular map.', auto: 'demo.ai' },
  { view: 'evaluator', title: 'The interview workspace: essay, scores, evidence and recommendations on one screen', does: 'Press "Open the interview workspace". Record notes, complete the report and press "Send the report to the committee". The person decides.', auto: 'demo.report' },
  { view: 'committee', title: 'The faculty committee approves, changes or declines, with the reasons kept', does: 'Write the reason and press "Approve". Only the committee awards.', auto: 'demo.committee' },
  { view: 'registrar', title: 'The registrar receives each award once and confirms it back', does: 'Download the signed form for the registrar (Banner is off in this copy), then press "Mark keyed into Banner".', auto: 'demo.registrar' },
  { view: 'student', title: 'The student sees where the request stands at every step', does: 'See the five steps done, the award, and the notice that credit may not transfer.' },
  { view: 'audit', title: 'Auditors explain any award from the stored record, without help', does: 'Press "Check the log" and "Explain" beside the request: every step, who, when and why, with the rubric and map versions.', auto: 'demo.audit' },
  { view: 'ferpa', title: 'FERPA: every disclosure and every model call, with its leak check', does: 'Read who saw the record and why, and the proof that no identifying detail went to a model.' },
  { view: 'fairness', title: 'AI fairness: the same essay with only identity changed scores the same', does: 'Read the counterfactual checks, award rates and agreement by group, small groups hidden.' },
  { view: 'fit', title: 'Fit for purpose: why it is built this way, and how it is doing', does: 'Read the research behind each choice and the measures from the intent.' },
  { view: 'reports', title: 'The standard reports, exported', does: 'Download any report as CSV for Excel, or print it to PDF.' },
  { view: 'asbuilt', title: 'As built: the evidence, generated from the records', does: 'Read what the factory built, the tests, the journeys walked and the gaps it logged.' },
];
