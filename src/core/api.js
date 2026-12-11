'use strict';
// The small HTTP API the Roblox script uses to load and save player data.
//   GET  /health
//   GET  /player/:id[?claim=1]   the player's saved JSON (404 if none); claim=1 locks them to the script
//   PUT  /player/:id             {"data":{...},"applied":[opIds],"final":bool} save from the script
//   POST /poll                   {"ids":[...]} keeps those players locked to the script and
//                                returns bot edits (ops) it has not applied yet
//   PUT  /file/:name             raw JSON for botdata, settings, tax or crime (next to the players folder)
//   GET  /file/:name             settings, tax or crime, only if the bot changed it since the script's last copy
//   POST /link                 {"code","robloxId","name"} finishes a /link started in Discord
// Every request needs the header  Authorization: Bearer <API_TOKEN>.

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const SHARED_FILES = new Set(['botdata', 'settings', 'tax', 'crime', 'limited']);

// When each shared file was last in step with the script (its modified time right
// after the script uploaded it or fetched it). Kept on disk so a restart remembers.
const STAMP_FILE = path.join(__dirname, '..', '..', 'data', 'file-stamps.json');
let stamps = {};
try {
  stamps = JSON.parse(fs.readFileSync(STAMP_FILE, 'utf8')) || {};
} catch (error) {
  stamps = {};
}

function setStamp(name, file) {
  try {
    stamps[name] = fs.statSync(file).mtimeMs;
    fs.mkdirSync(path.dirname(STAMP_FILE), { recursive: true });
    fs.writeFileSync(STAMP_FILE, JSON.stringify(stamps));
  } catch (error) {
    console.warn('Could not save file-stamps.json:', error.message);
  }
}
const store = require('./store');
const host = require('./host');

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(text);
}

function start({ port, token, onLinked }) {
  if (!token || token === 'change-me-to-a-long-random-string') {
    console.warn('WARNING: API_TOKEN is not set to a private value. Anyone who can reach the port can edit data.');
  }

  const server = http.createServer(async (req, res) => {
    try {
      const auth = req.headers.authorization || '';
      if (!safeEqual(auth, `Bearer ${token}`)) return send(res, 401, { error: 'unauthorized' });

      const url = new URL(req.url, 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);

      if (req.method === 'GET' && parts[0] === 'health') return send(res, 200, { ok: true });

      if (parts[0] === 'player' && /^\d+$/.test(parts[1] || '')) {
        const id = parts[1];

        if (req.method === 'GET') {
          if (url.searchParams.get('claim') === '1') {
            store.lock(id);
            store.clearPending(id); // the file already contains every bot edit
          }
          const data = store.readPlayer(id);
          return data ? send(res, 200, data) : send(res, 404, { error: 'no data' });
        }

        if (req.method === 'PUT') {
          const body = JSON.parse(await readBody(req));
          if (!body || typeof body.data !== 'object' || body.data === null || Array.isArray(body.data)) {
            return send(res, 400, { error: 'bad data' });
          }
          // Bot edits the script has not applied yet are added to what it saved.
          store.mergePending(id, body.data, Array.isArray(body.applied) ? body.applied : [], body.final === true);
          store.writePlayer(id, body.data);
          if (body.final) store.unlock(id);
          else store.lock(id);
          return send(res, 200, { ok: true });
        }
      }

      // The script asks every few seconds: keeps these players locked to it and
      // returns bot edits (ops) it has not applied yet.
      if (req.method === 'POST' && (parts[0] === 'poll' || parts[0] === 'heartbeat')) {
        const body = JSON.parse(await readBody(req));
        const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).filter((id) => /^\d+$/.test(id));
        for (const id of ids) store.lock(id);
        // Host channel: the script sends its rigging snapshot and the results of
        // commands it ran, and gets new commands from the admins in return.
        if (body.rig && typeof body.rig === 'object') host.setRig(body.rig);
        if (Array.isArray(body.done)) host.complete(body.done);
        host.seen();
        return send(res, 200, { ok: true, ops: store.pendingFor(ids), commands: host.take(), mayor: require('./mayor').summary(), activity: require('./activity').recent(), staff: require('./staff').robloxIds() });
      }

      // A hosted bot cannot read the script's files, so the script uploads the
      // shared ones (the game data export and the lottery, tax and crime state).
      if (parts[0] === 'file' && SHARED_FILES.has(parts[1] || '')) {
        const name = parts[1];
        const file = path.join(store.PLAYERS_DIR, '..', `${name}.json`);
        if (req.method === 'PUT') {
          const text = await readBody(req, 16 * 1024 * 1024);
          JSON.parse(text); // refuse anything that is not JSON
          const temp = `${file}.api.tmp`;
          fs.writeFileSync(temp, text);
          fs.renameSync(temp, file);
          setStamp(name, file);
          return send(res, 200, { ok: true });
        }
        // The script asks for a file when it starts. It only gets it if the bot
        // changed it itself (while the script was offline) since the last copy
        // the script uploaded or fetched. Otherwise the script's own file is newer.
        if (req.method === 'GET' && name !== 'botdata') {
          let stat = null;
          try {
            stat = fs.statSync(file);
          } catch (error) {
            return send(res, 404, { error: 'no file' });
          }
          if (stat.mtimeMs <= (stamps[name] || 0) + 1) return send(res, 404, { error: 'unchanged' });
          const text = fs.readFileSync(file, 'utf8');
          setStamp(name, file);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(text);
        }
      }

      if (req.method === 'POST' && parts[0] === 'link') {
        const body = JSON.parse(await readBody(req));
        const result = store.redeemCode(body.code || '', body.robloxId, body.name);
        if (result.ok && onLinked) onLinked(result.discordId, String(body.robloxId), body.name);
        return send(res, result.ok ? 200 : 400, result);
      }

      return send(res, 404, { error: 'not found' });
    } catch (error) {
      console.error('API error:', error.message);
      return send(res, 400, { error: 'bad request' });
    }
  });

  // API_HOST=0.0.0.0 makes the API reachable from other machines (a hosted bot).
  // Every request still needs the Bearer API_TOKEN.
  const bindHost = process.env.API_HOST || '127.0.0.1';
  server.listen(port, bindHost, () => console.log(`Sync API listening on http://${bindHost}:${port}`));
  return server;
}

module.exports = { start };
