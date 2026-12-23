#!/bin/sh
# engine/ のBloodをwasmにする。usage: sh build.sh [rt|compiler]
set -eu
cd "$(dirname "$0")"; root=$PWD; mkdir -p dist
PATH="$HOME/.blood/bin:$root/.tools:$PATH"; export PATH
if [ -z "${BLOOD_CC:-}" ]; then if [ -x /opt/homebrew/opt/llvm/bin/clang ]; then BLOOD_CC=/opt/homebrew/opt/llvm/bin/clang; else BLOOD_CC=clang; fi; fi; export BLOOD_CC
if ! command -v wasm-ld >/dev/null; then mkdir -p .tools; ln -sf "$(ls "$HOME"/.rustup/toolchains/stable-*/lib/rustlib/*/bin/rust-lld | head -1)" .tools/wasm-ld; fi
one() { [ -d "engine/$1" ] || return 0; (cd "engine/$1" && blood check && blood build "$3" -o "$root/dist/$2.wasm" --emit cdylib --target wasm32-unknown-unknown ${BLOOD_FLAGS:-}); }
rt() { (BWRT_CC=$BLOOD_CC; BLOOD_CC=$root/tools/rtcc; export BWRT_CC BLOOD_CC; one rt rt bwrt.root); }
case "${1:-all}" in rt) rt ;; compiler) one compiler bwc bwc.root ;; all) rt; one compiler bwc bwc.root ;; esac
