# Moni design system – round 4 implementation plan

**Goal:** Bring the interface onto the "Moni" design system agreed on 2026-12-15 (round 4): new type, colours and
shapes everywhere, and a rebuilt Overview and Server detail. Charts get room, tables show at most five columns by
default with a column picker.

**Sources:** Design system "Moni" (claude.ai artifact, tokens, rules and component previews) and the design canvas
"Moni Manager Redesign", boards "Übersicht – Vorschlag 4" and "Serverdetail – Vorschlag 4". The operator approved
the direction on 2026-12-15; the account layout (three tabs) is deliberately out of scope and stays as it is.

**Architecture:** Restyle in place. Colours stay in `frontend/src/styles/tokens.css` only, strings in
`frontend/src/strings/en.ts` and `de.ts`. Existing token names keep working so pages not touched here pick up the new
look automatically. No new framework; Recharts stays.

## Constraints

- One new dependency pair, exactly pinned and older than 14 days: `@fontsource/geist-sans` and
  `@fontsource/geist-mono` 5.3.0 replace IBM Plex Sans and JetBrains Mono.
- Numbers use the sans face with tabular figures; mono only for image names, IDs and paths.
- Colour is never the only signal: status pills carry a word, second chart series stay dashed.
- Contrast 4.5:1 for text in light and dark, 3:1 for control borders and the focus ring.
- Gradients only inside charts (area fade). No glows on chrome.
- No new backend data in this round: the disk forecast and 30-day reachability from the canvas wait for a later
  round. The Overview shows what the API already delivers.

## Tasks

1. **Foundations.** Tokens for light and dark (neutral greys, ink as primary, `surface-inverse`, data colours,
   status text colours), Geist, `num` without mono, card radius 20 and shadow ring, focus ring 2 px.
2. **Shell.** Sidebar on `bg` with icons, group labels and a raised current item; content on a rounded `surface`
   sheet inset from the window.
3. **Building blocks.** Button (ink primary, 40 px, radius 12), segmented control, status badge with dot, page tabs
   as pills, table header in overline style on `surface-2`, meter bars 8 px rounded.
4. **Overview.** Metric cards as raised body in a sunken shell with badge and footer; load chart beside a dark
   gauge card for the fullest file system; attention list as a card; server table with column picker (five default
   columns, choice kept in `localStorage`).
5. **Server detail.** Metric cards in the new style, charts at full width and at least 240 px high, memory gauge,
   container table with the column picker.
6. **Checks.** `npm run lint`, `typecheck`, `test`, `build`; axe in the component tests; before/after screenshots
   in light and dark for the pull request.

## Review focus

- Dark mode: every new token has a dark value; the dark gauge card turns light there and stays readable.
- Pages not rebuilt here (alerts, admin, account, sign-in) still look coherent with the new tokens.
- Column picker: the name column cannot be hidden; a stored choice with unknown columns falls back to the default.
