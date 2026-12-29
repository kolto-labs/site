"""Render the immutable Pages payload as Kubernetes ConfigMaps and a pod patch."""

import argparse
import base64
import gzip
import hashlib
import io
import json
import tarfile
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("root", type=Path, help="staged root containing site/ and hk86/")
parser.add_argument("output", type=Path, help="directory for the generated manifests")
args = parser.parse_args()

for app in ("site", "hk86"):
    if not (args.root / app / "index.html").is_file():
        parser.error(f"missing {app}/index.html")

archive = io.BytesIO()


def release_entry(info):
    if not (info.isfile() or info.isdir()):
        raise ValueError(f"release contains a non-file entry: {info.name}")
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    info.mtime = 0
    info.mode = 0o755 if info.isdir() else 0o644
    info.pax_headers = {}
    return info


with gzip.GzipFile(fileobj=archive, mode="wb", mtime=0) as compressed:
    with tarfile.open(fileobj=compressed, mode="w") as tar:
        tar.add(args.root / "site", arcname="site", filter=release_entry)
        tar.add(args.root / "hk86", arcname="hk86", filter=release_entry)
data = archive.getvalue()
release = hashlib.sha256(data).hexdigest()
chunk_size = 512 * 1024
if len(data) > 8 * chunk_size:
    parser.error("release exceeds the ConfigMap storage budget")

maps = []
sources = []
for number, start in enumerate(range(0, len(data), chunk_size)):
    name = f"kolto-static-{release[:16]}-{number}"
    filename = f"release-{number:02}.tgz.part"
    maps.append({
        "apiVersion": "v1",
        "kind": "ConfigMap",
        "metadata": {"name": name, "namespace": "kolto-ha", "labels": {"app": "kolto-fallback"}},
        "immutable": True,
        "binaryData": {filename: base64.b64encode(data[start:start + chunk_size]).decode("ascii")},
    })
    sources.append({"configMap": {"name": name}})

template = {
    "metadata": {"annotations": {"kolto-labs.org/release-sha256": release}},
    "spec": {
        "initContainers": [{
            "name": "unpack",
            "image": "nginx:1.27-alpine",
            "command": ["/bin/sh", "-ec", "cat /payload/release-*.tgz.part | tar -xzf - -C /www"],
            "volumeMounts": [
                {"name": "payload", "mountPath": "/payload", "readOnly": True},
                {"name": "www", "mountPath": "/www"},
            ],
        }],
        "containers": [{
            "name": "nginx",
            "image": "nginx:1.27-alpine",
            "ports": [{"containerPort": 80}],
            "readinessProbe": {"httpGet": {"path": "/site/", "port": 80}},
            "volumeMounts": [
                {"name": "www", "mountPath": "/usr/share/nginx/html", "readOnly": True},
                {"name": "nginx", "mountPath": "/etc/nginx/conf.d", "readOnly": True},
            ],
        }],
        "volumes": [
            {"name": "payload", "projected": {"sources": sources}},
            {"name": "www", "emptyDir": {}},
            {"name": "nginx", "configMap": {"name": "kolto-fallback-nginx"}},
        ],
    },
}
args.output.mkdir(parents=True, exist_ok=True)
(args.output / "payload.json").write_text(json.dumps({"kind": "List", "apiVersion": "v1", "items": maps}))
deployment = {
    "apiVersion": "apps/v1",
    "kind": "Deployment",
    "metadata": {"name": "kolto-fallback", "namespace": "kolto-ha"},
    "spec": {
        "replicas": 2,
        "selector": {"matchLabels": {"app": "kolto-fallback"}},
        "template": template,
    },
}
template["metadata"]["labels"] = {"app": "kolto-fallback"}
(args.output / "deployment.json").write_text(json.dumps(deployment))
print(f"{release} ({len(data)} compressed bytes in {len(maps)} ConfigMaps)")
