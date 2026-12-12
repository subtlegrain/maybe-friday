import './style.css';
import { CalDate, WEEKDAYS_SHORT, WorkCalendar, addDays, formatShort, localToday, weekdayOf } from './core/dates';
import { HistoryEntry, Project, Task, biasRatios, findCycle, medianOf } from './core/model';
import { SimInput, SimResult, probByOffset } from './core/sim';
import { headline, plainSummary, relativeLabel } from './core/summary';
import { sampleProject } from './core/sample';
import { load, save, remove } from './core/storage';
import { SimRunner, SimError } from './runner';
import { GaltonChart, drawCdf } from './chart';

const KEY = 'maybe-friday:v1';
const RUNS = 10000;
const SEED = 20261212;

interface WhatIf {
  dropped: string[];
  hoursPerDay: number | null;
  workers: number | null;
}

const today: CalDate = localToday();
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

let project: Project = load<Project>(KEY) ?? sampleProject();
if (!project?.tasks || !project.settings || !project.history) project = sampleProject();
let whatIf: WhatIf = { dropped: [], hoursPerDay: null, workers: null };
let base: SimResult | null = null;
let alt: SimResult | null = null;
let error: string | null = null;
let hoverOff: number | null = null;
let rainNext = true;
let countUpPct = 0;

const runner = new SimRunner();
const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fmtH = (n: number) => (Math.round(n * 10) / 10).toString();
const uid = () => 't' + Math.random().toString(36).slice(2, 8);

const cal = () => new WorkCalendar(weekdayOf(today), project.settings.workingDays);
const dateAt = (off: number) => addDays(today, off);
const label = (off: number) => {
  const d = dateAt(off);
  return `${WEEKDAYS_SHORT[weekdayOf(d)]} ${d.d}`;
};

document.querySelector('#app')!.innerHTML = `
<header class="top">
  <div class="brand"><span class="logo" aria-hidden="true"><i></i><i></i><i></i><i></i></span>maybe<span>·</span>friday</div>
  <input id="pname" class="pname" aria-label="Project name" />
  <div class="top-actions">
    <button id="rain" class="ghost" title="Replay the simulation">Rain again</button>
    <button id="reset" class="ghost">Load sample</button>
    <button id="copy" class="primary">Copy for Slack</button>
  </div>
</header>
<main>
  <section class="hero">
    <p class="eyebrow" id="eyebrow">10,000 simulated futures</p>
    <h1 id="headline">Maybe…</h1>
    <p class="odds" id="odds"></p>
    <p class="bias-chip" id="biaschip"></p>
    <div id="err" class="err" role="alert" hidden></div>
  </section>
  <section class="grid">
    <div class="card chart-card">
      <div class="card-h"><h2>When it lands</h2><span class="legend"><i class="sw gold"></i>≤P50 <i class="sw orange"></i>≤P80 <i class="sw coral"></i>≤P95 <i class="sw mint line"></i>what-if</span></div>
      <canvas id="galton" aria-label="Histogram of simulated finish dates"></canvas>
      <div class="card-h sub"><h3>Chance of being done by…</h3></div>
      <canvas id="cdf" aria-label="Cumulative probability of finishing by each date"></canvas>
    </div>
    <div class="side">
      <div class="card">
        <div class="card-h"><h2>Risk ranking</h2><span class="hint">share of date uncertainty</span></div>
        <ol id="tornado" class="tornado"></ol>
      </div>
      <div class="card">
        <div class="card-h"><h2>What if…</h2><button id="wi-clear" class="link">clear</button></div>
        <div class="wi-row"><label for="wi-hpd">Focus hours / day</label><input type="range" id="wi-hpd" min="1" max="10" step="0.5" /><output id="wi-hpd-o"></output></div>
        <div class="wi-row"><label for="wi-ppl">People</label><input type="range" id="wi-ppl" min="1" max="6" step="1" /><output id="wi-ppl-o"></output></div>
        <p class="small muted">Drop a task:</p>
        <div id="wi-drops" class="chips"></div>
        <p id="wi-result" class="wi-result"></p>
      </div>
    </div>
  </section>
  <section class="card tasks-card">
    <div class="card-h"><h2>Remaining work</h2><span class="hint">hours: optimistic · likely · pessimistic</span></div>
    <div class="table-wrap"><table class="tasks">
      <thead><tr><th>#</th><th>Task</th><th>Best</th><th>Likely</th><th>Worst</th><th>After #</th><th></th></tr></thead>
      <tbody id="tbody"></tbody>
    </table></div>
    <button id="add" class="ghost add">+ Add task</button>
  </section>
  <section class="grid two">
    <div class="card">
      <div class="card-h"><h2>Capacity &amp; model</h2></div>
      <div class="form">
        <label>Focus hours / day<input type="number" id="hpd" min="0.5" max="24" step="0.5" /></label>
        <label>People<input type="number" id="ppl" min="1" max="20" step="1" /></label>
        <div class="field"><span>Working days</span><div id="wdays" class="days"></div></div>
        <div class="field"><span>Distribution</span><div class="seg" id="dist"><button data-d="pert">PERT</button><button data-d="triangular">Triangular</button></div></div>
      </div>
      <p class="small muted" id="today-note"></p>
    </div>
    <div class="card">
      <div class="card-h"><h2>Your track record</h2><label class="switch"><input type="checkbox" id="usebias" /><span></span>apply</label></div>
      <p class="bias-big" id="biasbig"></p>
      <canvas id="ratios" class="ratios" aria-label="Distribution of actual over estimate ratios"></canvas>
      <ul id="history" class="history"></ul>
      <form id="hform" class="hform">
        <input name="name" placeholder="Finished task" aria-label="Finished task name" required />
        <input name="est" type="number" step="0.5" min="0.1" placeholder="est h" aria-label="Estimated hours" required />
        <input name="act" type="number" step="0.5" min="0.1" placeholder="actual h" aria-label="Actual hours" required />
        <button class="ghost">Log</button>
      </form>
    </div>
  </section>
  <footer class="foot">Monte Carlo · ${RUNS.toLocaleString('en-US')} runs · <span id="mode"></span> · everything stays in your browser</footer>
</main>
<div id="tip" class="tip" hidden></div>
<div id="toast" class="toast" hidden></div>
<dialog id="dlg" class="dlg"></dialog>
`;

