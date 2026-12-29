import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import {
  PENDING_ROUTE_WRITES_STORAGE_KEY,
  flushPendingRouteWrites,
  queueRouteWrite,
  readPendingRouteWrites,
} from '../app/route-sync.ts';

const cleanStorageBundle = await build({ entryPoints: ['app/clean-storage.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const cleanStorageModule = await import(`data:text/javascript;base64,${Buffer.from(cleanStorageBundle.outputFiles[0].text).toString('base64')}`);

const memoryStorage = () => {
  const values = new Map();
  return {
    values,
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); },
  };
};

test('offline route writes are queued once per route key with the latest payload', () => {
  const storage = memoryStorage();
  queueRouteWrite(storage, { routeKey: 'planner:1', name: 'First', points: [[29, 41], [29.1, 41.1]] }, 100);
  queueRouteWrite(storage, { routeKey: 'planner:2', name: 'Second', points: [[29, 41], [29.2, 41.2]] }, 200);
  queueRouteWrite(storage, { routeKey: 'planner:1', name: 'Updated', points: [[29, 41], [29.3, 41.3]] }, 300);
  const queue = readPendingRouteWrites(storage);
  assert.equal(queue.length, 2);
  assert.equal(queue[0].routeKey, 'planner:2');
  assert.equal(queue[1].body.name, 'Updated');
  assert.equal(queue[1].queuedAt, 300);
});

test('flush retries queued routes when connectivity returns', async () => {
  const storage = memoryStorage();
  queueRouteWrite(storage, { routeKey: 'planner:1', name: 'First' }, 100);
  queueRouteWrite(storage, { routeKey: 'walk-report:7', name: 'Second' }, 200);
  const sent = [];
  const first = await flushPendingRouteWrites({
    storage,
    send: async body => {
      sent.push(body.routeKey);
      if (body.routeKey === 'walk-report:7') throw new TypeError('offline');
      return { ok: true, status: 201 };
    },
  });
  assert.deepEqual(sent, ['planner:1', 'walk-report:7']);
  assert.deepEqual(first, { synced: 1, remaining: 1 });
  assert.deepEqual(readPendingRouteWrites(storage).map(item => item.routeKey), ['walk-report:7']);

  const second = await flushPendingRouteWrites({
    storage,
    send: async body => {
      sent.push(body.routeKey);
      return { ok: true, status: 201 };
    },
  });
  assert.deepEqual(second, { synced: 1, remaining: 0 });
  assert.deepEqual(sent, ['planner:1', 'walk-report:7', 'walk-report:7']);
  assert.equal(storage.getItem(PENDING_ROUTE_WRITES_STORAGE_KEY), '[]');
});

test('flush keeps routes queued while another request is in flight', async () => {
  const storage = memoryStorage();
  queueRouteWrite(storage, { routeKey: 'planner:1', name: 'First' }, 100);
  const result = await flushPendingRouteWrites({
    storage,
    send: async body => {
      if (body.routeKey === 'planner:1') queueRouteWrite(storage, { routeKey: 'planner:2', name: 'New' }, 200);
      return { ok: true, status: 201 };
    },
  });
  assert.deepEqual(result, { synced: 1, remaining: 1 });
  assert.deepEqual(readPendingRouteWrites(storage).map(item => item.routeKey), ['planner:2']);
});

test('flush drops deleted or invalid routes instead of retrying forever', async () => {
  const storage = memoryStorage();
  queueRouteWrite(storage, { routeKey: 'planner:1', name: 'Deleted' }, 100);
  queueRouteWrite(storage, { routeKey: 'planner:2', name: 'Invalid' }, 200);
  queueRouteWrite(storage, { routeKey: 'planner:3', name: 'Server error' }, 300);
  const result = await flushPendingRouteWrites({
    storage,
    send: async body => body.routeKey === 'planner:1'
      ? { ok: false, status: 410 }
      : body.routeKey === 'planner:2'
        ? { ok: false, status: 400 }
        : { ok: false, status: 503 },
  });
  assert.deepEqual(result, { synced: 0, remaining: 1 });
  assert.deepEqual(readPendingRouteWrites(storage).map(item => item.routeKey), ['planner:3']);
});

test('offline api requests save routes locally and flush them with auth when online', async () => {
  const store = new Map();
  const localStorage = {
    getItem: key => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: key => { store.delete(key); },
  };
  const windowStub = { localStorage };
  globalThis.window = windowStub;
  localStorage.setItem('connecttrail-supabase-session', JSON.stringify({ access_token: 'token-1', user: { id: 'user-1' } }));
  localStorage.setItem('connecttrail-clean-v433:user-1:connecttrail-active-club-id', 'club-1');
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
  const previousFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    throw new TypeError('offline');
  };
  try {
    const { apiFetch, appStorage, flushQueuedRouteWrites } = cleanStorageModule;
    const walkingResponse = await apiFetch('/api/walking-route', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ points: [{ lat: 41, lon: 29 }, { lat: 41.01, lon: 29.01 }], activity: 'walk' }),
    });
    assert.equal(walkingResponse.ok, true);
    const walking = await walkingResponse.json();
    assert.equal(walking.points.length, 2);
    assert.ok(walking.distanceKm > 1);
    assert.ok(walking.durationSeconds > 0);

    const routeResponse = await apiFetch('/api/routes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        routeKey: 'planner:123',
        name: 'Offline route',
        routeMode: 'planned',
        status: 'saved',
        activity: 'walk',
        distanceKm: 1.4,
        durationSeconds: 1100,
        points: [[29, 41], [29.01, 41.01]],
        elevationProfile: [100, 105],
        metadata: { participantPhoto: 'data:image/jpeg;base64,AAAA', clubName: 'Test' },
      }),
    });
    assert.equal(routeResponse.status, 201);
    const saved = await routeResponse.json();
    assert.equal(saved.routeKey, 'planner:123');
    assert.equal(saved.queuedOffline, true);
    assert.equal(fetchCalls, 0);
    assert.equal(saved.metadata.participantPhoto, undefined);
    assert.equal(saved.metadata.clubName, 'Test');

    const queued = JSON.parse(appStorage.getItem(PENDING_ROUTE_WRITES_STORAGE_KEY));
    assert.equal(queued.length, 1);
    assert.equal(queued[0].body.routeKey, 'planner:123');

    Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
    const flushed = [];
    globalThis.fetch = async (url, init) => {
      flushed.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), { status: 201, headers: { 'content-type': 'application/json' } });
    };
    const result = await flushQueuedRouteWrites();
    assert.deepEqual(result, { synced: 1, remaining: 0 });
    assert.equal(flushed.length, 1);
    assert.equal(flushed[0].init.headers.get('authorization'), null);
    assert.equal(flushed[0].init.headers.get('x-connecttrail-request'), '1');
    assert.equal(flushed[0].init.headers.get('x-connecttrail-club-id'), 'club-1');
    assert.equal(JSON.parse(flushed[0].init.body).routeKey, 'planner:123');
    assert.equal(JSON.parse(appStorage.getItem(PENDING_ROUTE_WRITES_STORAGE_KEY)).length, 0);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    delete globalThis.window;
  }
});
