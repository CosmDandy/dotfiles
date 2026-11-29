---
name: ux
description: UX and UI of a conversion site or app on phones and desktops — one goal per screen, nothing extra on screen, the shortest path to the order, touch ergonomics, forms, adaptive layout at real widths, visual consistency and accessibility. Works from screenshots and the rendered page, not from the source alone.
when_to_use: Any new or changed page, screen, component, form, layout, navigation or copy placement; before showing visual work to the owner. Triggers - «UX», «UI», «дизайн», «посмотри как выглядит», «на телефоне», «мобильная версия», «адаптив», «удобно ли», «интуитивно», «лишнее на экране», «конверсия», «форма заявки», «кнопка», «вёрстка поехала», how does it look, mobile layout, is this usable.
---

# UX and UI

The page exists so that a visitor does one thing — usually, orders. Every
element either moves them toward that action, answers a question that would
stop them, or is noise. The check is made on the rendered page at real
widths, because the source hides what the screen shows.

Taste — palette, mood, illustration style — belongs to the owner. This skill
reports hierarchy, clarity, ergonomics, consistency and defects; it names a
taste question as a question, not as a finding.

## Procedure

1. **Render.** Screenshots at 360, 390, 414 (phones), 768 (tablet), 1280 and
   1920 (desktop); light and dark theme if the site has both; the first
   screen and the full page. Use the project's own tooling when it exists (a
   `shots` target, a Playwright script); otherwise Playwright directly.
2. **Walk the path.** From the landing screen to a submitted order on a
   phone: count screens, taps and fields. Every step that can go, goes.
3. **Per screen, ask:** what is the one thing this screen asks the visitor to
   do? If there are two, one is in the way.
4. **Checklist** below.
5. **Report** in the output format, worst first, each finding tied to a
   screenshot and a width.

## Checklist

**Focus**
- The first phone screen shows what is offered, for whom, and the primary
  action — without scrolling.
- One primary button style per screen; secondary actions visibly secondary.
- Nothing decorative competes with the action: no auto-playing carousels,
  pop-ups before intent, blocks repeated from elsewhere on the page.
- The questions that stop an order — price, what is included, trust
  (reviews, guarantees), how fast — are answered next to the action.

**Touch and ergonomics**
- Tap targets ≥ 44×44 px with spacing; primary actions within thumb reach
  (bottom half) on phones; a sticky action only if it hides nothing.
- No hover-only interactions; no horizontal scroll at any width; safe-area
  insets respected on notched phones.

**Forms**
- The minimum fields to act; optional ones marked or removed.
- The right keyboard: `type="tel"` / `inputmode="numeric"` for digits,
  `type="email"`, correct `autocomplete`; input font ≥ 16 px (iOS zooms below).
- Labels stay visible while typing; errors next to the field, in plain words,
  shown on blur, not only on submit; the success state says what happens next.

**Layout and consistency**
- Spacing, radii, shadows, type scale and colors from one system; a block that
  looks lit or elevated differently from its neighbours is a defect.
- Text measure 45–75 characters on desktop; no orphan headings at a width.
- Images keep aspect ratio; nothing shifts after load (CLS).

**Accessibility**
- Contrast ≥ 4.5:1 for body text, ≥ 3:1 for large text and UI boundaries.
- Visible focus state; the path to the order works by keyboard.
- `prefers-reduced-motion` respected; animation never delays the action.

## Output format

```
[severity] short title
  where:   page, block, width(s), theme — screenshot path
  problem: what the visitor experiences
  why:     which checklist point, and its effect on the order
  fix:     the concrete change (CSS/markup/copy placement)
```

Severity: `blocker` — the order is harder or impossible (broken layout, hidden
action, wrong keyboard, overflow); `major` — friction or distraction on the
path; `minor` — polish. End with the path count (screens/taps/fields to an
order) and the taste questions for the owner, separately.
