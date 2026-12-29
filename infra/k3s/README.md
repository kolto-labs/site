# Kolto Labs site failover

The `kolto-site-ha` Worker uses GitHub Pages, its bundled static assets, and the private k3s service in that order. The apex redirects to `/site/` so the Pages release uses the same React Router base and asset URLs on both hosts. The k3s service runs two replicas and is reachable through the `K3S` Workers VPC Service binding and the dedicated `static-fallback-tunnel` connector. The older `koltolabs` Worker retains its separate Git integration. The hostname routes select `kolto-site-ha`.

The routing Worker stays in the request path. Its origin checks cover a Pages error, a missing or failed Worker asset response, and a private-origin failure. The deadline applies to response headers so a successful origin can finish streaming. When every attempted origin reports a missing file, the Worker returns 404. If there is no successful origin and at least one is unavailable, the Worker returns a non-cacheable 503. A Cloudflare network or Worker runtime outage requires separate ingress at the DNS or load-balancer layer.

## Update the fallback release

Use the `github-pages` artifact from the successful site workflow. Extract `artifact.tar` into `<release>/root/site/` and export the matching `hk86/` tree from the organization's Pages repo into `<release>/root/hk86/`. Check both paths contain an index page before publishing.

The cluster stores the release in immutable ConfigMaps. Each pod assembles its local copy from these maps when it starts, with no dependency on Pages or GitHub artifact downloads.

```sh
python3 infra/k3s/site-release.py <release>/root <release>
kubectl apply -f infra/k3s/kolto-fallback.yaml
kubectl apply -f infra/k3s/static-disruption-budgets.yaml
kubectl apply -f infra/k3s/kolto-fallback-nginx.yaml
kubectl apply --server-side -f <release>/payload.json
kubectl apply -f <release>/deployment.json
kubectl -n kolto-ha rollout status deployment/kolto-fallback
kubectl apply -f <release>/static-worker-free-origin.yaml
kubectl -n kolto-ha rollout status deployment/static-worker-free-origin
```

Stage the same release in the Worker assets directory. Put the contents of `root/site/` at the asset root and copy `root/hk86/` alongside them. Retain the preceding release's hashed assets so tabs already open can finish loading. Upload a Worker version with the VPC binding in `site-live/wrangler.jsonc`, check its preview, and promote that version without changing hostname routes. Update these mirrors alongside Pages releases to keep their hashed assets consistent. Keep the previous known-good payload available for rollback.

The connector Deployment refers to the existing `static-fallback-tunnel` Secret by name. The Cloudflare account's VPC service must point to the cluster's `kolto-fallback` ClusterIP on port 80. Preserve that IP when applying changes. The existing Authentik ingress is outside this request path.

## Rehearse the origin without a routing Worker

Apply the generated `<release>/static-worker-free-origin.yaml` after the matching Kolto fallback release is ready. This private ClusterIP serves the public static Kolto, HK-86, and KPTAS paths from the existing k3s releases. It accepts only the configured hostnames and GET or HEAD. The release tool copies the Kolto CSP from `site/_headers` and hashes the rendered configuration into the Pod template. A configuration change rolls the Deployment one replica at a time so nginx picks up its new `subPath` mount. Kubernetes requires the two replicas to run on separate nodes.

Before changing a public route, verify a separate canary hostname through Cloudflare Tunnel with the intended Host header and no routing Worker. Compare redirects, security headers, page bytes, and both video range responses with the existing public deployments. Check the canary again after enabling the route's quota fallback. Cloudflare's route fail-open covers its Free-plan daily invocation limit. Other Worker failures and Cloudflare network outages require separate coverage. Keep the protected Traefik hostname and OmniRoute's API routing outside this change. [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/#daily-requests)
