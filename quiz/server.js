// Quiz server: no dependencies. Run: node server.js
const http = require('http');
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const VERSION = 10; // shown on screen, to tell an old server from a new one
const PORT = Number(process.env.PORT) || 3000;
const PIN = process.env.PIN || String(crypto.randomInt(1000, 10000));
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA, 'state.json');
const PUBLIC = path.join(__dirname, 'public');

const DEFAULTS = {
  teams: Number(process.env.TEAMS) || 5, direct: 10, pass: 5, negative: 0, time: 30, passTime: 15,
  autoPass: true, othersSee: false, tvSee: true, strikeWrong: false,
  buzzPoints: 10, buzzMinus: 5, buzzTime: 20, buzzAnswerTime: 10, externalOnly: false,
  suspense: true,        // the quiz master reveals each tapped answer
  allScore: true,        // open to all: every correct team scores, however late
  countdown: Number(process.env.COUNTDOWN ?? 3), // seconds before every screen shows the question together
};

function fresh(questions, settings, names) {
  return {
    settings: { ...DEFAULTS, ...settings },
    names: names || [1, 2, 3, 4, 5, 6, 7, 8].map(n => 'Team ' + n),
    scores: [0, 0, 0, 0, 0, 0, 0, 0],
    questions,
    qIndex: 0,
    phase: 'ready',        // ready | live | paused | timeup | revealed | done
    mode: 'team',          // team | open | buzzer
    startTeam: 0,          // whose direct question this is
    turn: 0,               // -1 while the buzzers are open
    tried: {},             // team -> choice (null = timed out / passed)
    picks: {},             // open to all: team -> { choice, order }, secret until revealed
    winners: [],
    round: 1,              // changes on every turn, rejects stale taps
    rules: 2,
    opensAt: 0,            // the moment all screens show the question
    deadline: 0, remaining: 0,
    winner: null,
    message: '',
    tokens: {},            // team -> tablet token
    undo: [],
  };
}

const sample = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
let S;
// history-quiz.bat starts with another question file.
const firstQuestions = () => process.env.QUESTIONS
  ? parseQuestions(fs.readFileSync(path.resolve(__dirname, process.env.QUESTIONS), 'utf8'))
  : sample();
try { S = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { S = fresh(firstQuestions()); }
S.settings = { ...DEFAULTS, ...S.settings }; // settings added by newer versions
S.picks ||= {};
if (S.rules !== 2) { S.rules = 2; S.settings.allScore = true; } // older versions scored only the fastest
S.winners ||= [];
while (S.scores.length < 8) { S.scores.push(0); S.names.push('Team ' + S.scores.length); } // saved by a 7-team version

function save() {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(S));
}

const question = () => S.questions[S.qIndex];
const count = () => S.settings.teams;

// ---- game rules ----
function startClock(seconds) {
  S.pending = null;
  S.opensAt = 0;
  S.phase = 'live';
  S.deadline = Date.now() + seconds * 1000;
}

// A question appearing for the first time: count down so that slow tablets start level with fast ones.
function openQuestion(seconds) {
  const lead = S.settings.countdown;
  startClock(seconds + lead);
  if (lead) S.opensAt = Date.now() + lead * 1000;
}
const notOpenYet = () => Date.now() < S.opensAt;

function reveal(message) {
  S.pending = null;
  S.phase = 'revealed';
  S.message = message;
}

function score(team, points, round = S.round) {
  if (!points) return;
  S.undo.push({ team, points, round });
  S.scores[team] += points;
}

// Give the question to the next team that has not had a chance.
function passOn() {
  for (let i = 1; i <= count(); i++) {
    const t = (S.turn + i) % count();
    if (!(t in S.tried)) {
      S.turn = t;
      S.round++;
      startClock(S.settings.passTime);
      return;
    }
  }
  reveal('Nobody got it');
}

