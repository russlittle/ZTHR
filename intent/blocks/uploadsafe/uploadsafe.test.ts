import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NEXTCLOUD, Unsafe, checkName, checkSize, inspect, screen, sniff } from './index.ts';

test('names a client on another system could not hold, or the server must never keep, are refused with a reason', () => {
  for (const bad of ['.htaccess', '.HTACCESS', 'report.docx.part', 'x.filepart', 'CON', 'con.txt', 'LPT1.log', 'notes.', 'notes ', 'a\u0001b'])
    assert.throws(() => checkName(bad), Unsafe, bad);
  for (const ok of ['report.docx', 'console.log', 'CONTRACT.pdf', 'résumé 2026.pdf', '.hidden', 'a.b.c'])
    assert.doesNotThrow(() => checkName(ok), ok);
});

test('a policy can relax the Windows rules for a server only Unix clients use', () => {
  assert.doesNotThrow(() => checkName('CON', { ...NEXTCLOUD, windowsReserved: false }));
  assert.doesNotThrow(() => checkName('dots.', { ...NEXTCLOUD, windowsTrailing: false }));
});

test('a size limit applies only when one is set', () => {
  assert.doesNotThrow(() => checkSize(10 ** 12));
  assert.throws(() => checkSize(11, { ...NEXTCLOUD, maxBytes: 10 }), Unsafe);
});

test('the first bytes say what a file is, and a disguised program is caught', () => {
  assert.equal(sniff(Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])), 'application/pdf');
  assert.equal(sniff(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50])), 'image/webp');
  assert.equal(sniff(Uint8Array.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70])), 'video/mp4');
  assert.equal(sniff(new TextEncoder().encode('just text')), null);
  const exe = Uint8Array.from([0x4d, 0x5a, 0x90, 0]);
  assert.deepEqual(inspect('invoice.pdf', exe), { actual: 'application/x-msdownload', mismatch: true, executable: true });
  assert.deepEqual(inspect('photo.jpg', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), { actual: 'image/jpeg', mismatch: false, executable: false });
  assert.deepEqual(inspect('budget.xlsx', Uint8Array.from([0x50, 0x4b, 0x03, 0x04])), { actual: 'application/zip', mismatch: false, executable: false });
  assert.equal(inspect('notes.txt', new TextEncoder().encode('hello')).mismatch, false, 'unknown bytes are never a mismatch');
});

test('every refusal says why, naming the name or ending', () => {
  const why = (name: string, p = NEXTCLOUD) => {
    try {
      checkName(name, p);
    } catch (e) {
      return e instanceof Unsafe ? e.why : String(e);
    }
    return null;
  };
  assert.equal(why('.htaccess'), '".htaccess" is a name this server does not keep');
  assert.equal(why('a.part'), 'names ending in ".part" are kept for unfinished uploads');
  assert.equal(why('a/b'), '"a/b" contains a character a file system cannot hold');
  assert.equal(why('NUL.txt'), '"NUL.txt" is a name Windows reserves');
  assert.equal(why('end.'), '"end." ends in a dot or a space, which Windows removes');
});

test('the policy lists decide: any listed name or ending refuses, and the forbidden characters are the ones given', () => {
  const p = { ...NEXTCLOUD, names: ['.htaccess', 'web.config'], endings: ['.part', '.tmp'] };
  assert.throws(() => checkName('web.config', p), Unsafe);
  assert.throws(() => checkName('WEB.CONFIG', p), Unsafe);
  assert.throws(() => checkName('x.TMP', p), Unsafe);
  assert.doesNotThrow(() => checkName('web.config.bak', p));
  for (const bad of ['a/b', 'a\\b', 'a\0b']) assert.throws(() => checkName(bad), Unsafe, bad);
  assert.doesNotThrow(() => checkName('a:b*c', NEXTCLOUD));
  assert.throws(() => checkName('a:b', { ...NEXTCLOUD, characters: ':' }), Unsafe);
  assert.doesNotThrow(() => checkName('a/b', { ...NEXTCLOUD, characters: ':' }));
});

test('Windows reserved names are refused in full and only in full', () => {
  for (const bad of ['CON', 'prn', 'Aux.tar.gz', 'nul', 'COM1', 'com9.txt', 'LPT1', 'lpt9.log']) assert.throws(() => checkName(bad), Unsafe, bad);
  for (const ok of ['icon', 'xcon', 'recon.txt', 'xprn', 'COM0', 'com', 'LPT0', 'lpt', 'COM10', 'conx', 'aux1']) assert.doesNotThrow(() => checkName(ok), ok);
});