const galton = new GaltonChart($<HTMLCanvasElement>('#galton'), reducedMotion);
const tip = $('#tip');

function persist() {
  save(KEY, project);
}

function simInput(p: Project, wi: WhatIf | null): SimInput {
  const settings = { ...p.settings };
  let tasks = p.tasks;
  if (wi) {
    if (wi.hoursPerDay != null) settings.hoursPerDay = wi.hoursPerDay;
    if (wi.workers != null) settings.workers = wi.workers;
    tasks = tasks.filter((t) => !wi.dropped.includes(t.id));
  }
  return { tasks, settings, history: p.history, runs: RUNS, seed: SEED, todayWeekday: weekdayOf(today) };
}

const whatIfActive = () =>
  whatIf.dropped.length > 0 ||
  (whatIf.hoursPerDay != null && whatIf.hoursPerDay !== project.settings.hoursPerDay) ||
  (whatIf.workers != null && whatIf.workers !== project.settings.workers);

let simToken = 0;
let simTimer = 0;
function scheduleSim(delay = 120) {
  clearTimeout(simTimer);
  simTimer = window.setTimeout(runSims, delay);
}

async function runSims() {
  const token = ++simToken;
  const cyc = findCycle(project.tasks.filter((t) => !t.done));
  if (cyc) {
    error = `Dependency loop: ${cyc.join(' → ')}. Break it to update the forecast.`;
    renderError();
    return;
  }
  try {
    const [b, a] = await Promise.all([
      runner.run(simInput(project, null)),
      whatIfActive() ? runner.run(simInput(project, whatIf)) : Promise.resolve(null),
    ]);
    if (token !== simToken) return;
    error = null;
    base = b;
    alt = a;
    renderResults();
  } catch (e) {
    if (token !== simToken) return;
    error = e instanceof SimError && e.cycle ? `Dependency loop: ${e.cycle.join(' → ')}` : (e as Error).message;
  }
  renderError();
}

