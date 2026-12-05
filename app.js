/* Front-end for the local watcher app. */
const $ = (id) => document.getElementById(id);
const participantsEl = $('participants');

const PHASES = {
  idle: { label: 'Nečinné', pill: 'pill-idle', title: 'Pripravené na spustenie' },
  checking: { label: 'Kontrolujem…', pill: 'pill-info', title: 'Kontrolujem dostupnosť' },
  waiting: { label: 'Sledujem', pill: 'pill-info', title: 'Sledujem voľné miesta' },
  booking: { label: 'Rezervujem…', pill: 'pill-warn', title: 'Rezervujem termín' },
  booked: { label: 'Rezervované', pill: 'pill-success', title: 'Termín je rezervovaný 🎉' },
  already: { label: 'Už rezervované', pill: 'pill-success', title: 'Rezervácia už existuje' },
  expired: { label: 'Termín prešiel', pill: 'pill-idle', title: 'Termín už prešiel' },
  error: { label: 'Chyba', pill: 'pill-danger', title: 'Nastala chyba' },
  stopped: { label: 'Zastavené', pill: 'pill-idle', title: 'Sledovanie zastavené' },
};

let formInitialized = false;
let running = false;
let lastConfig = null;
let logSignature = '';

const selectedDates = new Set();
let calMonth = new Date();
calMonth.setDate(1);

