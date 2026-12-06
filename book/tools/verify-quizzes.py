#!/usr/bin/env python3
"""
Validate pre-calculated diagnostic quiz files in quizzes/chNN.json.

Ensures every question has:
- 4 options (A, B, C, D) and 1 valid correct option
- Complete `onWrong` feedback for all 3 distractors
- Complete `onWrongPair` feedback for all 3 distractor pairs (sorted, e.g. "A,B")
- Complete `onCorrectByHistory` feedback for all 8 distractor subsets
  ("", "A", "B", "D", "A,B", "A,D", "B,D", "A,B,D")
"""

from __future__ import annotations

import argparse
import itertools
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
QUIZ_DIR = ROOT / "quizzes"
OPTION_KEYS = ("A", "B", "C", "D")


def expected_subsets(distractors: list[str]) -> set[str]:
    out: set[str] = {""}
    for r in range(1, len(distractors) + 1):
        for comb in itertools.combinations(sorted(distractors), r):
            out.add(",".join(comb))
    return out


def expected_pairs(distractors: list[str]) -> set[str]:
    return {",".join(c) for c in itertools.combinations(sorted(distractors), 2)}


def validate_file(path: Path) -> list[str]:
    errors: list[str] = []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        return [f"{path.name}: invalid JSON: {exc}"]

    questions = data.get("questions")
    if not isinstance(questions, list) or not (3 <= len(questions) <= 10):
        errors.append(f"{path.name}: expected 3–10 questions, got {len(questions) if isinstance(questions, list) else type(questions).__name__}")
        return errors

    for idx, q in enumerate(questions, 1):
        qid = q.get("id", f"q{idx}")
        prefix = f"{path.name} [{qid}]"

        if not isinstance(q.get("prompt"), str) or not q["prompt"].strip():
            errors.append(f"{prefix}: missing or empty prompt")

        opts = q.get("options")
        if not isinstance(opts, dict) or tuple(sorted(opts.keys())) != OPTION_KEYS:
            errors.append(f"{prefix}: options must have exact keys {OPTION_KEYS}")
            continue
        for k, v in opts.items():
            if not isinstance(v, str) or not v.strip():
                errors.append(f"{prefix}: option {k} is empty")

        correct = q.get("correct")
        if correct not in OPTION_KEYS:
            errors.append(f"{prefix}: invalid correct key '{correct}'")
            continue

        distractors = [k for k in OPTION_KEYS if k != correct]

        # 1. onWrong (all 3 distractors)
        on_wrong = q.get("onWrong")
        if not isinstance(on_wrong, dict) or set(on_wrong.keys()) != set(distractors):
            errors.append(f"{prefix}: onWrong must have exact keys {sorted(distractors)}")
        else:
            for k, v in on_wrong.items():
                if not isinstance(v, str) or len(v.strip()) < 15:
                    errors.append(f"{prefix}: onWrong[{k}] is missing or too short")

        # 2. onWrongPair (all 3 sorted pairs)
        exp_pairs = expected_pairs(distractors)
        on_pair = q.get("onWrongPair")
        if not isinstance(on_pair, dict) or set(on_pair.keys()) != exp_pairs:
            errors.append(f"{prefix}: onWrongPair must have exact keys {sorted(exp_pairs)}")
        else:
            for k, v in on_pair.items():
                if not isinstance(v, str) or len(v.strip()) < 15:
                    errors.append(f"{prefix}: onWrongPair[{k}] is missing or too short")

        # 3. onCorrectByHistory (all 8 sorted subsets)
        exp_hist = expected_subsets(distractors)
        on_hist = q.get("onCorrectByHistory")
        if not isinstance(on_hist, dict) or set(on_hist.keys()) != exp_hist:
            errors.append(f"{prefix}: onCorrectByHistory must have exact keys {sorted(exp_hist)}")
        else:
            for k, v in on_hist.items():
                if not isinstance(v, str) or len(v.strip()) < 15:
                    errors.append(f"{prefix}: onCorrectByHistory['{k}'] is missing or too short")

    return errors


def main() -> None:
    parser = argparse.ArgumentParser(description="Validate quizzes/chNN.json diagnostic coverage.")
    parser.add_argument("--up-to", type=int, default=None, help="Require quizzes/ch01.json..chNN.json to exist and pass.")
    parser.add_argument("--only", type=int, default=None, help="Validate only quizzes/chNN.json.")
    args = parser.parse_args()

    targets: list[Path] = []
    if args.only is not None:
        targets = [QUIZ_DIR / f"ch{args.only:02d}.json"]
    elif args.up_to is not None:
        targets = [QUIZ_DIR / f"ch{n:02d}.json" for n in range(1, args.up_to + 1)]
    else:
        targets = sorted(QUIZ_DIR.glob("ch[0-9][0-9].json"))

    if not targets:
        print("No quiz files found in quizzes/.")
        return

    all_errors: list[str] = []
    for p in targets:
        if not p.exists():
            all_errors.append(f"MISSING: {p.relative_to(ROOT)}")
            continue
        errs = validate_file(p)
        if errs:
            all_errors.extend(errs)
        else:
            qcount = len(json.loads(p.read_text(encoding="utf-8"))["questions"])
            print(f"PASS: {p.relative_to(ROOT)} ({qcount} questions, 100% branch coverage)")

    if all_errors:
        for e in all_errors:
            print(f"ERROR: {e}", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
