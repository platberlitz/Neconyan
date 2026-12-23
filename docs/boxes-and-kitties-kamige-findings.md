# Kamige™ Maker: findings before the build

This note belongs to milestone V0 of the visual novel plan (revision 4). It compares what the plan assumed with the merged code at `06f15016d`, which includes Part 2 (`0c64711f1`). Later milestones add their own measurements here.

How each item was checked:

- **Test**: an automated test in this repository proves it.
- **Measured**: a script or a real browser (Chromium) gave the figure.
- **Read**: the code was read, but nothing was run. Treat it as likely, not proven.

## What changes for the person playing or building

1. **Loading after an ending when the Hall is full.** Swapping one game in progress for another is never refused. When the game being left has already ended, there is nothing to swap. With 12 games in progress, the load is then refused with 'Your Hall is full. Choose one active adventure to wait while this save loads.' (Test.) The plan says a kamige load must not be refused at the limit. Options: (a) let a kamige load go one over the limit; (b) keep the question. Recommended: (a), in V7, for kamige games only.
2. **The sixth mode tile on a wide Home page.** The wide layout has exactly five columns, so a sixth tile would sit alone on a second row. Phones use two columns, so six tiles fill three rows. (Read.) Options: (a) three columns by two rows on wide screens; (b) six narrower columns in one row. Recommended: (a), with before and after pictures for approval in the milestone that adds the tile.
3. **The tab row in play does not scroll sideways.** The plan assumed it did. The tabs share the width equally. At 393 px the longest label, 'Chatroom', takes 57 px: six tabs give it 65.5 px and it fits, while seven give 56.1 px and it does not. (Measured with the real stylesheets and sample tabs in the default theme and text size, not a finished kamige screen.) Options: (a) stay at the six planned tabs; (b) add sideways scrolling. Recommended: (a), so nothing changes from the planned six.
4. **Exported builds need an up-to-date app.** All builds, ordinary campaigns included, now export as file version 2. An older Neconyan refuses them with its existing 'made by a newer version' message. This version still imports version 1 files. (Test for this version; the older app's refusal is by reading.) Options: (a) version 2 for everything, as the plan says; (b) keep writing version 1 for campaigns. Recommended: (a).

## Items the plan marked 'inferred'

| Item | Result | Checked by |
| --- | --- | --- |
| Authored talk lines are not read anywhere today | Partly wrong. No scene or character has an authored list of lines, but a lead may already carry its own wording (`lines` and `talk` in its definition, read by `rules/dialogue.js`). V1 adds the scene lists and can reuse the lead wording. | Read |
| `checkWorld` can take a kamige profile | Yes. It already takes an options object. Today it needs 6 to 8 cast, at least 4 locations with 4 actions each, 3 acts, at least 4 calamity cards and a finale of 5. It has no minimum for encounters. Defaults equal to today's figures would leave existing worlds unchanged. | Read |
| A whole conversation can be one turn | Yes, it already is. The clocks tick when the talk starts, exchanges do not advance the turn, and closing the talk leads to the narration that does. | Read |
| How turns count towards a chapter's end | Acts 1 and 2 end when the goal clock fills, not after a number of turns. The turn cap only forces the finale. | Read |
| The play tab row scrolls with seven tabs | No. See item 3 above. The builder's tab row does scroll. | Measured |
| The account can hold two small files per kamige | Nothing found that would remove or reject them. Account backup and full import cover the folder; a core-only import leaves it out. V7 needs a test. | Read |
| Proofreading and humanising can run outside a turn | Yes, with a small wrapper. `polishArtifact` takes no campaign or turn, but its input needs the context that `verifyNarration` expects. | Read |
| The save code can hold 24 slots per game | Not as it stands. There is one slot folder and one save record per family of runs. The slot format is self-contained and can be repeated, so V7 adds `store/save-slots.js`. | Read |
| A run set aside by a load can be removed | Yes. See 'Saves' below. | Test |
| Hall labels can load later without a flash | Yes, when they join the wait that already fills the Hall. See 'Hall' below. | Measured |
| iPhone behaviour | Still inferred. No kamige screen exists yet, so there is nothing to measure. V3 builds the first one and measures it under iPhone emulation and in WebKit (Safari's browser engine) on Linux, labelled inferred because neither is an iPhone. | Not possible yet; V3 |

## Saves

`tests/boxes-and-kitties-kamige-saves.node.js` proves these with today's one-save code:

- A slot is a complete copy with its own pictures, history and signing key. It does not point into the run that made it.
- One slot loaded four times at the 12-game limit without a refusal. The slot stayed byte-identical and the count stayed at 12.
- A run set aside by a load can be removed, whether it made the save or came later. The slot and its pictures, sealed ended runs, the current run and the shared dice record do not change. Recovery runs cleanly and the slot loads again.

The plan's fallback (keeping set-aside runs hidden) is therefore not needed.

Differences V7 must handle:

- The record of a load in progress holds only ids and counts. It has no copy of the save, which section 3.10 step 1 requires.
- A load today seals the run it leaves into the archive. The only deletion in the code removes a whole family, so removing one run is new code.
- The Hall's row for a removed run must keep its family id, because the run's folder no longer supplies it.

## Hall

The Hall is filled by `GET /api/boxes-and-kitties/overview` and `GET /api/boxes-and-kitties/archive`, awaited together in `showHall`. Until both answer, only a skeleton without text shows.

In Chromium, sample kamige labels joined to that wait and held back for 1.5 seconds never let the campaign title paint first, at 393x852 and at 1280x900. A control that changed the title 300 ms after painting was caught at both sizes, so the check can see a flash.

Joining the labels costs about 131 bytes in the entry file and its fixed imports, but only 60 are free. Recommended for V3: load `views/hall.js` and `shared/hall-labels.js` (about 10 KiB) in the same wait. That also showed no wrong title, and the 61 KiB cap stays.

## Sizes

Measured on this branch. V0 adds no browser code, so no limit is raised.

| Part | Now (bytes) | Limit (bytes) | Free | Plan's figure |
| --- | --- | --- | --- | --- |
| Entry file and fixed imports | 62,404 | 62,464 | 60 | 62,413 |
| Table and act break | 177,639 | 177,664 | 25 | limit 173.5 KiB, unchanged |
| All Boxes & Kitties scripts | 1,624,576 | 1,624,576 | 0 | limit 1,583.5 KiB, now 1,586.5 |
| `builder/` | 125,247 | 125,440 | 193 | limit 122.5 KiB, unchanged |
| Opening the builder | 30,154 | 30,720 | 566 | limit 30 KiB, unchanged |
| `views/table-talk.js` | 12,244 | 12,288 | 44 | 12,246 |
| `views/table-chatroom.js` | 11,194 | not listed | - | 11,175 |
| Chatroom stylesheet | 22,527 | 22,528 | 1 | 22,132 |
| Play stylesheet | 39,348 | 39,424 | 76 | 39,348 |
| Builder stylesheet | 11,922 | 16,384 | 4,462 | 11,922 |

`components/leads.js` (5,014), `components/item-bag.js` (20,873), `views/room-styles.js` (18,064), `components/save-load-dialog.js` (11,384), `builder/parts.js` (36,992) and `builder/brief.js` (9,945) match the plan.

**One more mode entry in the shell.** The start-up script limit counts only the scripts that `public/index.html` loads directly. Of the files a mode entry touches, that means `neconyan-tabs.js`. A trial entry there added 586 bytes: 2,828.1 to 2,828.6 KiB of 3,600, still 25 of 26 files. No raise is needed. The trial's sidebar entry in `welcome-screen.js` added 82 bytes, but that file is not counted. The trial covers the mode entry, its open and close handling and its route. It does not cover the Home wording, tour, Simple Mode or CSS. The plan estimated 1.5 KiB for all shell files. V3 measures the real entry. The steps are under 'Repeating the shell measurement' below.

## Facts from lookups, checked again

These were confirmed by reading:

- Talks are built by code, the model writes only words, and checked lines use server dice. An unmatched typed line becomes a free exchange, and a typed item name can lead to Show or Give.
- Outcomes are sealed before a model writes, a template covers a failed reply, and the soft-state changes cannot touch health, items, flags, clues or endings.
- There are 74 event types, 16 builder parts, 12 builder server files, 19 builder routes, five modes, nine looks, ten stylesheets, six moods, 38 sound cues, 3 music tracks, 29 effect sounds and 19 shipped pictures.
- The Game Master has no attitude, and only written cast can be talked to.
- No relationship meter, testimony, contradiction or loop was found in `rules/` or `store/`.
- The functions named in section 7 of the plan exist.
- Catelier has ordered fallback connections and no version list.

Differences:

| Plan | Merged code |
| --- | --- |
| `KNOWLEDGE_REVISION` 268 | 281 |
| `service.js` 8,074 lines, endpoint 2,380 | 8,079 and 2,384 |
| 36 builder test files | 41 matching files, including two added here and three fixtures |
| Ten host modules in the boundary test | 11 |
| Four tests pin five modes | Five; the other is `tests/neconyan-custom-css-ai.test.js` |
| The mode list lives in two files | It is also named in `chat-navigation.js`, `neconyan-simple-mode.js`, `neconyan-custom-css-core.js`, the assistant knowledge core, `neconyan-menus.css`, `neconyan-icons-map.css` and the server redirect |
| `open(options)` takes only a route | It also takes an `activeProof` |
| 12 or 14 expressions | Both are right: 12 for talk, plus two combat faces |
| Four backgrounds (scope not stated) | Four per campaign, three sprites per turn, three moments per campaign |

Two traps for later milestones: 'routes' already means the ways to follow a lead and `relationship` is already a stake, so the new parts need distinct names in code. `getActualNeconyanMode` tells modes apart by the `bk-open` class, which both modes would share.

## Build records

`bk.build/2` adds `kind`, either `campaign` or `kamige`. A `/1` build becomes a campaign when read, and is written as `/2` at its next save. Nothing else in it changes. The kind cannot change after creation, by a save, a restored version or a copy. `POST /builds` does not accept a kind until V9.

Only a `/1` upgrade or a new build becomes a campaign by default. A stored `/2` build with a missing or unknown kind is treated as damaged: the list shows it as damaged and read-only, it cannot be opened, saved, copied or restored, and its file is left as it is. A version 2 file with a missing or unknown kind is refused with a plain reason. (Test.)

The v1 test build compiles to the same hashes, and a game begun from it gets the same sealed world, as on `06f15016d`. The six rule table hashes and the Part 1 and pre-sheet fixtures are unchanged.

## Repeating the shell measurement

Run this from the repository root with Node 24. It works in a new temporary folder and changes nothing in the checkout.

```bash
note="$PWD/docs/boxes-and-kitties-kamige-findings.md"
trial="$(mktemp -d)"
git archive 06f15016d package.json public scripts | tar -x -C "$trial"
cd "$trial"
wc -c public/scripts/neconyan-tabs.js
node scripts/check-frontend-budgets.js
sed -n '/^```diff$/,/^```$/p' "$note" | sed '1d;$d' | patch -p0
wc -c public/scripts/neconyan-tabs.js
node scripts/check-frontend-budgets.js
```

The trial entry:

```diff
--- public/scripts/neconyan-tabs.js
+++ public/scripts/neconyan-tabs.js
@@ -654,0 +655 @@
+    { id: 'kamige-maker', label: 'Kamige™ Maker', icon: 'fa-heart' },
@@ -679 +680 @@
-        return 'boxes-and-kitties';
+        return document.body.dataset.bkKind === 'kamige' ? 'kamige-maker' : 'boxes-and-kitties';
@@ -738,0 +740,7 @@
+// Kamige Maker is the same lazy module, opened on its own Hall.
+globalThis.NeconyanModeLifecycle['kamige-maker'] = Object.freeze({
+    ...globalThis.NeconyanModeLifecycle['boxes-and-kitties'],
+    open(options = {}) {
+        return globalThis.NeconyanModeLifecycle['boxes-and-kitties'].open({ ...options, kind: 'kamige' });
+    },
+});
@@ -962 +970 @@
-    if (activeMode === 'boxes-and-kitties') {
+    if (activeMode === 'boxes-and-kitties' || activeMode === 'kamige-maker') {
@@ -1008 +1016 @@
-            if ((coveringMode === 'boxes-and-kitties' || coveringMode === 'story')
+            if ((coveringMode === 'boxes-and-kitties' || coveringMode === 'kamige-maker' || coveringMode === 'story')
@@ -1111 +1119 @@
-        } else if (targetMode === 'boxes-and-kitties') {
+        } else if (targetMode === 'boxes-and-kitties' || targetMode === 'kamige-maker') {
@@ -1118 +1126 @@
-                globalThis.toastr?.warning?.('Boxes & Kitties could not be opened. Check your connection and try again.', 'Boxes & Kitties');
+                globalThis.toastr?.warning?.(`${definition.label} could not be opened. Check your connection and try again.`, definition.label);
@@ -23947 +23955 @@
-    } else if (view === 'boxes-and-kitties') {
+    } else if (view === 'boxes-and-kitties' || view === 'kamige-maker') {
@@ -23953 +23961 @@
-            void activateNeconyanMode('boxes-and-kitties', { route: target });
+            void activateNeconyanMode(view, { route: target });
```
