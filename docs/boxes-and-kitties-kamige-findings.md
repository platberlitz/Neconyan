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
| iPhone behaviour | Still inferred. V3 measured the text reveal in WebKit (Safari's browser engine) on Linux at 393x852 and 1280x900, where Normal and Fast lost no frame against Instant (see 'V3' below). Nothing else of the kamige screens has run in WebKit, under iPhone emulation or on a real iPhone. | Measured in part; V3 |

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

Joining the labels costs about 131 bytes in the entry file and its fixed imports, but only 60 were free when V0 measured it (133 after the staging merge). Recommended for V3: load `views/hall.js` and `shared/hall-labels.js` (about 10 KiB) in the same wait. That also showed no wrong title, and the 61 KiB cap stays.

## Sizes

Measured after staging was merged into this branch (`dd2492041`) and before V3, except 'Opening the builder', which is the V0 figure. V0 to V2 add no browser code, so they raise no limit. The figures after V3 are in the V3 section.

| Part | Now (bytes) | Limit (bytes) | Free | Plan's figure |
| --- | --- | --- | --- | --- |
| Entry file and fixed imports | 62,331 | 62,464 | 133 | 62,413 |
| Table and act break | 177,639 | 177,664 | 25 | limit 173.5 KiB, unchanged |
| All Boxes & Kitties scripts | 1,624,484 | 1,624,576 | 92 | limit 1,583.5 KiB, now 1,586.5 |
| `builder/` | 125,226 | 125,440 | 214 | limit 122.5 KiB, unchanged |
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

`bk.build/2` adds `kind`, either `campaign` or `kamige`. A `/1` build becomes a campaign when read, and is written as `/2` at its next save. Nothing else in it changes. The kind cannot change after creation, by a save, a restored version or a copy. Since V9 `POST /builds` accepts a kind.

Only a `/1` upgrade or a new build becomes a campaign by default. A stored `/2` build with a missing or unknown kind is treated as damaged: the list shows it as damaged and read-only, it cannot be opened, saved, copied or restored, and its file is left as it is. A version 2 file with a missing or unknown kind is refused with a plain reason. (Test.)

The v1 test build compiles to the same hashes, and a game begun from it gets the same sealed world, as on `06f15016d`. The six rule table hashes and the Part 1 and pre-sheet fixtures are unchanged.

## V1: the rule pack and the scene chart

V1 adds rules only. No kamige can be started in the app yet, and campaigns never write the new events.

**Where things live.** The chart, meters and written lines sit in the sealed world at `world.sealed.kamige`. Progress sits in `state.kamige`, which a campaign does not have. The rules are in `rules/kamige.js`, `rules/kamige-conditions.js` and `rules/tables/kamige-v1.js`. The table file is pinned like the other six, whose pins did not change. V5 settles its figures and moves the new pin once, before any game can be started on it.

**Names.** 'Routes' already means the ways to follow a lead, and `relationship` is already a stake. In code the new parts are therefore:

- `bonds`: what a person feels about the player, with meters and a stage.
- `state.kamige.route` and the condition `{ route }`: the kamige route. A lead's route stays `choice.lead.route`.
- `chart`: the ordered scenes. `state.scene` stays the place and the people in it.

**Decisions the plan left open:**

- A kamige has no turn limit. Chapters end when their scenes are done, so the overtime Doom rule and the forced finale are off. Losing all health or Resolve still ends the game.
- Required lines come before the scene's decisions. Decisions are offered one at a time.
- If the person who holds a required line cannot speak, a 'go on' card gives the player its summary. A scene can therefore never block.
- When patience runs out, the summary hands over the facts, flags and items of the unheard required lines, but no meter points.
- Offered answers cannot be rerolled, because the author wrote them.
- `kamige.enabled` also records which optional systems are on (fights, trading, calamities, levels).
- `scene.closed` also records the next scene, so a replay cannot pick a different one.
- A scene's cards are marked `scene`, and the model step that rewrites ordinary cards skips them.
- The chart alone decides the place and who is present. In a kamige the model's `location` and `npcsPresent` are ignored; its scene title, mood and other cosmetic fields still apply. (Test.)
- A failed checked action or a lead's step never moves the scene either. The 'cornered' condition that comes with a badly failed action still applies. Campaigns still move. (Test.)

**Typed lines point to the card.** This is the owner's answer. In a kamige, a typed sentence may match a written line that could move a meter, a bond's condition or an attitude. The game then changes nothing and uses nothing up. It answers with the card to press and a plain sentence, for example 'That sounds like 'Ask about the oven'. Press that line to say it. Typing it changes nothing.' A line with no place on offer is put on offer first, in the last of the four places. (Test, also through the real server.)

- This covers lines that roll (whichever way the roll could go, and without rolling), lines that belong to a lead, and gifts. A typed gift is pointed to Items.
- Lines and items that move nobody still work by typing.
- A line's exact words always count as that line in a kamige, even when the model matched them to nothing. Without this, typing a card's own words could cost patience.
- Campaigns are unchanged.
- Actions typed outside a talk match no written line and keep their ordinary stakes.
- The server sends the card in `dialogue.pointed`. The highlight on screen belongs to V3.

**What the browser is told about past turns.** Turn effects show only which way a meter went, never the amount, and flags are left out. This covers the current view, the turns route, saved copies, loaded runs with their earlier turns, finished runs, and the replies to choices and items. (Test.)

The replies to a line that rolls, a decision and a gift are tested through the real server. Hint and trade replies hold no meter or flag today. The game allows one save per family of runs, so saving after a load is tested with a run built to carry earlier turns as a loaded one does.

**A player who keeps walking away.** Leaving a talk before the required line is said costs a turn and nothing else. The line stays on offer and the scene waits, without a limit. The first simulation run showed this: a simulated player that always took the last card always chose 'leave' and never finished. That player now leaves only when nothing else is on offer, and a separate test pins the waiting. Options: (a) keep it, since nothing is lost and the line is always there; (b) treat repeated leaving as 'They cut it short'. Recommended: (a).

**For later milestones:**

- V2: the chart check must refuse a line id that appears in more than one scene. A repeated line would count as already heard. (Done in V2.)
- V3: the view still sends a reroll count and a goal clock, which stays at zero in a kamige. The screen should show neither.
- V5: limits on meter points per scene, stage events and attitude following the stage are not enforced yet. Only the range of each meter is. (Done in V5.)

### Simulated games

`tests/boxes-and-kitties-kamige-balance.sim.js` plays 1,000 seeded games per length without a model. It takes about ten minutes, so it runs with the other balance simulations (`npm run test:bk-balance`, on GitHub) and not under the `.node.js` name in the plan. Every game reached an ending.

| Length | Reached the finale | Triumph | Victory | Pyrrhic | Defeat | Death | Broken | Most presses |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Short | 911 | 21 | 180 | 160 | 637 | 2 | 0 | 99 |
| Standard | 977 | 15 | 197 | 190 | 568 | 30 | 0 | 122 |
| Long | 698 | 8 | 149 | 145 | 374 | 324 | 0 | 185 |
| Epic | 570 | 15 | 144 | 98 | 292 | 447 | 4 | 255 |

The table is the run before V5.

The players are simulated: two pick at random and one takes the last card, leaving a talk only when nothing else is on offer. The figures say nothing about how hard a game is for a person. They do show that long and epic games often end before the finale. The review read this as tuning, not a rule fault: failed checked actions cost health while levelling and trading are off, and early deaths concentrate on the two hardest difficulties.

V5 tuned it. Health comes back only at the two chapter breaks, while a long chapter has seven scenes and an epic one nine. In a kamige the harm of a failed check is now shared out by the scenes in a chapter: unchanged at short and standard, five sevenths at long, five ninths at epic, rounded up (`harmSharedByScenes` in the pack). Campaigns are unchanged. The same 200 games per length, before and after:

| Length | Reached the finale, before | After | Deaths, before | After |
| --- | --- | --- | --- | --- |
| Short | 188 | 188 | 1 | 1 |
| Standard | 192 | 192 | 3 | 3 |
| Long | 135 | 177 | 67 | 20 |
| Epic | 102 | 186 | 104 | 14 |

The simulation now fails when fewer than 8 in 10 reach the finale.

The full run came before the later edits (the `scene` label, the fixed place and people, and typed lines). A run of 12 games per length after them also passed.

## V2: the chart check and the bundled two

**Where things live.** `worldgen/kamige.js` holds `authoredKamige` (written parts to a sealed world), `checkKamige` (the checks) and `kamigeSkeleton` (the stock story). The bundled files are in `default/content/boxes-and-kitties/kamige/`. `scenarios.js` loads them through a list of their own, so neither appears in the campaign Hall. Nothing in the app offers them yet.

**What the check does.** It follows every path through the chart, using the game's own condition and meter code. It starts with a first telling, then plays a new one after every set of routes, endings, scenes and facts that earlier tellings could leave behind. It refuses:

- a scene, answer, line or ending nobody can reach, or a route without both a good and another ending;
- a story with routes that does not have exactly one route of the player's own, or whose own route waits for a condition or an earlier telling;
- an ending that does not belong to exactly one route. The route must be the whole condition or stand directly in its `all`;
- a condition on a meter, flag, fact, route or ending that does not exist, in any ending, or one condition that asks two things at once;
- a telling with no ending, whichever routes were finished before it, and also after a game that broke off early;
- an effect outside the closed list or over the points allowed, and a meter nothing moves;
- effects, answers, lines or tags that should be a list and are not;
- a line that rolls dice without known skills, a known difficulty and a known risk;
- a line id repeated across scenes;
- a chart that breaks the comfort rule before the lock or before the finale. Only what a path really plays counts, and the poorest path must still have room. At short length four routes are refused and two pass;
- a top stage reachable before half the game, a lock that is late or not announced, and counts, lengths and tags out of range. (Test.)

**Limits of the check:**

- Errors come in two stages: the shape of the parts, then sums and paths together. A chart with a broken part shows path errors only once that part is fixed.
- Scenes per chapter are counted as scenes a route can reach, so a player whose answer skips one sees fewer. The limit on free time counts every free-time scene of a chapter, even two that stand in for each other.
- Where a route is earned, the search assumes the qualifying person is followed. That they can outrank the others is proven by one played example.
- The plan carries facts from finished tellings only. The check also covers facts from a game that broke off, but only to prove nobody is stranded. Nothing counts as reachable through one.
- A line that only remembers an earlier telling, and changes nothing a condition asks about, needs no replays of its own. A story may hold any number of them. Whether each can be heard is tried with everything carried, then with every mix that earlier tellings can really leave, such as two routes finished but not a third.
- A game broken off halfway through a scene counts as an earlier telling. What the player knows is recorded after each checked action, line and answer. (Test.)
- More than 60,000 merged paths, 2,000 sets of earlier tellings or 400 replays is refused, never passed.
- Written scripts are checked from V3, and testimony and deductions from V4.

**Written parts that are missing.** With no chart, the stock story supplies the chart, meters, lines, routes and endings together. Other missing parts get stock words. Facts, leads, battles and an ally are never made up. A bundled file without a chart is refused.

**The bundled two.** Both pass, and every route reaches its endings in the check. 'Kneading You' has 30 scenes; Noor's route opens after Toby's or Billie's. 'Twelve for Supper' has 20 scenes; its true ending needs both facts from earlier tellings. (Test.) Points the outlines left open, or that the rules cannot hold yet:

- 'Kneading You' has a genre of its own, 'Romance' (id `romance`), and stays Mild, as the owner asked. The genre allows only Mild. It is kept in `KAMIGE_GENRE_IDS`, outside the 16 campaign genres, so campaign Setup, the gallery and 'Surprise me' do not offer it and existing games do not change. (Test.) It shares Cosy Mystery's signature rule and pictures, and has its own words, complications and stock powers. No hashed rule table changed.
- Found on the way and left alone: `rules/free-action-callout.js` looks for the id `cosy-mystery`, but the turn code passes it the signature rule's id, `gentle-stakes`. Its gentler treatment of Cosy Mystery therefore looks unreachable in exploration. (Read, not run.) A fix would change existing campaigns.
- Titles, casts, premises, ending names and warnings are the approved ones. Goals, decisions, answers and spoken lines were new wording written to fit them, as were the endings of 'Kneading You', the places and the items. Kris has since read and approved all of it, with the corrections listed under V6.
- Neither outline names a difficulty. 'Kneading You' recommends Housecat, the gentlest: it is a Mild romance about choices, and a bad roll should not end an evening in the bakery. 'Twelve for Supper' recommends Alley Cat, one step up: its danger is part of the story, but the puzzle is meant to be the hard part, not the dice. Both are only recommendations and can be changed at Setup.
- The finales list who is there. In the mystery that is Dr Peake and Mrs Thistlewood, with Bryony or Kit on their own routes. In 'Kneading You' it is Edwin, with Noor and the person followed; on your own it is Edwin alone. This follows the approved endings and Noor's secret, as the outlines give no list for the finale.
- The oven scene offers both checked actions, so a player can try each once, until its first question is answered.
- The mystery's testimony and deductions are in the file since V4, with the approved statements, contradictions and hints.
- Noor's secret is told in the endings of Toby's and Billie's routes. V8 makes it a carried fact.

**Settled in V6, so that both can be finished in play:**

- Nothing set the route, so a game would have skipped every route scene. The route-lock scene now settles it.
- The finale's dice choose the kind of ending first, and conditions only choose within that kind. A player who met every condition could still get a bad or generic ending. The route's conditions now decide, in the game as in the check: highest priority first, then lowest id. This holds for kamige only.

### Corrected after V2: action skills and wording

**The fault.** A written action replaced only the text of a stock action, by its place in the list. The skill, stakes, reward, person and flag stayed those of the stock line. Campaign stories were written to that order; the two kamige were not, so nearly every action rolled the wrong skill, and some set a stock flag such as an ally's trust.

**The fix.** Each action in a bundled kamige file now names its own skill, and nothing of the stock line's person or flags is kept. A bundled file with an action that names no skill, or an unknown one, is refused. Code cannot judge whether a sentence fits its skill, so `tests/boxes-and-kitties-kamige-bundled.node.js` pins all 70 actions in a table to be read by a person. Plain text still takes the stock skill by position, so a kamige build must name the skill too, and is refused at Play if it does not (V9).

**The route warning.** 'This choice decides whose story you follow.' now stands in the goal of the route-lock scene in both stories. A player never sees a goal, so today nobody reads the warning: the only decision in that scene of 'Twelve for Supper' is how to spend the last hour. Since V6 it also stands on the decision itself, where the player reads it, and a test pins that.

### Chapter one script, corrected after V3

Said in the lines everybody hears: Noor comes back at four o'clock; the tram turns round at the bakery, and its passengers got on during the way up; Rumia's left hand smudged the invitation; Kit drinks from his own flask. Also corrected: Billie has no stop of her own yet, and the village's pipes run from the well.

These details are not in the approved outlines, and all six stay. Kit explains the plastered-over door and the over-nailed well lid in scene 11 of his route: Dr Peake had him do both. The chair that moves may be the player's own mind. Kit counting one grave too many is confirmed by the burial book in scene 9. The burnt tray stays, and Toby's first heart event is now 'The Lopsided Loaf'. Noor's hint in scene 4 is softer.

### Approved content still to come

Everything in the approved outlines must exist by V8. The milestone for each item follows the plan where it names one, and is my proposal where it does not.

| Content | Milestone |
| --- | --- |
| Spoken script, chapter one of both stories | V3 |
| Spoken script, chapter two | Done: the mystery in V4, 'Kneading You' in V6 |
| Spoken script, chapter three and the finales | Done in V6; V8 adds the lines only later tellings hear |
| Testimony, its five statements, contradictions and hints, and the deductions | Done in V4 |
| Why Rumia was killed: the mine water, Dr Peake's false certificate and her plan to read out the results | First evidence done in V4 (the label on the bottle of well water); the scenes that tell it done in V6 |
| Giving gifts, and scene 3 of 'Kneading You' ('An Hour While It Proves') teaching them, as the outline asks | Done in V5, through the lost property box; free time itself done in V6 |
| The nine heart events | Done in V6 |
| The choice in the route-lock scene, and the reason Noor's route is closed | Done in V6; the route itself opens in V8 |
| The finales' own content, and Bryony's second lamp request in hers | Done in V6 |
| Noor's secret coming out inside the finale of Toby's or Billie's route | Done in V6; V8 carries it into the next telling |
| The approved gore passages in scene 11 of Bryony's and Kit's arcs | Done in V6 |
| The three arc titles | Done in V6 |
| 'I remember' lines in both stories, chapter one included | V8 |

## V3: the mode, the reader row and chapter one

**Where things live.** The name with its ™ sign is one constant, `KAMIGE_MAKER_NAME` in `public/scripts/kamige-name.js`. The mode id is `kamige-maker`. Both modes share the `bk-open` class, so the shell reads `data-bk-kind="kamige"` on `#bk-root` to tell them apart. When a link opens a kamige from the other mode, the root sends a `bk-kind` event and the shell corrects its label.

| Part | Place |
| --- | --- |
| Reads and checks a written script | `src/boxes-and-kitties/rules/script.js` |
| The written lines of both stories | `kamige.scripts` in `default/content/boxes-and-kitties/kamige/kneading-you.json` and `twelve-for-supper.json` |
| Choices page | `views/kamige-scene.js` |
| Reader row and its saved settings | `components/kamige-reader.js`, `components/kamige-prefs.js` |
| Setup's words and 'Kamige' drawer | `views/kamige-setup.js` |
| Hall words | `shared/kamige-hall-labels.js` |

**Decisions the plan left open:**

- `after` in `bk.script/1` also takes the key `line:<talk line id>`, for the reply to a spoken line. The plan names only answers.
- A scene with no script keeps the usual words. A scene with one needs an opening, a reply to every line and a follow-up to every answer, and only people in the scene may speak.
- A scene written ahead offers only its own lines, its leads and Leave. The stock talk lines of campaigns gave answers that did not fit the story.
- `GET /overview`, `/scenarios` and `/archive` take `?kind=kamige`. Without it they list campaigns only. Games of both kinds share the limit of 12.
- The game saves 'Classic VN' as its own look when it begins, and keeps the font, text size and line height chosen for the account. A look saved only on one device is not known to the server, so those choices are not carried.
- The reveal hides the unread rest of a line with a CSS highlight and never changes the text, so a screen reader has the whole line. A browser without highlights shows the line at once. Replies in a talk stand on the Choices page and are shown at once.

**Corrected in V3:**

- The third written person in each story took the stock villain's hostile attitude, so nobody could talk to Noor or Mrs Thistlewood. The chart check in V2 missed it. Written people now start neutral unless the file says otherwise, and the check refuses a line whose speaker starts hostile.
- The first line stood on the page whole for one or two video frames before its reveal began. The reader is now there before the first paint.

**Interim words.** Setup still says that you can save once, because free saving comes in V7 and the Album later. The plan's sentence 'You can save and load freely. Endings you reach are kept in the Album.' goes in when both are true. Mine, Surprise Me and 'Make a kamige' come in V9, so they are not shown.

**The reveal, measured.** The real reader and stylesheets on a small page, a 2,000 character line, 8 seconds a run, in WebKit on Linux:

| Size | Instant | Normal | Fast |
| --- | --- | --- | --- |
| 393x852 | 494 and 495 frames | 496 | 495 |
| 1280x900 | 495 and 495 frames | 495 | 495 |

No frame took longer than 25 ms at Normal or Fast. This is not an iPhone and not the full app, so iPhone behaviour stays inferred. The runs cover the first 8 seconds of the line, not its end.

**Sizes after V3** (bytes):

| Part | Now | Limit |
| --- | --- | --- |
| Entry file and fixed imports | 54,049 | 62,464, unmoved |
| Table and act break | 178,795 | 179,200, raised from 177,664 |
| All Boxes & Kitties scripts | 1,644,029 after the review | 1,644,032, raised from 1,624,576 in two steps |

The Hall view left the entry file, which is why that figure fell. The table has 405 bytes left under the plan's ceiling of 175 KiB, so later milestones must put their code in the parts that load only for a kamige.

**For later milestones:**

- A chapter's first scene opens when the player chooses an advance, and that step has no narration. Its opening lines have nowhere to show yet. The milestone that writes chapter two must solve this (V4 for the mystery, V6 for 'Kneading You').
- Nothing sets a route yet, so neither story can be played past its route lock before V6.
- No pictures are bundled: places without art show the genre's stock picture or a plain colour.

### Corrected after the V3 review

- **Auto never turned a page.** It waits while a dialog is open, but it also counted the closed dialogs that the app keeps in the page. The unit test had none. It now counts only a dialog that shows, and the browser test presses Auto and Speed.
- **'Drawing art...' with nothing being drawn.** On phones a style rule showed the hidden badge in every game, campaigns included. The server had queued no picture. The rule now leaves a hidden badge hidden.
- **Typed actions in Cosy Mystery.** `rules/free-action-callout.js` compared a rule's id with a genre's id, so its promise that nothing lethal follows never ran. It now looks for the `gentle-stakes` rule, which Cosy Mystery and Romance share.
- **Fight skills.** While fights are off, a chapter end never offers Melee or Ranged and the sheet does not list them. Defence stays, because both stories roll it outside fights.
- **Romance is refused in campaigns.** A kamige build passes `kamige: true` to `sanitiseScenario`, so its genres are allowed (V9).
- A kamige starts at the difficulty its story recommends, and the player can still change it.
- Cards call people by a quoted nickname, else by title and surname, else by first name. The portrait and the head of a talk give the full name.
- The narrator was missing from one picture because it was taken 0.2 seconds too early. He fades in after the table; the app was right.

**How a kamige can still end early, with fights off.** The rules are those of a campaign. Health falls when a checked action with a 'harm' stake fails, Resolve when a 'nerve' stake fails, and Doom rises when a 'time' stake fails. Zero Health or Resolve ends the story once no Second Wind is left, and so does a full Doom clock. On a desktop the side sheet shows all three, and Doom also stands in the top strip. Kris ruled that this stays, in the romance too, and that a phone must show them. A phone now has one line above the story with Health, Resolve and Doom. If the player has hidden them in their look settings, they stay hidden until one is urgent, as in a campaign.

## V4: testimony and deductions

**Where things live.** Rules: `rules/testimony.js`. Checks: `worldgen/kamige.js`. Screen: `views/kamige-testimony.js` and `components/present-picker.js`, loaded only when a scene offers a hearing or asks a question. The mystery's hearing, questions and chapter two script are in `default/content/boxes-and-kitties/kamige/twelve-for-supper.json`, under `kamige.testimonies`, `kamige.deductions` and `kamige.scripts.scenes`.

**Decisions the plan left open**

- Opening a hearing, pressing, presenting and buying a hint take no turn. 'Press hard' and the costly way do.
- 'Press hard' only marks a weak statement, as the plan says. Breaking it still takes the right evidence, or the costly way. It goes from the page once every weak statement on show is marked.
- A hearing that pauses keeps what was said, pressed, marked and broken for the next try, so no reward is given twice.
- A statement that is already broken cannot be shown anything: **Present** is off, and the server refuses it at no cost.
- Evidence held both as an item and as a Journal fact counts in either form.
- A question can be answered with anybody met so far, or named by a fact in the Journal. The checker refuses an answer nobody can have found by then.
- A deduction has `rewards`, given right or wrong, so a bad ending still teaches its facts. A decision marked `first` comes before the hearing or question.
- Three events are not in the plan's list: `testimony.hinted` (a hint bought), `testimony.marked` (a weak statement shown) and `testimony.replied` (the person's words, which change no outcome).
- `POST /campaigns/:id/present` stands beside `/hint` in the existing router, not in a new file.
- Only ordinary hearings count towards the number allowed by length. A final one is extra.
- A new chapter's opening words are recorded as a turn of their own, so the turn count moves by one there.
- Typed words are matched to a statement by its number or its words. The match by a model, which the plan describes, is not built.