/* ---------------------------------------------------------------- helpers */

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function timeLabel(iso) {
  if (!iso) return '–';
  const d = new Date(iso);
  return d.toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function targetLabel(config) {
  const dates = config?.desiredDates || [];
  if (!dates.length) {
    if (config?.target?.date) return config.target.date;
    return 'Žiadny deň';
  }
  if (dates.length === 1) return dates[0];
  return `${dates.length} vybraných dní`;
}

function matchesTarget(slot, target) {
  // target may be a config object or legacy target
  const config = target?.desiredDates ? target : { desiredDates: target?.date ? [target.date] : [] };
  const dates = config.desiredDates || [];
  if (dates.length) return dates.includes(slot.date);
  if (target?.date && slot.date !== target.date) return false;
  if (target?.from && slot.from !== target.from) return false;
  if (target?.to && slot.to !== target.to) return false;
  return Boolean(target?.date || target?.from || target?.to);
}

/* ---------------------------------------------------------------- form */

function addParticipantRow(person = {}) {
  const el = document.createElement('div');
  el.className = 'participant';
  el.innerHTML = `
    <div class="participant-head">
      <span class="p-title">Účastník</span>
      <button type="button" class="remove" title="Odstrániť účastníka">✕</button>
    </div>
    <div class="grid2">
      <label>Meno<input class="p-first" type="text" value="${escapeHtml(person.firstName)}"></label>
      <label>Priezvisko<input class="p-last" type="text" value="${escapeHtml(person.lastName)}"></label>
      <label>E-mail<input class="p-email" type="email" value="${escapeHtml(person.email)}"></label>
      <label>Telefón<input class="p-phone" type="tel" placeholder="+421900123456" value="${escapeHtml(person.phone)}"></label>
      <label class="span2">Mestská časť<input class="p-city" type="text" value="${escapeHtml(person.city)}"></label>
    </div>
    <label class="check"><input class="p-minor" type="checkbox"${person.isMinor ? ' checked' : ''}> Mladší ako 15 rokov (bez OP)</label>
  `;
  el.querySelector('.remove').addEventListener('click', () => {
    el.remove();
    renumberParticipants();
    if (!participantsEl.children.length) addParticipantRow();
    $('personCount').value = participantRows().length;
  });
  participantsEl.append(el);
  renumberParticipants();
  $('personCount').value = participantRows().length;
}

function participantRows() {
  return [...participantsEl.querySelectorAll('.participant')];
}

function renumberParticipants() {
  participantRows().forEach((row, i) => {
    row.querySelector('.p-title').textContent = `Účastník ${i + 1}`;
  });
}

function syncPersonCount(value) {
  const target = Math.min(20, Math.max(1, Number(value) || 1));
  let count = participantRows().length;
  while (count < target) {
    addParticipantRow();
    count += 1;
  }
  while (count > target) {
    participantRows().at(-1)?.remove();
    count -= 1;
  }
  renumberParticipants();
  $('personCount').value = target;
}

$('addPersonBtn').addEventListener('click', () => {
  if (participantRows().length >= 20) return;
  addParticipantRow();
});

$('personCount').addEventListener('change', (event) => syncPersonCount(event.target.value));

function collectConfig() {
  const desiredDates = [...selectedDates];
  return {
    desiredDates,
    target: {
      date: desiredDates.length === 1 ? desiredDates[0] : null,
      from: null,
      to: null,
    },
    participants: [...participantsEl.querySelectorAll('.participant')].map((row) => ({
      firstName: row.querySelector('.p-first').value.trim(),
      lastName: row.querySelector('.p-last').value.trim(),
      email: row.querySelector('.p-email').value.trim(),
      phone: row.querySelector('.p-phone').value.trim(),
      city: row.querySelector('.p-city').value.trim(),
      isMinor: row.querySelector('.p-minor').checked,
    })),
    frequencyUnit: $('frequencyUnit').value,
    frequencyCount: Number($('frequencyCount').value) || 4,
    maxAttempts: lastConfig?.maxAttempts ?? 0,
    maxBookAttempts: lastConfig?.maxBookAttempts ?? 5,
  };
}

function fillForm(config) {
  if (!config) return;
  lastConfig = config;
  selectedDates.clear();
  (config.desiredDates || []).forEach((d) => selectedDates.add(d));
  if (config.target?.date && !selectedDates.has(config.target.date)) selectedDates.add(config.target.date);
  renderCalendar();
  $('frequencyUnit').value = config.frequencyUnit || 'hour';
  $('frequencyCount').value = config.frequencyCount || config.checksPerHour || 4;
  updateFreqHint();
  $('dryRun').checked = Boolean(config.__dryRun);
  participantsEl.innerHTML = '';
  const people = config.participants?.length ? config.participants : [{}];
  people.forEach((p) => addParticipantRow(p));
  $('personCount').value = people.length;
}

function setBusy(busy) {
  running = busy;
  $('startBtn').disabled = busy;
  $('stopBtn').disabled = !busy;
  $('dryRun').disabled = busy;
  $('addPersonBtn').disabled = busy || participantRows().length >= 20;
  [...participantsEl.querySelectorAll('input')].forEach((input) => (input.disabled = busy));
  ['frequencyCount', 'frequencyUnit', 'personCount', 'refreshSlotsBtn', 'calPrev', 'calNext'].forEach(
    (id) => {
      $(id).disabled = busy;
    },
  );
  document.querySelectorAll('#calGrid button').forEach((b) => (b.disabled = busy));
}

function showMessage(messages, kind = 'error') {
  const box = $('formError');
  if (!messages || !messages.length) {
    box.className = 'alert hidden';
    box.textContent = '';
    return;
  }
  box.className = `alert ${kind === 'ok' ? 'ok' : ''}`;
  box.innerHTML = Array.isArray(messages)
    ? `<ul>${messages.map((m) => `<li>${escapeHtml(m)}</li>`).join('')}</ul>`
    : escapeHtml(messages);
}

function updateFreqHint() {
  const unit = $('frequencyUnit').value;
  const max = unit === 'day' ? 24 : 60;
  const count = Math.min(max, Math.max(1, Number($('frequencyCount').value) || 4));
  $('frequencyCount').max = max;
  if (unit === 'day') {
    $('freqHint').textContent = `${count}× za deň = približne každých ${Math.round((24 * 60) / count)} minút, s malým náhodným odstupom.`;
  } else {
    $('freqHint').textContent = `${count}× za hodinu = približne každých ${Math.round(60 / count)} minút, s malým náhodným odstupom.`;
  }
}

$('frequencyCount').addEventListener('input', updateFreqHint);
$('frequencyCount').addEventListener('change', updateFreqHint);
$('frequencyUnit').addEventListener('change', updateFreqHint);

/* ---------------------------------------------------------------- calendar */

function isTodayDate(dateStr) {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  return dateStr === `${dd}.${mm}.${yyyy}`;
}

function renderCalendar() {
  const year = calMonth.getFullYear();
  const month = calMonth.getMonth();
  const titleEl = $('calTitle');
  if (titleEl) titleEl.textContent = new Date(year, month, 1).toLocaleDateString('sk-SK', { month: 'long', year: 'numeric' });
  const grid = $('calGrid');
  if (!grid) return;
  const firstDay = new Date(year, month, 1);
  const startWeekday = (firstDay.getDay() + 6) % 7; // Monday-first
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  let html = '';
  for (let i = 0; i < startWeekday; i++) html += '<div class="cal-cell cal-empty"></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${String(d).padStart(2, '0')}.${String(month + 1).padStart(2, '0')}.${year}`;
    const sel = selectedDates.has(dateStr);
    const today = isTodayDate(dateStr);
    html += `<button type="button" class="cal-cell ${sel ? 'cal-green' : 'cal-red'}${today ? ' cal-today' : ''}" data-date="${escapeHtml(dateStr)}">${d}</button>`;
  }
  grid.innerHTML = html;
  grid.querySelectorAll('.cal-cell[data-date]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (running) return;
      const date = btn.dataset.date;
      if (selectedDates.has(date)) selectedDates.delete(date);
      else selectedDates.add(date);
      renderCalendar();
    });
  });
}

