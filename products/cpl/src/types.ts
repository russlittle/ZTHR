/** The data model. Every record is a plain JSON document kept by a Store under a kind and an id. */

export type Role = 'student' | 'mentor' | 'opl' | 'evaluator' | 'committee' | 'registrar' | 'admin' | 'auditor' | 'provost';
export const ROLES: readonly Role[] = ['student', 'mentor', 'opl', 'evaluator', 'committee', 'registrar', 'admin', 'auditor', 'provost'];
export const ROLE_LABELS: Readonly<Record<Role, string>> = {
  student: 'Student',
  mentor: 'Faculty mentor',
  opl: 'Office of Prior Learning',
  evaluator: 'Evaluator',
  committee: 'Faculty committee',
  registrar: 'Registrar',
  admin: 'Administrator',
  auditor: 'Auditor',
  provost: "Provost's office",
};

export interface User {
  id: string;
  email: string;
  name: string;
  roles: Role[];
  /** Evaluators: subject areas they are qualified to assess. */
  disciplines?: string[];
  /** Evaluators: levels they are qualified to teach. */
  levels?: ('introductory' | 'advanced' | 'graduate')[];
  /** Evaluators: open assignments allowed at once. */
  maxLoad?: number;
  /** Evaluators: completed assessor training. */
  trained?: boolean;
  /** Student ids this person may not assess (mentor of, relative, supervisor, prior relationship). */
  conflicts?: string[];
  /** Student record link, when the user is a student. */
  studentId?: string;
  fictional?: boolean;
}

export interface Student {
  id: string;
  userId: string;
  name: string;
  preferredName?: string;
  email: string;
  /** Student information system id (Banner ID). */
  sisId: string;
  phone?: string;
  address?: string;
  employer?: string;
  dateOfBirth?: string;
  programId: string;
  mentorId: string;
  degreeLevel: 'undergraduate' | 'graduate';
  /** Self-reported, optional, used only for fairness reporting in aggregate; never shown to evaluators or models. */
  demographics?: Record<string, string>;
  /** Other words that identify the student (city, family names, nicknames) to remove before review. */
  otherIdentifiers?: string[];
  fictional?: boolean;
}

export interface Outcome {
  id: string;
  text: string;
}

export interface Program {
  id: string;
  name: string;
  degree: string;
  area: string;
  description: string;
  outcomes: Outcome[];
  /** Continuing education programs can take a package across several courses. */
  continuingEducation?: boolean;
  sample?: boolean;
}

export interface Course {
  id: string;
  code: string;
  title: string;
  credits: number;
  level: 'introductory' | 'advanced' | 'graduate';
  discipline: string;
  liberalArts: boolean;
  genEd?: string;
  description: string;
  outcomes: Outcome[];
  programIds: string[];
  sample?: boolean;
}

export interface RubricLevel {
  score: number;
  label: string;
  descriptor: string;
}
export interface RubricCriterion {
  id: string;
  name: string;
  question: string;
  levels: RubricLevel[];
}
export interface Rubric {
  id: string;
  version: string;
  title: string;
  approvedBy: string;
  approvedAt: string;
  curriculumVersion: string;
  min: number;
  max: number;
  /** Mean score that stands for learning at C or better (undergraduate). */
  passMean: number;
  /** Mean score that stands for learning at B or better (graduate). */
  passMeanGraduate: number;
  /** Mean score at or above which advanced level may be justified. */
  advancedMean: number;
  criteria: RubricCriterion[];
}

export type PassageKind = 'learning' | 'experience' | 'context';

export interface Passage {
  id: string;
  /** Paragraph number, from 1. */
  para: number;
  text: string;
}

export interface Redaction {
  kind: string;
  count: number;
}

export interface Essay {
  source: 'typed' | 'upload';
  filename?: string;
  mime?: string;
  /** Exactly as received (text extracted from the file, nothing else changed). */
  text: string;
  sha256: string;
  receivedAt: string;
  /** Problems met while reading the file, shown to the student. */
  warnings?: string[];
}

export interface EvidenceItem {
  id: string;
  name: string;
  mime: string;
  size: number;
  fileKey: string;
  sha256: string;
  description: string;
  /** Extracted text with identifying details removed, for the blind reviewer. */
  redactedText?: string;
  uploadedAt: string;
}

/** One credit request inside a request; a holistic package has several. */
export interface Part {
  id: string;
  courseId?: string;
  /** When no course equivalent is used: the area of learning. */
  area?: string;
  title: string;
  credits: number;
  level: 'introductory' | 'advanced' | 'graduate';
  liberalArts: boolean;
  genEd?: string;
  /** Where it sits in the degree plan (concentration, general learning, elective). */
  placement: string;
  /** Passages of learning that this part claims. A passage belongs to one part at most. */
  passageIds: string[];
}

export type Status =
  | 'draft'
  | 'mentor_review'
  | 'opl_review'
  | 'evaluation'
  | 'committee'
  | 'awarded'
  | 'partly_awarded'
  | 'declined'
  | 'recorded'
  | 'withdrawn';

export const STATUS_LABELS: Readonly<Record<Status, string>> = {
  draft: 'Draft',
  mentor_review: 'With mentor',
  opl_review: 'With the Office of Prior Learning',
  evaluation: 'With evaluator',
  committee: 'With faculty committee',
  awarded: 'Credit awarded',
  partly_awarded: 'Credit partly awarded',
  declined: 'Not awarded',
  recorded: 'Recorded by registrar',
  withdrawn: 'Withdrawn',
};

export interface Step {
  at: string;
  status: Status | string;
  by: string;
  note?: string;
}

export interface Fee {
  amount: number;
  /** The assessment service the fee is for (never per credit). */
  service: string;
  postedAt: string;
  postedBy: string;
  paid: boolean;
}

