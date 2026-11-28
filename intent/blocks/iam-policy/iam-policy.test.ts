import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONDITION_OPERATORS, PolicyError, evaluate, evaluateMany, ipInCidr, validatePolicy, wildcardMatch } from './index.ts';
import type { Policy, Request, Statement } from './index.ts';

const allow = (s: Partial<Statement> & Pick<Statement, 'Action'>): Policy => ({ Version: '2012-10-17', Statement: { Effect: 'Allow', Resource: '*', ...s } });
const deny = (s: Partial<Statement> & Pick<Statement, 'Action'>): Policy => ({ Version: '2012-10-17', Statement: { Effect: 'Deny', Resource: '*', ...s } });
const ok = (policies: Policy[], req: Request, boundaries?: Policy[][]) => evaluate({ policies, ...(boundaries ? { boundaries } : {}) }, req).allowed;
const get = (resource: string, context: Request['context'] = {}): Request => ({ action: 's3:GetObject', resource, context });

test('everything is denied until a statement allows it, and the reason says so', () => {
  const d = evaluate({ policies: [] }, get('arn:aws:s3:::b/k'));
  assert.equal(d.allowed, false);
  assert.equal(d.reason, 'implicit-deny');
  assert.match(d.explanation, /no statement allows s3:GetObject on arn:aws:s3:::b\/k/);
  const other = evaluate({ policies: [allow({ Action: 's3:PutObject' })] }, get('arn:aws:s3:::b/k'));
  assert.equal(other.reason, 'implicit-deny');
  assert.equal(other.trace[0]!.why, 'action did not match');
});

test('an allow matches by wildcard action and resource; actions ignore case, resources do not', () => {
  const p = allow({ Action: ['s3:Get*', 'ec2:Describe?nstances'], Resource: 'arn:aws:s3:::reports/*' });
  assert.equal(ok([p], get('arn:aws:s3:::reports/2024/q1.csv')), true);
  assert.equal(ok([p], { action: 'S3:getobject', resource: 'arn:aws:s3:::reports/x' }), true, 'service and action names are case-insensitive');
  assert.equal(ok([p], get('arn:aws:s3:::Reports/x')), false, 'resources are case-sensitive');
  assert.equal(ok([p], get('arn:aws:s3:::other/x')), false);
  assert.equal(ok([p], { action: 'ec2:DescribeInstances', resource: 'arn:aws:s3:::reports/x' }), true, '? matches one character');
  assert.equal(ok([allow({ Action: '*' })], get('anything')), true);
});

test('an explicit deny beats any allow, in any policy, and in a boundary', () => {
  const a = allow({ Action: 's3:*' });
  const d = deny({ Action: 's3:GetObject', Resource: 'arn:aws:s3:::secret/*', Sid: 'NoSecrets' });
  const r = evaluate({ policies: [a, d] }, get('arn:aws:s3:::secret/key'));
  assert.equal(r.allowed, false);
  assert.equal(r.reason, 'explicit-deny');
  assert.match(r.explanation, /policy\[1\] statement 0 \(NoSecrets\) explicitly denies/);
  assert.equal(r.matched.length, 1);
  assert.equal(ok([a, d], get('arn:aws:s3:::public/key')), true);
  assert.equal(ok([a], get('arn:aws:s3:::secret/key'), [[a, d]]), false, 'a deny in a boundary also wins');
});

test('NotAction and NotResource allow everything except what they name', () => {
  const p = allow({ NotAction: 'iam:*', Resource: undefined, NotResource: 'arn:aws:s3:::vault/*' } as never);
  assert.equal(ok([p], { action: 's3:GetObject', resource: 'arn:aws:s3:::pub/x' }), true);
  assert.equal(ok([p], { action: 'iam:CreateUser', resource: 'arn:aws:s3:::pub/x' }), false);
  assert.equal(ok([p], get('arn:aws:s3:::vault/x')), false);
  assert.equal(evaluate({ policies: [p] }, { action: 'iam:CreateUser', resource: 'r' }).trace[0]!.why, 'action is excluded by NotAction');
  const nd = deny({ NotAction: ['s3:Get*'] });
  assert.equal(ok([allow({ Action: '*' }), nd], get('x')), true, 'the deny does not apply to the one action it exempts');
  assert.equal(ok([allow({ Action: '*' }), nd], { action: 's3:PutObject', resource: 'x' }), false);
});

test('policy variables: each person gets only their own folder, and a hostile value cannot become a wildcard', () => {
  const home = allow({ Action: 's3:*', Resource: 'arn:aws:s3:::company/home/${aws:username}/*' });
  const as = (user: string, key: string) => ok([home], get(`arn:aws:s3:::company/home/${key}`, { 'aws:username': user }));
  assert.equal(as('alice', 'alice/notes.txt'), true);
  assert.equal(as('alice', 'bob/notes.txt'), false);
  assert.equal(as('*', 'bob/notes.txt'), false, 'a username of "*" is literal text');
  assert.equal(as('al*', 'alice/notes.txt'), false);
  assert.equal(as('?lice', 'alice/notes.txt'), false);
  assert.equal(as('*', '*/notes.txt'), true, 'it matches only a folder literally named *');
  assert.equal(ok([home], get('arn:aws:s3:::company/home/alice/x')), false, 'with no username in the request the statement cannot match');
  const dflt = allow({ Action: 's3:*', Resource: "arn:aws:s3:::b/${aws:username, 'guest'}/*" });
  assert.equal(ok([dflt], get('arn:aws:s3:::b/guest/x')), true, 'a default covers a missing key');
});

test('escapes: ${*}, ${?} and ${$} are literal characters', () => {
  const p = allow({ Action: 's3:*', Resource: 'arn:aws:s3:::b/${*}/${?}/${$}x' });
  assert.equal(ok([p], get('arn:aws:s3:::b/*/?/$x')), true);
  assert.equal(ok([p], get('arn:aws:s3:::b/a/b/$x')), false);
  assert.throws(() => ok([allow({ Action: 's3:*', Resource: 'arn:aws:s3:::b/${oops' })], get('arn:aws:s3:::b/x')), /unclosed/);
});

test('string conditions: several values are ORed, negated operators AND, missing keys follow AWS', () => {
  const eq = allow({ Action: 's3:*', Condition: { StringEquals: { 'aws:PrincipalTag/dept': ['eng', 'ops'] } } });
  assert.equal(ok([eq], get('r', { 'aws:PrincipalTag/dept': 'ops' })), true);
  assert.equal(ok([eq], get('r', { 'aws:PrincipalTag/dept': 'sales' })), false);
  assert.equal(ok([eq], get('r', { 'AWS:principaltag/DEPT': 'eng' })), true, 'condition key names are case-insensitive');
  assert.equal(ok([eq], get('r')), false, 'a missing key fails a positive operator');
  const ne = allow({ Action: 's3:*', Condition: { StringNotEquals: { 'aws:username': ['root', 'admin'] } } });
  assert.equal(ok([ne], get('r', { 'aws:username': 'alice' })), true);
  assert.equal(ok([ne], get('r', { 'aws:username': 'admin' })), false, 'must differ from every listed value');
  assert.equal(ok([ne], get('r')), true, 'a missing key satisfies a negated operator');
  const like = allow({ Action: 's3:ListBucket', Condition: { StringLike: { 's3:prefix': ['home/*', 'public/??.txt'] } } });
  const ls = (prefix: string) => ok([like], { action: 's3:ListBucket', resource: 'arn:aws:s3:::b', context: { 's3:prefix': prefix } });
  assert.equal(ls('home/alice/'), true);
  assert.equal(ls('public/ab.txt'), true);
  assert.equal(ls('public/abc.txt'), false);
  assert.equal(ls('Home/x'), false);
  const ic = allow({ Action: '*', Condition: { StringEqualsIgnoreCase: { 'aws:RequestTag/env': 'Prod' } } });
  assert.equal(ok([ic], get('r', { 'aws:RequestTag/env': 'PROD' })), true);
});

test('numeric, date and bool conditions, including epoch seconds and ISO dates', () => {
  const n = allow({ Action: '*', Condition: { NumericLessThanEquals: { 's3:max-keys': '100' }, NumericGreaterThan: { 's3:max-keys': 0 } } });
  assert.equal(ok([n], get('r', { 's3:max-keys': 100 })), true);
  assert.equal(ok([n], get('r', { 's3:max-keys': 101 })), false);
  assert.equal(ok([n], get('r', { 's3:max-keys': 0 })), false);
  assert.equal(ok([n], get('r', { 's3:max-keys': 'many' })), false, 'a non-number never satisfies a numeric operator');
  const window = allow({ Action: '*', Condition: { DateGreaterThan: { 'aws:CurrentTime': '2024-01-01T00:00:00Z' }, DateLessThan: { 'aws:CurrentTime': '2024-12-31T23:59:59Z' } } });
  assert.equal(ok([window], get('r', { 'aws:CurrentTime': '2024-06-15T12:00:00Z' })), true);
  assert.equal(ok([window], get('r', { 'aws:CurrentTime': String(Date.UTC(2024, 5, 15) / 1000) })), true, 'epoch seconds work');
  assert.equal(ok([window], get('r', { 'aws:CurrentTime': '2025-01-01T00:00:00Z' })), false);
  assert.equal(ok([window], get('r', { 'aws:CurrentTime': 'not a date' })), false);
  const tls = deny({ Action: 's3:*', Condition: { Bool: { 'aws:SecureTransport': 'false' } } });
  const base = allow({ Action: 's3:*' });
  assert.equal(ok([base, tls], get('r', { 'aws:SecureTransport': false })), false);
  assert.equal(ok([base, tls], get('r', { 'aws:SecureTransport': true })), true);
  assert.equal(ok([base, tls], get('r')), true, 'no key, no match for a Bool, so the deny does not apply');
});

