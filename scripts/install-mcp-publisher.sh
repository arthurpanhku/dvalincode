#!/usr/bin/env bash
#
# Download the pinned mcp-publisher into the current directory, for the two
# workflows that list Dvalin in the MCP registry.
#
# It runs with a token that can publish as this project, so what runs is decided
# here and not by whatever upstream released last. "Latest" also broke v0.31.4's
# release: upstream published a release five minutes before uploading its files.
#
# Dependabot does not see this pin. To move it, change both values together. Take
# the hash from a download you checked, for example against the release's
# .sigstore.json, and not only from its checksums file: whoever could replace the
# one could replace the other.
set -euo pipefail

VERSION=v1.8.45
SHA256=bc5788bfe84a5766eaed844a17116c12dc4ea1e90d840fa2fa723f7561d05a83 # linux_amd64

platform="$(uname -s)/$(uname -m)"
if [ "$platform" != "Linux/x86_64" ]; then
  echo "::error::mcp-publisher is pinned for Linux/x86_64 only; this is ${platform}." >&2
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl --fail --silent --show-error --location --retry 3 -o "${tmp}/mcp-publisher.tar.gz" \
  "https://github.com/modelcontextprotocol/registry/releases/download/${VERSION}/mcp-publisher_linux_amd64.tar.gz"
if ! echo "${SHA256}  ${tmp}/mcp-publisher.tar.gz" | sha256sum --check - >&2; then
  echo "::error::mcp-publisher ${VERSION} does not match its pinned hash; it was not unpacked." >&2
  exit 1
fi
tar xzf "${tmp}/mcp-publisher.tar.gz" mcp-publisher
