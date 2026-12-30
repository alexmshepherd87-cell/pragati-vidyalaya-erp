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

let state = null, skew = 0, stream = null;

// Live updates; the browser reconnects by itself if WiFi drops.
function connect(params, render, onDenied) {
  stream?.close();
  stream = new EventSource('/events?' + new URLSearchParams(params));
  const offline = $('offline');
  stream.onmessage = e => {
    state = JSON.parse(e.data);
    skew = state.now - Date.now();
    offline?.classList.add('hidden');
    render(state);
    tick();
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
  if (state.phase === 'live') return Math.max(0, Math.ceil((state.deadline - Date.now() - skew) / 1000));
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
