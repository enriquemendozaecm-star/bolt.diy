/**
 * Servidor de producción para la build SSR de react-router.
 *
 * - Sirve los assets estáticos de ./build/client
 * - Delega el resto al handler SSR de ./build/server/index.js
 * - Escucha en 0.0.0.0:$PORT (requisito del hosting)
 * - Envía COOP/COEP para que SharedArrayBuffer (WebContainer) funcione
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = path.join(__dirname, 'build', 'client');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};

// Necesarias para que el navegador habilite SharedArrayBuffer (WebContainer).
const CROSS_ORIGIN_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

function tryServeStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return false;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    return false;
  }

  const normalized = path.normalize(path.join(CLIENT_DIR, pathname));

  if (!normalized.startsWith(CLIENT_DIR)) {
    return false;
  }

  let stat;
  try {
    stat = fs.statSync(normalized);
  } catch {
    return false;
  }

  if (!stat.isFile()) {
    return false;
  }

  const ext = path.extname(normalized).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': String(stat.size),
    ...CROSS_ORIGIN_HEADERS,
  };

  if (pathname.startsWith('/assets/')) {
    headers['Cache-Control'] = 'public, max-age=31536000, immutable';
  }

  res.writeHead(200, headers);

  if (req.method === 'HEAD') {
    res.end();
    return true;
  }

  fs.createReadStream(normalized).pipe(res);
  return true;
}

function toFetchRequest(req) {
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto = (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto) || 'http';
  const host = req.headers.host || `localhost:${PORT}`;
  const url = new URL(req.url || '/', `${proto}://${host}`);

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else if (typeof value === 'string') {
      headers.set(key, value);
    }
  }

  const method = (req.method || 'GET').toUpperCase();
  const withBody = method !== 'GET' && method !== 'HEAD';

  return new Request(url, {
    method,
    headers,
    body: withBody ? Readable.toWeb(req) : undefined,
    // @ts-expect-error duplex es requerido por undici para cuerpos en streaming
    duplex: withBody ? 'half' : undefined,
  });
}

async function sendFetchResponse(res, response) {
  const headers = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  Object.assign(headers, CROSS_ORIGIN_HEADERS);

  res.writeHead(response.status, headers);

  if (!response.body) {
    res.end();
    return;
  }

  Readable.fromWeb(response.body).pipe(res);
}

const serverBuild = await import('./build/server/index.js');

let requestHandler;

if (typeof serverBuild.default === 'function') {
  requestHandler = serverBuild.default;
} else if (serverBuild.default && typeof serverBuild.default.fetch === 'function') {
  requestHandler = (request) => serverBuild.default.fetch(request);
} else {
  const { createRequestHandler } = await import('react-router');
  const handler = createRequestHandler(serverBuild, process.env.NODE_ENV || 'production');
  requestHandler = (request) => handler(request);
}

const server = http.createServer(async (req, res) => {
  try {
    if (tryServeStatic(req, res)) {
      return;
    }

    const response = await requestHandler(toFetchRequest(req));
    await sendFetchResponse(res, response);
  } catch (error) {
    console.error('[server] Error al manejar la petición:', error);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', ...CROSS_ORIGIN_HEADERS });
    }
    res.end('Error interno del servidor');
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[server] bolt.diy escuchando en http://${HOST}:${PORT}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
