import { STORIES } from '../sim/weather.js';

// ---------------------------------------------------------------------------
// The pause menu's Weather page: fixed weather (the Sea state sliders) or a
// changing day, which story it tells, the time to start, and how fast the
// clock runs. Also shows the weather where you are and the forecast.
// Choices are kept in the browser.
// ---------------------------------------------------------------------------

const KEY = 'ship-sim.weather.v1';
const KT = 0.514444;
const NM = 1852;

export const CLOCKS = [
  ['0', 'Stopped'],
  ['1', 'Real time'],
  ['10', '10×'],
  ['60', '60×'],
];
export const STARTS = [
  [6, 'Dawn'],
  [9.5, 'Morning'],
  [15, 'Afternoon'],
  [18.25, 'Dusk'],
  [22, 'Night'],
];

export function loadWeatherPrefs() {
  const d = { mode: 'changing', story: 'trades', startHour: 16.5, clock: '1' };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return d;
  }
}

function save(p) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Private browsing: not kept.
  }
}

const CSS = `
.wx-now { margin: 20px 28px 0; padding: 12px 16px; border-radius: 10px; background: rgba(120,190,255,0.08);
  box-shadow: inset 0 0 0 1px rgba(120,190,255,0.25); font-size: 13px; line-height: 1.55; max-width: 760px; }
.wx-now b { color: #cfe3f1; }
.wx-fc { opacity: 0.75; margin-top: 6px; }
.wx-stories { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; margin: 16px 28px 0; max-width: 760px; }
.wx-story { text-align: left; padding: 12px 14px; border-radius: 12px; border: 0; color: inherit; cursor: pointer;
  background: rgba(255,255,255,0.05); box-shadow: inset 0 0 0 1px rgba(255,255,255,0.09); font: inherit; }
.wx-story b { display: block; font-size: 15px; margin-bottom: 4px; }
.wx-story span { font-size: 12px; opacity: 0.75; }
.wx-story.on { box-shadow: inset 0 0 0 2px #ff8a7a; background: rgba(255,138,122,0.1); }
.wx-go { margin: 18px 28px 0; padding: 9px 20px; border: 0; border-radius: 9px; font-weight: 700; cursor: pointer;
  background: linear-gradient(90deg, #ff5fa8, #ff9a62); color: #10141a; }
.wx-off .wx-stories, .wx-off .wx-story-row { opacity: 0.4; pointer-events: none; }
`;

export class WeatherPage {
  /**
   * @param o { prefs, onApply(prefs), onClock(rate), now(): { line, forecast } }
   */
  constructor(o) {
    this.o = o;
    this.p = { ...o.prefs };
    if (!document.getElementById('wx-css')) {
      const st = document.createElement('style');
      st.id = 'wx-css';
      st.textContent = CSS;
      document.head.appendChild(st);
    }
  }

  render(el) {
    const p = this.p;
    const seg = (key, list, cur) =>
      `<div class="seg" data-key="${key}">${list.map(([v, label]) => `<button data-v="${v}" class="${String(v) === String(cur) ? 'on' : ''}">${label}</button>`).join('')}</div>`;
    const now = this.o.now();
    el.innerHTML = `
      <div class="wx-now">${now.line}<div class="wx-fc"><b>Forecast</b> ${now.forecast}</div></div>
      <div class="settings ${p.mode === 'fixed' ? 'wx-off' : ''}">
        <div class="set-row"><div class="set-name">Weather<small>Fixed: set it yourself in the Sea state and Sky panels</small></div>
          ${seg('mode', [['changing', 'Changing'], ['fixed', 'Fixed']], p.mode)}</div>
        <div class="set-row"><div class="set-name">Clock<small>Day and night, and the weather, move on with it</small></div>
          ${seg('clock', CLOCKS, p.clock)}</div>
        <div class="set-row wx-story-row"><div class="set-name">Start at</div>
          ${seg('startHour', STARTS, p.startHour)}</div>
      </div>
      <div class="wx-stories ${p.mode === 'fixed' ? 'wx-off' : ''}">
        ${Object.entries(STORIES)
          .map(([id, s]) => `<button class="wx-story ${id === p.story ? 'on' : ''}" data-story="${id}"><b>${s.label}</b><span>${s.blurb}</span></button>`)
          .join('')}
      </div>
      <button class="wx-go">Start this weather</button>
      <p class="settings-note">Fog and heavy rain bring the visibility down to a few hundred metres: the radar shows ships and squalls you cannot see, and the traffic slows down and sounds fog signals (Rules 6, 19, 35). Sound your own with H: one prolonged blast every two minutes.</p>`;
    el.querySelectorAll('.seg').forEach((s) =>
      s.querySelectorAll('button').forEach((b) =>
        b.addEventListener('click', () => {
          const key = s.dataset.key;
          p[key] = key === 'startHour' ? Number(b.dataset.v) : b.dataset.v;
          save(p);
          if (key === 'clock') this.o.onClock(Number(p.clock));
          if (key === 'mode') this.o.onApply({ ...p });
          this.render(el);
        }),
      ),
    );
    el.querySelectorAll('.wx-story').forEach((b) =>
      b.addEventListener('click', () => {
        p.story = b.dataset.story;
        save(p);
        this.render(el);
      }),
    );
    el.querySelector('.wx-go').addEventListener('click', () => {
      if (p.mode === 'fixed') p.mode = 'changing';
      save(p);
      this.o.onApply({ ...p });
      this.render(el);
    });
  }
}

/** One line on the weather where you are. */
export function nowLine(local, hour, story, wind = true) {
  const hh = Math.floor(hour);
  const mm = Math.floor((hour - hh) * 60);
  const vis = local.visibility;
  const visText = vis < NM ? `${Math.round(vis / 10) * 10} m` : vis > 18000 ? 'over 10 nm' : `${(vis / NM).toFixed(1)} nm`;
  const wx = local.fogVis < 4000 ? (local.rain > 2 ? 'fog and rain' : 'fog') : local.rain > 25 ? 'heavy rain' : local.rain > 5 ? 'rain' : local.rain > 0.5 ? 'showers' : local.clouds > 0.8 ? 'overcast' : local.clouds > 0.45 ? 'cloudy' : 'fair';
  const time = `<b>${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}</b>`;
  const windText = wind ? ` · <b>Wind</b> ${(local.windSpeed / KT).toFixed(0)} kt from ${String(Math.round(local.windFrom)).padStart(3, '0')}°` : '';
  return `${time}${story ? ` · ${story}` : ''}${windText} · <b>Visibility</b> ${visText} · ${wx}`;
}