test('IP conditions: IPv4 and IPv6 blocks, bare addresses, negation, and malformed input', () => {
  assert.equal(ipInCidr('203.0.113.50', '203.0.113.0/24'), true);
  assert.equal(ipInCidr('203.0.114.1', '203.0.113.0/24'), false);
  assert.equal(ipInCidr('10.0.0.1', '10.0.0.1'), true);
  assert.equal(ipInCidr('10.0.0.2', '10.0.0.1/32'), false);
  assert.equal(ipInCidr('1.2.3.4', '0.0.0.0/0'), true);
  assert.equal(ipInCidr('2001:db8:1234:5678::1', '2001:DB8:1234:5678::/64'), true);
  assert.equal(ipInCidr('2001:db8:1234:5679::1', '2001:db8:1234:5678::/64'), false);
  assert.equal(ipInCidr('::1', '::/0'), true);
  assert.equal(ipInCidr('1.2.3.4', '::/0'), false, 'families do not mix');
  assert.equal(ipInCidr('::ffff:1.2.3.4', '::ffff:0:0/96'), true);
  for (const bad of ['1.2.3.4/33', '1.2.3/24', '999.1.1.1/8', 'x/8', '1.2.3.4/', '1.2.3.4/-1']) assert.equal(ipInCidr('1.2.3.4', bad), false, bad);
  const office = allow({ Action: '*', Condition: { IpAddress: { 'aws:SourceIp': ['203.0.113.0/24', '2001:db8::/32'] } } });
  assert.equal(ok([office], get('r', { 'aws:SourceIp': '203.0.113.9' })), true);
  assert.equal(ok([office], get('r', { 'aws:SourceIp': '2001:db8:0:1::5' })), true);
  assert.equal(ok([office], get('r', { 'aws:SourceIp': '198.51.100.1' })), false);
  const block = deny({ Action: '*', Condition: { NotIpAddress: { 'aws:SourceIp': '203.0.113.0/24' } } });
  assert.equal(ok([allow({ Action: '*' }), block], get('r', { 'aws:SourceIp': '198.51.100.1' })), false);
  assert.equal(ok([allow({ Action: '*' }), block], get('r', { 'aws:SourceIp': '203.0.113.5' })), true);
});

test('set operators: ForAnyValue, ForAllValues, and a many-valued key without either never matches', () => {
  const tags = ['red', 'blue'];
  const any = allow({ Action: '*', Condition: { 'ForAnyValue:StringEquals': { 'aws:TagKeys': ['blue', 'green'] } } });
  const all = allow({ Action: '*', Condition: { 'ForAllValues:StringEquals': { 'aws:TagKeys': ['red', 'blue', 'green'] } } });
  const plain = allow({ Action: '*', Condition: { StringEquals: { 'aws:TagKeys': ['red', 'blue'] } } });
  assert.equal(ok([any], get('r', { 'aws:TagKeys': tags })), true);
  assert.equal(ok([any], get('r', { 'aws:TagKeys': ['red'] })), false);
  assert.equal(ok([any], get('r')), false, 'ForAnyValue needs the key');
  assert.equal(ok([all], get('r', { 'aws:TagKeys': tags })), true);
  assert.equal(ok([all], get('r', { 'aws:TagKeys': ['red', 'purple'] })), false);
  assert.equal(ok([all], get('r')), true, 'ForAllValues holds when the key is absent');
  assert.equal(ok([plain], get('r', { 'aws:TagKeys': tags })), false);
  assert.equal(ok([plain], get('r', { 'aws:TagKeys': 'red' })), true);
});

test('IfExists, Null and ARN conditions', () => {
  const ife = allow({ Action: '*', Condition: { StringEqualsIfExists: { 'aws:RequestTag/env': 'prod' } } });
  assert.equal(ok([ife], get('r')), true, 'absent is fine');
  assert.equal(ok([ife], get('r', { 'aws:RequestTag/env': 'dev' })), false, 'present must match');
  const nul = deny({ Action: '*', Condition: { Null: { 'aws:MultiFactorAuthAge': 'true' } } });
  const a = allow({ Action: '*' });
  assert.equal(ok([a, nul], get('r')), false);
  assert.equal(ok([a, nul], get('r', { 'aws:MultiFactorAuthAge': 300 })), true);
  const arn = allow({ Action: '*', Condition: { ArnLike: { 'aws:PrincipalArn': 'arn:aws:iam::123456789012:role/dev-*' } } });
  assert.equal(ok([arn], get('r', { 'aws:PrincipalArn': 'arn:aws:iam::123456789012:role/dev-alice' })), true);
  assert.equal(ok([arn], get('r', { 'aws:PrincipalArn': 'arn:aws:iam::999999999999:role/dev-alice' })), false);
  assert.equal(ok([arn], get('r', { 'aws:PrincipalArn': 'arn:aws:iam::123456789012:user/dev-alice' })), false);
  assert.equal(ok([arn], get('r', { 'aws:PrincipalArn': 'not-an-arn' })), false);
  const narn = deny({ Action: '*', Condition: { ArnNotLike: { 'aws:PrincipalArn': 'arn:aws:iam::123456789012:*' } } });
  assert.equal(ok([a, narn], get('r', { 'aws:PrincipalArn': 'arn:aws:iam::123456789012:role/x' })), true);
  assert.equal(ok([a, narn], get('r', { 'aws:PrincipalArn': 'arn:aws:iam::222222222222:role/x' })), false);
});

test('principals in resource policies: "*", ARNs, bare account ids, and NotPrincipal', () => {
  const rp = (s: Partial<Statement>): Policy => ({ Statement: { Effect: 'Allow', Action: 's3:GetObject', Resource: '*', ...s } });
  const who = 'arn:aws:iam::123456789012:user/alice';
  const call = (p: Policy, principal?: Request['principal']) => ok([p], { action: 's3:GetObject', resource: 'r', ...(principal ? { principal } : {}) });
  assert.equal(call(rp({ Principal: '*' }), who), true);
  assert.equal(call(rp({ Principal: { AWS: [who] } }), who), true);
  assert.equal(call(rp({ Principal: { AWS: '123456789012' } }), who), true);
  assert.equal(call(rp({ Principal: { AWS: '999999999999' } }), who), false);
  assert.equal(call(rp({ Principal: { AWS: [who] } }), { AWS: 'arn:aws:iam::123456789012:user/bob' }), false);
  assert.equal(call(rp({ Principal: { AWS: [who] } })), false, 'no caller, no match');
  assert.equal(call(rp({ NotPrincipal: { AWS: [who] } }), who), false);
  assert.equal(call(rp({ NotPrincipal: { AWS: [who] } }), 'arn:aws:iam::123456789012:user/bob'), true);
});

test('boundaries: the request must also be allowed by every boundary set, and the decision says which fell short', () => {
  const wide = allow({ Action: '*' });
  const s3only = allow({ Action: 's3:*' });
  const logsOnly = allow({ Action: 'logs:*' });
  const req: Request = { action: 's3:GetObject', resource: 'r' };
  assert.equal(ok([wide], req, [[s3only]]), true);
  const short = evaluate({ policies: [wide], boundaries: [[s3only], [logsOnly]] }, req);
  assert.equal(short.allowed, false);
  assert.equal(short.reason, 'boundary-no-allow');
  assert.match(short.explanation, /boundary set 1 does not/);
  assert.equal(ok([], req, [[wide]]), false, 'a boundary never grants by itself');
});

test('the trace says, per statement, why it did or did not apply', () => {
  const p: Policy = { Statement: [
    { Sid: 'A', Effect: 'Allow', Action: 's3:Put*', Resource: '*' },
    { Sid: 'B', Effect: 'Allow', Action: 's3:Get*', Resource: 'arn:aws:s3:::other/*' },
    { Sid: 'C', Effect: 'Allow', Action: 's3:Get*', Resource: '*', Condition: { StringEquals: { 'aws:username': 'carol' } } },
    { Sid: 'D', Effect: 'Allow', Action: 's3:Get*', Resource: '*', Condition: { StringEquals: { 'aws:username': ['alice', 'bob'] } } },
  ] };
  const d = evaluate({ policies: [p] }, get('arn:aws:s3:::mine/k', { 'aws:username': 'dave' }));
  assert.deepEqual(d.trace.map((t) => [t.sid, t.matched, t.why]), [
    ['A', false, 'action did not match'],
    ['B', false, 'resource did not match'],
    ['C', false, 'condition StringEquals aws:username failed: request value "dave" against ["carol"]'],
    ['D', false, 'condition StringEquals aws:username failed: request value "dave" against ["alice","bob"]'],
  ]);
  assert.equal(evaluate({ policies: [p] }, get('arn:aws:s3:::mine/k', { 'aws:username': 'bob' })).explanation, 'allowed by policy[0] statement 3 (D)');
});

