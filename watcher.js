/**
 * Watcher engine for https://rezervacie.rskruzinov.sk/podujatia/1
 *
 * Shared by the CLI (watch.js) and the local web app (server.js).
 * Pure Node.js - uses the built-in fetch, no dependencies.
 */
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const CONFIG_FILE = process.env.CONFIG_FILE || path.join(ROOT, 'config.json');
export const STATE_FILE = process.env.STATE_FILE || path.join(ROOT, '.state.json');
export const LOG_DIR = process.env.LOG_DIR || path.join(ROOT, 'logs');

const BASE = 'https://rezervacie.rskruzinov.sk';
export const LIST_URL = `${BASE}/podujatia/1`;
export const TZ = 'Europe/Bratislava';

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'sk-SK,sk;q=0.9,en;q=0.8',
  'Cache-Control': 'no-cache',
  Pragma: 'no-cache',
};

/* ------------------------------------------------------------------ helpers */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function nowInTz() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  return { date: `${get('day')}.${get('month')}.${get('year')}`, time: `${get('hour')}:${get('minute')}` };
}

function dateKey(slovakDate) {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(slovakDate ?? '');
  return m ? Number(`${m[3]}${m[2]}${m[1]}`) : 0;
}

/* ------------------------------------------------------------------ cookies */

export class CookieJar {
  #cookies = new Map();

