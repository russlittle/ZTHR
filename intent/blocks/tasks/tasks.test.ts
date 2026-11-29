import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TaskError, Tasks, rankBetween } from './index.ts';

const H = 3_600_000;
const D = 24 * H;
function mk(start = Date.UTC(2026, 0, 5, 12, 0)) {
  let t = start;
  const s = new Tasks({ now: () => t });
  return { s, at: (ms: number) => void (t = ms), now: () => t };
}

test('a task is created with trimmed, normalised fields and recorded in the log', () => {
  const { s } = mk();
  const t = s.create({ title: '  Write the report  ', labels: ['Q1 Plan', 'q1  plan', 'Urgent'], assignees: ['ana', 'ana', 'bo'], priority: 'high', checklist: ['draft', 'review'] }, 'ana');
  assert.equal(t.title, 'Write the report');
  assert.deepEqual(t.labels, ['q1-plan', 'urgent']);
  assert.deepEqual(t.assignees, ['ana', 'bo']);
  assert.deepEqual(t.checklist.map((c) => c.id), ['c1', 'c2']);
  assert.equal(t.status, 'todo');
  assert.deepEqual(s.log.map((l) => l.what), ['created']);
  assert.throws(() => s.create({ title: '   ' }, 'x'), /1 to 500/);
  assert.throws(() => s.create({ title: 'x', priority: 'huge' as 'low' }, 'x'), /priority must be one of/);
  assert.throws(() => s.create({ title: 'x', start: 10, due: 5 }, 'x'), /start is after the due/);
  assert.throws(() => s.create({ title: 'x', reminders: [-1] }, 'x'), /reminder is 0 to 366 days/);
  assert.throws(() => s.create({ title: 'x', recurrence: { rule: 'FREQ=DAILY', tz: 'UTC', mode: 'fixed' } }, 'x'), /needs a due date/);
  assert.throws(() => s.create({ title: 'x', due: 1, recurrence: { rule: 'FREQ=SECONDLY', tz: 'UTC', mode: 'fixed' } }, 'x'), /recurrence is not valid/);
  assert.throws(() => s.create({ title: 'x', due: 1, recurrence: { rule: 'FREQ=DAILY', tz: 'Not/AZone', mode: 'fixed' } }, 'x'), /recurrence is not valid/);
});

test('status follows the workflow: allowed actions go through, others say why not', () => {
  const { s } = mk();
  const t = s.create({ title: 'A' }, 'u');
  assert.deepEqual(s.actions(t.id).map((a) => a.action).sort(), ['cancel', 'complete', 'start']);
  s.start(t.id, 'u');
  assert.equal(t.status, 'doing');
  assert.throws(() => s.start(t.id, 'u'), /start is not possible from doing/);
  s.pause(t.id, 'u');
  s.complete(t.id, 'u');
  assert.equal(t.status, 'done');
  assert.equal(typeof t.completedAt, 'number');
  assert.throws(() => s.cancel(t.id, 'u'), /cancel is not possible from done/);
  s.reopen(t.id, 'u');
  assert.equal(t.status, 'todo');
  assert.equal(t.completedAt, undefined);
  s.cancel(t.id, 'u');
  assert.equal(t.status, 'cancelled');
  s.reopen(t.id, 'u');
  assert.deepEqual(s.log.map((l) => l.what).slice(-5), ['paused', 'completed', 'reopened', 'cancelled', 'reopened']);
});

test('a parent cannot be completed while subtasks are open, unless they complete with it', () => {
  const { s } = mk();
  const p = s.create({ title: 'parent' }, 'u');
  const c1 = s.create({ title: 'c1', parent: p.id }, 'u');
  const c2 = s.create({ title: 'c2', parent: p.id }, 'u');
  const g = s.create({ title: 'grandchild', parent: c1.id }, 'u');
  assert.throws(() => s.complete(p.id, 'u'), /3 subtask\(s\) are still open/);
  assert.deepEqual(s.actions(p.id).find((a) => a.action === 'complete'), { action: 'complete', ok: false, why: '3 subtask(s) are still open' });
  s.complete(g.id, 'u');
  s.complete(c1.id, 'u');
  s.cancel(c2.id, 'u');
  assert.equal(s.complete(p.id, 'u').task.status, 'done', 'cancelled subtasks do not block');
  const p2 = s.create({ title: 'p2' }, 'u');
  const k = s.create({ title: 'k', parent: p2.id }, 'u');
  s.complete(p2.id, 'u', { withSubtasks: true });
  assert.equal(k.status, 'done');
});

test('subtasks: depth limit, loops refused, moves keep sibling order by rank', () => {
  const s = new Tasks({ maxDepth: 3 });
  const a = s.create({ title: 'a' }, 'u');
  const b = s.create({ title: 'b', parent: a.id }, 'u');
  const c = s.create({ title: 'c', parent: b.id }, 'u');
  assert.throws(() => s.create({ title: 'd', parent: c.id }, 'u'), /at most 3 levels/);
  assert.throws(() => s.move(a.id, c.id, undefined, 'u'), /under itself/);
  assert.throws(() => s.move(a.id, a.id, undefined, 'u'), /under itself/);
  const t = [1, 2, 3, 4].map((i) => s.create({ title: `t${i}` }, 'u'));
  assert.deepEqual(s.children(undefined).filter((x) => x.title.startsWith('t')).map((x) => x.title), ['t1', 't2', 't3', 't4']);
  s.move(t[3]!.id, undefined, t[1]!.id, 'u');
  assert.deepEqual(s.children(undefined).filter((x) => x.title.startsWith('t')).map((x) => x.title), ['t1', 't4', 't2', 't3']);
  s.move(t[0]!.id, undefined, undefined, 'u');
  assert.deepEqual(s.children(undefined).filter((x) => x.title.startsWith('t')).map((x) => x.title), ['t4', 't2', 't3', 't1']);
  assert.throws(() => s.move(t[0]!.id, undefined, 'nope', 'u'), /not under that parent/);
  const x = s.create({ title: 'x' }, 'u');
  assert.throws(() => s.move(a.id, x.id, undefined, 'u'), /at most 3 levels/, 'moving a deep subtree under another task counts its height');
});

