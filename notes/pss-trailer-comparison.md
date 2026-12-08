# Professional Ship Simulator trailer vs. this sim

Source: IGN, "Professional Ship Simulator – Official Early Access Release Date
Trailer" (youtube.com/watch?v=Bkag5F6rSO0, 78 s). Frames checked at 2, 5, 9,
13, 17, 19.5, 21, 22.5, 24, 27, 30, 33, 36, 39, 43, 45.5, 47, 49–52, 55, 58,
62, 66 and 70 s.

## What the trailer shows

- **Seas** (17–24 s, 49–52 s): long-crested swell with steep, short wind sea
  on top. Crests break in long streaks, and foam lies in big patches on the
  backs of waves, slowly breaking up. Wave faces lit by the sun are
  translucent green; the troughs are dark blue.
- **Boat motion** (20–24 s, 49–52 s): small craft (pilot boat, tug) pitch hard
  over each crest and drop into the trough. They roll with a lag behind the
  wave slope and throw spray and white water off the bow when they slam.
  Large ships barely move.
- **Seeing into the water** (45.5–47 s): a half-in, half-out view shows the
  hull, rudder and propellers through clear blue-green water, with soft
  caustic light on the hull below the waterline.
- **Water on deck**: the sea stays outside the hull; white water only comes
  on board as spray or over the bulwark in heavy seas.
- **Bridges** (22.5, 30–36, 43, 49 s): consoles with azimuth thruster levers
  (orange rings with a heading dial), a joystick, engine/RPM panels, a gyro
  compass repeater, rudder-angle indicator, radar (43 s), chart display
  (ECDIS, 39 s), VHF radio and overhead instrument repeaters.

## Gaps in this sim, in order of work

1. Waves: add breaking-crest streaks and longer-lived foam patches on the
   backs of the waves; make the sunlit wave faces translucent green (light
   through the thin tops).
2. Boat motion: check small-boat pitch/heave over steep crests (bow drop and
   slam), roll lag, and green water over the bow in heavy seas.
3. See-through water: draw the underwater hull through the surface where the
   water is clear (refraction of what is behind the surface, tinted by depth
   with the same per-channel absorption as the sea-bed colour in ocean.js),
   plus caustics on the hull just below the waterline.
4. No clipping: the sea surface must never show inside a hull or cockpit.
   Water may only get in when a wave tops the gunwale/bulwark, and then as
   simulated water on deck (shipped water that drains through freeing
   ports), not as the sea surface poking through. Today mask.js only covers
   the go-fast's cockpit.
5. Bridges: working, readable instruments in bridge view for all five boats —
   throttle/engine telegraph and RPM, rudder or azimuth angle, gyro compass
   and heading, speed log (through water and over ground), depth sounder
   (from the GEBCO depths), wind, GPS position, a simple radar and chart
   display, and VHF/horn/nav-light switches — each clickable as well as on
   the keyboard.