**Models.** A story written ahead asks no model during a hearing. A live one asks for the person's reaction once after a press or a present; the reply must agree with the settled outcome (`invented-contradiction`).

**What `invented-contradiction` misses.** It knows a short list of English phrases. It does not see a confession in other words ('It was me at the door.'), one made by gesture ('She bows her head and nods.'), a refusal in other words after a break ('Prove it.'), a new false fact, a claim in the same sentence as a denial, or any other language. A miss changes no outcome: the rules settle it, and the page says it in the game's own words beside the reply. The bundled stories ask no model in a hearing, so it cannot matter there. It can in live stories from the Maker (V9), so V11 should try it with real models.

**Fault found and fixed.** At each new chapter the campaign's lead writer also ran in a kamige, and would have put a puzzle of its own into a story written ahead. It no longer does.

**Sizes.** All scripts 1,667,556 bytes, limit raised from 1,605.5 to 1,622.5 KiB, then to 1,628.5 KiB for the wording fix below. Entry 54,039 of 62,464. Table view 179,198 of 179,200, so 2 bytes are free: later milestones must keep new code in the lazy kamige files.

**Fixed after V4**

- 'Act' or 'Chapter' and 'campaigns' or 'kamige' were placeholders inside shared sentences. Each mode now has whole sentences of its own, and the campaign ones are as they were before V3.
- On a desktop the hearing's panel is shorter and scrolls inside, so the narrator's face stays clear.
- Plain cards and Talk cards in a kamige have a border of at least 3:1 with the default accent, Mint Glass and Plum Wine, on light and dark Calico. The browser test measures it.
- A page that scrolls inside fades at its edge and shows a 'More below' button. The browser tests check it on the choices, hearing and chapter-end pages.
- The hidden art badge now has a test of its own in a campaign too.