test('rankBetween always finds a rank strictly between, and survives repeated insertion at one spot', () => {
  assert.ok(rankBetween(undefined, undefined) > '');
  const lo = rankBetween(undefined, undefined);
  const hi = rankBetween(lo, undefined);
  assert.ok(lo < hi);
  let a = lo;
  const b = hi;
  for (let i = 0; i < 200; i++) {
    const m = rankBetween(a, b);
    assert.ok(a < m && m < b, `${a} < ${m} < ${b}`);
    a = m;
  }
  assert.ok(rankBetween(undefined, lo) < lo);
  assert.throws(() => rankBetween('b', 'a'), /a < b/);
});

test('assignees, labels and checklist items have limits and toggles', () => {
  const { s } = mk();
  const t = s.create({ title: 'A' }, 'u');
  s.assign(t.id, 'ana', 'u');
  s.assign(t.id, 'ana', 'u');
  s.assign(t.id, 'bo', 'u');
  assert.deepEqual(t.assignees, ['ana', 'bo']);
  s.unassign(t.id, 'ana', 'u');
  s.unassign(t.id, 'nobody', 'u');
  assert.deepEqual(t.assignees, ['bo']);
  const small = new Tasks({ maxAssignees: 2, maxLabels: 1, maxChecklist: 1 });
  const u = small.create({ title: 'x' }, 'u');
  small.assign(u.id, 'a', 'u');
  small.assign(u.id, 'b', 'u');
  assert.throws(() => small.assign(u.id, 'c', 'u'), /at most 2 assignees/);
  small.label(u.id, 'One', true, 'u');
  assert.throws(() => small.label(u.id, 'two', true, 'u'), /at most 1 labels/);
  small.label(u.id, 'one', false, 'u');
  assert.deepEqual(u.labels, []);
  const item = small.addChecklist(u.id, ' step ', 'u');
  assert.equal(item.text, 'step');
  assert.throws(() => small.addChecklist(u.id, 'more', 'u'), /at most 1 checklist/);
  assert.equal(small.tick(u.id, item.id, true, 'u').done, true);
  assert.throws(() => small.tick(u.id, 'zz', true, 'u'), /no checklist item zz/);
});

test('progress rolls up through subtasks and checklists and ignores cancelled work', () => {
  const { s } = mk();
  const p = s.create({ title: 'p' }, 'u');
  const a = s.create({ title: 'a', parent: p.id }, 'u');
  const b = s.create({ title: 'b', parent: p.id, checklist: ['x', 'y'] }, 'u');
  const c = s.create({ title: 'c', parent: p.id }, 'u');
  assert.deepEqual(s.progress(p.id), { done: 0, total: 4, percent: 0 }, 'a, c and two checklist items');
  s.complete(a.id, 'u');
  s.tick(b.id, 'c1', true, 'u');
  assert.deepEqual(s.progress(p.id), { done: 2, total: 4, percent: 50 });
  s.cancel(c.id, 'u');
  assert.deepEqual(s.progress(p.id), { done: 2, total: 3, percent: 67 });
  s.complete(b.id, 'u');
  assert.deepEqual(s.progress(p.id), { done: 3, total: 3, percent: 100 }, 'a completed task counts its checklist done');
});

test('completing a fixed recurring task creates the next one on schedule, keeping its fields', () => {
  const due = Date.UTC(2026, 0, 5, 14, 0); // Monday 9:00 New York
  const { s, at } = mk(due - H);
  const t = s.create({ title: 'Weekly review', labels: ['ops'], assignees: ['ana'], priority: 'medium', due, reminders: [D, H], checklist: ['notes'], recurrence: { rule: 'FREQ=WEEKLY;BYDAY=MO,TH', tz: 'America/New_York', mode: 'fixed' } }, 'u');
  const r = s.complete(t.id, 'u');
  assert.equal(r.next!.due, Date.UTC(2026, 0, 8, 14, 0), 'Thursday 9:00');
  assert.deepEqual([r.next!.title, r.next!.labels, r.next!.assignees, r.next!.priority, r.next!.reminders], ['Weekly review', ['ops'], ['ana'], 'medium', [D, H]]);
  assert.deepEqual(r.next!.checklist.map((c) => [c.text, c.done]), [['notes', false]]);
  assert.equal(r.next!.previous, t.id);
  assert.equal(r.next!.seriesIndex, 1);
  assert.equal(r.next!.status, 'todo');
  at(Date.UTC(2026, 0, 8, 14, 0));
  assert.equal(s.complete(r.next!.id, 'u').next!.due, Date.UTC(2026, 0, 12, 14, 0));
});