test('wildcards are matched in linear time, so a hostile pattern cannot stall evaluation', () => {
  const started = Date.now();
  assert.equal(wildcardMatch('*a*a*a*a*a*a*a*a*a*a*b', 'a'.repeat(20_000)), false);
  assert.equal(wildcardMatch('*a*a*a*a*a*a*a*a*a*a*a', 'a'.repeat(20_000)), true);
  assert.ok(Date.now() - started < 2000, 'finished quickly');
  assert.equal(wildcardMatch('a*b?c', 'aXXbYc'), true);
  assert.equal(wildcardMatch('a*b?c', 'aXXbc'), false);
  assert.equal(wildcardMatch('', ''), true);
  assert.equal(wildcardMatch('*', ''), true);
  assert.equal(wildcardMatch('?', ''), false);
  assert.throws(() => wildcardMatch('x'.repeat(3000), 'x'), /at most 2048/);
});

test('requests are checked: one concrete action, a resource, no wildcards or control characters', () => {
  assert.throws(() => evaluate({ policies: [] }, { action: 's3:*', resource: 'r' }), PolicyError);
  assert.throws(() => evaluate({ policies: [] }, { action: 'GetObject', resource: 'r' }), /not an action/);
  assert.throws(() => evaluate({ policies: [] }, { action: 's3:GetObject', resource: '' }), /needs a resource/);
  assert.throws(() => evaluate({ policies: [allow({ Action: '*', Condition: { Wibble: { a: 'b' } } })] }, get('r')), /not a condition operator/);
  const many = evaluateMany({ policies: [allow({ Action: ['s3:Get*', 's3:List*'] })] }, ['s3:GetObject', 's3:PutObject', 's3:ListBucket'], 'r');
  assert.deepEqual(Object.fromEntries(Object.entries(many).map(([k, v]) => [k, v.allowed])), { 's3:GetObject': true, 's3:PutObject': false, 's3:ListBucket': true });
  assert.ok(CONDITION_OPERATORS.includes('StringLike') && CONDITION_OPERATORS.includes('IpAddress') && CONDITION_OPERATORS.includes('ArnNotLike'));
});

test('validation: a sound policy passes; each kind of mistake is named', () => {
  const good = { Version: '2012-10-17', Statement: [{ Sid: 'Read', Effect: 'Allow', Action: ['s3:Get*', 'logs:*'], Resource: ['arn:aws:s3:::b/*', '*'], Condition: { IpAddress: { 'aws:SourceIp': '10.0.0.0/8' } } }] };
  assert.deepEqual(validatePolicy(good), []);
  assert.deepEqual(validatePolicy({ Statement: { Effect: 'Allow', Action: '*', Resource: '*' } }), []);
  const bad = { Version: '2020-01-01', Statement: [
    { Effect: 'Permit', Action: 'nope', Resource: 'bucket' },
    { Sid: 'x y', Effect: 'Allow', Action: 's3:Get', NotAction: 's3:Put', Resource: '*' },
    { Sid: 'Dup', Effect: 'Allow', Action: 's3:Get' },
    { Sid: 'Dup', Effect: 'Allow', Action: 's3:Get', Resource: '*', Principal: '*', Condition: { Wobble: { a: 'b' }, IpAddress: { 'aws:SourceIp': 'not-ip' } } },
    { Effect: 'Allow', Action: 's3:Get', Resource: 'arn:aws:s3:::b/${aws:username' },
  ] };
  const problems = validatePolicy(bad);
  for (const re of [/Version "2020-01-01"/, /Effect must be/, /Action "nope"/, /Resource "bucket" is not/, /Sid "x y"/, /exactly one of Action and NotAction/, /Resource or NotResource is required/, /Sid "Dup" is used twice/, /no Principal/, /"Wobble" is not a condition operator/, /"not-ip" is not an address/, /unclosed variable/]) assert.ok(problems.some((p) => re.test(p)), `missing ${re}: ${problems.join(' | ')}`);
  assert.deepEqual(validatePolicy('x'), ['a policy is a JSON object']);
  assert.match(validatePolicy({ Statement: [] })[0]!, /Statement is required/);
  assert.match(validatePolicy({ Statement: { Effect: 'Allow', Action: '*', Resource: '*' } }, { maxChars: 10 })[0]!, /limit is 10/);
  assert.match(validatePolicy({ Statement: { Effect: 'Allow', Action: '*' } }, { kind: 'resource' })[0]!, /Principal or NotPrincipal is required/);
});

// ------------------------------------------------------------------------------------------------
// Hostile-input and boundary cases (written to kill surviving mutants).

const why = (policies: Policy[], req: Request, boundaries?: Policy[][]) => evaluate({ policies, ...(boundaries ? { boundaries } : {}) }, req);
const ctxReq = (context?: Request['context']): Request => ({ action: 's3:GetObject', resource: 'arn:aws:s3:::b/k', ...(context ? { context } : {}) });
const cond = (c: Statement['Condition'], effect: 'Allow' | 'Deny' = 'Allow'): Policy => ({ Statement: { Effect: effect, Action: '*', Resource: '*', Condition: c! } });

test('wildcards are anchored at both ends: a pattern never matches a substring, and the default is case-sensitive', () => {
  assert.equal(wildcardMatch('b', 'ab'), false);
  assert.equal(wildcardMatch('a', 'ab'), false);
  assert.equal(wildcardMatch('ab', 'xab'), false);
  assert.equal(wildcardMatch('ab', 'abx'), false);
  assert.equal(wildcardMatch('b?', 'abc'), false);
  assert.equal(wildcardMatch('a*', 'ABC'), false, 'case-sensitive unless asked');
  assert.equal(wildcardMatch('a*', 'ABC', true), true);
  assert.equal(wildcardMatch('A*C', 'abc', true), true);
  assert.equal(wildcardMatch('a**b', 'axxb'), true);
  assert.equal(wildcardMatch('*?', ''), false);
  assert.equal(wildcardMatch('*?', 'x'), true);
  assert.equal(wildcardMatch('x'.repeat(2048), 'x'), false, 'exactly the limit is a pattern');
  assert.throws(() => wildcardMatch('x'.repeat(2049), 'x'), /at most 2048/);
  // a resource pattern must not match a longer resource that merely contains it
  assert.equal(ok([allow({ Action: 's3:*', Resource: 'arn:aws:s3:::b/k' })], get('xarn:aws:s3:::b/k')), false);
  assert.equal(ok([allow({ Action: 's3:*', Resource: 'arn:aws:s3:::b/k' })], get('arn:aws:s3:::b/kx')), false);
});

test('braces and dollar signs that are not variables are ordinary characters; variables with no context stay literal', () => {
  const p = allow({ Action: 's3:*', Resource: 'arn:aws:s3:::b/a{x}c/price$5/${aws:username}' });
  assert.equal(ok([p], get('arn:aws:s3:::b/a{x}c/price$5/alice', { 'aws:username': 'alice' })), true);
  assert.equal(ok([p], get('arn:aws:s3:::b/axc/price$5/alice', { 'aws:username': 'alice' })), false);
  assert.equal(wildcardMatch('b/${aws:username}', 'b/${aws:username}'), true, 'with nothing to substitute the text stays as written');
  assert.equal(wildcardMatch('b/${aws:username}', 'b/'), false);
  assert.equal(wildcardMatch('s3:Get${x}', 's3:Get${x}'), true);
});

test('policy variables: spacing, defaults, many values, missing values and bad syntax', () => {
  const at = (res: string, context?: Request['context']) => ok([allow({ Action: 's3:*', Resource: res })], get('arn:aws:s3:::b/' + (context?.['want'] ?? 'x'), context));
  const res = (v: string) => `arn:aws:s3:::b/${v}`;
  assert.equal(at(res('${ aws:username }'), { 'aws:username': 'al', want: 'al' }), true, 'spaces inside the braces are ignored');
  assert.equal(at(res("${aws:username , 'guest'}"), { want: 'guest' }), true, 'a space before the comma');
  assert.equal(at(res("${aws:username,'guest'}"), { want: 'guest' }), true, 'no space after the comma');
  assert.equal(at(res("${aws:username  ,  'guest'}"), { want: 'guest' }), true, 'several spaces');
  assert.equal(at(res("${aws:username, 'guest'}"), { 'aws:username': 'al', want: 'guest' }), false, 'the default is used only when the key is missing');
  assert.equal(at(res("${aws:username, 'guest'}"), { 'aws:username': 'al', want: 'al' }), true);
  assert.equal(at(res('${aws:username}'), { want: 'undefined' }), false, 'a missing key is never the text "undefined"');
  assert.equal(at(res('${aws:username}'), { 'aws:username': ['a', 'b'], want: 'a' }), false, 'a key with several values is not a single name');
  assert.equal(at(res("${aws:username, 'guest'}"), { 'aws:username': ['a', 'b'], want: 'guest' }), true, 'but its default applies');
  assert.throws(() => at(res('${,x}')), (e: unknown) => e instanceof PolicyError && (e as Error).message === '"${,x}" is not a policy variable');
  assert.throws(() => at(res('${a,b}')), /is not a policy variable/);
  assert.throws(() => at(res('${oops')), (e: unknown) => /an unclosed "\$\{" in/.test((e as Error).message));
});