  store(res) {
    const lines = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const line of lines) {
      const [pair, ...attrs] = line.split(';');
      const eq = pair.indexOf('=');
      if (eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) || value === 'deleted';
      if (expired) this.#cookies.delete(name);
      else this.#cookies.set(name, value);
    }
  }

  header() {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

async function httpGet(url, jar) {
  const res = await fetch(url, {
    headers: { ...BROWSER_HEADERS, ...(jar.header() ? { Cookie: jar.header() } : {}) },
    redirect: 'follow',
  });
  jar.store(res);
  return { status: res.status, text: await res.text(), url: res.url };
}

/* ------------------------------------------------------------------ parsing */

/** Extract every slot anchor from the listing page. */
export function parseSlots(html) {
  const slots = [];
  const anchor = /<a\s[^>]*href="(https?:\/\/rezervacie\.rskruzinov\.sk\/podujatia\/1\/(\d+))"[^>]*>([\s\S]*?)<\/a>/g;
  let match;
  while ((match = anchor.exec(html)) !== null) {
    const [, url, id, inner] = match;
    const date = /(\d{2}\.\d{2}\.\d{4})/.exec(inner)?.[1] ?? null;
    const from = /od\s*(\d{2}:\d{2})/.exec(inner)?.[1] ?? null;
    const to = /do\s*(\d{2}:\d{2})/.exec(inner)?.[1] ?? null;
    const free = /voľné:\s*(\d+)/i.exec(inner)?.[1];
    slots.push({ id, url, date, from, to, available: free === undefined ? 0 : Number(free) });
  }
  return slots;
}

function stripMarkup(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------ config */

export function normalizeConfig(raw) {
  const problems = [];
  const source = raw && typeof raw === 'object' ? raw : {};
  const participantsIn = Array.isArray(source.participants) ? source.participants : [];

  if (!participantsIn.length) problems.push('Zadajte aspoň jedného účastníka.');

  const participants = participantsIn.map((p, i) => {
    const person = {
      firstName: String(p?.firstName ?? '').trim(),
      lastName: String(p?.lastName ?? '').trim(),
      email: String(p?.email ?? '').trim(),
      phone: String(p?.phone ?? '').trim(),
      city: String(p?.city ?? '').trim(),
      isMinor: Boolean(p?.isMinor),
    };
    const labels = { firstName: 'meno', lastName: 'priezvisko', email: 'e-mail', phone: 'telefón', city: 'mestská časť' };
    for (const field of Object.keys(labels)) {
      if (!person[field]) problems.push(`Účastník ${i + 1}: chýba ${labels[field]}.`);
    }
    if (person.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(person.email)) {
      problems.push(`Účastník ${i + 1}: e-mail vyzerá neplatne (${person.email}).`);
    }
    const flat = person.phone.replace(/[\s\-()/]/g, '');
    const normalizedPhone = flat.startsWith('0') ? `+421${flat.slice(1)}` : flat;
    if (normalizedPhone && !/^\+4219\d{8}$/.test(normalizedPhone)) {
      problems.push(`Účastník ${i + 1}: telefón musí byť slovenské mobilné číslo, napr. +421900123456.`);
    }
    person.phone = normalizedPhone;
    return person;
  });

  const targetIn = source.target && typeof source.target === 'object' ? source.target : {};

  // Desired (green) days chosen in the calendar. Default is empty = all red.
  const desiredIn = Array.isArray(source.desiredDates) ? source.desiredDates : [];
  const desiredDates = desiredIn
    .map((d) => String(d ?? '').trim())
    .filter((d) => /^\d{2}\.\d{2}\.\d{4}$/.test(d));
  // Backward compat: migrate an old single target date into the green list.
  if (targetIn.date && /^\d{2}\.\d{2}\.\d{4}$/.test(String(targetIn.date)) && !desiredDates.includes(String(targetIn.date))) {
    desiredDates.push(String(targetIn.date));
  }

  const target = {
    date: desiredDates.length === 1 ? desiredDates[0] : (targetIn.date ? String(targetIn.date) : null),
    from: targetIn.from ? String(targetIn.from) : null,
    to: targetIn.to ? String(targetIn.to) : null,
  };
  if (target.date && !/^\d{2}\.\d{2}\.\d{4}$/.test(target.date)) {
    problems.push('Dátum musí byť v tvare 06.12.2026.');
  }
  for (const field of ['from', 'to']) {
    if (target[field] && !/^\d{2}:\d{2}$/.test(target[field])) {
      problems.push('Čas musí byť v tvare 16:45.');
    }
  }

  // Frequency: either per hour or per day, switchable by the user.
  const frequencyUnit = source.frequencyUnit === 'day' ? 'day' : 'hour';
  const legacyPerHour = source.pollSeconds ? Math.round(3600 / Number(source.pollSeconds)) : null;
  let rawCount;
  if (frequencyUnit === 'day') {
    rawCount = Number(source.frequencyCount ?? source.checksPerDay ?? 1);
  } else {
    rawCount = Number(source.frequencyCount ?? source.checksPerHour ?? legacyPerHour ?? 4);
  }
  const maxCount = frequencyUnit === 'day' ? 24 : 60;
  const frequencyCount = Math.min(maxCount, Math.max(1, Math.round(rawCount || 1)));

  const config = {
    target,
    desiredDates,
    participants,
    frequencyUnit,
    frequencyCount,
    maxAttempts: Math.max(0, Number(source.maxAttempts ?? 0)),
    maxBookAttempts: Math.max(1, Number(source.maxBookAttempts ?? 5)),
  };

  return { config, problems };
}

export async function readConfigFile() {
  try {
    return JSON.parse(await readFile(CONFIG_FILE, 'utf8'));
  } catch {
    return null;
  }
}

export async function saveConfigFile(config) {
  await writeFile(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

async function loadBookedState() {
  try {
    const state = JSON.parse(await readFile(STATE_FILE, 'utf8'));
    return { booked: Array.isArray(state?.booked) ? state.booked : [], seen: state?.seen ?? {} };
  } catch {
    return { booked: [], seen: {} };
  }
}

async function saveBookedState(state) {
  await writeFile(STATE_FILE, JSON.stringify(state, null, 2)).catch(() => {});
}

/* ------------------------------------------------------------------ matching */

function slotIsDesired(slot, config) {
  const desired = Array.isArray(config?.desiredDates) ? config.desiredDates : [];
  if (desired.length) {
    if (!desired.includes(slot.date)) return false;
    // Optional time filter kept for backward compat with old configs.
    if (config?.target?.from && slot.from !== config.target.from) return false;
    if (config?.target?.to && slot.to !== config.target.to) return false;
    return true;
  }
  // Backward compat: single target.
  const target = config?.target;
  if (!target) return false;
  if (target.date && slot.date !== target.date) return false;
  if (target.from && slot.from !== target.from) return false;
  if (target.to && slot.to !== target.to) return false;
  return Boolean(target.date || target.from || target.to);
}

export function describeSlot(slot) {
  return `${slot.date} ${slot.from}-${slot.to}`;
}

/* ------------------------------------------------------------------ engine */

export class Watcher {
  constructor(config, { dryRun = false, onChange = () => {}, onLog = () => {} } = {}) {
    this.config = config;
    this.dryRun = dryRun;
    this.onChange = onChange;
    this.onLog = onLog;
    this.jar = new CookieJar();
    this.state = { booked: [], seen: {} };
    this.seen = {};
    this.logs = [];

    this.running = false;
    this.phase = 'idle';
    this.message = 'Pripravené na spustenie.';
    this.polls = 0;
    this.lastCheckAt = null;
    this.slots = [];
    this.targetSlots = [];
    this.freeSeats = null;
    this.startedAt = null;
    this.bookAttempts = 0;
    this.attempts = 0;
    this.bookedSlot = null;
    this.stopRequested = false;
    this.lastBookFailed = false;
    this.handler = null;
  }

  snapshot() {
    return {
      running: this.running,
      phase: this.phase,
      message: this.message,
      dryRun: this.dryRun,
      polls: this.polls,
      lastCheckAt: this.lastCheckAt,
      slots: this.slots,
      targetSlots: this.targetSlots,
      freeSeats: this.freeSeats,
      startedAt: this.startedAt,
      config: this.config,
      bookedSlot: this.bookedSlot,
      logs: this.logs.slice(-200),
      now: nowInTz(),
    };
  }

  #emit() {
    try {
      this.onChange(this.snapshot());
    } catch {
      /* UI must never break the watcher */
    }
  }

  log(text, level = 'info') {
    const entry = { time: new Date().toISOString(), level, text };
    this.logs.push(entry);
    if (this.logs.length > 300) this.logs.shift();
    const stamp = entry.time.replace('T', ' ').slice(0, 19);
    appendFile(path.join(LOG_DIR, `watcher-${stamp.slice(0, 10)}.log`), `[${stamp}] ${text}\n`).catch(() => {});
    try {
      this.onLog(entry);
    } catch {
      /* ignore */
    }
    this.#emit();
  }

  async stop() {
    this.stopRequested = true;
    if (this.handler) clearTimeout(this.handler);
    if (this.running) {
      this.running = false;
      this.phase = 'stopped';
      this.message = 'Sledovanie zastavené.';
      this.log('Sledovanie zastavené používateľom.', 'warn');
    }
    this.#emit();
  }

  async loadBooked() {
    this.state = await loadBookedState();
  }

  async start() {
    if (this.running) return;
    await mkdir(LOG_DIR, { recursive: true });
    await this.loadBooked();
    this.running = true;
    this.stopRequested = false;
    this.phase = 'checking';
    this.message = 'Spúšťam sledovanie…';
    this.polls = 0;
    this.attempts = 0;
    this.bookAttempts = 0;
    this.bookedSlot = null;
    this.lastBookFailed = false;
    this.startedAt = new Date().toISOString();
    this.seen = {};
    const secondsPerUnit = this.config.frequencyUnit === 'day' ? 86400 : 3600;
    const unitLabel = this.config.frequencyUnit === 'day' ? 'deň' : 'hodinu';
    const everyMinutes = Math.round(secondsPerUnit / this.config.frequencyCount / 60);
    const desired = this.config.desiredDates?.length ? this.config.desiredDates.join(', ') : 'žiadny deň';
    this.log(
      `Sledujem dni: ${desired} · ${this.config.participants.length} účastník(ov) · ` +
        `kontrola ${this.config.frequencyCount}× za ${unitLabel} (~každých ${everyMinutes} min)` +
        (this.dryRun ? ' · SKÚŠOBNÁ PREVÁDZKA' : ''),
    );
    this.log('Rezervácia sa odošle až vtedy, keď sa počet voľných miest zmení.');
    this.#emit();
    await this.#loop();
  }

  async #loop() {
    while (this.running && !this.stopRequested) {
      const outcome = await this.tick();
      this.polls = this.attempts;

      if (['booked', 'already', 'expired', 'booked-before', 'book-failed'].includes(outcome)) {
        this.running = false;
        this.#finish(outcome);
        return;
      }
      if (this.config.maxBookAttempts && this.bookAttempts >= this.config.maxBookAttempts && outcome === 'book-failed') {
        this.running = false;
        this.phase = 'error';
        this.message = `Rezerváciu sa nepodarilo dokončiť po ${this.bookAttempts} pokusoch.`;
        this.log('Vzdávam sa po viacerých neúspešných pokusoch o rezerváciu.', 'error');
        this.#emit();
        return;
      }
      if (this.config.maxAttempts && this.attempts >= this.config.maxAttempts) {
        this.running = false;
        this.phase = 'error';
        this.message = `Dosiahnutý limit ${this.config.maxAttempts} kontrol bez rezervácie.`;
        this.log(this.message, 'error');
        this.#emit();
        return;
      }
      if (!this.running || this.stopRequested) return;

      // Interval per check; ±10% jitter so the requests never look like a metronome.
      const secondsPerUnit = this.config.frequencyUnit === 'day' ? 86400 : 3600;
      const intervalMs = (secondsPerUnit / this.config.frequencyCount) * 1000;
      const wait = intervalMs + (Math.random() * 2 - 1) * intervalMs * 0.1;
      await this.#sleep(Math.max(30000, wait));
    }
  }

  async #sleep(ms) {
    const end = Date.now() + ms;
    while (!this.stopRequested && Date.now() < end) {
      await sleep(Math.min(1000, Math.max(50, end - Date.now())));
    }
  }

  #finish(outcome) {
    if (outcome === 'booked') {
      this.phase = 'booked';
      this.message = `Rezervované: ${describeSlot(this.bookedSlot)}`;
    } else if (outcome === 'already') {
      this.phase = 'already';
      this.message = 'Na tento termín už máte rezerváciu (rovnaké údaje).';
    } else if (outcome === 'booked-before') {
      this.phase = 'booked';
      this.message = 'Tento termín už tento program rezervoval.';
    } else if (outcome === 'book-failed') {
      this.phase = 'stopped';
      this.message = 'Rezervácia odoslaná (kliknuté), sledovanie zastavené.';
    } else {
      this.phase = 'expired';
      this.message = 'Termín už začal alebo skončil.';
    }
    this.#emit();
  }

  /** One availability check (+ booking attempt when seats are free). */
  async tick() {
    this.attempts += 1;
    if (this.running) {
      this.phase = 'checking';
      this.message = 'Kontrolujem dostupnosť…';
      this.#emit();
    }

    let slots;
    try {
      const listing = await httpGet(LIST_URL, this.jar);
      if (listing.status !== 200) throw new Error(`stránka vrátila HTTP ${listing.status}`);
      slots = parseSlots(listing.text);
      if (!slots.length) throw new Error('na stránke sa nenašli žiadne termíny (zmenila sa štruktúra?)');
    } catch (error) {
      this.log(`Kontrola zlyhala: ${error.message}`, 'error');
      if (this.running) {
        this.phase = 'error';
        this.message = 'Kontrola zlyhala, skúsim znova.';
        this.#emit();
      }
      return 'fetch-error';
    }

    this.slots = slots;
    this.targetSlots = slots.filter((s) => slotIsDesired(s, this.config));
    this.lastCheckAt = new Date().toISOString();

    const now = nowInTz();
    const future = this.targetSlots.filter(
      (s) => dateKey(s.date) > dateKey(now.date) || (s.date === now.date && s.from && s.from > now.time),
    );

    if (!this.targetSlots.length) {
      if (!this.config.desiredDates?.length) {
        this.log('Nemáte vybraný žiadny zelený deň v kalendári.', 'warn');
        this.message = 'Vyberte aspoň jeden zelený deň v kalendári.';
      } else {
        this.log('Žiadny z vybraných (zelených) dní zatiaľ nie je v ponuke.', 'warn');
        this.message = 'Váš termín zatiaľ nie je v ponuke – čakám.';
      }
      this.freeSeats = null;
      this.phase = 'waiting';
      this.#emit();
      return 'no-target';
    }

    if (!future.length) {
      this.log('Termín už začal alebo skončil, nie je čo rezervovať.', 'warn');
      this.freeSeats = 0;
      this.#emit();
      return 'expired';
    }

    const anyFree = future.find((s) => s.available > 0);

    // Compare with the previous poll: only a real change in free seats may
    // trigger a booking, so the form is never submitted over and over again.
    // A newly appeared slot (not seen before) also counts as a change, so a
    // new termín gets booked too.
    const changedIds = new Set();
    for (const slot of future) {
      const previous = this.seen[slot.id];
      if (previous !== slot.available) {
        changedIds.add(slot.id);
        if (previous !== undefined) {
          this.log(
            `Zmena dostupnosti: ${describeSlot(slot)} – voľné ${previous} → ${slot.available}`,
            slot.available > previous ? 'success' : 'warn',
          );
        }
      }
      this.seen[slot.id] = slot.available;
    }
    // All slots that are eligible for booking this poll: enough free seats,
    // not already booked by this program, and either changed or a retry after
    // a failed booking. Every eligible slot is booked, not just the first one.
    const eligibleSlots = future.filter(
      (s) =>
        s.available >= this.config.participants.length &&
        !this.state.booked.includes(s.id) &&
        (changedIds.has(s.id) || this.lastBookFailed),
    );
    const freeSlotChanged = eligibleSlots.some((s) => changedIds.has(s.id));
    this.state.seen = { ...this.seen };
    await saveBookedState(this.state);

    this.freeSeats = Math.max(...future.map((s) => s.available));
    if (!anyFree) {
      this.phase = 'waiting';
      this.message = `Termín je zatiaľ plný (voľné: 0).`;
      this.log(`Skontrolované: ${future.map((s) => `${describeSlot(s)} – voľné ${s.available}`).join(', ')}`);
      this.#emit();
      return 'full';
    }

    if (eligibleSlots.length) {
      this.log(
        `Voľné miesto! ${eligibleSlots.map((s) => `${describeSlot(s)} – voľné ${s.available}`).join(', ')}`,
        'success',
      );
    }

    if (!eligibleSlots.length) {
      // No changed/eligible slot, but there may be an unchanged one with seats.
      const unchanged = future.find((s) => s.available >= this.config.participants.length);
      if (!unchanged) {
        this.phase = 'waiting';
        this.message = `Voľné ${anyFree.available} miesto(a), potrebujete ${this.config.participants.length}. Čakám.`;
        this.#emit();
        return 'not-enough-seats';
      }
      this.phase = 'waiting';
      this.message = `Voľné ${unchanged.available} miesto(a), stav sa nezmenil – čakám.`;
      this.#emit();
      return 'no-change';
    }

    // Skip already-booked slots (handled in filter, but keep a guard).
    const toBook = eligibleSlots;

    this.phase = 'booking';
    this.message = `Rezervujem ${toBook.map(describeSlot).join(', ')}…`;
    this.bookAttempts += 1;
    this.log(`Našiel som voľné miesto – klikám na tlačidlo rezervácie: ${toBook.map(describeSlot).join(', ')}.`, 'success');
    this.#emit();

    let anyBooked = false;
    let anyFailed = false;
    let alreadyExists = false;
    for (const slot of toBook) {
      if (!this.dryRun && this.state.booked.includes(slot.id)) {
        this.log(`Termín ${describeSlot(slot)} už tento program rezervoval.`, 'warn');
        continue;
      }
      const result = await this.bookSlot(slot);
      if (result.messages?.length) this.log(`Server: ${result.messages.join(' | ')}`, result.status === 'error' ? 'error' : 'info');
      this.log(`Odoslané. Výsledok: ${result.status}.`, result.status === 'error' ? 'error' : 'info');
      if (result.status === 'ok' || result.status === 'dry-run') {
        this.bookedSlot = slot;
        this.lastBookFailed = false;
        anyBooked = true;
        this.log(
          result.status === 'dry-run'
            ? 'SKÚŠOBNÁ PREVÁDZKA: formulár je pripravený, rezervácia sa neodosiela.'
            : `REZERVOVANÉ: ${describeSlot(slot)}. Potvrdenie príde e-mailom.`,
          'success',
        );
        if (!this.dryRun) {
          this.state.booked.push(slot.id);
          await saveBookedState(this.state);
        }
        if (result.dump) this.log(`Odpoveď servera uložená: ${path.relative(ROOT, result.dump)}`, 'info');
      } else if (result.status === 'already') {
        alreadyExists = true;
        this.log('Rovnaké údaje už majú rezerváciu na tento termín.', 'warn');
      } else {
        anyFailed = true;
        this.lastBookFailed = true;
        if (result.dump) this.log(`Odpoveď servera uložená: ${path.relative(ROOT, result.dump)}`, 'info');
      }
    }

    if (anyBooked) {
      return 'booked';
    }
    if (alreadyExists && !anyFailed) {
      return 'already';
    }
    if (anyFailed) {
      this.phase = 'error';
      this.message = 'Rezervácia neprešla, skúsim znova.';
      this.#emit();
      return 'book-failed';
    }
    return 'no-change';
  }

  async bookSlot(slot) {
    const page = await httpGet(slot.url, this.jar);
    const token = /name="_token"\s+value="([^"]+)"/.exec(page.text)?.[1];
    if (!token) throw new Error('na stránke termínu sa nenašiel bezpečnostný token');

    const form = new FormData();
    form.append('_token', token);
    this.config.participants.forEach((p, i) => {
      form.append(`participants[${i}][first_name]`, p.firstName);
      form.append(`participants[${i}][last_name]`, p.lastName);
      form.append(`participants[${i}][email]`, p.email);
      form.append(`participants[${i}][phone]`, p.phone);
      form.append(`participants[${i}][mestska_cast]`, p.city);
      if (p.isMinor) form.append(`participants[${i}][is_minor]`, '1');
    });

    if (this.dryRun) {
      this.log(`SKÚŠOBNÁ PREVÁDZKA: formulár pre ${this.config.participants.length} účastníka pripravený.`, 'info');
      return { status: 'dry-run' };
    }

    const postUrl = `${slot.url}/rezervacia`;
    const res = await fetch(postUrl, {
      method: 'POST',
      headers: {
        ...BROWSER_HEADERS,
        Referer: slot.url,
        Origin: BASE,
        ...(this.jar.header() ? { Cookie: this.jar.header() } : {}),
      },
      body: form,
      redirect: 'manual',
    });
    this.jar.store(res);

    let finalUrl = postUrl;
    let html = '';
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      finalUrl = location ? new URL(location, postUrl).href : slot.url;
      const followed = await httpGet(finalUrl, this.jar);
      html = followed.text;
      finalUrl = followed.url;
    } else {
      html = await res.text();
    }

    const dump = path.join(LOG_DIR, `booking-${slot.id}-${Date.now()}.html`);
    await writeFile(dump, html).catch(() => {});

    const messages = [...html.matchAll(/<li>([^<]*)<\/li>/g)].map((m) => m[1].trim()).filter(Boolean);
    const text = stripMarkup(html);

    if (/alert-danger/.test(html)) {
      if (messages.some((m) => /už má rezerváciu|už existuje/i.test(m))) {
        return { status: 'already', messages, dump, finalUrl };
      }
      return { status: 'error', messages, dump, finalUrl };
    }
    if (/alert-success/.test(html) || /(úspeš|uspes|boli ste|potvrden|ďakujeme|dakujeme|rezervácia bola)/i.test(text)) {
      return { status: 'ok', messages, dump, finalUrl };
    }
    return { status: 'unknown', messages, dump, finalUrl };
  }
}

/** Check the listing once without starting the loop. */
export async function peekSlots() {
  const jar = new CookieJar();
  const listing = await httpGet(LIST_URL, jar);
  if (listing.status !== 200) throw new Error(`stránka vrátila HTTP ${listing.status}`);
  const slots = parseSlots(listing.text);
  if (!slots.length) throw new Error('na stránke sa nenašli žiadne termíny');
  return slots;
}