**Rulings on the V4 findings**

- The new sentence about Noor in the four endings of Toby's and Billie's routes stays.
- The gentler handling of typed actions in Cosy Mystery campaigns stays.
- 'Press hard' only marks the weak statement. This replaces an earlier ruling.
- V5 gives written stories neutral waiting words, with no 'is writing what happens next' when no model is asked.
- A kamige without fights may still end by Health, Resolve or Doom. Kris kept this, and phones now show all three beside the story.

**For later milestones**

- V6 plays the three questions of chapter three and the decisive hearing. The rules and checks for both are tested on test stories only, as nothing past the route lock can be played yet.
- A hearing ended by the costly way has no moment picture, as no statement breaks.
- V9: a costly way paid in Resolve, Supplies or Doom could be out of reach, and a player with no evidence would then have no way out. The checker refuses such a price and takes only a meter, which can always be paid. A build with such a price is refused at Play with a reason (V9, test). The Maker must offer only meters there.
- Before V5, the table view needed room. Its picture preloading moved to a file loaded after the first page is drawn. That freed about 1,380 bytes, not the 4,500 I had estimated. Its safe look control (about 1,500 bytes) can join the table menu if more is needed.

## V5: meters, bonds and the Bonds page

**Where things live.** `rules/meters.js` holds the limits per scene, `rules/bonds.js` the stages, drift and what each kind of moment does. `prompts/kamige-bonds.js` tells the storyteller about each bond. The page is `views/kamige-bonds.js` with `components/meter-track.js`, both loaded only for a kamige.

