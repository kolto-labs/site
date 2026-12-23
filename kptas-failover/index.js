const PRIMARY = 'https://kptas-demo.bodecloud.workers.dev';
const PAGES = 'https://kolto-labs.github.io/kptas/';
const K3S = 'https://kolto-fallback.micklethefickle.bolabaden.org';

async function candidate(origin, request, layer) {
  const incoming = new URL(request.url);
  const target = new URL(origin);
  target.pathname = incoming.pathname || '/';
  target.search = incoming.search;
  try {
    const response = await fetch(target, {
      method: request.method,
      headers: request.headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'manual',
    });
    if (response.status >= 200 && response.status < 400) {
      const headers = new Headers(response.headers);
      headers.set('x-kptas-ha-layer', layer);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
  } catch {
    // Continue through the origin chain.
  }
  return null;
}

export default {
  async fetch(request) {
    const primary = await candidate(PRIMARY, request, 'kptas-demo-worker');
    if (primary) return primary;
    const pages = await candidate(PAGES, request, 'github-pages');
    if (pages) return pages;
    const k3s = await candidate(K3S, request, 'k3s');
    if (k3s) return k3s;
    return new Response('KPTAS is temporarily unavailable.\n', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-kptas-ha-layer': 'failover-exhausted' },
    });
  },
};
