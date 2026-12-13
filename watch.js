#!/usr/bin/env node
/**
 * Command-line version of the watcher.
 *
 *   node watch.js              # watch and book
 *   node watch.js --once       # single check
 *   node watch.js --dry-run    # never submit a booking
 *   node watch.js --verbose    # print every slot found
 */
import { mkdir } from 'node:fs/promises';
import { normalizeConfig, readConfigFile, Watcher, LOG_DIR } from './watcher.js';

const args = new Set(process.argv.slice(2));
const ONCE = args.has('--once');
const DRY_RUN = args.has('--dry-run');
const VERBOSE = args.has('--verbose');

const raw = await readConfigFile();
if (!raw) {
  console.error('Chýba config.json – vyplňte ho v aplikácii (npm start) alebo podľa config.example.json.');
  process.exit(1);
}

const { config, problems } = normalizeConfig(raw);
if (problems.length) {
  console.error('config.json:\n  - ' + problems.join('\n  - '));
  process.exit(1);
}

const print = (entry) => {
  const stamp = entry.time.replace('T', ' ').slice(0, 19);
  console.log(`[${stamp}] ${entry.text}`);
};

const watcher = new Watcher(config, {
  dryRun: DRY_RUN,
  onLog: print,
  onChange: (snapshot) => {
    if (VERBOSE && snapshot.slots.length && ONCE) {
      snapshot.slots.forEach((s) => console.log(`  - ${s.date} ${s.from}-${s.to} (voľné: ${s.available})`));
    }
  },
});

if (DRY_RUN) watcher.log('SKÚŠOBNÁ PREVÁDZKA: nič sa neodošle.', 'warn');

if (ONCE) {
  await mkdir(LOG_DIR, { recursive: true });
  await watcher.loadBooked();
  const outcome = await watcher.tick();
  if (VERBOSE) {
    watcher.slots.forEach((s) => console.log(`  - ${s.date} ${s.from}-${s.to} (id ${s.id}, voľné: ${s.available})`));
  }
  // A single check is not a failure just because nothing was booked this round.
  process.exitCode = outcome === 'fetch-error' ? 1 : 0;
} else {
  await watcher.start();
  process.exitCode = watcher.phase === 'booked' || watcher.phase === 'already' ? 0 : 1;
}
