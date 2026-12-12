# Maybe Friday

![Maybe Friday screenshot](docs/screenshot.png)

**Honest finish dates.** Maybe Friday learns how wrong your estimates usually are, then simulates 10,000 futures. Instead of "should be done Friday" you get "55% by Thursday, 85% by Monday, 96% by Wednesday".

Run it: `npm install && npm run dev` (or `npm run build && npm test && npm run smoke`).

## How it works
1. Each task has optimistic / likely / pessimistic hours; durations are drawn from a PERT (beta) or triangular distribution.
2. Your logged actual-vs-estimate ratios are bootstrapped and rescale every draw (part shared per run, part per task), so "you run 1.39x over" is baked in.
3. Tasks are scheduled in dependency order across N people; cycles are rejected. A seeded PRNG makes runs deterministic.
4. Working hours become integer working-day offsets from an injected "today", so weekends are skipped and nothing depends on time zones.
5. 10,000 runs execute in a Web Worker (main-thread fallback) and rain into a Galton-board histogram, a cumulative curve, a variance tornado, and a what-if overlay.

## Features
- Task table with dependencies ("After #"), focus hours per day, people, working days.
- Mark a task done to log its actual hours; your bias updates live.
- Risk ranking: each task's share of the finish-date variance (cov(task, total) / var(total)).
- What-if: drop tasks or change capacity, and a mint overlay distribution appears.
- Copy a plain-text summary for Slack. Everything persists to localStorage (in-memory fallback). Zero runtime dependencies, Canvas2D only.

## License
MIT