// A wrong or missing answer after buzzing: lose points, reopen the buzzers for the rest.
function buzzerMiss(team, why) {
  score(team, -S.settings.buzzMinus);
  S.message = `${S.names[team]} ${why}` + (S.settings.buzzMinus ? ` −${S.settings.buzzMinus}` : '');
  if (Object.keys(S.tried).length >= count()) return reveal(S.message);
  S.turn = -1;
  S.round++;
  startClock(S.settings.buzzTime);
}

// Only the first press that reaches the server wins.
function buzz(team) {
  if (S.mode !== 'buzzer' || S.phase !== 'live' || notOpenYet() || Date.now() > S.deadline) return false;
  if (S.turn !== -1 || team in S.tried) return false;
  S.turn = team;
  S.round++;
  S.message = `🔔 ${S.names[team]} pressed first!`;
  startClock(S.settings.buzzAnswerTime);
  return true;
}

function answer(team, choice) {
  if (S.phase !== 'live' || notOpenYet() || Date.now() > S.deadline) return false;
  if (S.mode !== 'open' && team !== S.turn) return false;
  if (team in S.tried || team in S.picks) return false;
  if (S.mode === 'open') {
    S.picks[team] = { choice, order: Object.keys(S.picks).length + 1 };
    if (Object.keys(S.picks).length + Object.keys(S.tried).length >= count()) closeOpen('All answers are in');
    return true;
  }
  if (!S.settings.suspense) { judge(team, choice); return true; }
  S.pending = { team, choice };
  S.phase = 'locked';
  S.message = `${S.names[team]} has locked ${'ABCD'[choice]}`;
  return true;
}

function judge(team, choice) {
  const direct = Object.keys(S.tried).length === 0;
  S.pending = null;
  S.tried[team] = choice;
  if (choice === question().answer) {
    S.winner = team;
    S.winners = [team];
    const points = S.mode === 'buzzer' ? S.settings.buzzPoints : direct ? S.settings.direct : S.settings.pass;
    score(team, points);
    return reveal(`${S.names[team]} is correct! +${points}`);
  }
  S.wrong = { choice, at: Date.now() };
  if (S.mode === 'buzzer') return buzzerMiss(team, 'is wrong');
  score(team, -S.settings.negative);
  S.message = `${S.names[team]} is wrong`;
  passOn();
}

// Open to all: no more taps; wait for the quiz master, or score straight away.
function closeOpen(message) {
  if (!Object.keys(S.picks).length) return reveal(message);
  if (!S.settings.suspense) return judgeOpen();
  S.phase = 'locked';
  S.message = message;
}

function judgeOpen() {
  const points = Object.keys(S.tried).length ? S.settings.pass : S.settings.direct;
  S.winners = [];
  const fastestFirst = Object.keys(S.picks).map(Number).sort((a, b) => S.picks[a].order - S.picks[b].order);
  for (const team of fastestFirst) {
    const { choice } = S.picks[team];
    S.tried[team] = choice;
    if (choice !== question().answer) score(team, -S.settings.negative);
    else if (S.settings.allScore || !S.winners.length) { S.winners.push(team); score(team, points); }
  }
  S.winner = S.winners[0] ?? null;
  const names = S.winners.map(t => S.names[t]).join(', ');
  reveal(S.winners.length ? `${names} ${S.winners.length > 1 ? 'are' : 'is'} correct! +${points}` : 'Nobody got it');
}

function timeUp() {
  if (S.mode === 'buzzer') {
    if (S.turn === -1) return reveal('Time is up');
    S.tried[S.turn] = null;
    return buzzerMiss(S.turn, 'did not answer');
  }
  if (S.mode === 'open') return closeOpen('Time is up');
  S.message = `${S.names[S.turn]}: time is up`;
  S.tried[S.turn] = null;
  if (S.settings.autoPass) passOn();
  else S.phase = 'timeup';
}

function prepare(index) {
  S.qIndex = index;
  S.phase = 'ready';
  S.tried = {};
  S.pending = S.wrong = null;
  S.picks = {};
  S.winners = [];
  S.winner = null;
  S.message = '';
  S.turn = S.startTeam;
  S.round++;
}