function renderError() {
  const el = $('#err');
  el.hidden = !error;
  el.textContent = error ?? '';
}

function pctBy(res: SimResult, off: number) {
  return Math.round(probByOffset(res, off) * 100);
}

let countRaf = 0;
function renderHeadline(progress: number) {
  if (!base) return;
  const h = headline(base, today);
  countUpPct = Math.round(h.pct * progress);
  $('#headline').innerHTML = `Maybe ${esc(h.weekday)}<span class="colon">:</span> <em>${countUpPct}%</em>`;
  ($('#headline') as HTMLElement).dataset.final = `Maybe ${h.weekday}: ${h.pct}%`;
}

function renderResults() {
  if (!base) return;
  const b = base;
  const rain = rainNext;
  rainNext = false;
  const c = cal();
  galton.onProgress = (p) => {
    cancelAnimationFrame(countRaf);
    countRaf = requestAnimationFrame(() => renderHeadline(p));
  };
  galton.set({ base: b, whatIf: alt, isWorking: (o) => c.isWorking(o), label }, rain);
  if (!rain || reducedMotion) renderHeadline(1);

  const h = headline(b, today);
  $('#eyebrow').textContent = `${b.runs.toLocaleString('en-US')} simulated futures · ${relativeLabel(h.offset)}`;
  $('#odds').innerHTML = [
    [b.p50, 'gold'],
    [b.p80, 'orange'],
    [b.p95, 'coral'],
  ]
    .map(([o, cl]) => `<span class="${cl}"><b>${pctBy(b, o as number)}%</b> by ${esc(formatShort(dateAt(o as number)))}</span>`)
    .join('<i>·</i>');
  $('#biaschip').innerHTML = b.biasCount
    ? `Calibrated to your history: you run <b>${b.biasMedian.toFixed(2)}×</b> over your estimates`
    : project.settings.useBias
      ? 'Log a few finished tasks to calibrate for your estimation bias'
      : 'Bias correction is off: these are your raw estimates';

  // tornado
  const maxShare = Math.max(0.01, ...b.risks.map((r) => r.share));
  $('#tornado').innerHTML = b.risks
    .slice(0, 7)
    .map(
      (r) => `<li><span class="tn">${esc(r.name)}</span><span class="tb"><i style="width:${(r.share / maxShare) * 100}%"></i></span><span class="tv">${Math.round(r.share * 100)}%</span><span class="tr">${fmtH(r.p10)}–${fmtH(r.p90)}h</span></li>`,
    )
    .join('') || '<li class="muted">No remaining tasks.</li>';

  // what-if result
  const wr = $('#wi-result');
  if (alt) {
    const delta = alt.p50 - b.p50;
    const days = c ? countWorking(Math.min(b.p50, alt.p50), Math.max(b.p50, alt.p50)) : 0;
    const dir = delta < 0 ? 'earlier' : 'later';
    wr.innerHTML = `<b>P50 ${esc(formatShort(dateAt(alt.p50)))}</b> · ${delta === 0 ? 'same day' : `${days} working day${days === 1 ? '' : 's'} ${dir}`}<br><span class="muted">${pctBy(alt, b.p50)}% chance by ${esc(formatShort(dateAt(b.p50)))} (vs ${pctBy(b, b.p50)}%)</span>`;
  } else wr.innerHTML = '<span class="muted">Change capacity or drop a task to overlay a second forecast.</span>';

  drawCdfNow();
  ($('#mode') as HTMLElement).textContent = runner.mode === 'worker' ? 'Web Worker' : 'main thread';
  exposeApp();
  if (!(window as unknown as { __ready?: boolean }).__ready) (window as unknown as { __ready?: boolean }).__ready = true;
}

function countWorking(a: number, b: number) {
  const c = cal();
  let n = 0;
  for (let o = a + 1; o <= b; o++) if (c.isWorking(o)) n++;
  return n;
}

