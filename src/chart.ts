import { SimResult } from './core/sim';

export const C = {
  bg: '#15111c',
  ink: '#f4ecdc',
  dim: 'rgba(244,236,220,0.45)',
  faint: 'rgba(244,236,220,0.08)',
  gold: '#ffb547',
  orange: '#ff8a4c',
  coral: '#ff5f6d',
  plum: '#7b5ea7',
  mint: '#6fe3c1',
};

export interface ChartModel {
  base: SimResult;
  whatIf: SimResult | null;
  isWorking: (off: number) => boolean;
  label: (off: number) => string; // e.g. "Fri 18"
}

interface Particle {
  bin: number; // index into bins
  t0: number;
  dur: number;
  path: number[]; // x at each peg row (fractions resolved at draw time)
  landed: boolean;
}

const PEG_ROWS = 9;

/** The Galton-board histogram: particles rain through pegs into date bins. */
export class GaltonChart {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private model: ChartModel | null = null;
  private bins: number[] = []; // offsets
  private shown = new Map<number, number>(); // offset -> displayed height fraction 0..1
  private particles: Particle[] = [];
  private perBin = new Map<number, number>();
  private animStart = 0;
  private landedCount = 0;
  private markerX = new Map<string, number>();
  private markerAlpha = 0;
  private raf = 0;
  private hoverX: number | null = null;
  raining = false;
  onProgress: ((p: number) => void) | null = null;
  onHover: ((info: { x: number; y: number; off: number } | null) => void) | null = null;

  constructor(private canvas: HTMLCanvasElement, private reducedMotion: boolean) {
    this.ctx = canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    canvas.addEventListener('pointermove', (e) => {
      const r = canvas.getBoundingClientRect();
      this.hoverX = e.clientX - r.left;
      const off = this.offsetAt(this.hoverX);
      this.onHover?.(off == null ? null : { x: e.clientX, y: e.clientY, off });
      this.kick();
    });
    canvas.addEventListener('pointerleave', () => {
      this.hoverX = null;
      this.onHover?.(null);
      this.kick();
    });
  }

  private resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.max(200, r.width);
    this.h = Math.max(200, r.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.kick();
  }

  private get layout() {
    const padL = 18, padR = 18;
    const pegTop = 14;
    const pegH = Math.round(this.h * 0.34);
    const plotTop = pegTop + pegH + 26;
    const plotBottom = this.h - 30;
    return { padL, padR, pegTop, pegH, plotTop, plotBottom, plotW: this.w - padL - padR };
  }

  private binX(i: number) {
    const L = this.layout;
    const bw = L.plotW / Math.max(1, this.bins.length);
    return { x: L.padL + i * bw, bw };
  }

  private offsetAt(px: number): number | null {
    if (!this.bins.length) return null;
    const L = this.layout;
    const i = Math.floor(((px - L.padL) / L.plotW) * this.bins.length);
    return i >= 0 && i < this.bins.length ? this.bins[i] : null;
  }

  private computeBins(m: ChartModel) {
    let lo = m.base.minOffset, hi = m.base.maxOffset;
    if (m.whatIf) {
      lo = Math.min(lo, m.whatIf.minOffset);
      hi = Math.max(hi, m.whatIf.maxOffset);
    }
    const bins: number[] = [];
    for (let o = lo; o <= hi; o++) if (m.isWorking(o)) bins.push(o);
    if (bins.length < 6) {
      // pad so a single-date forecast still reads as a chart
      let o = hi;
      while (bins.length < 6) {
        o++;
        if (m.isWorking(o)) bins.push(o);
      }
    }
    this.bins = bins;
  }

  private count(res: SimResult, off: number) {
    const i = off - res.minOffset;
    return i >= 0 && i < res.histogram.length ? res.histogram[i] : 0;
  }

  private scaleMax(m: ChartModel) {
    let mx = 1;
    for (const o of this.bins) {
      mx = Math.max(mx, this.count(m.base, o));
      if (m.whatIf) mx = Math.max(mx, this.count(m.whatIf, o));
    }
    return mx;
  }

  /** Update data. `rain` replays the Galton animation from empty. */
  set(m: ChartModel, rain: boolean) {
    this.model = m;
    this.computeBins(m);
    if (rain && !this.reducedMotion) this.startRain(m);
    else if (!this.raining && this.reducedMotion) {
      const mx = this.scaleMax(m);
      for (const o of this.bins) this.shown.set(o, this.count(m.base, o) / mx);
      this.markerAlpha = 1;
      this.markerX.clear();
      this.onProgress?.(1);
    } else if (!this.raining) this.onProgress?.(1);
    this.kick();
  }

