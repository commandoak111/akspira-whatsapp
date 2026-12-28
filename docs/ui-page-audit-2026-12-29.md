# UI page audit — 2026-12-29

Karuna: spacing, inconsistent width, unnecessary long pages. Standard: clean
Inbox (fits window, 40px desktop / 44px mobile controls), Venue theme.
Baseline metrics: `screenshots-clean-system/p1/metrics.json`
(main scroll height / viewport, 1280×800 and 390×844).

| Page | Desktop | Mobile | Main cause |
|---|---|---|---|
| Auth | fits | fits | empty brand half, tall card |
| Dashboard | 959 | 1381 | KPI cards clipped at 40px, 5+2 card rows, demo/packages/checklist stack |
| Inbox | 800 | 844 | fits; list capped 100, tools/composer density |
| Contacts | 1685 | 5137 | no pagination, add+import panels always open, 320px mobile cards |
| Flows | 1161 | 1516 | preset+checklist before simulator, chat unbounded, mobile preset clip |
| Bookings | 863 | 1917 | no pagination, readiness panel, toolbar stack, group table chrome |
| Templates | 1445 | 3065 | no pagination, create form always open, tall rows |
| Campaigns | 800 | 1487 | no pagination/search, create stack, test number buried |
| Products | 923 | 2180 | no pagination, mobile labelled cards, readiness + add form |
| Reports | 1093 | 1709 | KPI 5+4 rows, summary duplicates cards, daily table stretched |
| Billing | 800 | 1400 | hero dead space, hero actions duplicate tabs |
| Audit | 1696 | 11296 | load-more append, mobile detail column crush |
| Settings | 2783 | 5379 | all sections stacked, anchor-only subnav |
| Modals | — | — | single-column lg forms, tall head/footer |
| Shell | — | — | 3 content widths, mobile header truncation, chrome stack |

## Cross-page P0/P1
- P0 Global `button{height:var(--control-h)}` clips button-cards (dashboard
  KPI values), preset cards, chips, nav. Fix: min-height + height:auto,
  explicit height only on true controls.
- P1 PageHead breadcrumb+title+desc ≈74px on every page; topbar repeats
  project. Fix: one compact row, title+desc inline, actions right.
- P1 Width edges differ: page 1240px/24px gutter, topbar full-bleed,
  inbox full-bleed. Fix: same gutter, page padding 16/20/32.
- P1 Stacked margins panel/toolbar/h3 = 30px gaps. Fix: 12px rhythm.
- P1 Control heights 32/36/42/48 exceptions. Fix: remove overrides,
  segmented/mini/chip aligned to system (chips intentionally 32).
- P1 Search visible label wastes row vs inbox. Fix: sr-only label.
- P1 Phantom table scrollbar. Fix: fixed layout where safe, wrap pills.
- P1 Pagination missing on long lists. Fix: shared footer component
  (range, page-size, prev/next, numbers), preserve search/filters,
  reset page only on filter change, clamp after reload.

## Per page P0/P1 (fix list)
- Auth: brand column narrower, card compact, links one row, controls 40/44.
- Dashboard: card height auto, 4+3 KPI grid, checklist after cards,
  demo collapsed, packages line removed, one-line alerts.
- Inbox: load-more pagination footer (limit grows, filters preserved),
  tools/composer density, saved-chip row containment, mobile filter grid.
- Contacts: pagination 10/25/50, add/import collapsed details,
  compact mobile rows, chip height 28, toolbar one row.
- Flows: simulator first / preset+checklist collapsed, checklist grid,
  chat max-height internal scroll, preset card height auto.
- Bookings: pagination 5/10/20 regrouped slice, readiness one-line,
  toolbar one row, compact mobile cards, row padding 8.
- Templates: pagination 5/10/20, create collapsed, pill fit-content,
  action column reserved, mobile name normal case.
- Campaigns: search+status toolbar, pagination 5/10/20, create grid
  second row, test number in toolbar, fixed action width.
- Products: pagination 10/25/50, compact mobile row, readiness strip,
  add form collapsed/grid spans, amount header right.
- Reports: KPI 3×3 equal, remove duplicate summary, daily table capped,
  failed/daily pagination, segmented mobile grid, empty strip.
- Billing: remove hero action duplication, hero density, mobile facts
  grid, wallet facts strip, top-up inline, invoices/wallet pagination.
- Audit: replace load-more with pagination 25/50/100, mobile detail
  full-width, detail column wider, header alignment, filter caps.
- Settings: real tabs one section at a time, slim demo/next-step,
  facts grid fixed, form spans, hours grid fix, sticky save.
- Modals: lg form 2-col, head padding down, footer side-by-side 44px,
  field gap one system, body scroll with fixed head/footer.
- Shell/mobile: header project flex, search full width, bottom-nav
  padding token, sidebar density, duplicate badges reduced.

## Remaining / P2
- Server-side pagination for contacts/bookings/templates/campaigns/
  products (client slice now; API returns full lists).
- Inbox needs-human triage server-side for exact totals.
- HttpOnly cookie auth (Venue model) needs custom domain.
