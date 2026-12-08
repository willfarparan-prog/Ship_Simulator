import { project } from './geo.js';

// ---------------------------------------------------------------------------
// Named places, building districts, channel buoys and starting berths, all
// from real latitudes and longitudes (rounded; good to a few hundred metres).
// ---------------------------------------------------------------------------

const at = (lat, lon, rest) => ({ ...rest, lat, lon, ...project(lat, lon) });

/** Labels for the map. kind: city | town | water */
export const PLACES = [
  at(25.775, -80.193, { name: 'Miami', kind: 'city' }),
  at(25.815, -80.13, { name: 'Miami Beach', kind: 'town' }),
  at(26.122, -80.137, { name: 'Fort Lauderdale', kind: 'city' }),
  at(26.011, -80.149, { name: 'Hollywood', kind: 'town' }),
  at(26.36, -80.083, { name: 'Boca Raton', kind: 'town' }),
  at(26.705, -80.036, { name: 'Palm Beach', kind: 'town' }),
  at(25.693, -80.163, { name: 'Key Biscayne', kind: 'town' }),
  at(25.468, -80.477, { name: 'Homestead', kind: 'town' }),
  at(25.087, -80.447, { name: 'Key Largo', kind: 'town' }),
  at(25.727, -79.298, { name: 'Bimini', kind: 'town' }),
  at(25.555, -79.272, { name: 'Cat Cay', kind: 'town' }),
  at(26.533, -78.697, { name: 'Freeport', kind: 'city' }),
  at(26.69, -78.98, { name: 'West End', kind: 'town' }),
  at(25.078, -77.343, { name: 'Nassau', kind: 'city' }),
  at(25.75, -77.85, { name: 'Great Harbour Cay', kind: 'town' }),
  at(25.41, -77.88, { name: 'Chub Cay', kind: 'town' }),
  at(24.7, -77.77, { name: 'Andros Town', kind: 'town' }),
  at(26.541, -77.063, { name: 'Marsh Harbour', kind: 'town' }),
  at(27.26, -78.4, { name: "Walker's Cay", kind: 'town' }),
  at(25.197, -76.245, { name: "Governor's Harbour", kind: 'town' }),
  at(25.5, -76.635, { name: 'Harbour Island', kind: 'town' }),
  at(24.17, -76.44, { name: 'Staniel Cay', kind: 'town' }),
  at(23.51, -75.77, { name: 'George Town', kind: 'town' }),
  at(25.4, -79.7, { name: 'Straits of Florida', kind: 'water' }),
  at(25.6, -80.25, { name: 'Biscayne Bay', kind: 'water' }),
  at(26.15, -78.55, { name: 'NW Providence Channel', kind: 'water' }),
  at(25.4, -77.0, { name: 'NE Providence Channel', kind: 'water' }),
  at(24.3, -77.25, { name: 'Tongue of the Ocean', kind: 'water' }),
  at(24.35, -76.15, { name: 'Exuma Sound', kind: 'water' }),
  at(24.6, -78.85, { name: 'Great Bahama Bank', kind: 'water' }),
  at(27.05, -78.3, { name: 'Little Bahama Bank', kind: 'water' }),
  at(24.0, -79.45, { name: 'Santaren Channel', kind: 'water' }),
  at(23.85, -80.15, { name: 'Cay Sal Bank', kind: 'water' }),
  at(26.6, -76.2, { name: 'Atlantic Ocean', kind: 'water' }),
];

/**
 * Where you are, for the HUD and minimap. Open water outside every zone
 * falls back to the Straits or the Atlantic.
 */
