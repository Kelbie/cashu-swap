#!/usr/bin/env bash
# Renders every public chapter of Mastering Cashu into embedded HTML fragments under
# public/book/chapters/ plus public/book/manifest.json and public/book/images/.
# Never includes private findings (book/private/).
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="../public/book"
rm -rf "$OUT/chapters" "$OUT/images"
mkdir -p "$OUT/chapters" "$OUT/images"
cp images/*.svg "$OUT/images/"

nix shell nixpkgs#asciidoctor-with-extensions -c python3 - <<'PY'
import json, pathlib, re, subprocess

book_dir = pathlib.Path(".")
out_dir = pathlib.Path("../public/book")

entries = [
    ("preface", "front", "", "preface.adoc"),
    ("acknowledgments", "front", "", "acknowledgments.adoc"),
    ("ch01", "chapter", "1", "ch01_intro.adoc"),
    ("ch02", "chapter", "2", "ch02_how_cashu_works.adoc"),
    ("ch03", "chapter", "3", "ch03_cryptographic_foundations.adoc"),
    ("ch04", "chapter", "4", "ch04_blind_signatures.adoc"),
    ("ch05", "chapter", "5", "ch05_keysets_and_mints.adoc"),
    ("ch06", "chapter", "6", "ch06_tokens_and_swaps.adoc"),
    ("ch07", "chapter", "7", "ch07_minting_and_melting.adoc"),
    ("ch08", "chapter", "8", "ch08_wallets_and_recovery.adoc"),
    ("ch09", "chapter", "9", "ch09_spending_conditions.adoc"),
    ("ch10", "chapter", "10", "ch10_payment_requests_and_transport.adoc"),
    ("ch11", "chapter", "11", "ch11_authentication_and_ops.adoc"),
    ("ch12", "chapter", "12", "ch12_v3_bls_and_transcripts.adoc"),
    ("ch13", "chapter", "13", "ch13_v3_nutroot_and_blinding.adoc"),
    ("ch14", "chapter", "14", "ch14_security_and_applications.adoc"),
    ("appa", "appendix", "A", "appa_nuts_index.adoc"),
    ("appb", "appendix", "B", "appb_minimal_poc_architecture.adoc"),
    ("appd", "appendix", "C", "appd_answer_key.adoc"),
    ("glossary", "back", "", "glossary.asciidoc"),
]

# Map AsciiDoc cross-chapter anchors (e.g. #ch04_blind_signatures) to chapter ids
anchor_to_chapter = {}
for cid, _, _, fname in entries:
    text = (book_dir / fname).read_text(encoding="utf-8")
    for m in re.finditer(r"^\[\[([A-Za-z0-9_-]+)\]\]", text, re.M):
        anchor_to_chapter[m.group(1)] = cid

manifest = []
for cid, kind, num, fname in entries:
    src = book_dir / fname
    text = src.read_text(encoding="utf-8")
    m = re.search(r"^==?\s+(.+)$", text, re.M)
    title = m.group(1).strip() if m else cid
    # Render embedded HTML via asciidoctor
    res = subprocess.run(
        [
            "asciidoctor",
            "--embedded",
            "--no-header-footer",
            "-a", "icons!",
            "-a", "imagesdir=/book/images",
            "-a", "source-highlighter=rouge",
            "-o", "-",
            str(src),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    html = res.stdout
    # Fix any images/images/ double prefix from `image::images/foo.svg`
    html = html.replace('src="/book/images/images/', 'src="/book/images/')
    # Rewrite cross-chapter href="#anchor" to data-book-chapter + href="/book/<cid>#anchor"
    def rewrite_href(match):
        anchor = match.group(1)
        target = anchor_to_chapter.get(anchor)
        if target and target != cid:
            return f'href="/book/{target}#{anchor}" data-book-nav="{target}"'
        return match.group(0)
    html = re.sub(r'href="#([A-Za-z0-9_-]+)"', rewrite_href, html)
    # Strip raw HTML script tags defensively (should be none)
    html = re.sub(r"<script\b[^>]*>.*?</script>", "", html, flags=re.S | re.I)

    out_file = out_dir / "chapters" / f"{cid}.html"
    out_file.write_text(html, encoding="utf-8")
    words = len(re.findall(r"\w+", re.sub(r"<[^>]+>", " ", html)))
    manifest.append({
        "id": cid,
        "kind": kind,
        "number": num,
        "title": title,
        "minutes": max(1, round(words / 220)),
    })

(out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
print(f"Built {len(manifest)} web chapters in {out_dir}")
PY
