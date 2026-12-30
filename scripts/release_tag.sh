#!/usr/bin/env bash
# Print the next free CalVer for IMAGE, or require an already selected TAG to still be free.
#   bash scripts/release_tag.sh IMAGE [TAG]
set -euo pipefail

image=$1
image_exists() {
    local output
    if output=$(docker buildx imagetools inspect "$image:$1" 2>&1); then return 0; fi
    if [[ "$output" == *"$image:$1: not found"* ]]; then return 1; fi
    echo "::error::Could not check whether $image:$1 exists: $output" >&2
    exit 1
}

day=$(date -u +%Y%m%d)
version=${2:-$day}
number=2
while git rev-parse --verify --quiet "refs/tags/$version" >/dev/null || image_exists "$version"; do
    if [ "$#" -eq 2 ]; then
        echo "::error::Tag $version is already in use. Re-run all jobs to select a new version." >&2
        exit 1
    fi
    version=$(printf '%s.%02d' "$day" "$number")
    number=$((number + 1))
done
echo "$version"
