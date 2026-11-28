import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CertError, CertStore, buildChain, certificateCoversHost, nameKey, nameToString, normalizeHost, parseCertificate, parseIp, parsePem, verifySignature } from './index.ts';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { Certificate } from './index.ts';

// Generated once with OpenSSL; every certificate here is a throwaway test certificate.
export const PEM = {
  ca: `-----BEGIN CERTIFICATE-----
MIIB0DCCAXagAwIBAgIBATAKBggqhkjOPQQDAjA/MQswCQYDVQQGEwJVUzEWMBQG
A1UECgwNRXhhbXBsZSBUcnVzdDEYMBYGA1UEAwwPRXhhbXBsZSBSb290IENBMB4X
DTI2MTEyODA2NDk1MVoXDTM2MTEyNTA2NDk1MVowPzELMAkGA1UEBhMCVVMxFjAU
BgNVBAoMDUV4YW1wbGUgVHJ1c3QxGDAWBgNVBAMMD0V4YW1wbGUgUm9vdCBDQTBZ
MBMGByqGSM49AgEGCCqGSM49AwEHA0IABI0DXcPRwMXxQ14obQw2VTgc71tyUpKZ
kWsxvl37gBZDRrPWdMvS9qHG7Tv6swo/FavGVyXgVrP3IXYznUfTBnqjYzBhMB8G
A1UdIwQYMBaAFC0eqNIFuEyCZivxF89crzoMURK+MA8GA1UdEwEB/wQFMAMBAf8w
DgYDVR0PAQH/BAQDAgEGMB0GA1UdDgQWBBQtHqjSBbhMgmYr8RfPXK86DFESvjAK
BggqhkjOPQQDAgNIADBFAiAIxfD/UaF7JwZgXA/OuL4p7QcFswvJNZZujGgMJRbl
CgIhAKYqbBRoECqFt+cejmpIZo3FhQ/4D5fkXrryTVxMKBsN
-----END CERTIFICATE-----
`,
  int: `-----BEGIN CERTIFICATE-----
MIIB1zCCAX6gAwIBAgIBAjAKBggqhkjOPQQDAjA/MQswCQYDVQQGEwJVUzEWMBQG
A1UECgwNRXhhbXBsZSBUcnVzdDEYMBYGA1UEAwwPRXhhbXBsZSBSb290IENBMB4X
DTI2MTEyODA2NDk1MloXDTMxMTEwMjA2NDk1MlowRDELMAkGA1UEBhMCVVMxFjAU
BgNVBAoMDUV4YW1wbGUgVHJ1c3QxHTAbBgNVBAMMFEV4YW1wbGUgSXNzdWluZyBD
QSAxMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAECCw1w08ZW+Q7jklDizWvL7Ut
Iod1FXhLqbyVKCzyOUOs9ylOEkjQ+2AWSd4513Ovp5BrGyUPLS65A9uxpOMAWKNm
MGQwEgYDVR0TAQH/BAgwBgEB/wIBADAOBgNVHQ8BAf8EBAMCAQYwHQYDVR0OBBYE
FKnVKnfH4aiQX73M/n3XRZmsYIi7MB8GA1UdIwQYMBaAFC0eqNIFuEyCZivxF89c
rzoMURK+MAoGCCqGSM49BAMCA0cAMEQCID4bUnIr1n3w+4SVEpCKp0z+Fl8LcCdO
C5awI5xAnxbkAiARsrV9NQi8LUyczo/vCqpw5W0Aubur0ATR48OwK0Ge6A==
-----END CERTIFICATE-----
`,
  leaf: `-----BEGIN CERTIFICATE-----
MIIDjDCCAzKgAwIBAgIBAzAKBggqhkjOPQQDAjBEMQswCQYDVQQGEwJVUzEWMBQG
A1UECgwNRXhhbXBsZSBUcnVzdDEdMBsGA1UEAwwURXhhbXBsZSBJc3N1aW5nIENB
IDEwHhcNMjYxMTI4MDY0OTUyWhcNMjcwMjI2MDY0OTUyWjAaMRgwFgYDVQQDDA93
d3cuZXhhbXBsZS5jb20wggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQCt
8NJMKrD6gwN4pZVBkk+LS+oy25/x4nMCtYGtAlnMFCWRyWd1YYSx0rKc6gDr9ldk
9oczjNWyUFGE6Y9Gtm9oZt+OMvjNwXTLoEc+MD7G8LFqV0e++rg1Ak19EGOc24Q6
GxjHOWvMiNZ1ZnaVaMGJzFUB8wVr5cdquc9+TiXne0mMEZJEj6/2dm0V5kywYeq2
GBPrism5cCXoAUGE0wMGJ0CaJYWWuUXQuVs4iZjiZkWkPJYeuvjGTnRrJqVsJWJD
O/0NpMC7kBghLLvHWuXLISCcUysZ0XrGcOrhXgTDL4IGpyIQIC28UoMkeZbwNW+6
7KM/O5kOSb7H6wbLEASNAgMBAAGjggFyMIIBbjAMBgNVHRMBAf8EAjAAMA4GA1Ud
DwEB/wQEAwIFoDAdBgNVHSUEFjAUBggrBgEFBQcDAQYIKwYBBQUHAwIweQYDVR0R
BHIwcIIPd3d3LmV4YW1wbGUuY29tggtleGFtcGxlLmNvbYIRKi5hcGkuZXhhbXBs
ZS5jb22HBMAAAgqHECABDbgAAAAAAAAAAAAAAAGBD29wc0BleGFtcGxlLmNvbYYU
aHR0cHM6Ly9leGFtcGxlLmNvbS8wHQYDVR0OBBYEFFE0RPotfGK+FkGMQN/1RaYL
xEy2MB8GA1UdIwQYMBaAFKnVKnfH4aiQX73M/n3XRZmsYIi7MGEGCCsGAQUFBwEB
BFUwUzAjBggrBgEFBQcwAYYXaHR0cDovL29jc3AuZXhhbXBsZS5jb20wLAYIKwYB
BQUHMAKGIGh0dHA6Ly9jZXJ0cy5leGFtcGxlLmNvbS9pbnQuY3J0MBEGCCsGAQUF
BwEYBAUwAwIBBTAKBggqhkjOPQQDAgNIADBFAiEApUkJZnUTjN8aVi6Ifo5BMKDJ
wkl47wgFonOMWkfNlKUCICWgA0rKhXIYyO1CajJbYpY9IddQeuJdJsYa3nfQgYEI
-----END CERTIFICATE-----
`,
  other: `-----BEGIN CERTIFICATE-----
MIIBjDCCATOgAwIBAgIUTL/SHpvb8P5tbgjcCojQlAgxYUswCgYIKoZIzj0EAwIw
HDEaMBgGA1UEAwwRT3RoZXIgU2VsZiBTaWduZWQwHhcNMjYxMTI4MDY0OTUyWhcN
MjYxMjI4MDY0OTUyWjAcMRowGAYDVQQDDBFPdGhlciBTZWxmIFNpZ25lZDBZMBMG
ByqGSM49AgEGCCqGSM49AwEHA0IABOEKgSjHGn8+No+65ff60BzzslJDlXwZ0w6l
8kc5P/+vzDgxy3Ncj6MAqUr0b+cftwAVFQy/FsQe8PWv2O5rb8qjUzBRMB0GA1Ud
DgQWBBRpBMxbT5vtS+KFJEMXCVSh31xPcTAfBgNVHSMEGDAWgBRpBMxbT5vtS+KF
JEMXCVSh31xPcTAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0cAMEQCICja
lgRv0ZutKtgvIlhM9HSM9GW0HzoL3euNOUhq/1t2AiANtf8EjDB5hxFtNXQuUeYN
ioxoS8rWpNXT0DQdPoAOiw==
-----END CERTIFICATE-----
`,
  fakeint: `-----BEGIN CERTIFICATE-----
MIIB2zCCAYCgAwIBAgIBCTAKBggqhkjOPQQDAjBEMQswCQYDVQQGEwJVUzEWMBQG
A1UECgwNRXhhbXBsZSBUcnVzdDEdMBsGA1UEAwwURXhhbXBsZSBJc3N1aW5nIENB
IDEwHhcNMjYxMTI4MDY1MDAxWhcNMzExMTAyMDY1MDAxWjBEMQswCQYDVQQGEwJV
UzEWMBQGA1UECgwNRXhhbXBsZSBUcnVzdDEdMBsGA1UEAwwURXhhbXBsZSBJc3N1
aW5nIENBIDEwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAThCoEoxxp/PjaPuuX3
+tAc87JSQ5V8GdMOpfJHOT//r8w4MctzXI+jAKlK9G/nH7cAFRUMvxbEHvD1r9ju
a2/Ko2MwYTAdBgNVHQ4EFgQUaQTMW0+b7UvihSRDFwlUod9cT3EwHwYDVR0jBBgw
FoAUaQTMW0+b7UvihSRDFwlUod9cT3EwDwYDVR0TAQH/BAUwAwEB/zAOBgNVHQ8B
Af8EBAMCAgQwCgYIKoZIzj0EAwIDSQAwRgIhAIaGoGTJm5W1MyqK77SHhZWxILi1
UI96zgK8vAbYcwIPAiEAgaPz0iRFvIMoaTf9JIExkOdNE5j4VlPNFG5Zssl/JfU=
-----END CERTIFICATE-----
`,
  rsaroot: `-----BEGIN CERTIFICATE-----
MIIDKjCCAhKgAwIBAgIBBTANBgkqhkiG9w0BAQsFADAmMREwDwYDVQQKDAhSU0Eg
VGVzdDERMA8GA1UEAwwIUlNBIFJvb3QwHhcNMjYxMTI4MDY1MDAxWhcNMjcxMTI4
MDY1MDAxWjAmMREwDwYDVQQKDAhSU0EgVGVzdDERMA8GA1UEAwwIUlNBIFJvb3Qw
ggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQC5e/aXvkiaUjS6rh+NVmdg
Q9hiCXNyMjijqhlT1BquRsi88wuPgYRdek2Knf39bahqQB8UMfOh411Fww2zw4lN
1qC+csIDEi0g1nqKP1RxsqB7PWH48zlawzgK96HYypT3ZrEl8gSW29lUjht1ycyI
F9rcNgqMrWYFrScueOLgSmza/PBkkSL8N49ZGSWy8IOdLhYIz0cv3eddqyJyNQKc
c/FTil7tcVJy8iSm5cBh0GHk2MMkNW7XSebMBcn/ShqXhU1fPKc0CEVlY4496KiP
RAyGlYzjfbr0q2imnFsZsJ2O07bur08xhwU5EEH04BkIydQIq+Y406Wt6aJ38mB1
AgMBAAGjYzBhMB0GA1UdDgQWBBQpiYvlx6Pdflvq009wi5b0HEY2+TAfBgNVHSME
GDAWgBQpiYvlx6Pdflvq009wi5b0HEY2+TAPBgNVHRMBAf8EBTADAQH/MA4GA1Ud
DwEB/wQEAwICBDANBgkqhkiG9w0BAQsFAAOCAQEABrVNKBs00O85FJ+hwUUQIJ94
DW6eP6sKJy4rHI0dRWq1zXDfy24Y0SAX+5EALZUUlcdIWMWgVLVcgRc/gmCRnHGA
rfvb6ZL3PQmozawjJVkpwkt1dFr+cs1mqoKwaSpjFzPlLn5kOmJTGFrws7wNLH75
C9DMC0IRlEBEDQfqIpdNAKOOtlljg5OwHgbM9UnFU9iWKiu+8CtcTZCNeB+mgq44
byW6lvqOB+Jh17yCZSvnvlVR2P1KxQsCRUc+GsY0B2GnF2YyOugzmbw83GMYNaUE
87BBrQftsR6js+oOIoHolNku9dOK3zRACQOb6IFEqRaeETgjmg4vsoT+x0fHGw==
-----END CERTIFICATE-----
`,
  forged: `-----BEGIN CERTIFICATE-----
MIIChjCCAi2gAwIBAgIBBzAKBggqhkjOPQQDAjBEMQswCQYDVQQGEwJVUzEWMBQG
A1UECgwNRXhhbXBsZSBUcnVzdDEdMBsGA1UEAwwURXhhbXBsZSBJc3N1aW5nIENB
IDEwHhcNMjYxMTI4MDY1MDAxWhcNMjYxMjI4MDY1MDAxWjAaMRgwFgYDVQQDDA93
d3cuZXhhbXBsZS5jb20wggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQCt
8NJMKrD6gwN4pZVBkk+LS+oy25/x4nMCtYGtAlnMFCWRyWd1YYSx0rKc6gDr9ldk
9oczjNWyUFGE6Y9Gtm9oZt+OMvjNwXTLoEc+MD7G8LFqV0e++rg1Ak19EGOc24Q6
GxjHOWvMiNZ1ZnaVaMGJzFUB8wVr5cdquc9+TiXne0mMEZJEj6/2dm0V5kywYeq2
GBPrism5cCXoAUGE0wMGJ0CaJYWWuUXQuVs4iZjiZkWkPJYeuvjGTnRrJqVsJWJD
O/0NpMC7kBghLLvHWuXLISCcUysZ0XrGcOrhXgTDL4IGpyIQIC28UoMkeZbwNW+6
7KM/O5kOSb7H6wbLEASNAgMBAAGjbzBtMAwGA1UdEwEB/wQCMAAwHQYDVR0RBBYw
FIISZm9yZ2VkLmV4YW1wbGUuY29tMB0GA1UdDgQWBBRRNET6LXxivhZBjEDf9UWm
C8RMtjAfBgNVHSMEGDAWgBRpBMxbT5vtS+KFJEMXCVSh31xPcTAKBggqhkjOPQQD
AgNHADBEAiBR+FHFCr48y6PrlnbSOKmbYISBMB6x/tdyb2gD1GZnsQIgVKE8oTQx
kfKJUw9gY4pF9mPtzdxaAWjrmkhOjs0Ycwo=
-----END CERTIFICATE-----
`,
  child: `-----BEGIN CERTIFICATE-----
MIIB2jCBwwIBCDANBgkqhkiG9w0BAQsFADAaMRgwFgYDVQQDDA93d3cuZXhhbXBs
ZS5jb20wHhcNMjYxMTI4MDY1MDAyWhcNMjYxMjI4MDY1MDAyWjAYMRYwFAYDVQQD
DA1DaGlsZCBPZiBMZWFmMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE4QqBKMca
fz42j7rl9/rQHPOyUkOVfBnTDqXyRzk//6/MODHLc1yPowCpSvRv5x+3ABUVDL8W
xB7w9a/Y7mtvyjANBgkqhkiG9w0BAQsFAAOCAQEAIuoyLMLLweAuozg2uArJNjcv
F7Uc/85zlbLF3F6iXcWWxZH80IqNDUTgEByyy1zh1l5OSiON7A85rvLsVbMBF2WG
E4OdXVZEb63QRQTgzsF/PP5HOM083DyYzgY/Dtd7ipsoWt1RGxNJ0AUh0W1UEYP3
NpbNj28OuX9cyPqxOYYviFYqPEFae8Bs5G/x2iI49XA3UYVMc3MqqONoPAQJjNQq
FGxktLz61EsayVmKuvHgQfifasyjMQ/xayxebH4O5frLxm8uBIySsk+ko+xJBBv9
wdK6V3kI1Kea9Q6+HhPq0Yot1bZWSHNfes9PVoU9p3FON8ZG6clDTrLYWw9Tag==
-----END CERTIFICATE-----
`,
  int2: `-----BEGIN CERTIFICATE-----
MIIB0DCCAXegAwIBAgIBCzAKBggqhkjOPQQDAjBEMQswCQYDVQQGEwJVUzEWMBQG
A1UECgwNRXhhbXBsZSBUcnVzdDEdMBsGA1UEAwwURXhhbXBsZSBJc3N1aW5nIENB
IDEwHhcNMjYxMTI4MDY1NTI5WhcNMjcwMzA4MDY1NTI5WjA7MQswCQYDVQQGEwJV
UzEWMBQGA1UECgwNRXhhbXBsZSBUcnVzdDEUMBIGA1UEAwwLVG9vIERlZXAgQ0Ew
WTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAT4ylYZT9Tfn9pAPAh87C4txEqM1awt
Qew+vwAiSh/geEO2BiidBZAsoHazot4XnV5YuQ+H8aYvfuWWe2IACA7mo2MwYTAP
BgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwICBDAdBgNVHQ4EFgQUdnCI7TKy
8VemVrDsVA+x/RXrx7EwHwYDVR0jBBgwFoAUqdUqd8fhqJBfvcz+fddFmaxgiLsw
CgYIKoZIzj0EAwIDRwAwRAIgG2JqwFld2r1K9XLIteP7H06fssYkNfqhZsd9wx1m
T0sCIDn1dcvoGTZ4d1cuNn352CTdOriqsDPn28tNN8yTMv2F
-----END CERTIFICATE-----
`,
  deep: `-----BEGIN CERTIFICATE-----
MIIBsjCCAVigAwIBAgIBDDAKBggqhkjOPQQDAjA7MQswCQYDVQQGEwJVUzEWMBQG
A1UECgwNRXhhbXBsZSBUcnVzdDEUMBIGA1UEAwwLVG9vIERlZXAgQ0EwHhcNMjYx
MTI4MDY1NTI5WhcNMjYxMjI4MDY1NTI5WjAbMRkwFwYDVQQDDBBkZWVwLmV4YW1w
bGUuY29tMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE4QqBKMcafz42j7rl9/rQ
HPOyUkOVfBnTDqXyRzk//6/MODHLc1yPowCpSvRv5x+3ABUVDL8WxB7w9a/Y7mtv
yqNtMGswDAYDVR0TAQH/BAIwADAbBgNVHREEFDASghBkZWVwLmV4YW1wbGUuY29t
MB8GA1UdIwQYMBaAFHZwiO0ysvFXplaw7FQPsf0V68exMB0GA1UdDgQWBBRpBMxb
T5vtS+KFJEMXCVSh31xPcTAKBggqhkjOPQQDAgNIADBFAiEAhENR0toFg/c9jNL4
a0BrDZ09rhDAItCRMUslVW2AtuQCIEfZGM9yB1A64NGFs1ZStL+kfJhY9mRBhc1E
CLE70TkE
-----END CERTIFICATE-----
`,
} as const;