// ---- question import ----
// Blocks separated by blank lines: question line, then 4 options; * marks the correct one.
function parseQuestions(text) {
  const blocks = String(text).replace(/\r/g, '').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  if (!blocks.length) throw new Error('No questions found');
  return blocks.map((block, n) => {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    const fail = why => { throw new Error(`Question ${n + 1}: ${why}`); };
    if (lines.length !== 5) fail('needs a question line and 4 options');
    let correct = -1;
    const options = lines.slice(1).map((line, i) => {
      if (line.startsWith('*')) {
        if (correct >= 0) fail('has more than one *');
        correct = i;
      }
      return line.replace(/^\*\s*/, '').replace(/^[A-Da-d][).]\s*/, '');
    });
    if (correct < 0) fail('put * before the correct answer');
    return { q: lines[0], options, answer: correct };
  });
}

// Ready-made question sets that the laptop can load with one press.
const SETS = {
  history1: 'history-quiz/app-round1.txt',
  history7: 'history-quiz/app-round7-buzzer.txt',
};

// ---- host commands ----
const inTeams = t => Number.isInteger(t) && t >= 0 && t < count();
const commands = {
  startTeam({ team }) {
    if (S.phase !== 'ready' || !inTeams(team)) return;
    S.startTeam = S.turn = team;
  },
  start({ mode, team }) {
    if (S.phase !== 'ready') return;
    S.mode = mode === 'open' ? 'open' : 'team';
    if (inTeams(team)) S.startTeam = team;
    S.turn = S.startTeam;
    S.picks = {};
    S.round++;
    openQuestion(S.settings.time);
  },
  buzzer() {
    if (S.phase !== 'ready') return;
    S.mode = 'buzzer';
    S.turn = -1;
    S.round++;
    openQuestion(S.settings.buzzTime);
  },
  pause() {
    if (S.phase !== 'live') return;
    S.remaining = Math.max(0, S.deadline - Date.now());
    S.lead = Math.max(0, S.opensAt - Date.now());
    S.phase = 'paused';
  },
  resume() {
    if (S.phase !== 'paused') return;
    S.deadline = Date.now() + S.remaining;
    S.opensAt = S.lead ? Date.now() + S.lead : 0;
    S.phase = 'live';
  },
  pass() {
    if (S.mode !== 'team' || !['live', 'paused', 'timeup'].includes(S.phase)) return;
    if (!(S.turn in S.tried)) S.tried[S.turn] = null;
    passOn();
  },
  openAll() {
    if (S.mode !== 'team' || !['live', 'paused', 'timeup'].includes(S.phase)) return;
    S.tried[S.turn] ??= null;
    S.picks = {};
    if (Object.keys(S.tried).length >= count()) return reveal('Nobody got it');
    S.mode = 'open';
    S.round++;
    openQuestion(S.settings.passTime);
  },
  reveal() {
    if (S.mode === 'open' && Object.keys(S.picks).length && ['live', 'locked', 'paused', 'timeup'].includes(S.phase)) return judgeOpen();
    if (S.phase === 'locked') return judge(S.pending.team, S.pending.choice);
    if (['ready', 'live', 'paused', 'timeup'].includes(S.phase)) reveal('');
  },
  next() {
    if (S.phase === 'done') return;
    // A buzzer question does not use up anyone's turn.
    if (S.phase !== 'ready' && S.mode !== 'buzzer') S.startTeam = (S.startTeam + 1) % count();
    if (S.qIndex + 1 >= S.questions.length) { S.phase = 'done'; S.message = ''; return; }
    prepare(S.qIndex + 1);
  },
  previous() {
    if (S.phase === 'done') prepare(S.questions.length - 1);
    else if (S.qIndex > 0) prepare(S.qIndex - 1);
  },
  undo() {
    // Takes back everything one reveal gave, which can be several teams in open to all.
    const last = S.undo.pop();
    if (!last) return;
    S.scores[last.team] -= last.points;
    while (last.round != null && S.undo.at(-1)?.round === last.round) {
      const more = S.undo.pop();
      S.scores[more.team] -= more.points;
    }
  },
  adjust({ team, points }) {
    if (inTeams(team) && Number.isFinite(points)) score(team, points, null);
  },
  settings({ settings, names }) {
    const limits = { teams: [2, 8], direct: [0, 1000], pass: [0, 1000], negative: [0, 1000], time: [5, 600], passTime: [5, 600],
      buzzPoints: [0, 1000], buzzMinus: [0, 1000], buzzTime: [5, 600], buzzAnswerTime: [3, 600], countdown: [0, 10] };
    for (const [key, value] of Object.entries(settings || {})) {
      if (key in limits) {
        const [min, max] = limits[key];
        if (Number.isFinite(value)) S.settings[key] = Math.min(max, Math.max(min, Math.round(value)));
      } else if (key in DEFAULTS) S.settings[key] = Boolean(value);
    }
    if (Array.isArray(names)) names.slice(0, 8).forEach((n, i) => { if (String(n).trim()) S.names[i] = String(n).trim().slice(0, 30); });
    if (S.startTeam >= count()) S.startTeam = 0;
    if (S.turn >= count()) prepare(S.qIndex);
  },
  loadSet({ set }) {
    let questions;
    if (set === 'sample') questions = sample();
    else if (Object.hasOwn(SETS, set)) questions = parseQuestions(fs.readFileSync(path.join(__dirname, SETS[set]), 'utf8'));
    else throw new Error('No such question set');
    S.questions = questions;
    S.startTeam = 0;
    prepare(0);
  },
  load({ text }) {
    const questions = parseQuestions(text);
    S.questions = questions;
    S.startTeam = 0;
    prepare(0);
  },
  restart() {
    const tokens = S.tokens;
    S = fresh(S.questions, S.settings, S.names);
    S.tokens = tokens;
    S.round = Date.now();
  },
  release({ team }) { delete S.tokens[team]; },
};
const LOCKED_WHILE_RUNNING = ['settings', 'load', 'loadSet', 'restart', 'previous', 'next'];

