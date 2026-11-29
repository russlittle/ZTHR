import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Conflict, InvalidId, LimitExceeded, NotFound, Registry, RegistryError, slugify, splitEntityId } from './index.ts';

const make = () => {
  let n = 0;
  let t = 1000;
  return new Registry({ newId: () => `id${++n}`, now: () => ++t });
};

test('slugify folds accents and symbols and never returns an empty id', () => {
  assert.equal(slugify('Kitchen Lamp #2'), 'kitchen_lamp_2');
  assert.equal(slugify('Café Lumière'), 'cafe_lumiere');
  assert.equal(slugify('  ---  '), 'unnamed');
});

test('entity ids must be domain.object_id', () => {
  assert.deepEqual(splitEntityId('light.kitchen_lamp'), { domain: 'light', objectId: 'kitchen_lamp' });
  for (const bad of ['light', 'Light.x', 'light.', '.x', 'light.a.b', 'light.Bad', '']) assert.throws(() => splitEntityId(bad), InvalidId);
});

test('the same platform and unique id is the same entity, and a name clash gets a number', () => {
  const r = make();
  const a = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'u1', originalName: 'Lamp' });
  const again = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'u1', originalName: 'Different' });
  assert.equal(again.id, a.id);
  assert.equal(a.entityId, 'light.lamp');
  const b = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'u2', originalName: 'Lamp' });
  const c = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'u3', originalName: 'Lamp' });
  assert.equal(b.entityId, 'light.lamp_2');
  assert.equal(c.entityId, 'light.lamp_3');
  const sw = r.getOrCreateEntity({ domain: 'switch', platform: 'hue', uniqueId: 'u1', originalName: 'Lamp' });
  assert.notEqual(sw.id, a.id, 'same unique id in another domain is another entity');
});

test('a rename keeps the internal id, refuses a taken id or a changed domain, and the old id still finds it', () => {
  const r = make();
  const a = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'u1', originalName: 'Lamp' });
  r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'u2', originalName: 'Desk' });
  const renamed = r.renameEntityId(a.id, 'light.reading_lamp');
  assert.equal(renamed.id, a.id);
  assert.equal(r.get('light.reading_lamp')?.id, a.id);
  assert.equal(r.get('light.lamp')?.id, a.id, 'old id resolves');
  assert.throws(() => r.renameEntityId(a.id, 'light.desk'), /already used/);
  assert.throws(() => r.renameEntityId(a.id, 'switch.reading_lamp'), /domain cannot change/);
  assert.deepEqual(r.getById(a.id)?.previousEntityIds, ['light.lamp']);
  const back = r.renameEntityId(a.id, 'light.lamp');
  assert.deepEqual(back.previousEntityIds, ['light.reading_lamp']);
});

test('a freed entity id can be taken by a new entity, and the old alias does not steal it', () => {
  const r = make();
  const a = r.getOrCreateEntity({ domain: 'light', platform: 'p', uniqueId: 'a', originalName: 'Lamp' });
  r.renameEntityId(a.id, 'light.old_lamp');
  const b = r.getOrCreateEntity({ domain: 'light', platform: 'p', uniqueId: 'b', originalName: 'Lamp' });
  assert.equal(b.entityId, 'light.lamp');
  assert.equal(r.get('light.lamp')?.id, b.id, 'a live id beats an alias');
});

test('devices with a shared identifier or connection are one device, merged', () => {
  const r = make();
  const e1 = r.addConfigEntry('hue', 'Hue bridge');
  const e2 = r.addConfigEntry('matter', 'Matter');
  const d1 = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', 'abc']], name: 'Bulb' });
  const d2 = r.getOrCreateDevice({ configEntryId: e2.id, connections: [['mac', 'AA:BB']], identifiers: [['hue', 'ABC']], name: 'Bulb' });
  assert.equal(d2.id, d1.id);
  assert.deepEqual(d2.configEntries, [e1.id, e2.id]);
  const d3 = r.getOrCreateDevice({ configEntryId: e2.id, connections: [['mac', 'aa:bb']], name: 'Bulb' });
  assert.equal(d3.id, d1.id, 'connections compare without case');
  assert.equal(d3.identifiers.length, 1);
  assert.throws(() => r.getOrCreateDevice({ configEntryId: e1.id, name: 'x' }), InvalidId);
  assert.throws(() => r.getOrCreateDevice({ configEntryId: 'nope', identifiers: [['x', '1']], name: 'x' }), NotFound);
});

test('the area tree refuses loops and duplicate names, and removal lifts the children', () => {
  const r = make();
  const house = r.addArea('House');
  const ground = r.addArea('Ground floor', { parentId: house.id });
  const kitchen = r.addArea('Kitchen', { parentId: ground.id, aliases: ['Cook room'] });
  assert.deepEqual(r.areaPath(kitchen.id), ['House', 'Ground floor', 'Kitchen']);
  assert.throws(() => r.moveArea(house.id, kitchen.id), /inside itself/);
  assert.throws(() => r.moveArea(house.id, house.id), /inside itself/);
  assert.throws(() => r.addArea('kitchen', { parentId: ground.id }), Conflict);
  r.addArea('Kitchen', { parentId: house.id });
  assert.deepEqual(r.descendantAreas(house.id).map((a) => a.name).sort(), ['Ground floor', 'Kitchen', 'Kitchen']);
  assert.equal(r.findArea('cook ROOM')?.id, kitchen.id);
  r.removeArea(ground.id);
  assert.equal(r.area(kitchen.id)?.parentId, house.id);
  assert.throws(() => r.areaPath(ground.id), NotFound);
});

test('an entity is in its own area, otherwise its device area', () => {
  const r = make();
  const kitchen = r.addArea('Kitchen');
  const hall = r.addArea('Hall');
  const entry = r.addConfigEntry('hue', 'Hue');
  const dev = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'Strip' });
  r.setDeviceArea(dev.id, kitchen.id);
  const a = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'a', deviceId: dev.id, originalName: 'Strip' });
  const b = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'b', deviceId: dev.id, originalName: 'Strip 2' });
  r.updateEntity(b.id, { areaId: hall.id });
  assert.equal(r.effectiveArea(a.id), kitchen.id);
  assert.equal(r.effectiveArea(b.id), hall.id);
  assert.deepEqual(r.entitiesInArea(kitchen.id).map((x) => x.id), [a.id]);
  r.removeArea(hall.id);
  assert.equal(r.effectiveArea(b.id), kitchen.id, 'falls back to the device area when its own area is removed');
  assert.throws(() => r.updateEntity(a.id, { areaId: 'missing' }), NotFound);
});