const T = (iso: string): number => Date.parse(iso);
const NOW = T('2026-11-28T12:00:00Z');
const DAY = 86_400_000;
const root = parseCertificate(PEM.ca);
const inter = parseCertificate(PEM.int);
const leaf = parseCertificate(PEM.leaf);
const pemBytes = (pem: string): Uint8Array => Uint8Array.from(Buffer.from(pem.replace(/-----[A-Z ]+-----|\s/g, ''), 'base64'));

test('a leaf certificate is read field by field', () => {
  assert.equal(leaf.version, 3);
  assert.equal(leaf.serialHex, '03');
  assert.equal(leaf.subjectText, 'CN=www.example.com');
  assert.equal(leaf.issuerText, 'CN=Example Issuing CA 1,O=Example Trust,C=US');
  assert.equal(leaf.notBefore, T('2026-11-28T06:49:52Z'));
  assert.equal(leaf.notAfter, T('2027-02-26T06:49:52Z'));
  assert.deepEqual(leaf.dnsNames, ['www.example.com', 'example.com', '*.api.example.com']);
  assert.deepEqual(leaf.ipAddresses, ['192.0.2.10', '2001:db8::1']);
  assert.deepEqual(leaf.emails, ['ops@example.com']);
  assert.deepEqual(leaf.uris, ['https://example.com/']);
  assert.deepEqual(leaf.extendedKeyUsage, ['serverAuth', 'clientAuth']);
  assert.deepEqual(leaf.keyUsage, ['digitalSignature', 'keyEncipherment']);
  assert.equal(leaf.isCa, false);
  assert.equal(leaf.signatureAlgorithm, '1.2.840.10045.4.3.2');
  assert.deepEqual(leaf.ocspUrls, ['http://ocsp.example.com']);
  assert.deepEqual(leaf.caIssuerUrls, ['http://certs.example.com/int.crt']);
  assert.equal(leaf.mustStaple, true);
  assert.equal(leaf.authorityKeyId, inter.subjectKeyId);
  assert.match(leaf.id, /^[0-9a-f]{64}$/);
  assert.deepEqual(leaf.unknownCriticalExtensions, []);
});

test('CA fields: basicConstraints, path length, key usage, self-issued roots', () => {
  assert.deepEqual([root.isCa, root.pathLen, root.selfIssued], [true, undefined, true]);
  assert.deepEqual([inter.isCa, inter.pathLen, inter.selfIssued], [true, 0, false]);
  assert.deepEqual(inter.keyUsage, ['keyCertSign', 'cRLSign']);
  assert.equal(root.subjectText, 'CN=Example Root CA,O=Example Trust,C=US');
  assert.equal(root.notAfter, T('2036-11-25T06:49:51Z'));
});

test('PEM and DER give the same certificate; bundles keep their order; stray text is ignored', () => {
  const der = parseCertificate(pemBytes(PEM.leaf));
  assert.equal(der.id, leaf.id);
  const bundle = parsePem(`# my chain\n${PEM.leaf}\nsome notes\n${PEM.int}${PEM.ca}`);
  assert.deepEqual(bundle.map((c) => c.subjectText.split(',')[0]), ['CN=www.example.com', 'CN=Example Issuing CA 1', 'CN=Example Root CA']);
  assert.equal(parsePem('nothing here').length, 0);
  assert.throws(() => parseCertificate(`${PEM.leaf}${PEM.int}`), /exactly one certificate, found 2/);
  assert.throws(() => parseCertificate('no certificate'), /found 0/);
});

test('malformed DER is refused with a typed error, never a crash', () => {
  const good = pemBytes(PEM.leaf);
  const cases: [string, Uint8Array][] = [
    ['empty', new Uint8Array(0)],
    ['truncated', good.subarray(0, 100)],
    ['trailing bytes', Uint8Array.from([...good, 0])],
    ['indefinite length', Uint8Array.from([0x30, 0x80, 0x00, 0x00])],
    ['non-minimal length', Uint8Array.from([0x30, 0x81, 0x05, 1, 2, 3, 4, 5])],
    ['length past the end', Uint8Array.from([0x30, 0x84, 0x7f, 0xff, 0xff, 0xff])],
    ['not a sequence', Uint8Array.from([0x04, 0x01, 0x00])],
    ['empty sequence', Uint8Array.from([0x30, 0x00])],
    ['high tag number', Uint8Array.from([0x1f, 0x80, 0x01, 0x00])],
  ];
  for (const [name, bytes] of cases) assert.throws(() => parseCertificate(bytes), CertError, name);
  const flipped = Uint8Array.from(good);
  flipped[4] = 0x31;
  assert.throws(() => parseCertificate(flipped), CertError);
  assert.throws(() => parseCertificate(new Uint8Array(300 * 1024)), /too large/);
  assert.throws(() => parsePem('-----BEGIN CERTIFICATE-----\n!!!!\n-----END CERTIFICATE-----'), CertError);
  assert.throws(() => parsePem('-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----'), CertError);
  assert.throws(() => parsePem(PEM.ca.repeat(201)), /more than 200/);
  assert.throws(() => parseCertificate(5 as unknown as string), CertError);
});

test('every single-byte corruption of a certificate fails cleanly or still parses; none throws anything else', () => {
  const good = pemBytes(PEM.int);
  for (let i = 0; i < good.length; i += 3) {
    const b = Uint8Array.from(good);
    b[i] = b[i]! ^ 0xff;
    try {
      parseCertificate(b);
    } catch (e) {
      assert.ok(e instanceof CertError, `byte ${i}: ${String(e)}`);
    }
  }
});

test('signatures: the right issuer verifies, the wrong one does not, RSA self-signature verifies', () => {
  assert.equal(verifySignature(leaf, inter), true);
  assert.equal(verifySignature(inter, root), true);
  assert.equal(verifySignature(root, root), true);
  assert.equal(verifySignature(leaf, root), false);
  assert.equal(verifySignature(inter, parseCertificate(PEM.other)), false);
  const rsa = parseCertificate(PEM.rsaroot);
  assert.equal(rsa.signatureAlgorithm, '1.2.840.113549.1.1.11');
  assert.equal(verifySignature(rsa, rsa), true);
  assert.equal(verifySignature(rsa, root), false);
  const tampered = { ...leaf, tbs: Uint8Array.from(leaf.tbs, (b, i) => (i === 40 ? b ^ 1 : b)) };
  assert.equal(verifySignature(tampered, inter), false);
  assert.throws(() => verifySignature({ ...leaf, signatureAlgorithm: '1.2.840.113549.1.1.5' }, inter), /not supported/);
});

test('a chain builds from leaf through the intermediate to the root, and the order of the pool does not matter', () => {
  const c = buildChain(leaf, { now: NOW, roots: [root], intermediates: [inter] });
  assert.equal(c.trusted, true);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.certificates.map((x) => x.id), [leaf.id, inter.id, root.id]);
  const c2 = buildChain(leaf, { now: NOW, roots: [root], intermediates: [parseCertificate(PEM.fakeint), inter, parseCertificate(PEM.other)] });
  assert.equal(c2.trusted, true, 'a look-alike with the same name but another key is tried and rejected');
  assert.deepEqual(c2.certificates.map((x) => x.id), [leaf.id, inter.id, root.id]);
  assert.equal(buildChain(root, { now: NOW, roots: [root] }).trusted, true, 'a root is its own chain');
});

test('an unknown issuer, a missing intermediate and an untrusted root all leave the chain untrusted', () => {
  const noInter = buildChain(leaf, { now: NOW, roots: [root] });
  assert.equal(noInter.trusted, false);
  assert.deepEqual(noInter.problems.map((p) => p.code), ['unknown-issuer']);
  assert.deepEqual(noInter.certificates.map((x) => x.id), [leaf.id]);
  const noRoot = buildChain(leaf, { now: NOW, roots: [], intermediates: [inter, root] });
  assert.equal(noRoot.trusted, false, 'a root handed over as an intermediate is not trusted');
  assert.equal(noRoot.problems[0]?.code, 'unknown-issuer');
  const selfSigned = parseCertificate(PEM.other);
  assert.equal(buildChain(selfSigned, { now: NOW, roots: [root] }).trusted, false);
  assert.equal(buildChain(selfSigned, { now: NOW, roots: [selfSigned] }).trusted, true, 'trusted only because the caller said so');
});

test('a forged certificate under a look-alike issuer name fails on its signature', () => {
  const forged = parseCertificate(PEM.forged);
  const fake = parseCertificate(PEM.fakeint);
  assert.equal(buildChain(forged, { now: NOW, roots: [root], intermediates: [inter] }).problems[0]?.code, 'unknown-issuer', 'its authority key id does not match the real issuer');
  const noAki = { ...forged, authorityKeyId: undefined };
  const c = buildChain(noAki, { now: NOW, roots: [root], intermediates: [inter] });
  assert.equal(c.trusted, false);
  assert.ok(c.problems.some((p) => p.code === 'bad-signature' && p.certificate === forged.id), JSON.stringify(c.problems));
  const c2 = buildChain(forged, { now: NOW, roots: [root], intermediates: [fake] });
  assert.equal(c2.problems.some((p) => p.code === 'unknown-issuer'), true);
  assert.equal(c2.trusted, false, 'the fake issues it correctly, but nothing trusted vouches for the fake');
  assert.equal(c2.problems.some((p) => p.code === 'bad-signature'), false);
  assert.equal(buildChain(forged, { now: NOW, roots: [fake] }).trusted, true, 'unless the caller trusts the fake');
});

test('a leaf cannot issue certificates, and a CA without keyCertSign cannot either', () => {
  const child = parseCertificate(PEM.child);
  const c = buildChain(child, { now: NOW, roots: [root], intermediates: [leaf, inter] });
  assert.equal(c.trusted, false);
  assert.ok(c.problems.some((p) => p.code === 'not-a-ca' && p.certificate === leaf.id));
  const noSign = { ...inter, keyUsage: ['digitalSignature' as const] };
  assert.ok(buildChain(leaf, { now: NOW, roots: [root], intermediates: [noSign] }).problems.some((p) => p.code === 'cannot-sign-certificates'));
});

test('pathLenConstraint 0 forbids a second intermediate', () => {
  const int2 = parseCertificate(PEM.int2);
  const deep = parseCertificate(PEM.deep);
  assert.equal(verifySignature(int2, inter), true, 'the signatures are all genuine');
  assert.equal(verifySignature(deep, int2), true);
  const c = buildChain(deep, { now: NOW, roots: [root], intermediates: [inter, int2] });
  assert.equal(c.trusted, false);
  assert.deepEqual(c.problems.map((p) => [p.code, p.certificate]), [['path-length-exceeded', inter.id]]);
  assert.deepEqual(c.certificates.map((x) => x.id), [deep.id, int2.id, inter.id, root.id]);
  const ok = buildChain(int2, { now: NOW, roots: [root], intermediates: [inter] });
  assert.equal(ok.trusted, true, 'one intermediate under pathlen 0 is exactly what it allows');
});

test('expiry and not-yet-valid are caught for every certificate in the chain', () => {
  const late = buildChain(leaf, { now: T('2027-03-01T00:00:00Z'), roots: [root], intermediates: [inter] });
  assert.equal(late.trusted, false);
  assert.deepEqual(late.problems.map((p) => p.code), ['expired']);
  assert.equal(late.problems[0]?.certificate, leaf.id);
  const early = buildChain(leaf, { now: T('2026-01-01T00:00:00Z'), roots: [root], intermediates: [inter] });
  assert.deepEqual(new Set(early.problems.map((p) => p.code)), new Set(['not-yet-valid']));
  assert.equal(early.problems.length, 3, 'leaf, intermediate and root are all not yet valid');
  const edge = buildChain(leaf, { now: leaf.notAfter, roots: [root], intermediates: [inter] });
  assert.equal(edge.trusted, true, 'valid through the last second');
  assert.equal(buildChain(leaf, { now: leaf.notAfter + 1, roots: [root], intermediates: [inter] }).trusted, false);
});

test('unknown critical extensions, wrong purpose and wrong host are chain problems', () => {
  const crit = { ...leaf, unknownCriticalExtensions: ['1.2.3.4'] };
  assert.ok(buildChain(crit, { now: NOW, roots: [root], intermediates: [inter] }).problems.some((p) => p.code === 'unknown-critical-extension'));
  const codeOnly = { ...leaf, extendedKeyUsage: ['codeSigning'] };
  assert.ok(buildChain(codeOnly, { now: NOW, roots: [root], intermediates: [inter], purpose: 'server' }).problems.some((p) => p.code === 'wrong-purpose'));
  assert.equal(buildChain(leaf, { now: NOW, roots: [root], intermediates: [inter], purpose: 'client' }).trusted, true);
  const wrongHost = buildChain(leaf, { now: NOW, roots: [root], intermediates: [inter], host: 'evil.example.org' });
  assert.deepEqual(wrongHost.problems.map((p) => p.code), ['host-mismatch']);
  assert.equal(buildChain(leaf, { now: NOW, roots: [root], intermediates: [inter], host: 'WWW.Example.com.' }).trusted, true);
});

test('chain depth is bounded and a loop of issuers cannot hang the builder', () => {
  const a = { ...inter, id: 'a'.repeat(64), subject: [[{ type: 'CN', oid: '2.5.4.3', value: 'A' }]], issuer: [[{ type: 'CN', oid: '2.5.4.3', value: 'B' }]], pathLen: undefined, authorityKeyId: undefined, subjectKeyId: undefined };
  const b = { ...a, id: 'b'.repeat(64), subject: a.issuer, issuer: a.subject };
  const l = { ...leaf, issuer: a.subject, authorityKeyId: undefined };
  const c = buildChain(l, { now: NOW, roots: [root], intermediates: [a, b] });
  assert.equal(c.trusted, false);
  assert.ok(c.certificates.length <= 3);
});

test('host matching follows RFC 9525: wildcards cover one label only, never partial, never a bare TLD', () => {
  const yes = ['www.example.com', 'WWW.EXAMPLE.COM', 'example.com', 'www.example.com.', 'x.api.example.com', 'X-1.api.example.com'];
  const no = ['api.example.com', 'a.b.api.example.com', 'mail.example.com', 'example.org', 'wwwXexample.com', '', '.example.com', 'www..example.com', 'www.example.com\u0000.evil.net', ' www.example.com'];
  for (const h of yes) assert.equal(certificateCoversHost(leaf, h), true, h);
  for (const h of no) assert.equal(certificateCoversHost(leaf, h), false, JSON.stringify(h));
  const mk = (...dns: string[]): typeof leaf => ({ ...leaf, dnsNames: dns, ipAddresses: [] });
  assert.equal(certificateCoversHost(mk('*.com'), 'example.com'), false, 'a wildcard over a whole TLD is refused');
  assert.equal(certificateCoversHost(mk('f*.example.com'), 'foo.example.com'), false, 'partial wildcard');
  assert.equal(certificateCoversHost(mk('*o.example.com'), 'foo.example.com'), false);
  assert.equal(certificateCoversHost(mk('www.*.example.com'), 'www.x.example.com'), false, 'wildcard not in the left-most label');
  assert.equal(certificateCoversHost(mk('*.*.example.com'), 'a.b.example.com'), false);
  assert.equal(certificateCoversHost(mk('*.example.com'), '.example.com'), false);
  assert.equal(certificateCoversHost(mk('*.example.com'), 'a.example.com'), true);
  assert.equal(certificateCoversHost(mk('*.example.com'), 'example.com'), false, 'the wildcard needs a label to stand for');
});

