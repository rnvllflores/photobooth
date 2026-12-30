// Laptop mode: serves the booth page, drives a USB camera through gphoto2,
// saves photos to ./photos and prints. No npm dependencies.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFile } = require('node:child_process');

const PORT = Number(process.env.PORT) || 4321;
const PUBLIC = path.join(__dirname, 'public');
const PHOTOS = path.join(__dirname, 'photos');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
};
fs.mkdirSync(PHOTOS, { recursive: true });
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-')); // gphoto2 drops its files here
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function run(cmd, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => {
      resolve({ ok: !err, missing: err?.code === 'ENOENT', stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

// ---------- USB camera ----------
// gphoto2 can only hold one connection, so everything goes through this queue.
let queue = Promise.resolve();
function withCamera(fn) {
  const result = queue.then(fn);
  queue = result.catch(() => {});
  return result;
}

let cam = null;   // the open gphoto2 shell: { child, out, check, closed }
let live = null;  // the browser response showing live view
let known = null; // { model, port, canCapture, canPreview }
let idle = null;

// macOS opens any camera it sees through ptpcamerad, which blocks gphoto2.
// It restarts by itself, so it has to be released right before each connection.
const releaseCamera = () => run('killall', ['ptpcamerad'], 3000);

// One connection stays open for both live view and photos. Reconnecting for every
// photo is slow, and the camera can hang when switching.
async function openCam() {
  if (cam) return;
  await releaseCamera();
  const child = spawn('gphoto2', ['--force-overwrite', '--shell'], { cwd: WORK });
  const c = { child, out: '', check: () => {}, closed: false };
  c.exited = new Promise((done) => {
    const end = () => { c.closed = true; if (cam === c) cam = null; c.check(); done(); };
    child.on('close', end); child.on('error', end);
  });
  child.stdin.on('error', () => {});
  const read = (d) => { c.out += d; c.check(); };
  child.stdout.on('data', read); child.stderr.on('data', read);
  cam = c;
  await prompt(c, 8000);
}

// Waits until the shell is ready for the next command and returns what it printed.
function prompt(c, timeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(reject, new Error('timeout')), timeout);
    const finish = (fn, value) => { clearTimeout(timer); c.check = () => {}; fn(value); };
    c.check = () => {
      if (c.closed) finish(reject, new Error('closed'));
      else if (/gphoto2: \{[^\n]*\} [^\n]*> $/.test(c.out)) finish(resolve, c.out);
    };
    c.check();
  });
}

async function command(text, timeout) {
  await openCam();
  clearTimeout(idle);
  const c = cam;
  if (!c) throw new Error('closed');
  c.out = '';
  c.child.stdin.write(`${text}\n`);
  const out = await prompt(c, timeout);
  idle = setTimeout(() => withCamera(() => closeCam()), 30000);
  const file = out.match(/Saving file as (.+)/)?.[1].trim();
  if (!file) throw new Error(out.trim() || 'no file');
  return path.join(WORK, path.basename(file));
}

async function closeCam({ reset = false } = {}) {
  clearTimeout(idle);
  const c = cam;
  if (c) {
    c.child.stdin.write('exit\n');
    const int = setTimeout(() => c.child.kill('SIGINT'), 1000);
    const kill = setTimeout(() => c.child.kill('SIGKILL'), 2500);
    await c.exited;
    clearTimeout(int); clearTimeout(kill);
  }
  if (reset) { await run('gphoto2', ['--reset'], 5000); await pause(1500); } // frees a stuck camera
}

async function detectCamera() {
  if (cam && known) return { installed: true, camera: known };
  const found = await run('gphoto2', ['--auto-detect']);
  if (found.missing) return { installed: false, camera: null };
  const line = found.stdout.split('\n').find((l) => /\s(usb|ptpip):\S*/.test(l));
  if (!line) { known = null; return { installed: true, camera: null }; }
  const [, model, port] = line.match(/^(.*?)\s{2,}((?:usb|ptpip):\S*)/) || [];
  if (!model) return { installed: true, camera: null };
  if (known?.model !== model || known?.port !== port) {
    const abilities = (await run('gphoto2', ['--camera', model, '--abilities'])).stdout;
    const choices = abilities.slice(abilities.indexOf('Capture choices')).split(/Configuration support/)[0];
    known = { model, port, canCapture: /Image/.test(choices), canPreview: /Preview/.test(choices) };
  }
  return { installed: true, camera: known };
}

function drained(res) {
  return new Promise((resolve) => {
    const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
    res.on('drain', done); res.on('close', done);
    if (res.destroyed) done();
  });
}

async function startLive(res) {
  live?.end(); // one viewer at a time
  live = res;
  res.on('close', () => { if (live === res) live = null; });
  let failures = 0;
  while (live === res) {
    // Each frame takes its own turn in the queue, so a photo can slip in between.
    const frame = await withCamera(async () => {
      if (live !== res) return null;
      try {
        return fs.readFileSync(await command('capture-preview', 5000));
      } catch (err) {
        console.error('[live view]', err.message);
        failures += 1;
        await closeCam({ reset: failures > 1 });
        return null;
      }
    });
    if (live !== res) break;
    if (!frame) { if (failures >= 3) break; continue; }
    failures = 0;
    if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame', 'Cache-Control': 'no-store' });
    res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);
    res.write(frame);
    if (!res.write('\r\n')) await drained(res);
  }
  if (live === res) live = null;
  if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
  res.end();
}

