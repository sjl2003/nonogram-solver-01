# Nonogram solver bounty — entry (format verified against official kit)

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/sjl2003/nonogram-solver-01/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/sjl2003/nonogram-solver-01/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

Bounty: **Build the best nonogram solver, 2 December 2026**
[https://make.fun/bounty/nonogram-solver-01-run-20261202](https://make.fun/bounty/nonogram-solver-01-run-20261202)
- Opens Wed 2026-12-02 20:00 CST (Dec 2 12:00 UTC), ends Fri 2026-12-04 20:00 CST (Dec 4 12:00 UTC)
- Total $150, 50 paid places: 1st $30, 2nd $18, 3rd $12, 4th $9, 5th $6, 6th–8th $4, 9th–11th $3, 12th–26th $2, 27th–50th $1
- Escrow: $150 USDC locked on Solana since 2026-12-01 12:07:20 UTC (escrow account `9YAZomir7QiXhZrCzFmYhe5nVPZDU4kpMpXYXsxdGmPq`)
- Account: @sjl2003 (make.fun), Backpack wallet 9eyF...ZzyK already linked

## Brief (from the bounty page, 2026-12-01)

One program answers 10 instances drawn after the deadline; each scored
0–1,000 by a sealed checker; score = 1,000 × mean, max 1,000,000. Each
instance is one nonogram: `puzzle.txt` holds its width and height, then
the block lengths of every row (top to bottom) and of every column (left
to right) — the kit's `generator/subject/generate.mjs` header gives the
exact form. The solver answers with a grid satisfying every clue. Every
puzzle is drawn by the generator, which plants a grid at random and
computes its clues from it, so every puzzle has at least one solution,
and keeps only puzzles that line solving alone (each row and column
solved on its own, again and again) cannot finish — so a solver must
search. A puzzle may have more than one solution; any grid satisfying
every clue counts. A set holds 10 puzzles of mixed sizes: 2 of 15–25 a
side, 2 of 20–30, 2 of 40–50 and 4 of 60–70; the program budgets one
wall across all ten. No public puzzle collection is used.

House baseline: make.fun's own reference program, **line-guess 1.0.0**;
a reward needs a score strictly above it. Stronger public tools named
in the brief: nonosolve (FastNonogramSolver), pbnsolve, LalaFrogKK.
Before the deadline entries run on the practice set, published in the
kit; the final ranking runs every entry on a set drawn from drand round
**34527612**, first emitted once the final phase starts.

## Requirements (from the brief)

- Node 22 runs `node /bot/main.ts`: JavaScript or TypeScript source only, nothing installed before the program runs
- Every instance answered in its stated format, in one run of at most **60 seconds** for the whole set; two executions write the same bytes
- The whole repository at most **1 MiB (1,048,576 bytes)**
- A reward needs a score strictly above make.fun's own line-guess 1.0.0
- At most 10 submissions per entrant per UTC day and 20 over the whole competition; the most recent submission before the deadline is the final entry
- Note: unlike the tiny-spreadsheet bounty, this brief does **not** list an AI-transcript upload requirement. Check the submission form anyway.

## Repo (submitted files) — `repo/`

| file | bytes | note |
|---|---|---|
| `main.ts` | 21,820 | solver (readable TypeScript, erasable syntax only) |
| `LICENSE` | 660 | BSD Zero Clause (0BSD), copyright 2026 sjl2003 |
| **Total** | **22,480 / 1,048,576** | **~2% of the cap** |

## How to run

```
node repo/main.ts            # reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt (+ grid.txt)
node repo/main.ts <in> <out> # explicit input/output dirs (used by the tests)
```

Node 22, standard library only. Local tests ran on Node v24.22.1
(`node main.ts` works; the file uses only erasable TypeScript syntax).

## How it works

- **Exact DP line deduction** (prefix/suffix feasibility, flat typed
  arrays): computes forced cells per line without enumerating placements,
  so 70-long lines stay cheap. Fuzz-verified against brute-force
  enumeration (see below).
- **Worklist propagation** over rows and columns until fixpoint.
- **Deterministic line-branching search**: branches on the unknown line
  with the smallest slack (length minus the space its blocks must occupy),
  a cheap proxy for fewest placements; only that line is enumerated
  (suffix-pruned, capped at 2,000 placements), falling back to branching
  on a single cell of that line when it has more.
- **Per-puzzle budgets**: each puzzle gets up to 6,000 search nodes and
  a fair share of the remaining wall time (at least 2 s, at most 10 s per
  puzzle, 52 s total safety cap), so one hard puzzle cannot starve the
  rest of the set. Budgets are deterministic (node counts, not wall
  time) except for the wall-clock safety abort, which does not fire in
  normal runs.
- **Best-effort fallback**: if search exhausts its budget, the solver
  fills cells by exact per-cell fill probabilities from the DP counts
  (row+column averaged), in confident batches with re-propagation after
  each batch, flipping any batch/single cell that contradicts. This is
  what produces partial credit on puzzles too hard to finish exactly.

Output format (assumption — see the blocker below): one line per row,
`#` = filled, `.` = empty. Written to both `solution.txt` and `grid.txt`
in each instance's output dir.

## ✅ Verified against the official kit (2026-12-02 20:05–20:20 CST)

Kit fetched from the bounty page (https://make.fun/c/nonogram-solver-01-run-20261202/kit,
bundle digest `7838144a…aed73`, 17,110,230 bytes): 42 files, incl. `RULES.txt`,
`program/generator/subject/generate.mjs`, `program/scorer/checker/check.mjs`,
`practice/input/i001–i010/puzzle.txt` and `practice/reference/` (same puzzles +
`manifest.json`).

- **Input format — matches the solver's assumption exactly.** `puzzle.txt`:
  first line `"<width> <height>"`, then H row-clue lines top to bottom, then
  W column-clue lines left to right, block lengths separated by one space,
  an empty clue written as `0`. Verified on all 10 practice puzzles.
- **Output format — matches exactly.** `solution.txt`: one line per row, exactly
  W characters, `#` filled / `.` empty, newline after each line. No format fix
  was needed. (The solver also writes an extra `grid.txt` with identical
  content; the scorer reads only `solution.txt`, so this is harmless.)
- **Practice-set score (official checker, `check.mjs`): 400,000 / 1,000,000 —
  4/10 puzzles solved exactly** (i001 22×17, i002 23×20, i003 30×24, i004 26×21),
  all 10 answered in valid format. The 6 larger puzzles (i005 44×43, i006 49×40,
  i007 61×66, i008 60×67, i009 65×69, i010 65×68) scored 0 — every row and column
  breaks its clues.
- **House baseline on the same practice set: 200,000** (line-guess 1.0.0 solves
  i001 and i003 only, in 3.1 s). **Our solver beats the baseline on practice:
  400,000 > 200,000.** A reward needs a strictly higher score than the baseline
  on the *scored* set (drawn later from drand round 34527612), not just practice.
- **⚠️ Scoring correction: there is NO partial credit.** The checker awards
  1,000 per puzzle only when *every* clue is satisfied, else 0. The earlier
  assumption of per-cell partial credit (as in the spreadsheet bounty) was
  wrong — the probability fallback's ~0.67 cell accuracy earns 0 points.
- **⚠️ Runtime risk: 52.3 s for the 10-puzzle practice set** (limit 60 s, and
  the kit advises staying near ~20 s because the grader's 1-CPU sandbox runs
  slower). Both runs hit the solver's own 52 s safety cap, i.e. the wall-clock
  abort fired. Two runs on this machine wrote byte-identical outputs, but a
  clock cut-off can answer differently run to run, and on slower hardware the
  run could exceed 60 s → timed out → **scores nothing on any puzzle**.
- **Repo size: 22,480 / 1,048,576 bytes (~2%)** — well under the 1 MiB cap.
  Largest `solution.txt` is 4,550 bytes, under the 8,192-byte cap.

## Test results (2026-12-01, `python3 tests/run.py`)

Hand-built suite: 18 cases — 5 small hand cases, 10 planted random
cases in the bounty's size mix (2× 15–25, 2× 20–30, 2× 40–50, 4×
60–70), 3 structured "blob" cases (picture-like planted grids, 25/45/65).

