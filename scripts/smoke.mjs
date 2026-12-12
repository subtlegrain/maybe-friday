import puppeteer from 'puppeteer-core';
import { mkdir } from 'node:fs/promises';
import { serve } from './serve.mjs';

const PORT = Number(process.env.PORT || 4175);
const server = await serve(PORT);
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  args: ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
});
const errors = [];
let failed = false;
const check = (cond, msg) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failed = true;
};
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__ready === true, { timeout: 15000 });
  check(true, '__ready set');
  const app = await page.evaluate(() => ({
    h: window.__app.headline,
    runs: window.__app.base.runs,
    p: [window.__app.base.p50, window.__app.base.p80, window.__app.base.p95],
    tasks: window.__app.project.tasks.length,
    mode: window.__app.mode,
    bias: window.__app.base.biasMedian,
  }));
  console.log('     headline:', `Maybe ${app.h.weekday}: ${app.h.pct}%`, 'P50/80/95 offsets', app.p, 'mode', app.mode, 'bias', app.bias.toFixed(2));
  check(app.runs === 10000, '10,000 runs simulated');
  check(app.tasks >= 5, 'sample project loaded');
  check(app.p[0] <= app.p[1] && app.p[1] <= app.p[2], 'percentiles monotonic');
  check(app.h.pct >= 50 && app.h.pct <= 100, 'headline percent in range');
  // wait for the rain to finish
  await page.waitForFunction(() => !window.__app.raining, { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 900));
  const text = await page.$eval('#headline', (e) => e.textContent);
  check(text.replace(/\s+/g, ' ').trim() === `Maybe ${app.h.weekday}: ${app.h.pct}%`, `headline text "${text}"`);
  const nonBlank = await page.evaluate(() => {
    const res = {};
    for (const id of ['galton', 'cdf']) {
      const c = document.getElementById(id);
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
      res[id] = n / (d.length / 4);
    }
    return res;
  });
  check(nonBlank.galton > 0.03, `galton canvas non-blank (${(nonBlank.galton * 100).toFixed(1)}% painted)`);
  check(nonBlank.cdf > 0.01, `cdf canvas non-blank (${(nonBlank.cdf * 100).toFixed(1)}% painted)`);
  await mkdir('docs', { recursive: true });
  await page.screenshot({ path: 'docs/screenshot.png' });
  console.log('     saved docs/screenshot.png');

  // what-if: drop the biggest-risk task -> overlay appears and P50 does not move later
  await page.evaluate(() => document.querySelector('#wi-drops button').click());
  await page.waitForFunction(() => window.__app.whatIfResult != null, { timeout: 10000 });
  const wi = await page.evaluate(() => [window.__app.whatIfResult.p50, window.__app.base.p50]);
  check(wi[0] <= wi[1], `what-if overlay computed (P50 offset ${wi[0]} vs ${wi[1]})`);

  // dependency cycle is rejected with a visible error
  await page.evaluate(() => {
    const inp = document.querySelector('#tbody tr:first-child .deps');
    inp.value = '7';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => !document.querySelector('#err').hidden, { timeout: 5000 });
  check(true, 'dependency cycle shows an error');

  // persistence round-trip
  await page.evaluate(() => {
    const inp = document.querySelector('#tbody tr:first-child .deps');
    inp.value = '';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__ready === true, { timeout: 15000 });
  check(await page.evaluate(() => !!localStorage.getItem('maybe-friday:v1')), 'project persisted to localStorage');

  // narrow viewport renders without horizontal page overflow
  await page.setViewport({ width: 720, height: 900 });
  await new Promise((r) => setTimeout(r, 300));
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `no horizontal overflow at 720px (${overflow})`);

  check(errors.length === 0, `zero console errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