async function captureUsb(dir, index) {
  let problem = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const file = await command('capture-image-and-download', 9000);
      if (!/\.jpe?g$/i.test(file)) {
        fs.copyFileSync(file, path.join(dir, `shot-${index}${path.extname(file)}`));
        throw new HttpError(422, 'The camera sent a RAW file. Set its file format to JPEG.');
      }
      fs.copyFileSync(file, path.join(dir, `shot-${index}.jpg`));
      fs.rmSync(file);
      return;
    } catch (err) {
      if (err.status) throw err;
      problem = err.message;
      console.error('[capture]', problem);
      await closeCam({ reset: true });
    }
  }
  if (problem === 'timeout' || /focus/i.test(problem)) throw new HttpError(502, 'The camera did not take the photo. It may be too dark to focus: add light, or set it to manual focus.');
  throw new HttpError(502, 'The camera did not take the photo. Check the cable, and that it is on and in PC Remote mode.');
}

// ---------- printing ----------
async function printers() {
  const list = await run('lpstat', ['-e']);
  const def = await run('lpstat', ['-d']);
  return {
    printers: list.stdout.split('\n').map((s) => s.trim()).filter(Boolean),
    defaultPrinter: def.stdout.match(/:\s*(\S+)\s*$/)?.[1] || null,
  };
}

async function printStrip(dir, { printer, copies }) {
  const { printers: names } = await printers();
  if (!names.includes(printer)) throw new HttpError(400, 'Choose a printer in Settings.');
  const n = Math.min(5, Math.max(1, Math.trunc(Number(copies)) || 1));
  const file = path.join(dir, 'print.jpg');
  if (!fs.existsSync(file)) throw new HttpError(404, 'The strip has not been saved yet.');
  const options = (await run('lpoptions', ['-p', printer, '-l'])).stdout;
  const sizes = (options.match(/^PageSize[^:]*:(.*)$/m)?.[1] || '').replaceAll('*', '').split(/\s+/);
  const media = ['4x6.Fullbleed', '4x6', 'Postcard'].find((s) => sizes.includes(s));
  const args = ['-d', printer, '-n', String(n), '-o', 'fit-to-page'];
  if (media) args.push('-o', `PageSize=${media}`);
  const r = await run('lp', [...args, file]);
  if (!r.ok) { console.error('[print]', r.stderr.trim()); throw new HttpError(502, 'The printer did not accept the job.'); }
}

// ---------- http ----------
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'File too large.')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sessionDir(id) {
  if (!/^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d-\d{3}$/.test(id || '')) throw new HttpError(400, 'Bad session.');
  const dir = path.join(PHOTOS, id);
  if (!fs.existsSync(dir)) throw new HttpError(404, 'Unknown session.');
  return dir;
}

function sendFile(res, root, rel) {
  const file = path.resolve(root, `.${path.sep}${rel}`);
  if (!file.startsWith(root + path.sep)) throw new HttpError(404, 'Not found');
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

async function handle(req, res) {
  // Only this laptop's own booth page may talk to the camera and printer.
  if (!HOSTS.has(req.headers.host)) throw new HttpError(403, 'Forbidden');
  if (req.method === 'POST' && req.headers.origin !== `http://${req.headers.host}`) throw new HttpError(403, 'Forbidden');

  const url = new URL(req.url, `http://${req.headers.host}`);
  const q = url.searchParams;
  const json = (data) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  const route = `${req.method} ${url.pathname}`;

  if (route === 'GET /api/status') {
    const [usb, print] = await Promise.all([withCamera(detectCamera), printers()]);
    return json({ booth: true, ...usb, ...print });
  }
  if (route === 'GET /api/live') return startLive(res);
  if (route === 'POST /api/session') {
    const d = new Date();
    const p = (n, w = 2) => String(n).padStart(w, '0');
    const id = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
    fs.mkdirSync(path.join(PHOTOS, id), { recursive: true });
    return json({ session: id });
  }
  if (route === 'POST /api/capture') {
    const dir = sessionDir(q.get('session'));
    const index = q.get('index');
    if (!/^[1-4]$/.test(index)) throw new HttpError(400, 'Bad index.');
    await withCamera(() => captureUsb(dir, index));
    return json({ url: `photos/${q.get('session')}/shot-${index}.jpg` });
  }
  if (route === 'POST /api/save') {
    const dir = sessionDir(q.get('session'));
    if (!/^(shot-[1-4]|strip|print)$/.test(q.get('name') || '')) throw new HttpError(400, 'Bad name.');
    const body = await readBody(req, 40e6);
    if (body[0] !== 0xff || body[1] !== 0xd8) throw new HttpError(400, 'Not a JPEG.');
    fs.writeFileSync(path.join(dir, `${q.get('name')}.jpg`), body);
    return json({ ok: true });
  }
  if (route === 'POST /api/print') {
    const dir = sessionDir(q.get('session'));
    await printStrip(dir, { printer: q.get('printer'), copies: q.get('copies') });
    return json({ ok: true });
  }
  if (route === 'POST /api/reveal') { await run('open', [PHOTOS]); return json({ ok: true }); }
  if (req.method === 'GET' && url.pathname.startsWith('/photos/')) return sendFile(res, PHOTOS, decodeURIComponent(url.pathname.slice(8)));
  if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
    return sendFile(res, PUBLIC, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1)));
  }
  throw new HttpError(404, 'Not found');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    if (!err.status) console.error(err);
    if (res.headersSent) { res.end(); return; }
    res.writeHead(err.status || 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.status ? err.message : 'Something went wrong on the laptop.' }));
  });
});
server.listen(PORT, '127.0.0.1', () => console.log(`Photobooth ready at http://localhost:${PORT}`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { live?.end(); live = null; await closeCam(); process.exit(0); });
