// ---------------------------------------------------------------------------
// Graphics settings, saved in the browser between visits.
// ---------------------------------------------------------------------------

const KEY = 'ship-sim.settings.v1';

export const OPTIONS = {
  preset: ['low', 'medium', 'high', 'ultra', 'custom'],
  drawKm: [2, 4, 8, 15, 30],
  resolution: ['auto', '50', '75', '100'],
  shadows: ['off', 'low', 'high'],
  traffic: ['off', 'light', 'normal', 'busy'],
  volume: ['0', '25', '50', '75', '100'],
};

export const PRESETS = {
  low: { drawKm: 4, resolution: 'auto', shadows: 'off', wakeSim: false, spray: false, bowWaves: false, underwater: false, buildings: true },
  medium: { drawKm: 8, resolution: 'auto', shadows: 'low', wakeSim: true, spray: true, bowWaves: true, underwater: true, buildings: true },
  high: { drawKm: 15, resolution: 'auto', shadows: 'high', wakeSim: true, spray: true, bowWaves: true, underwater: true, buildings: true },
  ultra: { drawKm: 30, resolution: '100', shadows: 'high', wakeSim: true, spray: true, bowWaves: true, underwater: true, buildings: true },
};

// AI traffic and the volume are not part of a quality preset: they cost
// next to nothing either way.
export const DEFAULTS = { preset: 'medium', ...PRESETS.medium, minimap: true, traffic: 'normal', volume: '75' };

export function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    // A saved preset takes that preset's current values, so retuning a
    // preset reaches people who picked it.
    return { ...DEFAULTS, ...saved, ...(PRESETS[saved.preset] ?? {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Private browsing: settings just won't persist.
  }
}

/** Which preset these settings match, or 'custom'. */
export function matchPreset(s) {
  for (const [name, p] of Object.entries(PRESETS)) {
    if (Object.entries(p).every(([k, v]) => s[k] === v)) return name;
  }
  return 'custom';
}