let cdfApi: { offsetAt: (px: number) => number | null } | null = null;
function drawCdfNow() {
  if (!base) return;
  const c = cal();
  cdfApi = drawCdf($<HTMLCanvasElement>('#cdf'), base, alt, (o) => c.isWorking(o), label, hoverOff);
}

function showTip(x: number, y: number, off: number) {
  if (!base) return;
  hoverOff = off;
  const runsOn = base.histogram[off - base.minOffset] ?? 0;
  let html = `<b>${esc(formatShort(dateAt(off)))}</b><br>${pctBy(base, off)}% done by this day<br><span class="muted">${((runsOn / base.runs) * 100).toFixed(1)}% of futures finish this day</span>`;
  if (alt) html += `<br><span class="mint">what-if: ${pctBy(alt, off)}%</span>`;
  tip.innerHTML = html;
  tip.hidden = false;
  const tw = tip.offsetWidth;
  tip.style.left = `${Math.min(window.innerWidth - tw - 8, x + 14)}px`;
  tip.style.top = `${y + 14}px`;
  drawCdfNow();
}
function hideTip() {
  hoverOff = null;
  tip.hidden = true;
  drawCdfNow();
}
galton.onHover = (i) => (i ? showTip(i.x, i.y, i.off) : hideTip());
const cdfCanvas = $<HTMLCanvasElement>('#cdf');
cdfCanvas.addEventListener('pointermove', (e) => {
  const r = cdfCanvas.getBoundingClientRect();
  const off = cdfApi?.offsetAt(e.clientX - r.left);
  if (off != null) showTip(e.clientX, e.clientY, off);
});
cdfCanvas.addEventListener('pointerleave', hideTip);
new ResizeObserver(() => drawCdfNow()).observe(cdfCanvas);

// ---------- Tasks table ----------
function renderTasks() {
  const tasks = project.tasks;
  const num = new Map(tasks.map((t, i) => [t.id, i + 1]));
  $('#tbody').innerHTML = tasks
    .map((t, i) => {
      const deps = t.deps.map((d) => num.get(d)).filter(Boolean).join(', ');
      return `<tr data-id="${t.id}">
        <td class="n">${i + 1}</td>
        <td><input class="tname" data-f="name" value="${esc(t.name)}" aria-label="Task name" /></td>
        <td><input type="number" min="0" step="0.5" data-f="o" value="${t.o}" aria-label="Optimistic hours" /></td>
        <td><input type="number" min="0" step="0.5" data-f="m" value="${t.m}" aria-label="Likely hours" /></td>
        <td><input type="number" min="0" step="0.5" data-f="p" value="${t.p}" aria-label="Pessimistic hours" /></td>
        <td><input class="deps" data-f="deps" value="${deps}" placeholder="–" aria-label="Depends on task numbers" /></td>
        <td class="acts"><button class="done" data-act="done" title="Mark done and log actual hours">Done</button><button class="x" data-act="del" title="Delete task" aria-label="Delete task">×</button></td>
      </tr>`;
    })
    .join('');
  renderWhatIfChips();
}

function onTaskInput(e: Event) {
  const el = e.target as HTMLInputElement;
  const tr = el.closest('tr');
  if (!tr || !el.dataset.f) return;
  const t = project.tasks.find((x) => x.id === tr.dataset.id);
  if (!t) return;
  const f = el.dataset.f;
  if (f === 'name') t.name = el.value;
  else if (f === 'deps') {
    const ids = el.value
      .split(/[\s,;]+/)
      .map((s) => parseInt(s, 10))
      .filter((n) => n >= 1 && n <= project.tasks.length)
      .map((n) => project.tasks[n - 1].id);
    t.deps = [...new Set(ids)];
  } else {
    const v = parseFloat(el.value);
    (t as unknown as Record<string, number>)[f] = Number.isFinite(v) && v >= 0 ? v : 0;
  }
  persist();
  if (f === 'name') renderWhatIfChips();
  scheduleSim();
}
$('#tbody').addEventListener('input', onTaskInput);
$('#tbody').addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button');
  const tr = btn?.closest('tr');
  if (!btn || !tr) return;
  const t = project.tasks.find((x) => x.id === tr.dataset.id);
  if (!t) return;
  if (btn.dataset.act === 'del') {
    removeTask(t.id);
    toast(`Removed “${t.name}”`);
  } else if (btn.dataset.act === 'done') openDoneDialog(t);
});

