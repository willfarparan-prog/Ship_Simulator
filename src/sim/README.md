# Simulation core (`src/sim/`)

Everything that decides how the boats move: no drawing, no scene, no GPU.
The game in the browser draws on top of it, and the plan is to port this
folder to Unreal Engine (C++) once the game's backbone is done. Keep it that
way: anything that draws goes in `src/vessels/`, `src/water/` or `src/ui/`.

| File | What it is | Unreal counterpart (planned) |
|---|---|---|
| `vessel-sim.js` | `VesselSim`: rigid-body boat. Buoyancy pillars, drag, lift, yaw damping, wind, propeller/rudder or steerable thrust, wave forces, integration. | `UVesselSimComponent` (C++) |
| `deck-water.js` | Water shipped on deck: flow over the gunwale and through the freeing ports in both directions, scupper drainage, level, weight. | part of the vessel component |
| `systems.js` | Engines, fuel, telegraph, bow thruster, autopilot, anchor, lights (on/off only), horn, radio, alarms. Also the tables `SYSTEMS`, `TELEGRAPH`, `VHF_CHANNELS`. | `UVesselSystemsComponent` |
| `hull-shape.js` | Hull shape maths: sections, deck and gunwale heights, buoyancy pillars (including watertight deckhouses, `hull.houses`), waterline points. | static helpers |
| `test-sea.js` | `TestSea`: still water or regular Airy waves, from a formula. For the reference runs. | test fixture |
| `scenarios.js` | The reference manoeuvres and the code that runs them. | automation tests |
| `math.js` | The vector/quaternion types the core uses (from Three.js, maths only). | `FVector`, `FQuat` |

## The sea interface

A boat only asks the sea these things. The game's FFT ocean (`src/ocean.js`)
and `TestSea` both answer them; an Unreal ocean must as well.

| Member | Meaning |
|---|---|
| `time` | seconds |
| `params.windSpeed`, `params.windFrom` | m/s; degrees the wind blows from |
| `sampleHeight(x, z, parts)` | sea surface height at world (x, z), metres. If `parts` is given, `parts.wake` is the share of it from the simulated wake. |
| `orbitalVelocity(x, z, depth, out)` | the waves' horizontal water velocity `depth` m down, into `out.x`, `out.z` |
| `currentAt(x, z, out)` | surface current, m/s, into `out.x`, `out.z` |
| `seabedAt(x, z, out)` | `out.depth`, metres |

## Time

The game steps the boats in fixed ticks, `TICK` = 1/60 s, each split into
`SUBSTEPS` = 4 integration steps (240 Hz). The water is sampled once per
tick. The same controls always give the same motion, whatever the frame rate.
Frames draw each boat blended between its last two ticks
(`vessels/vessel.js`: `physicsPose`, `savePrevPose`, `renderPose`).
In Unreal this is a fixed-rate physics tick with interpolated actor
transforms.

## Units and axes

- Metres, kilograms, seconds, newtons. Angles in radians inside the maths,
  and degrees in the interface (heading, pitch, roll, wind direction).
- World: x east, y up, z south (so north is -z). Heading 0 = north, clockwise.
- Body frame: x starboard, y up, z aft (the bow points to -z), origin at the
  centre of gravity. Model frame: the same axes from the keel baseline.
- Right-handed. Unreal is left-handed, Z up, centimetres. Convert in one
  place at the boundary: Unreal (X, Y, Z) cm = (-z, x, y) × 100, i.e.
  X north, Y east, Z up. Never convert inside the physics.

## Reference runs

```bash
npm run reference                 # check every boat against reference/
npm run reference -- tug          # one boat
npm run reference:update          # record afresh after a change you mean to keep
```

`scripts/reference.mjs` builds each boat (the real model, for its outline
above the water), runs every manoeuvre in `scenarios.js` on the test sea,
and compares with `reference/<boat>.json`. The manoeuvres are full ahead,
a turning circle, a crash stop, a regular head sea, a regular beam sea and
a 30 kt beam wind. Each file also lists the numbers worked out from the
hull before it moves (`derived`: mass, centre of gravity, inertia, wind
areas, coefficients). A port should match those first, then the runs.

Tolerances: within this code, 0.01 m and 0.01° (only last-digit maths
differences between JS engines). For a port to another engine, the aim is:
position within 1% of the distance run (or 0.5 m), heading, pitch and roll
within 0.5°, speed within 0.05 kt.

When a run fails after a change that was meant (retuned drag, a new force),
look at what moved, then `npm run reference:update` and commit the new files
with the change.