**What moves a bond.** Only the rules do: authored points, a liked or disliked approach on a pressed answer or line, a present, help given, a failure with somebody at stake, and a chapter without a word on the two harder difficulties. Typed text and model replies move nothing. The stage word climbs or falls one rung when a scene closes.

**The bond simulation** plays 100 games per cell to the route lock, at each length's route ceiling, with one, two and four meters. Reaching the lock stage, out of 100: devoted 100 in all twelve cells; careless 98 at standard with two and with four meters, 100 elsewhere; even-handed 75 at standard with one meter, 100 elsewhere, and not gated. Nobody reached the top stage before half. An epic story with one meter first did, so the pack now holds the top stage back until scene 6, 8, 11 or 14 by length, and plan section 3.5 says so.

**Rulings on the V5 findings**

- Likes and dislikes count only on pressed answers and lines. The owner's ruling that typed text moves nothing wins, so this replaces the wording of plan answer 11. The plan file itself is unchanged.
- Accepted as built: 'Heart +1' beside the story, the reason on a line of its own, and 'Show exact numbers' at the foot of the Bonds page.
- Approved by Kris as built, and final: a partial success with somebody at stake costs 1 Trust; flattery at 'The Tasting' lowers Heart with Toby as well as Noor; Bonds stays the second tab. He asked for no changes to the wording of the V5 text.