function removeTask(id: string) {
  project.tasks = project.tasks.filter((x) => x.id !== id);
  for (const x of project.tasks) x.deps = x.deps.filter((d) => d !== id);
  whatIf.dropped = whatIf.dropped.filter((d) => d !== id);
  persist();
  renderTasks();
  scheduleSim(0);
}

$('#add').addEventListener('click', () => {
  const last = project.tasks[project.tasks.length - 1];
  project.tasks.push({ id: uid(), name: 'New task', o: 1, m: 2, p: 4, deps: last ? [last.id] : [] });
  persist();
  renderTasks();
  scheduleSim(0);
  const inputs = document.querySelectorAll<HTMLInputElement>('#tbody .tname');
  inputs[inputs.length - 1]?.select();
});

// ---------- Dialogs & toast ----------
const dlg = $<HTMLDialogElement>('#dlg');
function openDialog(html: string, onSubmit?: (f: HTMLFormElement) => void) {
  dlg.innerHTML = html;
  const form = dlg.querySelector('form');
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    onSubmit?.(form);
    closeDialog();
  });
  dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeDialog));
  try {
    dlg.showModal();
  } catch {
    dlg.setAttribute('open', '');
  }
  (dlg.querySelector('input,textarea,button') as HTMLElement | null)?.focus();
}
function closeDialog() {
  try {
    dlg.close();
  } catch {
    dlg.removeAttribute('open');
  }
}

function openDoneDialog(t: Task) {
  openDialog(
    `<form><h3>Finished “${esc(t.name)}”?</h3>
      <p class="muted">You estimated <b>${fmtH(t.m)}h</b> (likely). How long did it actually take? This teaches the forecast how you estimate.</p>
      <label>Actual hours<input name="act" type="number" step="0.25" min="0.1" value="${t.m}" required /></label>
      <div class="dlg-actions"><button type="button" class="ghost" data-close>Cancel</button><button class="primary">Log &amp; complete</button></div></form>`,
    (f) => {
      const act = parseFloat((f.elements.namedItem('act') as HTMLInputElement).value);
      if (!(act > 0)) return;
      project.history.push({ name: t.name, estimate: t.m, actual: act });
      removeTask(t.id);
      renderHistory();
      toast(`Logged ${fmtH(act)}h vs ${fmtH(t.m)}h estimate (${(act / t.m).toFixed(2)}×)`);
    },
  );
}

let toastTimer = 0;
function toast(msg: string) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 2600);
}

// ---------- Settings ----------
function renderSettings() {
  const s = project.settings;
  ($('#pname') as HTMLInputElement).value = project.name;
  ($('#hpd') as HTMLInputElement).value = String(s.hoursPerDay);
  ($('#ppl') as HTMLInputElement).value = String(s.workers);
  ($('#usebias') as HTMLInputElement).checked = s.useBias;
  $('#wdays').innerHTML = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
    .map((d, i) => `<button data-i="${i}" class="${s.workingDays[i] ? 'on' : ''}" aria-pressed="${s.workingDays[i]}" title="${WEEKDAYS_SHORT[i]}">${d}</button>`)
    .join('');
  document.querySelectorAll<HTMLButtonElement>('#dist button').forEach((b) => b.classList.toggle('on', b.dataset.d === s.dist));
  $('#today-note').textContent = `Forecast starts today, ${formatShort(today)}${s.workingDays[weekdayOf(today)] ? '' : ' (not a working day)'}. Dates step over non-working days.`;
  renderWhatIfControls();
}

