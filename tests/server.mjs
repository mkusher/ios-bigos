// Serves web/ on loopback with the same headers the app's LoopbackServer must send (spec H4).
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { extname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../web', import.meta.url));
const port = Number(process.env.PORT ?? 8087);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png' };

createServer(async (req, res) => {
  const headers = {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
  };
  // Look the request up in a listing of web/ instead of building a path from it.
  const wanted = new URL(req.url, 'http://x').pathname.replace(/^\/$/, '/index.html');
  const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((e) => e.isFile())
    .map((e) => `${e.parentPath}/${e.name}`);
  const file = files.find((f) => `/${relative(root, f).split(sep).join('/')}` === wanted);
  if (!file || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(404, headers).end();
  const data = await readFile(file);
  res.writeHead(200, { ...headers, 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Content-Length': data.length });
  res.end(req.method === 'HEAD' ? undefined : data);
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/?autostart`));