**Choices of mine, as they were built**

- 'Heart +1' is shown beside the story, as the approved picture has it. Everywhere else figures stay hidden unless 'Show exact numbers' is on.
- The reason ('Liked: honest. Heart +1.') has a line of its own under the story page, not a place in the ruling card. The chip and the line are hidden while answers are open, where they covered other text.
- 'Show exact numbers' sits at the foot of the Bonds page and is hidden in Simple Mode.
- A partial success with somebody at stake costs one Safety. The plan names only a failure and a critical failure.
- 'flattering' is tagged at 'The Tasting', where Toby and Noor both dislike it, so Toby now reacts as well.
- The level words, clues, wants and guards, and the lost property box, are my wording and not approved yet.

**Not proven**

- No real model has been asked. The checks `invented-bond` and `bond_overreach` are tested with written replies only.
- The brief covers a bonded Game Master, but no story can have one until their bond sheets arrive in V6.
- The harm of the assisting Game Master is not shared out by scenes, as the hero's is.

## V6: routes, heart events and endings

**How a route is settled**

- 'Kneading You' picks for the player: among the people at Friendly or closer whose route is open, the highest Heart, then the highest Trust, then the order Toby, Billie, Noor. Nobody qualifying means the player's own story. Asking somebody to stay gives 1 Heart, which can tip it.
- 'Twelve for Supper' asks the player. Only the people who trust them enough are offered, and staying alone is always offered.
- After that, scenes of the other routes are skipped, and only the followed route's endings can be reached.
- At the finale the route's conditions choose the ending. The last roll does not. Health, Resolve and Doom can still end a story early.
- A person whose Trust falls to the bottom is Severed: shown once more, then gone from the Bonds page, with their route closed.
- A line that reminds the player of a talk line names it in `recalls`. The checker refuses it unless an earlier scene of the same path always waits for that line. It cannot find a reminder that is not marked, so a build must mark its own. The mark survives saving, export and import, and the check runs on builds too (V9, test).
- Noor's route is shown as closed, with the reason, at the lock and on the Bonds page. It opens in a later telling, and later tellings arrive in V8.

**Heart events**

- Nine, three each for Toby, Billie and Noor, at Familiar, Friendly and Close. One plays when the player spends free time with somebody whose word has reached it, once each and in order. It gives 2 Heart and 1 Trust in place of the ordinary 1 Heart.
- 'Twelve for Supper' has none, because it has no Heart.

**A bonded Game Master**

- The rules allow it, and the bond sheets for Beau, Bella and Mecha-Kris are in as drafted, and Kris approved them so. Each route is followed to its good ending in a test story. No bundled story uses them, and nothing in the app offers them until the story builder does.
- Talking to them is the same talk every campaign has with its Game Master. Beside it a kamige adds only the bond. A pressed line can move a meter; typed words and a model's reply cannot. A Game Master who is not bonded can be talked to as well, and moves nothing. Nobody can be taken aside while a hearing or a question is open.
- A story that already has eight written people has no room for a bonded Game Master.
- With romance off, the lines from Close upwards need a friendship version, which has not been drafted. Mecha-Kris's events assume cats, a couch and cooking.

**How a written story ends**

- Each of the 15 endings shows its approved lines, one paragraph to a line. Until this round the page showed a stock line of the genre instead, and a connected model would have been asked to write over it.
- The last turn is written too: the answer's own follow-up when it has one, else the words of what was rolled. No model is asked for the last turn or the ending, so no notice about a connection can show there. This holds even when the last turn was the player's own typed action.
- A restart before the last words gives the same ending. Loading a save never counts as an ending; V7 says what happens to the run it leaves.
- A story that stops early, by Health, Resolve, Doom or giving up, has four endings of its own (`kamige.earlyEndings`) and never takes a route's. A kamige without them gets the app's stock title.
- The oven cards, 'Press hard' and the finale's five actions have five written results each (`results`), and ask no model. A story written ahead must have these and the early endings, or the checker refuses it. The player's own typed words still go to a model when there is one.
- A scene can end on lines of its own (`closing`), said whichever way it closes. 'Twelve for Supper' uses it to warn of the route choice at the end of scene 7, by every way out of the hearing. The warning on scene 8's question stays.

**Approved by Kris**

- All 15 endings, the 8 early endings and the 65 results of rolls, word for word, and the bond sheets.
- The cause line, such as 'Broken by a hard blow in ...', stays on early endings in both stories.
- Shown to Kris and staying as built unless he objects: Billie's scene 6 summary, Toby's knock in scene 12, 'Talk to Beau (GM)', the changelog line and the two oven card labels.
- Kris chose to keep the desktop card that says a bond has moved over the character sheet. It stands at the head of the sheet until 'Continue', and the sheet starts below it, so no row is cut and the story and its teller stay in sight.
- The save list, Skip, refusal and changelog wording of V7, as built, and 'A roll already made stays the same.' after 'Load this save? The ending you reached is kept.'
- Four titles that a kamige now has of its own: 'Play this kamige again?', 'Start a new telling', 'Rolls keep their result' and 'When your story ends'. Campaigns keep theirs.

**Rulings on the V6 findings**

- Kept as built: asking somebody to stay in scene 10 gives 1 Heart, and Bryony's second lamp request is heard only at Trust 3 or more in the finale.
- Toby has no key to the player's flat. He knocks, and the player lets him in.
- The hearing about Billie's line happens, and one sentence in scene 13 says how it went. It says nothing about the player being there, because only some players promised to go.
- Kit did not know about Rumia's water test before he dug. On his route nobody now says whose name was on the certificate.
- Noor's long way round is nine minutes longer. The other elevens stay, and so do all other invented details.
- Kit gives his warning in scene 10 to everybody on his route, at any Trust.

