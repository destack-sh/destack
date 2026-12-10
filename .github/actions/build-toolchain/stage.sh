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
# NOTE #Robustness: this skips each package's maintainer scripts, so add only packages whose scripts
#  the toolchain replays: ldconfig for libraries and fc-cache for fonts
for archive in "$archives"/*.deb; do
    dpkg-deb --extract "$archive" "$stage"
done