// ---- what each screen is allowed to see ----
function view(client) {
  const running = ['live', 'locked', 'paused', 'timeup'].includes(S.phase);
  const revealed = S.phase === 'revealed';
  const base = {
    role: client.role, version: VERSION, now: Date.now(), phase: S.phase, mode: S.mode, turn: S.turn, round: S.round,
    deadline: S.deadline, opensAt: S.opensAt, remaining: S.remaining, message: S.message, winner: S.winner,
    teams: count(), names: S.names.slice(0, count()), scores: S.scores.slice(0, count()),
    number: S.qIndex + 1, total: S.questions.length,
    pending: S.pending || null, winners: S.winners,
    answered: Object.keys(S.picks).map(Number),
    wrong: S.wrong && Date.now() - S.wrong.at < 2500 ? S.wrong.choice : null,
  };
  const q = question();
  const show = { q: q.q, options: q.options };
  if (client.role === 'host') {
    return {
      ...base, question: { ...show, answer: q.answer }, tried: S.tried, picks: S.picks, startTeam: S.startTeam,
      settings: S.settings, allNames: S.names, joined: Object.keys(S.tokens).map(Number),
      online: [...clients].filter(c => c.role === 'team').map(c => c.team),
      hasTV: [...clients].some(c => c.role === 'tv'), canUndo: S.undo.length > 0,
    };
  }
  const struck = S.settings.strikeWrong && running
    ? Object.values(S.tried).filter(c => c !== null) : [];
  let visible;
  if (client.role === 'tv') {
    base.picks = revealed ? S.picks : {}; // choices stay secret until the reveal
    visible = revealed || (running && (S.mode !== 'team' || S.settings.tvSee));
  } else {
    const mine = running && (S.mode === 'open' || S.turn === client.team);
    const buzzing = S.mode === 'buzzer';
    visible = revealed || mine || (running && (buzzing || S.settings.othersSee));
    base.team = client.team;
    base.myChoice = S.pending?.team === client.team ? S.pending.choice : S.picks[client.team]?.choice ?? S.tried[client.team] ?? null;
    // A tablet never sees what another team tapped.
    if (S.pending && S.pending.team !== client.team) {
      base.pending = { team: S.pending.team };
      base.message = `${S.names[S.pending.team]} has locked an answer`;
    }
    base.canAnswer = S.phase === 'live' && mine && !(client.team in S.tried) && !(client.team in S.picks);
    base.canBuzz = buzzing && S.phase === 'live' && S.turn === -1 && !(client.team in S.tried);
    base.externalOnly = S.settings.externalOnly;
  }
  return {
    ...base, struck,
    question: visible ? { ...show, answer: revealed ? q.answer : null } : null,
  };
}