const ZONES = [
  at(25.7635, -80.127, { name: 'Government Cut', r: 1400 }),
  at(25.768, -80.137, { name: 'South Pointe', r: 900 }),
  at(25.767, -80.152, { name: "Fisherman's Channel", r: 900 }),
  at(25.76, -80.143, { name: 'Fisher Island', r: 700 }),
  at(25.745, -80.155, { name: 'Virginia Key', r: 1200 }),
  at(25.787, -80.178, { name: 'Main Channel', r: 900 }),
  at(25.776, -80.165, { name: 'PortMiami', r: 1800 }),
  at(25.785, -80.133, { name: 'South Beach', r: 2000 }),
  at(25.84, -80.124, { name: 'Miami Beach', r: 4500 }),
  at(25.775, -80.193, { name: 'Downtown Miami', r: 2500 }),
  at(25.693, -80.163, { name: 'Key Biscayne', r: 3500 }),
  at(25.65, -80.24, { name: 'Biscayne Bay', r: 14000 }),
  at(25.83, -80.163, { name: 'Biscayne Bay', r: 7000 }),
  at(26.09, -80.11, { name: 'Port Everglades', r: 3000 }),
  at(26.122, -80.137, { name: 'Fort Lauderdale', r: 9000 }),
  at(25.727, -79.298, { name: 'Bimini', r: 9000 }),
  at(25.555, -79.272, { name: 'Cat Cay', r: 6000 }),
  at(26.6, -78.5, { name: 'Grand Bahama', r: 35000 }),
  at(25.06, -77.36, { name: 'New Providence', r: 16000 }),
  at(25.08, -77.33, { name: 'Nassau Harbour', r: 4000 }),
  at(25.65, -77.83, { name: 'Berry Islands', r: 25000 }),
  at(24.5, -77.9, { name: 'Andros', r: 70000 }),
  at(26.45, -77.1, { name: 'Abaco', r: 50000 }),
  at(25.25, -76.3, { name: 'Eleuthera', r: 45000 }),
  at(24.1, -76.4, { name: 'Exuma Cays', r: 60000 }),
  at(25.0, -80.5, { name: 'Florida Keys', r: 40000 }),
  ...PLACES.filter((p) => p.kind === 'water' && p.name !== 'Biscayne Bay').map((p) => ({ ...p, r: 90000 })),
];

export function zoneAt(x, z) {
  // The smallest zone you are inside: the most specific name.
  let best = null;
  let size = Infinity;
  for (const zn of ZONES) {
    if (zn.r < size && Math.hypot(x - zn.x, z - zn.z) < zn.r) {
      size = zn.r;
      best = zn.name;
    }
  }
  return best ?? (x < 60000 ? 'Straits of Florida' : 'Atlantic Ocean');
}

/**
 * Plain buildings, scattered on land round each centre. r: radius (m),
 * n: how many, h: height range (m, most near the low end), w: width range.
 */