**Choices to review**

- The question at the lock in 'Kneading You' and the wording of its four answers.
- The two action cards of the oven scene, which now stand at the tram depot. They go once the first question is answered.
- On a phone the reason Noor's route is closed stands above the answers, so two of the four answers are under 'More below'.

**Not proven**

- No real model has told either story; the tests use the written script or a stand-in.
- iPhone behaviour is inferred from Chromium at phone size.

## V7: saves, the reading record and Skip

**Saves**

- A kamige has twenty slots and four automatic saves: the start of the chapter, just before the route choice, just before the finale, and 'Before your last load'. A campaign keeps its single save and its code path.
- A slot can be saved, loaded or deleted in a scene, in a conversation or in a hearing, once the last reply has landed.
- A load first makes its own copy of the save, then keeps the current place, then records what was read, and only then builds the new run. If it stops before the new run is in place, the next start puts everything back. After that, the next start finishes it. (Tested at nine stopping points, for an ordinary slot and for 'Before your last load' itself.)
- After fifty loads the account holds one live run and one 'Before your last load'. (Test.)
- A run that is left without an ending is removed. If its reading could not be recorded, it is kept out of sight until that works. The first run is kept as the beginning, so that Play again has something to start from.
- An ended run stays sealed, and loading after it keeps no 'Before your last load'.

**Tellings and dice**

- Every telling that ends counts once, giving up included. Loading and ending again is the same telling. An unfinished one, and a run closed as 'Continued from save', do not count. Deleting a finished game does not lower the count.
- A roll already made keeps its result in every load of a telling. A new telling has fresh dice and saves of its own.
- A load can bring back a hearing's patience, and a hint can be kept by loading back. The plan accepts both; only dice are protected.

**Reading and Skip**

- The server works out what was read from the run's own record, never from the browser. The newest page counts only once the player has gone on.
- A story written ahead is matched line by line. A scene whose script has changed is unread again.
- A scene written as you play is known by the answers, meters and facts its conditions look at. Skip then gives its short summary, asks no model, and stops at the decision.
- Skip never presses a choice. It stops at the first new line or at the choices.
- Replies inside a conversation are not in the reading record, so Skip does not pass over them.
- An ending named `early-...` is refused by the checker, because the game keeps that name for early stops.

**A save list that cannot be read**

- A list that is damaged, or gone while its save folders are still there, is never taken for an empty one. The Hall and the game open and play on, and the list says that the saves cannot be read.
- Automatic saves wait until the player saves again. That starts a new list. A damaged file is set aside under another name and the old folders stay, but the app has no way yet to bring those saves back into the list.
- A first save writes an empty list before its folder, so one that stops half way is never mistaken for a lost list.

**Not proven**

- No real model has written a scene that was then skipped; the tests use a stand-in.
- A full disk and a real power cut were not tried. The tests stop the code between steps instead.

## V8: earlier tellings and the Album

**What the next telling starts with**

- Every telling that ends counts, giving up included. Loading and ending again is the same telling. Unfinished ones do not count.
- Only a story's own endings finish a route, so only they open Noor's. An early stop does not, and neither does the ending with nobody.
- Facts really learned are kept however a telling ended. Noor's secret is also kept when one of Toby's or Billie's own endings is reached: those four endings name it under `learned`, and the checker refuses a fact that does not exist.
- The set is fixed when a telling begins from the beginning, and its saves keep it. An ending reached and then loaded away from is in the Album at once, and opens what it opens only in the next telling.
- Nothing carried changes a meter, an item or a roll. The Journal lists the facts under 'From an earlier telling', and they cannot be shown as evidence. Scenes seen are not carried.
- Deleting a finished game leaves the Album, the facts, the routes and the reading record. Its telling still counts, as ruled after V8: only 'Forget earlier tellings' starts the count again.
- The four questions that must come first are now offered before the line that teaches the same fact. The story file alone could not do that: the game put every needed line first.

**The Album**

- It lies outside the games, in `kamige/<id>/carry.json`, and is brought up to date from the sealed games. A stop between two steps loses no ending.
- The page gets the number of endings, never the title of one not found. Early stops stand under 'Ended early' with their own titles and are not in the count.
- The Hall of Records has one row for each kamige: its newest ended game. The older ones open from their endings in the Album.
- A new telling starts with no special moments of its own, and has all six places. Portraits and other pictures it needs are still copied. Copies made before this rule are told apart by their date: a picture older than the telling belongs to the one before.
- An ending that a newer version of the story no longer has is listed as 'An ending from an earlier version' and is not counted. An Album whose kamige is gone stays under its old title.
- 'Forget earlier tellings' empties the Album, what carries over and the reading record, and the count of tellings starts at one again. Saves and a game in progress stay, and that game goes on remembering what it began with. As it goes on, it adds what is read in it to the reading record again, which was accepted.

**Settled by Kris**

- 'The First Bus Home' is still the ending at Dread 6, and the people named in own-well-supper stay as they are.
- The thirteenth chair, the shaking hands, the well, the loaf, both jokes and all six details stay as written.
- 'You've finished this one before' shows only after a story's own ending. 'Opens in your next telling' never says what opens.

**After the V8 review**

- A damaged Album record affects only its own kamige. The file is never written over. The kamige can still be played, but its new telling remembers nothing. What is found meanwhile is added once the file can be read again, from the finished games on the device. A finished game deleted in between is lost to the Album.
- A finished game whose folder is gone is skipped in the Hall of Records.
- The Album keeps one entry for each ending. Older tellings that found it, and still exist, have their own line, such as 'Also in telling 1'. Tellings are numbered by when they first ended, and a deleted one keeps its number.

## V9: kamige builds on the server

**What a kamige build is**

- It has the sixteen parts of a campaign build and seven more: scenes, talks, script, testimonies, bonds, routes and loops. The Brief holds its settings. Campaign builds are untouched: hashes taken before the work pin what they store, compile, export and import.
- It compiles through `authoredKamige`, the same door as the bundled stories. Both bundled stories, turned into builds, compile to the same world. Only two labels differ: who made it, and where it came from. All 15 endings were played card by card on both, with equal records. (Test.)
- No model is called. A build with parts missing, or a story written ahead with scenes that have no script, is refused at Play with a list. The plan wants a model to fill these in, which belongs to V11.
- Shape is checked before anything is stored: known fields, ids, counts, nesting and lengths. Rules are refused, never cut to fit. What the parts mean together is checked at Play. Each refusal says what is wrong and what to change.
- When something a script was written against changes, only the scenes it touches need another look.

**Export and import**

