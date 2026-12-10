#!/usr/bin/env bash
set -euo pipefail

# digest the toolchain's inputs by their git blobs: the setup actions, the manifests and the lockfile
digest="$(git ls-files --stage -- .github/actions/setup .github/actions/setup-platform .github/actions/setup-toolchain \
    .github/actions/build-toolchain package.json bun.lock @destack/view/package.json | sha256sum | cut -c1-64)"

# key it by the runner image and architecture, as the layers hold the image's system files
echo "toolchain-${ImageOS}-${RUNNER_ARCH}-${digest}"
