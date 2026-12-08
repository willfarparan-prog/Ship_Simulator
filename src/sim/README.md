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
| `hull-shape.js` | Hull shape maths: sections, deck and gunwale heights, buoyancy pillars (including watertight deckhouses and superstructure, `hull.houses`, and open-rail decks, `hull.rails`), waterline points. | static helpers |
| `stabilisers.js` | Roll damping hardware: bilge keels (`physics.bilgeKeels`, quadratic in roll rate) and active fin stabilisers (`physics.fins`: lift with the square of the speed, plus a zero-speed flapping flow; the controller works against roll rate and heel within the fins' angle and rate limits). | part of the vessel component |
| `lines.js` | Ropes: mooring lines and towlines between two boats or a boat and a bollard. Slack until taut, then a spring whose stiffness comes from the rope's breaking load and its stretch at break (so a long line is softer), with damping; parts past its breaking load. A winch heaves in to a holding load or pays out to a length. `fittings()` gives the fairleads and chocks from the hull. | `UMooringLineComponent` |
| `fenders.js` | Fender runs along a pier face: a reaction that grows with the squeeze per metre of hull in contact, stiffening hard once bottomed out, and giving back only part of it on the rebound (rubber hysteresis). Keeps a berthing record per boat (speed at first touch, peak force and squeeze). | part of the berth actor |
| `shallow.js` | Shallow water and close quarters: squat (Barrass), the extra sway and yaw damping and resistance of shallow water (a wider turning circle, a slower answer to the helm), bank effect (stern sucked to a near bank, bow pushed off it), ship-to-ship interaction (hulls drawn together abeam, bows sheering), and grounding (keel and bilge points on the sea bed: a stiff spring and sliding friction; keeps a grounding record). | part of the vessel component |
| `colregs.js` | The Rules of the Road as numbers: closest point of approach and time to it (Rule 7), and the encounter between two ships (overtaking, head-on, crossing, or a difference in status under Rule 18) with who gives way. Used by the AI traffic and by the bridge's radar. | `UColregs` (static helpers) |
| `traffic.js` | The AI traffic: kinematic ships (heading, speed, rate of turn) that spawn round you on the lanes in `src/world/traffic-routes.js`, follow them, and keep the Rules against each other and you (Rules 8, 9, 13-18, 34). Drawn by `src/world/traffic-view.js`. | `UTrafficSubsystem` |
| `weather.js` | Changing weather: a story told in keyframes (wind, direction, cloud, swell, haze, fog), blended in time; wind that wanders (Ornstein-Uhlenbeck); shower and squall cells born upwind that drift down on you with rain and a gust front; fog banks; visibility from fog, haze and rain; the wind the sea follows (averaged over a quarter of an hour); a forecast. Drawn by `src/world/weather-view.js`. | `UWeatherSubsystem` |
| `test-sea.js` | `TestSea`: still water or regular Airy waves, from a formula, over a flat bottom or one given as a function (a channel, a shelving bank). For the reference runs and the shallow-water checks. | test fixture |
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
| `depthAt(x, z)` | optional: the charted depth, metres (0 on land). The game's is the GEBCO sea bed with the dredged channels cut in (`world/channels.js`); without it boats use `seabedAt`. |

A boat also reads `boat.neighbours`, the other hulls that can pull on it
when they pass close (anything with `pos`, `vel`, `heading`, `speed` and
`def.hull`); the game gives every boat the whole fleet.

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

## Stability and roll

- **Buoyancy above the deck.** Hull pillars carry on above the deck where a
  bulwark holds water (the deck water then presses down; the two cancel when
  the deck is awash), stop at the deck under a house (the house's own
  columns take over), and stop at the deck where `hull.rails(s)` says the
  deck has only open rails, since the sea runs straight across those.
- **Houses** (`hull.houses`): `{ x, z0, z1, top, base?, rows? }` in model
  coordinates. `x` is a half-width or a function of s (a forecastle that
  follows the hull's taper); `base` puts a house on top of another (a
  bridge-deck house) instead of on the deck. No deck water stands inside a
  deck-level house, and its sides are not gunwales.
- **Wave forces.** The waves' horizontal pressure force (Froude–Krylov) acts
  at the centre of the displaced water, below G. Its moment, together with
  the tilt of the surface under the pillars, rolls a boat in a beam sea with
  rho g V GM x slope; applied at G it would be rho g V BM x slope, two to
  three times too much on a yacht.
- **Roll hardware** (`stabilisers.js`): bilge keels and fins, in the body
  roll moment. The yacht has both.

Two scripts measure all this for any boat:

```bash
npm run stability -- yacht        # GZ curve, GM, IMO areas, roll period and damping
npm run storm -- yacht            # 300 s on a 30 kt sea, stopped beam-on, 6 seeds
npm run storm -- yacht --hold --seeds 8                     # held exactly beam-on
npm run storm -- yacht --wind 45 --heading head --throttle 0.8
npm run storm -- tug --long-crested                         # every wave from abeam
```

`scripts/storm.mjs` floats the boat on the game's sea rebuilt as a sum of
Airy waves (the same spectrum, spreading, swell and choppiness as
`water/fft.js`), so it runs in Node without a GPU.

The yacht's own figures: GM about 1.2 m, roll period about 7 s, righting
lever positive past 90° with the forecastle, saloon and bridge-deck house
watertight. In a storm test (`npm run storm`: 300 s, 30 kt wind, Hs 5.5 m,
held beam-on) it rolls 19-25° at most, RMS about 7°, and does not capsize.
In a long-crested sea (every wave from abeam, a worst case a wind sea
doesn't reach) the steepest wave groups knock it to 30-50°, and it comes
back. At 45 kt (Hs 12 m) it rolls 29° at most held beam-on, and makes
14 kt head to sea rolling 15° at most.

## Lines and fenders

A boat lists the ropes made fast on it in `boat.lines` and the fenders it may
lie against in `boat.fenders`; its substep adds their pull and push with the
anchor chain's. A rope between two boats is felt by each as it is stepped, so
each sees the other where it was at that moment; ropes are soft enough
(periods of seconds) for that to be stable at 240 Hz. Picking a boat up and
putting it down (`place`) lets its lines go.

Figures in use: the yacht's mooring lines are 28 mm polyester (18 t breaking
load, 18% stretch), hauled in to 2 t each; the tug's towline is a 200 t nylon
hawser (20% stretch). The pier's fenders give 50 kN per metre of hull at
0.5 m squeeze. At full power one 70 t tug tows the dead 66,000 t container
ship at about 6 kt into a 22 kt head wind, with about 47 t on the line.

## Shallow water

`shallow.js` reads the depth under the bow, middle and stern and a beam and
three beams out on either side once a tick, and adds its forces every
substep. Everything in it fades to nothing at three drafts of water, so deep
water is unchanged (the reference runs still match). Figures, from
`npm run shallow` (container ship, 11 m draft):

- squat at 10 kt in 13.2 m: 0.66 m at the bow, 0.24 m at the stern
  (Barrass, open water: 0.71 m)
- tactical diameter: 2.4 ship lengths in deep water, 5.4 in 1.2 drafts
- 40 m off the centreline of a 160 m channel at 8 kt: she sheers 6° away
  from the near bank in a minute with the rudder amidships, and needs 9° of
  helm toward it to hold her line
- a tanker overtaking 40 m off: 2° of sheer and 9° of helm in deep water;
  7° and 30° of helm in 18 m, and the hulls close to 12 m
- run onto a shelving bank at 10 kt she slides about 100 m, stops with 5%
  of her weight on the bottom and cannot back off on her engines (astern
  thrust is about 0.3% of her weight; she needs tugs); the superyacht at
  3 kt backs off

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
