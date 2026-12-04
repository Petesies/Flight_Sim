// Zero-dependency static file server for Aerie. Serves the project folder on localhost only.
// Usage: node server/serve.mjs [--port 8080] [--open]
import { createServer, get } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
let port = portArg >= 0 ? Number(args[portArg + 1]) : Number(process.env.PORT || 8080);
const shouldOpen = args.includes('--open');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let path = decodeURIComponent(url.pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = normalize(join(root, path));
    if (!file.startsWith(root + sep) && file !== root) { res.writeHead(403).end('Forbidden'); return; }
    const info = await stat(file).catch(() => null);
    if (!info || !info.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end(`Not found: ${path}`); return; }
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' }).end(String(err));
  }
});

// Opens the default browser without a shell. On Windows this deliberately avoids cmd.exe
// ("start"), which some machines disable by policy.
function openBrowser(url) {
  const [bin, argv] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    const child = spawn(bin, argv, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => console.log(`  Could not open a browser automatically. Open ${url} yourself.`));
    child.unref();
  } catch {
    console.log(`  Could not open a browser automatically. Open ${url} yourself.`);
  }
}

// Is an Aerie server already answering on this port? (Launching twice should reuse it.)
function isAerie(p) {
  return new Promise((done) => {
    const req = get({ host: '127.0.0.1', port: p, path: '/index.html', timeout: 1500 }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => done(body.includes('<title>Aerie')));
    });
    req.on('error', () => done(false));
    req.on('timeout', () => { req.destroy(); done(false); });
  });
}

function listen(attempt = 0) {
  server.once('error', async (err) => {
    if (err.code === 'EADDRINUSE' && await isAerie(port)) {
      const url = `http://localhost:${port}/`;
      console.log(`
  Aerie is already running at ${url}${shouldOpen ? ': opening it.' : '.'}
`);
      if (shouldOpen) openBrowser(url);
      setTimeout(() => process.exit(0), 2500);
    } else if (err.code === 'EADDRINUSE' && attempt < 10) { port += 1; listen(attempt + 1); }
    else { console.error(err); process.exit(1); }
  });
  server.listen(port, '127.0.0.1', () => {
    const url = `http://localhost:${port}/`;
    console.log('');
    console.log('  Aerie flight sim is running.');
    console.log(`  Open ${url} in Chrome, Edge or Firefox.`);
    console.log('  Leave this window open while you fly. Press Ctrl+C here to stop.');
    console.log('');
    if (shouldOpen) openBrowser(url);
  });
}
listen();
