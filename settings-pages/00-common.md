# Common rules, shared tokens and shared components for the Settings pages

## 1. Context
Settings > General is already built. The four pages in this job (AI & Data, Indexing, GitHub, Members) share its layout: icon rail, 220px settings sub-navigation, 720px content column. Reuse the existing shared settings layout, dirty-state form hook, toasts and role checks. Sub-navigation items for pages that are not built yet (Profile & Preferences, Security) stay inert (`aria-disabled`, tooltip "Coming soon"). As each page here is finished, turn its sub-nav item into a real link.

## 2. Screenshot notes
- Screenshots are 1202x763. They show the Stitch window with a dark frame around it and a dark shadow above the top bar. Those are capture artifacts, not part of the design. The page area is the inner window (about x 9 to 1183, y 14 to 748). Crop the frame before comparing, and compare at a viewport matching the inner area (about 1174x734) as well as 1440x900 and 1920x938.
- The `Screenshot ... -43-1` duplicate was removed; each page has a top and a scrolled screenshot.

## 3. Token alignment (decision made, implement it)
These four pages use the dashboard token set (canvas #F7F7FA, text #14131F, secondary #5D5C70, borders #E5E3EE). Settings > General used a slightly different set (#FAF9FD, #17171F, #55546A, #E4E2EC, danger borders #FECACA / #FCA5A5). Make one Settings token set from the values below and apply it to General too. Report the visible change on General (it should be barely perceptible).

Fonts (font-style normal): Display "Overpass" 600, 700; Title / Body / Label "Commissioner" 400, 500, 600; Monospace "Red Hat Mono" 400, 500, 600.
Type scale: headline-sm 20/28, -0.25px, 600; title-md 16/24, -0.1px, 600; body-md 15/22, 400; body-sm 13/18, 400; label-lg 14/20, 500; label-md 12/16, 0.2px, 500; label-eyebrow 12/16, 0.1em, 600, uppercase; mono-sm 12/18, 400; mono-xs 12/16, 500.

Surfaces, borders, text:
- Canvas and sub-nav (.set-canvas / .set-subnav) #F7F7FA, text #14131F
- Left icon rail (.set-sidebar) #F0EFF6, right border 1px solid #E5E3EE
- Topbar and surface cards (.set-topbar / .set-surface) #FFFFFF, 1px solid #E5E3EE, no shadow
- Borders and dividers (.set-border / .set-divide) #E5E3EE
- Primary text #14131F; secondary #5D5C70; error text and border #BA1A1A
- Primary accent (.set-accent / .set-bg-accent) #2A2FC9 (hover #2226CA, text #FFFFFF, disabled opacity 0.45)
- Active icon-rail pill (.dash-nav-active) #FFFFFF, 1px solid #E5E3EE, #14131F text, radius 9999; indicator bar (.dash-nav-bar) 4x16, radius 9999, #2A2FC9
- Active settings sub-nav item (.set-nav-active) #FFFFFF, 1px solid #E5E3EE, #14131F, radius 6
- Banners: .banner-amber #FFFBEB bg, 1px solid #FDE68A, #92400E text; .banner-indigo #EEF0FF bg, 1px solid #C7CBF7, #1E2296 text
- Toggle: track 40x24, radius 9999, 2px transparent border; on #2A2FC9, off #D2D0DF; knob 20x20 #FFFFFF, translateX(16px) on, 0 off
- Status badges: .badge-ready #065F46 on #ECFDF5, 1px #A7F3D0; .badge-indexing #2A2FC9 on #EEF0FF, 1px #C7CBF7; .badge-amber #92400E on #FFFBEB, 1px #FDE68A; .badge-owner #14131F on #F0EFF6, 1px #E5E3EE; .badge-pending #2A2FC9 on #EEF0FF, 1px #C7CBF7; .badge-expired #92400E on #FFFBEB, 1px #FDE68A; .badge-revoked #5D5C70 on #F0EFF6, 1px #E5E3EE
- Segmented control: .set-seg-active #FFFFFF, #14131F, 1px #E5E3EE; .set-seg-idle transparent, #5D5C70, 1px transparent
- Danger: .set-danger-box #FFFFFF, 1px solid #E8C5C5; .set-danger-btn (outline) #FFFFFF, 1px #E2A3A3, #B91C1C text (hover #FEF2F2 bg, #DC2626 border); .set-danger-solid (modal confirm) #DC2626 bg and border, #FFFFFF text (hover #B91C1C, disabled opacity 0.45). Note: the Members export calls the solid one ".set-danger-btn"; keep the two names above so they do not collide.
- Form focus: border-color #2226CA, box-shadow 0 0 0 1px #2226CA. Transitions: 120ms ease-out; drawer 200ms cubic-bezier(0.2, 0, 0, 1).

## 4. Shared shell and sub-navigation (identical on all four pages)
- Outer shell flex; min-height 100vh (height 100vh; overflow hidden at lg); .set-canvas.
- Icon rail (`<aside>`): lg+ collapsed width 64 (expands to 240), padding 8, align-items center, justify-content space-between. Mobile drawer 240px, padding 16, backdrop rgba(27, 27, 36, 0.3). Top group gap 16, padding 16 (8 at lg); brand row gap 8, padding 4, 24x24 icon (#14131F), collapse button 28x28 radius 6. Workspace and repo switchers padding 8 (8 4 at lg), gap 8, radius 12, #FFFFFF, 1px #E5E3EE; workspace avatar 20x20 radius 4, #1B1B24 bg, #F2EFFC text. Nav links gap 4, padding 8 (8 4 at lg), radius 9999, label-lg. Bottom group (Settings active) padding 16 (8 at lg), gap 4, border-top 1px #E5E3EE; Settings uses .dash-nav-active + .dash-nav-bar; profile avatar 24x24 radius 9999, #E0E0FF bg, #252969 text.
- Top bar (`<header>`): sticky; top 0; z-index 30; min-height 52; .set-topbar; border-bottom 1px #E5E3EE; padding 0 16 (0 24 at lg); flex; space-between; gap 16. Breadcrumb (gap 4): mobile menu button 32x32 radius 12; `acme-eng / Settings` body-sm #5D5C70; current page label-lg #14131F. Right (sm+): ⌘K trigger (padding 4 8; radius 12; #FFFFFF; 1px #E5E3EE; mono-xs; #5D5C70).
- Sub-navigation (`<aside>`): lg+ width 220; flex-shrink 0; .set-subnav; border-right 1px #E5E3EE; padding 24 16; overflow-y auto. Below lg: horizontal scrollable strip, border-bottom 1px #E5E3EE, padding 8 16. Groups wrapper flex column, gap 16 (24 at lg). Group header (Workspace, Your Account) padding 0 8 4, label-eyebrow #5D5C70. Group divider (lg+) border-top 1px #E5E3EE. Items (gap 4): padding 4 8; gap 8; radius 6; label-md. Active uses .set-nav-active with #2A2FC9 icon; inactive: 1px transparent border, #5D5C70, hover rgba(255, 255, 255, 0.6).
- Main (`<main>`): flex 1; min-height 0; overflow-y auto; padding 24 16 (32 at lg). Content column: width 100%; max-width 720; margin 0 auto; flex column; gap 24 (32 on GitHub). Page header: gap 4; padding-bottom 16; border-bottom 1px #E5E3EE; `<h1>` headline-sm; subtitle body-md #5D5C70.
- Shared modals: backdrop fixed inset 0; z-index 50; rgba(27, 27, 36, 0.4). Action modal card: max-width 448; #FFFFFF; radius 12; 1px #E5E3EE; backdrop padding 16, centered; header padding 16 24, border-bottom 1px #E5E3EE, title title-md; body padding 24, gap 16; inputs and selects padding 8, radius 6, 1px #E5E3EE, body-sm (confirmation slug input mono-xs); footer padding-top 8, border-top 1px #E5E3EE, gap 8, buttons padding 4 16, radius 6, label-md. ⌘K dialog: max-width 576; radius 16 at sm+; 1px #C6C5D8; search row padding 16, gap 8, border-bottom 1px #E5E3EE (body-md input, ESC badge padding 4, radius 6, #EFECF9, mono-xs); results padding 16, gap 8.
- Toast: fixed bottom-6 right-6; z-index 50; padding 8 16; radius 6; 1px #E5E3EE; #1B1B24 bg; #F2EFFC text; label-md.

## 5. Shared decisions (apply unless I say otherwise)
**Permission matrix.** Create one server-side function `can(role, action)` and use it in every endpoint and in the UI (disabled states). Roles come from the Members page: Owner (complete control: billing, ownership transfer, workspace deletion), Admin (manage members, invitations, connected GitHub repositories and workspace settings), Member (explore architecture, search code and run AI investigations across permitted repositories).
| Action | Owner | Admin | Member |
|---|---|---|---|
| View settings pages (read-only for members; member emails hidden) | yes | yes | yes |
| Edit General, Indexing, AI & Data toggles and patterns | yes | yes | no |
| Reconnect own GitHub account | yes | yes | yes |
| Disconnect GitHub for the workspace | yes | no | no |
| Invite, revoke or resend invitations | yes | yes (Member role only) | no |
| Change roles, remove members | yes | Members only (not Admins or Owner) | no |
| Transfer ownership, delete workspace, delete all saved investigations | yes | no | no |
Add tests for every cell. Every denial returns 403 (or 404 for non-members). The last Owner can never be removed or demoted. Nobody can change their own role.
**Read-only state.** Members see these pages with inputs disabled and a body-sm note "Only owners and admins can change these settings."
**Shared components to build once** (in the shared settings layer): accessible Toggle (`role="switch"`, `aria-checked`, label linked), Banner (amber and indigo, with optional right action), ActionModal (focus trap, Esc closes, returns focus, `aria-modal`), Toast (`aria-live="polite"`, auto-dismiss 4s), DataTable (header, 44px rows, footer, empty state), SegmentedControl (`role="tablist"`), StatusBadge, DefinitionList rows, ConfirmByTyping input. Add a date helper with one consistent absolute-date format across Settings (the designs mix "March 18, 2025" and "3 Nov 2026"; use the user's locale via Intl) and a relative-time helper.
**Audit log.** If an audit table exists, write an entry for every mutation here (who, what, when; no code, no names of files). If none exists, propose a minimal one and ask me; do not skip silently.
**Email.** Check whether transactional email infrastructure exists. Needed by Members (invitations). Do not invent a provider; see `04-members.md`.
**Form behaviour (Indexing and AI & Data).** Explicit Save where the design has a Save button; instant save with a toast where the design has only a toggle. Dirty tracking, Saving, Saved, error and validation states as built for General. Warn before leaving with unsaved changes. Optimistic concurrency with an `updatedAt` version (409 with a clear message).
**Truthfulness rule.** For every static sentence in the designs that makes a claim, verify it against the code and report: true, false or unverifiable. Ship only true text. Unverifiable legal or privacy claims stay behind a flag I control.

## 6. Process for every phase
1. Inspect what exists for the page; write a plan with the questions; wait for my answers before schema, privacy or legal changes.
2. Build the frontend against a typed fixture at the preview route; compare with the screenshots (cropped as in section 2); fix differences.
3. Build the backend, tests and integration.
4. Run: type check, lint, build, unit tests, Playwright smoke (clean, dirty, error, read-only, modal states; zero console errors), e2e for the flows listed in the page file, Lighthouse accessibility (95 or higher).
5. Report: plan and my answers, what you ran and could not run, migrations I must apply, before and after captures, token or copy differences, claims you refused to ship, inert links, commit block if `.git` is read-only.