- The file carries no versions, plays, Album, saves, reading record or model names. An export made after an ending and a second telling is the same as one made before any play. (Test.)
- 150 spoiled files were either kept or refused with a reason. None crashed the server. (Test.)

**The size of a script**

A script may hold 1,200,000 characters and a build 2 MiB (2,097,152 bytes). All four rows were measured: a script was generated for the longest length, 72 scenes, put into a whole build, and the bytes of that build were counted. None was calculated.

| Script | Characters | Indented | Without indentation |
|---|---|---|---|
| Full lines of 600 characters, plain English | 1,199,520 | 1,694,844 | 1,427,839 |
| Every place filled, lines of about 110 characters | 1,192,896 | 3,478,302 | 2,171,689 |
| Lines of 600, two-byte accented letters | about 1,200,000 | 2,894,364 | 2,627,359 |
| Lines of 600, Japanese | about 1,200,000 | 4,093,884 | 3,826,879 |

Estimates by the reviewer, not measured, for 72 scenes at 200 characters a line, against the same 2 MiB:

| Script | English | Japanese |
|---|---|---|
| 20 lines a scene | about 0.54 MB (estimate) | about 1.11 MB (estimate) |
| 40 lines a scene | about 0.93 MB (estimate) | about 2.08 MB (estimate) |

So a kamige build is stored without indentation. The character limit alone does not promise that a script fits: many short lines, or a language with larger letters, can pass 2 MiB first. Such a build is refused with a reason that names the script.

**Deleting a build**

- When its Album holds something, the server asks whether to forget the Album too, in the approved words, and waits for 'keep' or 'forget'. The dialogue itself comes with the Maker.

**Not shown yet**

- When V9 was finished, Surprise Me, Customise and Make a kamige had no button. The Maker's screen came with V10. 'Surprise Me' and 'Make a kamige from this' got theirs in V12, described below.

**Not proven**

- Whether a model can write these parts. The checks were tried on the two bundled stories, on changes made to them, and on spoiled files.

## V10: the Maker's screen for kamige

