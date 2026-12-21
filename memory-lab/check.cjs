const assert = require('node:assert/strict');
const {rows,expected,promptFor}=require('../docs/assets/memory-lab.js');
const key='HPPHP'+'HHPPH'+'PHHPP'+'HPHPH';
assert.equal(rows.length,20);
assert.equal(rows.map(r=>expected(r)[0]).join(''),key);
for(const [i,row] of rows.entries()){
  const baseline=promptFor(i,0),worked=promptFor(i,1),first=promptFor(i,2),second=promptFor(i,2,true);
  assert(!baseline.includes('Verified'));
  assert(!first.includes('Verified'));
  assert(worked.startsWith(first));
  assert(worked.includes(second.split('\n')[0]));
  assert.equal(baseline.split('\n').at(-1),second.split('\n').at(-1));
  assert(worked.endsWith(baseline.split('\n').at(-1)));
  assert(second.includes(row[0]));
}
console.log('20 verdicts and 60 prompt paths checked');