test('entities in an area can include child areas, and hide disabled and hidden ones by default', () => {
  const r = make();
  const house = r.addArea('House');
  const room = r.addArea('Room', { parentId: house.id });
  const a = r.getOrCreateEntity({ domain: 'light', platform: 'p', uniqueId: 'a', originalName: 'A' });
  const b = r.getOrCreateEntity({ domain: 'light', platform: 'p', uniqueId: 'b', originalName: 'B' });
  const c = r.getOrCreateEntity({ domain: 'light', platform: 'p', uniqueId: 'c', originalName: 'C' });
  for (const x of [a, b, c]) r.updateEntity(x.id, { areaId: room.id });
  r.setEntityDisabled(b.id, true);
  r.updateEntity(c.id, { hiddenBy: 'user' });
  assert.equal(r.entitiesInArea(house.id).length, 0, 'not deep: nothing is directly in the house');
  assert.deepEqual(r.entitiesInArea(house.id, { deep: true }).map((x) => x.id), [a.id]);
  assert.equal(r.entitiesInArea(house.id, { deep: true, includeDisabled: true, includeHidden: true }).length, 3);
});

test('disabling a device switches off its entities, and enabling restores only those it switched off', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const dev = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'Strip' });
  const a = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'a', deviceId: dev.id, originalName: 'A' });
  const b = r.getOrCreateEntity({ domain: 'sensor', platform: 'hue', uniqueId: 'b', deviceId: dev.id, originalName: 'B' });
  r.setEntityDisabled(b.id, true, 'integration');
  r.setDeviceDisabled(dev.id, true);
  assert.equal(r.getById(a.id)?.disabledBy, 'device');
  assert.equal(r.getById(b.id)?.disabledBy, 'integration', 'already off for its own reason');
  assert.equal(r.list().length, 0);
  assert.throws(() => r.setEntityDisabled(a.id, false), /its device is off/);
  const late = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'late', deviceId: dev.id, originalName: 'Late' });
  assert.equal(late.disabledBy, 'device', 'a new entity of a disabled device starts disabled');
  r.setDeviceDisabled(dev.id, false);
  assert.equal(r.getById(a.id)?.disabledBy, undefined);
  assert.equal(r.getById(b.id)?.disabledBy, 'integration');
  assert.deepEqual(r.list().map((x) => x.id), [a.id, late.id]);
});

test('switching an integration off and on touches only what it switched off', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const a = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'a', configEntryId: entry.id, originalName: 'A' });
  const b = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'b', configEntryId: entry.id, originalName: 'B' });
  r.setEntityDisabled(b.id, true);
  r.setConfigEntryDisabled(entry.id, true);
  assert.equal(r.getById(a.id)?.disabledBy, 'config_entry');
  assert.equal(r.getById(b.id)?.disabledBy, 'user');
  r.setConfigEntryDisabled(entry.id, false);
  assert.equal(r.getById(a.id)?.disabledBy, undefined);
  assert.equal(r.getById(b.id)?.disabledBy, 'user');
});

test('removing a config entry removes its entities and the devices no other integration holds', () => {
  const r = make();
  const e1 = r.addConfigEntry('hue', 'Hue');
  const e2 = r.addConfigEntry('matter', 'Matter');
  const only = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', '1']], name: 'Only hue' });
  const shared = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', '2']], name: 'Shared' });
  r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['hue', '2']], name: 'Shared' });
  const child = r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['matter', 'c']], name: 'Child', viaDeviceId: only.id });
  r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'a', deviceId: only.id, originalName: 'A' });
  r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'b', deviceId: shared.id, originalName: 'B' });
  r.getOrCreateEntity({ domain: 'sensor', platform: 'hue', uniqueId: 'c', configEntryId: e1.id, originalName: 'C' });
  const gone = r.removeConfigEntry(e1.id);
  assert.deepEqual(gone.devices, [only.id]);
  assert.deepEqual(gone.entities.sort(), ['light.a', 'sensor.c']);
  assert.deepEqual(r.device(shared.id)?.configEntries, [e2.id]);
  assert.equal(r.device(child.id)?.viaDeviceId, undefined);
  assert.equal(r.get('light.b')?.entityId, 'light.b');
  assert.throws(() => r.removeConfigEntry(e1.id), NotFound);
});

test('friendly names prefer the user, then the integration, then the device with the entity name', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const dev = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'Hall strip' });
  const a = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'a', deviceId: dev.id, originalName: 'Brightness' });
  assert.equal(r.friendlyName(a.id), 'Hall strip Brightness');
  r.renameDevice(dev.id, 'Landing strip');
  assert.equal(r.friendlyName(a.id), 'Landing strip Brightness');
  r.updateEntity(a.id, { name: 'Landing light' });
  assert.equal(r.friendlyName(a.id), 'Landing light');
});

test('orphans are the entities an integration no longer reports', () => {
  const r = make();
  r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'a', originalName: 'A' });
  const b = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'b', originalName: 'B' });
  r.getOrCreateEntity({ domain: 'light', platform: 'other', uniqueId: 'z', originalName: 'Z' });
  assert.deepEqual(r.orphans('hue', ['a']).map((x) => x.id), [b.id]);
});

test('a snapshot restores to the same registry, and a damaged one is refused', () => {
  const r = make();
  const area = r.addArea('Kitchen');
  const entry = r.addConfigEntry('hue', 'Hue');
  const dev = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'Strip' });
  r.setDeviceArea(dev.id, area.id);
  r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'a', deviceId: dev.id, originalName: 'A' });
  const snap = JSON.parse(JSON.stringify(r.snapshot()));
  const back = Registry.restore(snap, { newId: () => 'x' });
  assert.deepEqual(back.snapshot(), r.snapshot());
  assert.throws(() => Registry.restore({ ...snap, entities: [...snap.entities, snap.entities[0]] }, { newId: () => 'x' }), /appears twice/);
  assert.throws(() => Registry.restore({ ...snap, devices: [] }, { newId: () => 'x' }), /missing device/);
  assert.throws(() => Registry.restore({ ...snap, version: 2 }, { newId: () => 'x' }), RegistryError);
});

test('hostile names and ids do not reach the prototype', () => {
  const r = make();
  const e = r.getOrCreateEntity({ domain: 'light', platform: '__proto__', uniqueId: 'constructor', originalName: '__proto__' });
  assert.equal(e.entityId, 'light.proto');
  assert.equal(r.get('light.proto')?.id, e.id);
  assert.equal(r.get('light.constructor'), undefined);
  assert.throws(() => r.addConfigEntry('Bad Domain', 't'), InvalidId);
  assert.throws(() => r.getOrCreateEntity({ domain: 'Light', platform: 'p', uniqueId: 'a' }), InvalidId);
  assert.throws(() => r.getOrCreateEntity({ domain: 'light', platform: 'p', uniqueId: '' }), InvalidId);
});

// ------------------------------------------------------------------ defects found while closing survivors