test('the Common Name is ignored; IP addresses match only iPAddress entries; IPv6 is compared as bytes', () => {
  const cnOnly = { ...leaf, dnsNames: [], subject: [[{ type: 'CN', oid: '2.5.4.3', value: 'legacy.example.net' }]] };
  assert.equal(certificateCoversHost(cnOnly, 'legacy.example.net'), false);
  assert.equal(certificateCoversHost(leaf, '192.0.2.10'), true);
  assert.equal(certificateCoversHost(leaf, '192.0.2.11'), false);
  assert.equal(certificateCoversHost(leaf, '2001:db8::1'), true);
  assert.equal(certificateCoversHost(leaf, '2001:0db8:0:0:0:0:0:1'), true);
  assert.equal(certificateCoversHost(leaf, '2001:db8::2'), false);
  const dnsIp = { ...leaf, dnsNames: ['192.0.2.10'], ipAddresses: [] };
  assert.equal(certificateCoversHost(dnsIp, '192.0.2.10'), false, 'a dNSName that looks like an address is not an address');
  assert.deepEqual([...parseIp('::1')!], [...Array(15).fill(0), 1]);
  assert.deepEqual([...parseIp('::ffff:1.2.3.4')!].slice(10), [255, 255, 1, 2, 3, 4]);
  assert.equal(parseIp('1.2.3'), undefined);
  assert.equal(parseIp('01.2.3.4'), undefined);
  assert.equal(parseIp('1::2::3'), undefined);
  assert.equal(parseIp('12345::1'), undefined);
  assert.equal(normalizeHost('Bücher.example'), 'xn--bcher-kva.example');
});

test('names compare the RFC 5280 way, and print as RFC 4514', () => {
  const a = [[{ type: 'CN', oid: '2.5.4.3', value: '  Example   Root  CA ' }]];
  const b = [[{ type: 'CN', oid: '2.5.4.3', value: 'example root ca' }]];
  assert.equal(nameKey(a), nameKey(b));
  assert.notEqual(nameKey(a), nameKey([[{ type: 'CN', oid: '2.5.4.3', value: 'other' }]]));
  assert.equal(nameToString([[{ type: 'O', oid: '2.5.4.10', value: 'A, B + "C"' }], [{ type: 'CN', oid: '2.5.4.3', value: 'x' }]]), 'CN=x,O=A\\, B \\+ \\"C\\"');
  assert.equal(nameToString([[{ type: 'CN', oid: '2.5.4.3', value: '#hash' }]]), 'CN=\\#hash');
});

function store(): CertStore {
  const s = new CertStore({ roots: [root] });
  s.add(PEM.int);
  return s;
}

test('the store de-duplicates, bounds its size and lists soonest-expiring first', () => {
  const s = store();
  s.add(PEM.leaf, { hosts: ['www.example.com'] });
  s.add(PEM.leaf, { label: 'web' });
  s.add(parseCertificate(PEM.other));
  assert.equal(s.size, 3);
  assert.deepEqual(s.list().map((c) => c.subjectText.split(',')[0]), ['CN=Other Self Signed', 'CN=www.example.com', 'CN=Example Issuing CA 1']);
  assert.equal(s.get(leaf.id)?.id, leaf.id);
  assert.equal(s.remove(leaf.id), true);
  assert.equal(s.remove(leaf.id), false);
  assert.equal(s.size, 2);
  const tiny = new CertStore({ maxEntries: 1 });
  tiny.add(PEM.ca);
  assert.throws(() => tiny.add(PEM.int), /store is full/);
  tiny.add(PEM.ca);
  assert.equal(new CertStore().addBundle(`${PEM.ca}${PEM.int}`).length, 2);
  assert.throws(() => new CertStore({ thresholdsDays: [-1] }), CertError);
  assert.throws(() => store().chain('nope', NOW), /no such certificate/);
});

test('the store builds chains from what it holds, and finds the certificate that covers a host', () => {
  const s = store();
  s.add(PEM.leaf);
  s.add(PEM.forged);
  assert.equal(s.chain(leaf.id, NOW).trusted, true);
  assert.deepEqual(s.covering('www.example.com', NOW).map((c) => c.id), [leaf.id]);
  assert.deepEqual(s.covering('forged.example.com', NOW), [], 'a forged certificate never covers anything');
  assert.deepEqual(s.covering('www.example.com', T('2027-06-01T00:00:00Z')), [], 'expired');
  assert.deepEqual(s.covering('nothing.example.org', NOW), []);
});

test('expiry alerts step up through the thresholds with a stable key per step', () => {
  const s = store();
  s.add(PEM.leaf, { label: 'web' });
  const at = (days: number) => s.alerts(leaf.notAfter - days * DAY).filter((a) => a.certificate === leaf.id && a.kind === 'expiring');
  assert.deepEqual(at(60), []);
  assert.deepEqual(at(29.5).map((a) => [a.severity, a.dedupeKey.split(':').pop(), a.daysLeft]), [['notice', '30', 29]]);
  assert.equal(at(29.5)[0]?.dedupeKey, at(20)[0]?.dedupeKey, 'same threshold, same key: send once');
  assert.deepEqual(at(10).map((a) => [a.severity, a.dedupeKey.split(':').pop()]), [['warning', '14']]);
  assert.deepEqual(at(5).map((a) => [a.severity, a.dedupeKey.split(':').pop()]), [['high', '7']]);
  assert.deepEqual(at(0.5).map((a) => [a.severity, a.dedupeKey.split(':').pop()]), [['critical', '1']]);
  assert.equal(at(0.5)[0]?.label, 'web');
  assert.match(at(10)[0]!.message, /expires in 10 day/);
});

test('expired and not-yet-valid certificates are alerts of their own; CA expiry is not reported as a leaf alert', () => {
  const s = store();
  s.add(PEM.leaf);
  const after = s.alerts(leaf.notAfter + 3 * DAY);
  const exp = after.find((a) => a.kind === 'expired');
  assert.deepEqual([exp?.severity, exp?.certificate, exp?.dedupeKey], ['critical', leaf.id, `${leaf.id}:expired`]);
  assert.match(exp!.message, /expired 3 day/);
  const before = s.alerts(T('2026-11-28T06:00:00Z'));
  assert.ok(before.some((a) => a.kind === 'not-yet-valid' && a.certificate === leaf.id));
  assert.equal(after.filter((a) => a.certificate === inter.id && a.kind === 'expired').length, 0);
  assert.equal(s.alerts(NOW).filter((a) => a.certificate === leaf.id).length, 0, 'a healthy certificate raises nothing');
});

test('chain-broken, missing names and must-staple without a responder are reported, most severe first', () => {
  const s = new CertStore({ roots: [root] });
  s.add(PEM.leaf, { hosts: ['www.example.com', 'shop.example.com'] });
  const a = s.alerts(NOW);
  assert.deepEqual(a.map((x) => x.kind), ['chain-broken', 'san-missing']);
  assert.equal(a[1]?.message, 'CN=www.example.com does not cover shop.example.com');
  assert.equal(a[1]?.dedupeKey, `${leaf.id}:san-missing:shop.example.com`);
  assert.match(a[0]!.message, /no certificate for the issuer/);
  const noResponder = { ...leaf, id: 'z'.repeat(64), ocspUrls: [] };
  const s2 = new CertStore({ roots: [root] });
  s2.add(inter);
  s2.add(noResponder);
  const b = s2.alerts(NOW);
  assert.equal(b[0]?.kind, 'must-staple-unavailable');
  assert.equal(b[0]?.severity, 'critical');
});

test('OCSP stapling plan: nothing yet, fresh, refresh due, stale, revoked, and no responder', () => {
  const s = store();
  s.add(PEM.leaf);
  const plan = (now: number) => s.staplingPlan(now).find((p) => p.certificate === leaf.id)!;
  const none = plan(NOW);
  assert.deepEqual([none.state, none.risk, none.refreshAt, none.ocspUrl], ['no-response', 'critical', NOW, 'http://ocsp.example.com']);
  s.recordOcsp(leaf.id, { status: 'good', thisUpdate: NOW, nextUpdate: NOW + 4 * DAY });
  const fresh = plan(NOW + DAY);
  assert.deepEqual([fresh.state, fresh.risk, fresh.refreshAt], ['fresh', 'none', NOW + 2 * DAY]);
  assert.equal(plan(NOW + 2 * DAY).state, 'refresh-due');
  assert.equal(plan(NOW + 2 * DAY).risk, 'high');
  const stale = plan(NOW + 4 * DAY);
  assert.deepEqual([stale.state, stale.risk], ['stale', 'critical']);
  s.recordOcsp(leaf.id, { status: 'revoked', thisUpdate: NOW, nextUpdate: NOW + DAY });
  assert.deepEqual([plan(NOW).state, plan(NOW).risk], ['revoked', 'critical']);
  const plain = { ...leaf, id: 'p'.repeat(64), mustStaple: false, ocspUrls: [] as string[] };
  s.add(plain);
  const p = s.staplingPlan(NOW).find((e) => e.certificate === plain.id)!;
  assert.deepEqual([p.state, p.risk], ['not-available', 'none']);
  const optional = { ...leaf, id: 'q'.repeat(64), mustStaple: false };
  s.add(optional);
  assert.deepEqual([s.staplingPlan(NOW).find((e) => e.certificate === optional.id)!.state, s.staplingPlan(NOW).find((e) => e.certificate === optional.id)!.risk], ['no-response', 'warning']);
  assert.equal(s.staplingPlan(NOW).every((e) => e.certificate !== inter.id), true, 'CA certificates are not stapled');
  assert.throws(() => s.recordOcsp(leaf.id, { status: 'good', thisUpdate: NOW, nextUpdate: NOW }), /expire after/);
  assert.throws(() => s.recordOcsp('nope', { status: 'good', thisUpdate: NOW, nextUpdate: NOW + 1 }), /no such certificate/);
});

// ===============================================================================================================
// Hostile-input and boundary tests. Every certificate below is built at run time with fresh throwaway keys: nothing
// secret is stored, and each test names the property it protects.
// ===============================================================================================================

type Bytes = Uint8Array;
type Part = Bytes | readonly number[];
const cat = (...parts: Part[]): Bytes => Uint8Array.from(parts.flatMap((p) => [...p]));
const lenBytes = (n: number): number[] => (n < 128 ? [n] : n < 256 ? [0x81, n] : n < 65536 ? [0x82, n >> 8, n & 255] : [0x83, n >> 16, (n >> 8) & 255, n & 255]);
const tlv = (tag: number, ...body: Part[]): Bytes => {
  const v = cat(...body);
  return cat([tag], lenBytes(v.length), v);
};
const SEQ = (...c: Part[]): Bytes => tlv(0x30, ...c);
const SET = (...c: Part[]): Bytes => tlv(0x31, ...c);
const OCT = (...c: Part[]): Bytes => tlv(0x04, ...c);
const BOOL = (b: boolean): Bytes => tlv(0x01, [b ? 0xff : 0]);
const INT = (...bytes: number[]): Bytes => tlv(0x02, bytes);
const BITS = (unused: number, ...bytes: number[]): Bytes => tlv(0x03, [unused, ...bytes]);
const ctx = (n: number, ...c: Part[]): Bytes => tlv(0xa0 | n, ...c);
const prim = (n: number, ...c: Part[]): Bytes => tlv(0x80 | n, ...c);
const ascii = (s: string): number[] => [...Buffer.from(s, 'latin1')];
const utf8 = (s: string): number[] => [...Buffer.from(s, 'utf8')];
const UTC = (s: string): Bytes => tlv(0x17, ascii(s));
const GEN = (s: string): Bytes => tlv(0x18, ascii(s));
function OID(s: string): Bytes {
  const a = s.split('.').map(Number);
  const out: number[] = [];
  const enc = (n: number): void => {
    const bytes = [n % 128];
    n = Math.floor(n / 128);
    while (n > 0) {
      bytes.unshift(128 + (n % 128));
      n = Math.floor(n / 128);
    }
    out.push(...bytes);
  };
  enc(a[0]! * 40 + a[1]!);
  for (const x of a.slice(2)) enc(x);
  return tlv(0x06, out);
}
const O = { CN: '2.5.4.3', C: '2.5.4.6', L: '2.5.4.7', ST: '2.5.4.8', street: '2.5.4.9', O: '2.5.4.10', OU: '2.5.4.11', serial: '2.5.4.5', DC: '0.9.2342.19200300.100.1.25', email: '1.2.840.113549.1.9.1' };
const rdn = (oid: string, v: Part, tag = 0x0c): Bytes => SET(SEQ(OID(oid), tlv(tag, v)));
const name = (cn: string): Bytes => SEQ(rdn(O.CN, utf8(cn)));
const ext = (oid: string, body: Bytes, critical?: boolean): Bytes => SEQ(OID(oid), ...(critical === undefined ? [] : [BOOL(critical)]), OCT(body));
const X = { san: '2.5.29.17', bc: '2.5.29.19', ku: '2.5.29.15', eku: '2.5.29.37', ski: '2.5.29.14', aki: '2.5.29.35', aia: '1.3.6.1.5.5.7.1.1', feature: '1.3.6.1.5.5.7.1.24', nc: '2.5.29.30' };
const bcExt = (ca: boolean, pathLen?: number): Bytes => ext(X.bc, SEQ(...(ca ? [BOOL(true)] : []), ...(pathLen !== undefined ? [INT(...(pathLen > 255 ? [pathLen >> 8, pathLen & 255] : [pathLen]))] : [])), true);
const kuExt = (...bytes: number[]): Bytes => ext(X.ku, BITS(0, ...bytes), true);
const KEYCERTSIGN = 0x04;
const sanExt = (...gns: Bytes[]): Bytes => ext(X.san, SEQ(...gns));
const dnsGn = (s: string): Bytes => prim(2, ascii(s));
const ipGn = (bytes: readonly number[]): Bytes => prim(7, bytes);
const ekuExt = (...oids: string[]): Bytes => ext(X.eku, SEQ(...oids.map(OID)));
const skiExt = (...b: number[]): Bytes => ext(X.ski, OCT(b));
const akiExt = (...b: number[]): Bytes => ext(X.aki, SEQ(prim(0, b)));

interface Key {
  readonly priv: KeyObject;
  readonly spki: Bytes;
  readonly kind: 'ec' | 'rsa' | 'ed';
  readonly oid: string;
  readonly hash: string | null;
}
const SIG_OIDS = {
  ec: { sha256: '1.2.840.10045.4.3.2', sha384: '1.2.840.10045.4.3.3', sha512: '1.2.840.10045.4.3.4' },
  rsa: { sha256: '1.2.840.113549.1.1.11', sha384: '1.2.840.113549.1.1.12', sha512: '1.2.840.113549.1.1.13' },
} as const;
type Hash = 'sha256' | 'sha384' | 'sha512';
const spkiOf = (pub: KeyObject): Bytes => Uint8Array.from(pub.export({ type: 'spki', format: 'der' }));
function ecKey(hash: Hash = 'sha256'): Key {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { priv: privateKey, spki: spkiOf(publicKey), kind: 'ec', hash, oid: SIG_OIDS.ec[hash] };
}
function rsaKey(hash: Hash = 'sha256'): Key {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { priv: privateKey, spki: spkiOf(publicKey), kind: 'rsa', hash, oid: SIG_OIDS.rsa[hash] };
}
function edKey(): Key {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { priv: privateKey, spki: spkiOf(publicKey), kind: 'ed', hash: null, oid: '1.3.101.112' };
}
const withHash = (k: Key, hash: Hash): Key => (k.kind === 'ed' ? k : { ...k, hash, oid: SIG_OIDS[k.kind][hash] });

interface CertSpec {
  key?: Key;
  signer?: Key;
  subject?: Bytes;
  issuer?: Bytes;
  serial?: Bytes;
  /** The whole [0] version field; null leaves it out (a v1 certificate). */
  version?: Bytes | null;
  validity?: Bytes;
  spki?: Bytes;
  tail?: Bytes[];
  exts?: Bytes[];
  sigOid?: string;
  tbsSigOid?: string;
  sigBits?: Bytes;
  /** Replace the whole TBS field list. */
  fields?: Bytes[];
  /** Replace the [tbs, algorithm, signature] triple. */
  outer?: (tbs: Bytes) => Bytes[];
}
const K0 = ecKey();
const NB = '260101000000Z';
const NA = '360101000000Z';
const algId = (oid: string): Bytes => SEQ(OID(oid));
function build(o: CertSpec = {}): Bytes {
  const key = o.key ?? K0;
  const signer = o.signer ?? key;
  const sigOid = o.sigOid ?? signer.oid;
  const fields = o.fields ?? [
    ...(o.version === null ? [] : [o.version ?? ctx(0, INT(2))]),
    o.serial ?? INT(1),
    algId(o.tbsSigOid ?? sigOid),
    o.issuer ?? name('Test'),
    o.validity ?? SEQ(UTC(NB), UTC(NA)),
    o.subject ?? name('Test'),
    o.spki ?? key.spki,
    ...(o.tail ?? []),
    ...(o.exts?.length ? [ctx(3, SEQ(...o.exts))] : []),
  ];
  const tbs = SEQ(...fields);
  const sig = o.sigBits ?? tlv(0x03, [0], cryptoSign(signer.hash, tbs, signer.priv));
  return SEQ(...(o.outer ? o.outer(tbs) : [tbs, algId(sigOid), sig]));
}
const mk = (o: CertSpec = {}): Certificate => parseCertificate(build(o));
const refuses = (bytes: Bytes | string, re: RegExp, why?: string): void =>
  assert.throws(() => parseCertificate(bytes), (e: unknown) => e instanceof CertError && re.test(e.message), `${why ?? ''} (wanted ${re})`);
