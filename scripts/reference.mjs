// ---------------------------------------------------------------------------
// Reference runs for the boat physics (src/sim/scenarios.js).
//
//   npm run reference                 check every boat against reference/
//   npm run reference -- tug          check one boat
//   npm run reference:update          record them afresh (after a change
//                                     to the physics you mean to keep)
//
// Each boat gets reference/<id>.json: the numbers worked out from its hull
// (mass, centre of gravity, inertia, wind areas, coefficients) and a table
// per manoeuvre. A check fails if anything moved by more than the
// tolerances below; it prints the first rows that differ.
//
// The physics needs each boat's outline for the wind, so the real models
// are built here as in the game. They draw on canvases for their textures;
// Node has none, so a do-nothing stand-in is put in first (textures don't
// change the shape).
// ---------------------------------------------------------------------------

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ctx2d = new Proxy(function () {}, {
  get: (t, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ctx2d),
  set: () => true,
  apply: () => ctx2d,
});
const fakeCanvas = () => ({ width: 0, height: 0, style: {}, getContext: () => ctx2d, addEventListener() {} });
globalThis.document ??= { createElement: fakeCanvas, createElementNS: fakeCanvas };

const { FLEET } = await import('../src/vessels/fleet.js');
const { buildModel } = await import('../src/vessels/vessel.js');
const { SCENARIOS, runScenario } = await import('../src/sim/scenarios.js');
const { TICK, SUBSTEPS } = await import('../src/sim/vessel-sim.js');

// Same code on the same machine gives the same numbers; these only allow
// for the last digits of maths functions differing between JS engines.
const TOL = { x: 0.01, z: 0.01, y: 0.005, heading: 0.01, pitch: 0.01, roll: 0.01, knots: 0.005 };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'reference');
const args = process.argv.slice(2);
const update = args.includes('--update');
const only = args.filter((a) => !a.startsWith('--'));
const boats = FLEET.filter((d) => !only.length || only.includes(d.id));
if (!boats.length) {
  console.error(`No boat called ${only.join(', ')}. Boats: ${FLEET.map((d) => d.id).join(', ')}`);
  process.exit(2);
}

let failed = 0;
for (const def of boats) {
  const { profile } = buildModel(def);
  const runs = {};
  let derived = null;
  for (const sc of SCENARIOS) {
    const r = runScenario(def, profile, sc);
    derived = r.derived;
    runs[sc.id] = { about: sc.about, every: sc.every, columns: r.columns, rows: r.rows };
  }
  const rec = {
    vessel: def.id,
    name: def.name,
    tick: TICK,
    substeps: SUBSTEPS,
    units: 'metres, seconds, degrees, knots; world x east, z south, y up; start at the origin heading 000',
    profile: Object.fromEntries(Object.entries(profile).map(([k, v]) => [k, Math.round(v * 1e4) / 1e4])),
    derived,
    runs,
  };
  const file = path.join(dir, `${def.id}.json`);
  if (update || !fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(rec, null, 1).replace(/\[\n\s+([^\[\]{}]*?)\n\s+\]/g, (m, a) => `[${a.replace(/\s*\n\s*/g, ' ')}]`) + '\n');
    console.log(`recorded ${def.id}: ${Object.keys(runs).length} runs -> reference/${def.id}.json`);
    continue;
  }
  const ref = JSON.parse(fs.readFileSync(file, 'utf8'));
  const problems = [];
  for (const [k, val] of Object.entries(rec.derived)) {
    if (JSON.stringify(val) !== JSON.stringify(ref.derived[k])) problems.push(`derived ${k}: ${JSON.stringify(val)} (was ${JSON.stringify(ref.derived[k])})`);
  }
  for (const [id, run] of Object.entries(runs)) {
    const old = ref.runs[id];
    if (!old) {
      problems.push(`${id}: not in the reference`);
      continue;
    }
    let shown = 0;
    for (let i = 0; i < run.rows.length; i++) {
      const a = run.rows[i];
      const b = old.rows[i];
      if (!b) {
        problems.push(`${id}: more rows than the reference`);
        break;
      }
      const bad = run.columns.filter((c, j) => j > 0 && Math.abs(a[j] - b[j]) > TOL[c]);
      if (bad.length && shown++ < 3) problems.push(`${id} t=${a[0]}s: ${bad.map((c) => `${c} ${a[run.columns.indexOf(c)]} (was ${b[run.columns.indexOf(c)]})`).join(', ')}`);
    }
  }
  if (problems.length) {
    failed++;
    console.log(`FAIL ${def.id}\n  ${problems.join('\n  ')}`);
  } else console.log(`ok   ${def.id}: ${Object.keys(runs).length} runs match`);
}
if (failed) {
  console.log(`\n${failed} boat(s) differ from reference/. If the change is meant, record afresh: npm run reference:update`);
  process.exit(1);
}
