/**
 * Local web app for the RSK Ruzinov public-skating watcher.
 * Plain Node.js HTTP server, no dependencies.
 *
 *   npm start  ->  http://localhost:3000
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  normalizeConfig,
  nowInTz,
  peekSlots,
  readConfigFile,
  ROOT,
  saveConfigFile,
  Watcher,
} from './watcher.js';

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(ROOT, 'public');

let lastConfig = (await readConfigFile()) ?? null;
let watcher = null;
let dryRun = false;
let announcedBooked = false;
const clients = new Set();

function idleState() {
  return {
    running: false,
    phase: 'idle',
    message: 'Pripravené na spustenie.',
    dryRun,
    polls: 0,
    lastCheckAt: null,
    slots: [],
    targetSlots: [],
    freeSeats: null,
    bookedSlot: null,
    logs: [],
    config: lastConfig,
    now: nowInTz(),
  };
}

function currentState() {
  return watcher ? watcher.snapshot() : idleState();
}

function broadcast() {
  const payload = `data: ${JSON.stringify({ type: 'state', state: currentState() })}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(data);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('payload too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function serveStatic(res, urlPath) {
  const relative = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, relative);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;

  try {
    if (pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`retry: 2000\n\ndata: ${JSON.stringify({ type: 'state', state: currentState() })}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    if (pathname === '/api/slots' && req.method === 'GET') {
      try {
        const slots = await peekSlots();
        return json(res, 200, { slots, now: nowInTz() });
      } catch (error) {
        return json(res, 502, { error: `Nepodarilo sa načítať termíny: ${error.message}` });
      }
    }

    if (pathname === '/api/save' && req.method === 'POST') {
      const body = await readBody(req);
      const { config, problems } = normalizeConfig(body);
      if (problems.length) return json(res, 400, { problems });
      await saveConfigFile(config);
      lastConfig = config;
      return json(res, 200, { ok: true, config });
    }

    if (pathname === '/api/start' && req.method === 'POST') {
      const body = await readBody(req);
      const { config, problems } = normalizeConfig(body.config ?? body);
      if (problems.length) return json(res, 400, { problems });

      dryRun = Boolean(body.dryRun);
      await saveConfigFile(config);
      lastConfig = config;

      if (watcher?.running) await watcher.stop();

      announcedBooked = false;
      watcher = new Watcher(config, {
        dryRun,
        onChange: (snapshot) => {
          if (snapshot.phase === 'booked' && !announcedBooked) {
            announcedBooked = true;
            console.log(`\n✅ ${snapshot.message} – sledovanie zastavené.\n`);
          }
          broadcast();
        },
      });
      watcher.start().catch((error) => watcher.log(`Chyba: ${error.message}`, 'error'));
      return json(res, 200, { ok: true, dryRun });
    }

    if (pathname === '/api/stop' && req.method === 'POST') {
      if (watcher) await watcher.stop();
      broadcast();
      return json(res, 200, { ok: true });
    }

    if (pathname.startsWith('/api/')) {
      return json(res, 404, { error: 'Neznáme API.' });
    }

    if (req.method === 'GET') return serveStatic(res, pathname);

    res.writeHead(405).end('Method not allowed');
  } catch (error) {
    json(res, 500, { error: error.message });
  }
});

server.listen(PORT, () => {
  const url = `http://localhost:${PORT}`;
  console.log(`RSK korčuľovanie – strážca beží na ${url}`);
  console.log('Ukončite ho klávesmi Ctrl+C.');
  if (!process.env.NO_OPEN) {
    try {
      if (process.platform === 'win32') {
        spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
      } else if (process.platform === 'darwin') {
        spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
      } else {
        spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
      }
    } catch {
      /* opening the browser is optional */
    }
  }
});