// ---- addresses and PIN ----
// Tailscale always uses 100.64.0.0 - 100.127.255.255.
const isTailscale = ip => { const [a, b] = ip.split('.').map(Number); return a === 100 && b >= 64 && b <= 127; };
function addresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter(n => n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.'))
    .map(n => ({ type: isTailscale(n.address) ? 'Tailscale' : 'WiFi', url: `http://${n.address}:${PORT}` }))
    .sort((a, b) => b.type.localeCompare(a.type));
}

// Five wrong PINs from one device block it for a minute, so the PIN cannot be guessed.
const guesses = new Map();
const locked = req => (guesses.get(req.socket.remoteAddress)?.until || 0) > Date.now();
function pinOk(req, pin) {
  if (locked(req)) return false;
  const ip = req.socket.remoteAddress;
  if (pin === PIN) { guesses.delete(ip); return true; }
  const entry = guesses.get(ip) || { fails: 0, until: 0 };
  if (++entry.fails >= 5) { entry.fails = 0; entry.until = Date.now() + 60000; }
  guesses.set(ip, entry);
  return false;
}

// ---- transport: server-sent events + POST ----
const clients = new Set();
const send = c => c.res.write(`data: ${JSON.stringify(view(c))}\n\n`);
const broadcast = () => clients.forEach(send);
// A released or removed tablet must stop receiving updates.
function dropReleased() {
  for (const c of clients) {
    if (c.role === 'team' && teamOf(c.token) !== c.team) {
      clients.delete(c);
      c.res.end('event: kicked\ndata: {}\n\n');
    }
  }
}
function changed() { dropReleased(); save(); broadcast(); }

setInterval(() => {
  if (S.phase === 'live' && Date.now() >= S.deadline) { timeUp(); changed(); }
}, 100);
setInterval(() => clients.forEach(c => c.res.write(': ping\n\n')), 15000);