const light = (r: Registry, uniqueId: string, extra: Record<string, unknown> = {}) => r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId, originalName: uniqueId, ...extra });
const NOPE = /no (entity|area|device|config entry)/;

test('updateEntity changes only name, area, aliases and visibility: it cannot rewrite the id, the entity id or the owner', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const a = light(r, 'a', { configEntryId: entry.id });
  const b = light(r, 'b');
  const hostile = JSON.parse('{"entityId":"light.b","id":"zzz","configEntryId":"other","deviceId":"d9","platform":"x","uniqueId":"u","disabledBy":"user","__proto__":{"polluted":true},"name":"Named"}');
  const out = r.updateEntity(a.id, hostile);
  assert.equal(out.name, 'Named');
  assert.equal(out.entityId, 'light.a');
  assert.equal(out.id, a.id);
  assert.equal(out.configEntryId, entry.id);
  assert.equal(out.disabledBy, undefined);
  assert.equal(out.platform, 'hue');
  assert.equal(out.uniqueId, 'a');
  assert.equal(r.get('light.b')?.id, b.id, 'light.b still belongs to b');
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal((out as unknown as Record<string, unknown>).polluted, undefined);
  assert.throws(() => r.updateEntity(a.id, { name: 5 as unknown as string }), InvalidId);
  assert.throws(() => r.updateEntity(a.id, { aliases: 'x' as unknown as string[] }), InvalidId);
  assert.throws(() => r.updateEntity(a.id, { aliases: [5 as unknown as string] }), InvalidId);
  assert.throws(() => r.updateEntity(a.id, { aliases: Array.from({ length: 101 }, () => 'x') }), InvalidId);
  assert.throws(() => r.updateEntity(a.id, { hiddenBy: 'device' as unknown as 'user' }), InvalidId);
  assert.throws(() => r.updateEntity(a.id, { name: 'x'.repeat(256) }), InvalidId);
  assert.equal(r.updateEntity(a.id, { name: 'x'.repeat(255) }).name?.length, 255);
  const al = ['x'];
  const withAliases = r.updateEntity(a.id, { aliases: al });
  al.push('y');
  assert.deepEqual(withAliases.aliases, ['x'], 'the registry keeps its own copy');
  assert.equal(r.updateEntity(a.id, { hiddenBy: 'integration' }).hiddenBy, 'integration');
  const shown = r.updateEntity(a.id, { hiddenBy: undefined });
  assert.equal('hiddenBy' in shown, false);
  const unnamed = r.updateEntity(a.id, { name: undefined });
  assert.equal('name' in unnamed, false);
  assert.equal(r.updateEntity(a.id, { hiddenBy: 'user' }).name, undefined);
});

test('a device found again must name a config entry that exists and cannot be reached through itself', () => {
  const r = make();
  const e1 = r.addConfigEntry('hue', 'Hue');
  const d = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', '1']], name: 'Bulb' });
  assert.throws(() => r.getOrCreateDevice({ configEntryId: 'ghost', identifiers: [['hue', '1']], name: 'Bulb' }), /no config entry ghost/);
  assert.deepEqual(r.device(d.id)?.configEntries, [e1.id], 'nothing foreign was attached');
  assert.throws(() => r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', '1']], name: 'Bulb', viaDeviceId: 'ghost' }), /no device ghost/);
  assert.throws(() => r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', '1']], name: 'Bulb', viaDeviceId: d.id }), Conflict);
  assert.equal(r.device(d.id)?.viaDeviceId, undefined);
});

test('an entity found again by platform and unique id is refused to a different config entry or device', () => {
  const r = make();
  const e1 = r.addConfigEntry('hue', 'Hue one');
  const e2 = r.addConfigEntry('hue', 'Hue two');
  const d1 = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', '1']], name: 'One' });
  const d2 = r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['hue', '2']], name: 'Two' });
  const mine = light(r, 'same', { configEntryId: e1.id, deviceId: d1.id });
  assert.equal(light(r, 'same', { configEntryId: e1.id, deviceId: d1.id }).id, mine.id);
  assert.equal(light(r, 'same').id, mine.id, 'a caller that names no owner gets the entity back');
  assert.throws(() => light(r, 'same', { configEntryId: e2.id }), /another config entry/);
  assert.throws(() => light(r, 'same', { deviceId: d2.id }), /another device/);
  assert.equal(r.list().length, 1);
});

test('orphans can be limited to one config entry so one integration instance cannot stale another', () => {
  const r = make();
  const e1 = r.addConfigEntry('hue', 'Hue one');
  const e2 = r.addConfigEntry('hue', 'Hue two');
  const a = light(r, 'a', { configEntryId: e1.id });
  const b = light(r, 'b', { configEntryId: e2.id });
  assert.deepEqual(r.orphans('hue', [], e1.id).map((x) => x.id), [a.id]);
  assert.deepEqual(r.orphans('hue', [], e2.id).map((x) => x.id), [b.id]);
  assert.deepEqual(r.orphans('hue', []).map((x) => x.id), [a.id, b.id]);
  assert.deepEqual(r.orphans('hue', ['a'], e1.id), []);
});

test('entity ids made from long names stay within the length an entity id may have, and can be renamed', () => {
  const r = make();
  const long = 'x'.repeat(400);
  const a = light(r, 'a', { suggestedObjectId: long });
  const b = light(r, 'b', { suggestedObjectId: long });
  assert.equal(a.entityId.length, 255);
  assert.equal(b.entityId.length, 255);
  assert.notEqual(a.entityId, b.entityId);
  assert.ok(b.entityId.endsWith('_2'));
  assert.equal(r.renameEntityId(a.id, 'light.short').entityId, 'light.short');
  const one = r.getOrCreateEntity({ domain: 'light', platform: 'p', uniqueId: 'k', suggestedObjectId: 'y'.repeat(249) });
  assert.equal(one.entityId.length, 255);
  assert.doesNotThrow(() => splitEntityId(`light.${'a'.repeat(249)}`));
  assert.throws(() => splitEntityId(`light.${'a'.repeat(250)}`), /not an entity id/);
});

test('a registry holds a bounded number of each kind', () => {
  const r = new Registry({ newId: (() => { let n = 0; return () => `i${++n}`; })(), maxPerKind: 2 });
  r.addConfigEntry('a', 't');
  const e = r.addConfigEntry('b', 't');
  assert.throws(() => r.addConfigEntry('c', 't'), LimitExceeded);
  r.addArea('One');
  r.addArea('Two');
  assert.throws(() => r.addArea('Three'), /at most 2 areas/);
  r.getOrCreateDevice({ configEntryId: e.id, identifiers: [['a', '1']], name: 'd1' });
  r.getOrCreateDevice({ configEntryId: e.id, identifiers: [['a', '2']], name: 'd2' });
  assert.throws(() => r.getOrCreateDevice({ configEntryId: e.id, identifiers: [['a', '3']], name: 'd3' }), /at most 2 devices/);
  assert.equal(r.getOrCreateDevice({ configEntryId: e.id, identifiers: [['a', '2']], name: 'd2' }).name, 'd2', 'finding one again is not adding one');
  light(r, 'a');
  light(r, 'b');
  assert.equal(light(r, 'a').uniqueId, 'a', 'finding one again is not adding one');
  assert.throws(() => light(r, 'c'), /at most 2 entities/);
  const snap = r.snapshot();
  assert.throws(() => Registry.restore(snap, { newId: () => 'x', maxPerKind: 1 }), LimitExceeded);
  assert.equal(new Registry({ newId: () => 'x' }).addArea('A').name, 'A');
});