test('missing and empty condition keys: positive operators fail, negated pass, IfExists and ForAllValues pass, ForAnyValue fails', () => {
  const nokey = why([cond({ StringEquals: { 'aws:username': 'a' } })], ctxReq());
  assert.equal(nokey.allowed, false);
  assert.equal(nokey.trace[0]!.why, 'condition StringEquals aws:username failed: the request has no aws:username');
  assert.equal(why([cond({ StringEquals: { 'aws:username': 'a' } })], ctxReq({ 'aws:username': [] })).trace[0]!.why, 'condition StringEquals aws:username failed: the request has no aws:username', 'an empty list is as good as absent');
  assert.equal(ok([cond({ StringNotEquals: { 'aws:username': 'a' } })], ctxReq({ 'aws:username': [] })), true, 'and negated operators accept it');
  assert.equal(ok([cond({ 'ForAnyValue:StringNotEquals': { 'aws:username': 'a' } })], ctxReq()), false, 'a negated operator with a set qualifier still needs the key');
  assert.equal(ok([cond({ 'ForAllValues:StringEquals': { 'aws:username': 'a' } })], ctxReq({ 'aws:username': [] })), true);
  assert.equal(ok([cond({ NumericEqualsIfExists: { 'a:n': '1' } })], ctxReq({ 'a:n': [] })), true);
  assert.equal(ok([cond({ StringEquals: { 'k': 'a' } })], ctxReq({ k: ['a', 'a'] })), false, 'two values and no set operator never match');
  assert.equal(why([cond({ StringEquals: { k: 'a' } })], ctxReq({ k: ['a', 'b'] })).trace[0]!.why, 'condition StringEquals k failed: request value ["a","b"] against ["a"]');
  assert.equal(why([cond({ StringEquals: { k: ['a', 7, true] } })], ctxReq({ k: 'z' })).trace[0]!.why, 'condition StringEquals k failed: request value "z" against ["a","7","true"]');
});

test('Null: present or absent, "false" means present, and an empty value list is read as not-true', () => {
  const nul = (v: string | string[], context?: Request['context']) => why([cond({ Null: { k: v } })], ctxReq(context));
  assert.equal(nul('true').allowed, true);
  assert.equal(nul('true', { k: 'x' }).allowed, false);
  assert.equal(nul('true', { k: 'x' }).trace[0]!.why, 'condition Null k failed: the key is present');
  assert.equal(nul('false').allowed, false);
  assert.equal(nul('false').trace[0]!.why, 'condition Null k failed: the key is not present');
  assert.equal(nul('false', { k: 'x' }).allowed, true);
  assert.equal(nul('TRUE').allowed, true, 'case does not matter');
  assert.equal(nul('true', { k: [] }).allowed, true, 'an empty list is absent');
  assert.equal(nul('false', { k: [] }).allowed, false);
  assert.equal(nul([]).allowed, false, 'no value at all reads as "false": the key must be present');
  assert.equal(nul([], { k: 'x' }).allowed, true);
  assert.equal(nul('yes', { k: 'x' }).allowed, true, 'anything but true means "present"');
});

test('condition operator names: qualifiers and IfExists parse strictly', () => {
  for (const bad of ['XForAnyValue:StringEquals', 'ForAnyValue:StringEquals\nfoo', 'ForAnyValue:', 'ForAnyValue:Wobble', 'stringequals', 'StringEqualsIfExist', 'StringEquals ']) assert.throws(() => ok([cond({ [bad]: { k: 'a' } })], ctxReq({ k: 'a' })), /is not a condition operator/, JSON.stringify(bad));
  assert.equal(ok([cond({ 'ForAnyValue:StringEqualsIfExists': { k: 'a' } })], ctxReq()), true);
  assert.equal(ok([cond({ 'ForAllValues:StringLike': { k: 'a*' } })], ctxReq({ k: ['ab', 'ac'] })), true);
  assert.equal(CONDITION_OPERATORS.includes('Null') && CONDITION_OPERATORS.includes('StringNotEqualsIgnoreCase') && CONDITION_OPERATORS.includes('BinaryEquals') && CONDITION_OPERATORS.includes('NumericNotEquals') && CONDITION_OPERATORS.includes('DateNotEquals') && CONDITION_OPERATORS.includes('ArnEquals') && CONDITION_OPERATORS.includes('ArnNotEquals') && CONDITION_OPERATORS.includes('StringNotLike') && CONDITION_OPERATORS.includes('DateGreaterThanEquals'), true);
});

test('string operators: each of the six, with a match and a mismatch, and the literal reading of wildcards in non-Like operators', () => {
  const t = (op: string, value: string, have: string) => ok([cond({ [op]: { k: value } })], ctxReq({ k: have }));
  assert.deepEqual([t('StringEquals', 'a', 'a'), t('StringEquals', 'a', 'A'), t('StringEquals', 'a', 'b')], [true, false, false]);
  assert.deepEqual([t('StringNotEquals', 'a', 'a'), t('StringNotEquals', 'a', 'A'), t('StringNotEquals', 'a', 'b')], [false, true, true]);
  assert.deepEqual([t('StringEqualsIgnoreCase', 'prod', 'PROD'), t('StringEqualsIgnoreCase', 'prod', 'dev')], [true, false]);
  assert.deepEqual([t('StringNotEqualsIgnoreCase', 'prod', 'PROD'), t('StringNotEqualsIgnoreCase', 'prod', 'prod'), t('StringNotEqualsIgnoreCase', 'prod', 'dev')], [false, false, true]);
  assert.deepEqual([t('StringLike', 'a*c', 'abbc'), t('StringLike', 'a*c', 'ABBC'), t('StringLike', 'a*c', 'abbd')], [true, false, false]);
  assert.deepEqual([t('StringNotLike', 'a*c', 'abbc'), t('StringNotLike', 'a*c', 'abbd'), t('StringNotLike', 'a?', 'ab'), t('StringNotLike', 'a?', 'abc')], [false, true, false, true]);
  assert.equal(t('StringEquals', 'a**b', 'a**b'), true, 'StringEquals reads * as a star, not as a wildcard');
  assert.equal(t('StringEquals', 'a*', 'abc'), false);
  assert.equal(t('StringEquals', 'a?', 'ab'), false);
  assert.equal(t('StringEquals', 'a?', 'a?'), true);
  assert.equal(t('BinaryEquals', 'SGVsbG8=', 'SGVsbG8='), true);
  assert.equal(t('BinaryEquals', 'SGVsbG8=', 'sgvsbg8='), false, 'binary values are compared exactly');
  assert.equal(t('BinaryEquals', 'SGVsbG8=', 'SGVsbG9='), false);
  assert.equal(why([cond({ StringEquals: { k: '${aws:nokey}' } })], ctxReq({ k: 'x' })).allowed, false, 'a value whose variable is missing matches nothing');
  assert.equal(ok([cond({ StringNotEquals: { k: '${aws:nokey}' } })], ctxReq({ k: 'x' })), true, 'and a negated one has nothing to differ from');
  assert.equal(ok([cond({ StringEquals: { k: ['${aws:nokey}', 'x'] } })], ctxReq({ k: 'x' })), true, 'the other values still count');
});

test('numeric operators: every comparison at its edge, NotEquals, and the exact number grammar', () => {
  const n = (op: string, want: string | number, have: string | number) => ok([cond({ [op]: { k: want } })], ctxReq({ k: have }));
  assert.deepEqual([n('NumericEquals', 5, 5), n('NumericEquals', 5, 6), n('NumericEquals', '5.0', '5')], [true, false, true]);
  assert.deepEqual([n('NumericNotEquals', 5, 5), n('NumericNotEquals', 5, 6), n('NumericNotEquals', 5, '5.0')], [false, true, false]);
  assert.deepEqual([n('NumericLessThan', 5, 4), n('NumericLessThan', 5, 5), n('NumericLessThan', 5, 6)], [true, false, false]);
  assert.deepEqual([n('NumericLessThanEquals', 5, 5), n('NumericLessThanEquals', 5, 6)], [true, false]);
  assert.deepEqual([n('NumericGreaterThan', 5, 6), n('NumericGreaterThan', 5, 5)], [true, false]);
  assert.deepEqual([n('NumericGreaterThanEquals', 5, 5), n('NumericGreaterThanEquals', 5, 4)], [true, false]);
  // the grammar: sign, decimals and exponents are numbers; hex, a bare dot, trailing text and the empty string are not
  for (const [have, want, yes] of [['+5', 5, true], ['-5', -5, true], ['5.55', 5.55, true], ['1e3', 1000, true], ['1E+3', 1000, true], ['1e-3', 0.001, true], ['1e10', 1e10, true], ['  5  ', 5, true], ['0x10', 16, false], ['.5', 0.5, false], ['5.', 5, false], ['5abc', 5, false], ['', 0, false], ['a5', 5, false], ['5e', 5, false], ['1_0', 10, false], ['Infinity', Infinity, false]] as const) assert.equal(n('NumericEquals', String(want), have), yes, `${JSON.stringify(have)} against ${want}`);
  assert.equal(n('NumericEquals', '0x10', '16'), false, 'the policy value follows the same grammar');
  assert.equal(n('NumericNotEquals', 5, 'abc'), true, 'not a number is not equal to one');
  assert.equal(n('NumericNotEquals', 'abc', 5), true);
});

