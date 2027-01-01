// One page, two modes. With the laptop server behind it, it can use a USB camera,
// save to disk and print. On any static host it is a phone booth: everything
// happens in the browser and photos never leave the device.
const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = 4;
const COLORS = { white: '#ffffff', black: '#111111', blue: '#1c39d6', pink: '#ff9ec7', yellow: '#ffd21f' };

const defaults = { event: '', color: 'white', seconds: '3', camera: '', preview: 'usb', lead: '500', printTo: '', copies: '1' };
let saved = {};
try { saved = JSON.parse(localStorage.getItem('booth') || '{}'); } catch {}
const settings = { ...defaults, ...saved };
// A host can share a preset link: ?event=Sam%20%26%20Alex&color=pink
const params = new URLSearchParams(location.search);
if (params.has('event')) settings.event = params.get('event').slice(0, 40);
if (COLORS[params.get('color')]) settings.color = params.get('color');

let laptop = null;      // server status, or null in phone mode
let devices = [];       // browser cameras
let stream = null;
let facing = 'user';
let shots = [];         // loaded images
let session = null;
let stripBlob = null;
let idleTimer = null;
let previewRun = 0;

const eventName = () => settings.event.trim() || 'Happy New Year';
const usbSelected = () => settings.camera === 'usb';
const usbPreview = () => usbSelected() && settings.preview === 'usb' && laptop?.camera?.canPreview;
const setState = (s) => { document.body.dataset.state = s; };
const persist = () => { try { localStorage.setItem('booth', JSON.stringify(settings)); } catch {} };

async function api(path, options) {
  const res = await fetch(`api/${path}`, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'The laptop did not respond.');
  return data;
}

async function loadStatus() {
  // Only the laptop server lives on localhost; skip the request on a phone.
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) return;
  try { const s = await api('status'); laptop = s.booth ? s : null; } catch { laptop = null; }
}

// ---------- preview ----------
function notice(text) { $('notice').textContent = text || ''; $('notice').hidden = !text; }

function cameraError(err) {
  if (!navigator.mediaDevices) return 'Open this page over https to use the camera.';
  if (err?.name === 'NotAllowedError') return 'Camera access is blocked. Allow the camera for this page in your browser, then reload.';
  if (err?.name === 'NotFoundError') return 'No camera found.';
  if (err?.name === 'NotReadableError') return 'Another app is using the camera. Close it, then reload.';
  return 'The camera could not start. Reload to try again.';
}

function stopStream() { stream?.getTracks().forEach((t) => t.stop()); stream = null; $('video').srcObject = null; }

async function startPreview() {
  const run = ++previewRun;
  const video = $('video'), live = $('live');
  notice('');
  if (usbPreview()) {
    stopStream();
    video.hidden = true; live.hidden = false; live.className = 'mirror';
    let retries = 2; // cameras are sometimes slow to answer
    live.onerror = async () => {
      if (retries-- > 0) {
        await wait(1000);
        if (run === previewRun) live.src = `api/live?t=${Date.now()}`;
      } else if (run === previewRun) notice('No picture from the USB camera. Check that it is on and in PC Remote mode, then press Settings and Done.');
    };
    live.src = `api/live?t=${Date.now()}`;
    return;
  }
  live.onerror = null; live.removeAttribute('src'); live.hidden = true; video.hidden = false;
  const id = usbSelected() ? (settings.preview === 'usb' ? '' : settings.preview) : settings.camera;
  if (stream?.active && stream.boothKey === `${id}|${facing}`) return;
  stopStream();
  const size = { width: { ideal: 3840 }, height: { ideal: 2160 } };
  try {
    let next;
    try {
      next = await navigator.mediaDevices.getUserMedia({ audio: false, video: id ? { deviceId: { exact: id }, ...size } : { facingMode: facing, ...size } });
    } catch (err) {
      if (!id || !['OverconstrainedError', 'NotFoundError'].includes(err.name)) throw err;
      next = await navigator.mediaDevices.getUserMedia({ audio: false, video: size }); // the saved camera was unplugged
    }
    if (run !== previewRun) { next.getTracks().forEach((t) => t.stop()); return; }
    stream = next;
    stream.boothKey = `${id}|${facing}`;
    video.srcObject = stream;
    video.className = stream.getVideoTracks()[0].getSettings().facingMode === 'environment' ? '' : 'mirror';
    await video.play().catch(() => {});
    devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    $('flip').hidden = !(matchMedia('(pointer: coarse)').matches && devices.length > 1 && !settings.camera);
  } catch (err) {
    if (run === previewRun) notice(cameraError(err));
  }
}

