import assert from 'node:assert/strict';
import { test } from 'node:test';
import { read } from '../../../../intent/blocks/textfile/index.ts';
import { missingSections, noticeDocx, recommendationReport, type ReportSections } from './index.ts';

const r: ReportSections = { request: 'CPL-1', title: 'ISM', methods: 'Essay, evidence, interview', source: 'Workplace', elements: ['diagnosis'], credits: 4, creditsWhy: 'Breadth of one course', genEd: '', genEdWhy: '', redundancy: '', qualifications: '', level: 'introductory', levelWhy: '', liberalArts: false, liberalArtsWhy: '', interview: 'Explained layers clearly.', evaluator: 'Dr. A. Kim (sample)', scores: [{ criterion: 'c1', level: 'Shown', passages: '3' }] };

test('the report is a real Word file with every section; it cannot be produced with one missing', () => {
  const doc = recommendationReport(r, new Date(0));
  const back = read(doc);
  assert.equal(back.kind, 'docx');
  assert.match(back.text, /Credit recommendation report/);
  assert.match(back.text, /Explained layers clearly/);
  assert.deepEqual(missingSections({ ...r, level: 'advanced' }), ['justification for advanced level']);
  assert.throws(() => recommendationReport({ ...r, interview: '' }, new Date(0)), /real-time interview/);
});

test('an appeal form leaves room to write', () => {
  assert.match(read(noticeDocx({ kind: 'appeal', request: 'CPL-1', to: 'S', lines: [], body: ['Under the Student Academic Appeals policy.'] }, new Date(0))).text, /Signature and date/);
});
