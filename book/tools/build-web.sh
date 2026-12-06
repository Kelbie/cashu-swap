#!/usr/bin/env bash
# Compiles book.adoc as ONE unified document via asciidoctor so every cross-chapter
# reference (<<ch02_how_cashu_works>> -> "Chapter 2, How Cashu Works"), section number,
# and footnote resolves cleanly, then splits the top-level chapters into
# public/book/chapters/<id>.html + public/book/manifest.json + public/book/images/.
# Never includes private findings (book/private/).
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="../public/book"
rm -rf "$OUT/chapters" "$OUT/images" "$OUT/quizzes"
mkdir -p "$OUT/chapters" "$OUT/images" "$OUT/quizzes"
cp images/*.svg "$OUT/images/"
cp quizzes/*.json "$OUT/quizzes/"

nix shell nixpkgs#asciidoctor-with-extensions -c python3 - <<'PY'
import json, pathlib, re, subprocess
from html.parser import HTMLParser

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

# Render the whole book once so cross-references, section numbers, and anchors all resolve.
res = subprocess.run(
    [
        "asciidoctor",
        "--embedded",
        "--no-header-footer",
        "-a", "icons!",
        "-a", "toc!",
        "-a", "imagesdir=/book/images",
        "-a", "source-highlighter=rouge",
        "-o", "-",
        "book.adoc",
    ],
    check=True,
    capture_output=True,
    text=True,
)
full_html = res.stdout
full_html = full_html.replace('src="/book/images/images/', 'src="/book/images/')
full_html = re.sub(r"<script\b[^>]*>.*?</script>", "", full_html, flags=re.S | re.I)

# Extract global footnotes block (<div id="footnotes">...</div>) so each chapter keeps only its own footnotes.
footnotes_by_id = {}
fn_match = re.search(r'<div id="footnotes">.*', full_html, re.S)
body_html = full_html[:fn_match.start()] if fn_match else full_html
if fn_match:
    for m in re.finditer(r'<div class="footnote" id="(_footnotedef_\d+)">(.*?)</div>', fn_match.group(0), re.S):
        footnotes_by_id[m.group(1)] = m.group(0)

# Split top-level <div class="sect1..."> blocks by tracking div nesting depth.
sections = []
pos = 0
n = len(body_html)
sect1_re = re.compile(r'<div class="sect1(?:\s|")')
while True:
    m = sect1_re.search(body_html, pos)
    if not m:
        break
    start = m.start()
    depth = 0
    i = start
    end = n
    for tok in re.finditer(r"<div\b|</div>", body_html[start:]):
        if tok.group(0).startswith("<div"):
            depth += 1
        else:
            depth -= 1
            if depth == 0:
                end = start + tok.end()
                break
    sections.append(body_html[start:end])
    pos = end

assert len(sections) == len(entries), f"Expected {len(entries)} sect1 blocks, got {len(sections)}"

# Build complete anchor -> chapter id map from rendered HTML ids
anchor_to_chapter = {}
for (cid, _, _, _), sec_html in zip(entries, sections):
    for m in re.finditer(r'\bid="([^"]+)"', sec_html):
        anchor_to_chapter[m.group(1)] = cid

manifest = []
for (cid, kind, num, fname), sec_html in zip(entries, sections):
    # Clean title from source file
    src_text = (book_dir / fname).read_text(encoding="utf-8")
    tm = re.search(r"^==?\s+(.+)$", src_text, re.M)
    title = tm.group(1).strip() if tm else cid

    # Rewrite cross-chapter href="#anchor" to /book/<target>#anchor with data-book-nav
    def rewrite_href(match):
        anchor = match.group(1)
        if anchor.startswith("_footnotedef_") or anchor.startswith("_footnoteref_"):
            return match.group(0)
        target = anchor_to_chapter.get(anchor)
        if target and target != cid:
            return f'href="/book/{target}#{anchor}" data-book-nav="{target}"'
        return match.group(0)

    chapter_html = re.sub(r'href="#([^"]+)"', rewrite_href, sec_html)

    # Wrap tables in a responsive scroll container so tables keep full width
    chapter_html = re.sub(
        r'(<table class="tableblock[^"]*"[^>]*>.*?</table>)',
        r'<div class="book-table-wrap">\1</div>',
        chapter_html,
        flags=re.S,
    )

    # Strip static PDF-only "Review Questions" sect2 block when a structured quiz JSON exists;
    # the web reader renders an inline interactive ChapterQuiz component instead.
    has_quiz = (book_dir / "quizzes" / f"{cid}.json").exists()
    if has_quiz:
        rq = re.search(r'<div class="sect2">\s*<h3 id="_review_questions[^"]*">', chapter_html)
        if rq:
            depth = 0
            end = len(chapter_html)
            for tok in re.finditer(r"<div\b|</div>", chapter_html[rq.start():]):
                if tok.group(0).startswith("<div"):
                    depth += 1
                else:
                    depth -= 1
                    if depth == 0:
                        end = rq.start() + tok.end()
                        break
            chapter_html = chapter_html[:rq.start()] + chapter_html[end:]

    # Append this chapter's referenced footnotes
    used_fns = []
    seen_fns = set()
    for m in re.finditer(r'href="#(_footnotedef_\d+)"', chapter_html):
        fid = m.group(1)
        if fid not in seen_fns and fid in footnotes_by_id:
            seen_fns.add(fid)
            used_fns.append(footnotes_by_id[fid])
    if used_fns:
        chapter_html += '\n<div id="footnotes">\n' + "\n".join(used_fns) + "\n</div>\n"

    (out_dir / "chapters" / f"{cid}.html").write_text(chapter_html, encoding="utf-8")
    words = len(re.findall(r"\w+", re.sub(r"<[^>]+>", " ", chapter_html)))
    manifest.append({
        "id": cid,
        "kind": kind,
        "number": num,
        "title": title,
        "minutes": max(1, round(words / 220)),
        "hasQuiz": has_quiz,
    })

(out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
print(f"Built {len(manifest)} unified web chapters in {out_dir}")
PY