  private startRain(m: ChartModel) {
    const runs = m.base.runs;
    const n = Math.min(runs, 2200);
    const step = runs / n;
    this.shown.clear();
    this.perBin.clear();
    this.particles = [];
    this.markerX.clear();
    this.markerAlpha = 0;
    const binIndex = new Map(this.bins.map((o, i) => [o, i]));
    let seed = 12345;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const spread = 2100;
    for (let k = 0; k < n; k++) {
      const off = m.base.offsets[Math.floor(k * step)];
      const bin = binIndex.get(off);
      if (bin === undefined) continue;
      this.perBin.set(off, (this.perBin.get(off) ?? 0) + 1);
      const path: number[] = [];
      let dev = 0;
      for (let r = 0; r <= PEG_ROWS; r++) {
        dev += rnd() < 0.5 ? -1 : 1;
        path.push(dev);
      }
      // ease-out spawn: a burst, then a trickle
      const t0 = spread * Math.pow(k / n, 1.6);
      this.particles.push({ bin, t0, dur: 1000 + rnd() * 250, path, landed: false });
    }
    this.landedCount = 0;
    this.animStart = performance.now();
    this.raining = true;
  }

  kick() {
    if (!this.raf) this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private frame(now: number) {
    this.raf = 0;
    const busy = this.draw(now);
    if (busy) this.kick();
  }

  private draw(now: number): boolean {
    const ctx = this.ctx;
    const { w, h } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const m = this.model;
    if (!m) return false;
    const L = this.layout;
    const n = this.bins.length;
    const mx = this.scaleMax(m);
    const plotH = L.plotBottom - L.plotTop;
    const cx = w / 2;
    const pegS = Math.min(18, (L.plotW / 2) / (PEG_ROWS + 1));
    let busy = false;

    // Pegs
    for (let r = 0; r < PEG_ROWS; r++) {
      const y = L.pegTop + 18 + (r / (PEG_ROWS - 1)) * (L.pegH - 30);
      for (let c = 0; c <= r; c++) {
        const x = cx + (c - r / 2) * pegS * 2;
        ctx.fillStyle = 'rgba(244,236,220,0.16)';
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // funnel
    ctx.strokeStyle = 'rgba(244,236,220,0.18)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - 26, L.pegTop - 6);
    ctx.lineTo(cx - 5, L.pegTop + 8);
    ctx.moveTo(cx + 26, L.pegTop - 6);
    ctx.lineTo(cx + 5, L.pegTop + 8);
    ctx.stroke();

    // baseline + grid
    ctx.fillStyle = C.faint;
    for (let g = 1; g <= 3; g++) ctx.fillRect(L.padL, L.plotBottom - (plotH * g) / 4, L.plotW, 1);
    ctx.fillStyle = 'rgba(244,236,220,0.25)';
    ctx.fillRect(L.padL, L.plotBottom, L.plotW, 1);

    const zoneColor = (off: number) =>
      off <= m.base.p50 ? C.gold : off <= m.base.p80 ? C.orange : off <= m.base.p95 ? C.coral : C.plum;

    // Bars (tween towards target unless raining)
    const hoverOff = this.hoverX != null ? this.offsetAt(this.hoverX) : null;
    for (let i = 0; i < n; i++) {
      const off = this.bins[i];
      const target = this.count(m.base, off) / mx;
      let cur = this.shown.get(off) ?? 0;
      if (!this.raining) {
        const next = this.reducedMotion ? target : cur + (target - cur) * 0.18;
        cur = Math.abs(next - target) < 0.001 ? target : next;
        if (cur !== target) busy = true;
        this.shown.set(off, cur);
      }
      const { x, bw } = this.binX(i);
      const bh = cur * plotH;
      const gap = Math.min(4, bw * 0.18);
      const col = zoneColor(off);
      const g = ctx.createLinearGradient(0, L.plotBottom - bh, 0, L.plotBottom);
      g.addColorStop(0, col);
      g.addColorStop(1, col + '55');
      ctx.fillStyle = g;
      ctx.globalAlpha = hoverOff == null || hoverOff === off ? 1 : 0.55;
      roundTop(ctx, x + gap / 2, L.plotBottom - bh, bw - gap, bh, Math.min(4, (bw - gap) / 2));
      ctx.globalAlpha = 1;
    }

    // What-if overlay as an outlined step
    if (m.whatIf) {
      ctx.save();
      ctx.strokeStyle = C.mint;
      ctx.fillStyle = 'rgba(111,227,193,0.10)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(L.padL, L.plotBottom);
      for (let i = 0; i < n; i++) {
        const { x, bw } = this.binX(i);
        const y = L.plotBottom - (this.count(m.whatIf, this.bins[i]) / mx) * plotH;
        ctx.lineTo(x, y);
        ctx.lineTo(x + bw, y);
      }
      ctx.lineTo(L.padL + L.plotW, L.plotBottom);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Particles
    if (this.raining) {
      const t = now - this.animStart;
      let active = 0;
      ctx.fillStyle = C.gold;
      for (const p of this.particles) {
        if (p.landed) continue;
        const lt = t - p.t0;
        if (lt < 0) {
          active++;
          continue;
        }
        const off = this.bins[p.bin];
        const { x: bx, bw } = this.binX(p.bin);
        const tx = bx + bw / 2;
        const u = Math.min(1, lt / p.dur);
        const pegFrac = 0.62;
        let x: number, y: number;
        if (u < pegFrac) {
          const v = u / pegFrac;
          const rf = v * PEG_ROWS;
          const r = Math.floor(rf);
          const f = rf - r;
          const k = (rr: number) => {
            const prog = rr / PEG_ROWS;
            const toward = cx + (tx - cx) * Math.pow(prog, 1.7);
            return toward + p.path[Math.min(rr, PEG_ROWS)] * pegS * 0.5 * (1 - prog);
          };
          x = k(r) + (k(Math.min(PEG_ROWS, r + 1)) - k(r)) * f;
          y = L.pegTop + 6 + v * v * (L.pegH - 6) - Math.sin(f * Math.PI) * 3;
        } else {
          const v = (u - pegFrac) / (1 - pegFrac);
          const stackTop = L.plotBottom - (this.shown.get(off) ?? 0) * plotH;
          x = tx + (1 - v) * (p.path[PEG_ROWS] * pegS * 0.1);
          y = L.pegTop + L.pegH + (stackTop - L.pegTop - L.pegH) * v * v;
        }
        if (u >= 1) {
          p.landed = true;
          this.landedCount++;
          const add = this.count(m.base, off) / mx / (this.perBin.get(off) || 1);
          this.shown.set(off, (this.shown.get(off) ?? 0) + add);
          continue;
        }
        active++;
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = zoneColor(off);
        ctx.beginPath();
        ctx.arc(x, y, 1.9, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      const prog = this.particles.length ? this.landedCount / this.particles.length : 1;
      this.onProgress?.(prog);
      if (active === 0) {
        this.raining = false;
        for (const o of this.bins) this.shown.set(o, this.count(m.base, o) / mx);
        this.onProgress?.(1);
      }
      busy = true;
    }

    // Markers settle in after most particles land
    const prog = this.raining ? this.landedCount / Math.max(1, this.particles.length) : 1;
    const wantAlpha = prog > 0.7 ? 1 : 0;
    this.markerAlpha += (wantAlpha - this.markerAlpha) * (this.reducedMotion ? 1 : 0.1);
    if (Math.abs(wantAlpha - this.markerAlpha) > 0.01) busy = true;
    const markers: [string, number, string, boolean][] = [
      ['P50', m.base.p50, C.gold, false],
      ['P80', m.base.p80, C.orange, false],
      ['P95', m.base.p95, C.coral, false],
    ];
    if (m.whatIf) markers.push(['what-if P50', m.whatIf.p50, C.mint, true]);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, this.markerAlpha));
    ctx.font = '600 11px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
    let lastLabelRight = -Infinity;
    let row = 0;
    for (const [name, off, col, dashed] of markers) {
      const i = this.bins.indexOf(off);
      if (i < 0) continue;
      const { x, bw } = this.binX(i);
      const target = x + bw / 2;
      const key = name;
      let cur = this.markerX.get(key);
      if (cur === undefined) cur = this.raining ? L.padL : target;
      if (prog > 0.7) cur += (target - cur) * (this.reducedMotion ? 1 : 0.12);
      if (Math.abs(cur - target) < 0.3) cur = target;
      else busy = true;
      this.markerX.set(key, cur);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.setLineDash(dashed ? [4, 4] : []);
      ctx.beginPath();
      ctx.moveTo(cur, L.plotTop - 4);
      ctx.lineTo(cur, L.plotBottom);
      ctx.stroke();
      ctx.setLineDash([]);
      const text = `${name} · ${m.label(off)}`;
      const tw = ctx.measureText(text).width + 12;
      let lx = Math.min(Math.max(cur - tw / 2, 2), w - tw - 2);
      row = lx < lastLabelRight + 4 ? row + 1 : 0;
      const ly = L.plotTop - 20 + row * 20;
      ctx.fillStyle = 'rgba(21,17,28,0.92)';
      roundRect(ctx, lx, ly, tw, 17, 8.5);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.fillText(text, lx + 6, ly + 12.5);
      lastLabelRight = lx + tw;
    }
    ctx.restore();

    // x labels (thin out when crowded)
    ctx.fillStyle = C.dim;
    ctx.font = '11px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(L.plotW / 52))));
    for (let i = 0; i < n; i += every) {
      const { x, bw } = this.binX(i);
      ctx.fillText(m.label(this.bins[i]), x + bw / 2, L.plotBottom + 17);
    }
    ctx.textAlign = 'left';
    return busy;
  }
}

function roundTop(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  if (h <= 0 || w <= 0) return;
  r = Math.min(r, h);
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
  ctx.fill();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fill();
}

/** Cumulative probability curve with base and what-if series. */
export function drawCdf(
  canvas: HTMLCanvasElement,
  base: SimResult,
  whatIf: SimResult | null,
  isWorking: (o: number) => boolean,
  label: (o: number) => string,
  hoverOff: number | null,
): { offsetAt: (px: number) => number | null } {
  const r = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(200, r.width), h = Math.max(120, r.height);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const padL = 38, padR = 14, padT = 12, padB = 24;
  let lo = base.minOffset, hi = base.maxOffset;
  if (whatIf) {
    lo = Math.min(lo, whatIf.minOffset);
    hi = Math.max(hi, whatIf.maxOffset);
  }
  const offs: number[] = [];
  for (let o = lo; o <= hi; o++) if (isWorking(o)) offs.push(o);
  while (offs.length < 4) offs.push(offs[offs.length - 1] + 1);
  const pw = w - padL - padR, ph = h - padT - padB;
  const X = (i: number) => padL + (offs.length === 1 ? pw / 2 : (i / (offs.length - 1)) * pw);
  const Y = (p: number) => padT + (1 - p) * ph;
  ctx.font = '10.5px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
  for (const [p, col] of [[0.5, C.gold], [0.8, C.orange], [0.95, C.coral]] as [number, string][]) {
    ctx.fillStyle = col + '33';
    ctx.fillRect(padL, Y(p), pw, 1);
    ctx.fillStyle = col;
    ctx.fillText(`${Math.round(p * 100)}%`, 4, Y(p) + 3.5);
  }
  ctx.fillStyle = C.dim;
  ctx.fillText('0%', 4, Y(0) + 3.5);
  const cum = (res: SimResult) => {
    const out: number[] = [];
    let c = 0;
    let j = 0;
    for (const o of offs) {
      while (res.minOffset + j <= o && j < res.histogram.length) c += res.histogram[j++];
      out.push(c / res.runs);
    }
    return out;
  };
  const series: [number[], string][] = [[cum(base), C.gold]];
  if (whatIf) series.push([cum(whatIf), C.mint]);
  for (const [vals, col] of series) {
    ctx.strokeStyle = col;
    ctx.lineWidth = 2.25;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    vals.forEach((v, i) => (i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v))));
    ctx.stroke();
    if (col === C.gold) {
      const g = ctx.createLinearGradient(0, padT, 0, padT + ph);
      g.addColorStop(0, 'rgba(255,181,71,0.22)');
      g.addColorStop(1, 'rgba(255,181,71,0)');
      ctx.lineTo(X(vals.length - 1), Y(0));
      ctx.lineTo(X(0), Y(0));
      ctx.fillStyle = g;
      ctx.fill();
    }
  }
  ctx.fillStyle = C.dim;
  ctx.textAlign = 'center';
  const every = Math.max(1, Math.ceil(offs.length / Math.max(1, Math.floor(pw / 56))));
  for (let i = 0; i < offs.length; i += every) ctx.fillText(label(offs[i]), X(i), h - 7);
  ctx.textAlign = 'left';
  if (hoverOff != null) {
    const i = offs.indexOf(hoverOff);
    if (i >= 0) {
      ctx.fillStyle = 'rgba(244,236,220,0.35)';
      ctx.fillRect(X(i), padT, 1, ph);
      for (const [vals, col] of series) {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(X(i), Y(vals[i]), 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  return {
    offsetAt: (px: number) => {
      if (offs.length < 2) return offs[0] ?? null;
      const i = Math.round(((px - padL) / pw) * (offs.length - 1));
      return i >= 0 && i < offs.length ? offs[i] : null;
    },
  };
}
