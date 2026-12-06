# Visual Design Language — _Mastering Cashu_

Every figure in _Mastering Cashu_ is a hand-crafted, vector **SVG** stored under `images/chNN-<slug>.svg` and embedded in AsciiDoc via `image::images/chNN-<slug>.svg[width=100%]`.

All four visual families — **Illustrations & Analogies**, **Lifecycle & Protocol Sequence Diagrams**, **Data Graphs & Comparison Charts**, and **Tables** — share one coherent editorial design language matched to `theme/mastering-cashu-theme.yml` (trade paperback, 7 in × 9.1875 in, ~5.3 in printable width).

---

## 1. Canvas, Grid & Typography

- **ViewBox width:** `640` (maps cleanly to the 5.3 in printable column; height typically `220`–`420`, never taller than `560` so a figure + caption fits comfortably on one page).
- **Safe padding:** `16px` outer margin inside the `viewBox`.
- **Fonts (Prawn-SVG safe):**
  - Titles, axis labels & prose captions: `font-family="Noto Sans, Helvetica, Arial, sans-serif"`
  - Math symbols, hex, serials, numbers & wire payloads: `font-family="DejaVu Sans Mono, Courier, monospace"`
- **Text sizes (in `viewBox="0 0 640 H"` coordinates):**
  - Figure / panel title: `13px`, `font-weight="bold"`, `#111111`
  - Subtitle / axis title: `11px`, `font-weight="bold"`, `#333333`
  - Step badge / actor label: `11px`, `font-weight="bold"`
  - Body annotation / tick label: `10px`–`10.5px`, `#4A4A4A`
  - Mono symbol / serial / amount: `10.5px`, `#1A1A1A`
- **Prawn-SVG compatibility rules:**
  - Use basic primitives only: `<rect>`, `<circle>`, `<ellipse>`, `<line>`, `<polyline>`, `<polygon>`, `<path>`, `<text>`, `<g>`, simple `<defs>` (`<marker>`).
  - **Avoid** `<foreignObject>`, CSS `<style>` blocks, `filter` drop-shadows, complex `clipPath`, or external font URLs. Set `fill`, `stroke`, `stroke-width`, `font-family`, `font-size`, and `text-anchor` as explicit attributes on elements.

---

## 2. Shared Color Palette (High-Contrast Print-First)

| Role | Hex | Usage |
|---|---|---|
| Ink primary | `#1A1A1A` | Primary outlines (`stroke-width="1.5"`), headings, axes, main series/arrows |
| Ink secondary | `#4A4A4A` | Subtitles, secondary connectors, dashed comparison series, tick labels |
| Muted rule | `#CCCCCC` | Panel frames, subtle chart gridlines (`stroke-width="0.75"`), dividers |
| Paper surface | `#FFFFFF` | Slip of paper, actor cards, clean chart plot area |
| Soft tint | `#F5F5F5` | Panel background, envelope exterior, subtle container fills |
| Carbon / blind fill | `#E5E5E5` | Carbon-lined envelope interior, blinded/hidden state (dashed inner border) |
| Primary accent (Cashu / optimal) | `#B45309` (amber-ochre) | Mint stamp/seal, verified proof, **winning/Cashu curve or bar** in comparison graphs |
| Accent tint | `#FEF3C7` | Subtle fill inside mint seal, verified ecash note, highlighted optimal region |
| Secondary series (contrast) | `#2563EB` (slate-blue) | Second comparison series in charts (e.g., decimal denominations) when 3 series are plotted |
| Danger / rejected / naive | `#991B1B` (deep crimson) | Double-spend rejection, invalid proof X-mark, **worst-case / privacy-leaking series** in graphs |

---

## 3. The Four Visual Families

### Family A — Conceptual Illustrations & Analogies
Reuse the same physical metaphors across all 14 chapters so readers recognize concepts at a glance:
1. **Blank Slip / Secret (`x`, `Y`):** Crisp white rectangle (`rx="3"`, `stroke="#1A1A1A"`) with a dashed serial line (`serial: x` or `Y = hash_to_curve(x)`).
2. **Carbon-Lined Envelope / Blinding Factor (`r`, `B_`):** Folded envelope (`#F5F5F5` exterior, `#E5E5E5` shaded inner flap/lining, dashed inner outline) enclosing the slip so the serial is hidden.
3. **Mint Stamp / Blind Signature (`k`, `C_`, `C`):** Circular double-ring seal (`stroke="#B45309"`, `fill="#FEF3C7"`) bearing the denomination (`100 sat` / `k`).
4. **Unblinded Ecash Note / Proof (`(x, C)`):** The white slip *out* of the torn envelope, carrying the `#B45309` seal beside its visible serial `x`.
5. **Anonymity-Set Crowd / Buckets:** Stacked uniform `#FEF3C7` coins in shared denomination buckets (`1`, `2`, `4`, `8`, `16`) vs. an isolated `#991B1B`-outlined singleton coin (`1,337 sat`) to make privacy-set intuition instant.
6. **Multi-Step Storyboards:** 2×2 grid or 4-panel horizontal strip with numbered black circle badges (`1`, `2`, `3`, `4` — white bold number inside `#111111` circle) and directional arrows between panels.

