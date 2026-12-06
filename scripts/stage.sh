#!/bin/sh
# Unpack the submitted version (a git tag) to _old/ so the Dockerfile serves it at / and the working tree at /preview/.
set -e
TAG=${1:-deploy-r4}
rm -rf _old && mkdir _old && git archive "$TAG" | tar -x -C _old
echo "staged $TAG in _old/"
