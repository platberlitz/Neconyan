# Neconyan design system

Neconyan is skinned by four stylesheets loaded in this order: `public/style.css` (upstream base), `public/css/neconyan-tabs.css` (shell), `public/css/neconyan.css` (theme tokens and layout), `public/css/neconyan-calico.css` (the Calico palette and cat decorations). Phone-only rules live in `public/css/neconyan-mobile-shell.css`, which is linked with `media="(max-width: 768px)"`.

## Design for what people actually use

Every screen is built around the thing the user came to work with, and everything else steps back. Before adding or moving anything, ask what the user is doing on that screen and give that the space, the size and the first tap.

- The chat is the product. Messages, the composer and Send/Stop get the most room, the largest type and the easiest reach (bottom of the screen on phones, under the thumb). Nothing covers them by default, and nothing pushes them off screen.
- Order by use, not by how the code is organised. The actions people reach for every session (pick a character or recent chat, write, regenerate, swipe, edit a message, switch connection) sit one tap away. Settings people change once (API keys, formatting, theme) live in sheets and Fine-tuning groups, still reachable, never in the way.
- The current task wins the screen. When a sheet or editor is open, its own content is what gets the space: the field being edited, the list being picked from. Decoration, help text and secondary controls shrink or collapse before the working area does.
- Defaults should already be right. Pick the value most people want so the common path needs no setup; a toggle is a last resort, not a way to skip a decision.
- Cut what nobody works with. A control that is rarely used and duplicated elsewhere goes; an empty state that only says 'nothing here' gains the one action that fills it.
- Phones first. The owner and most users are on a phone, so check the phone layout before calling a change done, and never ship a phone layout that is a squeezed desktop one.

## Drawers and buttons

- **All drawers MUST have a visible arrow** on the control you use to open and close them. The arrow MUST change direction when the drawer opens and change back when it closes. For a section that opens downwards, point down when closed and up when open. Keep the arrow visible in both states, even when the heading wraps.
- **All buttons MUST look like buttons** before you tap or hover over them. Give the whole tap target a visible fill or border and padding around the label or icon. This includes icon-only buttons. A pointer cursor or a colour change on hover won't help anyone on a phone.
- Check both rules on phones and desktop in every Shell Style. Open and close each drawer and check that you can see the arrow both ways.

## Colour tokens (`--neco-*`)

All colours flow from a small token set on `body.neconyan`. Themes only change SmartTheme colours; the tokens follow.

| Token | Role | Calico dark | Calico light |
|---|---|---|---|
| `--neco-canvas` | Page background behind everything | `#161716` | `#f6f2e8` |
| `--neco-surface` | Panels, sheets, cards, the bottom bar box | `#242420` | `#fffaf0` |
| `--neco-raised` | Hover and active fills, chips | `#302e29` | mix of surface and ink |
| `--neco-rail` | Workspace sidebar and phone drawer | `#1b1c1a` | `#fffaf0` (a light rail, tinted with a little ginger) |
| `--neco-ink` | Body text | `#f6edda` | `#303331` |
| `--neco-muted` | Secondary text, hints, icons at rest | `#ddd0bf` | `#66675f` |
| `--neco-ginger` | Accent: active tab, focus ring, Send, links | `#d69270` | `#8f4f22` |
| `--neco-ginger-hover` | Accent hover | lighter ginger | darker ginger |
| `--neco-border` | 1px borders everywhere | `#61534d` | `#857e72` |
| `--neco-user` | User message bubble tint | warm brown | `#f7e2c3` |
| `--neco-on-accent` | Text on a ginger fill | canvas | surface |
| `--neco-panel-gradient` | Translucent panel fill (surface at 90%) | | |
| `--neco-canvas-gradient` | Canvas with paw prints | | |

Rules:

- Never write a hex colour in a component rule; use a token. Outside Calico the tokens fall back to SmartTheme colours, so custom themes keep working.
- `--sb-*` tokens used by the shell (`--sb-accent`, `--sb-shell-nav-bg`, `--sb-shell-text`, `--sb-shell-text-secondary`, `--sb-button-bg`, `--sb-focus-ring`) are bridged from `--neco-*` unconditionally in `neconyan.css`.
- The canvas stays clear: `#sheld`, `#chat`, the conversation stage and the Home host paint nothing, so the wallpaper shows through at 67%. Each reading surface (messages, Home cards, side panels) has exactly one backing layer whose opacity and blur come from tokens: shells set `--sb-panel-message|home|side-opacity` and `-blur` defaults in their own sheets (Calico's are the core `:root` values), `neconyan.css` resolves them on `body.neconyan` into `--sb-message-opacity`, `--sb-home-opacity`, `--sb-side-opacity` and their `-blur` twins, and fills keep their colour and take their alpha from those. People adjust them per shell style in Settings → Appearance → Panels, relative to the style (Panel opacity) or per surface (Separate surfaces). Side panels (the working pages: Settings, Extensions, Characters, Lorebooks, Mewmory) start solid on desktop, except in the frosted glass shells (Windows Aero, macOS Minimal, Hypr Glow), whose panes start at 0.92 with blur; phones are solid. Defaults keep body text at 4.5:1 over the shell's own art. Blur shows only behind see-through panels (`data-sb-panel-blur`), never behind a solid one. A later page joins by giving its outermost content container the side tokens and the same blur gate; a page that needs its own entry adds a fourth surface name to the three tiers and to `NN_PANEL_SURFACES`.
- No outline on text by default. The Letter outline is a per-shell opt-in in Panels: it strokes text sitting directly on messages, Conversation bubbles and Home cards, never controls with their own fill or styled HTML inside messages.
- Every bundled theme is passed through `public/scripts/theme-contrast.js` on load: text reaches 4.5:1 and borders 3:1 against every surface. Calico Dark is the reference and is left untouched.

## Accent-aware buttons

The accent is the user's choice, not ginger. `--neco-ginger` reads the theme's quote colour (`--SmartThemeQuoteColor`), and Accent Profiles (Warm Signal, Bluebell, Ember and the rest in `power-user.js`) change it at any time. Every button follows it.

- Fills, borders, hover, pressed and selected states come from accent tokens: `--neco-ginger` for the solid fill, `--neco-ginger-hover` for compatible hover accents, and `color-mix(in srgb, var(--neco-ginger) N%, var(--neco-surface))` for tinted fills such as a selected chip. Solid primary buttons keep their contrast-matched fill on hover and change their edge or shadow instead; the hover accent can be much paler than the main accent. Never a hex value, a named colour or a fixed brand colour, and never a hard-coded ginger.
- Text and icons on a solid accent fill use `--neco-on-accent`. It is fed by `--neco-accent-ink`, which `applyAccentContrastPalette()` recalculates as black or white for contrast whenever the accent changes, so a pale accent gets dark text and a dark accent gets light text. For white text on an accent (title bars), use `--neco-accent-deep`.
- Primary actions (Connect, Send, Save, Create, Confirm) are the solid accent. Use the shared `menu_button menu_button_primary` classes (or `popup-button-ok` for confirmation buttons), rather than a separate fill-only rule. Secondary actions sit on `--neco-surface` or `--neco-raised` with a `--neco-border` edge and pick up the accent on hover, focus and when pressed or selected (`aria-pressed='true'`, `.active`). Keep `--neco-ink` on these tinted surfaces; the accent belongs in the fill, edge or state indicator, not an unreadable label. Destructive actions are the one exception: they may turn a warning red (mixed with the theme text colour, as `--sb-danger` does in `extensions-panel.css`) while asking to confirm, and look like any secondary button at rest.
- Keep the fill and its contrast-aware text colour together in every Shell Style and state. A neutral shell-button rule must exclude primary and confirmation buttons; it must never replace their fill while leaving accent text behind. Child labels and icons inherit the button's text colour. Shell highlights, gradients and hover filters must preserve at least 4.5:1 label contrast, including on a dark accent with light text.
- Focus rings use `--neco-ginger` (bridged to `--sb-focus-ring`), so they change with the accent too.
- Shell Styles that copy a fixed operating system look (Windows 98 bevels, Windows XP Luna push buttons) keep their own button chrome, but their selected, active and caption states still take their hue from the accent, as described under Shell Styles.
- Verify every new, restyled or shell-themed button across **all** Shell Styles (Calico and every stylesheet in `public/css/shell-styles/`: Kittyless, Windows Aero, Windows XP, Windows 98, Clean Minimal, macOS Minimal, Cozy Warm, Hypr Glow, Slate Flat, Starlight Conservatory and Sunken Reef), never in Calico alone. Test each Shell Style on both phone and desktop with at least three accents: the theme default, a pale one (Mint Glass or Warm Signal) and a dark one (Plum Wine or Berry Stain), in both dark and light UI themes (such as Calico Dark and Calico Light). Confirm in every Shell Style that primary, confirmation, secondary, hover, keyboard focus and pressed or selected buttons actually receive the proper accent tokens (fill, border, focus ring and contrast-matched `--neco-on-accent` text and icons), that no shell stylesheet strips the accent fill or leaves mismatched ink behind, and that labels stay readable (at least 4.5:1) with every state clearly distinguishable.

## Type: Nunito + Fredoka One

- Body: `--mainFontFamily: 'Nunito', 'Figtree', system-ui, ...` (variable weight 200 to 1000, bundled in `public/webfonts/Nunito`). Messages, inputs, lists, settings, buttons.
- Display: `--sb-font-display: 'Fredoka One', var(--mainFontFamily)`. Headings h1 to h6, the top bar title, the rail brand, settings tab labels.
- Fredoka One lacks ğ Ğ ş Ş İ, so a small second face ('Neconyan Heading Letters', in `public/webfonts/FredokaOne/heading-letters`) supplies them. Fredoka One has no Vietnamese letters beyond Latin-1 either, so Vietnamese headings and other display text (brand, rail, settings tabs) use the bundled Nunito at weight 900 as 'Nunito Heading'. A font picked in the drawer still wins.
- A font picked in the Google Font drawer lands inline on `:root` and then applies everywhere, headings included. 'Default (Nunito + Fredoka One)' restores the pairing.
- The Meownuscript page is the one exception: its text starts on Nunito and follows the font picked under **Paper & Type**, which can be a book serif. The start page keeps Nunito and Fredoka One.
- Sizes: 15px body, 13px controls, 12px labels and pills, 11px metadata. Weights: 500 controls, 600 titles, 700 toast titles.

## Shape and spacing

- Radii: 6px inputs and small buttons, 8px cards, 10px pills and menus, 12px bottom bar and composer row buttons, 14px phone buttons (paper theme), 18px for the composer box and the phone bottom bar's top corners, 999px for round icon buttons.
- Touch targets: 44px minimum on phones for anything tappable. Composer action squares are 44px; the extension rows use 36px buttons with a 5px gap.
- Buttons are horizontal and perfectly aligned by default. A label stays on one line, buttons in a group sit side by side and wrap to the next row as whole buttons, and every button in a row shares one height and one alignment. Never let a button get narrower than its label: `.menu_button` sizes to `max-content` capped at `max-width: 100%`, never `min-content`, because the settings drawers inherit `overflow-wrap: anywhere` and min-content there is one letter wide. Cut wasted space, uneven gaps and padding that isn't buying a touch target.
- Button pairs must always be symmetrical across both desktop and phones. Paired buttons (such as Cancel and Confirm, Back and Next, Save and Reset, Import and Export, or matched side-by-side actions) must share one height, matching vertical and horizontal padding, the same border radius and border weight, identical icon sizing and icon-to-label gaps, and clean vertical alignment. Primary, secondary and destructive states differ only by colour tokens and borders, never by mismatched size or shape. Keep proportions balanced: when a pair spans a row or footer, give both buttons equal width (`flex: 1 1 0` or equal grid columns); when a pair hugs content, match padding and keep labels concise on one line so neither button wraps or bulges past its partner. Never pair an unlabelled icon square beside a text button of a different height or visual weight. On phones, keep short pairs side by side as two equal halves meeting the 44px minimum touch target; when narrow layouts require stacking, stretch both buttons to full width with identical height and padding so neither looks orphaned or lop-sided.
- Spacing scale: 4, 6, 8, 12, 16, 18, 24. Panel padding 18px on desktop, 12px on phones. Message gap 24px desktop, 10px phones.
- Cat ears (`.neconyan-cat-panel::before/::after`) sit on the top edge of one box per screen: the composer on desktop, the whole bottom bar and the sheet tab row on phones.

## Shell Styles

- Shell Styles load a separate sheet from `public/css/shell-styles/` and are scoped to the saved `data-sb-theme`. Keep the chosen palette, fonts, message tints and functional portraits. Glass shells (Windows Aero, macOS Minimal, Hypr Glow) keep the frame, header and category rail clear on blurred glass; on desktop their reading pane carries the side backing (`--sb-reading-pane`, 92% `--neco-surface` at the default).
- Every Shell Style must be verified to have proper accented buttons on both desktop and phones whenever buttons or a Shell Style stylesheet change. Check all bundled styles in `public/css/shell-styles/` alongside Calico across default, pale and dark Accent Profiles in light and dark themes: primary and confirmation actions must keep their accent fill paired with `--neco-on-accent` text and icons, secondary actions must pick up the accent on hover, focus and pressed or selected states, and no shell-wide `.menu_button` rule may overwrite an accented fill or break 4.5:1 contrast. Fixed operating-system styles (Windows 98, Windows XP) keep their own neutral button chrome, yet still must be verified so their active, selected, send and caption states follow the chosen accent cleanly.
- Kittyless is the intentional exception to cat decorations: solid rounded cards, pill actions, no ears, whiskers, paw textures, mascots or sleeping animals. Use neutral default avatars, keep chosen portraits, and collapse Home's assistant choices behind 'Show assistants'. Other styles retain the decorations.
- Windows 98 is the retro exception: grey bevelled boxes (raised controls, sunken fields), navy caption strips, square corners, and every bundled cat, ear, paw, sleeper, startup cat, assistant portrait and assistant icon swapped by CSS `content: url()` for a Sunburst or Flare pixel-art redraw in `public/img/neconyan/win98/`. Every sleeping-cat coat has both resting and ear-twitch pixel frames, including the settings previews. Redraws keep each original's aspect ratio because `content: url()` keeps the image box. Installed assistant cards (characters carrying a `neconyan_assistant` id) get their portrait swapped too, through a small runtime `<style id="sb-shell-style-assistant-art">` that `neconyan-tabs.js` rebuilds from the character list; characters the user made or imported keep their own avatars.
- Windows XP follows Luna: rounded caption gradients with white bold titles, beige faces, white-to-beige push buttons with an orange hover rim, tabs with an orange top line and a Start-style send button using the selected accent and its contrast-matched icon colour. The colour scheme comes from the bundled UI themes (Windows XP Blue, Olive Green, Silver, Royale, Zune, Royale Noir) through the root `data-neconyan-ui-theme` slug set in `power-user.js`; Calico uses Luna Blue and other themes take their caption hue from the accent. Its wallpaper is the Bliss-style calico hill; Windows Aero has a Sunburst aurora with a sleeping calico.
- Kittyless has a Sunburst woodland railway background without animals. A user-selected background remains above it; never replace the user's selection when switching styles.

## Phone vs desktop rules

- Breakpoint: 768px. Phone stylesheets are gated at the link level; JS uses `isMobileViewport()`.
- Phones: the top bar is 42px and shows the character name (plus context size or custom text when chosen); the hamburger opens the workspace rail as an opaque drawer under the top bar; sheets (`#right-nav-panel`, settings shells) start opaque (Panels → Side panels can change them; the sheet's root is the one backing layer) and their header collapses to a close button beside a labelled, horizontally scrolling tab row; no dropdown section pickers anywhere; the bottom bar (persona, chat pill, extension rows, composer) is one solid box; Create/Import/Filter/Grid/Bulk edit live in one scrolling tool row.
- Any horizontally scrolling rail needs both `touch-action: pan-x` and an entry in `MOBILE_DOCUMENT_PAN_HORIZONTAL_SCROLL_SELECTOR` in `public/scripts/mobile-shell-lifecycle/index.js`, or the capture-phase touch guard cancels the swipe.
- Desktop keeps wrapping tab rows, the labelled Send and Chat tools pills, and the sidebar always visible. The character editor's sections (Basics, Definition, Greetings, Advanced) are a labelled tab row at every width, fullscreen and pinned included, never a dropdown; in a pinned panel the tab icons step aside so all four fit on one row.
- Size layouts inside panels by the panel, not the window: a pinned or MovingUI-resized panel is narrow on a wide screen, so use container queries (`container-type: inline-size` on the box, `@container`) rather than viewport media queries for anything that lives in `#right-nav-panel`.

## Motion and accessibility

- Every `transition`/`animation` has a `prefers-reduced-motion: reduce` guard (a test enforces it). Ear twitch, whisker twitch and the backflipping pixel cat are the only decorative animations. CSS can't stop the frames of an animated WebP, so a page showing the backflipping cat picture wraps it in a `<picture>` whose `prefers-reduced-motion: reduce` source is the still `neconyan-pixel-cat-rest.webp`, and hides that `<source>` (`display: none`) so it doesn't take a grid row or an extra flex gap and push the cat out of place.
- Ease out only; no bounce.
- The Boxes & Kitties grand roll is feedback motion, not decoration: two ten-sided dice tumble and land on the number the server already rolled, about two seconds, ease out, skippable with a tap or a key. Reduced motion and Lite show a still roll card instead.
- Focus: 2px `--neco-ginger` outline, offset 2px (inset 3px on the composer textarea so it is not clipped).
- Contrast: WCAG 2.2 AA via `theme-contrast.js`; light themes must set `color-scheme: light`.
- Labels beat icons: bare icons get text on phones, or an `aria-label` and a `title` at minimum.

## Component inventory

- Top bar (`#top-bar`, built by `buildTopBar()` in `public/scripts/neconyan-tabs.js`): hamburger, label, edit card, Quick Access shortcuts.
- Workspace rail / phone drawer (`#neconyan-workspace-rail`, `public/scripts/welcome-screen.js`): New chat, Workspace, Fine-tuning, Characters & Lore, Appearance, Quick Actions, Troubleshooting, Modes, Recent, Search, Settings. Bundled tools are ordinary buttons in those sections; there is no separate tools dropdown.
- Home (`welcomePanelOnboarding.html`): guide panel, Recent chats box, Chat Archive button.
- Sheets: Characters/Editor (`#right-nav-panel`), Model and Settings shells, Agents, Lorebooks, Extensions.
- Bottom chat bar (`#sb-bottom-chat-bar`): persona, chat pill, up/down, Regenerate, chat manager actions.
- Composer (`#send_form`): Chat tools menu (`#options`), wand, textarea, palette, Send/Stop, agent cancel, Guided Generations and Input History rows.
- Messages: standard chat, Ripple (sticky avatar), reasoning pill, conversation bubbles with the three-dot menu on the name row.
- Boxes & Kitties talks and leads: the Talk row is a line of 44px pill chips ('Talk: Miruku') above the choice plaques, never a full plaque, so the five cards, the encounter card and the row still fit one phone screen. Picking a chip turns the choices area into the conversation view in place: the person's name and a row of patience pips (a lost pip pulses once; reduced motion keeps it still), their reply as an ordinary speech bubble, up to four line plaques (only a checked line shows odds), then Show an item and Leave as an equal-width pair. Leads is a Journal page that appears once a lead is found; Ask for a hint always shows its price above the button, and a priced hint takes a second press that rings the button in the accent. All of it lives in the lazy play sheet and loads only when first needed.
- Feedback: toasts (solid surface, coloured left edge and icon), progress bars for imports, 'Preparing your Neconyan workspace' skeleton.
- Error pages: Unauthorized (401) and Invalid CSRF (403) with the backflipping cat and troubleshooting steps; Connection not secure (HTTPS required, 403) and Not found (404) wear the same dark card and cat. The HTTPS page carries its styles and the still cat (about 13 KB, flipped by CSS alone) inside the page, because a blocked HTTP request can't load any other file. The two Forbidden pages (403, address not on the allowed host list, IP address not on the whitelist) show a still pixel cat holding a stop sign. The Forbidden pages are one self-contained file each, with the cat embedded and no script, because nothing else loads for a refused visitor.
## Catline icons

I use Catline SVGs for interface icons. The action comes first and has to read at 16px; the cat is part of the shape, never a mark stuck beside it. Keep the existing control size and accessible label; colour comes from `currentColor`.

- Round things become a cat head with two soft ears: status circles, faces, people, the clock, the globe and the search lens.
- Boxes grow an ear at each top corner: screens, windows, tables, speech bubbles, calendars and toggles. Folders, books, the bin and the clipboard have a pair of ears peeking over the top edge.
- Arrows, chevrons, text formatting and other plain glyphs stay undecorated and match their Kittyless counterparts. A tail appears only where it joins the shape, as on the star, the plug, the paper plane and the bug.
- Corners are rounded and every ear comes as a pair. Don't add a lone ear tick or a loose tail to mark something as a cat icon.

- Drawings and compatible `fa-*` names live in `scripts/catline-icons.js`. The class names remain so saved choices, extensions and changing button states keep working without an icon font.
- Each drawing has a plain counterpart for Kittyless. Keep both on the same 24px grid with rounded, 2px strokes. Stop, the cat paw and the plug use solid fills; Stop keeps its square body with ears above it. Keep every drawing inside the 24px artboard, stroke included.
- The shared mask styling enlarges drawings by 25% around their centre without changing their layout boxes or touch targets.
- Run `node scripts/build-catline-icons.js` after editing the source. It writes the SVGs, picker catalogue and CSS map, with content-based asset versions. Don't edit those generated files directly.
- Use `fa-solid fa-<name>` on the existing icon element. CSS-only marks use `--neco-icon: var(--neco-svg-<name>)` and the shared mask rules in `public/css/neconyan-icons.css`.
- Check the catalogue test and phone/desktop browser checks when adding a drawing. Keep a visible label or an accessible name on the control; decorative icons use `aria-hidden="true"`.
