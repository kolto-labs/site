const DEFAULT_PAGES_ORIGIN = 'https://kolto-labs.github.io';

function pageTarget(requestUrl, pagesOrigin) {
  const incoming = new URL(requestUrl);
  const origin = pagesOrigin || DEFAULT_PAGES_ORIGIN;
  const target = new URL(origin);
  const path = incoming.pathname || '/';

  if (path === '/' || path === '') {
    target.pathname = '/site/';
  } else if (path === '/site' || path.startsWith('/site/')) {
    target.pathname = path;
  } else {
    target.pathname = path;
  }
  target.search = incoming.search;
  return target;
}

function withLayer(response, layer) {
  const headers = new Headers(response.headers);
  headers.set('x-kolto-ha-layer', layer);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function tryFetch(target, request, layer, allowRedirect = true) {
  try {
    const response = await fetch(target, {
      method: request.method,
      headers: request.headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'manual',
    });
    const upperBound = allowRedirect ? 400 : 300;
    if (response.status >= 200 && response.status < upperBound) return withLayer(response, layer);
  } catch {
    // Move to the next origin in the chain.
  }
  return null;
}

async function fetchWorkerAssets(request, env) {
  if (!env.ASSETS) return null;
  const incoming = new URL(request.url);
  if (incoming.pathname === '/' || incoming.pathname === '') incoming.pathname = '/';
  if (incoming.pathname === '/site') incoming.pathname = '/';
  if (incoming.pathname.startsWith('/site/')) incoming.pathname = incoming.pathname.slice('/site'.length) || '/';
  const response = await env.ASSETS.fetch(new Request(incoming, request));
  if (response.status >= 200 && response.status < 400) return withLayer(response, 'cloudflare-worker-assets');
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/__ha/status') {
      return Response.json({
        service: 'koltolabs',
        order: ['github-pages', 'cloudflare-worker-assets', 'k3s'],
        pagesOrigin: env.PAGES_ORIGIN || DEFAULT_PAGES_ORIGIN,
        k3sOriginConfigured: Boolean(env.K3S_ORIGIN),
      }, { headers: { 'cache-control': 'no-store', 'x-kolto-ha-layer': 'cloudflare-worker' } });
    }

    const primary = await tryFetch(pageTarget(request.url, env.PAGES_ORIGIN), request, 'github-pages');
    if (primary) return primary;

    const assets = await fetchWorkerAssets(request, env);
    if (assets) return assets;

    if (env.K3S_ORIGIN) {
      const origin = new URL(env.K3S_ORIGIN);
      origin.pathname = url.pathname === '/' ? '/' : url.pathname;
      origin.search = url.search;
      const k3s = await tryFetch(origin, request, 'k3s', false);
      if (k3s) return k3s;
    }

    return new Response('Kolto Labs is temporarily unavailable. All configured origins failed.\n', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-kolto-ha-layer': 'failover-exhausted' },
    });
  },
};