const teamOf = token => {
  const hit = Object.entries(S.tokens).find(([, t]) => t === token);
  return hit && Number(hit[0]) < count() ? Number(hit[0]) : null;
};

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.mp3': 'audio/mpeg', '.webmanifest': 'application/manifest+json' };
function reply(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function api(route, body, req, res) {
  if (route === '/api/join') {
    const team = body.team;
    if (!inTeams(team)) return reply(res, 400, { error: 'No such team' });
    if (S.tokens[team]) return reply(res, 409, { error: 'This team is already on another tablet. Ask the quiz master to press Release.' });
    S.tokens[team] = crypto.randomBytes(12).toString('hex');
    reply(res, 200, { token: S.tokens[team] });
    return changed();
  }
  if (route === '/api/answer') {
    const team = teamOf(body.token);
    if (team === null) return reply(res, 403, { error: 'Please join again' });
    if (body.round !== S.round || ![0, 1, 2, 3].includes(body.choice) || !answer(team, body.choice)) {
      return reply(res, 409, { error: 'Answers are not accepted now' });
    }
    reply(res, 200, { ok: true });
    return changed();
  }
  if (route === '/api/buzz') {
    const team = teamOf(body.token);
    if (team === null) return reply(res, 403, { error: 'Please join again' });
    if (body.round !== S.round || !buzz(team)) return reply(res, 409, { error: 'Too late' });
    reply(res, 200, { ok: true });
    return changed();
  }
  if (route === '/api/host') {
    if (!pinOk(req, body.pin)) return reply(res, 403, { error: locked(req) ? 'Too many wrong PINs. Wait 1 minute.' : 'Wrong PIN' });
    if (!Object.hasOwn(commands, body.command || '')) {
      return body.command ? reply(res, 400, { error: 'Unknown command' }) : reply(res, 200, { ok: true });
    }
    if (LOCKED_WHILE_RUNNING.includes(body.command) && ['live', 'locked', 'paused', 'timeup'].includes(S.phase)) {
      return reply(res, 409, { error: 'Not while a question is running. Press Show Answer first.' });
    }
    try { commands[body.command](body); } catch (e) { return reply(res, 400, { error: e.message }); }
    reply(res, 200, { ok: true });
    return changed();
  }
  reply(res, 404, { error: 'Not found' });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  if (req.method === 'POST') {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', d => { raw += d; if (raw.length > 500000) req.destroy(); });
    req.on('end', () => {
      let body;
      try { body = JSON.parse(raw); } catch { body = null; }
      if (!body || typeof body !== 'object') return reply(res, 400, { error: 'Bad request' });
      api(url.pathname, body, req, res);
    });
    return;
  }
  if (url.pathname === '/events') {
    const role = url.searchParams.get('role');
    let client;
    if (role === 'tv') client = { role, res };
    else if (role === 'host' && pinOk(req, url.searchParams.get('pin'))) client = { role, res };
    else if (role === 'team' && teamOf(url.searchParams.get('token')) !== null) {
      client = { role, res, team: teamOf(url.searchParams.get('token')), token: url.searchParams.get('token') };
    } else {
      // Only this message makes a screen forget its seat or PIN.
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.end('event: kicked\ndata: {}\n\n');
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    clients.add(client);
    req.on('close', () => { clients.delete(client); broadcast(); });
    return broadcast();
  }
  if (url.pathname === '/api/time') return reply(res, 200, { now: Date.now() });
  if (url.pathname === '/api/teams') {
    return reply(res, 200, { names: S.names.slice(0, count()), joined: Object.keys(S.tokens).map(Number) });
  }
  if (url.pathname === '/api/addresses') return reply(res, 200, { addresses: addresses() });
  const pages = { '/master': 'host.html', '/join': 'join.html', '/': 'index.html', '/host': 'host.html', '/team': 'team.html', '/tv': 'tv.html' };
  // Tablet keyboards like to type "/Team" or "/team/".
  const route = url.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const file = path.join(PUBLIC, path.basename(pages[route] || route));
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<meta name="viewport" content="width=device-width"><h2>Page not found</h2>' +
        '<p style="font-size:1.5em"><a href="/team">Team tablet</a> | <a href="/tv">TV</a> | <a href="/host">Quiz master</a></p>');
    }
    res.writeHead(200, { 'Content-Type': `${TYPES[path.extname(file)] || 'application/octet-stream'}; charset=utf-8` });
    res.end(data);
  });
});

server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `\n  STOP: an OLD quiz server is still running, so this new one did not start.\n  Close the other black window (or restart the laptop), then try again.\n` : e.message);
  process.exit(1);
});
server.listen(PORT, () => {
  const list = addresses();
  for (const { type, url } of list.length ? list : [{ type: 'This computer only', url: `http://localhost:${PORT}` }]) {
    console.log(`  ${type}`);
    console.log(`    Tablets : ${url}/team`);
    console.log(`    TV      : ${url}/tv`);
    console.log(`    Master  : ${url}/master`);
    console.log(`    Laptop  : ${url}/host\n`);
  }
  console.log(`  QR codes to join: http://localhost:${PORT}/join`);
  console.log(`  Quiz server version ${VERSION}`);
  // Opened from here so that the browser never shows an old server by mistake.
  if (process.env.OPEN_BROWSER && process.platform === 'win32') exec(`start http://localhost:${PORT}/host`);
  console.log(`  Quiz master PIN: ${PIN}\n`);
});
