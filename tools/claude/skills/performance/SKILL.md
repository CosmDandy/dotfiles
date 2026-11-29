---
name: performance
description: Speed of a website or service — Core Web Vitals, the critical rendering path, images, fonts, scripts, caching, server response, and the algorithms and data access behind it. Measures first, changes one thing, re-measures, and reports the gain in numbers.
when_to_use: Any work on page load, rendering, interaction latency, bundle weight, server response time, slow endpoints, slow queries, hot loops, or build time. Triggers - «ускорь», «медленно грузится», «оптимизируй скорость», «Lighthouse», «LCP», «CLS», «INP», «Core Web Vitals», «почему тормозит», «долгий ответ», «тяжёлая страница», «алгоритм», «сложность», make it faster, page speed, profile this.
---

# Performance

Speed work without a number is guesswork. Every claim is a measurement taken
the same way before and after; every proposal comes with the expected gain
and how it will be verified.

## Method

1. **Baseline.** Measure before touching anything, on the conditions users
   have: mobile, throttled (Lighthouse mobile preset — 4× CPU, slow 4G), cold
   cache. Lab numbers are noisy: 3–5 runs, report the median. Field data
   (CrUX, Метрика «Отчёт о скорости», RUM) beats lab when it exists.
2. **Find the bottleneck.** The Lighthouse trace, the Performance panel,
   the network waterfall, a server profile. Name what dominates the metric
   that is failing — do not optimize what is already fast.
3. **One change, re-measure.** Batched changes make attribution impossible.
4. **Report** in the output format, with before/after numbers.

## Targets

At the 75th percentile, mobile:

| Metric | Good | What usually drives it |
|---|---|---|
| LCP | ≤ 2.5 s | TTFB, render-blocking CSS/JS, the hero image, font loading |
| INP | ≤ 200 ms | long tasks on the main thread, heavy handlers, third-party scripts |
| CLS | ≤ 0.1 | images and embeds without dimensions, late fonts, injected banners |
| TTFB | ≤ 0.8 s | server work, no cache, distance to the user, redirects |

A project's own budgets (bytes per page, request count) take precedence —
look for them in its checks before using these.

## Levers, by usual impact

**Critical path**
- The LCP element is discoverable in the HTML, not injected by JS; its image
  is `fetchpriority="high"`, not lazy, preloaded if referenced from CSS.
- Critical CSS inline, the rest non-blocking; no render-blocking scripts in
  `<head>` (`defer` / `type=module`).
- No redirect chains; HTML itself cached where possible.

**Images**
- AVIF/WebP with a fallback, `srcset` + `sizes` matched to real layout widths,
  explicit `width`/`height` (CLS), `loading="lazy"` below the fold only.

**Fonts**
- Subset, `woff2`, `font-display: swap` or `optional`, preload only the one
  or two faces used above the fold; size-adjusted fallback to kill the shift.

**JavaScript**
- Weight shipped per page; unused code; long tasks > 50 ms split or deferred.
- Third parties (analytics, chat widgets, maps) are the usual INP and TBT
  killer: load after interaction or idle, measure each one's cost.

**Network and server**
- Compression (brotli/zstd), HTTP/2 or 3, long `Cache-Control` with hashed
  asset names, `immutable`; short cache on HTML.
- TTFB: where the time goes on the server — framework startup, DB, external
  calls — before adding a CDN.

**Algorithms and data access**
- Complexity of the hot path: nested loops over growing collections, repeated
  work that could be computed once, sorting inside a loop.
- N+1 queries, missing indexes (`EXPLAIN`), unbounded result sets, chatty
  calls to external APIs that could be batched or cached.
- Profile before rewriting: `py-spy` / `cProfile` for Python, the Chrome
  Performance panel for the browser, `perf` / flame graphs for native code.
- Caching has a cost: invalidation and staleness — state both.

## Output format

```
[impact] short title
  metric:   which metric it moves, measured value now
  cause:    what in the trace/profile shows it, file:line where relevant
  change:   the concrete change
  expected: estimated gain and why
  verify:   the exact command/run that will confirm it
```

Impact: `high` — moves a failing metric across its threshold; `medium` —
measurable gain on a passing metric; `low` — hygiene. End with the baseline
table (metric, value, runs, conditions) and what was not measured.