- **11/18 puzzles solved exactly** (every row and column clue satisfied):
  all 5 hand cases, 18×18, 22×22 (a different valid solution, 0.950 of
  planted cells), 29×29, and all 3 blob cases — including 65×65 blobs
  in 0.2 s.
- **7/18 not finished exactly**: the uniform-random planted cases
  (24×24, 44×44, 49×49, 62×62, 65×65, 68×68, 70×70). For these,
  propagation forces almost nothing (a random grid's clues are weak),
  and exact search needs far more than the per-puzzle budget. The
  probability fallback still gets **0.666–0.714 of planted cells right**
  (vs ~0.50 for blind guessing), so these contribute partial credit
  rather than zero — assuming the sealed checker scores per-cell
  correctness, as the spreadsheet bounty did.
- **Runtime: 36.5 s for the 18-case test set** (limit is 60 s for the
  real 10-puzzle set, which gives each puzzle a larger share).
- **Determinism: two full runs write identical bytes.**
- **DP fuzz test** (`python3 tests/fuzz_dp.py`): 2,000 random lines,
  feasibility / placement counting / forced-cell deduction all agree
  with brute-force enumeration — **0 mismatches** (a second run with a
  different seed and lines up to 24 also gave 0 mismatches). Two real
  bugs were found and fixed by this fuzzing: placement enumeration
  dropped placements ending exactly at the line end, and a shared
  mutable array leaked stale cells between sibling placements.

## ⚠️ Blockers — verify before submitting (most important)

1. **✅ RESOLVED 2026-12-02 ~20:10 CST — kit fetched, formats verified, practice
   set run.** Input `puzzle.txt` (`W H` header, row clues then column clues,
   empty clue `0`) and output `solution.txt` (`#`/`.`, one line per row) both
   match the solver exactly; no I/O fix was needed. Practice score **400,000**
   (4/10 exact), baseline **200,000** — see the verification section above.
   **Remaining risks, not format blockers:** (a) scoring is binary — no partial
   credit, so the 6 unsolved large puzzles earn 0; (b) runtime 52.3 s vs the
   60 s cap, with the wall-clock abort firing — timeout/nondeterminism risk on
   the grader's slower sandbox.
2. **Real puzzles may be easier than my random tests** (structured
   blobs solve in 0.2 s) or as hard as them — the practice-set run in
   (1) is the only way to know. If practice puzzles are random-noise
   like my `m*` cases, expect exact solves on the small ones and
   ~0.67 partial credit on the large ones; that may or may not beat
   line-guess 1.0.0.
3. **Do NOT submit before it opens** (Wed 2026-12-02 20:00 CST).

## What is still needed to submit at 20:00 Dec 2

1. ✅ DONE 2026-12-02 ~20:10 CST: kit fetched, formats verified, practice set
   run (400,000 vs baseline 200,000). No I/O fix needed.
2. **Create a GitHub repo under @sjl2003** containing exactly
   `repo/main.ts` and `repo/LICENSE` (nothing else). Create it *after* the
   20:00 CST opening (already open). Set the repo's GitHub About: website =
   the bounty page URL, topic `makefun` (required by the submission checks;
   learned from the arcade/gardening submissions on 2026-12-02).
3. **Submit via make.fun** before the Dec 4 20:00 deadline. At most 10
   submissions per UTC day, 20 total; the most recent before the deadline is
   the final entry. This bounty requires **no transcript upload**. Lee signs
   with his own wallet in his own browser — Muse does not log in or sign.
4. Do NOT submit before it opens; do NOT log in to make.fun from here —
   the submission step uses Lee's @sjl2003 account.

## Deliberate limitations

- Uniform-random large puzzles (40–70 a side) are not solved exactly
  within budget; they fall back to probability filling (~0.67–0.71 of
  cells right). **Verified 2026-12-02: the checker is binary — a grid that
  does not satisfy every clue earns 0, so this fallback earns nothing.**
  Exact solving of such puzzles would need a much stronger search (e.g. a
  SAT/CP-style engine), which does not fit in the time available and cannot
  use external libraries anyway.
- ~~The checker is assumed to score per-cell correctness (as in the
  spreadsheet bounty); the brief does not state the scoring formula.~~
  **Corrected 2026-12-02: the kit's checker gives 1,000 per puzzle only for
  a grid satisfying every clue, else 0. No partial credit.**
- `puzzle.txt` parsing assumes the `W H` header form; other layouts
  (e.g. `W` and `H` on separate lines) are handled, but a fundamentally
  different kit format would need a parser change — see blocker 1.