test('restore refuses duplicate ids, malformed entity ids, loops and dangling references', () => {
  const r = make();
  const root = r.addArea('Root');
  const kid = r.addArea('Kid', { parentId: root.id });
  const entry = r.addConfigEntry('hue', 'Hue');
  const dev = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'Strip' });
  const sub = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '2']], name: 'Sub', viaDeviceId: dev.id });
  const ent = light(r, 'a', { deviceId: dev.id, configEntryId: entry.id });
  light(r, 'free');
  void kid; void sub;
  const snap = JSON.parse(JSON.stringify(r.snapshot()));
  const bad = (patch: Record<string, unknown>, re: RegExp | typeof InvalidId) => assert.throws(() => Registry.restore({ ...snap, ...patch }, { newId: () => 'x' }), re);
  assert.ok(Registry.restore(snap, { newId: () => 'x' }));
  assert.throws(() => Registry.restore(null as never, { newId: () => 'x' }), /snapshot is an object/);
  assert.throws(() => Registry.restore({ ...snap, version: 7 }, { newId: () => 'x' }), /unknown snapshot version 7/);
  for (const k of ['configEntries', 'devices', 'entities', 'areas']) bad({ [k]: undefined }, new RegExp(`no list of ${k}`));
  bad({ configEntries: [...snap.configEntries, snap.configEntries[0]] }, /config entries id .* appears twice/);
  bad({ devices: [...snap.devices, snap.devices[0]] }, /devices id .* appears twice/);
  bad({ areas: [...snap.areas, snap.areas[0]] }, /areas id .* appears twice/);
  bad({ entities: [...snap.entities, { ...snap.entities[0], entityId: 'light.other' }] }, /entities id .* appears twice/);
  bad({ entities: [{ ...snap.entities[0], id: 'e-2', entityId: snap.entities[0].entityId }, snap.entities[0]] }, /entity id light\.a appears twice/);
  bad({ entities: [{ ...snap.entities[0], entityId: 'Light.A' }] }, InvalidId);
  bad({ entities: [{ ...snap.entities[0], entityId: '__proto__' }] }, InvalidId);
  bad({ entities: [null] }, /has no id/);
  bad({ entities: [{ ...snap.entities[0], id: '' }] }, /has no id/);
  bad({ areas: snap.areas.map((a: { id: string }) => (a.id === root.id ? { ...a, parentId: kid.id } : a)) }, /is inside itself/);
  bad({ areas: snap.areas.map((a: { id: string }) => (a.id === root.id ? { ...a, parentId: root.id } : a)) }, /is inside itself/);
  bad({ areas: snap.areas.map((a: { id: string }) => (a.id === kid.id ? { ...a, parentId: 'ghost' } : a)) }, /has a missing parent/);
  bad({ devices: snap.devices.map((d: { id: string }) => (d.id === dev.id ? { ...d, areaId: 'ghost' } : d)) }, /is in a missing area/);
  bad({ devices: snap.devices.map((d: { id: string }) => (d.id === dev.id ? { ...d, configEntries: ['ghost'] } : d)) }, /missing config entry/);
  bad({ devices: snap.devices.map((d: { id: string }) => (d.id === dev.id ? { ...d, configEntries: [] } : d)) }, /no config entry/);
  bad({ devices: snap.devices.map((d: { id: string }) => (d.id === sub.id ? { ...d, viaDeviceId: 'ghost' } : d)) }, /missing parent device/);
  bad({ entities: snap.entities.map((x: { id: string }) => (x.id === ent.id ? { ...x, configEntryId: 'ghost' } : x)) }, /has a missing config entry/);
  bad({ entities: snap.entities.map((x: { id: string }) => (x.id === ent.id ? { ...x, areaId: 'ghost' } : x)) }, /is in a missing area/);
  bad({ entities: snap.entities.map((x: { id: string }) => (x.id === ent.id ? { ...x, deviceId: 'ghost' } : x)) }, /has a missing device/);
  const withAreas = JSON.parse(JSON.stringify({ ...snap, devices: snap.devices.map((d: { id: string }) => (d.id === dev.id ? { ...d, areaId: kid.id } : d)), entities: snap.entities.map((x: { id: string }) => (x.id === ent.id ? { ...x, areaId: kid.id } : x)) }));
  assert.equal(Registry.restore(withAreas, { newId: () => 'x' }).effectiveArea(ent.id), kid.id);
});

// ------------------------------------------------------------------ behaviours the survivors showed unchecked

test('entity ids are at most 255 characters and the defaults of a new registry are real', () => {
  assert.equal(splitEntityId(`light.${'a'.repeat(249)}`).objectId.length, 249);
  assert.throws(() => splitEntityId(`light.${'a'.repeat(250)}`), /not an entity id of the form domain\.object_id/);
  const before = Date.now();
  const r = new Registry({ newId: () => 'only' });
  const e = light(r, 'a');
  assert.ok(e.createdAt >= before && e.createdAt <= Date.now());
  assert.equal(e.modifiedAt, e.createdAt);
  assert.throws(() => r.addConfigEntry('hue bridge', 't'), /not an integration domain/);
  assert.throws(() => r.addConfigEntry('hue!', 't'), InvalidId);
  assert.throws(() => r.addConfigEntry('1hue', 't'), InvalidId);
  assert.throws(() => r.getOrCreateEntity({ domain: 'light!', platform: 'p', uniqueId: 'a' }), /is not a domain/);
  assert.throws(() => r.getOrCreateEntity({ domain: 'light', platform: 'p', uniqueId: '' }), /needs a unique id/);
});

test('config entries can be read back, and an unknown one is refused', () => {
  const r = make();
  const e = r.addConfigEntry('hue', 'Hue');
  assert.deepEqual(r.configEntry(e.id), { id: e.id, domain: 'hue', title: 'Hue', disabled: false });
  assert.equal(r.configEntry('ghost'), undefined);
  assert.throws(() => r.setConfigEntryDisabled('ghost', true), /no config entry ghost/);
  assert.throws(() => r.removeConfigEntry('ghost'), /no config entry ghost/);
  r.setConfigEntryDisabled(e.id, true);
  assert.equal(r.configEntry(e.id)?.disabled, true);
  r.setConfigEntryDisabled(e.id, false);
  assert.equal(r.configEntry(e.id)?.disabled, false);
});