test('the size limit is inclusive of the limit itself, and says both numbers', () => {
  const p = { ...NEXTCLOUD, maxBytes: 10 };
  assert.doesNotThrow(() => checkSize(0, p));
  assert.doesNotThrow(() => checkSize(9, p));
  assert.doesNotThrow(() => checkSize(10, p));
  assert.throws(() => checkSize(11, p), { why: '11 bytes is over the limit of 10 for one file' });
  assert.throws(() => checkSize(1, { ...NEXTCLOUD, maxBytes: 0 }), Unsafe);
  assert.doesNotThrow(() => checkSize(0, { ...NEXTCLOUD, maxBytes: 0 }));
});

test('each known type is recognised by its bytes and each honest extension is no mismatch', () => {
  const bytes = (...b: number[]) => Uint8Array.from(b);
  const cases: [string, Uint8Array, string[]][] = [
    ['application/pdf', bytes(0x25, 0x50, 0x44, 0x46, 0x2d), ['pdf']],
    ['image/png', bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), ['png']],
    ['image/jpeg', bytes(0xff, 0xd8, 0xff), ['jpg', 'jpeg', 'jpe', 'jfif']],
    ['image/gif', bytes(0x47, 0x49, 0x46, 0x38), ['gif']],
    ['image/webp', bytes(0x52, 0x49, 0x46, 0x46, 9, 9, 9, 9, 0x57, 0x45, 0x42, 0x50), ['webp']],
    ['application/zip', bytes(0x50, 0x4b, 0x03, 0x04), ['zip', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub', 'jar', 'apk']],
    ['application/gzip', bytes(0x1f, 0x8b), ['gz', 'tgz']],
    ['video/mp4', bytes(0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70), ['mp4', 'm4a', 'm4v', 'mov', 'heic', 'heif', '3gp']],
    ['application/x-msdownload', bytes(0x4d, 0x5a), ['exe', 'dll', 'msi', 'scr', 'sys', 'com']],
    ['application/x-executable', bytes(0x7f, 0x45, 0x4c, 0x46), ['so', 'bin', 'elf', 'o']],
  ];
  for (const [type, head, exts] of cases) {
    assert.equal(sniff(head), type);
    for (const ext of exts) {
      const f = inspect(`file.${ext.toUpperCase()}`, head);
      assert.equal(f.actual, type, ext);
      assert.equal(f.mismatch, false, `${type} called .${ext}`);
    }
    assert.equal(inspect('file.txt', head).mismatch, true, `${type} called .txt`);
  }
});

test('a program is flagged executable whether it is a Windows or a Linux one, and only then', () => {
  const elf = Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
  assert.deepEqual(inspect('tool.so', elf), { actual: 'application/x-executable', mismatch: false, executable: true });
  assert.deepEqual(inspect('holiday.jpg', elf), { actual: 'application/x-executable', mismatch: true, executable: true });
  assert.equal(inspect('a.zip', Uint8Array.from([0x50, 0x4b, 0x03, 0x04])).executable, false);
  assert.equal(inspect('a.txt', new TextEncoder().encode('plain')).executable, false);
});

test('a name with no extension, or only a leading dot, has an empty extension', () => {
  const elf = Uint8Array.from([0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(inspect('program', elf).mismatch, false);
  assert.equal(inspect('.hidden', elf).mismatch, false);
  assert.equal(inspect('program.exe', elf).mismatch, true);
  const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]);
  assert.equal(inspect('pdf', pdf).mismatch, true);
  assert.equal(inspect('.pdf', pdf).mismatch, true);
  assert.equal(inspect('x.pdf', pdf).mismatch, false);
});

test('bytes too short to hold a signature match nothing', () => {
  assert.equal(sniff(new Uint8Array(0)), null);
  assert.equal(sniff(Uint8Array.from([0x25, 0x50])), null);
  assert.equal(sniff(Uint8Array.from([0x52, 0x49, 0x46, 0x46])), null);
  assert.equal(sniff(Uint8Array.from([0x66, 0x74, 0x79, 0x70])), null);
});

test('text with student details is flagged, each kind counted and never quoted', () => {
  const t = 'Student name: Ana Lopez\nStudent ID: A00123456\nSSN 123-45-6789 and 123 45 6789\nDOB: 04/05/1990\nFinal grade: B+\nGPA - 3.5';
  const s = screen(t);
  assert.equal(s.flagged, true);
  assert.deepEqual(s.signs, { ssn: 2, 'student id': 1, 'student name': 1, 'birth date': 1, grade: 2 });
  assert.ok(!JSON.stringify(s).includes('Ana'), 'no value is returned');
});

test('a course document with no student in it is not flagged', () => {
  const syllabus = 'BUSN 3010 Business Ethics, 4 credits. Instructor: Dr. Rivera, rivera@sunyempire.edu, 518-587-2100.\nOutcomes: students will analyse ethical frameworks. Students: read chapter 2. Office hours Tuesday.\nCRN 40213, Fall 2026, zip 12866. Grading: A = 93-100.';
  assert.deepEqual(screen(syllabus), { flagged: false, signs: {} });
  assert.deepEqual(screen(''), { flagged: false, signs: {} });
});

test('each student id form is recognised, and look-alikes are not', () => {
  for (const id of ['A12345678', '@12345678', 'Banner ID 00412345', 'student # 1234567', 'SUNY id: X12345', 'emplid 7654321', 'Student No. 123456', 'student no 123456', 'student id : 123456', 'student  id\t#  @123456', 'student number:A123456']) assert.equal(screen(id).signs['student id'], 1, id);
  for (const no of ['A1234567', 'A123456789', 'XA12345678', 'a12345678b', 'student id 1234', 'x@12345678', 'id 12345678']) assert.equal(screen(no).signs['student id'], undefined, no);
});

test('social security numbers need one separator used twice, and nothing joined on either side', () => {
  for (const ok of ['123-45-6789', '123 45 6789', '(123-45-6789)']) assert.equal(screen(ok).signs.ssn, 1, ok);
  for (const no of ['123-45 6789', '123456789', '1123-45-6789', '123-45-67890', '9-123-45-6789', '123-45-6789-1', '12-345-6789']) assert.equal(screen(no).signs.ssn, undefined, no);
});

test('names are flagged only after a student label and a separator, starting with a capital', () => {
  for (const ok of ['Student: Ana', 'Student’s Name - Bo', "student's full name: Cy", 'Name of the student – Di', 'STUDENT NAME:Fa', 'student  \t name :  Ga', 'Student full  \tname: Ha', 'Student name: Ana Lopez']) assert.equal(screen(ok).signs['student name'], 1, ok);
  for (const no of ['Students: read chapter 2', 'Student: ana', 'Student: AB', 'Student name: ', 'student work: A', 'The student: 4 credits', 'studentname: Ab', 'student fullname: Ab', 'student full: Ab', 'student xname: Ab', 'student full xname: Ab']) assert.equal(screen(no).signs['student name'], undefined, no);
});

test('birth dates and grades need their label and a value', () => {
  for (const ok of ['Date of birth 1/2/90', 'date  of \t birth: 1', 'birthdate: 1990', 'birth  date 2', 'D.O.B. - 3', 'dob:4', 'Birth Date – 5']) assert.equal(screen(ok).signs['birth date'], 1, ok);
  for (const no of ['date of birth unknown', 'dob', 'doberman 3', 'dateof birth 1', 'date ofbirth 1', 'datexof birth 1', 'date ofxbirth 1']) assert.equal(screen(no).signs['birth date'], undefined, no);
  for (const ok of ['Final grade: A', 'final  \t grade:  \t B', 'final grade - C-', 'Grade awarded: 4', 'grade  awarded:4', 'GPA: 3.75', 'gpa – F', 'gpa:D+']) assert.equal(screen(ok).signs.grade, 1, ok);
  for (const no of ['Final grade: E', 'final grade: Al', 'GPA 3.5', 'grade: A', 'final grade: A++', 'GPA: x', 'final grade: B-1', 'finalgrade: A', 'gradeawarded: A', 'finalxgrade: A', 'gradexawarded: A']) assert.equal(screen(no).signs.grade, undefined, no);
  assert.equal(screen('Final grade: A+ then GPA: 3.0 and GPA: 2').signs.grade, 3);
});
