#!/usr/bin/env python3
"""
Render quizzes/chNN.json into:
  1. snippets/quiz-chNN.adoc   — normal-book "Review Questions" (no mention of web/editor)
     with internal PDF cross-references <<ans-chNN-qK-A,A. ...>> that jump to
     Appendix D in standalone PDF readers AND get intercepted by the browser
     PDF.js viewer for instant pre-calculated elimination feedback.
  2. appd_answer_key.adoc      — back-of-book Appendix D: Answer Key.
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
QUIZ_DIR = ROOT / "quizzes"
SNIPPETS_DIR = ROOT / "snippets"


def escape_xref_label(text: str) -> str:
    # Escape characters that could break AsciiDoc <<id,label>> syntax
    return text.replace(">>", "\\>>").replace("]", "\\]")


def render_chapter_snippet(data: dict) -> str:
    ch = int(data["chapter"])
    lines = [
        "=== Review Questions",
        "",
        f"Check your intuition before moving on (answers appear in <<appd_answer_key,Appendix D>>).",
        "",
    ]
    for idx, q in enumerate(data["questions"], 1):
        qid = q["id"]
        lines.append("[%unbreakable]")
        lines.append("--")
        lines.append(f"*{idx}. {q['prompt']}*")
        lines.append("")
        for opt_key in ("A", "B", "C", "D"):
            opt_text = escape_xref_label(q["options"][opt_key])
            lines.append(f"* <<ans-{qid}-{opt_key},{opt_key}. {opt_text}>>")
        lines.append("--")
        lines.append("")
    return "\n".join(lines)


def render_answer_key(all_quizzes: list[dict]) -> str:
    lines = [
        "[appendix]",
        "[[appd_answer_key]]",
        "== Review Question Answer Key",
        "",
        "Answers and concise explanations for the end-of-chapter review questions.",
        "",
    ]
    for data in all_quizzes:
        ch = int(data["chapter"])
        title = data.get("title", f"Chapter {ch}")
        lines.append(f"=== {title}")
        lines.append("")
        for idx, q in enumerate(data["questions"], 1):
            qid = q["id"]
            correct = q["correct"]
            explanation = q["onCorrectByHistory"].get("", "")
            # Place anchors for A/B/C/D on this answer block so standalone PDF clicks land cleanly here
            anchors = "".join(f"[[ans-{qid}-{k}]]" for k in ("A", "B", "C", "D"))
            lines.append(f"{anchors}*{idx}. Correct answer: {correct}* — {explanation}")
            lines.append("")
    return "\n".join(lines)


def main() -> None:
    SNIPPETS_DIR.mkdir(parents=True, exist_ok=True)
    quiz_files = sorted(QUIZ_DIR.glob("ch[0-9][0-9].json"))
    all_quizzes: list[dict] = []
    for p in quiz_files:
        data = json.loads(p.read_text(encoding="utf-8"))
        all_quizzes.append(data)
        ch = int(data["chapter"])
        out_snip = SNIPPETS_DIR / f"quiz-ch{ch:02d}.adoc"
        out_snip.write_text(render_chapter_snippet(data), encoding="utf-8")
        print(f"Wrote {out_snip.relative_to(ROOT)}")

    appd = ROOT / "appd_answer_key.adoc"
    appd.write_text(render_answer_key(all_quizzes), encoding="utf-8")
    print(f"Wrote {appd.relative_to(ROOT)} ({len(all_quizzes)} chapter(s))")


if __name__ == "__main__":
    main()
