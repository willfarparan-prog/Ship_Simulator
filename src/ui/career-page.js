import { UNLOCKS } from '../game/career.js';

// ---------------------------------------------------------------------------
// The Career page of the pause menu: the fleet (yours, or what earns each
// boat), the stars, free play, and the three save slots.
// ---------------------------------------------------------------------------

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const when = (t) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * @param o { career, fleet: [def], saves: [{ slot, save }], canSave: string | null (why not),
 *            onFreePlay(on), onSave(slot), onLoad(slot), onDelete(slot), onReset() }
 */
export function renderCareer(el, o) {
  const c = o.career;
  const boats = o.fleet
    .map((d) => {
      const u = UNLOCKS.boats[d.id];
      const own = c.boatUnlocked(d.id);
      return `<div class="cb ${own ? 'own' : 'locked'}">
        <div class="cb-name">${own ? '' : '🔒 '}${esc(d.name)}</div>
        <div class="cb-how">${own ? esc(d.blurb ?? '') : esc(u?.how ?? '')}</div>
      </div>`;
    })
    .join('');
  const slots = o.saves
    .map(
      ({ slot, save }) => `<div class="slot" data-slot="${slot}">
        <div class="slot-n">Slot ${slot}</div>
        <div class="slot-what">${save ? `<b>${esc(save.meta.boat)}</b> · ${esc(save.meta.where ?? '')}<br><span class="dim">${when(save.savedAt)}</span>` : '<span class="dim">Empty</span>'}</div>
        <div class="slot-tools">
          <button data-save ${o.canSave ? 'disabled' : ''}>Save here</button>
          ${save ? '<button data-load>Load</button><button data-del>Delete</button>' : ''}
        </div>
      </div>`,
    )
    .join('');
  el.innerHTML = `
    <div class="career">
      <div class="career-top">
        <div><span class="stars">★</span> <b>${c.stars()}</b> stars from missions</div>
        <div class="seg"><button data-free="false" class="${c.freePlay ? '' : 'on'}">Career</button><button data-free="true" class="${c.freePlay ? 'on' : ''}">Free play (all boats)</button></div>
      </div>
      <div class="career-boats">${boats}</div>
      <p class="settings-note">Start with the go-fast; each job you finish earns the next boat. Missions are on the Missions page.</p>
      <div class="mc-sub">Saved games</div>
      <div class="saves">${slots}</div>
      <p class="settings-note">${o.canSave ? esc(o.canSave) : 'A save keeps every boat where she is, her engines, fuel, anchor and autopilot, the view and the waypoint. The weather isn\'t kept: it changes on its own.'}</p>
      <p class="settings-note"><button data-reset>Reset career</button> clears mission scores and unlocks (saved games stay).</p>
    </div>`;
  el.querySelectorAll('[data-free]').forEach((b) => b.addEventListener('click', () => o.onFreePlay(b.dataset.free === 'true')));
  el.querySelectorAll('.slot').forEach((s) => {
    const n = Number(s.dataset.slot);
    s.querySelector('[data-save]')?.addEventListener('click', () => o.onSave(n));
    s.querySelector('[data-load]')?.addEventListener('click', () => o.onLoad(n));
    s.querySelector('[data-del]')?.addEventListener('click', () => o.onDelete(n));
  });
  const reset = el.querySelector('[data-reset]');
  reset.addEventListener('click', () => {
    if (reset.dataset.armed) o.onReset();
    else {
      reset.dataset.armed = '1';
      reset.textContent = 'Click again to reset';
    }
  });
}