test('switching integrations off disables a device only when none of its integrations is on, and never overrides the user', () => {
  const r = make();
  const e1 = r.addConfigEntry('hue', 'Hue');
  const e2 = r.addConfigEntry('matter', 'Matter');
  const dA = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', 'a']], name: 'A' });
  const dB = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['x', 'b']], name: 'B' });
  r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['x', 'b']], name: 'B' });
  const dC = r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['matter', 'c']], name: 'C' });
  const dU = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', 'u']], name: 'U' });
  const dUB = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['x', 'ub']], name: 'UB' });
  r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['x', 'ub']], name: 'UB' });
  r.setDeviceDisabled(dU.id, true);
  r.setDeviceDisabled(dUB.id, true);
  const eC = light(r, 'c', { deviceId: dC.id, configEntryId: e2.id });
  const by = (id: string) => r.device(id)?.disabledBy;
  r.setConfigEntryDisabled(e1.id, true);
  assert.equal(by(dA.id), 'config_entry');
  assert.equal(by(dB.id), undefined, 'still has a live integration');
  assert.equal(by(dC.id), undefined, 'not its integration');
  assert.equal(by(dU.id), 'user');
  assert.equal(by(dUB.id), 'user', 'a live device the user switched off stays off');
  assert.equal(r.getById(eC.id)?.disabledBy, undefined, 'an entity of another integration is untouched');
  r.setConfigEntryDisabled(e2.id, true);
  assert.equal(by(dB.id), 'config_entry');
  assert.equal(by(dC.id), 'config_entry');
  assert.equal(by(dU.id), 'user');
  assert.equal(r.getById(eC.id)?.disabledBy, 'config_entry');
  r.setConfigEntryDisabled(e1.id, false);
  assert.equal(by(dA.id), undefined);
  assert.equal(by(dB.id), undefined, 'one live integration is enough');
  assert.equal(by(dC.id), 'config_entry', 'its own integration is still off');
  assert.equal(by(dU.id), 'user');
  assert.equal(by(dUB.id), 'user');
  assert.equal('disabledBy' in r.device(dA.id)!, false);
  assert.throws(() => r.setDeviceDisabled(dC.id, false), /integration is off/);
  assert.equal(r.device(dC.id)?.disabledBy, 'config_entry');
});

test('a new entity starts as disabled as the integration or device it belongs to, and says why', () => {
  const r = make();
  const e1 = r.addConfigEntry('hue', 'Hue');
  const e2 = r.addConfigEntry('matter', 'Matter');
  const d1 = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', '1']], name: 'One' });
  const d2 = r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['matter', '1']], name: 'Two' });
  const d3 = r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['matter', '3']], name: 'Three' });
  r.setDeviceDisabled(d1.id, true);
  r.setConfigEntryDisabled(e2.id, true);
  assert.equal(light(r, 'a', { deviceId: d1.id }).disabledBy, 'device');
  assert.equal(light(r, 'b', { deviceId: d2.id }).disabledBy, 'config_entry');
  assert.equal(light(r, 'c', { configEntryId: e2.id }).disabledBy, 'config_entry');
  assert.equal(light(r, 'd', { configEntryId: e1.id }).disabledBy, undefined);
  assert.equal(light(r, 'e', { deviceId: d3.id, disabledBy: 'integration' }).disabledBy, 'integration');
  assert.equal(light(r, 'f').disabledBy, undefined);
  const plain = light(r, 'g');
  assert.deepEqual(plain.aliases, []);
  assert.deepEqual(plain.previousEntityIds, []);
  for (const k of ['deviceId', 'configEntryId', 'hiddenBy', 'disabledBy', 'areaId', 'name']) assert.equal(k in plain, false, `no ${k} key`);
  const hidden = light(r, 'h', { hiddenBy: 'user' });
  assert.equal(hidden.hiddenBy, 'user');
  const noName = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'noname' });
  assert.equal('originalName' in noName, false);
  assert.equal(noName.entityId, 'light.noname');
  assert.throws(() => light(r, 'x', { deviceId: 'ghost' }), /no device ghost/);
  assert.throws(() => light(r, 'y', { configEntryId: 'ghost' }), /no config entry ghost/);
});

test('removing a config entry leaves other devices, their entities and their links alone', () => {
  const r = make();
  const e1 = r.addConfigEntry('hue', 'Hue');
  const e2 = r.addConfigEntry('matter', 'Matter');
  const hub = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', 'hub']], name: 'Hub' });
  r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['hue', 'hub']], name: 'Hub' });
  const other = r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['matter', 'o']], name: 'Other' });
  const leaf = r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['matter', 'l']], name: 'Leaf', viaDeviceId: hub.id });
  const mine = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', 'mine']], name: 'Mine' });
  const kept = light(r, 'k', { deviceId: other.id, configEntryId: e2.id });
  r.removeConfigEntry(e1.id);
  assert.equal(r.device(leaf.id)?.viaDeviceId, hub.id, 'its parent is still there');
  assert.equal(r.device(other.id)?.name, 'Other');
  assert.equal(r.device(mine.id), undefined);
  assert.equal(r.getById(kept.id)?.entityId, 'light.k');
  assert.equal(r.configEntry(e1.id), undefined);
});

test('areas: names are trimmed, parents must exist, siblings cannot share a name, and optional fields are absent when not given', () => {
  const r = make();
  const kitchen = r.addArea('  Kitchen  ', { icon: 'mdi:pot' });
  assert.equal(kitchen.name, 'Kitchen');
  assert.equal(kitchen.icon, 'mdi:pot');
  assert.deepEqual(r.addArea('Plain'), { id: 'id2', name: 'Plain', aliases: [] });
  assert.throws(() => r.addArea('   '), /an area needs a name/);
  assert.throws(() => r.addArea('x', { parentId: 'ghost' }), /no area ghost/);
  assert.throws(() => r.addArea('KITCHEN'), /there is already an area "Kitchen" here/);
  assert.deepEqual(r.listAreas().map((a) => a.name), ['Kitchen', 'Plain']);
  assert.deepEqual(r.listAreas().length, 2);
});

