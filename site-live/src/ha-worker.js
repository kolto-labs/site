import deployedHeaders from '../dist/_headers';

const DEFAULT_PAGES_ORIGIN = 'https://kolto-labs.github.io';
const PRIVATE_ORIGIN = 'http://kolto-static.internal';
const SITE_PREFIX = '/site';
const ROOT_FILES = new Set(['/robots.txt', '/sitemap.xml', '/feed.xml', '/llms.txt', '/og-image.png', '/favicon.svg', '/favicon.ico']);
const FORWARDED_HEADERS = ['accept', 'if-modified-since', 'if-none-match', 'if-range', 'range'];
const SITE_HEADERS = new Headers(
  deployedHeaders.split('\n\n')[0].split('\n').slice(1).filter(Boolean).map((line) => {
    const separator = line.indexOf(':');
    return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
  }),
);

function pathWithin(path, prefix) {
  return path === prefix || path.startsWith(prefix + '/');
}

function targetAt(origin, path, search) {
  const target = new URL(origin);
  target.pathname = path;
  target.search = search;
  return target;
}

function upstreamHeaders(request) {
  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    if (request.headers.has(name)) headers.set(name, request.headers.get(name));
  }
  return headers;
}

function withLayer(response, layer, publicUrl, location) {
  const headers = new Headers(response.headers);
  headers.set('x-kolto-ha-layer', layer);
  headers.delete('set-cookie');
  if (!pathWithin(publicUrl.pathname, '/hk86')) {
    for (const [name, value] of SITE_HEADERS) headers.set(name, value);
  }
  if (location) headers.set('location', location);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function fetchOrigin(target, request, fetcher = fetch) {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 2500);
  try {
    return await fetcher(target.toString(), {
      method: request.method,
      headers: upstreamHeaders(request),
      redirect: 'manual',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(deadline);
  }
}

async function selectOrigin(origins, request, publicUrl) {
  let missing;
  let unavailable = false;
  for (const { layer, target, fetchResponse, urlPrefix, redirectPrefix } of origins) {
    try {
      const response = await fetchResponse();
      if ((response.status >= 200 && response.status < 300) || response.status === 304) {
        if (missing) await missing.body?.cancel();
        return withLayer(response, layer, publicUrl);
      }
      // Preserve normal same-origin directory redirects without exposing
      // the origin hostname or forwarding an upstream authentication prompt.
      if (redirectPrefix && response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (location) {
          const redirect = new URL(location, target);
          if (redirect.origin === target.origin && redirect.pathname !== target.pathname &&
              (!urlPrefix || pathWithin(redirect.pathname, urlPrefix))) {
            if (missing) await missing.body?.cancel();
            const path = redirectPrefix(redirect.pathname);
            return withLayer(response, layer, publicUrl, publicUrl.origin + path + redirect.search);
          }
        }
      }
      if (response.status === 404 && !missing) missing = response;
      else await response.body?.cancel();
      unavailable ||= response.status !== 404;
    } catch {
      unavailable = true;
    }
  }

  if (missing && !unavailable) return withLayer(missing, 'not-found', publicUrl);
  await missing?.body?.cancel();
  return new Response(request.method === 'HEAD' ? null : 'Kolto Labs is temporarily unavailable.\n', {
    status: 503,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-kolto-ha-layer': 'failover-exhausted' },
  });
}

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/__ha/status') {
      const body = { service: 'kolto-site-ha', order: ['github-pages', 'cloudflare-worker-assets', 'k3s'], k3sOriginConfigured: Boolean(env.K3S) };
      const headers = { 'cache-control': 'no-store', 'content-type': 'application/json', 'x-kolto-ha-layer': 'cloudflare-worker' };
      return new Response(request.method === 'HEAD' ? null : JSON.stringify(body), { headers });
    }

    const orgPage = pathWithin(path, '/hk86');
    const sitePage = pathWithin(path, SITE_PREFIX);
    if (!orgPage && !sitePage && !ROOT_FILES.has(path)) {
      return Response.redirect(url.origin + SITE_PREFIX + path + url.search, 302);
    }

    const pagePath = orgPage || sitePage ? path : SITE_PREFIX + path;
    const assetPath = orgPage || !sitePage ? path : path.slice(SITE_PREFIX.length) || '/';
    const pagesTarget = targetAt(env.PAGES_ORIGIN || DEFAULT_PAGES_ORIGIN, pagePath, url.search);
    const assetsTarget = targetAt(url.origin, assetPath, url.search);
    const origins = [
      { layer: 'github-pages', target: pagesTarget, fetchResponse: () => fetchOrigin(pagesTarget, request),
        urlPrefix: orgPage ? '/hk86' : SITE_PREFIX, redirectPrefix: (p) => p },
      { layer: 'cloudflare-worker-assets', target: assetsTarget,
        fetchResponse: () => fetchOrigin(assetsTarget, request, env.ASSETS.fetch.bind(env.ASSETS)),
        redirectPrefix: (p) => sitePage ? SITE_PREFIX + p : p },
    ];
    if (env.K3S) {
      const target = targetAt(PRIVATE_ORIGIN, pagePath, url.search);
      origins.push({
        layer: 'k3s', target, fetchResponse: () => fetchOrigin(target, request, env.K3S.fetch.bind(env.K3S)),
        urlPrefix: orgPage ? '/hk86' : SITE_PREFIX, redirectPrefix: (p) => p,
      });
    }

    return selectOrigin(origins, request, url);
  },
};
