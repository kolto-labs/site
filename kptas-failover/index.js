const PAGES = new URL('https://kolto-labs.github.io/TASExtension/');
const WORKER = new URL('https://kptas-demo.bodecloud.workers.dev/');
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

    const origins = [[PAGES, 'github-pages'], [WORKER, 'kptas-demo-worker']];
    if (env.K3S_ORIGIN) origins.push([env.K3S_ORIGIN, 'k3s']);

    let missing = false;
    for (const [origin, layer] of origins) {
      try {
        const response = await fetch(fromOrigin(origin, url), {
          method: request.method,
          headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(2500),
        });
        // The existing Worker can return its HTML shell for missing assets.
        const htmlForAsset = /\.[a-z\d]+$/i.test(url.pathname) && !url.pathname.endsWith('.html') &&
          response.headers.get('content-type')?.startsWith('text/html');
        if ((response.status >= 200 && response.status < 300 && !htmlForAsset) || response.status === 304) {
          return output(response, layer);
        }
        missing ||= response.status === 404 || htmlForAsset;
        await response.body?.cancel();
      } catch {
        // An unavailable origin leaves the remaining origins eligible.
      }
    }

    return new Response(missing ? 'KPTAS file not found.\n' : 'KPTAS is temporarily unavailable.\n', {
      status: missing ? 404 : 503,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-kptas-ha-layer': 'failover-exhausted',
      },
    });
  },
};