### Family B — Lifecycle & Protocol Sequence Diagrams
For multi-party flows (e.g., *The Four-Stage Lifecycle of 13 Sats*, minting, swapping, melting, NUT-18 payment requests):
- **Actor headers (top row):**
  - **Wallets (Alice, Carol):** White rounded box (`rx="4"`, `stroke="#1A1A1A"`, `stroke-width="1.5"`), bold dark label.
  - **Mint (Bob):** Solid `#111111` header bar with white bold text (or double-bordered vault box) so the Mint stands out visually from wallets.
  - **Lightning / Bitcoin Rail:** Subtle `#F5F5F5` box with dashed `#4A4A4A` border.
- **Lifelines:** Vertical dashed `#CCCCCC` lines (`stroke-dasharray="4,3"`).
- **Stage bands:** Group multi-step lifecycles into subtle alternating `#FAFAFA` / `#FFFFFF` horizontal bands with a left-aligned stage badge (`1. Mint`, `2. Send`, `3. Swap`, `4. Melt`) in `#111111` bold text.
- **Message arrows:** Solid `#1A1A1A` arrow for HTTP/protocol messages (`POST /v1/mint/bolt11`, `B_`), `#B45309` arrow for ecash token/proof transfers (`1 + 4 + 8 sat`), dashed `#4A4A4A` arrow for Lightning/settlement rails. Always put crisp mono payload labels *above* the arrow with ≥ 6px clearance so text never touches a line.

### Family C — Data Graphs & Comparison Charts
Whenever a chapter explains a **quantitative trade-off** (e.g., Power-of-Two vs. Decimal vs. One-Key-Per-Integer denominations, proof count `floor(log2(N)) + 1` growth, keyset size vs. anonymity set, fee growth, or token byte size), plot it as a crisp editorial SVG chart:
- **Plot frame:** Clean L-shaped axes (`#1A1A1A`, `stroke-width="1.25"`) with no heavy top/right box borders; horizontal-only faint gridlines (`#CCCCCC`, `stroke-width="0.6"`, `stroke-dasharray="2,3"`).
- **Direct labeling (no distant legends when avoidable):** Label each curve or bar group directly at its right end or peak in matching color so the reader's eye never bounces back and forth.
- **Series hierarchy:**
  - **Cashu / Power-of-2 / Recommended:** Solid `#B45309` line (`stroke-width="2.25"`) or `#FEF3C7` fill with `#B45309` border — visually the clear hero.
  - **Alternative (e.g., Decimal 1/10/100):** Dashed `#2563EB` or `#4A4A4A` line (`stroke-width="1.5"`, `stroke-dasharray="5,3"`).
  - **Naive / Broken (e.g., One key per integer):** Dotted/solid `#991B1B` line (`stroke-width="1.5"`) shooting off-scale or annotated with a crisp callout (`1,000,000 keys → zero anonymity`).
- **Takeaway callout:** Include a short 1-line subtitle or direct annotation box (`At N = 1,000,000 sats: 20 keys max`) so the chart communicates its entire point in 3 seconds.

### Family D — Tables (AsciiDoc Native)
Tables inherit `theme/mastering-cashu-theme.yml` (dark `#111111` header, crisp `#FAFAFA` striping):
- Use tables for **exact lookup specs** (wire fields, HTTP routes, error codes, worked binary decompositions) — use **Family C Graphs** when the goal is showing *scaling, comparison, or effectiveness*.
- Keep cell text concise (never mini-paragraphs inside cells), right-align numeric columns (`>`), wrap math/wire identifiers in monospace, and wrap compact tables in `[%unbreakable]` so a 5-row table never splits 3+2 across pages.

---

## 4. Verification Checklist (Before Moving to Phase 5)

- Every SVG renders cleanly inside `mastering-cashu.pdf` (verified via `tools/render-pages.sh` PNGs).
- Zero text clipping, zero overlapping labels, zero arrows colliding with text.
- Every symbol shown in an SVG (`x`, `r`, `B_`, `k`, `C_`, `C`, `Y`, `N`, etc.) matches the exact symbol and definition in the surrounding prose.
- Every conceptual analogy, multi-party lifecycle, or quantitative comparison has a clean, consistent visual from Families A–D rather than relying on fragile ASCII art or walls of text.
