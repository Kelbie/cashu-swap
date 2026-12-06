#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p ../public
nix shell nixpkgs#asciidoctor-with-extensions -c asciidoctor-pdf \
  -a pdf-theme=theme/mastering-cashu-theme.yml \
  -o ../public/mastering-cashu.pdf \
  book.adoc
echo "Built $(cd .. && pwd)/public/mastering-cashu.pdf ($(du -h ../public/mastering-cashu.pdf | cut -f1))"