$('#pname').addEventListener('input', (e) => {
  project.name = (e.target as HTMLInputElement).value;
  persist();
});
$('#hpd').addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  if (v > 0) {
    project.settings.hoursPerDay = Math.min(24, v);
    persist();
    renderWhatIfControls();
    scheduleSim();
  }
});
$('#ppl').addEventListener('input', (e) => {
  const v = parseInt((e.target as HTMLInputElement).value, 10);
  if (v >= 1) {
    project.settings.workers = Math.min(20, v);
    persist();
    renderWhatIfControls();
    scheduleSim();
  }
});
$('#wdays').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  const i = Number(b.dataset.i);
  const next = [...project.settings.workingDays];
  next[i] = !next[i];
  if (!next.some(Boolean)) return toast('Keep at least one working day');
  project.settings.workingDays = next;
  persist();
  renderSettings();
  scheduleSim(0);
});
$('#dist').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b?.dataset.d) return;
  project.settings.dist = b.dataset.d as 'pert' | 'triangular';
  persist();
  renderSettings();
  scheduleSim(0);
});
$('#usebias').addEventListener('change', (e) => {
  project.settings.useBias = (e.target as HTMLInputElement).checked;
  persist();
  renderHistory();
  scheduleSim(0);
});

// ---------- What-if ----------
function renderWhatIfControls() {
  const s = project.settings;
  const hpd = whatIf.hoursPerDay ?? s.hoursPerDay;
  const ppl = whatIf.workers ?? s.workers;
  const r1 = $('#wi-hpd') as HTMLInputElement;
  const r2 = $('#wi-ppl') as HTMLInputElement;
  r1.max = String(Math.max(10, s.hoursPerDay));
  r2.max = String(Math.max(6, s.workers));
  r1.value = String(hpd);
  r2.value = String(ppl);
  $('#wi-hpd-o').textContent = `${hpd}h`;
  $('#wi-ppl-o').textContent = String(ppl);
}
function renderWhatIfChips() {
  $('#wi-drops').innerHTML = project.tasks
    .map((t) => `<button data-id="${t.id}" class="${whatIf.dropped.includes(t.id) ? 'on' : ''}" aria-pressed="${whatIf.dropped.includes(t.id)}">${esc(t.name)}</button>`)
    .join('');
}
$('#wi-hpd').addEventListener('input', (e) => {
  whatIf.hoursPerDay = parseFloat((e.target as HTMLInputElement).value);
  renderWhatIfControls();
  scheduleSim(60);
});
$('#wi-ppl').addEventListener('input', (e) => {
  whatIf.workers = parseInt((e.target as HTMLInputElement).value, 10);
  renderWhatIfControls();
  scheduleSim(60);
});
$('#wi-drops').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b?.dataset.id) return;
  const id = b.dataset.id;
  whatIf.dropped = whatIf.dropped.includes(id) ? whatIf.dropped.filter((d) => d !== id) : [...whatIf.dropped, id];
  renderWhatIfChips();
  scheduleSim(0);
});
$('#wi-clear').addEventListener('click', () => {
  whatIf = { dropped: [], hoursPerDay: null, workers: null };
  renderWhatIfControls();
  renderWhatIfChips();
  scheduleSim(0);
});

// ---------- History ----------
function renderHistory() {
  const ratios = biasRatios(project.history);
  const med = medianOf(ratios);
  const on = project.settings.useBias;
  $('#biasbig').innerHTML = ratios.length
    ? `You run <b>${med.toFixed(2)}×</b> ${med >= 1 ? 'over' : 'under'} <span class="muted">· median of ${ratios.length} finished task${ratios.length === 1 ? '' : 's'}${on ? '' : ' · not applied'}</span>`
    : '<span class="muted">No history yet. Mark tasks done to learn your bias.</span>';
  $('#history').innerHTML = project.history
    .map((h, i) => ({ h, i }))
    .reverse()
    .slice(0, 8)
    .map(({ h, i }) => {
      const r = h.actual / h.estimate;
      return `<li><span class="hn">${esc(h.name)}</span><span class="hv">${fmtH(h.estimate)}→${fmtH(h.actual)}h</span><span class="hr ${r > 1.25 ? 'hot' : r < 0.95 ? 'cool' : ''}">${r.toFixed(2)}×</span><button data-i="${i}" class="x" aria-label="Remove history entry">×</button></li>`;
    })
    .join('');
  drawRatios(ratios, med);
}
$('#history').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  project.history.splice(Number(b.dataset.i), 1);
  persist();
  renderHistory();
  scheduleSim(0);
});
$('#hform').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target as HTMLFormElement;
  const g = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value;
  const entry: HistoryEntry = { name: g('name').trim() || 'Task', estimate: parseFloat(g('est')), actual: parseFloat(g('act')) };
  if (!(entry.estimate > 0 && entry.actual > 0)) return;
  project.history.push(entry);
  f.reset();
  persist();
  renderHistory();
  scheduleSim(0);
});