const accepts = (bytes: Bytes, why?: string): Certificate => {
  try {
    return parseCertificate(bytes);
  } catch (e) {
    assert.fail(`${why ?? 'expected the certificate to parse'}: ${String(e)}`);
  }
};
const F = { version: ctx(0, INT(2)), serial: INT(1), alg: algId(K0.oid), issuer: name('Test'), validity: SEQ(UTC(NB), UTC(NA)), subject: name('Test'), spki: K0.spki };

test('CertError names itself and is an Error', () => {
  const e = new CertError('boom');
  assert.equal(e.name, 'CertError');
  assert.equal(e.message, 'boom');
  assert.ok(e instanceof Error);
});

test('the DER reader names each way a length can be wrong', () => {
  const zeros = (n: number): number[] => new Array<number>(n).fill(0);
  refuses(new Uint8Array(0), /DER is truncated/, 'nothing at all');
  refuses(Uint8Array.from([0x30]), /DER is truncated/, 'a tag with no length');
  refuses(Uint8Array.from([0x30, 0x82, 0x01]), /DER is truncated/, 'a long length cut short');
  refuses(Uint8Array.from([0x30, 0x81, 0x80]), /runs past the end/, 'a long length that ends exactly at the buffer: the content is what is missing');
  refuses(Uint8Array.from([0x30, 0x05, 1, 2]), /runs past the end/, 'content shorter than its length');
  refuses(Uint8Array.from([0x30, 0x80, 0, 0]), /indefinite lengths/, 'BER indefinite length');
  refuses(Uint8Array.from([0x30, 0x84, 0, 0, 0, 1]), /length is too large/, 'a four-byte length');
  refuses(Uint8Array.from([0x30, 0x83, 0x01, 0, 0]), /runs past the end/, 'a three-byte length is allowed, then does not fit');
  refuses(Uint8Array.from([0x1f, 0x00]), /high tag numbers/, 'a multi-byte tag');
  refuses(Uint8Array.from([0x30, 0x82, 0x00, 0x80, ...zeros(128)]), /minimally encoded/, 'a leading zero length byte');
  refuses(Uint8Array.from([0x30, 0x81, 0x7f, ...zeros(127)]), /minimally encoded/, 'a short length in long form');
  assert.throws(() => parseCertificate(Uint8Array.from([0x30, 0x81, 0x80, ...zeros(128)])), (e: unknown) => e instanceof CertError && !/minimally/.test(e.message), 'a length of exactly 128 needs the long form and is minimal');
  refuses(Uint8Array.from([0x04, 0x01, 0x00]), /a certificate is a SEQUENCE/);
  refuses(Uint8Array.from([0x30, 0x00, 0x00]), /trailing bytes after the certificate/);
  refuses(new Uint8Array(256 * 1024), /trailing bytes/, 'exactly the size limit is still read');
  refuses(new Uint8Array(256 * 1024 + 1), /too large/, 'one byte over the limit');
  refuses(5 as unknown as Uint8Array, /certificate must be bytes/);
});

test('a certificate with too few top-level parts, or the wrong kinds, is refused by name', () => {
  const tbs = SEQ(...Object.values(F).slice(1));
  const alg = algId(K0.oid);
  const sig = tlv(0x03, [0], [1, 2, 3]);
  refuses(SEQ(tbs), /certificate structure is wrong/, 'only a TBS');
  refuses(SEQ(tbs, alg), /certificate structure is wrong/, 'no signature');
  refuses(SEQ(OCT([1]), alg, sig), /certificate structure is wrong/, 'TBS that is not a SEQUENCE');
  refuses(SEQ(tbs, alg, OCT([0, 1])), /bad signature BIT STRING/, 'signature not a BIT STRING');
  refuses(SEQ(tbs, alg, tlv(0x03, [])), /bad signature BIT STRING/, 'an empty BIT STRING');
  refuses(SEQ(tbs, alg, tlv(0x03, [3, 1, 2])), /bad signature BIT STRING/, 'unused bits in a signature');
  const empty = accepts(build({ sigBits: tlv(0x03, [0]) }), 'a BIT STRING of only the unused-bits byte is an empty signature');
  assert.equal(empty.signature.length, 0);
  assert.equal(verifySignature(empty, empty), false);
});

test('the element budget stops a certificate that tries to spend the parser: exactly 20,000 elements are read', () => {
  // 30 elements in the frame of this certificate plus one per subjectAltName entry.
  const withNames = (n: number): Bytes => build({ exts: [sanExt(...Array.from({ length: n }, () => prim(2)))] });
  const ok = accepts(withNames(19_970), 'exactly at the budget');
  assert.equal(ok.dnsNames.length, 19_970);
  refuses(withNames(19_971), /too many elements/, 'one element over');
});

test('version: v1 when absent, v1 to v3 accepted, anything else named', () => {
  assert.equal(mk({ version: null }).version, 1);
  assert.equal(mk({ version: ctx(0, INT(0)) }).version, 1);
  assert.equal(mk({ version: ctx(0, INT(1)) }).version, 2);
  assert.equal(mk().version, 3);
  refuses(build({ version: ctx(0, INT(3)) }), /unsupported certificate version/);
  refuses(build({ version: ctx(0, INT(0, 2)) }), /bad version/, 'a two-byte version');
  refuses(build({ version: ctx(0) }), /bad version/, 'an empty version field');
  refuses(build({ version: ctx(0, OCT([2])) }), /bad version/, 'a version that is not an INTEGER');
});

test('serial numbers: padding stripped once, 21 bytes allowed, anything else named', () => {
  assert.equal(mk({ serial: INT(0) }).serialHex, '00');
  assert.equal(mk({ serial: INT(0, 0x80) }).serialHex, '80');
  assert.equal(mk({ serial: INT(0x12, 0x00, 0x34) }).serialHex, '120034', 'a zero byte inside a serial stays');
  assert.equal(mk({ serial: INT(0x00, 0x00, 0x7f) }).serialHex, '007f', 'only one pad byte is removed');
  assert.equal(mk({ serial: INT(1, ...new Array<number>(20).fill(0xab)) }).serialHex, `01${'ab'.repeat(20)}`);
  refuses(build({ serial: INT(1, ...new Array<number>(21).fill(0xab)) }), /bad serial number/, '22 bytes');
  refuses(build({ serial: tlv(0x02, []) }), /bad serial number/, 'an empty INTEGER');
  refuses(build({ serial: OCT([1]) }), /bad serial number/, 'serial that is not an INTEGER');
  refuses(build({ fields: [F.version] }), /bad serial number/, 'no serial at all');
  refuses(build({ fields: [] }), /bad serial number/, 'an empty TBS');
});

test('the two signature algorithm fields must agree, and the body must be complete', () => {
  refuses(build({ tbsSigOid: '1.2.840.10045.4.3.3' }), /the two signature algorithm fields disagree/);
  refuses(build({ fields: [F.serial] }), /the two signature algorithm fields disagree/, 'no inner algorithm');
  const body = [F.serial, F.alg, F.issuer, F.validity, F.subject, F.spki];
  for (let n = 2; n < 6; n++) refuses(build({ fields: body.slice(0, n) }), /certificate body is incomplete/, `${n} fields`);
  refuses(build({ fields: [...body.slice(0, 5), OCT([1])] }), /certificate body is incomplete/, 'a public key that is not a SEQUENCE');
  assert.equal(accepts(build({ fields: body })).version, 1, 'six fields are enough for a v1 certificate');
  refuses(build({ fields: [...body.slice(0, 3), SEQ(UTC(NB)), ...body.slice(4)] }), /bad validity/, 'one date');
  refuses(build({ fields: [...body.slice(0, 3), SEQ(), ...body.slice(4)] }), /bad validity/, 'no dates');
  refuses(build({ validity: SEQ(UTC(NA), UTC(NB)) }), /certificate expires before it starts/);
  assert.equal(mk({ validity: SEQ(UTC(NB), UTC(NB)) }).notAfter, Date.UTC(2026, 0, 1), 'a certificate valid for one instant is still a certificate');
});

test('unique IDs are skipped, other trailing fields are refused, extensions are optional', () => {
  const c = accepts(build({ tail: [tlv(0xa1, [1, 2, 3]), tlv(0xa2, [4, 5])], exts: [bcExt(true)] }), 'issuerUniqueID and subjectUniqueID');
  assert.equal(c.isCa, true);
  refuses(build({ tail: [tlv(0x05, [])] }), /unexpected field in the certificate body/);
  refuses(build({ tail: [tlv(0xa4, [])] }), /unexpected field in the certificate body/);
  assert.equal(mk().isCa, false);
  assert.equal(mk().mustStaple, false, 'no TLS Feature extension means no must-staple');
  assert.equal(mk().keyUsage, undefined);
  assert.equal(mk().extendedKeyUsage, undefined);
  assert.equal(mk().pathLen, undefined);
  assert.equal(mk().subjectKeyId, undefined);
  assert.equal(mk().authorityKeyId, undefined);
  assert.deepEqual(mk().unknownCriticalExtensions, []);
});

test('times: GeneralizedTime, the UTCTime century pivot, and every field range', () => {
  const at = (nb: Bytes, na: Bytes): Certificate => mk({ validity: SEQ(nb, na) });
  const g = at(GEN('20300101000000Z'), GEN('20301231235960Z'));
  assert.equal(g.notBefore, Date.UTC(2030, 0, 1));
  assert.equal(g.notAfter, Date.UTC(2031, 0, 1), 'a leap second 23:59:60 is read as the following midnight');
  const p = at(UTC('500101000000Z'), UTC('491231235959Z'));
  assert.equal(p.notBefore, Date.UTC(1950, 0, 1), '50 means 1950');
  assert.equal(p.notAfter, Date.UTC(2049, 11, 31, 23, 59, 59), '49 means 2049');
  const c = at(UTC('991231000000Z'), UTC('000101000000Z'));
  assert.deepEqual([c.notBefore, c.notAfter], [Date.UTC(1999, 11, 31), Date.UTC(2000, 0, 1)]);
  const v = (t: Bytes): Bytes => build({ validity: SEQ(t, UTC(NA)) });
  const badUtc = ['x260101000000Z', '260101000000Zx', '260101000000', '2601010000Z', '2601010000000Z', 'a60101000000Z', '2a0101000000Z', '26a101000000Z', '260a01000000Z', '2601a1000000Z', '26010a000000Z', '260101a00000Z', '2601010a0000Z', '26010100a000Z', '260101000a00Z', '2601010000a0Z', '26010100000aZ'];
  for (const s of badUtc) refuses(v(UTC(s)), /bad UTCTime/, s);
  const badGen = ['x20300101000000Z', '20300101000000Zx', '2030010100000Z', '203001010000000Z', 'a030010100000Z', '2a30010100000Z', '20a0010100000Z', '203a010100000Z', '2030a10100000Z', '20300a0100000Z', '203001a100000Z', '2030010a00000Z', '20300101a0000Z', '203001010a000Z', '2030010100a00Z', '20300101000a0Z', '203001010000aZ'];
  for (const s of badGen) refuses(v(GEN(s)), /bad GeneralizedTime/, s);
  refuses(v(tlv(0x0c, ascii('20300101000000Z'))), /expected a time/);
  for (const s of ['20301301000000Z', '20300001000000Z', '20300100000000Z', '20300132000000Z', '20300101240000Z', '20300101006000Z', '20300101000061Z']) refuses(v(GEN(s)), /time field out of range/, s);
  assert.equal(at(GEN('20300101000000Z'), GEN('20300101000000Z')).notBefore, Date.UTC(2030, 0, 1), 'month 1 and day 1 are inside the range');
  // A day the month does not have would roll into the next month and stretch the validity by days.
  for (const s of ['20300230000000Z', '20270229000000Z', '20300431000000Z', '20300631000000Z', '20300931000000Z', '20301131000000Z']) refuses(v(GEN(s)), /time field out of range/, s);
  assert.equal(at(GEN('20280229000000Z'), GEN('20280229000000Z')).notBefore, Date.UTC(2028, 1, 29), 'a leap day');
  for (const [m, last] of [[1, 31], [3, 31], [4, 30], [5, 31], [6, 30], [7, 31], [8, 31], [9, 30], [10, 31], [11, 30], [12, 31]] as const) {
    const ts = `2030${String(m).padStart(2, '0')}${last}120000Z`;
    assert.equal(at(GEN(ts), GEN(ts)).notBefore, Date.UTC(2030, m - 1, last, 12), ts);
  }
  refuses(v(UTC('500229000000Z')), /time field out of range/, '1950 was not a leap year');
  assert.equal(at(UTC('000229000000Z'), UTC('000229000000Z')).notBefore, Date.UTC(2000, 1, 29), '2000 was');
});

test('every name attribute type the block knows prints with its short name; unknown ones keep their OID', () => {
  const subject = SEQ(
    rdn(O.C, ascii('US'), 0x13), rdn(O.ST, utf8('Ohio')), rdn(O.L, utf8('Dayton')), rdn(O.O, utf8('Org')), rdn(O.OU, utf8('Unit')),
    rdn(O.street, utf8('1 Main')), rdn(O.serial, ascii('42'), 0x13), rdn(O.DC, ascii('example'), 0x16), rdn(O.email, ascii('a@example.com'), 0x16),
    rdn('1.2.3.4', utf8('odd')), rdn(O.CN, utf8('Name')),
  );
  const c = mk({ subject });
  assert.deepEqual(c.subject.map((r) => r[0]!.type), ['C', 'ST', 'L', 'O', 'OU', 'street', 'serialNumber', 'DC', 'emailAddress', '1.2.3.4', 'CN']);
  assert.equal(c.subjectText, 'CN=Name,1.2.3.4=odd,emailAddress=a@example.com,DC=example,serialNumber=42,street=1 Main,OU=Unit,O=Org,L=Dayton,ST=Ohio,C=US');
});

test('a multi-valued RDN joins with + and compares without regard to attribute order', () => {
  const ab = SEQ(SET(SEQ(OID(O.CN), tlv(0x0c, utf8('a'))), SEQ(OID(O.O), tlv(0x0c, utf8('b')))));
  const ba = SEQ(SET(SEQ(OID(O.O), tlv(0x0c, utf8('b'))), SEQ(OID(O.CN), tlv(0x0c, utf8('a')))));
  const x = mk({ subject: ab });
  const y = mk({ subject: ba });
  assert.equal(x.subjectText, 'CN=a+O=b');
  assert.equal(y.subjectText, 'O=b+CN=a');
  assert.equal(nameKey(x.subject), nameKey(y.subject));
  assert.equal(nameKey(x.subject), '2.5.4.10=b+2.5.4.3=a', 'the key is exactly oid=value, sorted within an RDN');
  assert.equal(nameKey([[{ type: 'CN', oid: O.CN, value: ' Ａ   Ｂ ' }], [{ type: 'O', oid: O.O, value: 'x' }]]), '2.5.4.3=a b/2.5.4.10=x', 'NFKC, trimmed, spaces folded, lower-cased, RDNs joined with /');
  assert.notEqual(nameKey([[{ type: 'CN', oid: O.CN, value: 'a b' }]]), nameKey([[{ type: 'CN', oid: O.CN, value: 'ab' }]]));
});

test('names that are not shaped like names are refused by name', () => {
  refuses(build({ subject: OCT([1]) }), /a Name must be a SEQUENCE/);
  refuses(build({ issuer: OCT([1]) }), /a Name must be a SEQUENCE/);
  refuses(build({ subject: SEQ(SEQ(SEQ(OID(O.CN), tlv(0x0c, utf8('x'))))) }), /a RelativeDistinguishedName must be a SET/);
  refuses(build({ subject: SEQ(SET(SEQ(OID(O.CN)))) }), /bad AttributeTypeAndValue/, 'a type with no value');
  refuses(build({ subject: SEQ(SET(SEQ())) }), /bad AttributeTypeAndValue/, 'neither');
  refuses(build({ subject: SEQ(SET()) }), /an RDN cannot be empty/);
  refuses(build({ subject: SEQ(SET(SEQ(OID(O.CN), tlv(0x04, [65])))) }), /unsupported string type 0x4/);
  refuses(build({ subject: SEQ(SET(SEQ(OID(O.CN), tlv(0x12, [49])))) }), /unsupported string type 0x12/, 'NumericString is not a name string here');
});

