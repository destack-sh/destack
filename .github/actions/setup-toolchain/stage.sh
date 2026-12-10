#!/usr/bin/env bash
set -euo pipefail

# read the stage directory and the packages
stage="$1"
shift

# download the packages and every dependency the runner image lacks, without installing them
archives="$(mktemp -d)"
mkdir -p "$archives/partial"
sudo apt-get update
sudo apt-get install --yes --download-only -o Dir::Cache::archives="$archives" "$@"

# extract each archive's files into the stage, as unpacking skips dpkg and its database
for archive in "$archives"/*.deb; do
    dpkg-deb --extract "$archive" "$stage"
done