// ---------- taking photos ----------
const toBlob = (canvas) => new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('Could not make the photo.'))), 'image/jpeg', 0.93));

async function loadImage(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

function upload(name, blob) {
  return api(`save?session=${session}&name=${name}`, { method: 'POST', body: blob });
}

async function grabFrame(index) {
  const video = $('video');
  if (!video.videoWidth) throw new Error('The camera is not ready yet.');
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0);
  const blob = await toBlob(canvas);
  if (laptop) await upload(`shot-${index}`, blob);
  return loadImage(URL.createObjectURL(blob));
}

async function takeShot(index) {
  const total = Number(settings.seconds) * 1000;
  const lead = usbSelected() ? Math.min(Number(settings.lead), total) : 0;
  const end = performance.now() + total;
  let pending = null;
  const fire = () => {
    pending = api(`capture?session=${session}&index=${index}`, { method: 'POST' }).then((r) => loadImage(r.url));
    pending.catch(() => {}); // handled when awaited below
  };
  for (let left = total; left > 0; left = end - performance.now()) {
    $('count').textContent = Math.ceil(left / 1000);
    if (usbSelected() && !pending && left <= lead) fire();
    await wait(Math.min(50, left));
  }
  $('count').textContent = '';
  $('flash').classList.add('on'); // a white screen also lights faces
  try {
    if (usbSelected()) { if (!pending) fire(); return await pending; }
    await wait(180);
    return await grabFrame(index);
  } finally { $('flash').classList.remove('on'); }
}

function drawSlots(next = 0) {
  $('slots').replaceChildren(...Array.from({ length: SHOTS }, (_, i) => {
    const li = document.createElement('li');
    if (shots[i]) { const img = new Image(); img.src = shots[i].src; img.alt = `Photo ${i + 1}`; li.append(img); }
    if (i + 1 === next) li.className = 'next';
    return li;
  }));
}

function clearShots() {
  shots.forEach((s) => { if (s.src.startsWith('blob:')) URL.revokeObjectURL(s.src); });
  shots = []; session = null; stripBlob = null;
}

async function shoot() {
  if (document.body.dataset.state !== 'idle') return;
  if (!$('notice').hidden) { await startPreview(); return; }
  clearShots();
  setState('shooting');
  try {
    if (laptop) session = (await api('session', { method: 'POST' })).session;
    for (let i = 1; i <= SHOTS; i++) {
      drawSlots(i);
      $('status').textContent = `Photo ${i} of ${SHOTS}`;
      shots.push(await takeShot(i));
      drawSlots();
      if (i < SHOTS) await wait(900);
    }
    $('status').textContent = 'Making your strip';
    document.querySelector('[name=look][value=color]').checked = true;
    await renderStrip();
    $('status').textContent = '';
    showResult();
  } catch (err) {
    clearShots(); drawSlots();
    $('count').textContent = '';
    setState('idle');
    $('status').textContent = err.message;
    startPreview();
  }
}

// ---------- the strip: four square photos with an even border, 6 inches tall at 300 dpi ----------
const STRIP = { width: 460, height: 1800, border: 35, photo: 390, gap: 18 };
function drawCover(ctx, img, x, y, w, h) {
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const sw = w / scale, sh = h / scale;
  ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
}

function grayscale(ctx, x, y, w, h) {
  const data = ctx.getImageData(x, y, w, h);
  const d = data.data;
  for (let i = 0; i < d.length; i += 4) {
    const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = d[i + 1] = d[i + 2] = (l - 128) * 1.12 + 132;
  }
  ctx.putImageData(data, x, y);
}