test('every string type a name can use decodes to the right characters', () => {
  const cn = (tag: number, bytes: number[]): string => mk({ subject: SEQ(rdn(O.CN, bytes, tag)) }).subject[0]![0]!.value;
  assert.equal(cn(0x0c, utf8('Ünï ☃')), 'Ünï ☃');
  assert.equal(cn(0x13, ascii('Printable 1')), 'Printable 1');
  assert.equal(cn(0x16, ascii('ia5@example.com')), 'ia5@example.com');
  assert.equal(cn(0x14, [0x63, 0x61, 0x66, 0xe9]), 'café');
  assert.equal(cn(0x1e, [0x00, 0x41, 0x00, 0xe9, 0x65, 0xe5]), 'Aé日', 'BMPString is UTF-16BE');
  assert.equal(cn(0x1c, [0, 0, 0, 0x41, 0, 0x10, 0xf6, 0xa5]), `A${String.fromCodePoint(0x10f6a5)}`, 'UniversalString is UTF-32BE');
  assert.equal(cn(0x1c, [0, 1, 0xf6, 0]), '\u{1f600}');
  refuses(build({ subject: SEQ(rdn(O.CN, [0xff, 0xfe, 0x41], 0x0c)) }), /a UTF8String is not valid UTF-8/);
  refuses(build({ subject: SEQ(rdn(O.CN, [0xc3], 0x0c)) }), /a UTF8String is not valid UTF-8/, 'a cut-off multi-byte character');
  refuses(build({ subject: SEQ(rdn(O.CN, [0, 0x41, 0], 0x1e)) }), /BMPString has an odd length/);
  refuses(build({ subject: SEQ(rdn(O.CN, [0, 0, 0x41], 0x1c)) }), /UniversalString length is not a multiple of 4/);
  refuses(build({ subject: SEQ(rdn(O.CN, [0, 0, 0, 0x41, 0, 0], 0x1c)) }), /UniversalString length is not a multiple of 4/, 'a trailing half character');
  refuses(build({ subject: SEQ(rdn(O.CN, [0x7f, 0xff, 0xff, 0xff], 0x1c)) }), /UniversalString/, 'a code point beyond Unicode is a certificate error, not a crash');
  refuses(build({ subject: SEQ(rdn(O.CN, [0xff, 0xff, 0xff, 0xff], 0x1c)) }), /UniversalString/);
  refuses(build({ subject: SEQ(rdn(O.CN, [0, 0x11, 0, 0], 0x1c)) }), /beyond Unicode/, 'one past U+10FFFF');
  assert.equal(cn(0x1c, [0, 0x10, 0xff, 0xff]), String.fromCodePoint(0x10ffff), 'U+10FFFF itself is fine');
});

test('RFC 4514 escaping: control characters, edge spaces and the # prefix', () => {
  const t = (v: string): string => nameToString([[{ type: 'CN', oid: O.CN, value: v }]]);
  assert.equal(t('a\u0001b'), 'CN=a\\01b');
  assert.equal(t('a\u001fb'), 'CN=a\\1fb');
  assert.equal(t('a\nb'), 'CN=a\\0ab', 'a newline is escaped as two hex digits');
  assert.equal(t(' lead'), 'CN=\\ lead');
  assert.equal(t('trail '), 'CN=trail\\ ');
  assert.equal(t(' both '), 'CN=\\ both\\ ');
  assert.equal(t('#hash'), 'CN=\\#hash');
  assert.equal(t('mid # dle'), 'CN=mid # dle');
  assert.equal(t('a<b>c;d=e\\f'), 'CN=a\\<b\\>c\\;d\\=e\\\\f');
  assert.equal(nameToString([[{ type: 'CN', oid: O.CN, value: 'a' }, { type: 'O', oid: O.O, value: 'b' }]]), 'CN=a+O=b');
});

test('object identifiers decode arc by arc, including the first byte pair and the largest arc', () => {
  const ekuOf = (...oids: Bytes[]): readonly string[] | undefined => mk({ exts: [ext(X.eku, SEQ(...oids))] }).extendedKeyUsage;
  assert.deepEqual(ekuOf(OID('1.0.5'), OID('2.0.1'), OID('0.39'), OID('1.39.2'), OID('2.999'), OID('0.0'), OID('1.3.6.1.4.1.311.21.7')), ['1.0.5', '2.0.1', '0.39', '1.39.2', '2.999', '0.0', '1.3.6.1.4.1.311.21.7']);
  assert.deepEqual(ekuOf(OID('1.3.35184372088831')), ['1.3.35184372088831'], 'the largest arc that is safe to multiply');
  assert.throws(() => mk({ exts: [ext(X.eku, SEQ(OID('1.3.35184372088832')))] }), /OID arc is too large/);
  assert.throws(() => mk({ exts: [ext(X.eku, SEQ(OID('1.3.70368744177664')))] }), /OID arc is too large/);
  assert.throws(() => mk({ exts: [ext(X.eku, SEQ(tlv(0x06, [0x2b, 0x86])))] }), /OBJECT IDENTIFIER is truncated/);
  assert.throws(() => mk({ exts: [ext(X.eku, SEQ(tlv(0x06, [0x2b, 0x06, 0x81])))] }), /OBJECT IDENTIFIER is truncated/, 'truncated after a complete arc');
  assert.throws(() => mk({ exts: [ext(X.eku, SEQ(tlv(0x06, [])))] }), /expected an OBJECT IDENTIFIER/, 'an empty OID');
  assert.throws(() => mk({ exts: [ext(X.eku, SEQ(tlv(0x04, [0x2b, 0x06])))] }), /expected an OBJECT IDENTIFIER/, 'a non-OID where an OID belongs');
});

test('extensions: duplicates, malformed wrappers and trailing bytes are refused by name', () => {
  refuses(build({ exts: [bcExt(true), bcExt(false)] }), /duplicate extension 2\.5\.29\.19/);
  refuses(build({ exts: [SEQ(OID(X.bc))] }), /bad extension/, 'an extension with no value');
  refuses(build({ exts: [SEQ(OID(X.bc), INT(1))] }), /bad extension/, 'a value that is not an OCTET STRING');
  refuses(build({ exts: [SEQ(OID(X.bc), BOOL(true), INT(1))] }), /bad extension/, 'critical flag then a non-OCTET');
  refuses(build({ exts: [SEQ(OID(X.bc), BOOL(true), OCT(SEQ()), OCT(SEQ()))] }), /bad extension/, 'two values');
  refuses(build({ exts: [SEQ(OID(X.bc), OCT(SEQ()), OCT(SEQ()))] }), /bad extension/, 'two values without a flag');
  refuses(build({ exts: [SEQ(OID(X.bc), OCT(SEQ(), SEQ()))] }), /trailing bytes in an extension/);
  refuses(build({ exts: [SEQ(OID(X.bc), OCT())] }), /DER is truncated/, 'an empty value cannot hold a DER element');
  refuses(build({ exts: [SEQ(INT(1), OCT(SEQ()))] }), /expected an OBJECT IDENTIFIER/, 'an extension that does not start with an OID');
});

test('the critical flag: absent and FALSE are not critical, any non-zero byte is; only unknown critical ones are listed', () => {
  const unknown = (critical: boolean | undefined, flagByte?: number): readonly string[] => {
    const e = flagByte === undefined ? ext('1.2.3.4', SEQ(), critical) : SEQ(OID('1.2.3.4'), tlv(0x01, [flagByte]), OCT(SEQ()));
    return mk({ exts: [e] }).unknownCriticalExtensions;
  };
  assert.deepEqual(unknown(undefined), []);
  assert.deepEqual(unknown(false), []);
  assert.deepEqual(unknown(true), ['1.2.3.4']);
  assert.deepEqual(unknown(true, 0x01), ['1.2.3.4'], 'DER says 0xFF, but any non-zero byte means critical');
  assert.deepEqual(unknown(false, 0x00), []);
  const two = mk({ exts: [ext('1.2.3.4', SEQ(), true), ext('1.2.3.5', SEQ(), true), ext('1.2.3.6', SEQ(), false)] });
  assert.deepEqual(two.unknownCriticalExtensions, ['1.2.3.4', '1.2.3.5']);
});

test('every extension this block understands may be critical; name constraints are not among them', () => {
  const understood: [string, Bytes][] = [
    [X.san, SEQ(dnsGn('a.example'))], [X.bc, SEQ()], [X.ku, BITS(7, 0x80)], [X.eku, SEQ(OID('1.3.6.1.5.5.7.3.1'))], [X.ski, OCT([1, 2])],
    [X.aki, SEQ(prim(0, [1, 2]))], [X.aia, SEQ()], [X.feature, SEQ(INT(5))], ['2.5.29.32', SEQ()], ['2.5.29.31', SEQ()], ['2.5.29.18', SEQ()],
    ['1.3.6.1.4.1.11129.2.4.2', OCT([0, 0])], ['2.5.29.9', SEQ()],
  ];
  for (const [oid, body] of understood) assert.deepEqual(mk({ exts: [ext(oid, body, true)] }).unknownCriticalExtensions, [], oid);
  // A critical nameConstraints this block does not enforce must not be waved through (RFC 5280 4.2: reject what you cannot process).
  assert.deepEqual(mk({ exts: [ext(X.nc, SEQ(), true)] }).unknownCriticalExtensions, [X.nc]);
  assert.deepEqual(mk({ exts: [ext(X.nc, SEQ(), false)] }).unknownCriticalExtensions, []);
  assert.deepEqual(mk({ exts: [ext('2.5.29.33', SEQ(), true)] }).unknownCriticalExtensions, ['2.5.29.33'], 'policyMappings');
});

test('subjectAltName: each name kind lands in its own list and unknown kinds are ignored', () => {
  const c = mk({
    exts: [sanExt(
      dnsGn('a.example'), prim(1, ascii('ops@example.com')), prim(6, ascii('https://example.com/x')), ipGn([10, 0, 0, 1]),
      prim(8, [1, 2, 3, 4]), prim(0, [1]), tlv(0xa4, SEQ()), prim(3, [1]), ipGn([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]),
    )],
  });
  assert.deepEqual(c.dnsNames, ['a.example']);
  assert.deepEqual(c.emails, ['ops@example.com']);
  assert.deepEqual(c.uris, ['https://example.com/x']);
  assert.deepEqual(c.ipAddresses, ['10.0.0.1', '::1'], 'a registeredID of four bytes is not an address');
  assert.throws(() => mk({ exts: [sanExt(ipGn([1, 2, 3, 4, 5]))] }), /an iPAddress must be 4 or 16 bytes/);
  assert.throws(() => mk({ exts: [sanExt(ipGn([]))] }), /an iPAddress must be 4 or 16 bytes/);
  assert.throws(() => mk({ exts: [sanExt(ipGn(new Array<number>(8).fill(1)))] }), /an iPAddress must be 4 or 16 bytes/, 'an address-and-mask pair is a name constraint, not a SAN');
});

test('IPv6 addresses print in the shortest standard form: the longest run of zeros, the first on a tie, never a single zero', () => {
  const v6 = (...g: number[]): string => mk({ exts: [sanExt(ipGn(g.flatMap((x) => [x >> 8, x & 255])))] }).ipAddresses[0]!;
  assert.equal(v6(1, 2, 3, 4, 5, 6, 7, 8), '1:2:3:4:5:6:7:8', 'no zero run, nothing compressed');
  assert.equal(v6(1, 0, 2, 3, 4, 5, 6, 7), '1:0:2:3:4:5:6:7', 'a single zero group is not compressed');
  assert.equal(v6(1, 0, 0, 2, 3, 4, 5, 6), '1::2:3:4:5:6', 'a run of exactly two is compressed');
  assert.equal(v6(1, 0, 0, 2, 0, 0, 3, 4), '1::2:0:0:3:4', 'on a tie the first run wins');
  assert.equal(v6(1, 0, 0, 2, 0, 0, 0, 3), '1:0:0:2::3', 'the longer run wins even when it is later');
  assert.equal(v6(1, 0, 0, 0, 2, 0, 0, 3), '1::2:0:0:3', 'the longer run wins even when it is earlier');
  assert.equal(v6(0, 0, 1, 2, 3, 4, 5, 6), '::1:2:3:4:5:6', 'a run at the start');
  assert.equal(v6(1, 2, 3, 4, 5, 6, 0, 0), '1:2:3:4:5:6::', 'a run at the end');
  assert.equal(v6(0, 0, 0, 0, 0, 0, 0, 0), '::');
  assert.equal(v6(0, 0, 0, 0, 0, 0, 0, 1), '::1');
  assert.equal(v6(0x2001, 0xdb8, 0, 0, 0, 0, 0, 0xabcd), '2001:db8::abcd');
  assert.equal(v6(0xffff, 0, 1, 0, 0, 0, 0, 0), 'ffff:0:1::', 'a lone zero before a longer run stays');
});

test('basicConstraints: cA flag, path length arithmetic, and the shapes that are refused', () => {
  const bcRaw = (...c: Bytes[]): Certificate => mk({ exts: [ext(X.bc, SEQ(...c), true)] });
  assert.deepEqual([bcRaw().isCa, bcRaw().pathLen], [false, undefined], 'an empty basicConstraints is not a CA');
  assert.deepEqual([bcRaw(BOOL(false)).isCa, bcRaw(BOOL(true)).isCa], [false, true]);
  assert.equal(bcRaw(BOOL(true), INT(0)).pathLen, 0);
  assert.equal(bcRaw(BOOL(true), INT(2, 1)).pathLen, 513);
  assert.equal(bcRaw(BOOL(true), INT(1, 2)).pathLen, 258);
  assert.equal(bcRaw(BOOL(true), INT(1, 0, 0, 0)).pathLen, 16_777_216, 'four bytes are allowed');
  assert.equal(bcRaw(INT(7)).pathLen, 7, 'a length without cA is read as written; the chain builder only consults it on CAs');
  assert.throws(() => bcRaw(BOOL(true), INT(1, 0, 0, 0, 0)), /bad pathLenConstraint/, 'five bytes');
  assert.throws(() => bcRaw(BOOL(true), INT(0x80)), /bad pathLenConstraint/, 'negative');
  assert.throws(() => bcRaw(BOOL(true), INT(0xff, 0xff)), /bad pathLenConstraint/, 'negative, two bytes');
});

test('keyUsage: all nine bits in order, extra bits ignored, short or mistyped values refused', () => {
  const ku = (...bytes: number[]): readonly string[] | undefined => mk({ exts: [kuExt(...bytes)] }).keyUsage;
  assert.deepEqual(ku(0xff, 0x80), ['digitalSignature', 'contentCommitment', 'keyEncipherment', 'dataEncipherment', 'keyAgreement', 'keyCertSign', 'cRLSign', 'encipherOnly', 'decipherOnly']);
  assert.deepEqual(ku(0xff, 0xff), ['digitalSignature', 'contentCommitment', 'keyEncipherment', 'dataEncipherment', 'keyAgreement', 'keyCertSign', 'cRLSign', 'encipherOnly', 'decipherOnly'], 'bits beyond decipherOnly are not names');
  assert.deepEqual(ku(0x00, 0x7f), [], 'only undefined bits set');
  assert.deepEqual(ku(0x04), ['keyCertSign']);
  assert.deepEqual(ku(0x00, 0x80), ['decipherOnly']);
  assert.deepEqual(ku(0x01), ['encipherOnly']);
  assert.deepEqual(ku(0x01, 0x80), ['encipherOnly', 'decipherOnly']);
  assert.deepEqual(ku(0x80), ['digitalSignature']);
  assert.deepEqual(ku(0x00), []);
  assert.throws(() => mk({ exts: [ext(X.ku, tlv(0x03, [0]), true)] }), /bad keyUsage/, 'only the unused-bits byte');
  assert.throws(() => mk({ exts: [ext(X.ku, OCT([0, 0x80]), true)] }), /bad keyUsage/, 'not a BIT STRING');
});

test('extendedKeyUsage names every purpose it knows and passes unknown ones through', () => {
  const all: [string, string][] = [
    ['1.3.6.1.5.5.7.3.1', 'serverAuth'], ['1.3.6.1.5.5.7.3.2', 'clientAuth'], ['1.3.6.1.5.5.7.3.3', 'codeSigning'], ['1.3.6.1.5.5.7.3.4', 'emailProtection'],
    ['1.3.6.1.5.5.7.3.8', 'timeStamping'], ['1.3.6.1.5.5.7.3.9', 'ocspSigning'], ['2.5.29.37.0', 'anyExtendedKeyUsage'],
  ];
  assert.deepEqual(mk({ exts: [ekuExt(...all.map(([o]) => o), '1.3.6.1.4.1.311.10.3.4')] }).extendedKeyUsage, [...all.map(([, n]) => n), '1.3.6.1.4.1.311.10.3.4']);
});

