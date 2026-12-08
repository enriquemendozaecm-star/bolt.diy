/**
 * Servidor de producción para la build SSR de react-router.
 *
 * - Sirve los assets estáticos de ./build/client
 * - Delega el resto al handler SSR de ./build/server/index.js
 * - Escucha en 0.0.0.0:$PORT (requisito del hosting)
 * - Envía COOP/COEP para que SharedArrayBuffer (WebContainer) funcione
 * - Comprime con gzip en memoria: la página carga decenas de chunks en
 *   paralelo y, sin comprimir, la ráfaga agota el ancho de banda por app y
 *   el borde responde 429 en algunos assets (página a medio cargar).
 *
 * - Limita los hints `modulepreload` del documento: la build declara ~70
 *   chunks y el navegador los pide todos a la vez; el borde responde 429 en
 *   algunos y quedan huecos. Los chunks siguen cargando bajo demanda, así que
 *   recortar los hints no quita ninguna funcionalidad.
 *
 * IMPORTANTE: todas las claves de encabezado se manejan en minúsculas.
 * Si se mezclan mayúsculas y minúsculas, Node escribe el encabezado dos veces
 * (`cross-origin-embedder-policy: credentialless` + `Cross-Origin-Embedder-
 * Policy: credentialless`); el navegador recibe el valor combinado
 * "credentialless, credentialless", lo descarta por inválido y deja
 * self.crossOriginIsolated en false -> "SharedArrayBuffer transfer requires
 * self.crossOriginIsolated".
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const gzipAsync = promisify(zlib.gzip);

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

// Tipos que se benefician de gzip (los ya comprimidos como woff2/png no).
const COMPRESSIBLE = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.map',
  '.svg',
  '.txt',
  '.webmanifest',
]);

// Necesarias para que el navegador habilite SharedArrayBuffer (WebContainer).
// Claves en minúsculas: así sobrescriben (en vez de duplicar) las que ya
// envía el handler SSR.
const CROSS_ORIGIN_HEADERS = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'credentialless',
};

// Máximo de precargas que se dejan en el HTML. La primera pantalla necesita
// sólo la cadena del entry; el resto de chunks (ajustes, diff, terminal,
// github, mcp...) se importan cuando el usuario entra en esa función.
const MAX_MODULE_PRELOADS = Number(process.env.MAX_MODULE_PRELOADS || 24);

const MODULE_PRELOAD_TAG = /<link\b[^>]*\brel="modulepreload"[^>]*>/g;

function capModulePreloads(html) {
  const tags = html.match(MODULE_PRELOAD_TAG);

  if (!tags || tags.length <= MAX_MODULE_PRELOADS) {
    return html;
  }

  let kept = 0;

  return html.replace(MODULE_PRELOAD_TAG, (tag) => (kept++ < MAX_MODULE_PRELOADS ? tag : ''));
}

// Caché de assets comprimidos: son inmutables (llevan hash en el nombre), así
// que se comprimen una sola vez y se reutilizan entre peticiones.
const gzipCache = new Map();
let gzipCacheBytes = 0;
const GZIP_CACHE_LIMIT = 96 * 1024 * 1024;

function acceptsGzip(req) {
  const header = req.headers['accept-encoding'];
  const value = Array.isArray(header) ? header.join(',') : header || '';
  return /\bgzip\b/i.test(value);
}

async function getGzipped(file, stat) {
  const cached = gzipCache.get(file);

  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached.body;
  }

  const raw = await fs.promises.readFile(file);
  const body = await gzipAsync(raw, { level: 6 });

  if (gzipCacheBytes + body.length > GZIP_CACHE_LIMIT) {
    gzipCache.clear();
    gzipCacheBytes = 0;
  }

  gzipCache.set(file, { mtimeMs: stat.mtimeMs, body });
  gzipCacheBytes += body.length;

  return body;
}

async function tryServeStatic(req, res) {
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
    stat = await fs.promises.stat(normalized);
  } catch {
    return false;
  }

  if (!stat.isFile()) {
    return false;
  }

  const ext = path.extname(normalized).toLowerCase();
  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    ...CROSS_ORIGIN_HEADERS,
    vary: 'Accept-Encoding',
  };

  if (pathname.startsWith('/assets/')) {
    headers['cache-control'] = 'public, max-age=31536000, immutable';
  } else {
    headers['cache-control'] = 'public, max-age=3600';
  }

  const useGzip = COMPRESSIBLE.has(ext) && acceptsGzip(req);

  if (useGzip) {
    let body;
    try {
      body = await getGzipped(normalized, stat);
    } catch (error) {
      console.error('[server] No se pudo comprimir el asset:', normalized, error);
      body = null;
    }

    if (body) {
      headers['content-encoding'] = 'gzip';
      headers['content-length'] = String(body.length);
      res.writeHead(200, headers);

      if (req.method === 'HEAD') {
        res.end();
        return true;
      }

      res.end(body);
      return true;
    }
  }

  headers['content-length'] = String(stat.size);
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

async function sendFetchResponse(req, res, response) {
  // Claves normalizadas a minúsculas para no duplicar encabezados.
  const headers = {};
  response.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });

  // Aseguramos un único valor de COOP/COEP en la respuesta del documento.
  Object.assign(headers, CROSS_ORIGIN_HEADERS);

  const contentType = String(headers['content-type'] || '');
  const alreadyEncoded = Boolean(headers['content-encoding']);

  // El documento se bufferiza para recortar las precargas y luego se envía
  // comprimido con longitud conocida.
  if (/^text\/html/i.test(contentType) && !alreadyEncoded && response.body) {
    let body = Buffer.from(capModulePreloads(await response.text()), 'utf8');

    delete headers['content-length'];
    delete headers['transfer-encoding'];

    if (acceptsGzip(req)) {
      body = await gzipAsync(body, { level: 6 });
      headers['content-encoding'] = 'gzip';
      headers['vary'] = 'Accept-Encoding';
    }

    headers['content-length'] = String(body.length);
    res.writeHead(response.status, headers);

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    res.end(body);
    return;
  }

  const compressible =
    /^text\/|javascript|application\/json|image\/svg/i.test(contentType) && !alreadyEncoded;

  if (compressible && acceptsGzip(req) && response.body) {
    delete headers['content-length'];
    headers['content-encoding'] = 'gzip';
    headers['vary'] = 'Accept-Encoding';
    res.writeHead(response.status, headers);
    Readable.fromWeb(response.body).pipe(zlib.createGzip({ level: 6 })).pipe(res);
    return;
  }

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
    if (await tryServeStatic(req, res)) {
      return;
    }

    const response = await requestHandler(toFetchRequest(req));
    await sendFetchResponse(req, res, response);
  } catch (error) {
    console.error('[server] Error al manejar la petición:', error);
    if (!res.headersSent) {
      res.writeHead(500, {
        'content-type': 'text/plain; charset=utf-8',
        ...CROSS_ORIGIN_HEADERS,
      });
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