function composeStrip(bw) {
  const canvas = document.createElement('canvas');
  canvas.width = STRIP.width; canvas.height = STRIP.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = COLORS[settings.color] || COLORS.white;
  ctx.fillRect(0, 0, STRIP.width, STRIP.height);
  shots.forEach((img, i) => {
    const { border: x, photo } = STRIP;
    const y = STRIP.border + i * (photo + STRIP.gap);
    drawCover(ctx, img, x, y, photo, photo);
    if (bw) grayscale(ctx, x, y, photo, photo);
  });
  ctx.fillStyle = ['black', 'blue'].includes(settings.color) ? '#fff' : '#5c1128';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const font = '"Futura", "Jost", "Century Gothic", system-ui, sans-serif';
  let size = 60;
  do { ctx.font = `700 ${size}px ${font}`; size -= 2; } while (ctx.measureText(eventName()).width > STRIP.photo && size > 18);
  ctx.fillText(eventName(), STRIP.width / 2, 1704);
  ctx.font = `500 24px ${font}`;
  ctx.fillText(new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }), STRIP.width / 2, 1753);
  return canvas;
}

let renderRun = 0;
async function renderStrip() {
  const run = ++renderRun;
  const strip = composeStrip(document.querySelector('[name=look]:checked').value === 'bw');
  const blob = await toBlob(strip);
  if (run !== renderRun) return;
  stripBlob = blob;
  URL.revokeObjectURL($('strip').src);
  $('strip').src = URL.createObjectURL(blob);
  if (laptop) {
    const sheet = document.createElement('canvas');
    sheet.width = 1200; sheet.height = 1800;
    const ctx = sheet.getContext('2d');
    ctx.fillStyle = COLORS[settings.color] || COLORS.white;
    ctx.fillRect(0, 0, 1200, 1800);
    for (const left of [0, 600]) ctx.drawImage(strip, left + (600 - STRIP.width) / 2, 0);
    await upload('strip', blob);
    await upload('print', await toBlob(sheet));
  }
}

function showResult() {
  $('result-status').textContent = laptop ? 'Saved on this laptop.' : '';
  $('print').hidden = !(laptop && settings.printTo);
  $('print').disabled = false;
  $('share').hidden = Boolean(laptop);
  setState('result');
  stayAwake();
}

function reset() {
  clearTimeout(idleTimer);
  clearShots(); drawSlots();
  $('status').textContent = '';
  setState('idle');
  startPreview();
}

// On the laptop, go back to the start for the next guests.
function stayAwake() {
  clearTimeout(idleTimer);
  if (laptop && document.body.dataset.state === 'result') idleTimer = setTimeout(reset, 60000);
}