test('renaming an area trims, refuses blanks and sibling clashes, and allows other levels and its own name', () => {
  const r = make();
  const house = r.addArea('House');
  const shed = r.addArea('Shed');
  const k1 = r.addArea('Kitchen', { parentId: house.id });
  r.addArea('Pantry', { parentId: house.id });
  assert.throws(() => r.renameArea('ghost', 'x'), /no area ghost/);
  assert.throws(() => r.renameArea(k1.id, '  '), /an area needs a name/);
  assert.throws(() => r.renameArea(k1.id, 'PANTRY'), /there is already an area "Pantry" here/);
  assert.equal(r.renameArea(k1.id, ' kitchen ').name, 'kitchen', 'its own name in another case');
  assert.equal(r.renameArea(k1.id, 'Shed').name, 'Shed', 'the same name one level down is fine');
  assert.equal(r.area(k1.id)?.name, 'Shed');
  assert.equal(r.area(shed.id)?.name, 'Shed');
  assert.equal(r.renameArea(shed.id, 'Barn').name, 'Barn', 'a name used only below does not clash');
  assert.equal(r.renameArea(shed.id, 'Pantry').name, 'Pantry', 'a name used only at another level does not clash');
  assert.equal(r.renameArea(k1.id, 'Hall').parentId, house.id);
});

test('moving an area: to the top, under another, never into itself or its own descendants, never onto a sibling name', () => {
  const r = make();
  const house = r.addArea('House');
  const ground = r.addArea('Ground', { parentId: house.id });
  const kitchen = r.addArea('Kitchen', { parentId: ground.id });
  const garden = r.addArea('Garden');
  r.addArea('Kitchen', { parentId: garden.id });
  assert.throws(() => r.moveArea('ghost', undefined), /no area ghost/);
  assert.throws(() => r.moveArea(ground.id, 'ghost'), /no area ghost/);
  assert.throws(() => r.moveArea(house.id, kitchen.id), /inside itself/);
  assert.throws(() => r.moveArea(house.id, ground.id), /inside itself/);
  assert.throws(() => r.moveArea(kitchen.id, garden.id), /there is already an area "Kitchen" there/);
  const moved = r.moveArea(ground.id, garden.id);
  assert.equal(moved.parentId, garden.id, 'an area with children can move somewhere unrelated');
  assert.deepEqual(r.areaPath(kitchen.id), ['Garden', 'Ground', 'Kitchen']);
  const top = r.moveArea(ground.id, undefined);
  assert.equal('parentId' in top, false);
  assert.equal(r.area(ground.id)?.parentId, undefined);
  assert.equal(r.moveArea(ground.id, undefined).name, 'Ground', 'moving to where it already is');
  assert.equal(r.moveArea(kitchen.id, ground.id).parentId, ground.id, 'a move that keeps its own place and name is fine');
  assert.equal(r.moveArea(garden.id, kitchen.id).parentId, kitchen.id, 'an unrelated area can go under any area');
});

test('removing an area lifts children one level, frees devices and entities, and leaves others alone', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const house = r.addArea('House');
  const room = r.addArea('Room', { parentId: house.id });
  const other = r.addArea('Other');
  const otherKid = r.addArea('Kid', { parentId: other.id });
  const devIn = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'In' });
  const devOut = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '2']], name: 'Out' });
  r.setDeviceArea(devIn.id, house.id);
  r.setDeviceArea(devOut.id, other.id);
  const eIn = light(r, 'in');
  const eOut = light(r, 'out');
  r.updateEntity(eIn.id, { areaId: house.id });
  r.updateEntity(eOut.id, { areaId: other.id });
  assert.throws(() => r.removeArea('ghost'), /no area ghost/);
  r.removeArea(house.id);
  assert.equal(r.area(room.id)?.parentId, undefined);
  assert.equal('parentId' in r.area(room.id)!, false, 'a top-level area has no parent key');
  assert.equal(r.area(otherKid.id)?.parentId, other.id, 'a child of another area stays');
  assert.equal('areaId' in r.device(devIn.id)!, false);
  assert.equal(r.device(devOut.id)?.areaId, other.id);
  assert.equal('areaId' in r.getById(eIn.id)!, false);
  assert.equal(r.getById(eOut.id)?.areaId, other.id);
  assert.throws(() => r.areaPath('ghost'), /no area ghost/);
});

test('areas are found by name or by alias, and only by those', () => {
  const r = make();
  const kitchen = r.addArea('Kitchen');
  const cook = r.addArea('Scullery', { aliases: ['Cook room'] });
  assert.equal(r.findArea('KITCHEN')?.id, kitchen.id);
  assert.equal(r.findArea('Kítchen')?.id, kitchen.id);
  assert.equal(r.findArea('cook-room')?.id, cook.id);
  assert.equal(r.findArea('Garage'), undefined);
});

test('devices merge on any one shared identifier and keep what the new report leaves out', () => {
  const r = make();
  const e1 = r.addConfigEntry('hue', 'Hue');
  const hub = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', 'hub']], name: 'Hub' });
  const first = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', 'a'], ['hue', 'b']], connections: [['mac', '1']], name: 'Bulb', manufacturer: 'Acme', model: 'M1' });
  assert.deepEqual(first.identifiers, [['hue', 'a'], ['hue', 'b']]);
  assert.deepEqual(first.connections, [['mac', '1']]);
  assert.equal('viaDeviceId' in first, false);
  const bare = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', 'b']], name: 'Bulb' });
  assert.equal(bare.id, first.id, 'one identifier of two is enough');
  assert.equal(bare.manufacturer, 'Acme');
  assert.equal(bare.model, 'M1');
  assert.equal('viaDeviceId' in bare, false);
  assert.deepEqual(bare.connections, [['mac', '1']]);
  assert.deepEqual(bare.identifiers, [['hue', 'a'], ['hue', 'b']]);
  const upd = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', 'a']], name: 'Bulb', manufacturer: 'Beta', model: 'M2', viaDeviceId: hub.id });
  assert.equal(upd.manufacturer, 'Beta');
  assert.equal(upd.model, 'M2');
  assert.equal(upd.viaDeviceId, hub.id);
  const viaConnection = r.getOrCreateDevice({ configEntryId: e1.id, connections: [['mac', '1']], name: 'Bulb' });
  assert.equal(viaConnection.id, first.id);
  assert.equal(viaConnection.viaDeviceId, hub.id, 'the link survives a report that does not name it');
  const made = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', 'c']], name: 'C', manufacturer: 'M', model: 'X', viaDeviceId: hub.id });
  assert.equal(made.manufacturer, 'M');
  assert.equal(made.model, 'X');
  assert.equal(made.viaDeviceId, hub.id);
  assert.throws(() => r.getOrCreateDevice({ configEntryId: e1.id, name: 'x' }), /at least one identifier or connection/);
  assert.throws(() => r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['hue', 'zz']], name: 'x', viaDeviceId: 'ghost' }), /no device ghost/);
  assert.throws(() => r.getOrCreateDevice({ configEntryId: 'ghost', identifiers: [['hue', 'zz']], name: 'x' }), /no config entry ghost/);
  assert.deepEqual(made.connections, []);
  assert.deepEqual(made.identifiers.length, 1);
  const conOnly = r.getOrCreateDevice({ configEntryId: e1.id, connections: [['mac', 'ff']], name: 'Cn' });
  assert.deepEqual(conOnly.identifiers, []);
});

