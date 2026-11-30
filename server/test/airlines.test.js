import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_CAST, DEFAULT_VERTICAL, VERTICALS, loadCast, unfilled, verticalFrom } from '../src/cast.js';
import { buildStory, rawStory, renderTalkTrackMarkdown } from '../src/story.js';
import { buildDiagram } from '../src/diagramData.js';
import { checkScenario } from '../src/doctor.js';
import { snapshot } from '../src/logStore.js';
import { SCENARIOS } from '../src/logData.js';
import { withServer } from './helpers.js';

const J = (r) => r.json();

const NOW = Date.UTC(2026, 10, 7, 12, 0, 0);
// Brands and agent ids of the earlier default packs, and the earlier airline names. None may show in the airline run.
const RETIRED = ['northwind', 'contoso', 'fabrikam', 'harbor', 'vellum', 'meridian', 'skyline', 'aeroguard', 'orders-agent', 'payments-agent', 'claims-agent'];
const leaks = (text) => RETIRED.filter((w) => text.toLowerCase().includes(w));

test('the default vertical is airlines: AirGuard Airlines, host airguard, with no config', () => {
  assert.equal(DEFAULT_VERTICAL, 'airlines');
  assert.equal(DEFAULT_CAST.castBrand, 'AirGuard Airlines');
  assert.equal(DEFAULT_CAST.castHost, 'airguard');
  assert.equal(DEFAULT_CAST.castClientId, 'passenger-chat-agent');
  assert.equal(loadCast(null).castBrand, 'AirGuard Airlines');
  assert.equal(loadCast('/nonexistent/customer.config.json').castBrand, 'AirGuard Airlines');
});

test('the airlines pack defines every token the story uses, and the four packs are airlines, finance, health, retail', () => {
  assert.deepEqual(Object.keys(VERTICALS).sort(), ['airlines', 'finance', 'health', 'retail']);
  assert.deepEqual(unfilled(JSON.stringify(rawStory()), VERTICALS.airlines), []);
  assert.deepEqual([...new Set(unfilled(JSON.stringify(rawStory()), { castBrand: 'x' }))], ['castClientId'], 'a pack that misses a token is caught');
});

test('an unknown vertical falls back to the airline default and does not crash', async () => {
  assert.equal(verticalFrom('no-such-vertical'), 'airlines');
  assert.equal(verticalFrom(undefined), 'airlines');
  await withServer(async (url) => {
    const r = await fetch(`${url}/api/scenarios?vertical=no-such-vertical`);
    assert.equal(r.status, 200);
    assert.match(JSON.stringify(await r.json()), /AirGuard Airlines/);
  });
});

test('a fresh run with no config shows AirGuard Airlines and none of the earlier brands', async () => {
  await withServer(async (url) => {
    const story = await J(await fetch(`${url}/api/scenarios`));
    const text = JSON.stringify(story);
    assert.match(story.intro, /AirGuard Airlines agent passenger-chat-agent/);
    assert.equal(story.cast.castBrand, 'AirGuard Airlines');
    assert.deepEqual(leaks(text), [], 'story');
    assert.deepEqual(leaks(JSON.stringify(await J(await fetch(`${url}/api/diagram`)))), [], 'diagram');
    const logs = await J(await fetch(`${url}/api/logs?query=${encodeURIComponent('{service=~"pingone-webhook|pingfederate|ping-gateway"} |= "passenger-chat-agent"')}&limit=200`));
    assert.ok(new Set(logs.entries.map((e) => e.product)).size >= 3, 'one sign-in is followed across three products by the airline client id');
  }, { now: () => NOW });
});

test('the airline run is clean end to end: story, talk track, diagram, seeded logs, generated files', () => {
  const cast = VERTICALS.airlines;
  assert.deepEqual(leaks(JSON.stringify(buildStory(cast))), [], 'story');
  assert.deepEqual(leaks(renderTalkTrackMarkdown(cast)), [], 'talk track');
  assert.deepEqual(leaks(JSON.stringify(buildDiagram(cast))), [], 'diagram');
  const lines = snapshot({ now: NOW, cast, state: { injected: [], relabel: true } });
  assert.ok(lines.some((e) => e.message.includes('passenger-chat-agent')));
  assert.deepEqual(leaks(lines.map((e) => e.message).join('\n')), [], 'seeded logs');
  assert.ok(lines.every((e) => !e.message.includes('{{')));
  for (const f of ['../../docs/talk-track.md', '../../content-pack.json', '../../customer.config.example.json']) {
    assert.deepEqual(leaks(fs.readFileSync(new URL(f, import.meta.url), 'utf8')), [], f);
  }
});

test('every scenario teaches its lesson with the airline cast (same hits and misses as the other packs)', async () => {
  for (const sc of SCENARIOS) assert.deepEqual(await checkScenario(sc, VERTICALS.airlines), [], sc.id);
});

test('the older packs still render their own brand, and a saved config that says retail or finance keeps working', async () => {
  for (const [id, brand] of [['retail', 'Northwind Retail'], ['health', 'Contoso Health'], ['finance', 'Fabrikam Bank']]) {
    assert.equal(loadCast(null, id).castBrand, brand);
    assert.match(JSON.stringify(buildStory(loadCast(null, id))), new RegExp(brand));
  }
  await withServer(async (url) => {
    for (const [id, agent] of [['retail', 'orders-agent'], ['finance', 'payments-agent']]) {
      const s = await J(await fetch(`${url}/api/scenarios?vertical=${id}`));
      assert.equal(s.cast.castClientId, agent);
      assert.doesNotMatch(JSON.stringify(s), /AirGuard/);
    }
  });
  const file = new URL('../../.tmp-airlines-cast.json', import.meta.url).pathname;
  fs.writeFileSync(file, JSON.stringify({ cast: { brand: 'Saved Brand', clientId: 'saved-client' } }));
  try {
    assert.equal(loadCast(file, 'finance').castBrand, 'Saved Brand');
    assert.equal(loadCast(file, 'finance').castAgentId, 'payments-agent', 'unset values keep the chosen vertical');
  } finally { fs.rmSync(file, { force: true }); }
});