export interface InterviewNote {
  at: string;
  by: string;
  mode: 'video' | 'phone' | 'in person';
  notes: string;
}

export interface ReportPart {
  partId: string;
  title: string;
  credits: number;
  level: 'introductory' | 'advanced' | 'graduate';
  levelJustification: string;
  liberalArts: boolean | null;
  liberalArtsJustification: string;
  genEd: string;
  elements: string;
  recommend: 'award' | 'do not award' | '';
}

export interface Report {
  id: string;
  requestId: string;
  version: number;
  by: string;
  at: string;
  status: 'draft' | 'submitted';
  methods: string;
  scores: Record<string, number>;
  parts: ReportPart[];
  comments: string;
  /** Whether the evaluator looked at the AI review before scoring. */
  sawAiBeforeScoring: boolean;
  rubricVersion: string;
  curriculumVersion: string;
}

export interface BlindScore {
  at: string;
  by: string;
  scores: Record<string, number>;
  mean: number;
  sawAi: boolean;
}

export interface PartDecision {
  partId: string;
  action: 'approve' | 'change' | 'decline';
  credits: number;
  level: 'introductory' | 'advanced' | 'graduate';
  liberalArts: boolean;
  genEd: string;
  placement: string;
  title: string;
}

export interface Decision {
  id: string;
  requestId: string;
  version: number;
  by: string;
  at: string;
  action: 'approve' | 'change' | 'decline' | 'return';
  reason: string;
  parts: PartDecision[];
  reportVersion: number;
  batchId?: string;
}

export interface Appeal {
  id: string;
  requestId: string;
  at: string;
  by: string;
  grounds: string;
  status: 'filed' | 'upheld' | 'denied';
}

export interface Request {
  id: string;
  /** The code evaluators see in place of the student's name. */
  blindCode: string;
  studentId: string;
  mentorId: string;
  programId: string;
  term: string;
  status: Status;
  createdAt: string;
  updatedAt: string;
  essay?: Essay;
  passages: Passage[];
  redactions: Redaction[];
  /** Courses the student is aiming the learning at (framework, not requirement). */
  targetCourseIds: string[];
  parts: Part[];
  package?: { name: string; programId: string };
  evidence: EvidenceItem[];
  /** Student asked for a review by people only, with no AI. */
  humanOnly: boolean;
  aiDisclosedAt?: string;
  mentorComments?: string;
  oplChecklist?: Record<string, boolean>;
  fee?: Fee;
  evaluatorId?: string;
  assignedAt?: string;
  matchExplanation?: string[];
  blindScore?: BlindScore;
  identityRevealedAt?: string;
  interview?: InterviewNote[];
  aiRunIds: string[];
  aiStatus?: 'not used' | 'queued' | 'running' | 'agreed' | 'split' | 'insufficient' | 'failed' | 'paused';
  reportIds: string[];
  decisionIds: string[];
  appealIds: string[];
  sis?: { status: 'not sent' | 'sending' | 'confirmed' | 'failed'; sendIds: string[] };
  steps: Step[];
  /** Imported from the Lotus Notes PLA Planner. */
  legacy?: { notesUnid: string; importedAt: string; batch: string };
  fictional?: boolean;
}

// ---------------------------------------------------------------- AI review runs

export interface LearningClaim {
  statement: string;
  type: 'knowledge' | 'skill' | 'ability';
  passageIds: string[];
  quote: string;
}

export interface Decomposition {
  passages: { id: string; kind: PassageKind; why: string }[];
  claims: LearningClaim[];
}

export interface Alignment {
  courseId: string;
  outcomeId: string;
  met: 'met' | 'partly' | 'not met';
  passageIds: string[];
  quote: string;
  why: string;
}

export interface ReviewOutput {
  alignments: Alignment[];
  scores: { criterionId: string; score: number; passageIds: string[]; why: string }[];
  recommendation: { credits: number; level: 'introductory' | 'advanced' | 'graduate'; liberalArts: boolean; why: string };
}

export interface CheckProblem {
  rule: string;
  detail: string;
}

export interface SeatCall {
  seat: string;
  panel: 'deconstruct' | 'review';
  provider: string;
  model: string;
  family: string;
  params: Record<string, unknown>;
  attempt: number;
  system: string;
  prompt: string;
  raw: string;
  parsed?: unknown;
  ok: boolean;
  problems: CheckProblem[];
  struck: CheckProblem[];
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  ms: number;
  error?: string;
  fixture: boolean;
}

export interface ReviewRun {
  id: string;
  requestId: string;
  at: string;
  trigger: string;
  configVersion: string;
  rubricId: string;
  rubricVersion: string;
  curriculumVersion: string;
  promptVersion: string;
  deidVersion: string;
  passagesHash: string;
  calls: SeatCall[];
  decomposition?: Decomposition;
  reviews: { seat: string; output: ReviewOutput; mean: number }[];
  agreement: { spread: number; creditSpread: number; allowed: number; allowedCredits: number; rounds: number; agreed: boolean };
  result: 'agreed' | 'split' | 'insufficient' | 'failed';
  consensus?: { mean: number; credits: number; level: string; liberalArts: boolean; scores: Record<string, number> };
  totalCostUsd: number;
  fixture: boolean;
  error?: string;
}

export interface SisSend {
  id: string;
  key: string;
  requestId: string;
  partId: string;
  adapter: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'confirmed' | 'failed';
  attempts: { at: string; ok: boolean; status?: number; detail: string }[];
  confirmation?: string;
  at: string;
}

export interface FileMeta {
  id: string;
  key: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  requestId: string;
  uploadedBy: string;
  at: string;
}