test('devices: list hides disabled ones, area and name by user can be set and cleared, unknown ids are refused', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const area = r.addArea('Hall');
  const d1 = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'One' });
  const d2 = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '2']], name: 'Two' });
  r.setDeviceDisabled(d2.id, true);
  assert.deepEqual(r.listDevices().map((d) => d.id), [d1.id]);
  assert.deepEqual(r.listDevices({ includeDisabled: true }).map((d) => d.id), [d1.id, d2.id]);
  assert.deepEqual(r.listDevices({}).length, 1);
  assert.equal(r.setDeviceArea(d1.id, area.id).areaId, area.id);
  assert.equal('areaId' in r.setDeviceArea(d1.id, undefined), false);
  assert.equal('areaId' in r.device(d1.id)!, false);
  assert.throws(() => r.setDeviceArea('ghost', area.id), /no device ghost/);
  assert.throws(() => r.setDeviceArea(d1.id, 'ghost'), /no area ghost/);
  assert.equal(r.renameDevice(d1.id, 'Mine').nameByUser, 'Mine');
  assert.equal('nameByUser' in r.renameDevice(d1.id, undefined), false);
  assert.throws(() => r.renameDevice('ghost', 'x'), /no device ghost/);
  assert.throws(() => r.setDeviceDisabled('ghost', true), /no device ghost/);
  assert.throws(() => r.removeDevice('ghost'), /no device ghost/);
});

test('a device switched off by the user can be switched on, which clears the reason and only its own marks', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const dev = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'D' });
  const other = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '2']], name: 'O' });
  const a = light(r, 'a', { deviceId: dev.id });
  const o = light(r, 'o', { deviceId: other.id });
  const free = light(r, 'free');
  r.setDeviceDisabled(dev.id, true);
  assert.equal(r.device(dev.id)?.disabledBy, 'user');
  assert.equal(r.getById(o.id)?.disabledBy, undefined, 'another device is untouched');
  assert.equal(r.getById(free.id)?.disabledBy, undefined);
  r.setEntityDisabled(o.id, true, 'integration');
  r.setDeviceDisabled(dev.id, false);
  assert.equal('disabledBy' in r.device(dev.id)!, false);
  assert.equal('disabledBy' in r.getById(a.id)!, false);
  assert.equal(r.getById(o.id)?.disabledBy, 'integration', 'not its to clear');
  r.setDeviceDisabled(dev.id, true);
  r.setEntityDisabled(a.id, true);
  assert.equal(r.getById(a.id)?.disabledBy, 'device', 'already off for the device, stays that way');
});

test('removing a device returns every entity it had, disabled ones too, and unlinks devices behind it', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const hub = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', 'hub']], name: 'Hub' });
  const leaf = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', 'leaf']], name: 'Leaf', viaDeviceId: hub.id });
  const stray = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', 'stray']], name: 'Stray' });
  const strayChild = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', 'sc']], name: 'SC', viaDeviceId: stray.id });
  const on = light(r, 'on', { deviceId: hub.id });
  const off = light(r, 'off', { deviceId: hub.id });
  const mine = light(r, 'elsewhere', { deviceId: stray.id });
  r.setEntityDisabled(off.id, true);
  const gone = r.removeDevice(hub.id);
  assert.deepEqual(gone.sort(), ['light.off', 'light.on']);
  assert.equal(r.getById(on.id), undefined);
  assert.equal(r.getById(off.id), undefined, 'a disabled entity goes too');
  assert.equal(r.getById(mine.id)?.entityId, 'light.elsewhere');
  assert.equal('viaDeviceId' in r.device(leaf.id)!, false);
  assert.equal(r.device(strayChild.id)?.viaDeviceId, stray.id, 'other links stay');
});

test('entity ids: a platform and unique id is one thing per domain, and the first free number is used', () => {
  const r = make();
  const a = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'u', originalName: 'Same' });
  const b = r.getOrCreateEntity({ domain: 'light', platform: 'other', uniqueId: 'u', originalName: 'Same' });
  assert.notEqual(a.id, b.id, 'the same unique id on another platform is another entity');
  assert.equal(b.entityId, 'light.same_2');
  assert.equal(r.getOrCreateEntity({ domain: 'light', platform: 'other', uniqueId: 'u' }).id, b.id);
  assert.equal(r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'u' }).id, a.id);
});

test('renaming: unknown ids, the same id and a long rename trail', () => {
  const r = make();
  const a = light(r, 'a');
  assert.throws(() => r.renameEntityId('ghost', 'light.x'), /no entity ghost/);
  const same = r.renameEntityId(a.id, 'light.a');
  assert.deepEqual(same.previousEntityIds, [], 'renaming to itself leaves no alias to itself');
  assert.equal(same.modifiedAt, a.modifiedAt);
  r.renameEntityId(a.id, 'light.b');
  r.renameEntityId(a.id, 'light.c');
  assert.deepEqual(r.getById(a.id)?.previousEntityIds, ['light.a', 'light.b']);
  const back = r.renameEntityId(a.id, 'light.a');
  assert.deepEqual(back.previousEntityIds, ['light.b', 'light.c']);
  assert.equal(r.get('light.b')?.id, a.id);
  assert.throws(() => r.renameEntityId(a.id, 'bad'), InvalidId);
});

test('entity updates and removal refuse unknown ids, and clearing a value removes its key', () => {
  const r = make();
  const area = r.addArea('Hall');
  const a = light(r, 'a');
  assert.throws(() => r.updateEntity('ghost', { name: 'x' }), /no entity ghost/);
  assert.throws(() => r.updateEntity(a.id, { areaId: 'ghost' }), /no area ghost/);
  assert.throws(() => r.removeEntity('ghost'), /no entity ghost/);
  assert.throws(() => r.setEntityDisabled('ghost', true), /no entity ghost/);
  assert.throws(() => r.friendlyName('ghost'), /no entity ghost/);
  assert.throws(() => r.effectiveArea('ghost'), /no entity ghost/);
  assert.throws(() => r.entitiesInArea('ghost'), /no area ghost/);
  assert.equal(r.updateEntity(a.id, { areaId: area.id }).areaId, area.id);
  assert.equal('areaId' in r.updateEntity(a.id, { areaId: undefined }), false);
  const t1 = r.getById(a.id)!.modifiedAt;
  const off = r.setEntityDisabled(a.id, true);
  assert.equal(off.disabledBy, 'user');
  assert.ok(off.modifiedAt > t1);
  assert.equal(r.setEntityDisabled(a.id, true, 'integration').disabledBy, 'user', 'the first reason stands');
  const on = r.setEntityDisabled(a.id, false);
  assert.equal('disabledBy' in on, false);
  r.removeEntity(a.id);
  assert.equal(r.getById(a.id), undefined);
  assert.equal(r.list({ includeDisabled: true }).length, 0);
});

