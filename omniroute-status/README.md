# OmniRoute public service status

[Service status](https://omniroute.bodecloud.com/service-status/) serves the same credential-free page from [GitHub Pages](https://kolto-labs.github.io/omniroute/), the routing Worker's bundled copy, or the private k3s service, in that order. Only the two `/service-status` routes are attached to this Worker. The health handler calls OmniRoute's existing public ping through a Worker service binding and returns one reachability boolean. Login, API authentication, inference, and authority transfer belong to the existing OmniRoute deployment.

The source for the page is `omniroute/` in the `kolto-labs/kolto-labs.github.io` repository. Stage the same three published files as the Worker's `public/` assets and as the cluster's ConfigMap. Use the active kubeconfig for the Kolto cluster.

```sh
kubectl -n kolto-ha create configmap omniroute-public-status \
  --from-file=/path/to/verified/pages/omniroute \
  --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f k3s.yaml
kubectl -n kolto-ha rollout status deployment/omniroute-public-status
```

Upload a matching version from a staging directory containing `worker.mjs`, `wrangler.jsonc`, and `public/`. Verify the preview before promoting the version. The Workers VPC service targets the k3s ClusterIP over the existing static-fallback tunnel. Keep that service address when updating the deployment.

For an isolated rehearsal, override `PAGES_ORIGIN` on a preview Worker with a URL that returns 404 and compare HTML, CSS, and JS with the published files. Then use a preview asset binding that returns 429 to check the third layer through the actual VPC service. Use the status layer response header to identify the serving origin. Check `/status` and an anonymous `/v1/models` on the production host before and after attaching a route.
