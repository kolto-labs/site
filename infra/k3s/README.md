# Kolto Labs last-resort origin

The manifests in this directory provide the final origin in the site availability chain.

- GitHub Pages is the primary static origin.
- The `koltolabs` Cloudflare Worker fetches Pages first and then its bundled assets.
- The `kolto-fallback` Deployment is the final k3s origin.

The ingress host is protected by the cluster's existing Authentik policy. The Worker keeps the k3s origin configured and rejects redirect-only responses, so an authentication redirect cannot be mistaken for a healthy fallback page.