$('calPrev').addEventListener('click', () => {
  calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1);
  renderCalendar();
});
$('calNext').addEventListener('click', () => {
  calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1);
  renderCalendar();
});

/* ---------------------------------------------------------------- success */

function beep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    [660, 880, 1320].forEach((freq, i) => {
      const start = ctx.currentTime + i * 0.22;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.2);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.22);
    });
    setTimeout(() => ctx.close?.().catch(() => {}), 1600);
  } catch {
    /* sound is optional */
  }
}

function notifySuccess(state) {
  const slot = state.bookedSlot;
  const label = slot ? `${slot.date} ${slot.from}–${slot.to}` : '';
  const booked = state.phase === 'booked';

  $('successTitle').textContent = booked ? 'Rezervácia prešla! 🎉' : 'Rezervácia už existuje';
  $('successText').textContent =
    `${state.message ?? ''}${label ? ` · ${label}` : ''} Sledovanie sa zastavilo, nič viac netreba robiť.`;
  $('successBanner').classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });

  if (booked) {
    document.title = '✅ Rezervované – Strážca korčuľovania';
    beep();
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification('Rezervácia prešla! ⛸', { body: `${label} – potvrdenie príde e-mailom.` });
    }
  }
}

$('closeSuccess').addEventListener('click', () => $('successBanner').classList.add('hidden'));

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    /* empty response */
  }
  if (!res.ok) throw new Error((data.problems ?? [data.error ?? 'Neznáma chyba']).join('\n'));
  return data;
}

$('setupForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  showMessage([]);
  if (!selectedDates.size) {
    showMessage(['Vyberte aspoň jeden zelený deň v kalendári.']);
    return;
  }
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
  const config = collectConfig();
  try {
    await api('/api/start', { config, dryRun: $('dryRun').checked });
  } catch (error) {
    showMessage(error.message.split('\n'));
  }
});

$('stopBtn').addEventListener('click', async () => {
  try {
    await api('/api/stop', {});
  } catch (error) {
    showMessage(error.message);
  }
});

$('saveBtn').addEventListener('click', async () => {
  try {
    const data = await api('/api/save', collectConfig());
    lastConfig = data.config;
    showMessage('Nastavenia uložené.', 'ok');
    setTimeout(() => showMessage([]), 2500);
  } catch (error) {
    showMessage(error.message.split('\n'));
  }
});

$('checkBtn').addEventListener('click', async () => {
  const btn = $('checkBtn');
  btn.disabled = true;
  btn.textContent = 'Kontrolujem…';
  await refreshSlots({ silent: false });
  btn.disabled = running;
  btn.textContent = 'Skontrolovať teraz';
});

/* ---------------------------------------------------------------- slots */


async function refreshSlots({ silent = true } = {}) {
  const btn = $('refreshSlotsBtn');
  btn.disabled = true;
  try {
    const data = await api('/api/slots');
    renderSlots(data.slots, collectConfig());
    $('slotsUpdated').textContent = `naposledy ${timeLabel(new Date().toISOString())}`;
    if (!silent) {
      const free = data.slots.filter((slot) => slot.available > 0).length;
      showMessage(`Načítaných ${data.slots.length} termínov, voľné: ${free}.`, 'ok');
      setTimeout(() => showMessage([]), 3000);
    }
  } catch (error) {
    if (!silent) showMessage(error.message);
  } finally {
    btn.disabled = running;
  }
}