export const DISTRICTS = [
  at(25.774, -80.193, { name: 'Downtown Miami', r: 900, n: 110, h: [30, 260], w: [25, 55] }),
  at(25.762, -80.194, { name: 'Brickell', r: 700, n: 90, h: [40, 250], w: [25, 50] }),
  at(25.8, -80.193, { name: 'Edgewater', r: 1300, n: 90, h: [15, 150], w: [20, 45] }),
  at(25.79, -80.25, { name: 'Miami', r: 4500, n: 450, h: [5, 22], w: [15, 40] }),
  at(25.73, -80.26, { name: 'Coconut Grove', r: 2500, n: 200, h: [6, 28], w: [15, 35] }),
  at(25.785, -80.133, { name: 'South Beach', r: 1400, n: 220, h: [8, 50], w: [15, 35] }),
  at(25.83, -80.124, { name: 'Mid-Beach', r: 1600, n: 140, h: [15, 110], w: [20, 45] }),
  at(25.93, -80.122, { name: 'Sunny Isles', r: 2500, n: 140, h: [20, 200], w: [20, 45] }),
  at(25.955, -80.142, { name: 'Aventura', r: 1500, n: 80, h: [20, 150], w: [20, 45] }),
  at(26.12, -80.145, { name: 'Fort Lauderdale', r: 1500, n: 120, h: [15, 150], w: [20, 45] }),
  at(26.12, -80.107, { name: 'Fort Lauderdale Beach', r: 2200, n: 80, h: [10, 60], w: [18, 40] }),
  at(26.01, -80.14, { name: 'Hollywood', r: 3000, n: 150, h: [6, 60], w: [15, 40] }),
  at(25.69, -80.161, { name: 'Key Biscayne', r: 1200, n: 60, h: [10, 70], w: [20, 40] }),
  at(25.776, -80.165, { name: 'PortMiami', r: 1600, n: 26, h: [10, 26], w: [40, 120] }),
  at(25.76, -80.143, { name: 'Fisher Island', r: 450, n: 30, h: [8, 40], w: [18, 40] }),
  at(25.745, -80.155, { name: 'Virginia Key', r: 900, n: 12, h: [5, 14], w: [15, 40] }),
  at(25.47, -80.47, { name: 'Homestead', r: 4000, n: 150, h: [4, 12], w: [15, 35] }),
  at(25.09, -80.44, { name: 'Key Largo', r: 3000, n: 80, h: [4, 10], w: [12, 25] }),
  at(25.075, -77.345, { name: 'Nassau', r: 1400, n: 120, h: [5, 18], w: [12, 30] }),
  at(25.05, -77.37, { name: 'New Providence', r: 5000, n: 300, h: [4, 10], w: [10, 22] }),
  at(25.075, -77.405, { name: 'Cable Beach', r: 1200, n: 30, h: [10, 45], w: [25, 55] }),
  at(25.085, -77.315, { name: 'Paradise Island', r: 1200, n: 40, h: [10, 80], w: [25, 50] }),
  at(26.53, -78.69, { name: 'Freeport', r: 3000, n: 160, h: [5, 14], w: [12, 35] }),
  at(26.51, -78.64, { name: 'Lucaya', r: 1500, n: 50, h: [6, 30], w: [15, 40] }),
  at(25.725, -79.297, { name: 'Alice Town', r: 700, n: 40, h: [4, 10], w: [8, 18] }),
  at(25.77, -79.265, { name: 'Resorts World Bimini', r: 500, n: 8, h: [6, 40], w: [20, 45] }),
  at(26.54, -77.06, { name: 'Marsh Harbour', r: 1500, n: 70, h: [4, 10], w: [10, 22] }),
  at(25.2, -76.245, { name: "Governor's Harbour", r: 900, n: 30, h: [4, 9], w: [8, 18] }),
  at(23.51, -75.775, { name: 'George Town', r: 1000, n: 40, h: [4, 9], w: [8, 18] }),
  at(24.7, -77.77, { name: 'Andros Town', r: 800, n: 20, h: [4, 8], w: [8, 16] }),
  at(26.69, -78.975, { name: 'West End', r: 600, n: 20, h: [4, 12], w: [10, 22] }),
  at(25.54, -76.75, { name: 'Spanish Wells', r: 500, n: 30, h: [4, 8], w: [8, 15] }),
  at(25.5, -76.635, { name: 'Harbour Island', r: 600, n: 35, h: [4, 9], w: [8, 15] }),
];

/**
 * Miami Harbor entrance channel, outside the jetties (IALA-B: red to
 * starboard heading in, which is the north side here). Sea buoy at the end.
 */
const CHANNEL_LAT = 25.7628;
const HALF = 0.0007; // about 78 m either side of the centreline
export const CHANNEL_BUOYS = [
  ...[-80.112, -80.104, -80.096, -80.088].flatMap((lon) => [
    at(CHANNEL_LAT + HALF, lon, { type: 'red' }),
    at(CHANNEL_LAT - HALF, lon, { type: 'green' }),
  ]),
  at(CHANNEL_LAT, -80.078, { type: 'safe' }),
];

/** Starting spots. heading: degrees true. */
export const SPAWNS = {
  tug: at(25.7672, -80.1505, { heading: 270 }), // Fisherman's Channel, off PortMiami
  speedboat: at(25.7695, -80.1435, { heading: 180 }), // by Miami Beach Marina, South Pointe
  container: at(25.79, -80.085, { heading: 225 }), // at anchor off Miami Beach
  tanker: at(25.735, -80.09, { heading: 315 }), // at anchor south of the channel
  yacht: at(25.7628, -80.127, { heading: 95 }), // off the Government Cut jetties, heading out to sea
};