test('key identifiers: hex of the whole value; a subjectKeyIdentifier must be an OCTET STRING; the authorityKeyIdentifier keyIdentifier is found by its tag', () => {
  assert.equal(mk({ exts: [skiExt(0x01, 0xab, 0x00, 0xff)] }).subjectKeyId, '01ab00ff');
  assert.throws(() => mk({ exts: [ext(X.ski, tlv(0x03, [0, 1]))] }), /bad subjectKeyIdentifier/);
  assert.equal(mk({ exts: [akiExt(0xde, 0xad, 0xbe, 0xef)] }).authorityKeyId, 'deadbeef');
  const fromIssuerFirst = mk({ exts: [ext(X.aki, SEQ(tlv(0xa1, [1, 2]), prim(0, [0xca, 0xfe]), prim(2, [9])))] });
  assert.equal(fromIssuerFirst.authorityKeyId, 'cafe', 'the [0] element, wherever it sits');
  assert.equal(mk({ exts: [ext(X.aki, SEQ(tlv(0xa1, [1, 2]), prim(2, [9])))] }).authorityKeyId, undefined, 'no keyIdentifier at all');
  assert.equal(mk({ exts: [ext(X.aki, SEQ())] }).authorityKeyId, undefined);
});

test('authorityInfoAccess: OCSP and caIssuers URIs are listed, anything else is ignored', () => {
  const ad = (method: string, loc: Bytes): Bytes => SEQ(OID(method), loc);
  const uri = (s: string): Bytes => prim(6, ascii(s));
  const c = mk({
    exts: [ext(X.aia, SEQ(
      ad('1.3.6.1.5.5.7.48.1', uri('http://ocsp.example/1')), ad('1.3.6.1.5.5.7.48.2', uri('http://ca.example/a.crt')),
      ad('1.3.6.1.5.5.7.48.1', prim(2, ascii('ocsp.example'))), ad('1.3.6.1.5.5.7.48.2', prim(2, ascii('ca.example'))),
      ad('1.3.6.1.5.5.7.48.5', uri('http://other.example/')), SEQ(OID('1.3.6.1.5.5.7.48.1')), SEQ(),
      ad('1.3.6.1.5.5.7.48.1', uri('http://ocsp.example/2')),
    ))],
  });
  assert.deepEqual(c.ocspUrls, ['http://ocsp.example/1', 'http://ocsp.example/2']);
  assert.deepEqual(c.caIssuerUrls, ['http://ca.example/a.crt']);
});

test('TLS Feature: status_request (5) or status_request_v2 (17) means must-staple, nothing else does', () => {
  const feature = (...c: Bytes[]): boolean => mk({ exts: [ext(X.feature, SEQ(...c))] }).mustStaple;
  assert.equal(feature(INT(5)), true);
  assert.equal(feature(INT(17)), true);
  assert.equal(feature(INT(2), INT(5)), true, 'any one of the features is enough');
  assert.equal(feature(INT(7)), false);
  assert.equal(feature(INT(3)), false);
  assert.equal(feature(INT(0)), false);
  assert.equal(feature(), false);
  assert.equal(feature(INT(7), INT(9)), false);
  assert.equal(feature(OCT([5])), false, 'right byte, wrong type');
  assert.equal(feature(INT(5, 0)), false, 'a two-byte INTEGER that starts with 5 is 1280');
  assert.equal(feature(INT(0, 5)), false, 'two bytes is not the single byte the extension uses');
});

test('parseIp accepts what RFC 4291 allows and nothing more', () => {
  const v = (s: string): string | undefined => {
    const b = parseIp(s);
    return b && Buffer.from(b).toString('hex');
  };
  assert.equal(v('255.255.255.255'), 'ffffffff');
  assert.equal(v('1.22.33.4'), '01162104');
  assert.equal(v('0.0.0.0'), '00000000');
  for (const s of ['256.1.1.1', '1.256.1.1', '1.1.256.1', '1.1.1.256', '300.1.1.1', '1.2.3.4abc', '1.2.3.4.5', '1.2.3.4 ', ' 1.2.3.4', '1.2.3', '01.2.3.4', '1.2.3.04']) assert.equal(parseIp(s), undefined, s);
  assert.equal(v('1:2:3:4:5:6:7:8'), '00010002000300040005000600070008');
  assert.equal(v('1:2:3:4:5:6:7::'), '00010002000300040005000600070000', 'a trailing :: stands for one group of zeros');
  assert.equal(v('::2:3:4:5:6:7:8'), '00000002000300040005000600070008', 'a leading :: stands for one group of zeros');
  assert.equal(v('1:2:3::4:5:6:7'), '00010002000300000004000500060007');
  assert.equal(v('::'), '00000000000000000000000000000000');
  assert.equal(v('::1.2.3.4'), '00000000000000000000000001020304');
  assert.equal(v('1:2:3:4:5:6:1.2.3.4'), '00010002000300040005000601020304');
  assert.equal(v('ABCD::EF01'), 'abcd000000000000000000000000ef01');
  for (const s of ['1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', '1:2:3:4::5:6:7:8', '1:2:3:4:5:6:7:8::', '::1:2:3:4:5:6:7:8', '1::2::3', ':1:2:3:4:5:6:7', '1:2:3:4:5:6:7:', '::1.2.3.4:5', '::1.2.3', '::1.2.3.x', '::1.2.3.256', '12345::1', 'g::1', '1:2', 'abcd', '', ':', ':::', '1:::2', '::1 ', ' ::1', '::1%eth0']) assert.equal(parseIp(s), undefined, JSON.stringify(s));
});

test('PEM: whitespace anywhere in the base64 is fine, bad base64 and unclosed blocks are named', () => {
  const crlf = PEM.ca.replace(/\n/g, '\r\n');
  assert.equal(parseCertificate(crlf).id, root.id);
  const indented = PEM.ca.replace(/\n/g, '\n\t  ');
  assert.equal(parsePem(indented)[0]!.id, root.id);
  const armour = (body: string): string => `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`;
  assert.throws(() => parsePem(armour('QUJDR')), /bad base64 in a PEM block/, 'length not a multiple of four');
  assert.throws(() => parsePem(armour('QU=D')), /bad base64 in a PEM block/, 'padding in the middle');
  assert.throws(() => parsePem(armour('QUJD====')), /bad base64 in a PEM block/, 'too much padding');
  assert.throws(() => parsePem(armour('QUJD')), (e: unknown) => e instanceof CertError && !/base64/.test(e.message), 'valid base64 that is not a certificate');
  assert.throws(() => parsePem(armour('!!!!')), /malformed or not closed/);
  assert.throws(() => parsePem('-----BEGIN CERTIFICATE-----\nQUJD'), /malformed or not closed/);
  assert.throws(() => parsePem(`${PEM.ca}-----BEGIN CERTIFICATE-----\nQUJD`), /malformed or not closed/, 'a good block then an unclosed one');
  assert.throws(() => parsePem(5 as unknown as string), /PEM must be text/);
  assert.deepEqual(parsePem('x'.repeat(256 * 1024 * 8)), [], 'exactly the size limit');
  assert.throws(() => parsePem('x'.repeat(256 * 1024 * 8 + 1)), /PEM bundle is too large/);
  assert.equal(parsePem(PEM.ca.repeat(200)).length, 200, 'a full bundle');
});

test('signature algorithms: ECDSA, RSA and Ed25519 certificates verify under their own key and under nothing else', () => {
  const issuerOf = (k: Key): Certificate => mk({ key: k, subject: name('CA'), issuer: name('CA') });
  const signedBy = (k: Key): Certificate => mk({ key: K0, signer: k, subject: name('leaf'), issuer: name('CA') });
  const ec = ecKey();
  const rsa = rsaKey();
  const ed = edKey();
  const cases: [string, Key][] = [
    ['ecdsa-sha256', ec], ['ecdsa-sha384', withHash(ec, 'sha384')], ['ecdsa-sha512', withHash(ec, 'sha512')],
    ['rsa-sha256', rsa], ['rsa-sha384', withHash(rsa, 'sha384')], ['rsa-sha512', withHash(rsa, 'sha512')], ['ed25519', ed],
  ];
  for (const [label, k] of cases) {
    const c = signedBy(k);
    assert.equal(c.signatureAlgorithm, k.oid, label);
    assert.equal(verifySignature(c, issuerOf(k)), true, label);
    assert.equal(verifySignature(c, issuerOf(ecKey())), false, `${label}: another EC key`);
    assert.equal(verifySignature(c, issuerOf(ed)), k.kind === 'ed' && k === ed, `${label}: an Ed25519 key`);
    assert.equal(verifySignature(c, issuerOf(rsa)), k.kind === 'rsa', `${label}: an RSA key`);
  }
  assert.equal(verifySignature(signedBy(ec), { ...issuerOf(ec), spki: Uint8Array.from([1, 2, 3]) }), false, 'an issuer key that is not a key');
  assert.equal(verifySignature(signedBy(ec), { ...issuerOf(ec), spki: new Uint8Array(0) }), false);
  assert.equal(verifySignature({ ...signedBy(ec), signature: Uint8Array.from([1, 2, 3]) }, issuerOf(ec)), false, 'a signature that is not a signature');
  assert.equal(verifySignature({ ...signedBy(ec), signature: new Uint8Array(0) }, issuerOf(ec)), false);
  // The algorithm field says SHA-384, the bytes were made with SHA-256: no match.
  assert.equal(verifySignature(mk({ key: K0, signer: ec, sigOid: SIG_OIDS.ec.sha384 }), issuerOf(ec)), false);
  assert.equal(verifySignature(mk({ key: K0, signer: ec, sigOid: SIG_OIDS.ec.sha512 }), issuerOf(ec)), false);
  assert.equal(verifySignature(mk({ key: K0, signer: rsa, sigOid: SIG_OIDS.rsa.sha384 }), issuerOf(rsa)), false);
  assert.equal(verifySignature(mk({ key: K0, signer: rsa, sigOid: SIG_OIDS.rsa.sha512 }), issuerOf(rsa)), false);
  for (const oid of ['1.2.840.113549.1.1.5', '1.2.840.113549.1.1.4', '1.2.840.10045.4.1', '1.2.840.113549.1.1.10', '1.3.101.113']) {
    assert.throws(() => verifySignature(mk({ key: K0, signer: ec, sigOid: oid }), issuerOf(ec)), (e: unknown) => e instanceof CertError && e.message === `signature algorithm ${oid} is not supported`, oid);
  }
});

test('normalizeHost: what it accepts, what it lower-cases, and every way it says no', () => {
  assert.equal(normalizeHost('WWW.Example.COM.'), 'www.example.com');
  assert.equal(normalizeHost('2001:DB8::1'), '2001:db8::1');
  assert.equal(normalizeHost('192.0.2.1.'), '192.0.2.1');
  assert.equal(normalizeHost('日本語.jp'), 'xn--wgv71a119e.jp');
  assert.equal(normalizeHost('ÄÖ'), 'xn--4ca0b', 'a name with no ASCII at all is still converted');
  assert.equal(normalizeHost('ÄÖ.DE'), 'xn--4ca0b.de');
  assert.equal(normalizeHost('xn--a.com'), 'xn--a.com', 'an ASCII name is compared as written');
  const l63 = 'a'.repeat(63);
  assert.equal(normalizeHost(`${l63}.com`), `${l63}.com`, 'a 63-character label is allowed');
  assert.equal(normalizeHost(`${l63}.${l63}.${l63}.${'b'.repeat(61)}`)?.length, 253, 'a 253-character name is allowed');
  assert.equal(normalizeHost(`${l63}.${l63}.${l63}.${'b'.repeat(8)}`)?.length, 200, 'a long name is not cut short');
  const bad: unknown[] = [
    5, null, undefined, '', '.', 'a b.com', ' a.com', 'a.com ', 'a\tb.com', 'a/b.com', 'a@b.com', 'a:b.com', 'a?b.com', 'a#b.com', 'a\\b.com', 'a\u0001b.com', 'a\u0000b.com', 'a\nb.com',
    'a..b.com', '.a.com', 'a.com..', `${'a'.repeat(64)}.com`, `${l63}.${l63}.${l63}.${'b'.repeat(62)}`, 'a'.repeat(600), 'é'.repeat(300),
  ];
  for (const h of bad) assert.equal(normalizeHost(h as string), undefined, JSON.stringify(h));
});

test('certificateCoversHost: trailing dots and case in the certificate, wildcards that look right but are not, and IPv4 against IPv6', () => {
  const mk2 = (dns: string[], ips: string[] = []): Certificate => ({ ...leaf, dnsNames: dns, ipAddresses: ips });
  assert.equal(certificateCoversHost(mk2(['www.example.com.']), 'www.example.com'), true, 'a trailing dot in the certificate is dropped');
  assert.equal(certificateCoversHost(mk2(['WWW.EXAMPLE.COM']), 'www.example.com'), true);
  assert.equal(certificateCoversHost(mk2(['*.example.com']), 'a.example.com'), true);
  assert.equal(certificateCoversHost(mk2(['*.api.example.com']), 'x.apx.example.com'), false, 'same shape, different labels');
  assert.equal(certificateCoversHost(mk2(['*.api.example.com']), 'x.api.example.org'), false);
  assert.equal(certificateCoversHost(mk2(['*.a*.example.com']), 'x.a*.example.com'), false, 'a second wildcard anywhere makes the name unusable');
  assert.equal(certificateCoversHost(mk2(['*.example.com']), 'a.b.example.com'), false);
  assert.equal(certificateCoversHost(mk2(['*..example.com']), 'a.b.example.com'), false);
  assert.equal(certificateCoversHost(mk2(['*.com']), 'example.com'), false);
  assert.equal(certificateCoversHost(mk2(['a.example.com', '*.b.example.com']), 'x.b.example.com'), true, 'any entry may match');
  assert.equal(certificateCoversHost(mk2([], ['192.0.2.10']), 'c000:20a::'), false, 'an IPv4 entry is not matched by an IPv6 address that starts with the same four bytes');
  assert.equal(certificateCoversHost(mk2([], ['192.0.2.10']), '192.0.2.10'), true);
  assert.equal(certificateCoversHost(mk2([], ['192.0.2.10']), '192.0.2.10.'), true);
  assert.equal(certificateCoversHost(mk2([], ['2001:db8::1']), '2001:db8::1:0'), false);
  assert.equal(certificateCoversHost(mk2([], ['not an address']), '192.0.2.10'), false, 'a damaged address entry matches nothing and does not throw');
  assert.equal(certificateCoversHost(mk2([], ['::ffff:192.0.2.10']), '192.0.2.10'), false, 'IPv4-mapped is not IPv4');
});

// ---- chains -------------------------------------------------------------------------------------------------------

const NOW2 = Date.UTC(2030, 5, 1);
const val = (nb: string, na: string): Bytes => SEQ(UTC(nb), UTC(na));
const caExts = (pathLen?: number): Bytes[] => [bcExt(true, pathLen), kuExt(KEYCERTSIGN)];
const kCA = ecKey();
const caCert = (cn: string, issuerCn: string, o: CertSpec = {}): Certificate => mk({ key: kCA, subject: name(cn), issuer: name(issuerCn), exts: caExts(), ...o });
const leafCert = (cn: string, issuerCn: string, o: CertSpec = {}): Certificate => mk({ key: ecKey(), signer: kCA, subject: name(cn), issuer: name(issuerCn), ...o });
function ladder(n: number): { root: Certificate; ints: Certificate[]; leaf: Certificate } {
  const root = caCert('R', 'R');
  const ints: Certificate[] = [];
  let up = 'R';
  for (let i = 1; i <= n; i++) {
    ints.push(caCert(`I${i}`, up));
    up = `I${i}`;
  }
  return { root, ints, leaf: leafCert('leaf', up) };
}

test('chain depth: eight certificates by default, a caller may allow more or fewer, and twelve is the ceiling', () => {
  const l10 = ladder(10);
  const deep = buildChain(l10.leaf, { now: NOW2, roots: [l10.root], intermediates: l10.ints });
  assert.equal(deep.trusted, false, 'ten intermediates are more than the default allows');
  assert.equal(deep.certificates.length, 9);
  assert.deepEqual(deep.problems.map((p) => [p.code, p.certificate, p.message]), [['too-deep', l10.ints[2]!.id, 'the chain is longer than allowed']]);
  const wide = buildChain(l10.leaf, { now: NOW2, roots: [l10.root], intermediates: l10.ints, maxDepth: 12 });
  assert.equal(wide.trusted, true, 'twelve certificates fit in a depth of twelve');
  assert.equal(wide.certificates.length, 12);
  assert.equal(buildChain(l10.leaf, { now: NOW2, roots: [l10.root], intermediates: l10.ints, maxDepth: 100 }).trusted, true);
  const l13 = ladder(13);
  assert.equal(buildChain(l13.leaf, { now: NOW2, roots: [l13.root], intermediates: l13.ints, maxDepth: 100 }).trusted, false, 'no caller can lift the ceiling');
  const l1 = ladder(1);
  assert.equal(buildChain(l1.leaf, { now: NOW2, roots: [l1.root], intermediates: l1.ints, maxDepth: 2 }).trusted, true);
  const tight = buildChain(l1.leaf, { now: NOW2, roots: [l1.root], intermediates: l1.ints, maxDepth: 1 });
  assert.deepEqual(tight.problems.map((p) => [p.code, p.certificate]), [['too-deep', l1.ints[0]!.id]]);
  assert.deepEqual(tight.certificates.map((c) => c.id), [l1.leaf.id, l1.ints[0]!.id]);
});

