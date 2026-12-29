const PREFIX = '/service-status';
const PAGES = 'https://kolto-labs.github.io/omniroute/';
const K3S = 'http://omniroute-public-status.kolto-ha.svc.cluster.local/';
const ASSET_TYPES = new Map([
  ['index.html', /^text\/html\b/i],
  ['status.css', /^text\/css\b/i],
  ['status.js', /^(?:text|application)\/javascript\b/i],
]);

function send(response, layer) {
  const headers = new Headers(response.headers);
  headers.delete('set-cookie');
  headers.set('x-omniroute-status-layer', layer);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  headers.set('content-security-policy', "default-src 'none'; style-src 'self'; script-src 'self'; connect-src https://omniroute.bodecloud.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  return new Response(response.body, { status: response.status, headers });
}

async function fetchUntilHeaders(fetchAsset, target, method) {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 2500);
  try {
    return await fetchAsset(target.href, {
      method,
      redirect: 'manual',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(deadline);
  }
}

async function health(env) {
  let reachable = false;
  try {
    const response = await env.GATEWAY.fetch('https://omniroute.bodecloud.com/api/health/ping', {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(2500),
    });
    if (response.ok && response.headers.get('content-type')?.startsWith('application/json')) {
      reachable = (await response.json()).status === 'ok';
    } else {
      await response.body?.cancel();
    }
  } catch {
    // The public probe only exposes reachability.
  }

  return Response.json({ reachable }, {
    status: reachable ? 200 : 503,
    headers: {
      'access-control-allow-origin': 'https://kolto-labs.github.io',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export default {
  async fetch(request, env) {
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    const url = new URL(request.url);
    if (url.pathname === PREFIX) return Response.redirect(new URL(PREFIX + '/', url), 308);
    if (!url.pathname.startsWith(PREFIX + '/')) return new Response(null, { status: 404 });

    const relative = url.pathname.slice(PREFIX.length + 1);
    if (relative === 'health') {
      const response = await health(env);
      return request.method === 'HEAD' ? new Response(null, response) : response;
    }
    const file = relative || 'index.html';
    const assetType = ASSET_TYPES.get(file);
    if (!assetType) return new Response(null, { status: 404 });

    const targets = [
      ['github-pages', new URL(file === 'index.html' ? './' : file, env.PAGES_ORIGIN || PAGES), fetch],
      ['cloudflare-worker-assets', new URL('/' + file, url), env.ASSETS?.fetch.bind(env.ASSETS)],
      ['k3s', new URL(file, K3S), env.K3S?.fetch.bind(env.K3S)],
    ];

    for (const [layer, target, fetchAsset] of targets) {
      if (!fetchAsset) continue;
      try {
        const response = await fetchUntilHeaders(fetchAsset, target, request.method);
        if (response.ok && assetType.test(response.headers.get('content-type') || '')) {
          return send(response, layer);
        }
        await response.body?.cancel();
      } catch {
        // Continue to the next origin on a network or deadline failure.
      }
    }

    return new Response(request.method === 'HEAD' ? null : 'The OmniRoute service page is temporarily unavailable.\n', {
      status: 503,
      headers: { 'cache-control': 'no-store' },
    });
  },
};