$('refreshSlotsBtn').addEventListener('click', () => refreshSlots({ silent: false }));

/* ---------------------------------------------------------------- render */

function renderSlots(slots, target) {
  const body = $('slotsBody');
  if (!slots?.length) {
    body.innerHTML = '<tr class="empty"><td colspan="3">Žiadne termíny na stránke.</td></tr>';
    return;
  }
  body.innerHTML = slots
    .map((slot) => {
      const isTarget = matchesTarget(slot, target);
      const free = slot.available > 0;
      return `
        <tr class="${isTarget ? 'is-target' : ''}">
          <td>${escapeHtml(slot.date)} ${escapeHtml(slot.from)}–${escapeHtml(slot.to)}${isTarget ? '<span class="tag-target">váš termín</span>' : ''}</td>
          <td><span class="tag ${free ? 'tag-free' : 'tag-full'}">voľné: ${slot.available}</span></td>
          <td></td>
        </tr>`;
    })
    .join('');
}

function renderLog(logs) {
  const signature = `${logs.length}:${logs.at(-1)?.time ?? ''}:${logs.at(-1)?.text ?? ''}`;
  if (signature === logSignature) return;
  logSignature = signature;

  const el = $('log');
  const nearBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 40;
  if (!logs.length) {
    el.innerHTML = '<p class="log-empty">Tu sa zobrazí priebeh sledovania.</p>';
    return;
  }
  el.innerHTML = logs
    .map(
      (entry) =>
        `<p class="lvl-${escapeHtml(entry.level)}"><span class="time">${timeLabel(entry.time)}</span>${escapeHtml(entry.text)}</p>`,
    )
    .join('');
  if (nearBottom) el.scrollTop = el.scrollHeight;
}

let lastPhase = null;

function render(state) {
  const phase = PHASES[state.phase] ?? PHASES.idle;

  if ((state.phase === 'booked' || state.phase === 'already') && lastPhase !== state.phase) notifySuccess(state);
  lastPhase = state.phase;

  if (!formInitialized && state.config) {
    fillForm(state.config);
    formInitialized = true;
  }
  if (state.config) lastConfig = state.config;

  const pill = $('statusPill');
  pill.textContent = phase.label;
  pill.className = `pill ${phase.pill}`;

  $('statusTitle').textContent = phase.title;
  $('statusMessage').textContent = state.message ?? '';

  const badge = $('freeBadge');
  badge.classList.toggle('is-free', state.freeSeats > 0);
  badge.querySelector('.free-number').textContent = state.freeSeats ?? '–';

  $('metricTarget').textContent = targetLabel(state.config);
  $('metricLastCheck').textContent = state.lastCheckAt ? timeLabel(state.lastCheckAt) : '–';
  $('metricPolls').textContent = state.polls ?? 0;
  $('metricMode').textContent = state.dryRun ? 'Skúšobná' : 'Ostrý';

  if (state.slots?.length) {
    renderSlots(state.slots, state.config);
  }
  if (state.lastCheckAt) $('slotsUpdated').textContent = `naposledy ${timeLabel(state.lastCheckAt)}`;
  renderLog(state.logs ?? []);

  setBusy(Boolean(state.running));
}

/* ---------------------------------------------------------------- events */

const source = new EventSource('/api/events');
source.onmessage = (event) => {
  try {
    const message = JSON.parse(event.data);
    if (message.type === 'state') render(message.state);
  } catch {
    /* ignore malformed frames */
  }
};

source.onerror = () => {
  $('statusMessage').textContent = 'Spojenie s lokálnym serverom sa prerušilo – obnovujem…';
};

/* first paint before the stream arrives */
addParticipantRow();
updateFreqHint();
renderCalendar();
refreshSlots({ silent: true });

/* keep the single slot in sync with the site while idle */
setInterval(() => {
  if (!running) refreshSlots({ silent: true });
}, 15 * 60 * 1000);
