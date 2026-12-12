import { Project } from './model';

export function sampleProject(): Project {
  return {
    name: 'Pricing page relaunch',
    settings: {
      hoursPerDay: 4,
      workers: 1,
      workingDays: [false, true, true, true, true, true, false],
      dist: 'pert',
      useBias: true,
    },
    tasks: [
      { id: 't1', name: 'Audit current page & analytics', o: 1, m: 2, p: 5, deps: [] },
      { id: 't2', name: 'New tier copy', o: 2, m: 3, p: 8, deps: ['t1'] },
      { id: 't3', name: 'Comparison table component', o: 3, m: 5, p: 14, deps: ['t1'] },
      { id: 't4', name: 'Stripe price IDs & checkout wiring', o: 2, m: 4, p: 16, deps: ['t3'] },
      { id: 't5', name: 'Annual / monthly toggle', o: 1, m: 2, p: 4, deps: ['t3'] },
      { id: 't6', name: 'QA across browsers', o: 1, m: 3, p: 9, deps: ['t4', 't5'] },
      { id: 't7', name: 'Ship & announce', o: 0.5, m: 1, p: 2, deps: ['t6', 't2'] },
    ],
    history: [
      { name: 'Onboarding email sequence', estimate: 4, actual: 5.5 },
      { name: 'Invoice PDF export', estimate: 6, actual: 11 },
      { name: 'Settings page refactor', estimate: 8, actual: 9 },
      { name: 'Fix timezone bug', estimate: 2, actual: 5 },
      { name: 'Landing hero redesign', estimate: 5, actual: 6 },
      { name: 'CSV importer', estimate: 10, actual: 14 },
      { name: 'Team invites', estimate: 6, actual: 6.5 },
      { name: 'Dark mode', estimate: 4, actual: 7 },
      { name: 'Webhook retries', estimate: 3, actual: 3 },
      { name: 'Search filters', estimate: 6, actual: 9.5 },
    ],
  };
}