test('when several paths exist the best one wins: trusted, then fewest problems, then the longest, then the first found', () => {
  // X1 and X2 share one key (a cross-certificate), so the leaf's signature verifies under both.
  const x1 = caCert('X', 'W');
  const x2 = caCert('X', 'V');
  const leaf1 = leafCert('leaf', 'X');
  const via = (pool: Certificate[], roots: Certificate[] = []) => buildChain(leaf1, { now: NOW2, roots, intermediates: pool });
  assert.equal(via([x1, x2]).certificates[1]!.id, x1.id, 'a tie goes to the first');
  assert.equal(via([x2, x1]).certificates[1]!.id, x2.id, 'in pool order, not by anything else');
  const x2old = caCert('X', 'V', { validity: val('200101000000Z', '250101000000Z') });
  assert.equal(via([x2old, x1]).certificates[1]!.id, x1.id, 'one problem beats two, whichever came first');
  assert.equal(via([x1, x2old]).certificates[1]!.id, x1.id);
  assert.deepEqual(via([x2old, x1]).problems.map((p) => p.code), ['unknown-issuer']);
  // Same count of problems: the path that got further wins.
  const y2 = caCert('V', 'U');
  assert.deepEqual(via([x1, x2, y2]).certificates.map((c) => c.id), [leaf1.id, x2.id, y2.id]);
  assert.deepEqual(via([x2, y2, x1]).certificates.map((c) => c.id), [leaf1.id, x2.id, y2.id]);
  assert.deepEqual(via([y2, x1, x2]).certificates.map((c) => c.id), [leaf1.id, x2.id, y2.id]);
  // A trusted path beats an untrusted one however many certificates it has.
  const r = caCert('V', 'V');
  const t = via([x1, x2], [r]);
  assert.equal(t.trusted, true);
  assert.deepEqual(t.certificates.map((c) => c.id), [leaf1.id, x2.id, r.id]);
  assert.equal(via([x2, x1], [r]).trusted, true);
  const sameName = buildChain(leaf1, { now: NOW2, roots: [r], intermediates: [x1, x2, caCert('X', 'V', { serial: INT(9) })] });
  assert.equal(sameName.trusted, true, 'a pool with several certificates under one name keeps all of them');
});

test('the pool keeps every certificate that shares a subject name, in either order', () => {
  assert.equal(buildChain(leaf, { now: NOW, roots: [root], intermediates: [inter, parseCertificate(PEM.fakeint)] }).trusted, true);
  assert.equal(buildChain(leaf, { now: NOW, roots: [root], intermediates: [parseCertificate(PEM.fakeint), inter] }).trusted, true);
  assert.equal(buildChain(leaf, { now: NOW, roots: [parseCertificate(PEM.fakeint), root], intermediates: [inter] }).trusted, true);
});

test('a path length constraint counts intermediates, but not self-issued key-rollover certificates', () => {
  const r = caCert('R', 'R');
  // Build the rollover properly: the old CA key signs a certificate for the new key under the same name.
  const kOld = ecKey();
  const kNew = ecKey();
  const oldCa = mk({ key: kOld, signer: kCA, subject: name('N'), issuer: name('R'), exts: caExts(0) });
  const roll = mk({ key: kNew, signer: kOld, subject: name('N'), issuer: name('N'), exts: caExts() });
  const leafUnder = mk({ key: ecKey(), signer: kNew, subject: name('leaf'), issuer: name('N') });
  assert.equal(roll.selfIssued, true);
  const ok = buildChain(leafUnder, { now: NOW2, roots: [r], intermediates: [oldCa, roll] });
  assert.equal(ok.trusted, true, JSON.stringify(ok.problems));
  assert.deepEqual(ok.certificates.map((c) => c.id), [leafUnder.id, roll.id, oldCa.id, r.id]);
  // A genuine second intermediate under pathLen 0 is refused, and the message says how many were found.
  const mid = mk({ key: kNew, signer: kOld, subject: name('M'), issuer: name('N'), exts: caExts() });
  const leafUnderM = mk({ key: ecKey(), signer: kNew, subject: name('leaf'), issuer: name('M') });
  const bad = buildChain(leafUnderM, { now: NOW2, roots: [r], intermediates: [oldCa, mid] });
  assert.equal(bad.trusted, false);
  assert.deepEqual(bad.problems.map((p) => [p.code, p.certificate, p.message]), [['path-length-exceeded', oldCa.id, 'CN=N allows 0 intermediate(s) below it, found 1']]);
});

test('a certificate offered as its own issuer cannot lengthen the chain', () => {
  const selfSigned = caCert('S', 'S');
  const c = buildChain(selfSigned, { now: NOW2, roots: [caCert('R', 'R')], intermediates: [selfSigned] });
  assert.equal(c.trusted, false);
  assert.deepEqual(c.certificates.map((x) => x.id), [selfSigned.id]);
  assert.deepEqual(c.problems.map((p) => p.code), ['unknown-issuer']);
});

test('chain problems carry the certificate they are about and a message a person can act on', () => {
  const r = caCert('R', 'R');
  const i = caCert('I', 'R');
  const l = leafCert('leaf', 'I', { exts: [sanExt(dnsGn('a.example'))] });
  const good = buildChain(l, { now: NOW2, roots: [r], intermediates: [i], host: 'a.example' });
  assert.equal(good.trusted, true, JSON.stringify(good.problems));
  const msgs = (c: ReturnType<typeof buildChain>): string[] => c.problems.map((p) => `${p.code}|${p.message}`);
  assert.deepEqual(msgs(buildChain(l, { now: NOW2, roots: [r], intermediates: [i], host: 'evil.example' })), ['host-mismatch|CN=leaf does not cover evil.example']);
  assert.deepEqual(msgs(buildChain(l, { now: NOW2, roots: [r] })), ['unknown-issuer|no certificate for the issuer of CN=leaf (CN=I)']);
  const forgedLeaf = mk({ key: ecKey(), signer: ecKey(), subject: name('leaf'), issuer: name('I') });
  assert.deepEqual(msgs(buildChain(forgedLeaf, { now: NOW2, roots: [r], intermediates: [caCert('I', 'R')] })), ['bad-signature|the signature on CN=leaf does not verify under CN=I']);
  const notCa = mk({ key: kCA, subject: name('I'), issuer: name('R') });
  assert.deepEqual(msgs(buildChain(l, { now: NOW2, roots: [r], intermediates: [notCa] })), ['not-a-ca|CN=I is not a CA and cannot issue certificates']);
  const noSign = mk({ key: kCA, subject: name('I'), issuer: name('R'), exts: [bcExt(true), kuExt(0x80)] });
  assert.deepEqual(msgs(buildChain(l, { now: NOW2, roots: [r], intermediates: [noSign] })), ['cannot-sign-certificates|CN=I has no keyCertSign usage']);
  const sha1 = leafCert('leaf', 'I', { sigOid: '1.2.840.113549.1.1.5' });
  assert.deepEqual(msgs(buildChain(sha1, { now: NOW2, roots: [r], intermediates: [i] })), ['unsupported-algorithm|signature algorithm 1.2.840.113549.1.1.5 is not supported'], 'an algorithm that is refused is reported once, not also as a bad signature');
  assert.equal(buildChain(sha1, { now: NOW2, roots: [r], intermediates: [i] }).trusted, false);
});

test('validity problems say which end of the interval was missed, and the boundaries are inclusive', () => {
  const r = caCert('R', 'R');
  const l = leafCert('leaf', 'R', { validity: val('300101000000Z', '300601000000Z'), exts: [ext('1.2.3.4', SEQ(), true), ext('1.2.3.5', SEQ(), true)] });
  const msgs = (now: number): string[] => buildChain(l, { now, roots: [r] }).problems.map((p) => `${p.code}|${p.message}`);
  const crit = 'unknown-critical-extension|CN=leaf has critical extension(s) 1.2.3.4, 1.2.3.5 this block does not understand';
  assert.deepEqual(msgs(Date.UTC(2029, 11, 31)), ['not-yet-valid|CN=leaf is not valid until 2030-01-01T00:00:00.000Z', crit]);
  assert.deepEqual(msgs(Date.UTC(2030, 0, 1)), [crit], 'the first instant is inside');
  assert.deepEqual(msgs(Date.UTC(2030, 5, 1)), [crit], 'the last instant is inside');
  assert.deepEqual(msgs(Date.UTC(2030, 5, 1) + 1), ['expired|CN=leaf expired at 2030-06-01T00:00:00.000Z', crit]);
  const plain = leafCert('leaf', 'R', { validity: val('300101000000Z', '300601000000Z') });
  assert.equal(buildChain(plain, { now: Date.UTC(2030, 0, 1), roots: [r] }).trusted, true);
  assert.equal(buildChain(plain, { now: Date.UTC(2030, 0, 1) - 1, roots: [r] }).trusted, false);
  const oldR = caCert('R', 'R', { validity: val('200101000000Z', '250101000000Z') });
  assert.deepEqual(buildChain(plain, { now: Date.UTC(2030, 0, 1), roots: [oldR] }).problems.map((p) => [p.code, p.certificate]), [['expired', oldR.id]], 'an expired root is a problem too');
});

test('purpose: serverAuth, clientAuth and anyExtendedKeyUsage, and no restriction when there is no extension', () => {
  const r = caCert('R', 'R');
  const l = (...oids: string[]): Certificate => leafCert('leaf', 'R', oids.length ? { exts: [ekuExt(...oids)] } : {});
  const codes = (c: Certificate, purpose?: 'server' | 'client'): string[] => buildChain(c, { now: NOW2, roots: [r], ...(purpose ? { purpose } : {}) }).problems.map((p) => p.code);
  const SERVER = '1.3.6.1.5.5.7.3.1';
  const CLIENT = '1.3.6.1.5.5.7.3.2';
  const ANY = '2.5.29.37.0';
  assert.deepEqual(codes(l(CLIENT), 'server'), ['wrong-purpose']);
  assert.deepEqual(codes(l(CLIENT), 'client'), []);
  assert.deepEqual(codes(l(SERVER), 'client'), ['wrong-purpose']);
  assert.deepEqual(codes(l(SERVER), 'server'), []);
  assert.deepEqual(codes(l(ANY), 'server'), []);
  assert.deepEqual(codes(l(ANY), 'client'), []);
  assert.deepEqual(codes(l('1.3.6.1.5.5.7.3.3'), 'server'), ['wrong-purpose']);
  assert.deepEqual(codes(l('1.3.6.1.5.5.7.3.3')), [], 'no purpose asked, nothing to check');
  assert.deepEqual(codes(l(), 'server'), [], 'a certificate with no extendedKeyUsage is not restricted');
  assert.deepEqual(codes(l(), 'client'), []);
  assert.equal(buildChain(l(CLIENT), { now: NOW2, roots: [r], purpose: 'server' }).problems[0]!.message, 'CN=leaf is not marked for server use');
  assert.equal(buildChain(l(SERVER), { now: NOW2, roots: [r], purpose: 'client' }).problems[0]!.message, 'CN=leaf is not marked for client use');
});

test('a CA that sets a critical nameConstraints this block cannot enforce makes the chain untrusted', () => {
  const r = caCert('R', 'R');
  const constrained = caCert('C', 'R', { exts: [...caExts(), ext(X.nc, SEQ(), true)] });
  const l = leafCert('leaf', 'C');
  const c = buildChain(l, { now: NOW2, roots: [r], intermediates: [constrained] });
  assert.equal(c.trusted, false);
  assert.deepEqual(c.problems.map((p) => [p.code, p.certificate]), [['unknown-critical-extension', constrained.id]]);
  const lenient = caCert('C', 'R', { exts: [...caExts(), ext(X.nc, SEQ(), false)] });
  assert.equal(buildChain(l, { now: NOW2, roots: [r], intermediates: [lenient] }).trusted, true, 'a non-critical constraint may be ignored');
});

// ---- the store ----------------------------------------------------------------------------------------------------

