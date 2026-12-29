# KPTAS demo failover

`kptas.bodecloud.com` serves the static demo from GitHub Pages first. The
router tries the Cloudflare demo Worker over its service binding next, then the Kubernetes
`kolto-ha/kptas-fallback` service through its private VPC binding. Pages
publishes the app and both recordings from the
[SHA-256-pinned release asset](https://github.com/kolto-labs/TASExtension/releases/tag/public-demo-footage-f65e3db).
For video range requests, the router checks the mirrors for a partial
response when an origin returns the whole file. If every mirror declines or
ignores the range and one reports a valid `416`, the router preserves that
`416` and the recording length.

The router returns `404` when all configured origins report that a file is
missing. If a request exhausts the origins during an outage, it returns a
non-cacheable `503` so a temporary failure does not appear to remove the file.

The k3s image contains a complete release and has no dependency on Pages or
the demo Worker at request time. Its browser files match
[TASExtension `f3ebd81`](https://github.com/kolto-labs/TASExtension/tree/f3ebd8111e4ad8b4260ef0e98085698e6d7332e7/demo/public).
The release also includes the two recording manifests, 748 frames, two
posters, and two video-only MP4s from the existing
[KPTAS demo deployment](https://kptas-demo.bodecloud.workers.dev/).

To update the k3s copy, stage the new release files under `public/` alongside
`Dockerfile` and `nginx.conf` in a scratch directory. Verify the app files
against the source commit and check that every file listed by both recording
manifests is present. Build and push the image to the existing k3s registry,
then update the digest in `k3s-deployment.yaml` and apply it with
`k3s-service.yaml`. Check that both pods are ready before deploying router
changes.

For a failover rehearsal, deploy the router as a separate Worker with the same
VPC binding. Point one or both of `PAGES_ORIGIN` and `DEMO_WORKER_ORIGIN` at
an unavailable URL, then verify the `x-kptas-ha-layer` header and compare the
returned app and recording bytes with the released files. A range GET on an
MP4 should return `206` and the expected `content-range`.
