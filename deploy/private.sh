#!/bin/bash
# Prints the folder with the files of this installation that never enter git: private/ of the main checkout (a worktree has
# none of its own). Nothing, where there is none: then everything works with the product's own defaults.
#   private.sh          the folder. The scripts read deploy.env and brand/ in it; the rest is its owner's
#   private.sh brand    its brand/ with the installation's logo, when there is one. YANSHU_LOGO=required in deploy.env: there
#                       has to be one, so that nothing is tested or sent with the product's logo alone by mistake
#
# YANSHU_PRIVATE_DIR=<folder> names another one, empty: none. `git config yanshu.private <folder>` (.githooks/setup writes it)
# says that there has to be one: then a folder that is gone is an error.
set -euo pipefail
cd "$(dirname "$0")/.."
must=
folder=$PWD/private
if [ -n "${YANSHU_PRIVATE_DIR+set}" ]; then
  [ -n "$YANSHU_PRIVATE_DIR" ] || exit 0
  folder=$YANSHU_PRIVATE_DIR must=YANSHU_PRIVATE_DIR
elif named=$(git config --get yanshu.private 2>/dev/null); then
  folder=$named must='git config yanshu.private'
elif common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null); then
  folder=$(dirname "$common")/private
fi
if [ ! -d "$folder" ]; then
  [ -z "$must" ] || { echo "ERROR: $folder is not there, but $must names it. Put it back; after a move of the working folder: .githooks/setup private" >&2; exit 1; }
  exit 0
fi
case "${1:-}" in
  "") echo "$folder" ;;
  brand)
    logo=$(sed -n 's/.*"logo" *: *"\([^"]*\)".*/\1/p' "$folder/brand/brand.json" 2>/dev/null || true)
    if [ -n "$logo" ]; then
      # By the list of names: a Mac opens Logo.png for logo.png, a Linux host does not.
      [ -n "$(find "$folder/brand/" -maxdepth 1 -name "$logo")" ] || { echo "ERROR: $folder/brand/brand.json names $logo, which is not beside it" >&2; exit 1; }
    elif grep -qx 'YANSHU_LOGO=required' "$folder/deploy.env" 2>/dev/null; then
      echo "ERROR: no logo in $folder/brand, but deploy.env there says YANSHU_LOGO=required" >&2; exit 1
    fi
    [ ! -f "$folder/brand/brand.json" ] || echo "$folder/brand"
    ;;
  *) echo "usage: private.sh [brand]" >&2; exit 2 ;;
esac
