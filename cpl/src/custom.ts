/**
 * Which library blocks each part stands on, and, for the code a part holds itself, why: either the one-line reason no
 * block covers it (genuinely CPL), or the block that does cover it and that the part has not been moved onto yet.
 * A test holds this list to the parts on disk and to the blocks each part really imports.
 */
export interface PartRecord {
  readonly blocks: readonly string[];
  /** Genuinely CPL: why no library block covers the part's own code. */
  readonly custom?: string;
  /** A block covers this and the part should be composed from it; until then the part's own code stands in. */
  readonly moveOnto?: readonly string[];
}

export const PARTS: Readonly<Record<string, PartRecord>> = {
  'custom-assembly-a-ferpa-view-for-the-auditor-and': { blocks: ['audit'], custom: 'Reads FERPA disclosures and leak-check proofs out of the audit chain: a CPL-specific view over the audit block.' },
  'custom-assembly-a-final-synthesis-pass-one-more-': { blocks: ['model-panel'], custom: 'The synthesis seat over the two panels, citing passages and the curricular map: model-panel has no synthesis step.' },
  'custom-assembly-a-fit-for-purpose-view-why-the-t': { blocks: [], custom: 'Measures named by the CPL intent (time to award, AI–evaluator agreement) over CPL records.', moveOnto: ['reports'] },
  'custom-assembly-a-fully-working-copy-with-sample': { blocks: ['audit', 'fairness'], custom: 'Composes the parts into one service with sample SUNY Empire data.', moveOnto: ['workflow', 'rbac'] },
  'custom-assembly-a-mapping-layer-lines-up-the-lea': { blocks: [], custom: 'Curricular mapping of passages to course outcomes: no block maps learning to outcomes.' },
  'custom-assembly-a-student-tells-their-story-in-t': { blocks: [], custom: 'The CPL writing prompts and completeness list, in English and Spanish.', moveOnto: ['form-builder', 'drafts'] },
  'custom-assembly-all-three-ai-scores-are-shown-si': { blocks: ['model-panel'], custom: 'The CPL review panel: rubric, claim kinds and sample seats on the model-panel block.' },
  'custom-assembly-an-ai-fairness-view-the-same-ess': { blocks: ['deidentify', 'fairness', 'model-panel'], custom: 'The identity-swap counterfactual on a CPL essay, over the fairness block.' },
  'custom-assembly-an-evaluator-can-score-before-se': { blocks: [], custom: 'The blind-score barrier: identity and the AI review wait for a recorded rubric score.', moveOnto: ['rbac'] },
  'custom-assembly-auditors-must-be-able-to-explain': { blocks: ['audit'], custom: 'Tells an award\'s story in CPL words from the audit chain.' },
  'custom-assembly-evaluators-must-be-able-to-produ': { blocks: ['docx-write', 'sis-connector'], custom: 'The SUNY Empire recommendation report and notices, written with docx-write.' },
  'custom-assembly-evaluators-must-be-able-to-pull-': { blocks: [], custom: 'The interview workspace and gap questions from the curricular mapping.', moveOnto: ['rbac'] },
  'custom-assembly-every-recommendation-ai-and-huma': { blocks: ['text-diff'], custom: 'Append-only recommendation versions with rubric and map versions.', moveOnto: ['content-versions'] },
  'custom-assembly-follows-suny-policy-2023-8-cael-': { blocks: [], custom: 'SUNY Policy 2023-8 and SUNY Empire advanced-standing limits: CPL policy, no block holds it.' },
  'custom-assembly-learning-can-be-put-together-as-': { blocks: [], custom: 'Holistic package across courses that never credits a passage twice: CPL-specific.' },
  'custom-assembly-office-of-prior-learning-staff-m': { blocks: [], custom: 'Completeness check and fee for the Office.', moveOnto: ['assignment-rules'] },
  'custom-assembly-only-the-faculty-committee-award': { blocks: [], custom: 'The award record with SUNY source and method, made only from a committee decision.', moveOnto: ['workflow'] },
  'custom-assembly-the-audit-log-cannot-be-edited-o': { blocks: ['audit'], custom: 'A browser-storage adapter for the audit block.' },
  'custom-assembly-the-curricular-map-is-the-source': { blocks: [], custom: 'The SUNY Empire curricular map and rubrics built from course outcomes: CPL data model.' },
  'custom-assembly-the-essay-as-received-is-kept-un': { blocks: ['textfile'], custom: 'Keeps the essay exactly as received, read by textfile.' },
  'custom-assembly-the-essay-is-shown-decomposed-pa': { blocks: ['deidentify'], custom: 'Learning versus experience decomposition: no block tells learning from experience.' },
  'custom-assembly-the-faculty-committee-approves-c': { blocks: [], custom: 'The committee queue and approve/change/decline with reasons.', moveOnto: ['workflow'] },
  'custom-assembly-the-provost-s-office-must-be-abl': { blocks: ['fairness', 'tabular'], custom: 'The SUNY CPL inventory and provost reports.', moveOnto: ['reports'] },
  'custom-assembly-the-registrar-must-receive-each-': { blocks: ['sis-connector'], custom: 'Maps a CPL award to the sis-connector record and registrar form.' },
  'custom-assembly-the-student-can-see-where-the-re': { blocks: [], custom: 'The five CPL steps in the student\'s words.', moveOnto: ['workflow'] },
};

/** The browser surface's own blocks: what src/web composes beside the parts. */
export const WEB_BLOCKS: readonly string[] = ['uploadsafe', 'accessibility-checks'];