test('date operators: ISO dates with offsets, epoch seconds with spaces, and every comparison', () => {
  const d = (op: string, want: string, have: string) => ok([cond({ [op]: { k: want } })], ctxReq({ k: have }));
  assert.equal(d('DateEquals', '2024-01-01T00:00:00Z', '2024-01-01T01:00:00+01:00'), true, 'an offset is honoured');
  assert.equal(d('DateEquals', '2024-01-01T00:00:00Z', ' 1704067200 '), true, 'epoch seconds, with spaces');
  assert.equal(d('DateEquals', '1704067200', '2024-01-01T00:00:00Z'), true);
  assert.equal(d('DateNotEquals', '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z'), false);
  assert.equal(d('DateNotEquals', '2024-01-01T00:00:00Z', '2024-01-02T00:00:00Z'), true);
  assert.equal(d('DateNotEquals', '2024-01-01T00:00:00Z', 'garbage'), true, 'not a date is not equal to one');
  assert.deepEqual([d('DateLessThan', '2024-06-01', '2024-05-31'), d('DateLessThan', '2024-06-01', '2024-06-01'), d('DateLessThanEquals', '2024-06-01', '2024-06-01'), d('DateLessThanEquals', '2024-06-01', '2024-06-02')], [true, false, true, false]);
  assert.deepEqual([d('DateGreaterThan', '2024-06-01', '2024-06-02'), d('DateGreaterThan', '2024-06-01', '2024-06-01'), d('DateGreaterThanEquals', '2024-06-01', '2024-06-01'), d('DateGreaterThanEquals', '2024-06-01', '2024-05-31')], [true, false, true, false]);
  assert.equal(d('DateGreaterThan', '2024-06-01', 'garbage'), false);
  assert.equal(d('DateGreaterThan', 'garbage', '2024-06-01'), false);
  assert.equal(d('DateNotEquals', 'garbage', '2024-06-01'), true);
});

