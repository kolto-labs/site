const PAGES = new URL('https://kolto-labs.github.io/TASExtension/');
const WORKER = new URL('https://kptas-demo.bodecloud.workers.dev/');
const K3S = new URL('http://kptas-fallback.kolto-ha.svc.cluster.local/');
const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; worker-src 'none'; manifest-src 'self'; upgrade-insecure-requests";
const SECURITY_HEADERS = {
  'content-security-policy': CONTENT_SECURITY_POLICY,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};

function fromOrigin(origin, url) {
  const target = new URL(origin);
  const prefix = target.pathname.replace(/\/$/, '');
  target.pathname = prefix + url.pathname;
  target.search = url.search;
  return target;
}

function output(response, layer) {
  const headers = new Headers(response.headers);
  headers.delete('set-cookie');
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  headers.set('x-kptas-ha-layer', layer);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function fetchOrigin(fetcher, target, method, headers) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    return await fetcher(target.href, {
      method,
      headers,
      redirect: 'manual',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

export default {
  async fetch(request, env = {}) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
    }

    const url = new URL(request.url);
    const headers = new Headers();
    for (const name of ['accept', 'if-modified-since', 'if-none-match', 'if-range', 'range']) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    }

    const fetchDemo = !env.DEMO_WORKER_ORIGIN && env.DEMO_WORKER
      ? env.DEMO_WORKER.fetch.bind(env.DEMO_WORKER)
      : fetch;
    const origins = [
      [env.PAGES_ORIGIN || PAGES, 'github-pages', fetch],
      [env.DEMO_WORKER_ORIGIN || WORKER, 'kptas-demo-worker', fetchDemo],
    ];
    if (env.K3S) origins.push([K3S, 'k3s', env.K3S.fetch.bind(env.K3S)]);

    let unavailable = false;
    // Some mirrors ignore Range. Keep searching for a partial response and
    // preserve a valid rejection if the requested range cannot be served.
    const needsRange = request.method === 'GET' && /\.mp4$/i.test(url.pathname) &&
      headers.has('range') && !headers.has('if-range');
    let fullVideo;
    let unsatisfiedRange;
    for (const [origin, layer, fetcher] of origins) {
      try {
        const response = await fetchOrigin(fetcher, fromOrigin(origin, url), request.method, headers);
        // The existing Worker can return its HTML shell for missing assets.
        const htmlForAsset = /\.[a-z\d]+$/i.test(url.pathname) && !url.pathname.endsWith('.html') &&
          response.headers.get('content-type')?.startsWith('text/html');
        if ((response.status >= 200 && response.status < 300 && !htmlForAsset) || response.status === 304) {
          if (needsRange && response.status === 200) {
            if (!fullVideo) fullVideo = output(response, layer);
            else await response.body?.cancel();
            continue;
          }
          if (fullVideo) await fullVideo.body?.cancel();
          return output(response, layer);
        }
        const contentRange = response.headers.get('content-range');
        if (needsRange && response.status === 416 && /^bytes \*\/\d+$/i.test(contentRange || '')) {
          unsatisfiedRange ??= { contentRange, layer };
        }
        unavailable ||= response.status !== 404 && !(response.ok && htmlForAsset);
        await response.body?.cancel();
      } catch {
        unavailable = true;
      }
    }

    if (unsatisfiedRange) {
      await fullVideo?.body?.cancel();
      return output(new Response(null, {
        status: 416,
        headers: { 'content-range': unsatisfiedRange.contentRange, 'cache-control': 'no-store' },
      }), unsatisfiedRange.layer);
    }
    if (fullVideo) return fullVideo;
    const status = unavailable ? 503 : 404;
    const body = unavailable ? 'KPTAS is temporarily unavailable.\n' : 'KPTAS file not found.\n';
    return new Response(request.method === 'HEAD' ? null : body, {
      status,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-kptas-ha-layer': 'failover-exhausted',
      },
    });
  },
};