test('an entity switched off by its device or integration cannot be switched on by hand, and the reason says which', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const dev = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'D' });
  const viaDev = light(r, 'a', { deviceId: dev.id });
  const viaEntry = light(r, 'b', { configEntryId: entry.id });
  const byUser = light(r, 'c');
  const byIntegration = light(r, 'd');
  r.setDeviceDisabled(dev.id, true);
  r.setConfigEntryDisabled(entry.id, true);
  assert.throws(() => r.setEntityDisabled(viaDev.id, false), /its device is off/);
  assert.throws(() => r.setEntityDisabled(viaEntry.id, false), /its integration is off/);
  r.setEntityDisabled(byUser.id, true);
  r.setEntityDisabled(byIntegration.id, true, 'integration');
  assert.equal(r.setEntityDisabled(byUser.id, false).disabledBy, undefined);
  assert.equal(r.setEntityDisabled(byIntegration.id, false).disabledBy, undefined);
  assert.equal(r.setEntityDisabled(byUser.id, false).disabledBy, undefined, 'switching on what is on is fine');
});

test('listing entities filters by domain, platform, device, and visibility', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const dev = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'D' });
  const l1 = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: '1', deviceId: dev.id, originalName: 'one' });
  const s1 = r.getOrCreateEntity({ domain: 'sensor', platform: 'hue', uniqueId: '2', originalName: 'light' });
  const l2 = r.getOrCreateEntity({ domain: 'light', platform: 'zwave', uniqueId: '3', originalName: 'three' });
  const off = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: '4', originalName: 'four', disabledBy: 'user' });
  const hid = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: '5', originalName: 'five', hiddenBy: 'user' });
  r.getOrCreateEntity({ domain: 'lightx', platform: 'hue', uniqueId: '6', originalName: 'six' });
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
  assert.deepEqual(ids(r.list({ domain: 'light' })), [l1.id, l2.id]);
  assert.deepEqual(ids(r.list({ domain: 'sensor' })), [s1.id]);
  assert.deepEqual(ids(r.list({ platform: 'zwave' })), [l2.id]);
  assert.deepEqual(ids(r.list({ deviceId: dev.id })), [l1.id]);
  assert.deepEqual(ids(r.list({ domain: 'light', platform: 'hue' })), [l1.id]);
  assert.deepEqual(ids(r.list({ domain: 'light', includeDisabled: true, includeHidden: true })), [l1.id, l2.id, off.id, hid.id]);
  assert.deepEqual(ids(r.list({ domain: 'light', includeHidden: true })), [l1.id, l2.id, hid.id]);
  assert.deepEqual(ids(r.list({ domain: 'light', includeDisabled: true })), [l1.id, l2.id, off.id]);
  assert.equal(r.list().length, 4);
  assert.deepEqual(ids(r.list({ domain: 'light', deviceId: 'nobody' })), []);
});

test('friendly names fall back from the user name to the device and entity names, and finally the entity id', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const dev = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'Strip' });
  const same = light(r, 'same', { deviceId: dev.id, originalName: 'Strip' });
  const noName = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'nn', deviceId: dev.id });
  const noDevice = light(r, 'nd', { originalName: 'Lamp' });
  const nothing = r.getOrCreateEntity({ domain: 'light', platform: 'hue', uniqueId: 'zz' });
  const named = light(r, 'named', { deviceId: dev.id, originalName: 'Fade' });
  assert.equal(r.friendlyName(same.id), 'Strip');
  assert.equal(r.friendlyName(noName.id), 'Strip');
  assert.equal(r.friendlyName(noDevice.id), 'Lamp');
  assert.equal(r.friendlyName(nothing.id), 'light.zz');
  assert.equal(r.friendlyName(named.id), 'Strip Fade');
  r.renameDevice(dev.id, 'Mine');
  assert.equal(r.friendlyName(noName.id), 'Mine');
  assert.equal(r.friendlyName(named.id), 'Mine Fade');
});

test('an entity is in no area unless it or its device is in one, and a missing area refuses a query', () => {
  const r = make();
  const entry = r.addConfigEntry('hue', 'Hue');
  const area = r.addArea('Hall');
  const dev = r.getOrCreateDevice({ configEntryId: entry.id, identifiers: [['hue', '1']], name: 'D' });
  const onDev = light(r, 'a', { deviceId: dev.id });
  const free = light(r, 'b');
  assert.equal(r.effectiveArea(onDev.id), undefined);
  assert.equal(r.effectiveArea(free.id), undefined);
  r.setDeviceArea(dev.id, area.id);
  assert.equal(r.effectiveArea(onDev.id), area.id);
  assert.equal(r.effectiveArea(free.id), undefined);
  assert.deepEqual(r.entitiesInArea(area.id).map((x) => x.id), [onDev.id]);
  const other = r.addArea('Attic');
  assert.deepEqual(r.entitiesInArea(other.id), []);
});

test('a snapshot is readable JSON and restoring refuses an unknown version with its number', () => {
  const r = make();
  light(r, 'a');
  const snap = r.snapshot();
  assert.equal(snap.version, 1);
  assert.equal(snap.entities.length, 1);
  assert.throws(() => Registry.restore({ ...snap, version: 9 as never }, { newId: () => 'x' }), /unknown snapshot version 9/);
});

test('a device made or found under a disabled integration is off for that reason, and a live integration brings it back', () => {
  const r = make();
  const e1 = r.addConfigEntry('hue', 'Hue');
  const e2 = r.addConfigEntry('matter', 'Matter');
  r.setConfigEntryDisabled(e1.id, true);
  const born = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['x', '1']], name: 'Born off' });
  assert.equal(born.disabledBy, 'config_entry');
  assert.equal(r.device(born.id)?.disabledBy, 'config_entry');
  const merged = r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['x', '1']], name: 'Born off' });
  assert.equal(merged.id, born.id);
  assert.equal('disabledBy' in merged, false, 'a second, live integration switches it on');
  assert.deepEqual(r.listDevices().map((d) => d.id), [born.id]);
  const mine = r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['x', '2']], name: 'Mine' });
  r.setDeviceDisabled(mine.id, true);
  const again = r.getOrCreateDevice({ configEntryId: e1.id, identifiers: [['x', '2']], name: 'Mine' });
  assert.equal(again.disabledBy, 'user', 'the user switch is not undone');
  const live = r.getOrCreateDevice({ configEntryId: e2.id, identifiers: [['x', '3']], name: 'Live' });
  assert.equal('disabledBy' in live, false);
  assert.equal(light(r, 'late', { deviceId: born.id }).disabledBy, undefined);
});