test('IP addresses: octet limits, trailing junk, malformed IPv6, the IPv4 tail and the exact CIDR grammar', () => {
  assert.equal(ipInCidr('255.255.255.255', '255.255.255.0/24'), true);
  assert.equal(ipInCidr('1.2.3.255', '1.2.3.255'), true);
  for (const bad of ['256.0.0.1', '1.2.3.256', '1.2.256.3', '300.300.300.300', '1.2.3.4abc', '1.2.3.4.5', '1.2.3.4 ', ' 1.2.3.4', '1.2.3', '1..3.4', '1234.1.1.1']) assert.equal(ipInCidr(bad, '0.0.0.0/0'), false, bad);
  for (const bad of ['1:2:3', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', '1::2::3', ':::', '::1::', '1:2:3:4::5:6:7:8', '2001:xyz::1', '2001:x1::', '2001:1x::1', '12345::1', '2001:db8::g', '::ffff:1.2.3.999', '1.2.3.4::1', 'abcd', '', ':', '::1.2.3', '1:2:3:4:5:6:7:8%eth0', 'zz::1']) assert.equal(ipInCidr(bad, '::/0'), false, JSON.stringify(bad));
  assert.equal(ipInCidr('1:2:3:4:5:6:7:8', '1:2:3:4:5:6:7:8/128'), true, 'eight explicit groups');
  assert.equal(ipInCidr('1:2:3:4:5:6:7:9', '1:2:3:4:5:6:7:8/128'), false);
  assert.equal(ipInCidr('1:2:3:4:5:6:7::', '1:2:3:4:5:6:7:0/128'), true, 'a "::" can stand for one group');
  assert.equal(ipInCidr('::2:3:4:5:6:7:8', '0:2:3:4:5:6:7:8/128'), true);
  assert.equal(ipInCidr('2001:db8::1', '2001:db8::1/128'), true);
  assert.equal(ipInCidr('2001:db8::2', '2001:db8::1/128'), false, 'the last group counts');
  assert.equal(ipInCidr('2001:db8::1', '2001:db9::/32'), false);
  assert.equal(ipInCidr('::2', '::1'), false);
  assert.equal(ipInCidr('::', '::/128'), true);
  assert.equal(ipInCidr('::ffff:10.0.0.1', '::ffff:10.0.0.0/104'), true);
  assert.equal(ipInCidr('::ffff:10.0.0.1', '::ffff:11.0.0.0/104'), false);
  assert.equal(ipInCidr('::ffff:192.168.100.200', '::ffff:192.168.100.0/120'), true);
  assert.equal(ipInCidr('::ffff:192.168.100.200', '::ffff:192.168.101.0/120'), false);
  assert.equal(ipInCidr('::ffff:192.168.100.200', '::ffff:c0a8:64c8/128'), true, 'the tail is the last two groups');
  assert.equal(ipInCidr('::1', '::1/128'), true);
  // prefix lengths
  assert.equal(ipInCidr('10.0.0.1', '10.0.0.0/8'), true);
  assert.equal(ipInCidr('11.0.0.1', '10.0.0.0/8'), false);
  assert.equal(ipInCidr('10.255.255.255', '10.0.0.5/8'), true, 'host bits in the block are ignored');
  assert.equal(ipInCidr('10.0.0.1', '10.0.0.1/032'), true);
  assert.equal(ipInCidr('10.0.0.2', '10.0.0.1/31'), false);
  assert.equal(ipInCidr('10.0.0.0', '10.0.0.1/31'), true);
  assert.equal(ipInCidr('::1', '::1/129'), false);
  assert.equal(ipInCidr('::1', '::/128'), false);
  for (const bits of ['/ 8', '/8 ', '/+8', '/-8', '/8x', '/1e1', '/0x8', '/', '/8/8', '/8.0']) assert.equal(ipInCidr('10.0.0.1', `10.0.0.0${bits}`), false, bits);
  assert.equal(ipInCidr('10.0.0.1', ''), false);
});

test('IpAddress conditions fail closed on junk, NotIpAddress on a junk address is the caller\'s problem to see', () => {
  const office = cond({ IpAddress: { 'aws:SourceIp': '10.0.0.0/8' } });
  for (const bad of ['10.0.0.1.1', '10.0.0.256', 'localhost', '', '10.0.0.1/8']) assert.equal(ok([office], ctxReq({ 'aws:SourceIp': bad })), false, bad);
  assert.equal(ok([office], ctxReq({ 'aws:SourceIp': ['10.0.0.1', '10.0.0.2'] })), false, 'two addresses and no set operator');
  assert.equal(ok([cond({ 'ForAllValues:IpAddress': { 'aws:SourceIp': '10.0.0.0/8' } })], ctxReq({ 'aws:SourceIp': ['10.0.0.1', '10.0.0.2'] })), true);
  assert.equal(ok([cond({ 'ForAllValues:IpAddress': { 'aws:SourceIp': '10.0.0.0/8' } })], ctxReq({ 'aws:SourceIp': ['10.0.0.1', '11.0.0.2'] })), false);
});

test('ARN operators: every part is matched on its own and wildcards stay inside their part', () => {
  const arn = (op: string, pattern: string | string[], have: string) => ok([cond({ [op]: { k: pattern } })], ctxReq({ k: have }));
  const role = 'arn:aws:iam::123456789012:role/dev-alice';
  assert.deepEqual([arn('ArnLike', 'arn:aws:iam::*:role/dev-*', role), arn('ArnLike', 'arn:aws:iam::*:user/*', role), arn('ArnLike', 'arn:*:iam::123456789012:role/*', role), arn('ArnLike', 'arn:aws:iam::12345678901?:role/*', role)], [true, false, true, true]);
  assert.deepEqual([arn('ArnEquals', role, role), arn('ArnEquals', 'arn:aws:iam::*:role/*', role), arn('ArnEquals', 'arn:aws:iam::999999999999:role/*', role)], [true, true, false]);
  assert.deepEqual([arn('ArnNotEquals', role, role), arn('ArnNotEquals', 'arn:aws:iam::999999999999:role/*', role), arn('ArnNotLike', role, role), arn('ArnNotLike', 'arn:aws:s3:::*', role)], [false, true, false, true]);
  assert.equal(arn('ArnLike', 'arn:aws:s3:::*', 'arn:aws:s3:::bucket/key'), true);
  assert.equal(arn('ArnLike', 'arn:aws:s3:::bucket/*', 'arn:aws:s3:::bucket/a:b:c'), true, 'colons inside the resource part');
  assert.equal(arn('ArnLike', 'arn:aws:s3:::bucket/a:b:c', 'arn:aws:s3:::bucket/a:b:c'), true);
  assert.equal(arn('ArnLike', 'arn:aws:s3:::bucket/a:b:c', 'arn:aws:s3:::bucket/a:b:d'), false);
  assert.equal(arn('ArnLike', 'arn:aws:sns:us-east-1:123456789012:topic:sub*', 'arn:aws:sns:us-east-1:123456789012:topic:subscription'), true);
  assert.equal(arn('ArnLike', 'arn:aws:sns:us-east-1:123456789012:topic:sub*', 'arn:aws:sns:us-east-1:123456789012:topic:other'), false);
  assert.equal(arn('ArnLike', 'arn:aws:s3:::*', 'arn:aws:s3'), false, 'a value that is not a full ARN');
  assert.equal(arn('ArnLike', 'arn:aws', 'arn:aws:s3:::b'), false, 'a pattern that is not a full ARN matches nothing');
  assert.equal(arn('ArnLike', 'arn:*', 'arn:aws:s3:::b'), false);
  assert.equal(arn('ArnLike', 'arn:aws:s3:::b', 'arn:aws:s3:::b:c'), false);
  assert.equal(arn('ArnLike', 'arn:aws:s3:::*', 'xarn:aws:s3:::b'), false);
  assert.equal(arn('ArnLike', 'arn:aws:*:::b', 'arn:aws:s3:eu::b'), false, 'a star in one part does not reach into the next');
  assert.equal(arn('ArnLike', ['arn:aws:s3:::a', 'arn:aws:s3:::b*'], 'arn:aws:s3:::bk'), true);
  assert.equal(arn('ArnLike', 'arn:aws:iam::${aws:username}:role/x', 'arn:aws:iam::bob:role/x'), false, 'no username in the request');
  assert.equal(ok([cond({ ArnLike: { k: 'arn:aws:iam::${aws:username}:role/*' } })], ctxReq({ k: 'arn:aws:iam::bob:role/x', 'aws:username': 'bob' })), true);
  assert.equal(ok([cond({ ArnLike: { k: 'arn:aws:iam::${aws:username}:role/*' } })], ctxReq({ k: 'arn:aws:iam::eve:role/x', 'aws:username': 'bob' })), false);
  assert.equal(ok([cond({ ArnLike: { k: 'arn:aws:iam::${aws:username}:role/*' } })], ctxReq({ k: 'arn:aws:iam::bob:role/x', 'aws:username': '*' })), false, 'a username of * is literal');
});

test('set operators and negation across several values', () => {
  const t = (op: string, want: string[], have: string | string[]) => ok([cond({ [op]: { k: want } })], ctxReq({ k: have }));
  assert.equal(t('StringNotEquals', ['a', 'b'], 'c'), true);
  assert.equal(t('StringNotEquals', ['a', 'b'], 'b'), false);
  assert.equal(t('StringNotLike', ['a*', 'b*'], 'bz'), false);
  assert.equal(t('StringNotLike', ['a*', 'b*'], 'cz'), true);
  assert.equal(t('ForAnyValue:StringNotEquals', ['a'], ['a', 'b']), true, 'b differs');
  assert.equal(t('ForAllValues:StringNotEquals', ['a'], ['a', 'b']), false, 'a does not differ');
  assert.equal(t('ForAllValues:StringLike', ['a*', 'b*'], ['ax', 'by']), true);
  assert.equal(t('ForAllValues:StringLike', ['a*', 'b*'], ['ax', 'cy']), false);
  assert.equal(t('ForAnyValue:StringLike', ['a*'], ['cx', 'ay']), true);
  assert.equal(t('ForAnyValue:StringLike', ['a*'], []), false);
});

test('a statement is either valid or refused: no Action means no statement, and an odd Effect cannot hide a Deny', () => {
  const req = { action: 's3:GetObject', resource: 'r' };
  assert.throws(() => evaluate({ policies: [{ Statement: { Effect: 'Allow', Resource: '*' } as never }] }, req), (e: unknown) => e instanceof PolicyError && /Action or NotAction/.test((e as Error).message));
  assert.throws(() => evaluate({ policies: [{ Statement: [{ Effect: 'Allow', Action: '*', Resource: '*' }, { Effect: 'Deny', Resource: '*' } as never] }] }, req), /policy\[0\] statement 1.*Action or NotAction/);
  assert.throws(() => evaluate({ policies: [], boundaries: [[{ Statement: { Effect: 'Allow', Resource: '*' } as never }]] }, req), /boundary0\[0\] statement 0/);
  for (const effect of ['deny', 'DENY', 'Denied', undefined, 5]) assert.throws(() => evaluate({ policies: [{ Statement: { Effect: effect, Action: '*', Resource: '*' } as never }] }, req), /Effect must be "Allow" or "Deny"/, String(effect));
  assert.equal(ok([allow({ Action: '*' }), { Statement: { Effect: 'Deny', NotAction: 'iam:*', Resource: '*' } }], req), false, 'NotAction alone is a statement');
});

test('NotAction and NotResource: any listed pattern excludes, action matching ignores case, variables are substituted in NotResource', () => {
  const na = allow({ NotAction: ['iam:*', 's3:Delete*'] });
  assert.equal(ok([na], { action: 's3:GetObject', resource: 'r' }), true);
  assert.equal(ok([na], { action: 's3:DeleteObject', resource: 'r' }), false, 'the second pattern excludes');
  assert.equal(ok([na], { action: 'iam:CreateUser', resource: 'r' }), false, 'the first pattern excludes');
  assert.equal(ok([allow({ NotAction: 'S3:GETOBJECT' })], { action: 's3:GetObject', resource: 'r' }), false, 'case-insensitive');
  const nr = allow({ Action: 's3:*', Resource: undefined, NotResource: ['arn:aws:s3:::vault/*', 'arn:aws:s3:::home/${aws:username}/*'] } as never);
  assert.equal(ok([nr], get('arn:aws:s3:::pub/x', { 'aws:username': 'alice' })), true);
  assert.equal(ok([nr], get('arn:aws:s3:::vault/x', { 'aws:username': 'alice' })), false);
  assert.equal(ok([nr], get('arn:aws:s3:::home/alice/x', { 'aws:username': 'alice' })), false, 'the variable is substituted');
  assert.equal(ok([nr], get('arn:aws:s3:::home/bob/x', { 'aws:username': 'alice' })), true);
  assert.equal(why([nr], get('arn:aws:s3:::vault/x')).trace[0]!.why, 'resource is excluded by NotResource');
  const denyNot = deny({ Action: 's3:*', Resource: undefined, NotResource: 'arn:aws:s3:::public/*' } as never);
  assert.equal(ok([allow({ Action: '*' }), denyNot], get('arn:aws:s3:::private/x')), false, 'a Deny with NotResource covers everything else');
  assert.equal(ok([allow({ Action: '*' }), denyNot], get('arn:aws:s3:::public/x')), true);
});

test('principals: a caller as a string or a map, several identities, several allowed values, wildcards and account ids', () => {
  const rp = (s: Partial<Statement>): Policy => ({ Statement: { Effect: 'Allow', Action: 's3:GetObject', Resource: '*', ...s } });
  const a = 'arn:aws:iam::123456789012:user/alice';
  const b = 'arn:aws:iam::123456789012:user/bob';
  const call = (p: Policy, principal?: Request['principal']) => evaluate({ policies: [p] }, { action: 's3:GetObject', resource: 'r', ...(principal !== undefined ? { principal } : {}) });
  assert.equal(call(rp({ Principal: { AWS: a } }), { AWS: a }).allowed, true, 'a map caller');
  assert.equal(call(rp({ Principal: { AWS: a } }), { AWS: b, Federated: a }).allowed, true, 'any one of the caller\'s identities may match');
  assert.equal(call(rp({ Principal: { AWS: [b, a] } }), a).allowed, true, 'any one of the allowed values may match');
  assert.equal(call(rp({ Principal: { AWS: [b, 'arn:aws:iam::123456789012:user/carol'] } }), a).allowed, false);
  assert.equal(call(rp({ Principal: { AWS: '*' } }), a).allowed, true);
  assert.equal(call(rp({ Principal: { Service: '*' } }), 'anything').allowed, true);
  assert.equal(call(rp({ Principal: { AWS: 'x123456789012' } }), 'arn:aws:iam::x123456789012:user/a').allowed, false, 'an account id is twelve digits and nothing else');
  assert.equal(call(rp({ Principal: { AWS: '1234567890123' } }), 'arn:aws:iam::1234567890123:user/a').allowed, false);
  assert.equal(call(rp({ Principal: { AWS: '123456789012' } }), 'arn:aws:iam::123456789012:user/a').allowed, true);
  assert.equal(call(rp({ Principal: { AWS: '123456789012' } }), 'arn:aws:iam::1234567890120:user/a').allowed, false);
  assert.equal(call(rp({ Principal: { AWS: '123456789012' } }), 'arn:aws:iam::123456789012').allowed, false, 'not a user of that account');
  assert.equal(call(rp({ Principal: { AWS: a } })).trace[0]!.why, 'principal did not match');
  assert.equal(call(rp({ NotPrincipal: { AWS: [a, b] } }), b).trace[0]!.why, 'principal is excluded by NotPrincipal');
  assert.equal(call(rp({ NotPrincipal: { AWS: [a, b] } }), { AWS: 'arn:aws:iam::1:user/z', Federated: b }).allowed, false);
  assert.equal(call(rp({ NotPrincipal: { AWS: a } })).allowed, true, 'an anonymous caller is not the excluded one');
  assert.equal(call({ Statement: { Effect: 'Deny', Action: 's3:GetObject', Resource: '*', NotPrincipal: { AWS: a } } }, b).reason, 'explicit-deny', 'a Deny that exempts only alice denies bob');
  assert.equal(call({ Statement: { Effect: 'Deny', Action: 's3:GetObject', Resource: '*', NotPrincipal: { AWS: a } } }, a).reason, 'implicit-deny');
});

test('decisions: every field of the answer, with and without Sids, with several matches, and for any boundary set', () => {
  const a: Policy = { Statement: [{ Effect: 'Allow', Action: 's3:*', Resource: '*' }, { Sid: 'Second', Effect: 'Allow', Action: 's3:Get*', Resource: '*' }] };
  const d1 = evaluate({ policies: [a] }, get('r'));
  assert.equal(d1.allowed, true);
  assert.equal(d1.reason, 'allowed');
  assert.equal(d1.explanation, 'allowed by policy[0] statement 0, policy[0] statement 1 (Second)');
  assert.deepEqual(d1.trace.map((t) => [t.source, t.statement, t.sid, t.effect, t.matched, t.why]), [['policy[0]', 0, undefined, 'Allow', true, 'allow applies'], ['policy[0]', 1, 'Second', 'Allow', true, 'allow applies']]);
  assert.equal('sid' in d1.trace[0]!, false);
  assert.deepEqual(d1.matched, d1.trace);
  const dd: Policy = { Statement: [{ Effect: 'Deny', Action: 's3:*', Resource: '*' }, { Sid: 'Also', Effect: 'Deny', Action: 's3:Get*', Resource: '*' }, { Effect: 'Allow', Action: '*', Resource: '*' }] };
  const d2 = evaluate({ policies: [dd] }, get('arn:aws:s3:::b/k'));
  assert.equal(d2.explanation, 'denied: policy[0] statement 0, policy[0] statement 1 (Also) explicitly denies s3:GetObject on arn:aws:s3:::b/k');
  assert.deepEqual(d2.matched.map((m) => [m.effect, m.why]), [['Deny', 'deny applies'], ['Deny', 'deny applies']]);
  assert.deepEqual(d2.trace.map((t) => t.matched), [true, true, true]);
  assert.equal(d2.trace[2]!.why, 'allow applies');
  // boundaries: the trace names them, their allows are part of the answer, and the first short one is reported
  const wide = allow({ Action: '*' });
  const s3 = allow({ Action: 's3:*' });
  const logs = allow({ Action: 'logs:*' });
  const ok0 = evaluate({ policies: [wide], boundaries: [[s3], [s3]] }, get('r'));
  assert.equal(ok0.reason, 'allowed');
  assert.deepEqual(ok0.trace.map((t) => t.source), ['policy[0]', 'boundary0[0]', 'boundary1[0]']);
  assert.deepEqual(ok0.matched.map((m) => m.source), ['policy[0]', 'boundary0[0]', 'boundary1[0]'], 'the boundary allows are part of what matched');
  assert.equal(ok0.explanation, 'allowed by policy[0] statement 0');
  const first = evaluate({ policies: [wide], boundaries: [[logs], [s3]] }, get('r'));
  assert.equal(first.reason, 'boundary-no-allow');
  assert.match(first.explanation, /boundary set 0 does not/);
  assert.deepEqual(first.matched.map((m) => m.source), ['policy[0]']);
  const two = evaluate({ policies: [wide, s3], boundaries: [[logs]] }, get('r'));
  assert.equal(two.explanation, 'denied: policy[0] statement 0, policy[1] statement 0 allows it, but boundary set 0 does not');
  const empty = evaluate({ policies: [wide], boundaries: [[]] }, get('r'));
  assert.equal(empty.reason, 'boundary-no-allow', 'an empty boundary set allows nothing');
  const noB = evaluate({ policies: [wide], boundaries: [] }, get('r'));
  assert.equal(noB.reason, 'allowed');
  // a deny in a boundary names its set, and a boundary deny wins over every allow
  const bd = evaluate({ policies: [wide], boundaries: [[s3, deny({ Action: 's3:Get*', Sid: 'B' })]] }, get('r'));
  assert.equal(bd.reason, 'explicit-deny');
  assert.equal(bd.explanation, 'denied: boundary0[1] statement 0 (B) explicitly denies s3:GetObject on r');
});

test('requests: the action grammar is anchored and the resource may hold no control characters', () => {
  for (const action of [' s3:GetObject', 's3:GetObject ', 's3:GetObject\n', 's3:Get-Object', 's3:Get*', 's3:Get?', 's3 :GetObject', ':GetObject', 's3:', 's3:Get:Object', 's3:GetObject!', '!s3:GetObject', 's3:Get Object']) assert.throws(() => evaluate({ policies: [] }, { action, resource: 'r' }), /is not an action/, JSON.stringify(action));
  assert.equal(evaluate({ policies: [] }, { action: 'my-svc2:Get_Object9', resource: 'r' }).reason, 'implicit-deny');
  for (const resource of ['a\u0000b', 'a\nb', 'a\u001fb', '\tx']) assert.throws(() => evaluate({ policies: [] }, { action: 's3:GetObject', resource }), /without control characters/);
  assert.equal(evaluate({ policies: [] }, { action: 's3:GetObject', resource: 'a b ~ é' }).reason, 'implicit-deny');
});

test('validation: size is counted without whitespace and the limit is inclusive', () => {
  const doc = { Statement: { Effect: 'Allow', Action: 's3:Get Object', Resource: '*' } };
  const size = JSON.stringify(doc).replace(/\s+/g, '').length;
  assert.deepEqual(validatePolicy(doc, { maxChars: size }).filter((p) => /characters/.test(p)), []);
  assert.deepEqual(validatePolicy(doc, { maxChars: size - 1 }).filter((p) => /characters/.test(p)), [`the policy is ${size} characters; the limit is ${size - 1}`]);
  const spaced = { Statement: { Effect: 'Allow', Action: 's3:*', Resource: '*', Sid: 'a' } };
  const s2 = JSON.stringify(spaced).length;
  assert.deepEqual(validatePolicy(spaced, { maxChars: s2 }), []);
  assert.match(validatePolicy({ Statement: { Effect: 'Allow', Action: '*', Resource: '*' } }, { maxChars: 1 })[0]!, /the policy is \d+ characters; the limit is 1$/);
  assert.deepEqual(validatePolicy({ Statement: { Effect: 'Allow', Action: '*', Resource: 'arn:' + 'x'.repeat(19_000) } }), []);
  assert.match(validatePolicy({ Statement: { Effect: 'Allow', Action: '*', Resource: 'arn:' + 'x'.repeat(20_000) } })[0]!, /limit is 20000/);
});

test('validation: versions, statement counts and what counts as a statement', () => {
  const st = { Effect: 'Allow', Action: 's3:*', Resource: '*' };
  assert.deepEqual(validatePolicy({ Version: '2008-10-17', Statement: st }), []);
  assert.deepEqual(validatePolicy({ Version: '2012-10-17', Statement: st }), []);
  assert.deepEqual(validatePolicy({ Statement: st }), []);
  assert.deepEqual(validatePolicy({ Version: '2012-10-18', Statement: st }), ['Version "2012-10-18" is not 2012-10-17 or 2008-10-17']);
  assert.deepEqual(validatePolicy({ Version: 2012, Statement: st }), ['Version "2012" is not 2012-10-17 or 2008-10-17']);
  assert.deepEqual(validatePolicy(null), ['a policy is a JSON object']);
  assert.deepEqual(validatePolicy([]), ['a policy is a JSON object']);
  assert.deepEqual(validatePolicy(5), ['a policy is a JSON object']);
  assert.deepEqual(validatePolicy({}), ['Statement is required and cannot be empty']);
  assert.deepEqual(validatePolicy({ Statement: [] }), ['Statement is required and cannot be empty']);
  assert.deepEqual(validatePolicy({ Statement: Array(100).fill(st) }), []);
  assert.deepEqual(validatePolicy({ Statement: Array(101).fill(st) }), ['more than 100 statements']);
  assert.deepEqual(validatePolicy({ Statement: [st, st, st] }, { maxStatements: 3 }), []);
  assert.deepEqual(validatePolicy({ Statement: [st, st, st] }, { maxStatements: 2 }), ['more than 2 statements']);
  assert.deepEqual(validatePolicy({ Statement: ['x', null, [], 5, st] }), ['Statement 0: must be an object', 'Statement 1: must be an object', 'Statement 2: must be an object', 'Statement 3: must be an object']);
  assert.deepEqual(validatePolicy({ Statement: [st, { ...st, Effect: 'Deny' }] }), [], 'Deny is a valid effect, and statements without a Sid never clash');
  assert.deepEqual(validatePolicy({ Statement: [st, { ...st, Sid: 'One' }, { ...st, Sid: 'Two' }, { ...st }] }), []);
  assert.deepEqual(validatePolicy({ Statement: { ...st, Effect: 'deny' } }), ['Statement 0: Effect must be "Allow" or "Deny"']);
  assert.deepEqual(validatePolicy({ Statement: { Action: 's3:*', Resource: '*' } }), ['Statement 0: Effect must be "Allow" or "Deny"']);
  assert.deepEqual(validatePolicy({ Statement: [st, { ...st, Sid: 'a-b' }] }), ['Statement 1: Sid "a-b" may only have letters and digits']);
  assert.deepEqual(validatePolicy({ Statement: [{ ...st, Sid: 'A1' }, { ...st, Sid: 'A1' }] }), ['Statement 1: Sid "A1" is used twice']);
});

test('validation: Action, NotAction, Resource, NotResource, Principal and NotPrincipal, one rule at a time', () => {
  const base = { Effect: 'Allow', Action: 's3:*', Resource: '*' };
  const v = (s: Record<string, unknown>, o?: Parameters<typeof validatePolicy>[1]) => validatePolicy({ Statement: s }, o);
  assert.deepEqual(v({ Effect: 'Allow', NotAction: 's3:*', Resource: '*' }), []);
  assert.deepEqual(v({ Effect: 'Allow', Resource: '*' }), ['Statement 0: give exactly one of Action and NotAction']);
  assert.deepEqual(v({ ...base, NotAction: 'iam:*' }), ['Statement 0: give exactly one of Action and NotAction']);
  assert.deepEqual(v({ Effect: 'Allow', Action: 's3:*', NotResource: 'arn:aws:s3:::x' }), []);
  assert.deepEqual(v({ ...base, NotResource: 'arn:aws:s3:::x' }), ['Statement 0: give only one of Resource and NotResource']);
  assert.deepEqual(v({ Effect: 'Allow', Action: 's3:*' }), ['Statement 0: Resource or NotResource is required']);
  assert.deepEqual(v({ Effect: 'Allow', Action: 's3:*' }, { kind: 'resource', maxChars: 1000 }), ['Statement 0: Principal or NotPrincipal is required in a resource policy']);
  assert.deepEqual(v({ ...base, Principal: '*' }, { kind: 'resource' }), []);
  assert.deepEqual(v({ ...base, NotPrincipal: { AWS: 'x' } }, { kind: 'resource' }), []);
  assert.deepEqual(v({ Effect: 'Allow', Action: 's3:*', Principal: '*' }, { kind: 'resource' }), [], 'a resource policy need not name a Resource here');
  assert.deepEqual(v({ ...base, Principal: '*', NotPrincipal: { AWS: 'x' } }, { kind: 'resource' }), ['Statement 0: give only one of Principal and NotPrincipal']);
  assert.deepEqual(v({ ...base, Principal: '*' }), ['Statement 0: an identity policy has no Principal']);
  assert.deepEqual(v({ ...base, NotPrincipal: '*' }), ['Statement 0: an identity policy has no Principal']);
  assert.deepEqual(v({ ...base, Principal: '*' }, { kind: 'identity' }), ['Statement 0: an identity policy has no Principal']);
  for (const a of ['s3:Get Object', ' s3:Get', 's3:Get!', 'nocolon', 's3:', ':Get', 's3:Get:More']) assert.deepEqual(v({ ...base, Action: a }), [`Statement 0: Action "${a}" is not "service:Action" or "*"`], a);
  assert.deepEqual(v({ ...base, NotAction: undefined, Action: ['s3:Get*', 'my-svc:Do_It?', '*'] }), []);
  assert.deepEqual(v({ ...base, Action: [['s3:GetObject']] }), ['Statement 0: Action "s3:GetObject" is not "service:Action" or "*"'], 'a nested list is not an action');
  assert.deepEqual(v({ ...base, Action: 5 }), ['Statement 0: Action "5" is not "service:Action" or "*"']);
  assert.deepEqual(v({ ...base, Resource: [5] }), ['Statement 0: Resource must be strings']);
  assert.deepEqual(v({ ...base, Resource: undefined, NotResource: [{}] }), ['Statement 0: NotResource must be strings']);
  assert.deepEqual(v({ ...base, Resource: 'bucket' }), ['Statement 0: Resource "bucket" is not "*" or an ARN']);
  assert.deepEqual(v({ ...base, Resource: ['arn:aws:s3:::a', 'arn:aws:s3:::b/${aws:username'] }), ['Statement 0: Resource "arn:aws:s3:::b/${aws:username" has an unclosed variable']);
  assert.deepEqual(v({ ...base, Resource: 'arn:aws:s3:::b/${aws:username}' }), []);
});

test('validation: conditions must be objects of operators with keys, and IP operators must hold addresses', () => {
  const base = { Effect: 'Allow', Action: 's3:*', Resource: '*' };
  const v = (c: unknown) => validatePolicy({ Statement: { ...base, Condition: c } });
  for (const bad of ['x', null, [], 5, true]) assert.deepEqual(v(bad), ['Statement 0: Condition must be an object of operators'], JSON.stringify(bad));
  for (const bad of ['x', null, [], 5, {}]) assert.deepEqual(v({ StringEquals: bad }), ['Statement 0: StringEquals needs keys with values'], JSON.stringify(bad));
  assert.deepEqual(v({}), [], 'no operators is no condition');
  assert.deepEqual(v({ StringEquals: { 'aws:username': 'alice-not-an-ip' } }), [], 'only IP operators hold addresses');
  assert.deepEqual(v({ StringLike: { k: 'x' }, Bool: { k: 'true' } }), []);
  assert.deepEqual(v({ IpAddress: { k: ['10.0.0.0/8', '2001:db8::/32', '1.2.3.4'] } }), []);
  assert.deepEqual(v({ NotIpAddress: { k: 'bad' } }), ['Statement 0: NotIpAddress k: "bad" is not an address or CIDR block']);
  assert.deepEqual(v({ IpAddressIfExists: { k: 'bad' } }), ['Statement 0: IpAddressIfExists k: "bad" is not an address or CIDR block']);
  assert.deepEqual(v({ NotIpAddressIfExists: { k: 'bad' } }), ['Statement 0: NotIpAddressIfExists k: "bad" is not an address or CIDR block']);
  assert.deepEqual(v({ IpAddress: { k: 5 } }), ['Statement 0: IpAddress k: "5" is not an address or CIDR block']);
  assert.deepEqual(v({ IpAddress: { k: ['10.0.0.0/8', '10.0.0.0/33'] } }), ['Statement 0: IpAddress k: "10.0.0.0/33" is not an address or CIDR block']);
  assert.deepEqual(v({ Wobble: { k: 'x' } }), ['Statement 0: "Wobble" is not a condition operator']);
  assert.deepEqual(v({ Wobble: 5, StringEquals: { k: 'x' } }), ['Statement 0: "Wobble" is not a condition operator'], 'a bad operator is reported once and not also as empty');
});

test('an IPv4 tail only counts at the very end, and a colon-less ARN part is not glued to its neighbour', () => {
  assert.equal(ipInCidr('::1.2.3.4:', '::/0'), false, 'a trailing colon after an IPv4-looking group');
  assert.equal(ipInCidr('::1.2.3.4', '::102:304/128'), true);
  assert.equal(ipInCidr('::1.2.3.4', '::102:305/128'), false);
  const arn = (op: string, pattern: string, have: string) => ok([cond({ [op]: { k: pattern } })], ctxReq({ k: have }));
  assert.equal(arn('ArnLike', 'arn:aws:s3:::bucket/a:b', 'arn:aws:s3:::bucket/ab'), false, 'colons inside the last part are kept');
  assert.equal(arn('ArnLike', 'arn:aws:s3:::bucket/ab', 'arn:aws:s3:::bucket/a:b'), false);
  assert.equal(arn('ArnNotEquals', 'arn:aws:iam::*:role/*', 'arn:aws:iam::123456789012:role/x'), false, 'ArnNotEquals reads wildcards like ArnLike');
  assert.equal(arn('ArnNotEquals', 'arn:aws:iam::*:user/*', 'arn:aws:iam::123456789012:role/x'), true);
  assert.equal(arn('ArnEquals', 'arn:aws:iam::*:role/*', 'arn:aws:iam::123456789012:role/x'), true);
  const d = evaluate({ policies: [] }, get('r'));
  assert.deepEqual(d.matched, []);
  assert.deepEqual(evaluate({ policies: [allow({ Action: 'ec2:*' })] }, get('r')).matched, [], 'an implicit deny matched nothing');
});
