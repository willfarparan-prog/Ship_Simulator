import { fmtTime } from '../missions/mission.js';

// ---------------------------------------------------------------------------
// Mission screens:
//   list       the Missions page of the pause menu (renderList)
//   briefing   a card before the mission starts; the sim waits behind it
//   panel      objectives, top centre, while it runs: the clock, each
//              objective ticked off, a live reading for the current one
//   toast      a short message under the panel (lines parted, contact...)
//   debrief    a card at the end: result, grade, the marked items, the log
// ---------------------------------------------------------------------------

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const strip = (s) => String(s).replace(/<[^>]+>/g, '');
const BOATS = { tug: 'Harbor tug', yacht: 'Superyacht', container: 'Container ship', tanker: 'Tanker', speedboat: 'Go-fast' };

export class MissionUI {
  /**
   * @param o { onBegin(), onRetry(), onQuit(), onMenu() }
   */
  constructor(o) {
    this.o = o;
    this.card = document.createElement('div');
    this.card.className = 'mission-card';
    this.card.hidden = true;
    this.panel = document.createElement('div');
    this.panel.className = 'mission-panel';
    this.panel.hidden = true;
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'mission-toast';
    this.toastEl.hidden = true;
    document.body.append(this.card, this.panel, this.toastEl);
    this.card.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'begin') this.o.onBegin();
      if (act === 'retry') this.o.onRetry();
      if (act === 'quit') this.o.onQuit();
      if (act === 'menu') this.o.onMenu();
    });
    this.toastT = 0;
    this._panelKey = '';
  }

  get cardOpen() {
    return !this.card.hidden;
  }

  /** The Missions page of the pause menu. */
  renderList(el, list, running, onStart, onAbandon, locked = () => null) {
    const best = loadBest();
    el.innerHTML = `
      ${running ? `<div class="mission-running">On a mission: <b>${esc(running.title)}</b> · ${fmtTime(running.time)} <button data-abandon>Abandon mission</button></div>` : ''}
      <div class="mission-list">
        ${list
          .map(
            (m) => `
          <div class="mission-item ${locked(m.id) ? 'locked' : ''}">
            <div class="mission-boat">${esc(BOATS[m.boat] ?? m.boat)}</div>
            <div class="mission-name">${esc(m.title)}</div>
            <div class="mission-where">${esc(m.where)}</div>
            <div class="mission-blurb">${esc(m.blurb)}</div>
            <div class="mission-foot">
              <span class="mission-best">${best[m.id] ? `Best ${best[m.id].score}/100 · ${'★'.repeat(best[m.id].stars)}${'☆'.repeat(3 - best[m.id].stars)}` : 'Not flown yet'}</span>
              ${locked(m.id) ? `<span class="mission-best">🔒 ${esc(locked(m.id))}</span>` : `<button data-start="${m.id}">Briefing ▸</button>`}
            </div>
          </div>`,
          )
          .join('')}
      </div>
      <p class="settings-note">Missions use the sim's own physics: ropes stretch and part, fenders squeeze, a dead ship carries her way. The weather is set for each one.</p>`;
    el.querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', () => onStart(b.dataset.start)));
    el.querySelector('[data-abandon]')?.addEventListener('click', onAbandon);
  }

  showBriefing(m) {
    this.card.innerHTML = `
      <div class="mc-head">
        <div class="mc-kicker">Mission briefing · ${esc(BOATS[m.boat] ?? m.boat)}</div>
        <div class="mc-title">${esc(m.title)}</div>
        <div class="mc-where">${esc(m.where)}</div>
      </div>
      <div class="mc-body">${m.briefing.map((p) => `<p>${p}</p>`).join('')}
        <div class="mc-sub">Objectives</div>
        <ol class="mc-obj">${m.objectives.map((o) => `<li>${esc(o.text)}</li>`).join('')}</ol>
        <div class="mc-note">Time limit ${Math.round(m.timeLimit / 60)} min · par ${fmtTime(m.par)} · <kbd>L</kbd> lines · <kbd>Esc</kbd> pause or abandon</div>
      </div>
      <div class="mc-foot">
        <button data-act="menu">Back</button>
        <button class="go" data-act="begin">Take the helm ▸</button>
      </div>`;
    this.card.hidden = false;
    this.card.className = 'mission-card';
  }

  showDebrief(m, d) {
    const ok = d.status === 'complete';
    const best = loadBest();
    const prev = best[m.id];
    let record = false;
    if (ok && (!prev || d.score > prev.score)) {
      best[m.id] = { score: d.score, stars: d.stars };
      saveBest(best);
      record = true;
    }
    this.card.innerHTML = `
      <div class="mc-head">
        <div class="mc-kicker">${ok ? 'Mission complete' : 'Mission failed'} · ${fmtTime(d.time)}</div>
        <div class="mc-title">${esc(m.title)}</div>
        ${ok ? `<div class="mc-grade"><span class="stars">${'★'.repeat(d.stars)}${'☆'.repeat(3 - d.stars)}</span> ${d.grade} · <b>${d.score}</b>/100${record ? ' · <span class="best">new best</span>' : ''}</div>` : `<div class="mc-reason">${esc(d.reason)}</div>`}
      </div>
      <div class="mc-body">
        ${
          ok
            ? `<table class="mc-score">${d.items
                .map((i) => `<tr><td>${esc(i.label)}</td><td class="dim">${esc(i.detail)}</td><td class="pts">${Math.round(i.points)}<span>/${i.of}</span></td></tr>`)
                .join('')}</table>`
            : ''
        }
        <div class="mc-sub">Log</div>
        <div class="mc-log">${d.log.map((l) => `<div>${esc(strip(l))}</div>`).join('')}</div>
      </div>
      <div class="mc-foot">
        <button data-act="quit">Free roam</button>
        <button data-act="menu">Missions</button>
        <button class="go" data-act="retry">Try again ▸</button>
      </div>`;
    this.card.hidden = false;
    this.card.className = `mission-card ${ok ? 'won' : 'lost'}`;
  }

  hideCard() {
    this.card.hidden = true;
  }

  toast(text) {
    this.toastEl.innerHTML = text;
    this.toastEl.hidden = false;
    this.toastT = 4;
  }

  /** Every frame. */
  update(dt, m) {
    if (this.toastT > 0) {
      this.toastT -= dt;
      if (this.toastT <= 0) this.toastEl.hidden = true;
    }
    const show = !!m && m.status === 'running' && !this.cardOpen;
    this.panel.hidden = !show;
    if (!show) return;
    const left = m.timeLimit - m.time;
    const objs = m.objectives
      .map((o) => `<li class="${o.state}">${o.state === 'done' ? '✓' : o.state === 'active' ? '▸' : o.state === 'failed' ? '✗' : '·'} ${esc(o.text)}</li>`)
      .join('');
    const html = `
      <div class="mp-top"><span class="mp-title">${esc(m.title)}</span><span class="mp-clock ${left < 120 ? 'low' : ''}">${fmtTime(m.time)} <span class="dim">/ ${fmtTime(m.timeLimit)}</span></span></div>
      <ol class="mp-obj">${objs}</ol>
      <div class="mp-read">${m.readout()}</div>`;
    if (html !== this._panelKey) {
      this._panelKey = html;
      this.panel.innerHTML = html;
    }
  }
}

function loadBest() {
  try {
    return JSON.parse(localStorage.getItem('ship-sim.missions') ?? '{}');
  } catch {
    return {};
  }
}
function saveBest(b) {
  try {
    localStorage.setItem('ship-sim.missions', JSON.stringify(b));
  } catch {
    /* private mode: no records kept */
  }
}
