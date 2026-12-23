#!/bin/sh
# 比較対象のTurboWarpを固定コミットで取得する（npmはレジストリのパッケージだけを使う）
set -eu
cd "$(dirname "$0")"; mkdir -p vendor
grab() { [ -d "vendor/$1/src" ] || { git init -q "vendor/$1"; git -C "vendor/$1" fetch -q --depth 1 "https://github.com/TurboWarp/$1" "$2"; git -C "vendor/$1" checkout -q FETCH_HEAD; }; }
grab scratch-vm e9a61c92e9acf60e812b4d8439b0568739176c7f
grab scratch-render 655edeb5a7b107aa26fb02a3beb0bbcfb8c350ff
grab scratch-audio dc47bf3bc177289531ed8a4fb616fed895dc303a
grab scratch-parser f0d650c6d76106c792969bc8e402dd81d3afbeac
grab scratch-render-fonts 7b6768fc6dfef6b343a06f992587b74807043961
npm install --ignore-scripts --no-audit --no-fund
