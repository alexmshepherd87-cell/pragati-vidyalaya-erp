const $ = id => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function post(url, body) {
  try {
    const res = await fetch(url, { method: 'POST', body: JSON.stringify(body) });
    return { ok: res.ok, status: res.status, ...(await res.json()) };
  } catch {
    return { ok: false, error: 'Cannot reach the server' };
  }
}

let state = null, skew = 0, stream = null, synced = false, opening = null, draw = () => {};
const serverNow = () => Date.now() + skew;

// Learn the server's clock. The quickest of a few round trips gives the best estimate,
// so a tablet on slow WiFi still opens the question at the same moment as the others.
async function syncClock() {
  let best = null;
  for (let i = 0; i < 5; i++) {
    try {
      const sent = Date.now();
      const { now } = await (await fetch('/api/time', { cache: 'no-store' })).json();
      const took = Date.now() - sent;
      if (!best || took < best.took) best = { took, skew: now + took / 2 - Date.now() };
    } catch { /* offline: keep the last estimate */ }
  }
  if (best) { skew = best.skew; synced = true; }
}
syncClock();
setInterval(syncClock, 30000);

const counting = () => state?.phase === 'live' && state.role !== 'host' && serverNow() < state.opensAt;

// Draws the screen, holding the question back until the countdown ends.
function show() {
  clearTimeout(opening);
  if (counting()) {
    draw({ ...state, question: null, canAnswer: false, canBuzz: false, countdown: true });
    opening = setTimeout(show, state.opensAt - serverNow());
  } else draw(state);
  tick();
}

// Live updates; the browser reconnects by itself if WiFi drops.
function connect(params, render, onDenied) {
  stream?.close();
  stream = new EventSource('/events?' + new URLSearchParams(params));
  const offline = $('offline');
  draw = render;
  stream.onmessage = e => {
    state = JSON.parse(e.data);
    if (!synced) skew = state.now - Date.now();
    offline?.classList.add('hidden');
    show();
  };
  stream.addEventListener('kicked', () => { stream.close(); onDenied?.(); });
  const current = stream;
  stream.onerror = () => {
    offline?.classList.remove('hidden');
    if (current.readyState === EventSource.CLOSED) {
      setTimeout(() => { if (stream === current) connect(params, render, onDenied); }, 2000);
    }
  };
}

function secondsLeft() {
  if (!state) return null;
  if (counting()) return Math.ceil((state.opensAt - serverNow()) / 1000);
  if (state.phase === 'live') return Math.max(0, Math.ceil((state.deadline - Math.max(serverNow(), state.opensAt)) / 1000));
  if (state.phase === 'paused') return Math.ceil(state.remaining / 1000);
  if (state.phase === 'timeup') return 0;
  return null;
}

function tick() {
  const timer = $('timer');
  if (!timer) return;
  const left = secondsLeft();
  timer.textContent = left === null ? '' : left;
  timer.classList.toggle('low', left !== null && left <= 5);
}
setInterval(tick, 200);

const fullButton = $('full');
if (fullButton) {
  fullButton.onclick = () => document.documentElement.requestFullscreen?.();
  document.addEventListener('fullscreenchange', () => fullButton.classList.toggle('hidden', Boolean(document.fullscreenElement)));
}

// Tablets and TV go full screen on the first tap (browsers do not allow it without one).
addEventListener('click', () => {
  if (!fullButton && !document.body.classList.contains('master')) return;
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.()?.catch(() => {});
}, true);

// Draws the four options. onPick is given only on a tablet.
function drawOptions(box, s, onPick) {
  box.replaceChildren();
  if (!s.question) return;
  s.question.options.forEach((text, i) => {
    const node = el(onPick ? 'button' : 'div', 'option');
    node.append(el('b', '', 'ABCD'[i]), el('span', '', text));
    if (onPick) { node.disabled = !s.canAnswer; node.onclick = () => onPick(i); }
    if (s.myChoice === i) node.classList.add('chosen');
    if (s.pending?.choice === i) node.classList.add('locked');
    if (s.struck?.includes(i)) { node.classList.add('struck'); if (onPick) node.disabled = true; }
    if (s.question.answer === i && s.role !== 'host') node.classList.add('correct');
    if (s.phase === 'revealed' && s.myChoice === i && s.question.answer !== i) node.classList.add('wrong');
    box.append(node);
  });
}