**What was proven by hand, with no model** (browser tests at phone size, through the page's own controls)

- A short romance, written as you play, with one person to bond with: 16 scenes, made and played to one of its own endings in the author's words.
- A short mystery without bonds, every word written ahead: 12 scenes, one hearing, one question, a line that gives the evidence, a costly way with a price, scripts and early endings. Made and played to its own ending.
- Every kind at the short length, written as you play, in Simple Mode: a romance, a mystery with bonds, a mystery without bonds, and 'Mystery and romance'. The mystery with bonds and 'Mystery and romance' also in normal mode; the first two walks above cover the other two there.
- Not played by hand: the three longer lengths.

**Faults this found in earlier work, now corrected**

- A mystery without bonds could never be played: its second ending has no condition, and the world check dropped it. An ending without a condition now stands in a kamige without routes. Campaigns are checked as before.
- A meter moved only by a hearing counted as one that never moves.
- 'Show exact numbers' in a build never reached the game.
- Eight of the twelve meter icons were drawn as a star.

**Faults the review of V10 found, now corrected**

- The laid-out answers always paid into Heart and Trust, so a kamige with other meters was refused at Play. They now use the build's own meters and stay in step when a meter is added, renamed or removed.
- A mystery without bonds started without a meter, which Simple Mode gave no way to add. It now starts with 'Dread'.
- Taking one person out and adding another in the same save handed the old person's scenes and bonds to the new one. People and actions now carry a hidden key of their own, and an id is never given out twice.
- 'Clear the chapters' saves a version first. Taking out anything that has words in it asks first.
- 'Whoever the player asks' could be chosen, but its question could not be written anywhere. The route choice now has fields for it.
- The first version of the growing boxes for lines blocked the page for 8 to 9 seconds in a scene with 33 of them. They are now measured together: 1.2 seconds on the phone size and 0.35 on desktop, with both tests running side by side.

**What differs from the plan**

- Ten tabs, not eleven. 'Questions' can only be filled by a model, so it waits for V11. 'Routes' hides when the story has no bonds.
- Chapters are laid out by the server for the length and the people, with every word left blank, or cleared. Scenes are not added or removed one by one: the checks need their order and their points to fit together.
- Taking a meter out and putting it back does not restore everything. A line written by hand goes on paying the meter that stayed, and starting values set by hand for the removed meter are gone: a line holds one plain effect, and nothing remembers which meter it paid before.
- A kamige has exactly six people and does not use a person's Attitude, so neither the longer list nor that field is shown.

**Typing**

- A failed save keeps the words on the device and offers them at the next visit. A page closed in the middle of a word sends it on its way out. Browsers refuse such a last request above 64 KiB, so a very large part then stays only on the device until the next visit.

**Words**

Kris approved all of V10's words as built, with one change: in a kamige the ending kind 'Pyrrhic victory' is called 'Victory at a price'. The stored value is still `pyrrhic`, so saved builds, exports and imports are not affected, and campaigns keep the old words. A kamige shows the new ones in the Maker's list of ending kinds, on the ending page and its seal, in the Chronicle and in the Hall's finished games.

Kris then approved every message written with V10's corrections as it stands, the four refusals about good and bad endings included, with one change on the Routes tab: 'How a route opens' offers 'Whoever is closest, if close enough' instead of 'Whoever is closest enough'. The stored value is still `earned`.

**Sizes**

| What | Before V10 | After | Limit |
|---|---|---|---|
| All browser scripts | 1,724,150 | 1,799,152 | 1,757 KiB, raised from 1,684 |
| The builder's folder | 122,121 | 190,389 | 186 KiB, raised from 122.5 |
| Start-up | | 54,415 | 61 KiB, unchanged |
| Table view | | 179,199 | 175 KiB, unchanged |

The figures after V10 include the corrections from its review and 2,194 bytes that came with staging. A trimming pass before the review took 4,234 bytes off. They are above the plan's first ceilings of 1,740 and 181.5 KiB. On 24 December 2026 Kris approved new ceilings for the rest of Part 3: 1,780 KiB for all scripts and 203 KiB for the builder's folder. The Bonds page extras and the script editor stay. The builder's opening stays within its 30 KiB. The kamige editors load only when a kamige is open.

## V11: how well a real model writes a kamige

Measured on 26 and 27 December 2026 with real models. Claude Opus 5.6 wrote and Claude Sonnet 5.6 judged, so no model judged its own work. Before each kind of sample the judge answers questions whose right answer is known, here called controls. When it misses one, that kind is not measured. All runs together used 178 of at most 227 requests: 2 in a first run that stopped before any sample, 157 in the main run and 19 in a small extra run without a judge.

| What was checked | Result | Judge's controls |
| --- | --- | --- |
| Testimony, one for each of the five patterns | 4 of 5 passed; the fifth (an impossible witness) was not judged | 10 of 11 |
| Scene charts, Romance, first try, old wording for goals | 7 of 10, below the mark of 9 | none needed: the game's own rules decide |
| Scene charts, Romance, first try, new wording for goals | 10 of 10 | none needed |
| Scene charts, Mystery and romance, first try | 10 of 10 | none needed |
| Warmth, all 14 stages | 14 of 14 | 6 of 6 |
| House voices of Beau, Bella and Mecha-Kris | Read by a person, not judged. The kaomoji rules held in 9 of 9 replies | 2 of 3, then stopped |
| Two fresh scenes of a story written ahead, first try | 1 of 2 | 5 of 5 |

**What the misses were**

- The three Romance charts that failed with the old wording did so for one reason only: 11 scene goals of 201 to 205 characters, where the game takes 200. The Maker now asks for about 170, still takes 200, and tells the model the length of each goal that was too long when it asks again. All ten charts written with the new wording passed.
- One fresh scene (c1s5) lets two absent people be heard in the passage outside the room.
- The house voices were not judged because the judge did not recognise Beau's own sample line as his. It called the line generic. That miss stands. The nine replies were written later and read by a person instead, as described below.

**What the story check does not catch**

- Four old scenes with a known fault were put to the judge again. It caught 1 of 4 for that fault: c2s4, which questions a man who is not in the scene.
- It also flagged r1s6, but for a different real fault: Rookby speaks although he is absent. It said nothing about the known one, that people stand outside a house whose outer doors have locked. The script's own report counts this scene as caught, which makes 2 of 4.
- It missed r2s5, with people outside the same locked house, and r3s9, where the tide turns before dawn. The facts were in front of it both times.
- The check therefore does not reliably catch contradictions of place and time. A person has to read for those.
- Evidence that disproves nothing can pass without a warning. The judge missed this twice, with the same question the Maker's own check asks: once in the first run, before the question named the speaker, and once after, when copper turning green was offered against a statement about a signpost.

**The extra run: 19 requests, no judge**

- Ten Romance charts with the new wording for goals: 10 of 10 on the first try, against the same mark of 9, in 415 seconds. The 7 of 10 above is the result with the old wording and stays beside it.
- The margin is small. The 200 goals in those charts have 164 to 197 characters, with a median of 181. 187 of them are longer than the 170 asked for, and 24 are longer than 190. None is over 200. The model still writes above what it is asked for, so a goal can still come out too long now and then.
- Nine house replies, three for each Game Master: read by a person, not judged. Beau used kaomojis in all three of his, and Bella and Mecha-Kris used none, both in the model's own words and in the words shown.
- What the reader found: the three are clearly different people. Beau is eager and clumsy and admits what he knocked over. Bella is dry and brisk, about chairs, cups and mud. Mecha-Kris is blunt and swears casually.
- This is a reading, not a pass by the judge: nine short replies on one occasion, one reader and no independent judge.

### Steps and time

Measured earlier with Claude Opus 5.5, before the new wording for goals, for 'Mystery and romance' with every scene written ahead. One request is one step of the writing. All four rows were checked against the raw records of those runs, and the requests, times and results agree.

| Build | Requests | Time | Result |
| --- | --- | --- | --- |
| Short | 29 | 829.4 s | finished |
| Short | 31 | 837.5 s | finished |
| Short | 29 | 660.2 s | failed: the script step timed out |
| Epic | 38 | 1,383.7 s | finished |

### Older results, kept apart

These come from Claude Opus 5.5, which judged its own work, so they are weaker evidence and are not part of any figure above.

| What was checked | Result |
| --- | --- |
| Testimony, two runs | 5 of 5 and 5 of 5 |
| Typed answers, two runs | 38 of 40 and 40 of 40 |
| Pressing a statement | 9 of 9 |
| Scene charts, Mystery | 10 of 10 |
| Scene charts, Romance | 6 written and passed; the other 4 were refused by the provider |
| Scene charts, Mystery and romance | none written; all 10 were refused by the provider |
| Scenes of the epic build | 42 of 45; the three misses are r1s6, r2s5 and r3s9 above |

**Not proven**

- One small sample of each kind. The figures say what happened once, not how often it will.
- Whether goals stay under 200 characters with other models, or over many more charts. The retry that names each goal's length was never needed in the extra run, so no real model has answered it.
- Whether an impossible witness is written well. That testimony was not judged.
- Whether an independent judge would tell the three house voices apart, and whether they hold over a whole story. They were read by a person, not judged.
- Whether a real model keeps absent people out of scenes over a whole story.
- Pressing a statement, typed answers and the Mystery charts with the 5.6 models. They were not measured again. The older model wrote them, and it judged its own work on presses and typed answers.
- How long a build takes with Claude Opus 5.6 and the new wording for goals. The four times above come from Claude Opus 5.5 and the old wording.
- A real sleeping phone. One test imitates it at 393x852 in Chromium with a mock model: the page is told it is hidden and loses its connection, some words are typed, and the run finishes on the server. When the connection is back, the page shows the finished parts and the result without a reload, the words are saved and no second run has started. The test does not freeze the page, lock a screen or use an iPhone.

## V12: playing, surprises and conversion

**Surprise Me**

- `createSurprise` stores a sealed kamige that is still empty, with a genre and a focus drawn from the build's own secret seed. What the player asked for wins over the draw. Without a choice it is short and written as you play, and the last hearing cannot end the story.
- Play's own run writes it. There is no second way of writing for surprises.
- The next surprise replaces the last one only when nobody kept it or played it, and only after the new one is stored. If the new one cannot be made, the old one stays. A surprise whose setup another game borrows also stays.
- 'Keep this surprise' marks the sealed build as kept. It does not open it.
- 'Build it with me' makes an open copy with a new id. The sealed build and its Album stay as they are. Question rounds the sealed build never showed are left out of the copy.

**Playing a build**

- Play looks at the finished parts before it asks a model for anything, and refuses at once when more writing cannot cure the fault, such as too many people. The same check runs again before 'Carry on' and when a job is tried again after a restart.
- 'Write the rest and play' saves a version first and writes the missing parts into the build itself.

**Make a kamige from this**

- `convertBuild` only reads the campaign build. The kamige gets its premise, goals, places, people, Bible, setup and a copy of the invited characters. Everything a kamige tells in its own way starts empty: scenes, hearings, questions, meters, routes, endings and the script.
- A campaign knows by its position which skill an action tests, and a kamige action names it. The conversion writes the skill the campaign already tests and leaves the sentence alone.
- A sealed campaign gives a sealed kamige.
- When a campaign brings more people than a kamige has room for, the kamige is still made and a notice says so.

**Where the code differs from the plan**

- The plan's 'Surprise me has no button' was true only until V12.
- `room.js` moved from `builder/` to `components/`.
- The limit for all scripts was raised to 1,780 KiB for this milestone.

**Not proven**

- How good a whole surprise reads when a real model writes it. The browser tests use a mock model. V11's measurements cover written builds, not surprises.
- Whether a converted campaign makes a good kamige. The tests check what is carried over, not how it reads.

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