const fmt = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19).replace(/[-:T]/g, '').slice(2)}Z`;
const D = 86_400_000;
const span = (nb: number, na: number): Bytes => SEQ(UTC(fmt(nb)), UTC(fmt(na)));
/** A self-signed certificate that is valid from `nb` to `na`; trusting it as a root makes its chain trivially fine. */
const selfCert = (cn: string, nb: number, na: number, o: CertSpec = {}): Certificate => mk({ key: ecKey(), subject: name(cn), issuer: name(cn), validity: span(nb, na), ...o });
const anchored = (certs: Certificate[], o: { thresholdsDays?: number[] } = {}): CertStore => {
  const s = new CertStore({ roots: certs, ...o });
  for (const c of certs) s.add(c);
  return s;
};
const shape = (a: ReturnType<CertStore['alerts']>[number]): string => `${a.kind}|${a.severity}|${a.subject}|${a.daysLeft}`;

test('expiry thresholds: the alert steps up exactly on the threshold, with a dedupe key per step', () => {
  const table: [number, string, number | undefined][] = [
    [31, 'none', undefined], [30.5, 'none', undefined], [30, 'notice', 30], [15, 'notice', 30], [14, 'warning', 14], [8, 'warning', 14], [7, 'high', 7], [4, 'high', 7],
    [3, 'high', 3], [2, 'high', 3], [1, 'critical', 1], [0, 'critical', 1],
  ];
  for (const [days, severity, bucket] of table) {
    const c = selfCert('x', NOW2 - 10 * D, NOW2 + days * D);
    const a = anchored([c]).alerts(NOW2);
    if (bucket === undefined) {
      assert.deepEqual(a, [], `${days} days`);
      continue;
    }
    assert.equal(a.length, 1, `${days} days`);
    assert.deepEqual([a[0]!.kind, a[0]!.severity, a[0]!.dedupeKey, a[0]!.daysLeft], ['expiring', severity, `${c.id}:expiring:${bucket}`, Math.floor(days)], `${days} days`);
    assert.equal(a[0]!.message, `CN=x expires in ${Math.floor(days)} day(s)`);
    assert.equal(a[0]!.certificate, c.id);
    assert.equal(a[0]!.subject, 'CN=x');
  }
});

test('custom thresholds are sorted for the caller, zero is allowed, and nonsense is refused', () => {
  const c = selfCert('x', NOW2 - D, NOW2 + 10 * D);
  const bucketAt = (thresholds: number[], days: number): string | undefined => {
    const x = selfCert('x', NOW2 - D, NOW2 + days * D);
    return anchored([x], { thresholdsDays: thresholds }).alerts(NOW2)[0]?.dedupeKey.split(':').pop();
  };
  assert.equal(bucketAt([1, 7, 30], 10), '30', 'ascending input');
  assert.equal(bucketAt([7, 30, 1], 5), '7', 'shuffled input');
  assert.equal(bucketAt([7, 30, 1], 0.5), '1');
  assert.equal(bucketAt([30, 7, 1], 10), '30');
  assert.equal(bucketAt([0], 0), '0', 'a threshold of zero fires on the last instant only');
  assert.equal(bucketAt([0], 1), undefined);
  assert.equal(anchored([c], { thresholdsDays: [] }).alerts(NOW2).length, 0, 'no thresholds, no expiry alerts');
  assert.throws(() => new CertStore({ thresholdsDays: [5, -1] }), /thresholds must be non-negative numbers of days/);
  assert.throws(() => new CertStore({ thresholdsDays: [-1, 5] }), /thresholds must be non-negative/);
  assert.throws(() => new CertStore({ thresholdsDays: [Number.NaN] }), CertError);
  new CertStore({ thresholdsDays: [0, 5] });
});

test('not-yet-valid and expired certificates: one alert each, with the exact boundary instants', () => {
  const early = selfCert('x', NOW2 + 5 * D, NOW2 + 50 * D, {});
  const e = anchored([early]).alerts(NOW2);
  assert.deepEqual(e.map((a) => [a.kind, a.severity, a.daysLeft, a.message, a.dedupeKey, a.label]), [['not-yet-valid', 'warning', undefined, `CN=x is not valid until ${new Date(NOW2 + 5 * D).toISOString()}`, `${early.id}:not-yet-valid`, undefined]]);
  assert.deepEqual(anchored([early]).alerts(NOW2 + 5 * D), [], 'valid from the first instant, and 45 days away from any threshold');
  assert.equal(anchored([early]).alerts(NOW2 + 5 * D - 1000).length, 1, 'a second early is still early');
  const old = selfCert('y', NOW2 - 50 * D, NOW2 - 3 * D);
  const x = anchored([old]).alerts(NOW2);
  assert.deepEqual(x.map((a) => [a.kind, a.severity, a.daysLeft, a.message, a.dedupeKey]), [['expired', 'critical', -3, 'CN=y expired 3 day(s) ago', `${old.id}:expired`]]);
  const last = anchored([old]).alerts(old.notAfter);
  assert.deepEqual(last.map((a) => [a.kind, a.daysLeft]), [['expiring', 0]], 'on the last second it is still valid');
  const just = anchored([old]).alerts(old.notAfter + 1000);
  assert.deepEqual(just.map((a) => [a.kind, a.daysLeft, a.message]), [['expired', -1, 'CN=y expired 1 day(s) ago']]);
});

test('a certificate outside its validity gets that alert only; the chain is not judged until it is valid', () => {
  const s = new CertStore();
  const old = selfCert('old', NOW2 - 50 * D, NOW2 - 3 * D);
  const early = selfCert('early', NOW2 + 5 * D, NOW2 + 500 * D);
  s.add(old);
  s.add(early);
  assert.deepEqual(s.alerts(NOW2).map((a) => `${a.kind}|${a.subject}`).sort(), ['expired|CN=old', 'not-yet-valid|CN=early']);
  const edge = selfCert('edge', NOW2, NOW2 + 500 * D);
  const s2 = new CertStore();
  s2.add(edge);
  assert.deepEqual(s2.alerts(NOW2).map((a) => a.kind), ['chain-broken'], 'at the first instant the chain is judged');
  const last = selfCert('last', NOW2 - 500 * D, NOW2);
  const s3 = new CertStore();
  s3.add(last);
  assert.deepEqual(s3.alerts(NOW2).map((a) => a.kind).sort(), ['chain-broken', 'expiring'], 'at the last instant too');
});

test('chain-broken names the first problem that is not the leaf\'s own, and falls back to the leaf\'s', () => {
  const r = caCert('R', 'R');
  const lonely = selfCert('lonely', NOW2 - D, NOW2 + 400 * D);
  const s = new CertStore({ roots: [r] });
  s.add(lonely);
  const a = s.alerts(NOW2);
  assert.equal(a.length, 1);
  assert.deepEqual([a[0]!.kind, a[0]!.severity, a[0]!.daysLeft, a[0]!.message, a[0]!.dedupeKey], ['chain-broken', 'high', undefined, 'no certificate for the issuer of CN=lonely (CN=lonely)', `${lonely.id}:chain-broken:unknown-issuer:${lonely.id}`]);
  // The leaf has its own problem and so does the intermediate; the alert is about the intermediate.
  const oldInt = caCert('I', 'R', { validity: span(NOW2 - 900 * D, NOW2 - 10 * D) });
  const l = leafCert('leaf', 'I', { validity: span(NOW2 - D, NOW2 + 400 * D), exts: [ext('1.2.3.4', SEQ(), true)] });
  const s2 = new CertStore({ roots: [r] });
  s2.add(oldInt);
  s2.add(l);
  const broken = s2.alerts(NOW2).filter((x) => x.certificate === l.id);
  assert.deepEqual(broken.map((x) => x.kind), ['chain-broken']);
  assert.equal(broken[0]!.message, `CN=I expired at ${new Date(oldInt.notAfter).toISOString()}`);
  assert.equal(broken[0]!.dedupeKey, `${l.id}:chain-broken:expired:${oldInt.id}`);
  // Only the leaf's own problem: that one is reported.
  const s3 = new CertStore({ roots: [r] });
  s3.add(l);
  s3.add(caCert('I', 'R', { validity: span(NOW2 - D, NOW2 + 900 * D) }));
  const own = s3.alerts(NOW2).find((x) => x.kind === 'chain-broken')!;
  assert.equal(own.dedupeKey, `${l.id}:chain-broken:unknown-critical-extension:${l.id}`);
  assert.equal(own.message, 'CN=leaf has critical extension(s) 1.2.3.4 this block does not understand');
});

test('missing names and must-staple without a responder carry exact messages, keys and severities, and CAs raise neither', () => {
  const stapling = ext(X.feature, SEQ(INT(5)));
  const c = selfCert('web', NOW2 - D, NOW2 + 400 * D, { exts: [stapling] });
  const s = anchored([c]);
  s.add(c, { hosts: ['web.example', 'b.example'], label: 'prod' });
  const a = s.alerts(NOW2);
  assert.deepEqual(a.map((x) => [x.kind, x.severity, x.label, x.message, x.dedupeKey]), [
    ['must-staple-unavailable', 'critical', 'prod', 'CN=web demands a stapled OCSP response but names no OCSP responder', `${c.id}:must-staple-unavailable`],
    ['san-missing', 'high', 'prod', 'CN=web does not cover b.example', `${c.id}:san-missing:b.example`],
    ['san-missing', 'high', 'prod', 'CN=web does not cover web.example', `${c.id}:san-missing:web.example`],
  ]);
  const ca = selfCert('ca', NOW2 - D, NOW2 + 400 * D, { exts: [bcExt(true), kuExt(KEYCERTSIGN), stapling] });
  const s2 = new CertStore();
  s2.add(ca, { hosts: ['nope.example'] });
  assert.deepEqual(s2.alerts(NOW2), [], 'a CA with no roots, a missing name and an unmet staple promise raises nothing');
});

test('the alert feed is ordered by severity, then fewest days left, then key', () => {
  const certs = [
    selfCert('n28', NOW2 - D, NOW2 + 28.5 * D), selfCert('hi5', NOW2 - D, NOW2 + 5.5 * D), selfCert('n25a', NOW2 - D, NOW2 + 25.5 * D),
    selfCert('warn10', NOW2 - D, NOW2 + 10.5 * D), selfCert('exp3', NOW2 - 50 * D, NOW2 - 3 * D), selfCert('crit', NOW2 - D, NOW2 + 0.5 * D), selfCert('n25b', NOW2 - D, NOW2 + 25.5 * D),
    selfCert('early', NOW2 + 2 * D, NOW2 + 500 * D),
  ];
  const s = anchored(certs);
  const warn = certs.find((c) => c.subjectText === 'CN=warn10')!;
  s.add(warn, { hosts: ['missing.example'] });
  const order = s.alerts(NOW2);
  const n25 = ['CN=n25a', 'CN=n25b'].sort((a, b) => certs.find((c) => c.subjectText === a)!.id.localeCompare(certs.find((c) => c.subjectText === b)!.id));
  assert.deepEqual(order.map(shape), [
    'expired|critical|CN=exp3|-3',
    'expiring|critical|CN=crit|0',
    'san-missing|high|CN=warn10|undefined',
    'expiring|high|CN=hi5|5',
    'not-yet-valid|warning|CN=early|undefined',
    'expiring|warning|CN=warn10|10',
    `expiring|notice|${n25[0]}|25`,
    `expiring|notice|${n25[1]}|25`,
    'expiring|notice|CN=n28|28',
  ]);
});

test('the store: no roots means nothing is trusted, trust() adds a root, re-adding merges what was said, bundles keep their meta', () => {
  const r = caCert('R', 'R');
  const l = leafCert('leaf', 'R', { exts: [sanExt(dnsGn('a.example'))] });
  const s = new CertStore();
  s.add(l);
  s.add(r);
  const before = s.chain(l.id, NOW2);
  assert.equal(before.trusted, false, 'a stored CA is not a trusted root');
  assert.deepEqual(before.problems.map((p) => p.code), ['unknown-issuer']);
  s.trust(r);
  assert.equal(s.chain(l.id, NOW2).trusted, true);
  assert.equal(s.get('nope'), undefined);
  assert.equal(s.get(l.id)?.id, l.id);
  assert.throws(() => s.chain('nope', NOW2), CertError);

  const m = new CertStore({ roots: [l] });
  m.add(l, { hosts: ['a.example', 'b.example'] });
  m.add(l, { label: 'web' });
  const alerts = m.alerts(NOW2);
  assert.deepEqual(alerts.map((a) => [a.kind, a.label, a.dedupeKey]), [['san-missing', 'web', `${l.id}:san-missing:b.example`]], 'the hosts survive a second add');
  m.add(l, { hosts: ['a.example'] });
  assert.deepEqual(m.alerts(NOW2), [], 'a later add replaces what it names');

  const b = new CertStore();
  const got = b.addBundle(`${PEM.ca}${PEM.int}`, { label: 'bundle', hosts: ['x.example'] });
  assert.deepEqual(got.map((c) => c.id), [root.id, inter.id]);
  assert.equal(b.size, 2);
  assert.equal(b.add(PEM.ca).id, root.id);
  assert.equal(b.add(new Uint8Array(pemBytes(PEM.int))).id, inter.id);
  assert.equal(b.size, 2);
});

test('chain() from the store: only stored CAs help, and a host or purpose is checked', () => {
  const r = caCert('R', 'R');
  const i = caCert('I', 'R');
  const l = leafCert('leaf', 'I', { exts: [sanExt(dnsGn('a.example')), ekuExt('1.3.6.1.5.5.7.3.2')] });
  const child = mk({ key: ecKey(), signer: kCA, subject: name('child'), issuer: name('leaf') });
  const s = new CertStore({ roots: [r] });
  for (const c of [i, l, child]) s.add(c);
  assert.equal(s.chain(l.id, NOW2).trusted, true);
  assert.deepEqual(s.chain(l.id, NOW2, { host: 'b.example' }).problems.map((p) => p.code), ['host-mismatch']);
  assert.deepEqual(s.chain(l.id, NOW2, { host: 'a.example' }).problems, []);
  assert.deepEqual(s.chain(l.id, NOW2, { purpose: 'server' }).problems.map((p) => p.code), ['wrong-purpose']);
  assert.deepEqual(s.chain(l.id, NOW2, { purpose: 'client' }).problems, []);
  assert.deepEqual(s.chain(l.id, NOW2, { host: 'a.example', purpose: 'client' }).problems, []);
  const c = s.chain(child.id, NOW2);
  assert.deepEqual(c.problems.map((p) => p.code), ['unknown-issuer'], 'a leaf in the store is not offered as an issuer');
  assert.deepEqual(c.certificates.map((x) => x.id), [child.id]);
});

test('covering(): valid, trusted, non-CA certificates for the host, the one that lasts longest first', () => {
  const r = caCert('R', 'R');
  const san = (h: string): Bytes => sanExt(dnsGn(h));
  const l1 = leafCert('l1', 'R', { validity: span(NOW2 - 10 * D, NOW2 + 100 * D), exts: [san('a.example')] });
  const l2 = leafCert('l2', 'R', { validity: span(NOW2 - 20 * D, NOW2 + 300 * D), exts: [san('a.example')] });
  const l3 = leafCert('l3', 'R', { validity: span(NOW2 - 30 * D, NOW2 + 200 * D), exts: [san('*.api.example')] });
  const other = leafCert('other', 'R', { validity: span(NOW2 - 30 * D, NOW2 + 200 * D), exts: [san('b.example')] });
  const caWithName = caCert('C', 'R', { exts: [...caExts(), san('a.example')] });
  const s = new CertStore({ roots: [r] });
  for (const c of [l1, other, l3, l2, caWithName]) s.add(c);
  assert.deepEqual(s.covering('a.example', NOW2).map((c) => c.id), [l2.id, l1.id]);
  assert.deepEqual(s.covering('A.Example.', NOW2).map((c) => c.id), [l2.id, l1.id]);
  assert.deepEqual(s.covering('x.api.example', NOW2).map((c) => c.id), [l3.id], 'the wildcard covers one label');
  assert.deepEqual(s.covering('a.example', l1.notBefore).map((c) => c.id), [l2.id, l1.id], 'valid from the first instant');
  assert.deepEqual(s.covering('a.example', l1.notBefore - 1000).map((c) => c.id), [l2.id], 'l1 not yet');
  assert.deepEqual(s.covering('a.example', l1.notAfter).map((c) => c.id), [l2.id, l1.id], 'valid through the last instant');
  assert.deepEqual(s.covering('a.example', l1.notAfter + 1000).map((c) => c.id), [l2.id], 'l1 over');
  assert.deepEqual(s.covering('a.example', l2.notBefore - 1000), [], 'nothing was valid yet');
  assert.deepEqual(s.covering('', NOW2), []);
  assert.deepEqual(s.covering('a.example', l2.notAfter + 1000), []);
});

function ocspLeaf(cn: string, o: { url?: string; staple?: boolean } = {}): Certificate {
  const exts: Bytes[] = [];
  if (o.url) exts.push(ext(X.aia, SEQ(SEQ(OID('1.3.6.1.5.5.7.48.1'), prim(6, ascii(o.url))))));
  if (o.staple) exts.push(ext(X.feature, SEQ(INT(5))));
  return selfCert(cn, NOW2 - 100 * D, NOW2 + 400 * D, { exts });
}

test('OCSP stapling plan: every state, risk and piece of advice, ordered by risk and then by subject', () => {
  const U = 'http://ocsp.example/';
  const specs: [string, { url?: string; staple?: boolean }][] = [
    ['plain', {}], ['mustnone', { staple: true }], ['nofetch', { url: U }], ['nofetch-must', { url: U, staple: true }], ['revoked', { url: U, staple: true }],
    ['stale', { url: U }], ['stale-must', { url: U, staple: true }], ['due', { url: U }], ['due-must', { url: U, staple: true }], ['fresh', { url: U }], ['fresh-unknown', { url: U }],
  ];
  const certs = new Map(specs.map(([cn, o]) => [cn, ocspLeaf(cn, o)]));
  const s = new CertStore();
  for (const c of [...certs.values()].reverse()) s.add(c);
  const rec = (cn: string, status: 'good' | 'revoked' | 'unknown', thisUpdate: number, nextUpdate: number): void => s.recordOcsp(certs.get(cn)!.id, { status, thisUpdate, nextUpdate });
  rec('revoked', 'revoked', NOW2 - D, NOW2 + D);
  rec('stale', 'good', NOW2 - 2 * D, NOW2);
  rec('stale-must', 'good', NOW2 - 2 * D, NOW2 - 1);
  rec('due', 'good', NOW2 - 2 * D, NOW2 + 2 * D);
  rec('due-must', 'good', NOW2 - 4 * D, NOW2 + 1000);
  rec('fresh', 'good', NOW2 - D, NOW2 + 7 * D);
  rec('fresh-unknown', 'unknown', NOW2 - D, NOW2 + 7 * D);
  const plan = s.staplingPlan(NOW2);
  assert.equal(plan.length, 11, 'exactly one entry per non-CA certificate');
  const row = (e: (typeof plan)[number]): unknown[] => [e.subject, e.state, e.risk, e.refreshAt, e.ocspUrl, e.mustStaple, e.advice];
  const due = NOW2 - 2 * D + 2 * D;
  assert.deepEqual(plan.map(row), [
    ['CN=mustnone', 'not-available', 'critical', undefined, undefined, true, 'the certificate requires stapling but names no OCSP responder; reissue it'],
    ['CN=nofetch-must', 'no-response', 'critical', NOW2, U, true, `fetch an OCSP response from ${U} now`],
    ['CN=revoked', 'revoked', 'critical', undefined, U, true, 'the certificate is revoked; replace it'],
    ['CN=stale-must', 'stale', 'critical', NOW2, U, true, 'the stapled response has expired; fetch a new one now'],
    ['CN=due-must', 'refresh-due', 'high', NOW2 - 4 * D + (4 * D + 1000) / 2, U, true, 'more than half of the response lifetime has passed; refresh it'],
    ['CN=stale', 'stale', 'high', NOW2, U, false, 'the stapled response has expired; fetch a new one now'],
    ['CN=due', 'refresh-due', 'warning', due, U, false, 'more than half of the response lifetime has passed; refresh it'],
    ['CN=nofetch', 'no-response', 'warning', NOW2, U, false, `fetch an OCSP response from ${U} now`],
    ['CN=fresh', 'fresh', 'none', NOW2 + 3 * D, U, false, 'staple the current response'],
    ['CN=fresh-unknown', 'fresh', 'none', NOW2 + 3 * D, U, false, 'the responder says unknown; staple but investigate'],
    ['CN=plain', 'not-available', 'none', undefined, undefined, false, 'no OCSP responder named; nothing to staple'],
  ]);
  assert.deepEqual(new CertStore().staplingPlan(NOW2), []);
});

test('OCSP stapling plan: the refresh point is the middle of the response lifetime and the response expires at nextUpdate', () => {
  const c = ocspLeaf('one', { url: 'http://ocsp.example/' });
  const s = new CertStore();
  s.add(c);
  s.recordOcsp(c.id, { status: 'good', thisUpdate: NOW2, nextUpdate: NOW2 + 4 * D });
  const at = (now: number): [string, number | undefined] => {
    const e = s.staplingPlan(now)[0]!;
    return [e.state, e.refreshAt];
  };
  assert.deepEqual(at(NOW2 + 2 * D - 1), ['fresh', NOW2 + 2 * D]);
  assert.deepEqual(at(NOW2 + 2 * D), ['refresh-due', NOW2 + 2 * D]);
  assert.deepEqual(at(NOW2 + 4 * D - 1), ['refresh-due', NOW2 + 2 * D]);
  assert.deepEqual(at(NOW2 + 4 * D), ['stale', NOW2 + 4 * D]);
  s.remove(c.id);
  assert.throws(() => s.recordOcsp(c.id, { status: 'good', thisUpdate: NOW2, nextUpdate: NOW2 + 1 }), /no such certificate in the store/);
  s.add(c);
  assert.equal(s.staplingPlan(NOW2)[0]!.state, 'no-response', 'removing a certificate forgets its response');
});