function drawRatios(ratios: number[], med: number) {
  const cv = $<HTMLCanvasElement>('#ratios');
  const r = cv.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(160, r.width), h = Math.max(40, r.height);
  cv.width = w * dpr;
  cv.height = h * dpr;
  const ctx = cv.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const lo = 0.5, hi = Math.max(2.5, ...ratios.map((x) => x + 0.1));
  const X = (v: number) => 8 + ((Math.min(hi, v) - lo) / (hi - lo)) * (w - 16);
  ctx.fillStyle = 'rgba(244,236,220,0.15)';
  ctx.fillRect(8, h / 2, w - 16, 1);
  ctx.fillStyle = 'rgba(244,236,220,0.5)';
  ctx.fillRect(X(1), h / 2 - 9, 1, 18);
  ctx.font = '10px ui-sans-serif, system-ui, sans-serif';
  ctx.fillText('on time', X(1) + 4, h - 3);
  const counts = new Map<number, number>();
  for (const v of ratios) {
    const k = Math.round(X(v) / 7);
    const c = counts.get(k) ?? 0;
    counts.set(k, c + 1);
    ctx.fillStyle = v > 1.25 ? '#ff8a4c' : v < 0.95 ? '#6fe3c1' : '#ffb547';
    ctx.beginPath();
    ctx.arc(X(v), h / 2 - 5 - c * 7 + 9, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
  if (ratios.length) {
    ctx.fillStyle = '#ffb547';
    ctx.fillRect(X(med) - 1, 2, 2, h - 6);
    ctx.fillText(`median ${med.toFixed(2)}×`, Math.min(w - 70, X(med) + 5), 10);
  }
}
new ResizeObserver(() => renderHistory()).observe($('#ratios'));

// ---------- Header actions ----------
$('#copy').addEventListener('click', async () => {
  if (!base) return;
  const text = plainSummary(project.name, base, today, { dist: project.settings.dist, tasks: project.tasks.length });
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    ok = false;
  }
  if (ok) toast('Summary copied. Paste it into Slack.');
  else
    openDialog(
      `<form><h3>Copy this summary</h3><textarea readonly rows="8">${esc(text)}</textarea><div class="dlg-actions"><button class="primary">Done</button></div></form>`,
    );
  if (!ok) (dlg.querySelector('textarea') as HTMLTextAreaElement)?.select();
});
$('#reset').addEventListener('click', () => {
  openDialog(
    `<form><h3>Load the sample project?</h3><p class="muted">This replaces your tasks and history with the bundled example.</p><div class="dlg-actions"><button type="button" class="ghost" data-close>Cancel</button><button class="primary">Load sample</button></div></form>`,
    () => {
      remove(KEY);
      project = sampleProject();
      whatIf = { dropped: [], hoursPerDay: null, workers: null };
      persist();
      renderAll();
      rainNext = true;
      scheduleSim(0);
    },
  );
});
$('#rain').addEventListener('click', () => {
  rainNext = true;
  renderResults();
});

function renderAll() {
  renderSettings();
  renderTasks();
  renderHistory();
}

function exposeApp() {
  (window as unknown as { __app: unknown }).__app = {
    project,
    today,
    whatIf,
    base,
    whatIfResult: alt,
    headline: base ? headline(base, today) : null,
    summary: base ? plainSummary(project.name, base, today, { dist: project.settings.dist, tasks: project.tasks.length }) : '',
    mode: runner.mode,
    error,
    get raining() {
      return galton.raining;
    },
  };
}

renderAll();
renderHeadline(0);
runSims();
