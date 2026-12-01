import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { bar, href, STOPS, stopOf } from '../src/tour.ts';

const ROOT = join(import.meta.dirname, '..');

test('the tour is one product, five stops, each on a page the site builds, each saying one thing with one way on', () => {
  assert.equal(STOPS.length, 5);
  assert.deepEqual(STOPS.map((s) => s.n), [1, 2, 3, 4, 5]);
  const built = readFileSync(join(ROOT, 'tools', 'build-site.ts'), 'utf8');
  for (const s of STOPS) {
    const page = s.path.split(/[?#]/)[0]!.slice(1);
    assert.ok(['lines', 'intent', 'engineering', 'factory'].includes(page), `${page} is a page the site builds`);
    assert.ok(s.says.length < 200, 'one thing, said briefly');
    assert.match(bar(s), s.n < STOPS.length ? /Next: / : />Done</);
  }
  assert.match(built, /console\/tour\.js/, 'every page carries the tour script');
  const ex = new URLSearchParams(STOPS[1]!.path.split('?')[1]).get('example')!;
  assert.ok(existsSync(join(ROOT, 'examples', ex)), 'the tour opens an example that exists');
});

test('a stop is shown only when the address asks for it, and its address keeps the page’s own query and anchor', () => {
  assert.equal(stopOf(''), null);
  assert.equal(stopOf('?tour=9'), null);
  assert.equal(stopOf('?example=x&tour=2')!.n, 2);
  assert.equal(href(STOPS[1]!), '/intent?example=library-room-bookings&tour=2');
  assert.equal(href(STOPS[2]!), '/intent?tour=3#review');
  assert.equal(href(STOPS[0]!), '/lines?tour=1');
});

test('planted: text in a stop is escaped, never markup', () => {
  assert.doesNotMatch(bar({ n: 5, path: '/factory', title: '<b>x</b>', says: '"y"' }), /<b>x<\/b>/);
});