async function share() {
  const file = new File([stripBlob], 'photobooth.jpg', { type: 'image/jpeg' });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (err) { if (err.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = $('strip').src; a.download = file.name; a.click();
  $('result-status').textContent = 'Strip downloaded.';
}

async function print() {
  $('print').disabled = true;
  $('result-status').textContent = 'Sending to the printer';
  try {
    await api(`print?session=${session}&printer=${encodeURIComponent(settings.printTo)}&copies=${settings.copies}`, { method: 'POST' });
    $('result-status').textContent = 'Printing. Collect your strips at the printer.';
  } catch (err) {
    $('result-status').textContent = err.message;
    $('print').disabled = false;
  }
}

// ---------- settings ----------
function options(select, items, value) {
  select.replaceChildren(...items.map(([v, text]) => new Option(text, v)));
  select.value = value;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}

function fillSettings() {
  $('s-event').value = settings.event;
  for (const input of $('s-colors').children) input.checked = input.value === settings.color;
  for (const key of ['seconds', 'lead', 'copies']) $(`s-${key}`).value = settings[key];
  const cams = devices.filter((d) => d.deviceId).map((d, i) => [d.deviceId, d.label || `Camera ${i + 1}`]);
  const usb = laptop?.camera;
  options($('s-camera'), [
    ['', laptop ? 'Built-in or default camera' : 'Phone camera'],
    ...(usb?.canCapture ? [['usb', `${usb.model} (USB)`]] : []), ...cams,
  ], settings.camera);
  options($('s-preview'), [...(usb?.canPreview ? [['usb', 'The USB camera']] : [['', 'Built-in or default camera']]), ...cams], settings.preview);
  options($('s-printTo'), [['', 'Off, just save'], ...(laptop?.printers || []).map((p) => [p, p.replaceAll('_', ' ')])], settings.printTo);
  $('print-only').hidden = !$('s-printTo').value;
  $('laptop-only').hidden = !laptop;
  $('usb-hint').textContent = !laptop ? ''
    : !laptop.installed ? 'To use the Sony over USB, install gphoto2 (see the README).'
    : !usb ? 'No USB camera found. Turn it on, connect it, and set USB Connection to PC Remote.'
    : !usb.canCapture ? `${usb.model} is connected, but it cannot be controlled in its current USB mode. Set USB Connection to PC Remote.` : '';
  $('usb-only').hidden = $('s-camera').value !== 'usb';
}

function applySettings() {
  settings.event = $('s-event').value;
  settings.color = $('s-colors').querySelector(':checked')?.value || 'white';
  for (const key of ['seconds', 'lead', 'copies', 'camera', 'printTo']) settings[key] = $(`s-${key}`).value;
  if (usbSelected()) settings.preview = $('s-preview').value;
  persist(); showSettings();
  $('print').hidden = !(laptop && settings.printTo);
  if (document.body.dataset.state === 'result') renderStrip().catch((e) => { $('result-status').textContent = e.message; });
  else startPreview();
}

function showSettings() {
  $('title').textContent = document.title = eventName();
  document.body.style.setProperty('--paper', COLORS[settings.color]);
}

async function refreshStatus() {
  if (!laptop) return;
  $('refresh').disabled = true;
  await loadStatus();
  $('refresh').disabled = false;
  fillSettings();
}

$('s-colors').append(...Object.entries(COLORS).map(([name, hex]) => {
  const input = document.createElement('input');
  Object.assign(input, { type: 'radio', name: 'strip-color', value: name, ariaLabel: name });
  input.style.setProperty('--c', hex);
  return input;
}));
$('open-settings').onclick = () => { fillSettings(); $('settings').showModal(); refreshStatus(); };
$('settings').onclose = applySettings;
$('s-camera').onchange = () => { $('usb-only').hidden = $('s-camera').value !== 'usb'; };
$('s-printTo').onchange = () => { $('print-only').hidden = !$('s-printTo').value; };
$('refresh').onclick = refreshStatus;
$('reveal').onclick = () => api('reveal', { method: 'POST' }).catch(() => {});
$('start').onclick = shoot;
$('again').onclick = reset;
$('share').onclick = share;
$('print').onclick = print;
$('flip').onclick = () => { facing = facing === 'user' ? 'environment' : 'user'; startPreview(); };
for (const input of document.querySelectorAll('[name=look]')) {
  input.onchange = () => { $('print').disabled = true; renderStrip().catch((e) => { $('result-status').textContent = e.message; }).finally(() => { $('print').disabled = false; }); };
}
document.addEventListener('pointerdown', stayAwake);
// Space, Enter or a presentation clicker starts the booth.
document.addEventListener('keydown', (e) => {
  stayAwake();
  if ($('settings').open || e.repeat || e.target.closest?.('button, input')) return;
  if ([' ', 'Enter', 'PageDown', 'ArrowRight'].includes(e.key)) { e.preventDefault(); shoot(); }
});
// Phones stop the camera when the page is in the background.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && document.body.dataset.state === 'idle' && !usbPreview()) startPreview();
});

(async () => {
  showSettings(); drawSlots();
  await loadStatus();
  if (!laptop && usbSelected()) settings.camera = '';
  if (laptop) {
    if (!saved.camera && laptop.camera?.canCapture) settings.camera = 'usb';
    if (usbSelected() && !laptop.camera?.canCapture) settings.camera = '';
    if (!laptop.printers.includes(settings.printTo)) settings.printTo = '';
  }
  startPreview();
})();