test('a recurring task stays at its local time across a daylight-saving change', () => {
  const due = Date.UTC(2026, 2, 6, 14, 0); // Fri 9:00 EST, two days before the clocks go forward
  const { s, at } = mk(due);
  const t = s.create({ title: 'Standup', due, recurrence: { rule: 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', tz: 'America/New_York', mode: 'fixed' } }, 'u');
  at(due);
  const n = s.complete(t.id, 'u').next!;
  assert.equal(n.due, Date.UTC(2026, 2, 9, 13, 0), 'Monday 9:00 EDT is 13:00 UTC');
});

test('completing late skips occurrences already past, so no backlog is created', () => {
  const due = Date.UTC(2026, 0, 5, 12, 0);
  const { s, at } = mk(due);
  const t = s.create({ title: 'Daily', due, recurrence: { rule: 'FREQ=DAILY', tz: 'UTC', mode: 'fixed' } }, 'u');
  at(due + 10 * D + 3 * H);
  assert.equal(s.complete(t.id, 'u').next!.due, due + 11 * D);
});

test('after-completion recurrence counts from when the task was done', () => {
  const due = Date.UTC(2026, 0, 5, 12, 0);
  const { s, at } = mk(due);
  const t = s.create({ title: 'Water plants', due, recurrence: { rule: 'FREQ=DAILY;INTERVAL=3', tz: 'UTC', mode: 'afterCompletion' } }, 'u');
  at(due + 2 * D + 5 * H);
  const next = s.complete(t.id, 'u').next!;
  assert.equal(next.due, due + 2 * D + 5 * H + 3 * D, 'three days after it was done');
});

test('an ended recurrence creates nothing; non-recurring tasks create nothing', () => {
  const due = Date.UTC(2026, 0, 5, 12, 0);
  const { s, at } = mk(due);
  const t = s.create({ title: 'Twice', due, recurrence: { rule: 'FREQ=DAILY;COUNT=2', tz: 'UTC', mode: 'fixed' } }, 'u');
  const first = s.complete(t.id, 'u').next!;
  assert.equal(first.due, due + D);
  at(due + D);
  assert.equal(s.complete(first.id, 'u').next, undefined, 'COUNT=2 is used up');
  assert.equal(s.complete(s.create({ title: 'once', due }, 'u').id, 'u').next, undefined);
  const u = s.create({ title: 'bounded', due, recurrence: { rule: 'FREQ=DAILY;UNTIL=20260106T120000Z', tz: 'UTC', mode: 'fixed' } }, 'u');
  at(due);
  const n = s.complete(u.id, 'u').next!;
  assert.equal(s.complete(n.id, 'u').next, undefined);
});

test('reminders fire once per due date, only for open tasks, and again for the next occurrence', () => {
  const due = Date.UTC(2026, 0, 10, 12, 0);
  const { s, at } = mk(due - 3 * D);
  const t = s.create({ title: 'Pay rent', due, assignees: ['ana'], reminders: [2 * D, H], recurrence: { rule: 'FREQ=MONTHLY', tz: 'UTC', mode: 'fixed' } }, 'u');
  assert.deepEqual(s.dueReminders(), []);
  at(due - 2 * D);
  const r = s.dueReminders();
  assert.deepEqual(r.map((x) => [x.task, x.at, x.assignees]), [[t.id, due - 2 * D, ['ana']]]);
  assert.deepEqual(s.dueReminders(), [], 'once only');
  at(due - H + 1);
  assert.equal(s.dueReminders().length, 1);
  s.complete(t.id, 'u');
  at(Date.UTC(2026, 1, 8, 12, 0));
  const next = s.list({ status: ['todo'] })[0]!;
  assert.equal(next.due, Date.UTC(2026, 1, 10, 12, 0));
  assert.equal(s.dueReminders().length, 1, 'the new due date has its own reminders');
  const done = s.create({ title: 'done already', due, reminders: [0] }, 'u');
  s.complete(done.id, 'u');
  assert.deepEqual(s.dueReminders(due + D).filter((x) => x.task === done.id), []);
  const peek = s.create({ title: 'peek', due, reminders: [0] }, 'u');
  assert.equal(s.dueReminders(due + D, { mark: false }).filter((x) => x.task === peek.id).length, 1);
  assert.equal(s.dueReminders(due + D).filter((x) => x.task === peek.id).length, 1, 'peeking did not mark it sent');
  assert.equal(s.dueReminders(due + D).filter((x) => x.task === peek.id).length, 0);
});

test('list filters by status, assignee, label, priority, due, overdue, parent and text, highest priority first', () => {
  const { s, now } = mk();
  const a = s.create({ title: 'Fix login bug', priority: 'urgent', assignees: ['ana'], labels: ['bug'], due: now() + D }, 'u');
  const b = s.create({ title: 'Write docs', priority: 'low', assignees: ['bo'], labels: ['docs'], due: now() - D }, 'u');
  const c = s.create({ title: 'Login page copy', priority: 'low', parent: a.id, notes: 'check the BUG list' }, 'u');
  s.complete(c.id, 'u');
  assert.deepEqual(s.list().map((t) => t.id), [a.id, b.id, c.id]);
  assert.deepEqual(s.list({ assignee: 'bo' }).map((t) => t.id), [b.id]);
  assert.deepEqual(s.list({ label: 'BUG' }).map((t) => t.id), [a.id]);
  assert.deepEqual(s.list({ overdueAt: now() }).map((t) => t.id), [b.id]);
  assert.deepEqual(s.list({ status: ['done'] }).map((t) => t.id), [c.id]);
  assert.deepEqual(s.list({ parent: a.id }).map((t) => t.id), [c.id]);
  assert.deepEqual(s.list({ parent: null }).map((t) => t.id), [a.id, b.id]);
  assert.deepEqual(s.list({ text: 'bug' }).map((t) => t.id), [a.id, c.id], 'matches title or notes, any case');
  assert.deepEqual(s.list({ priority: 'low', dueBefore: now() }).map((t) => t.id), [b.id]);
});

test('delete removes the whole subtree; updates validate and record what changed', () => {
  const { s } = mk(1_000_000);
  const p = s.create({ title: 'p' }, 'u');
  s.create({ title: 'c', parent: p.id }, 'u');
  const u = s.update(p.id, { title: ' renamed ', notes: 'n', due: 5_000_000 }, 'ana');
  assert.equal(u.title, 'renamed');
  assert.equal(s.log.at(-1)!.what, 'changed title, notes, due');
  assert.throws(() => s.update(p.id, { start: 9_000_000 }, 'ana'), /start is after the due/);
  assert.equal(s.update(p.id, { due: undefined, start: 3 }, 'ana').due, undefined, 'a date can be cleared');
  assert.equal(s.delete(p.id, 'ana'), 2);
  assert.equal(s.list().length, 0);
  assert.throws(() => s.get('nope') ?? s.start('nope', 'u'), TaskError);
});

const nyRule = (rule: string) => ({ rule, tz: 'America/New_York', mode: 'fixed' as const });
const seqIds = (...ids: string[]) => {
  let i = 0;
  return () => ids[i++]!;
};

test('ids default to t1, t2, ...; get and errors name the task', () => {
  const s = new Tasks();
  const a = s.create({ title: 'a' }, 'u');
  assert.deepEqual([a.id, s.create({ title: 'b' }, 'u').id], ['t1', 't2']);
  assert.equal(s.get('t1'), a);
  assert.equal(s.get('zz'), undefined);
  assert.throws(() => s.start('zz', 'u'), /no task zz/);
  assert.throws(() => s.update('zz', {}, 'u'), /no task zz/);
});

test('workflow: complete and cancel work from doing, and a doing subtask blocks completion', () => {
  const { s } = mk();
  const p = s.create({ title: 'p' }, 'u');
  const c = s.create({ title: 'c', parent: p.id }, 'u');
  s.start(p.id, 'u');
  assert.deepEqual(s.actions(p.id).map((a) => [a.action, a.ok]).sort(), [['cancel', true], ['complete', false], ['pause', true]]);
  s.start(c.id, 'u');
  assert.throws(() => s.complete(p.id, 'u'), /1 subtask\(s\) are still open/);
  assert.equal(s.actions(p.id).find((a) => a.action === 'complete')!.why, '1 subtask(s) are still open');
  s.complete(c.id, 'u');
  assert.equal(s.actions(p.id).find((a) => a.action === 'complete')!.ok, true);
  assert.equal(s.complete(p.id, 'u').task.status, 'done', 'complete from doing');
  const q = s.create({ title: 'q' }, 'u');
  s.start(q.id, 'u');
  assert.equal(s.cancel(q.id, 'u').status, 'cancelled', 'cancel from doing');
  assert.equal(s.log.some((l) => l.what === 'started' && l.task === q.id), true);
});

test('open subtasks are counted by what is open, not by how many descendants there are', () => {
  const { s } = mk();
  const p = s.create({ title: 'p' }, 'u');
  const done = s.create({ title: 'd', parent: p.id }, 'u');
  const open = s.create({ title: 'o', parent: p.id }, 'u');
  const g = s.create({ title: 'g', parent: open.id }, 'u');
  s.complete(done.id, 'u');
  s.start(g.id, 'u');
  assert.equal(s.actions(p.id).find((a) => a.action === 'complete')!.why, '2 subtask(s) are still open');
  assert.throws(() => s.complete(p.id, 'u'), /2 subtask\(s\) are still open/);
});

test('completing with subtasks works from the bottom up, takes todo and doing ones, and leaves done and cancelled alone', () => {
  const { s, at } = mk(1000);
  const p = s.create({ title: 'p' }, 'u');
  const c = s.create({ title: 'c', parent: p.id }, 'u');
  const g = s.create({ title: 'g', parent: c.id }, 'u');
  const k = s.create({ title: 'k', parent: p.id }, 'u');
  const x = s.create({ title: 'x', parent: p.id }, 'u');
  const y = s.create({ title: 'y', parent: p.id }, 'u');
  s.start(k.id, 'u');
  s.cancel(x.id, 'u');
  at(2000);
  s.complete(y.id, 'u');
  at(3000);
  s.complete(p.id, 'u', { withSubtasks: true });
  assert.deepEqual([p, c, g, k].map((t) => t.status), ['done', 'done', 'done', 'done']);
  assert.equal(x.status, 'cancelled');
  assert.equal(y.completedAt, 2000, 'an already-done subtask keeps its completion time');
  assert.equal(g.completedAt, 3000);
  assert.equal(x.completedAt, undefined);
  assert.equal(s.log.filter((l) => l.what === 'completed with its parent').length, 3);
  assert.equal(s.log.at(-1)!.what, 'completed');
});

test('DEFECT: completing with subtasks a task that cannot be completed changes nothing', () => {
  const { s } = mk();
  const p = s.create({ title: 'p' }, 'u');
  const c = s.create({ title: 'c', parent: p.id }, 'u');
  s.cancel(p.id, 'u');
  assert.throws(() => s.complete(p.id, 'u', { withSubtasks: true }), /complete is not possible from cancelled/);
  assert.equal(c.status, 'todo', 'the subtask was not completed behind the refusal');
  assert.equal(c.completedAt, undefined);
  s.complete(c.id, 'u');
  s.reopen(p.id, 'u');
  s.complete(p.id, 'u');
  assert.throws(() => s.complete(p.id, 'u'), /not possible from done/);
});

test('DEFECT: a recurring task that cannot make its next one is not left half completed', () => {
  const due = Date.UTC(2026, 0, 5, 12, 0);
  const s = new Tasks({ now: () => due, maxChildren: 2 });
  const p = s.create({ title: 'p' }, 'u');
  const a = s.create({ title: 'a', parent: p.id, due, recurrence: { rule: 'FREQ=DAILY', tz: 'UTC', mode: 'fixed' } }, 'u');
  s.create({ title: 'b', parent: p.id }, 'u');
  assert.throws(() => s.complete(a.id, 'u'), /at most 2 subtasks/);
  assert.equal(a.status, 'todo');
  assert.equal(a.completedAt, undefined);
  const t = new Tasks({ now: () => due, maxTasks: 1 });
  const one = t.create({ title: 'one', due, recurrence: { rule: 'FREQ=DAILY', tz: 'UTC', mode: 'fixed' } }, 'u');
  assert.throws(() => t.complete(one.id, 'u'), /too many tasks/);
  assert.equal(one.status, 'todo');
  const ended = new Tasks({ now: () => due, maxTasks: 1 });
  const last = ended.create({ title: 'last', due, recurrence: { rule: 'FREQ=DAILY;COUNT=1', tz: 'UTC', mode: 'fixed' } }, 'u');
  assert.equal(ended.complete(last.id, 'u').next, undefined, 'a rule that has ended needs no room');
  assert.equal(last.status, 'done');
});

test('limits: tasks, subtasks, checklist, assignees, labels and reminders stop at their maximum and say so', () => {
  const s = new Tasks({ maxTasks: 50, maxChildren: 2, maxChecklist: 2, maxAssignees: 2, maxLabels: 2 });
  const p = s.create({ title: 'p', checklist: ['a', 'b'], assignees: ['x', 'y', 'x'], labels: ['L1', 'l1', 'l2'] }, 'u');
  assert.throws(() => s.create({ title: 'q', checklist: ['a', 'b', 'c'] }, 'u'), /at most 2 checklist items/);
  assert.throws(() => s.create({ title: 'q', assignees: ['x', 'y', 'z'] }, 'u'), /at most 2 assignees/);
  assert.throws(() => s.create({ title: 'q', labels: ['a', 'b', 'c'] }, 'u'), /at most 2 labels/);
  s.create({ title: 'c1', parent: p.id }, 'u');
  s.create({ title: 'c2', parent: p.id }, 'u');
  assert.throws(() => s.create({ title: 'c3', parent: p.id }, 'u'), /a task has at most 2 subtasks/);
  const t = new Tasks({ maxTasks: 2 });
  t.create({ title: 'a' }, 'u');
  t.create({ title: 'b' }, 'u');
  assert.throws(() => t.create({ title: 'c' }, 'u'), /too many tasks/);
});

test('by default a task takes up to 500 subtasks', () => {
  const s = new Tasks();
  const p = s.create({ title: 'p' }, 'u');
  for (let i = 0; i < 500; i++) s.create({ title: `c${i}`, parent: p.id }, 'u');
  assert.throws(() => s.create({ title: 'one more', parent: p.id }, 'u'), /at most 500 subtasks/);
});

test('a task tree is refused past 1000 levels even when the depth limit is higher', () => {
  const s = new Tasks({ maxDepth: 5000 });
  let parent: string | undefined;
  let made = 0;
  assert.throws(() => {
    for (;;) {
      parent = s.create({ title: 'n', ...(parent ? { parent } : {}) }, 'u').id;
      made++;
    }
  }, /task tree is damaged/);
  assert.equal(made, 1001);
});

test('field limits are inclusive at the edge and every message names its limit', () => {
  const { s } = mk();
  assert.equal(s.create({ title: 'x'.repeat(500) }, 'u').title.length, 500);
  assert.throws(() => s.create({ title: 'x'.repeat(501) }, 'u'), /1 to 500/);
  assert.equal(s.create({ title: 'l', labels: ['x'.repeat(50)] }, 'u').labels[0]!.length, 50);
  assert.throws(() => s.create({ title: 'l', labels: ['x'.repeat(51)] }, 'u'), /a label is 1 to 50 characters/);
  assert.throws(() => s.create({ title: 'l', labels: ['  '] }, 'u'), /a label is 1 to 50 characters/);
  assert.throws(() => s.create({ title: 'x', priority: 'huge' as 'low' }, 'x'), /none, low, medium, high, urgent/);
  assert.deepEqual(s.create({ title: 'r', reminders: [0, 366 * D] }, 'u').reminders, [366 * D, 0]);
  assert.throws(() => s.create({ title: 'r', reminders: [366 * D + 1] }, 'u'), /0 to 366 days/);
  assert.throws(() => s.create({ title: 'r', reminders: [NaN] }, 'u'), /0 to 366 days/);
  assert.equal(s.create({ title: 'same', start: 5, due: 5 }, 'u').start, 5, 'start may equal due');
  assert.equal(s.create({ title: 'before', start: 4, due: 5 }, 'u').due, 5);
  assert.equal(s.create({ title: 'start only', start: 100 }, 'u').due, undefined);
  assert.equal(s.create({ title: 'due only', due: 100 }, 'u').start, undefined);
  assert.deepEqual(s.create({ title: 'trim', labels: [' Spaced Out '] }, 'u').labels, ['spaced-out']);
  assert.deepEqual(s.create({ title: 'none' }, 'u').reminders, []);
});

test('DEFECT: a due or start date that is not a real time is refused, so nothing downstream computes with NaN', () => {
  const { s } = mk();
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(() => s.create({ title: 'x', due: bad }, 'u'), /time in milliseconds/);
    assert.throws(() => s.create({ title: 'x', start: bad }, 'u'), /time in milliseconds/);
  }
  const t = s.create({ title: 'ok', due: 100 }, 'u');
  assert.throws(() => s.update(t.id, { due: NaN }, 'u'), /time in milliseconds/);
  assert.throws(() => s.update(t.id, { start: NaN }, 'u'), /time in milliseconds/);
  assert.equal(t.due, 100);
});

test('DEFECT: an assignee or checklist item that is blank or too long is refused at create, as it is by assign and addChecklist', () => {
  const { s } = mk();
  assert.throws(() => s.create({ title: 'x', assignees: ['ana', '  '] }, 'u'), /assignee is a name/);
  assert.throws(() => s.create({ title: 'x', checklist: ['ok', ' '] }, 'u'), /checklist item is 1 to 500/);
  assert.throws(() => s.create({ title: 'x', checklist: ['y'.repeat(501)] }, 'u'), /checklist item is 1 to 500/);
  assert.equal(s.create({ title: 'x', checklist: ['y'.repeat(500)] }, 'u').checklist.length, 1);
  assert.deepEqual(s.create({ title: 'x', checklist: ['  trimmed '] }, 'u').checklist.map((c) => c.text), ['trimmed']);
});

test('DEFECT: reminders per task are capped (20 by default, or maxReminders), on create and on update', () => {
  const { s } = mk();
  const small = new Tasks({ maxReminders: 2 });
  const q = small.create({ title: 'q', reminders: [1, 2, 2] }, 'u');
  assert.throws(() => small.create({ title: 'q', reminders: [1, 2, 3] }, 'u'), /at most 2 reminders/);
  assert.throws(() => small.update(q.id, { reminders: [1, 2, 3] }, 'u'), /at most 2 reminders/);
  const ok = Array.from({ length: 20 }, (_, i) => i);
  assert.equal(s.create({ title: 'x', reminders: ok }, 'u').reminders.length, 20);
  assert.throws(() => s.create({ title: 'x', reminders: [...ok, 20] }, 'u'), /at most 20 reminders/);
});

test('DEFECT: the log keeps the latest entries instead of growing without end', () => {
  const s = new Tasks({ maxLog: 20, maxAssignees: 1000 });
  const t = s.create({ title: 'x' }, 'u');
  for (let i = 0; i < 500; i++) s.assign(t.id, `p${i}`, 'u');
  assert.ok(s.log.length >= 20 && s.log.length < 40, `${s.log.length} entries`);
  assert.equal(s.log.at(-1)!.what, 'assigned p499');
  const small = new Tasks({ maxLog: 1 });
  const u = small.create({ title: 'x' }, 'u');
  small.assign(u.id, 'a', 'u');
  small.assign(u.id, 'b', 'u');
  assert.equal(small.log.at(-1)!.what, 'assigned b');
  assert.ok(small.log.length <= 2);
});

test('DEFECT: a deleted task leaves no reminder record behind to silence a later task with the same id', () => {
  const due = Date.UTC(2026, 0, 10, 12, 0);
  let now = due - 2 * D;
  const s = new Tasks({ now: () => now, newId: seqIds('x', 'x') });
  const t = s.create({ title: 'a', due, reminders: [D] }, 'u');
  assert.equal(s.dueReminders(due - D).length, 1);
  s.delete(t.id, 'u');
  s.create({ title: 'b', due, reminders: [D] }, 'u');
  assert.equal(s.dueReminders(due - D).length, 1, 'the new task has its own reminder');
  now = due;
});

test('DEFECT: moving a due date away and back gives the reminder again, and the old record does not pile up', () => {
  const due = Date.UTC(2026, 0, 10, 12, 0);
  const { s } = mk(due - 2 * D);
  const t = s.create({ title: 'a', due, reminders: [D] }, 'u');
  assert.equal(s.dueReminders(due - D).length, 1);
  s.update(t.id, { due: due + 5 * D }, 'u');
  s.update(t.id, { due }, 'u');
  assert.equal(s.dueReminders(due - D).length, 1);
});

test('rankBetween: exact first ranks and strict order under many random insertions', () => {
  assert.equal(rankBetween(undefined, undefined), 'i');
  assert.equal(rankBetween('i', undefined), 'r');
  assert.equal(rankBetween(undefined, 'i'), '9');
  assert.equal(rankBetween('a', 'b'), 'ai');
  assert.throws(() => rankBetween('a', 'a'), /a < b/);
  assert.throws(() => rankBetween('b', 'a'), /a < b/);
  assert.equal(rankBetween('a', 'c'), 'b');
  let seed = 12345;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const list: string[] = [rankBetween(undefined, undefined)];
  for (let i = 0; i < 400; i++) {
    const at = rnd(list.length + 1);
    const m = rankBetween(list[at - 1], list[at]);
    if (at > 0) assert.ok(list[at - 1]! < m, `${list[at - 1]} < ${m}`);
    if (at < list.length) assert.ok(m < list[at]!, `${m} < ${list[at]}`);
    list.splice(at, 0, m);
  }
  assert.deepEqual([...list].sort(), list);
  assert.equal(new Set(list).size, list.length);
  assert.ok(list.every((r) => /^[0-9a-z]+$/.test(r)));
});

test('siblings with equal ranks (a recurring task and its next one) order by id', () => {
  for (const ids of [['b', 'a'], ['a', 'b']]) {
    const due = Date.UTC(2026, 0, 5, 12, 0);
    const s = new Tasks({ now: () => due, newId: seqIds(...ids) });
    const t = s.create({ title: 't', due, recurrence: { rule: 'FREQ=DAILY', tz: 'UTC', mode: 'fixed' } }, 'u');
    const n = s.complete(t.id, 'u').next!;
    assert.equal(n.rank, t.rank);
    assert.deepEqual(s.children(undefined).map((x) => x.id), ['a', 'b']);
  }
});

test('moves: nesting within the depth limit, child limits, reordering, and what the log says', () => {
  const { s } = mk();
  const s3 = new Tasks({ maxDepth: 3, maxChildren: 2 });
  const a = s3.create({ title: 'a' }, 'u');
  const b = s3.create({ title: 'b', parent: a.id }, 'u');
  const x = s3.create({ title: 'x' }, 'u');
  assert.equal(s3.move(x.id, b.id, undefined, 'u').parent, b.id, 'depth 3 is allowed');
  assert.equal(s3.log.at(-1)!.what, `moved under ${b.id}`);
  assert.equal(s3.move(x.id, undefined, undefined, 'u').parent, undefined);
  assert.equal(s3.log.at(-1)!.what, 'moved under the top');
  const y = s3.create({ title: 'y' }, 'u');
  s3.move(y.id, a.id, undefined, 'u');
  const z = s3.create({ title: 'z' }, 'u');
  assert.throws(() => s3.move(z.id, a.id, undefined, 'u'), /a task has at most 2 subtasks/);
  assert.deepEqual(s3.move(y.id, a.id, b.id, 'u').parent, a.id, 'reordering inside a full parent is fine');
  assert.deepEqual(s3.children(a.id).map((t) => t.title), ['y', 'b']);
  s3.move(b.id, a.id, undefined, 'u');
  assert.deepEqual(s3.children(a.id).map((t) => t.title), ['y', 'b']);
  assert.throws(() => s3.move(y.id, a.id, y.id, 'u'), /not under that parent/, 'not before itself');
  const only = s3.create({ title: 'only' }, 'u');
  const empty = s3.create({ title: 'empty' }, 'u');
  assert.equal(s3.move(only.id, empty.id, undefined, 'u').parent, empty.id, 'into an empty parent');
  assert.equal(s3.move(only.id, undefined, undefined, 'u').parent, undefined);
  void s;
});

test('a task moved to the front goes before the first sibling', () => {
  const { s } = mk();
  const t = [1, 2, 3].map((i) => s.create({ title: `t${i}` }, 'u'));
  s.move(t[2]!.id, undefined, t[0]!.id, 'u');
  assert.deepEqual(s.children(undefined).map((x) => x.title), ['t3', 't1', 't2']);
  s.move(t[2]!.id, undefined, t[1]!.id, 'u');
  assert.deepEqual(s.children(undefined).map((x) => x.title), ['t1', 't3', 't2']);
});

test('update changes only what it is given, validates against what the task already has, and logs what changed', () => {
  const { s } = mk(1000);
  const due = 10_000_000;
  const t = s.create({ title: 'T', notes: 'keep', priority: 'low', start: 5_000_000, due }, 'u');
  s.update(t.id, { title: 'T2' }, 'u');
  assert.deepEqual([t.notes, t.priority, t.start, t.due], ['keep', 'low', 5_000_000, due]);
  assert.equal(s.log.at(-1)!.what, 'changed title');
  const before = s.log.length;
  s.update(t.id, {}, 'u');
  assert.equal(s.log.length, before, 'nothing changed, nothing logged');
  assert.throws(() => s.update(t.id, { due: 4_000_000 }, 'u'), /start is after the due/);
  assert.equal(t.due, due);
  s.update(t.id, { priority: 'high', start: 6_000_000 }, 'u');
  assert.deepEqual([t.priority, t.start], ['high', 6_000_000]);
  assert.equal(s.log.at(-1)!.what, 'changed priority, start');
  s.update(t.id, { recurrence: nyRule('FREQ=DAILY'), reminders: [H, 2 * H, H, D] }, 'u');
  assert.equal(t.recurrence!.rule, 'FREQ=DAILY');
  assert.deepEqual(t.reminders, [D, 2 * H, H]);
  assert.equal(s.log.at(-1)!.what, 'changed recurrence, reminders');
  s.update(t.id, { reminders: [] }, 'u');
  assert.deepEqual(t.reminders, []);
  assert.throws(() => s.update(t.id, { due: undefined }, 'u'), /needs a due date/);
  s.update(t.id, { recurrence: undefined, due: undefined }, 'u');
  assert.deepEqual([t.recurrence, t.due], [undefined, undefined]);
  assert.equal(s.log.at(-1)!.what, 'changed due, recurrence');
  const plain = s.create({ title: 'plain' }, 'u');
  assert.throws(() => s.update(plain.id, { recurrence: nyRule('FREQ=DAILY') }, 'u'), /needs a due date/);
  assert.equal(s.update(plain.id, { notes: 'n' }, 'u').notes, 'n');
});

test('a recurring task keeps its parent, and its start keeps the same distance before its due date', () => {
  const due = Date.UTC(2026, 0, 5, 12, 0);
  const { s } = mk(due);
  const p = s.create({ title: 'p' }, 'u');
  const t = s.create({ title: 'sub', parent: p.id, start: due - 2 * D - 3 * H, due, recurrence: { rule: 'FREQ=DAILY;INTERVAL=7', tz: 'UTC', mode: 'fixed' } }, 'u');
  const n = s.complete(t.id, 'u').next!;
  assert.equal(n.parent, p.id);
  assert.equal(n.due, due + 7 * D);
  assert.equal(n.start, due + 7 * D - 2 * D - 3 * H);
  assert.equal(n.seriesStart, due);
  assert.equal(s.log.at(-1)!.what, `created from ${t.id} by recurrence`);
  const top = s.create({ title: 'top', due, recurrence: { rule: 'FREQ=DAILY', tz: 'UTC', mode: 'fixed' } }, 'u');
  const m = s.complete(top.id, 'u').next!;
  assert.equal(m.parent, undefined);
  assert.equal(m.start, undefined);
});

test('DEFECT: the next start keeps its local time and calendar distance across a daylight-saving change', () => {
  const due = Date.UTC(2026, 2, 3, 22, 0); // Tue 17:00 EST
  const start = Date.UTC(2026, 1, 27, 14, 0); // Fri before, 09:00 EST
  const { s } = mk(due);
  const t = s.create({ title: 'Report', start, due, recurrence: nyRule('FREQ=WEEKLY;BYDAY=TU') }, 'u');
  const n = s.complete(t.id, 'u').next!;
  assert.equal(n.due, Date.UTC(2026, 2, 10, 21, 0), 'Tue 17:00 EDT');
  assert.equal(n.start, Date.UTC(2026, 2, 6, 14, 0), 'Fri 09:00 EST, not 08:00');
  const sec = mk(due);
  const odd = sec.s.create({ title: 'odd', start: start + 30_000, due, recurrence: nyRule('FREQ=WEEKLY;BYDAY=TU') }, 'u');
  assert.equal(sec.s.complete(odd.id, 'u').next!.start, Date.UTC(2026, 2, 6, 14, 0) + 30_000, 'seconds are kept');
});

test('nextDue: undefined for a task that does not recur, and counted from the completion for as long as it is stored', () => {
  const due = Date.UTC(2026, 0, 5, 12, 0);
  const { s, at } = mk(due);
  const plain = s.create({ title: 'p', due }, 'u');
  assert.equal(s.nextDue(plain), undefined);
  const w = s.create({ title: 'w', due, recurrence: { rule: 'FREQ=DAILY', tz: 'UTC', mode: 'afterCompletion' } }, 'u');
  assert.equal(s.nextDue(w), due + D, 'not yet completed: from now');
  at(due + H);
  s.complete(w.id, 'u');
  at(due + 30 * D);
  assert.equal(s.nextDue(w), due + H + D, 'from its completion, not from the clock');
  const f = s.create({ title: 'f', due: due + 30 * D, recurrence: { rule: 'FREQ=DAILY', tz: 'UTC', mode: 'fixed' } }, 'u');
  assert.equal(s.nextDue(f), due + 31 * D);
});

test('after-completion COUNT is the number of tasks in the series, and an UNTIL already passed ends it', () => {
  const due = Date.UTC(2026, 0, 5, 12, 0);
  const { s, at } = mk(due);
  const t = s.create({ title: 'three', due, recurrence: { rule: 'FREQ=DAILY;COUNT=3', tz: 'UTC', mode: 'afterCompletion' } }, 'u');
  const second = s.complete(t.id, 'u').next!;
  assert.equal(second.seriesIndex, 1);
  at(due + D);
  const third = s.complete(second.id, 'u').next!;
  assert.equal(third.seriesIndex, 2);
  at(due + 2 * D);
  assert.equal(s.complete(third.id, 'u').next, undefined);
  const single = s.create({ title: 'one', due, recurrence: { rule: 'FREQ=DAILY;COUNT=1', tz: 'UTC', mode: 'afterCompletion' } }, 'u');
  assert.equal(s.complete(single.id, 'u').next, undefined);
  const until = s.create({ title: 'until', due, recurrence: { rule: 'FREQ=DAILY;UNTIL=20260106T000000Z', tz: 'UTC', mode: 'afterCompletion' } }, 'u');
  at(due + 5 * D);
  assert.equal(s.complete(until.id, 'u').next, undefined);
});

test('delete and assignment record exactly what happened', () => {
  const { s } = mk();
  const p = s.create({ title: 'p' }, 'u');
  s.create({ title: 'c', parent: p.id }, 'u');
  s.assign(p.id, 'ana', 'u');
  assert.equal(s.log.at(-1)!.what, 'assigned ana');
  assert.throws(() => s.assign(p.id, '   ', 'u'), /who\?/);
  s.unassign(p.id, 'ana', 'u');
  assert.equal(s.log.at(-1)!.what, 'unassigned ana');
  const n = s.log.length;
  s.unassign(p.id, 'ana', 'u');
  assert.equal(s.log.length, n, 'nothing to unassign, nothing logged');
  s.delete(p.id, 'u');
  assert.equal(s.log.at(-1)!.what, 'deleted with 1 subtask(s)');
});

test('labels toggle on and off, and a no-op changes and logs nothing', () => {
  const { s, at } = mk(1000);
  const t = s.create({ title: 't', labels: ['keep'] }, 'u');
  at(2000);
  const n = s.log.length;
  s.label(t.id, 'Keep', true, 'u');
  s.label(t.id, 'absent', false, 'u');
  assert.deepEqual(t.labels, ['keep']);
  assert.equal(t.updatedAt, 1000);
  assert.equal(s.log.length, n);
  s.label(t.id, ' New Thing ', true, 'u');
  assert.deepEqual(t.labels, ['keep', 'new-thing']);
  assert.equal(s.log.at(-1)!.what, 'added label new-thing');
  assert.equal(t.updatedAt, 2000);
  s.label(t.id, 'keep', false, 'u');
  assert.deepEqual(t.labels, ['new-thing']);
  assert.equal(s.log.at(-1)!.what, 'removed label keep');
  assert.throws(() => s.label(t.id, '   ', true, 'u'), /a label is 1 to 50 characters/);
  assert.throws(() => s.label(t.id, 'x'.repeat(51), true, 'u'), /a label is 1 to 50 characters/);
  assert.equal(s.label(t.id, 'x'.repeat(50), true, 'u').labels.length, 2);
});

test('checklist items get fresh ids, are trimmed and bounded, and ticking is logged', () => {
  const { s } = mk();
  const t = s.create({ title: 't', checklist: ['a', 'b'] }, 'u');
  const c = s.addChecklist(t.id, '  third ', 'u');
  assert.deepEqual([c.id, c.text, c.done], ['c3', 'third', false]);
  assert.equal(s.log.at(-1)!.what, 'added checklist item c3');
  const bare = s.create({ title: 'bare' }, 'u');
  assert.equal(s.addChecklist(bare.id, 'x', 'u').id, 'c1');
  assert.throws(() => s.addChecklist(bare.id, '   ', 'u'), /a checklist item is 1 to 500 characters/);
  assert.throws(() => s.addChecklist(bare.id, 'x'.repeat(501), 'u'), /a checklist item is 1 to 500 characters/);
  assert.equal(s.addChecklist(bare.id, 'x'.repeat(500), 'u').id, 'c2');
  s.tick(t.id, 'c1', true, 'u');
  assert.equal(s.log.at(-1)!.what, 'ticked c1');
  s.tick(t.id, 'c1', false, 'u');
  assert.equal(s.log.at(-1)!.what, 'unticked c1');
});

test('progress is 0 percent, not NaN, when everything is cancelled', () => {
  const { s } = mk();
  const t = s.create({ title: 't' }, 'u');
  s.cancel(t.id, 'u');
  assert.deepEqual(s.progress(t.id), { done: 0, total: 0, percent: 0 });
});

test('list: each filter on its own, boundaries exclusive, and a stable order', () => {
  const { s, now } = mk();
  const T = now();
  const hi = s.create({ title: 'hi', priority: 'high', due: T + 2 * D }, 'u');
  const lowSoon = s.create({ title: 'lowSoon', priority: 'low', due: T + D }, 'u');
  const lowLater = s.create({ title: 'lowLater', priority: 'low', due: T + 3 * D }, 'u');
  const lowNone = s.create({ title: 'lowNone', priority: 'low' }, 'u');
  const edge = s.create({ title: 'edge', due: T }, 'u');
  const doing = s.create({ title: 'doing', due: T - D }, 'u');
  s.start(doing.id, 'u');
  const finished = s.create({ title: 'finished', due: T - 2 * D }, 'u');
  s.complete(finished.id, 'u');
  const ids = (f: Parameters<Tasks['list']>[0]) => s.list(f).map((t) => t.title);
  assert.deepEqual(ids({ priority: 'high' }), ['hi']);
  assert.deepEqual(ids({ priority: 'low' }), ['lowSoon', 'lowLater', 'lowNone']);
  assert.deepEqual(ids({ dueBefore: T }), ['finished', 'doing'], 'strictly before; tasks without a due date never match');
  assert.deepEqual(ids({ overdueAt: T }), ['doing'], 'open tasks only, in doing too; due exactly now is not overdue');
  assert.deepEqual(ids({ overdueAt: T + 1 }), ['doing', 'edge']);
  assert.deepEqual(ids({ status: ['done', 'doing'] }), ['finished', 'doing']);
  assert.deepEqual(ids({ status: [] }), []);
  assert.deepEqual(ids({ label: 'nope' }), []);
  assert.deepEqual(ids({ text: 'LOWS' }), ['lowSoon']);
  assert.deepEqual(ids({ parent: null }).length, 7);
  assert.deepEqual(ids({}), ['hi', 'lowSoon', 'lowLater', 'lowNone', 'finished', 'doing', 'edge'], 'priority first, then earliest due, tasks without a due date last');
  void [hi, lowSoon, lowLater, lowNone, edge];
});

test('list breaks ties by id, whichever order the tasks were made in', () => {
  for (const ids of [['b', 'a'], ['a', 'b']]) {
    const s = new Tasks({ newId: seqIds(...ids) });
    s.create({ title: 'one', priority: 'low' }, 'u');
    s.create({ title: 'two', priority: 'low' }, 'u');
    assert.deepEqual(s.list().map((t) => t.id), ['a', 'b']);
    s.create({ title: 'higher', priority: 'high' }, 'u');
  }
});

test('reminders come out in time order, then task id; doing tasks are reminded; cancelled ones are not', () => {
  const due = Date.UTC(2026, 0, 10, 12, 0);
  for (const ids of [['b', 'a', 'c'], ['a', 'b', 'c']]) {
    let now = due - 5 * D;
    const s = new Tasks({ now: () => now, newId: seqIds(...ids) });
    s.create({ title: 'one', due, reminders: [D] }, 'u');
    s.create({ title: 'two', due, reminders: [D] }, 'u');
    const late = s.create({ title: 'late', due, reminders: [2 * D, D] }, 'u');
    s.start(late.id, 'u');
    now = due;
    const r = s.dueReminders();
    assert.deepEqual(r.map((x) => [x.task, x.at]), [['c', due - 2 * D], ['a', due - D], ['b', due - D], ['c', due - D]]);
  }
  const s = new Tasks({ now: () => due });
  const x = s.create({ title: 'x', due, reminders: [0] }, 'u');
  s.cancel(x.id, 'u');
  assert.deepEqual(s.dueReminders(), []);
});

test('a rank under a longer upper bound still stops at the first digit that fits', () => {
  assert.equal(rankBetween('a', 'b5'), 'ai');
  assert.equal(rankBetween('a', 'bzz'), 'ai');
});

test('a task made without notes has empty notes; siblings sort by rank even when ids run the other way', () => {
  const s = new Tasks({ newId: seqIds('b', 'a', 'c') });
  const first = s.create({ title: 'first' }, 'u');
  const second = s.create({ title: 'second' }, 'u');
  const third = s.create({ title: 'third' }, 'u');
  assert.equal(first.notes, '');
  assert.ok(first.rank < second.rank && second.rank < third.rank);
  assert.deepEqual(s.children(undefined).map((t) => t.id), ['b', 'a', 'c']);
});
