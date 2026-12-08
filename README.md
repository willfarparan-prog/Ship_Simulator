# Ship Sim

A boat and ship simulator in the browser (Three.js): South Florida and the Bahamas at true scale, realistic waves, the Gulf Stream, and five boats with their own handling and working bridges. Sail from Miami to Bimini (44 nm) or Nassau (155 nm).

## Run it

```bash
cd ~/Desktop/ship-sim
npm install    # first time only
npm run dev
```

Then open the address Vite prints (http://localhost:5173).

## Boats

| Key | Boat | Notes |
| --- | --- | --- |
| 1 | Harbor tug | 32 m, twin azimuth thrusters, 70 t bollard pull. Spins in place. |
| 2 | Oil tanker | Aframax, 245 m, ~139,000 t loaded. Takes many minutes to reach 15 kt. |
| 3 | Container ship | 220 m, ~66,000 t, 22 kt, stacked containers. |
| 4 | Go-fast boat | Miami-style 12.5 m deep-V, twin outboards, planes and tops out around 70 kt. |
| 5 | Superyacht | 50 m tri-deck motor yacht in champagne paint, ~630 t, twin screws and rudders, 17 kt, bilge keels and zero-speed fin stabilisers. Black glass bridge sweeping up into the sun deck, black hardtop and mast, foredeck lounge and spa pool, aft decks on three levels and a swim platform. |

## The world

Miami to the Bahamas at 1:1, from Palm Beach to the Exumas and down to Cuba's north coast (about 550 × 520 km).

- **Coastlines** come from Natural Earth's 1:10m land data (public domain), good to about 1 km. Miami's waterfront is traced by hand on top, good to roughly 100 m: Miami Beach, Government Cut and its two jetties, Fisher Island, PortMiami, Watson Island and Virginia Key.
- **Land is flat for now**: every island is a slab 2.5 m above sea level with a sloping beach. Seen from a boat it is a thin line until buildings stand on it, as with real low islands.
- **Buildings** are plain boxes on a street grid, with heights to match each place: Brickell and downtown towers up to 260 m, Miami Beach and Sunny Isles condos, low Bahamian towns.
- **Where you start**: the tug in Fisherman's Channel off PortMiami, the go-fast by South Pointe, the superyacht off the Government Cut jetties, and the container ship and tanker at anchor off Miami Beach.
- **Channel buoys** mark the Miami Harbor entrance outside Government Cut, US style ("red right returning"): keep the red buoys to starboard coming in.
- **Waves feel the land**: swell doesn't get round an island, and wind waves only grow as tall as the open water upwind allows (fetch). Biscayne Bay gets a short chop while the Straits get the full sea, and waves die out before the beach. The default weather is Miami's: trade wind from the east-southeast, swell from the east.
- **The Gulf Stream** (`src/world/current.js`): the Florida Current runs north through the Straits at up to 3.4 kt in its core, 15–30 km off Miami, easing toward either side. It fades out over the shelf where the water shoals below about 100 m, so the banks, Biscayne Bay and the beaches are slack. Its set swings from north-east off the Keys to just east of north off Palm Beach. Boats are carried by it, and the HUD shows set and drift.
- **Depths** come from the GEBCO 2025 grid (400 m cells), with the dredged Miami Harbor channel cut in from the chart (`src/world/channels.js`): 15.5 m from Fisherman's Channel out through Government Cut to the sea buoy, 160 m wide, with 1 in 5 side slopes up to the natural bottom. The HUD and the bridge's echo sounder show the depth and the water under your keel.
- **Shallow water** (`src/sim/shallow.js`): ships squat (sink and trim) as they speed up over shallow ground, steer more sluggishly and turn wider circles, sheer away from the edge of a channel (bank effect), and pull on each other when they pass close. Run onto the bottom and she grounds for real: she rides up, trims and heels and stops on the bank, and a big ship hard aground will not come off on her own engines. `npm run shallow` checks each effect against figures for real ships.
- **Collisions**: the coastline is solid, as are the other boats. A hit shows the impact speed on the HUD.

### Minimap and map

- **Minimap**, bottom-left: turns with the camera, zooms out as you speed up, and shows coasts, shallows, buildings, buoys, the other boats and a north marker. The strip below it names where you are.
- **Map** (M, or the pause menu): the whole chart with a lat/long grid. Drag to pan; scroll or use the + / − buttons to zoom from a single harbour out to the whole map. Drag any boat to a new spot to move it there (like X-Plane's map): it is dropped stopped, and if you let go on land it goes to the nearest clear water. Drag the handle on your own boat's bow to turn it. Hover for position, plus range and bearing from your boat. Click to set a waypoint; the minimap and HUD then show its range, bearing and ETA at your current speed.

### Graphics settings

Esc pauses and opens the menu. Settings are saved in the browser.

| Setting | What it does |
| --- | --- |
| Quality | Low / Medium / High / Ultra presets for everything below |
| Draw distance | 2 to 30 km. Land and buildings past it aren't drawn and the haze closes in. The sea still runs to the horizon. |
| Resolution | Auto (drops pixels only when frames run late), or a fixed 50 / 75 / 100% |
| Shadows | Off / Low / High |
| Boat wake simulation, bow waves, spray | Turn each water effect off to save time on a laptop |
| See-through water | Hulls, rudders and propellers seen under the surface where the water is clear |
| Buildings, minimap | On or off |
| AI traffic | Off / light / normal / busy |
| Sound | Off, or 25 to 100% |

## Missions

Esc → **Missions** lists jobs to do, each with a briefing, objectives on screen while you work, and a debrief with a score out of 100 and up to three stars (your best is kept in the browser). The weather is set for each mission. Abandon one from the same page. On a briefing or debrief, Enter (or a gamepad's A) takes the main button.

- **First time at the helm** (go-fast, the tutorial): one thing at a time, each with its key and gamepad control. Open the throttle, steer for the Government Cut sea buoy, change the view, open her up to 20 kt, run in between the channel buoys (red on your right coming in), slow under 5 kt before the jetties, and take the way off her with a touch astern. Judged on time, how many pairs of buoys you passed inside, your speed at the jetties and any bumps.

- **Alongside at Miami Beach Marina** (superyacht): lay her starboard side to on a T-head pier off the bay shore of South Beach, in 12 kt blowing straight off the berth. Land on the fenders gently, press L and the crew put four lines ashore (head line, two springs, stern line) and heave her in. Judged on berthing speed at the fenders (a pilot's landing is under 0.1 m/s; over 0.75 m/s fails), hard contact, time, lying on the marks, and how hard the fenders were squeezed.
- **Dead ship off Bal Harbour** (tug): a 220 m container ship (11 m draft) has lost her engine two miles off and is drifting toward the shoals in 22 kt from the east; if she touches bottom the mission fails. Get under her bow, press L to pass the towline (it pays out to 110 m), tow her out to the anchorage (yellow buoys, ringed on the chart), slow her under 2 kt inside it so she can let go her anchor, then slip the tow (L). A dead ship carries her way a long time, so start slowing early. Judged on time, the towline's peak load (it parts past its breaking load; one spare), contact with the ship, tug heel, where she anchors and how much water she kept under her keel.

`npm run missions` plays all three headless with a robot at the helm and prints the debriefs, so a physics change that breaks a mission shows up.

## Career and saved games

Esc → **Career**. A new career starts with only the go-fast; each job earns the next boat:

| Finish | Earns |
| --- | --- |
| The tutorial | the harbour tug and the tow mission |
| The tow | the superyacht and the docking mission |
| The docking | the tanker |
| 5 stars in all | the container ship |

A later job counts for the earlier ones, so scores from before the career existed carry over. The debrief says what you have just earned. Locked boats can't be picked with 1-5 or the panel, and locked missions show what they need. **Free play** unlocks every boat (and switching back returns you to your career); **Reset career** clears the mission scores.

Three **save slots** keep every boat where she is, how she lies and how she is moving, her helm, throttle, engines, fuel, anchor, lights, autopilot and radio, plus the boat you were driving, the view and the waypoint. The weather isn't kept (it changes on its own), nor the AI traffic (it is made afresh round you), and you can't save in the middle of a mission. Everything is kept in the browser's storage.

## Sound

Made on the fly with the Web Audio API (`src/audio/`), nothing recorded. It starts on your first key press or click (browsers don't let a page make sound before one) and is set under Esc → Graphics → Sound.

- **Engines** for the boat you are driving: a firing note at the cylinders × RPM rate (an octave lifted for the slow two-stroke ship engines, whose thump you hear with the generators' hum over it), a band of mechanical noise that grows with the load, and a throb at the firing rate. Twin engines beat against each other slightly. In the wheelhouse the engine is muffled to a rumble.
- **Water** rushing past the hull with the speed through the water; **slamming** when the hull comes down hard on a wave (a thud and a burst of spray, harder for a small boat); a **crunch** on contact and a long **scrape** while dragging over the bottom.
- **Wind**, from the apparent wind over the deck, louder as its square and gusting; muffled behind a closed wheelhouse's windows.
- **VHF**: squelch, a babble of speech under static and the squelch tail, with the words on screen. You hear the channel you are on (and 16 too with dual watch): the Coast Guard's broadcasts and radio checks on 16, ships arranging their passing on 13 (and calling you when they sound a signal at you), the pilots and the port on 12 and 14, boaters on 9, 68 and 69, and the weather channel talking all the time. The handset beeps when you change channel.

Everything outside fades with the camera's distance from the boat. Ship whistles and your horn are the console's (`src/ui/bridge.js`).

## Gamepads and wheels

Any gamepad the browser knows the layout of (Xbox, PlayStation, Switch Pro and most others) works as it is:

| Control | Does |
| --- | --- |
| Left stick | the wheel (where the stick is, the wheel is) |
| Right / left trigger | throttle up / down; on the ships one telegraph order per pull |
| Right stick | look round |
| A · B · X · Y | horn · all stop · autopilot · camera |
| LB / RB | bow thruster port / starboard |
| D-pad ← → · ↑ ↓ | autopilot course −1° / +1° · throttle in steps |
| View · Menu | map · pause menu |
| L3 · R3 | mission action (lines, towline) · console |

A steering wheel, throttle quadrant or a pad the browser doesn't know: Esc → **Controls** lists what is plugged in. **Teach wheel** and turn it fully to starboard; **Teach throttle lever** and push it fully ahead (the axis that moved furthest is taken, with where it rests and where it ends); pick an action and **Teach button**, then press the button. A lever sets the throttle where it is, or the nearest telegraph order on a ship. What you teach is kept per device. The pad's wheel only takes over when it moves, so the keys and the autopilot still work alongside it.

## Traffic

Esc → **AI traffic** sets how busy the sea is (off, light, normal, busy: 0, 6, 12 or 20 ships at once). Container ships, bulkers, tankers, cruise ships and coasters run the real lanes out of PortMiami (through Government Cut, kept to starboard), up the Florida Straits on the Gulf Stream and down the coast inshore of it, to Freeport, Nassau and Bimini; motor yachts, sport fishermen, sailing yachts and shrimp trawlers work the shore and the banks. They only exist within about 16 km of you: new ones appear on the horizon, and those far astern are dropped.

Each ship keeps the Rules of the Road (COLREGs) against the others and against you: it works out the closest point of approach (Rule 7), sorts the encounter into overtaking, head-on or crossing (Rules 13-15) or a difference in status (Rule 18: power gives way to sail, a vessel fishing, one towing, one not under command or at anchor), and, if it is the give-way ship, alters early and boldly to starboard or slows (Rules 8 and 16), holds the new course until you are past and clear, then returns to its lane. The stand-on ship holds on, sounds five short blasts if the other is not acting, and takes action itself as a last resort (Rule 17). In a narrow channel small craft keep clear of the ships that can only navigate inside it (Rule 9), and there the ships slow, follow or stop rather than swing out of the channel. Ships sound one, two or three short blasts as they alter (Rule 34) and show their lights at night, each in its arc (Rule 21). The radar's target line gives the riskiest target's closest point of approach and, when there is a risk of collision, what the Rules ask of you.

It is cheap on purpose: each ship is a point with a heading, speed and rate of turn, not a hull in the sea; each decides once a second, in turn; all the ships of a type are drawn in one instanced mesh, only the nearest four make a wake, and only those within 2 km ride the waves. About 0.02 ms a frame on a laptop with 12 ships. `npm run traffic` checks every lane against the coast and the depths, plays six duels (head-on, crossing, overtaking, a give-way ship that does nothing, a sailing yacht, a stopped ship), then a busy hour off Government Cut with you lying in the channel and half an hour off Nassau: no ship on land, none touching another, none closer than 20 m to you, and under half a millisecond a frame.

## Weather and night

Esc → **Weather** picks the day: **Fixed** (the Sea state and Sky sliders, as before) or **Changing**, with one of four stories, a start time (dawn, morning, afternoon, dusk or night) and a clock (stopped, real time, 10× or 60×). Day turns to night with the clock.

- **Trade wind**: the usual Miami day, 15 knots east-south-east, fresher in the afternoon, a shower now and then.
- **Cold front**: the wind backs south and builds ahead of it, a squall line comes through about five hours in, then the wind veers north-west and blows 25 to 30 knots behind it, gusting more, and the sky clears.
- **Squalls**: squalls build all round, each a dark curtain of rain under its cloud with a gust front ahead of it, drifting down the wind. You can watch them come, and on the radar as rain clutter.
- **Sea fog**: a light southerly and fog that closes in over a few hours, down to a few hundred metres in the banks, then lifts.

The wind wanders as real wind does (a slow random drift in strength and direction, plus the trade wind's afternoon peak), and the gusts under a squall reach the boats and the whitecaps at once. The sea follows the wind over a quarter of an hour, so it builds and swings round behind a veer rather than jumping. Fog and rain close the visibility in (the HUD gives it), dim the land, the boats and the lights with distance, and grey the water's reflections. Under two miles the traffic slows to a safe speed, sounds a prolonged blast every two minutes, and keeps clear of ships it cannot see by Rule 19 (no turn to port for a ship forward of the beam); the radar's target line says so. The VHF weather channel reads the story's forecast.

At night the stars come out, a gibbous moon lights the sea with a glitter path under it, the buoys flash their characters (red and green Fl 4s, the sea buoy's Mo(A) white), and every boat and ship shows her navigation lights in their arcs (Rule 21). Buoy lights come on in thick fog too.

The weather itself is `src/sim/weather.js` (no drawing, for the Unreal port); `src/world/weather-view.js`, `night-sky.js` and `nav-glow.js` draw it. It costs about a microsecond a frame, and the sea only rebuilds its waves when the wind has moved enough to matter. `npm run weather` sails each story for twelve hours (the front must veer past 120 degrees and blow over 25 knots, the squalls must shut the visibility to under 2 km and pass, the fog must stay under 1 km for over an hour and then lift), checks that the sea's wind never jumps and that a seed always gives the same weather, and runs two ships head-on in 400 m of fog: both slow, sound their signals, turn to starboard and pass clear.

## Controls

| Action | Input |
| --- | --- |
| Throttle ahead / astern | W / S (hold); on the tanker and container ship each press is one engine-telegraph order |
| Steer | A / D (ships hold the wheel where you leave it; the go-fast boat self-centres) |
| Centre the wheel / All stop | X / Z |
| Right a capsized boat | R (also refuels and restarts the engines) |
| On-screen console on / off | B (on by default in bridge view) |
| Start / stop engines | I, or each engine's button on the console |
| Bow thruster | Q / E (hold) on the container ship and the yacht |
| Autopilot | T: off → hold heading → steer for the waypoint; [ / ] course −1° / +1°, with Shift 10°. A / D takes over by hand |
| Horn | H (hold), or the sound-signal buttons |
| Navigation lights · anchor | N · G (let go / weigh) |
| Missions: lines ashore · pass or slip the towline | L |
| Radar or chart · range | C · − / = |
| Switch boat | 1-5 or the panel (boats you have earned, see Career) |
| Camera | V cycles chase, bridge, free; drag to look, scroll to zoom |
| Map | M |
| Pause menu: map, missions, career and saves, graphics, controls | Esc (or P) |
| Gamepad | see Gamepads and wheels |
| Free camera | W A S D, Space / Q up and down, Shift fast |

### The helm

In bridge view (V) you sit at the boat's own helm, which works like the real thing: its instruments show the boat's state live and its controls move with yours. Each is modelled on what boats like it carry. Press B to put the on-screen console away and use only the instruments in front of you; drag to look round (the ships' analog repeaters hang over the windows).

- **Tug** (ASD harbour tug): a low forward console with radar and ECDIS set into it, a gyro repeater between the port and starboard azimuth indicators (which way each thruster pushes, and its RPM), autopilot and VHF; the two azimuth control heads beside the master's chair turn to the thrust direction and lean with the power; LED repeaters for heading, speed, depth and wind along the top of the front windows.
- **Tanker and container ship** (integrated bridge): ECDIS and radar to port, the steering stand in the middle (a small follow-up wheel whose angle is the rudder ordered, rudder angle and rate-of-turn indicators, autopilot, shaft RPM, speed log), the telegraph lever over its plate of orders, the conning display, depth sounder and alarm panel to starboard, a bow thruster lever on the container ship, two VHF sets, pilot chairs, and an overhead row of analog repeaters (rudder, rate of turn, RPM, gyro, log, wind, ship's clock).
- **Go-fast**: white-faced, chrome-ringed gauges over the sport wheel (twin tachometers, a 100 mph speedometer, fuel, oil pressure, water temperature, volts), a 16" chart display, a 12" engine page in the style of Mercury VesselView, a lit rocker-switch panel, compass, and twin throttles that follow the throttle.
- **Yacht** (glass bridge): three 24" displays (ECDIS, conning, radar), engine and depth pages, autopilot, VHF, a wood-rimmed wheel, electronic engine levers and a thruster joystick.

The displays dim at night and the LCDs switch to their amber night lighting. All of it is in `src/cockpit/`: `layouts.js` places each boat's consoles and controls, `draw.js` draws the faces, `cockpit.js` builds and runs them (the drawing only reads the simulation).

### The console

In bridge view a console along the bottom of the screen also carries what the skipper works from the helm. Every control is live and clickable as well as on the keyboard.

- **Engines**: a throttle lever (drag it) or, on the two ships, an engine-order telegraph from Full astern to Nav full (click an order) with the answer pointer showing where the engine actually is. RPM gauges for each engine, start and stop buttons (ship diesels take 8 s to start, outboards a second), and fuel aboard with the burn and hours left. Fuel burns with the cube of the load, and the engines stop when it runs out. A twin-engine boat on one engine pulls toward the dead one.
- **Steering**: rudder-angle indicator with the helm order (the triangle) and the actual angle (the needle), helm-order buttons (port or starboard 10° and 20°, midships), a wheel you can drag. The tug shows its two azimuth pods and which way they push. The container ship and the yacht have a bow thruster, which only works below about 5 kt.
- **Autopilot**: HDG holds a course you set; NAV steers for the waypoint and allows for the set of the current and leeway, then holds the heading when you arrive. It counter-steers early on the slow-turning ships.
- **Gyro compass** with the course (magenta) and course over the ground (cyan) marks, and a rate-of-turn bar.
- **Radar**, head up: range rings from 0.25 to 12 nm, sweep, sea clutter that grows with the waves, echoes from the coast, boats and buoys, each boat's 6-minute vector, and the nearest target's range, bearing and closest point of approach. **Chart** (C), north up: the electronic chart with your heading line, 6-minute course-over-ground vector and the anchor's swing circle.
- **Navigation**: speed through the water and over the ground, course over the ground, set and drift of the current, GPS position, waypoint bearing, distance and ETA. Depth sounder (from the GEBCO depths) with a one-minute trace and a shallow-water line. Wind instrument with apparent and true wind.
- **Deck and comms**: navigation lights (the yacht also has underwater lights), horn and the COLREG manoeuvring signals (one, two, three short; one prolonged), anchor (let go in water up to 40–100 m deep, depending on the boat, with five times the depth of chain; the boat swings to wind and current and the anchor drags if pulled too hard), VHF radio (channel 16, 13, 9, port and Coast Guard channels, power, dual watch, and a WX channel that reads out the sim's own weather), and the alarms: shallow water, engine stopped, low fuel, anchor dragging, water on deck, off course, heavy roll.

## How it works

- **Waves** (`src/water/fft.js`, `src/ocean.js`): an FFT ocean (Tessendorf's method), worked out on the GPU every frame. A Pierson-Moskowitz wind sea with directional spreading, plus a narrow swell, is laid out as random wave amplitudes in three overlapping 256×256 grids ("cascades"). Each cascade covers a different band of wave lengths over a square of sea: from about 1–5 km for the longest swell down to a few tens of metres for the short chop. Each frame the GPU moves every wave on by its own speed (deep-water dispersion) and runs an inverse FFT in fragment shaders, so the sea is the sum of about 200,000 waves rather than a handful. The three squares have different sizes, so their repeats never line up and the sea does not tile. Each cascade also gives the sideways (choppy) push that sharpens crests and flattens troughs, the surface slopes and the pinch of the surface (its Jacobian) used for the whitecaps. Boats feel the same sea: a copy of the long-wave heights is read back from the GPU 20 times a second (a little ahead of time, without stalling the frame), and the CPU samples it for buoyancy, bow waves and spray, matching the drawn water to within a millimetre. 24 smaller ripple waves, shorter than the FFT's shortest, only change how light hits each pixel. Whitecaps form where the waves pinch together at the crests (the surface's Jacobian), with the share of sea that breaks set by the measured whitecap cover for the wind, W = 3.84·10⁻⁶·U^3.41 (Monahan): almost none below about 7 knots, a few per cent at 20, a quarter of the sea in a gale. A crest breaks in stretches tens of metres long rather than all along its length, and the foam it throws stays on the water while the wave runs on: the GPU keeps a dozen snapshots of where the surface pinched over the last half wave period, and the shader looks back through them at each spot to find crests that broke there, so old foam trails over the backs of the waves, thinning into marbled, wind-stretched lace as it ages over about half a wave period. Fresh foam is a lumpy white mass whose edges fray into fine bubbles; close up it shows clumps of heaped bubbles rather than a sheet of snow; and every patch sits in a soft halo of pale turquoise bubbly water. From Beaufort 8 the wind blows foam into long wavering streaks down the wind. The thin tops of steep crests let sunlight through and glow green-blue. The ripples come and go in drifting gust patches (cat's paws) that run downwind at about half the wind speed, with glassier water between them, and their crests are bent by a noise field so they never line up into even stripes.
- **Sea colour** (`src/ocean.js`, `src/water/bathy.js`): the water is coloured by the real depth of the sea bed. `gebco-miami-bahamas.i16` is a 1.4 MB cut of the GEBCO 2025 grid (about 450 m cells, from 24.4°N to 27.4°N and 80.8°W to 76.8°W), resampled at load onto a 400 m depth texture over the whole map. Light shining down to the bottom and back up loses red within a few metres, green over tens and blue last, worked out per pixel along the refracted view ray. So white sand under a metre of water looks pale aqua, under five metres turquoise, under fifteen blue, and past thirty the bottom is gone into the deep blue of the Gulf Stream and the Tongue of the Ocean. Seagrass lies over the sand in dark patches. The Florida side (Biscayne Bay, the beaches, the Keys) is murkier and greener, with milky silt patches, than the clear water on the Bahamas banks. Near a beach the water shoals onto the shore (from the shelter map's distance to land), except where the chart says it is already deep, so dredged cuts keep their colour. The strips along the hulls take the colour of the water where you are. Wake foam has cool blue-grey shade in its folds.
- **Open world**: the water mesh is a grid whose cells get bigger with distance, out to 60 km. It re-centres under the camera every frame. A floating origin shifts the world back to (0,0,0) whenever you go more than 1 km from it. Together these keep the math precise no matter how far you travel.
- **Simulation core** (`src/sim/`, see `src/sim/README.md`): how the boats move, kept apart from how they are drawn so it can be ported to Unreal Engine later. `vessel-sim.js` is the physics of a boat, with its deck water (`deck-water.js`) and systems (`systems.js`); `vessels/vessel.js` extends it with the model, lights, wake and moving parts. Boats move in fixed ticks of 1/60 s (four 240 Hz steps each), so the same helm gives the same motion at any frame rate, and each frame draws them blended between their last two ticks. `npm run stability` and `npm run storm` measure a boat's stability curve and how it rides a gale. `npm run reference` runs every boat through six fixed manoeuvres on a simple test sea (full ahead, turning circle, crash stop, head sea, beam sea, beam wind) and checks the results against `reference/`, so a change to the physics shows up as numbers, and a port can be checked the same way.
- **Boats** (`src/vessels/`, physics in `src/sim/`): hulls are built from shape functions (`hull.js`). Each hull floats on a grid of buoyancy columns that sample the same CPU wave model the GPU draws, so heave, pitch and roll come from the waves themselves. The water a hull moves through is moving too: drag and rudder forces use the boat's speed relative to the water (the current plus the waves' orbital motion along the hull, averaged over five points at half the draft; the choppiness that sharpens the drawn crests doesn't speed the water up), the buoyancy columns are damped against the surface's own rise and fall, and passing waves push the hull with the pressure that accelerates the water (the Froude–Krylov force), at the centre of the water it displaces, so a beam sea rolls a boat in proportion to its GM as it should. Watertight superstructure (a forecastle, saloon or deckhouse, `hull.houses`) floats the boat once the deck goes under; decks with only open rails (`hull.rails`) don't hold water and don't float it. Bilge keels and active fin stabilisers (`src/sim/stabilisers.js`, on the yacht) damp the roll: underway the fins also trim the heel in a turn; at rest they flap, which helps in a swell but not in a gale. Wind pushes on each boat's side and front areas above the water (measured from its model), with gusts, so it heels, makes leeway and weathercocks. The HUD and console show speed through the water and over the ground. Water only gets aboard over the gunwale: `src/sim/deck-water.js` checks the sea against the gunwale or bulwark top at points down both sides and across the transom; where a wave stands higher, it pours in like water over a weir. The water on deck lies level, runs to the low side, drains out through the freeing ports or scuppers, and spills back over the side; its weight trims and heels the boat and robs it of stability (free surface). `src/sim/systems.js` holds each boat's engines, fuel, bow thruster, autopilot, anchor, lights, horn and radio, and `src/ui/bridge.js` draws the console. Mass comes from the hull's volume at its design draft. `src/sim/vessel-sim.js` adds drag, a rudder or steerable thruster, and yaw damping tuned to realistic turning circles. `fleet.js` defines the four boats from parts in `parts.js` (rounded deckhouses with window textures, raked glass, rails, bulwarks, funnels, lifeboats, turning radars and steering outboards), which are merged into a few meshes per boat. Hull paint is a texture, so stripes and the waterline stay sharp. Everything painted reflects the sky, and the sun casts shadows on the boat you're driving. `wake.js` draws the long foam trail far behind each boat.
- **Water round the boat** (`src/water/`): `wakesim.js` simulates a square of sea round the boat you're driving on the GPU (512×512 cells, 360 m across for small boats up to 1.7 km for the big ships, sliding along with the boat). The water follows a deep-water wave equation, so long waves outrun short ones, and that is what draws the V-shaped (Kelvin) wake with its feathered arms. The hull presses on the water like a moving patch of pressure, which raises bow waves and the wake behind; a planing hull presses less as it rises out of the water. The same patch carries foam, churned up by the bow, by the crests of its own waves where they reach breaking steepness, by the propeller wash and by the white water a bow slam throws down, that drifts and fades over 8–30 s. A second layer carries the bubbles under the surface: the screw race (a jet from the propellers that widens about 1 in 5, aft going ahead and forward going astern) beats air into the water, leaving a bubble cloud that lasts 12–45 s and spreads, plus a short-lived boil right behind the screws; water broken along the hull adds a fainter cloud. The water shader lifts its surface by these waves. It lights the bubble cloud from below as patchy turquoise plumes, paling to milky aqua where it is thick, with the sky's reflection and sun glitter still on top, so the churn stays see-through. Behind the screws the water wells up in smooth, glassy boils with the fine ripples flattened. On top, the white foam gathers in marbled streaks that fill in as the churn is denser, with a net of bubbles of two sizes inside them, so the water shows through the holes until the foam is thick. Further back the old foam trail takes over. About ten times a second, a half-resolution copy of these waves is read back from the GPU without stalling, and added to the water height every hull, buoy and spray droplet floats on. So other boats rock when your wake reaches them, and you feel your own wake when you turn back across it. The boat making the wake ignores the wave pattern that travels locked to its own hull: a slow running average at each buoyancy point removes it. The sea is drawn as the free surface the simulation moves (its height plus the edge of the hull's pressure patch), so it meets each hull at the waterline; deeper inside the hull outline the pressure term is capped, so the hidden water can't rise through a low deck. `bowwave.js` handles the water right against the hull, which the simulation is too coarse to show: a strip down each side of any boat near the camera follows the real waterline every frame. The bow wave follows the measured relations of Noblesse et al. (J. Ship Research 2006, reviewed in J. Hydrodynamics 2013): its crest stands Zb = 2.2/(1+F)·tan α/cos α·U²/g above the sea, where F = U/√(g·draft) and α is the bow's waterline entrance half-angle (measured from the hull, and widened on the side the water comes at when the boat skids). The water rises from the stem to the crest along a parabola, then falls away as a wave of length 2πU²/g, and aft of its crest the wave leaves the hull and runs off at about 20°. A steady wave can't stand higher than U²/2g (Bernoulli), so a bow that would push it higher breaks it instead. Bluff bows like the tug's push up heaving white water. Fine, fast bows throw a glassy sheet that only turns white at its plunging crest, which also throws spray. Ripples race aft over the lifted water, and the foam pattern scales with the wave. The flow that makes the bow wave is the boat's speed through the water, current and the waves' orbital motion included, so a boat stemming the Gulf Stream has a bow wave while it holds still over the ground, and the bow wave grows as the bow meets the forward-running water in a crest. Along the sides there is a low band of churned water. When the hull and a wave meet hard (the water climbing the side fast, as when the bow pitches into an oncoming crest), the water heaps up against it by about Cr·w²/2g, where w is how fast it climbs and Cr is about 3 at a bow driving into it (the run-up of wave slamming) and less along the flat sides. The climb rate is taken from the solved waterline itself and smoothed along the hull, so the heap is a tumbling white mound along the stretch that meets the wave, not spikes. It stays white for about a second, and the white water it throws down is laid on the sea in the wake simulation, where it drifts aft and fades. The strip stays outside whatever is drawn at that height: a flared bow, or a belt fender that stands proud of the hull lines (measured once from the boat's own model). It is coloured like the sea, lit through where it is thin, and glows turquoise over the bubbles beneath. Its foam streams aft at the speed the water passes the hull and fans out from the stem as the wave spreads, in long streaks: a churned mass of lumps of foam at all sizes where it is thick, pulling apart into curling threads and patches where it thins. Sunlit foam is warm white, foam turned away from the sun takes the blue of the sky, and thin foam is tinted by the water under it. A planing hull skims, so it gets little pile-up. `spray.js` throws small droplets off any hull near the camera, drawn as short streaks along their motion: bow spray where the hull drives into the water, slamming when it drops into a wave, sheets off a planing bottom, and the rooster tail behind racing outboards. Spray leaves from outside fenders, the water-climb rate is smoothed over 0.1 s so the 10 Hz wake copy can't fake a slap, and the spray thins out as its 9,000-drop pool fills. `mask.js` keeps the sea surface out of every hull: a lid at gunwale height over the whole deck writes depth only, so the sea can't show through a deck, a cockpit or between bulwarks; a wave that really climbs over the side is above the lid, so it shows and floods the deck. `underwater.js` draws the boats on their own each frame into a half-size picture with its depth; the water shader looks up what lies behind each water pixel and, where it finds a hull, lets it show through, bent a little by the surface and dimmed by the same per-colour absorption as the sea bed, so you see a keel metres down on the Bahamas banks and nothing in murky Biscayne Bay.
- **World** (`src/world/`): `geo.js` turns latitude and longitude into metres with a transverse Mercator projection centred on the Bahamas, off by under 0.1% anywhere on the map. Zero is the seaward end of Government Cut; +x is east, -z is north. `scripts/build-world.mjs` cuts the map area out of the Natural Earth files, splices in the hand-traced Miami shore, and writes `coast-data.js`. To rebuild it, download `ne_10m_land.geojson` and `ne_10m_minor_islands.geojson` from naturalearthdata.com (or its GitHub mirror, nvkelso/natural-earth-vector) into a folder and run `node scripts/build-world.mjs <folder>`. `land.js` draws each island as its own mesh, so its numbers stay small under the floating origin, and answers land/water and distance-to-shore queries from grids of shoreline segments. `shelter.js` builds the wave shelter map for a 16 km square round the camera from a 120 km fetch chart, spread over a few frames. `places.js` holds the place names, building districts, buoys and starting spots. `buildings.js` draws one instanced mesh per district. `collision.js` treats every shoreline segment and hull as a capsule and pushes boats apart with an impulse that also spins them. The old made-up harbor (`harbor.js`) is no longer used.
- **Minimap, map and menu** (`src/ui/`): `mapdraw.js` draws the chart for both the minimap and the big map (with any mission marks), `menu.js` is the pause menu, `missions.js` the mission list, briefing, objectives panel and debrief, `career-page.js` the Career page, `gamepad.js` reads gamepads and wheels and learns their axes, and `settings.js` holds the presets.
- **Career and saves** (`src/game/`): `career.js` works out what is unlocked from the missions' best scores, `saves.js` turns the boats into plain data and back. No three.js or DOM in either.
- **Sound** (`src/audio/`): `sound.js` builds the Web Audio graph and drives it from the boat each frame; `radio.js` decides what other stations say and when.
- **Missions** (`src/missions/`): each mission sets the scene (weather, boats, a pier), runs its objectives in order every physics tick, and scores the result; `mission.js` is the shared base (objectives, failure, debrief, grades). They don't draw: they talk to the game through a small `world` interface, which `scripts/missions.mjs` also provides headless. `pier.js` is a T-head pier as data (its collision capsules, fender run and bollards); `world/piers.js` draws it and `world/ropes.js` draws the lines, sagging when slack and turning amber then red as they near their breaking load. The ropes and fenders themselves are physics, in `src/sim/lines.js` and `src/sim/fenders.js`.
- **Sky** (`src/sky.js`): a physically based sky model with clouds, captured into a cube map that the water reflects. As the clouds drift, the cube is refreshed one face per frame, so no single frame stalls. The lighting the boats get from it is only rebuilt when the sun or the weather changes.
- **Frame rate** (`src/quality.js`): when frames start running late, the picture is drawn with fewer pixels; when there's room again, it sharpens back up. The HUD shows the current resolution next to the fps, and you can switch it off or pick a fixed resolution under Esc → Graphics. The water is most of the graphics card's work, and it scales with pixel count.

## Next steps

1. Waves that slow, steepen and break over the shallows, and a tide.
2. More missions: tug assist (pushing and pulling a ship onto a berth), pilotage in through Government Cut, and night and fog runs using the changing weather.
3. Wakes for the boats you aren't driving (only the boat you drive makes simulated waves; the others leave just the foam trail).

## Data

- Coastlines: Natural Earth (public domain).
- Sea-bed depths: GEBCO Compilation Group (2025) GEBCO 2025 Grid (public domain; www.gebco.net), fetched as a subset from the CEDA archive.
