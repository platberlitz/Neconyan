# Full server migration: continuation

### 4 December 2026: 1.6.2 published, staging starts 1.6.3

I published [Neconyan 1.6.2](https://github.com/platberlitz/Neconyan/releases/tag/v1.6.2)
with annotated tag `v1.6.2` (tag object `4b1834c105b6b7e2243864dff624f3135b7b4d08`,
message 'Neconyan 1.6.2') on `add3940d5a050cac286642d84f200fa59e2648e8` at
`2026-12-04T10:01:50Z`.
[PR #1106](https://github.com/platberlitz/Neconyan/pull/1106) (`chore(release):
prepare 1.6.2`) prepared the release: the assistant help refresh
(`KNOWLEDGE_REVISION` to 194), the Custom CSS AI prompt audit, tidied Highlights
and the README and mirror link to 1.6.2. It merged into staging at `01458ceb`,
and the [Changelog Merged PRs run](https://github.com/platberlitz/Neconyan/actions/runs/47255572107)
pushed `973737a5`.
[PR #1107](https://github.com/platberlitz/Neconyan/pull/1107) (`test(e2e): fix
Chromium 159 and test isolation failures`) fixed the 21 deterministic failures
that the first full browser run found in groups 7, 8, 9, 10, 11 and 15. It merged
into staging at `ef1377f6`.
[PR #1108](https://github.com/platberlitz/Neconyan/pull/1108) (`fix(settings):
read settings up to 64 MiB and name oversized files`) brought the 12 server
`settings.json` readers onto one 64 MiB limit and gave oversized files accurate
error responses. It merged into staging at `10d8f581`, and the [Changelog Merged PRs run](https://github.com/platberlitz/Neconyan/actions/runs/47289703490)
settled staging at `add3940d` with `changelog.d/` empty.
[PR #1109](https://github.com/platberlitz/Neconyan/pull/1109) (`chore(release):
promote 1.6.2 to main`) passed all six checks on `add3940d`: [Pull Request Checks](https://github.com/platberlitz/Neconyan/actions/runs/47299767399),
[Windows imports and updates](https://github.com/platberlitz/Neconyan/actions/runs/47299767235),
[Miso Merge Check](https://github.com/platberlitz/Neconyan/actions/runs/47299767238),
[README Mirror](https://github.com/platberlitz/Neconyan/actions/runs/47299767229),
[PR Metadata](https://github.com/platberlitz/Neconyan/actions/runs/47299767294)
and [Pull Request Manager](https://github.com/platberlitz/Neconyan/actions/runs/47299767216).
I then fast-forwarded `origin/main` directly to `add3940d` without a merge commit
at `2026-12-04T08:56:10Z`. The main workflows that ran after the push
([47301904052](https://github.com/platberlitz/Neconyan/actions/runs/47301904052),
[47301903959](https://github.com/platberlitz/Neconyan/actions/runs/47301903959)
and [47301904194](https://github.com/platberlitz/Neconyan/actions/runs/47301904194))
passed without adding a commit.

Verification and retained results:

- The [first full browser run](https://github.com/platberlitz/Neconyan/actions/runs/47255740779)
  at staging `973737a5` ran 20 groups. 13 passed first time with no flakes and
  no app regressions. Groups 7, 8, 9, 10, 11 and 15 failed on 21 deterministic
  Chromium 159 and test isolation failures, all test-side, which #1107 fixed.
  Group 20 failed at `tests/notebooks-recovery.e2e.js:327` and passed unchanged
  on the [standalone rerun](https://github.com/platberlitz/Neconyan/actions/runs/47269671819)
  (`shards=[20]` at `973737a5`: 217 tests, no flakes).
- The [final full browser run](https://github.com/platberlitz/Neconyan/actions/runs/47289897368)
  at staging `add3940d` passed all 20 groups: 3,738 entries, of which 3,684
  passed first time, 52 were existing skips, 2 flaky and 0 failed. I read the
  retained diagnostics for both flakes. Each came from a Playwright route-proxy
  lifecycle race, with no app or server error, and each passed on retry.
  - Group 7, `tests/background-reload-diagnostics.e2e.js`
    ([job](https://github.com/platberlitz/Neconyan/actions/runs/47289897368/job/144896019345)):
    `Error: route.fetch: read ECONNRESET` on the fifth proxied `/version` poll
    in `rewriteVersion()`.
  - Group 12, `tests/neconyan-rail-geometry.e2e.js` under `[desktop Hypr
    headings]` ([job](https://github.com/platberlitz/Neconyan/actions/runs/47289897368/job/144896019371)):
    `Error: apiResponse.json: Response has been disposed` in the
    `/api/settings/get` route handler, plus a context teardown timeout.
- Local checks with Node `v24.13.0`, run one after another.
  - On `973737a5`: 776 of 776 Jest suites (13,102 passed, 3 existing
    Windows-only skips), 5,410 Node tests (5,399 passed, 11 existing skips) and
    Mewmory 204 of 204. Root lint, the tests lint, the frontend budgets and the
    frontend build passed.
  - On `add3940d`: 776 of 776 Jest suites (13,103 passed, 3 existing skips),
    Mewmory 204 of 204 and 9 affected server and locale files (94 of 94). The
    full 5,410-test server suite also passed in #1108 CI
    ([run](https://github.com/platberlitz/Neconyan/actions/runs/47287752488)). Root
    lint, the tests lint and the frontend budgets (17 blocking stylesheets at
    1,024.0 KiB, 25 startup scripts at 2,732.5 KiB) passed, as did the frontend
    build (2,921 assets) and `scripts/sync-readme-mirror.sh --check`.
- The [Android workflow](https://github.com/platberlitz/Neconyan/actions/runs/47301973653)
  on main at `add3940d` passed: signed `arm64-v8a` and `x86_64` APKs, the
  `webview-fixture` and the emulator checks on Android 11 (API 30), 13 (API 33),
  15 (API 35) and 16 (API 36, 16 KiB pages). The optional `native-baseline`
  comparison was skipped as intended. Emulator results only, not a physical
  phone.
- The [iPhone workflow](https://github.com/platberlitz/Neconyan/actions/runs/47301978950)
  on main at `add3940d` passed with no skips: the 13 GiB ZIP import, the device
  IPA check, startup and relaunch in the iPhone simulator, and startup and page
  features in the iPad simulator. Simulator results only, not a physical iPhone.
- `scripts/verify-release-assets.py build` passed on `add3940d` before upload:
  12 files, 10 checksum entries, signed Android APKs, the device IPA and 6,659
  source entries. After publication, `published` passed on the same commit:
  `v1.6.2` public and latest, and all 12 fresh downloads byte-identical and
  matching GitHub's SHA-256 digests.
- The handbook candidate refresh landed at `b4be77507b0cf4682fb74ec9d447238dd8cdcaab`
  and was published by [Pages](https://github.com/platberlitz/neconyan-docs/actions/runs/47252058454).
  After publication, `95e70d2c29cde903c309f0e5a0d5cdeefaccfd70`
  (`docs: mark 1.6.2 as published`) went out and [Pages deployed](https://github.com/platberlitz/neconyan-docs/actions/runs/47313532615)
  it. I verified both locally with `mkdocs build --strict`,
  `scripts/check_site.py` (56 HTML pages, 201 macros) and
  `scripts/browser_check.py`, and checked the live site on GitHub Pages.
- The 1.6.3 staging bump is `0ffc432887722f39c9179538dfeec69eeff72acf`
  (`chore(release): start staging at 1.6.3`). It passed the four version
  boundary tests in `tests/neconyan-project-boundaries.test.js`, ESLint for the
  changed test and `scripts/sync-readme-mirror.sh --check`. `origin/main` stays
  at `add3940d`.

### 29 November 2026: 1.6.1 published, staging starts 1.6.2

I published [Neconyan 1.6.1](https://github.com/platberlitz/Neconyan/releases/tag/v1.6.1)
with annotated tag `v1.6.1` (tag object `4d3d264a625328a7cc30295b727eea87d5cb51a4`,
message 'Neconyan 1.6.1') on `874001fc227c2fa71d00fe2e14dd245da67b51c3`.
[PR #1051](https://github.com/platberlitz/Neconyan/pull/1051) prepared the
release: the Custom CSS AI audit step in AGENTS.md, a Custom CSS AI prompt that
matches the current Conversation timeline fill and Compact Mode, the assistant
help refresh (`KNOWLEDGE_REVISION` 185 to 186), tidied Highlights, the README
and mirror link to 1.6.1, and `433e08bb`, which updates the group drop wording
the browser test expects in `tests/roleplay-group-native.e2e.js:230` to match
#1044. It merged into staging at `072989d0`, and the [Changelog Merged PRs run](https://github.com/platberlitz/Neconyan/actions/runs/46210830770)
settled staging at `874001fc` with `changelog.d/` empty.
[PR #1052](https://github.com/platberlitz/Neconyan/pull/1052) fast-forwarded
main from `f03401f3` to `874001fc` without a new merge commit. The changelog
lists all 42 staging PRs, #1009 through #1050, plus #1051. `.github/miso/labels.json`
didn't change, so no label sync was needed. I didn't deploy my running instance.

Verification and retained results:

- The [full browser run](https://github.com/platberlitz/Neconyan/actions/runs/46204908427)
  at staging `4e8423f9` ran 20 groups and 19 passed: 3,456 passed, 50 existing
  skips, 1 flaky and 2 failed.
  - Group 15 failed in `tests/roleplay-group-native.e2e.js:218` on desktop and
    phone. The test still asserted the old toast wording that #1044
    (`ad566752`) replaced. That's a stale test, not an app bug; `433e08bb` in
    #1051 updates the expectation. The [focused run](https://github.com/platberlitz/Neconyan/actions/runs/46209792269)
    at `433e08bb` passed 30 of 30 first time (`roleplay-group-native.e2e.js`
    19 of 19 and `neconyan-assistant-knowledge.e2e.js` 11 of 11), with no
    flakes, skips or failures.
  - Group 6 had one test that passed only on retry:
    `neconyan-roleplay-workflow-browser.e2e.js:763` ([job](https://github.com/platberlitz/Neconyan/actions/runs/46204908427/job/141165598498),
    diagnostics `release-e2e-diagnostics-group-6-1`). The trace shows
    Chromium's 'Promise was collected' turning into a false 'Execution context
    was destroyed' in `startNativeReply` (`tests/native-roleplay-helpers.js:3`),
    12 ms after `generation_started`, with no navigation, crash or app failure.
    It's the long `page.evaluate` trap from AGENTS.md, not a reload bug. I
    didn't fix the helper for this release; it moves to 1.6.2 along with the
    `active_settings_ack_stale` noise in the startup trace.
  - The focused [What's new run](https://github.com/platberlitz/Neconyan/actions/runs/46211127288)
    on staging at `874001fc` passed `tests/whats-new-ios-scroll.e2e.js` 1 of 1
    first time.
  After `4e8423f9`, app code changed only in the Custom CSS AI prompt and
  assistant help. The focused runs and the local checks below cover both.
- Exact-commit PR checks on `874001fc` (#1052) passed: [Pull Request Checks](https://github.com/platberlitz/Neconyan/actions/runs/46211180320),
  [Miso](https://github.com/platberlitz/Neconyan/actions/runs/46211180238),
  [PR Metadata](https://github.com/platberlitz/Neconyan/actions/runs/46211180218),
  [README Mirror](https://github.com/platberlitz/Neconyan/actions/runs/46211180314),
  [Windows imports and updates](https://github.com/platberlitz/Neconyan/actions/runs/46211180224),
  [PR Manager](https://github.com/platberlitz/Neconyan/actions/runs/46211179390)
  and Semantic PR. After the push, the main [README Mirror](https://github.com/platberlitz/Neconyan/actions/runs/46212147916),
  [merge conflict](https://github.com/platberlitz/Neconyan/actions/runs/46212147906)
  and [issue update](https://github.com/platberlitz/Neconyan/actions/runs/46212147905)
  runs passed without adding a commit.
- Local checks with Node 24 on #1051 (`2d3fbf92`, plus `433e08bb` for the
  group test): 763 of 763 Jest suites (12,556 passed, 3 existing skips) and
  5,217 of 5,217 Node tests (1 existing skip). Mewmory passed 204 of 204 and the
  assistant help browser tests 11 of 11 on phone and desktop. Root lint, the
  frontend budgets (17 blocking sheets, 1023.9 KiB), the frontend build (2,812
  assets) and the README mirror passed. `npm run lint --prefix tests` still has
  11 errors in files this release didn't touch (from #1012, #1013, #1038 and
  #1019). That lint isn't in CI; I left them for 1.6.2.
- The [Android workflow](https://github.com/platberlitz/Neconyan/actions/runs/46212168121)
  passed first time on main at `874001fc`: signed ARM64 and x86_64 builds
  ([job](https://github.com/platberlitz/Neconyan/actions/runs/46212168121/job/141188095567)),
  the WebView fixture ([job](https://github.com/platberlitz/Neconyan/actions/runs/46212168121/job/141188095767))
  and startup, lifecycle and native checks on Android 11 ([job](https://github.com/platberlitz/Neconyan/actions/runs/46212168121/job/141189014848)),
  13 ([job](https://github.com/platberlitz/Neconyan/actions/runs/46212168121/job/141189014861)),
  15 ([job](https://github.com/platberlitz/Neconyan/actions/runs/46212168121/job/141189014843))
  and a 16 KiB Android 16 ([job](https://github.com/platberlitz/Neconyan/actions/runs/46212168121/job/141189014851))
  emulator. The optional `native-baseline` comparison was skipped as intended.
- The [iPhone workflow](https://github.com/platberlitz/Neconyan/actions/runs/46212170414)
  on main at `874001fc` failed its first attempt ([job](https://github.com/platberlitz/Neconyan/actions/runs/46212170414/job/141188101654))
  only in `StandaloneTests.testStartupRecoveryWaitsForExplicitRetry`
  (`ios/Tests/StandaloneTests.swift:42`): XCUITest checked whether the share
  sheet's close button was hittable while the sheet was still opening. The
  other three iPhone tests passed. No app code changed, so I reran only that
  job, and the second attempt ([job](https://github.com/platberlitz/Neconyan/actions/runs/46212170414/job/141195475446))
  passed all 22 steps: storage and path checks, a real 13 GiB ZIP import, the
  packaged device IPA check, startup and relaunch in the iPhone simulator, and
  startup and page features in the iPad simulator. That's an unchanged test
  passing on retry, not a fix; hardening the share sheet helper moves to 1.6.2.
  Neither workflow used a physical phone.
- I checked all 12 assets and ten checksum entries with
  `scripts/verify-release-assets.py build` before uploading. Both APKs had the
  official signing certificate and passed 16 KiB native alignment. Both APKs and
  the IPA matched their recorded provenance. All 6,482 source ZIP entries
  matched the release tree at `874001fc`. After publication, the `published` check
  downloaded all 12 files again and verified they were byte-identical and
  matched GitHub's SHA-256 digests, with `v1.6.1` public and latest.
- The handbook candidate update went out in [#26](https://github.com/platberlitz/neconyan-docs/pull/26),
  which also folded in [#24](https://github.com/platberlitz/neconyan-docs/pull/24),
  merged at `a96bbe328915cb4ae4590f86745f1adb7909a2a7` and published by
  [Pages](https://github.com/platberlitz/neconyan-docs/actions/runs/46207305202).
  [The published release update](https://github.com/platberlitz/neconyan-docs/pull/27)
  passed the strict build, the site check (56 HTML pages, 201 macros) and the
  browser check on desktop and phone across all nine guide variants, and merged
  at `254de02473d713561ed399a3c74c840adaad124d`. After [Pages deployed](https://github.com/platberlitz/neconyan-docs/actions/runs/46218234424)
  it, I checked that About, Agents, Scratchpad, Troubleshooting, Appearance and
  the live search index return 200 with no candidate wording or `4e8423f9`
  left, and that About, Agents and Scratchpad link to the public 1.6.1 release
  at `874001fc`. Retaking the Agents and Scratchpad
  screenshots, in the handbook and the README together, moves to 1.6.2.
- The 1.6.2 staging bump passed all four current version-boundary tests and
  lint for the changed test. The README on main and staging still links to
  1.6.1, the published release, and the mirror check passed. AGENTS.md line
  210 still says six boundary tests; fixing that to four moves to 1.6.2.

### 27 November 2026: 1.6.0 published, staging starts 1.6.1

I published [Neconyan 1.6.0](https://github.com/platberlitz/Neconyan/releases/tag/v1.6.0)
with annotated tag `v1.6.0` on `f03401f32a0d71e26a6e45836b7672e73df45bf3`.
[PR #1004](https://github.com/platberlitz/Neconyan/pull/1004) prepared the
release and fixed Conversation saves that gave up after a version conflict: a
failed save now resets its retry count. [PR #1005](https://github.com/platberlitz/Neconyan/pull/1005)
only reworded AGENTS.md. [PR #1006](https://github.com/platberlitz/Neconyan/pull/1006)
fast-forwarded main to `6412658c`, but the iPhone build from that commit failed,
so I didn't publish it. [PR #1007](https://github.com/platberlitz/Neconyan/pull/1007)
fixed the two iPhone build failures and added nine missing fixes to the
Highlights. [PR #1008](https://github.com/platberlitz/Neconyan/pull/1008)
fast-forwarded main to `f03401f3` without a new merge commit. The changelog
lists all 227 staging PRs, #776 through #1007. I didn't deploy my running
instance.

Verification and retained results:

- The [full browser run](https://github.com/platberlitz/Neconyan/actions/runs/45901326118)
  at staging `73555b9c` ran 20 groups: 3,453 tests, 3,401 first-attempt passes,
  50 skips and no failures. The skips are the 42 from 1.5.7 plus 8 Scratchpad
  tests that only take baseline screenshots. Two tests passed only on retry:
  - lorebook-link-cleanup 'rename of a lorebook cleans up every link to it
    (desktop)'. The test seeded Conversation data with a settings write that
    could hit a settings conflict; `378fe84e` in #1004 retries that write.
  - shell-plain-header-alignment 'plain included headers align at 393
    (webkit)'. The test's settings read failed when its pooled connection
    reset; `da578d81` in #1004 retries that read.
  Both are test fixes, not app changes. Both tests passed first time in the
  [focused run](https://github.com/platberlitz/Neconyan/actions/runs/45922125729)
  at `da578d81` and again at `452172d9`. I didn't rely on a passing retry.
- Focused runs, all first attempt: [45919942375](https://github.com/platberlitz/Neconyan/actions/runs/45919942375)
  (43 tests at `da578d81`), [45938267696](https://github.com/platberlitz/Neconyan/actions/runs/45938267696),
  [45938277672](https://github.com/platberlitz/Neconyan/actions/runs/45938277672)
  and [45938286603](https://github.com/platberlitz/Neconyan/actions/runs/45938286603)
  (141, 159 and 50 tests at `452172d9`, after the Conversation save fix),
  [45948249268](https://github.com/platberlitz/Neconyan/actions/runs/45948249268)
  (12 assistant help and What's new tests at `6412658c`) and
  [45960953620](https://github.com/platberlitz/Neconyan/actions/runs/45960953620)
  (the same 12 at `f03401f3`). I matched results by file, title and project,
  with each later run replacing the earlier result. Combined: 3,453 tests,
  3,403 first-attempt passes, 50 existing skips and nothing unresolved. Nothing
  after `452172d9` changed app code apart from one assistant help sentence,
  which the last focused run covers.
- Exact-commit [PR checks](https://github.com/platberlitz/Neconyan/actions/runs/45961856134)
  passed on `f03401f3`: unit, server, ESLint, frontend assets, Bun and the
  browser smoke check.
- Local checks with Node 24 at `07dee804`, which differs from the release
  commit only in Markdown, AGENTS.md and the four files #1007 changed: 748 Jest
  suites (12,221 passed, 3 existing skips) and 5,114 Node tests (5,113 passed, 1
  existing skip). Root and test lint, frontend budgets, the frontend build
  (2,807 assets) and the README mirror passed. Mewmory passed 200 of 200 at
  `da578d81` and again on the candidate. On `f03401f3` I reran the tests that
  read the changelog or #1007's files: 35 Node tests, 65 Jest tests, the 30
  iPhone launcher tests with a normal and a symlinked temp folder, and root lint.
- The first [iPhone build](https://github.com/platberlitz/Neconyan/actions/runs/45950598754)
  on main at `6412658c` failed in the launcher tests. On macOS the temp folder is
  reached through a symlink, so an Android startup test compared a resolved path
  with an unresolved one. That test was added in #792, after the last iPhone
  build, and fails every time on a Mac. The [next build](https://github.com/platberlitz/Neconyan/actions/runs/45953291393)
  on the #1007 branch got past it and failed the packaged IPA check, which still
  expected the old network setting after the security hardening in `82f76bc5`
  had limited plain web loads to local networks. Both were real defects in
  checks, not the app, and #1007 fixed both; its [iPhone build](https://github.com/platberlitz/Neconyan/actions/runs/45954604152)
  passed every step. I didn't retry either failure. The [Android build](https://github.com/platberlitz/Neconyan/actions/runs/45950595930)
  at `6412658c` passed but was superseded by the new release commit.
- The final [Android workflow](https://github.com/platberlitz/Neconyan/actions/runs/45963638516)
  passed first time on main at `f03401f3`: signed ARM64 and x86_64 builds, the
  WebView fixture and startup and lifecycle checks on Android 11, 13 and 15
  emulators and a 16 KiB Android 16 emulator. The optional comparison against
  the previous release was skipped as intended.
- The final [iPhone workflow](https://github.com/platberlitz/Neconyan/actions/runs/45963642500)
  passed first time on main at `f03401f3`: storage and path checks, a real
  13 GiB ZIP import, the packaged device IPA check, and startup and relaunch in
  iPhone 17 Pro and iPad Pro 13-inch (M5) simulators. Neither workflow used a
  physical phone.
- I checked all 12 assets and ten checksum entries before uploading. Both APKs
  had the official signing certificate and passed 16 KiB native alignment.
  Both APKs and the unsigned IPA matched their recorded provenance. All 6,432
  source ZIP entries matched the release tree. I downloaded all 12 files again
  and verified they were byte-identical and matched GitHub's SHA-256 digests.
  The verifier confirmed the annotated tag and latest public release.
- The handbook for 1.6.0 went out in [#21](https://github.com/platberlitz/neconyan-docs/pull/21),
  [#22](https://github.com/platberlitz/neconyan-docs/pull/22) and
  [#23](https://github.com/platberlitz/neconyan-docs/pull/23), last published
  by [Pages](https://github.com/platberlitz/neconyan-docs/actions/runs/45939887952)
  at `efb3d8bc`. [The published release update](https://github.com/platberlitz/neconyan-docs/pull/25)
  passed the strict build, link and browser checks. After [Pages deployed](https://github.com/platberlitz/neconyan-docs/actions/runs/45972132958)
  `a6ac12fa7089c9fb3e9f40780cc13b1ce7f10923`, I checked that [About](https://platberlitz.github.io/neconyan-docs/help/about/)
  and the Mewmory, Agents and Scratchpad guides link to the public 1.6.0
  release and the exact release commit, with no candidate wording left.
- The 1.6.1 staging bump passed all four current version-boundary tests and
  lint for the changed test. The README still links to 1.6.0, the published
  release.

### 20 November 2026: 1.5.7 published, staging starts 1.5.8

I published [Neconyan 1.5.7](https://github.com/platberlitz/Neconyan/releases/tag/v1.5.7)
with annotated tag `v1.5.7` on `a84bfbd9f25799137d652a4cfbb42c3320938e36`.
[PR #773](https://github.com/platberlitz/Neconyan/pull/773) prepared the release;
[PR #775](https://github.com/platberlitz/Neconyan/pull/775) fast-forwarded main
without a new merge commit. The release covers 17 staging PRs, #757 through
#773. The changelog records all 17. I didn't deploy my running instance.

Verification and retained results:

- Readiness [PR checks](https://github.com/platberlitz/Neconyan/actions/runs/44637432453)
  passed at `ff4ad1f2`. The readiness merge `7b5b87d0` has the same tree. The
  changelog bot added only the line recording #773, producing `a84bfbd9`.
  Exact-commit [promotion checks](https://github.com/platberlitz/Neconyan/actions/runs/44643208169)
  and [Windows checks](https://github.com/platberlitz/Neconyan/actions/runs/44643208285)
  passed. I applied the 42 label renames after main advanced and confirmed the
  repository matches the catalogue.
- Local checks at `600c4a26`: 689 Jest suites (10,225 passed, 3 existing skips),
  4,424 Node tests and 140 dedicated Mewmory checks passed. Root lint, frontend
  budgets, frontend build and the README mirror passed. Test lint found one
  staging quote-style error in the launcher pin expectation; its 21 unit cases
  and full test lint passed after `6f8e7b1c`, with existing warnings. The storage
  fix passed 130 lock and recovery cases, 488 affected Node cases and 78 affected
  Jest cases. The dedicated Mewmory browser checks covered all 25 cases: main 3,
  trackers 1, hiding 4 and settings switches 17.
- The [full browser run](https://github.com/platberlitz/Neconyan/actions/runs/44625648871)
  at `da76c549` reported 3,009 first-attempt passes, 42 existing skips, two retry
  passes and two failures. I kept unaffected cases and matched the corrected
  cases by file, title and commit. The [200 storage checks](https://github.com/platberlitz/Neconyan/actions/runs/44633336505)
  at `49877432` and [20 Notebook recovery checks](https://github.com/platberlitz/Neconyan/actions/runs/44637425074)
  at `ff4ad1f2` passed first time. The only two files changed after the storage
  run were the Mewmory and Notebook tests. Across the retained full run and four
  focused runs there were 3,021 first-attempt passes and 42 existing skips, with
  no unresolved cases or cases where I relied on a passing retry.
  - The phone ZIP restart test passed on retry but its first attempt returned
    `ELOCKED` after restarting the server. Killing the process just after it
    opened the lock owner record reproduced the failure locally. The fix writes
    that record to a separate file and renames it once complete, so the next
    process can't read a half-written owner. The regression now recovers
    immediately and the rules for existing live locks are unchanged.
  - The desktop Notes writing test passed on retry. The fixture sent a create
    request before the first notebook was selected. It now waits for the actual
    'New note' button, which is when the app permits the action.
  - The Favourites phone gesture failed twice because the first touch hit a
    notification covering the rail. The test now checks the real touch point
    reaches the rail before sending the gesture. The same scroll assertion
    failed in 1.5.5, but that run didn't record the touch target. See [#774](https://github.com/platberlitz/Neconyan/issues/774)
    and the [focused run](https://github.com/platberlitz/Neconyan/actions/runs/44632466207)
    at `08513996`, where all ten Favourites and Notes writing cases passed first
    time.
  - The desktop Notebook draft recovery test ran five independent choices in one
    test. In both attempts the first four choices behaved correctly and the
    deadline arrived during the fifth reload. The settings interception also
    disabled the browser cache: a disposable desktop probe transferred about
    2.31 MB of scripts on each intercepted reload and no script bodies after an
    ordinary reload had warmed the cache. Each choice now has its own fixture
    and keeps the real reload and all assertions at both widths.
  - The local Mewmory phone check tried to measure a select replaced during a
    settings redraw. Looking up and measuring the live controls in one browser
    call fixed the race without changing tap-size or save assertions.
- Assistant help revision 128 passed source, budget and retrieval checks for
  all nine assistants. The [focused browser run](https://github.com/platberlitz/Neconyan/actions/runs/44626749393)
  at `600c4a26` passed all eleven phone and desktop cases first time.
- The [handbook candidate](https://github.com/platberlitz/neconyan-docs/pull/19)
  passed strict build, link and browser checks. I checked the changed pages
  after [Pages published](https://github.com/platberlitz/neconyan-docs/actions/runs/44630521259)
  `89ccca9b`; the four images on the live site match the copies in the README.
- [The published handbook update](https://github.com/platberlitz/neconyan-docs/pull/20)
  passed the same checks. After [Pages deployed](https://github.com/platberlitz/neconyan-docs/actions/runs/44649250652)
  `3ae5d18dc0fae25248d46c72f798c15614763010`, I checked the five changed pages
  and all four screenshots again. [About](https://platberlitz.github.io/neconyan-docs/help/about/)
  links to the public 1.5.7 release and the exact release commit.
- The [Android workflow](https://github.com/platberlitz/Neconyan/actions/runs/44644503908)
  passed the signed ARM64 and x86_64 builds, WebView fixture and native startup
  and lifecycle checks on API 30, 33 and 35 emulators. The optional comparison
  against the previous release was skipped as intended.
- The [iPhone workflow](https://github.com/platberlitz/Neconyan/actions/runs/44644503754)
  passed storage and path checks, a real 13 GiB ZIP import, the packaged device
  IPA check and startup and relaunch in the iPhone simulator. Both workflows
  were dispatched on main at `a84bfbd9`; neither used a physical phone.
- I checked all 12 assets and ten checksum entries before uploading. Both APKs
  had the official signing certificate and passed 16 KiB native alignment.
  Both APKs and the unsigned IPA matched their recorded provenance. All 6,141
  source ZIP entries matched the release tree. I downloaded all 12 files again
  and verified they were byte-identical and matched GitHub's SHA-256 digests.
  The verifier confirmed the annotated tag and latest public release.
- The 1.5.8 staging bump passed all four current version-boundary tests, lint
  for the changed test and the README mirror check. The README still links to
  1.5.7, the published release.

### 19 November 2026: 1.5.6 published, staging starts 1.5.7

I published [Neconyan 1.5.6](https://github.com/platberlitz/Neconyan/releases/tag/v1.5.6)
with annotated tag `v1.5.6` on `d3f33f5d3e940d8eb167b1517559f785d927d00d`.
PR #755 prepared the release; PR #756 promoted staging to main by
fast-forward, without a merge commit. The release holds 62 merged PRs, #693 to
#755 (#753 is the issue #754 fixed). The changelog bot missed none of them.
PixAI in Quick Image Gen, the Regenerate collapse, running Companions
alongside rerun Agents and the Windows data folder lease fix (#754) were added
during release preparation at my request. The running personal instance was
not deployed as part of this release.

Verification and retained results:

- Local checks at the readiness head `37aa0342`: 689 Jest suites (10,205
  passed, 3 skipped), 4,389 Node tests and 140 Mewmory checks passed, with
  root and test lint, frontend budgets, `npm run build:frontend` and the
  README mirror check. The release commit differs from that head only by the
  #755 merge and the changelog bot's line for it.
- Readiness PR #755 checks passed at `37aa0342`; exact-head promotion checks
  `44469224787` (unit, server, frontend, lint) and `44469224724` (Windows)
  passed on the release commit.
- Browser coverage for the candidate: full run `44453109849` at `40adc4c0`
  passed 19 of 20 groups; group 15 failed only on the Lorebook disclosure
  test, corrected in `2202b6a4` and passed in `44458877539`. Groups 1, 8, 12,
  13, 14, 17 and 20, which hold the Mewmory and assistant help tests, passed
  again in `44464723960` at `37aa0342` after the Mewmory correction fix. Later
  commits touch only the changelog. Existing skips remain. The Mewmory browser
  checks, which skip in release groups, passed locally at `37aa0342`: all 25
  (main 3, trackers 1, hiding 4, settings switches 17).
- No unchanged retry was used for the final results. The duplicate full runs
  queued by PR #756 (`44469224808`) and the main push (`44470219689`) were
  cancelled, as the runs above cover the candidate.
- Earlier full runs `44284881645`, `44316170782`, `44338056965`,
  `44431637804` and `44443183884` exposed these application defects, each
  reproduced before fixing: reopening a chat re-ran its after-reply Agents
  when the Agent list loaded in another order (duplicate paid calls); Agents
  still starting when a message was sent rewrote a blocked impersonation draft
  or an older reply; the default-on Memory Shard Companion showed the floating
  Companion button over card buttons on 375 pixel phones; new accounts saw an
  'Agents updated' notice about Pawthfinder's tools; dragging a sidebar tool
  up on Android Chrome landed it one row low; PR #752 left the Windows Aero
  right-hand drawer titles at 4.1:1 contrast with pale accents; the first
  Notebooks open after an install waited about 4 s for the note editor bundle;
  a later activity write replaced the advice to copy unsaved crash reports;
  and a server-written reply in a new account's first seconds lost its Agents
  because the one-time setup saves changed its bound settings. The local
  Mewmory browser checks found that correcting a memory dropped the memories
  built on it (a character's current view) from recall until a whole-chat
  re-read.
- Test and CI corrections: the shared release account was left half-way
  through installing the bundled assistants, the Kittyless test's save mock
  let a pending save reach that account, and durable-fixture tests now wait for
  the Agents' first start and Dialogue Colors' first save. Stale expectations
  were updated for changes merged since 1.5.5 (Gallery rail tool, Simple Mode
  tour, Auto reasoning effort, feedback tone, Note tools on phones, PR #752's
  colour serialisation, Memory Shard on new accounts, Mewmory tracker notes in
  the message text). The frontend asset cap rose from 1,000 to 1,025 because
  1.5.6 loads 1,001 files against 997 in 1.5.5. The Lorebook disclosure test
  now scrolls and measures until the editor holds still, and the Scratchpad
  setup test waits for its choice to save before reloading. EC2 runners now
  use Ubuntu's main mirror, after three runs lost groups to 20-minute browser
  installs. No assertion was weakened and no skip was added.
- Not fixed: runs at `3bce0d9c` and `9242594b` twice showed a message's
  extra actions menu closed right after the test opened it
  (`in-chat-agents-tracker-repair`, `notebooks-recovery`); it never
  reproduced locally and passed in the later runs, so the cause is unknown.
  'Execution context was destroyed' hit three different tests once each. The
  new tour's meeting card is not yet translated into Italian.
- Assistant knowledge revision 121 adds eleven topics, corrects the Mewmory
  recall answers and adds 39 retrieval cases. It passed source, budget and
  retrieval checks, and the assistant browser checks passed on phone and
  desktop.
- Android run `44470285433` built the signed downloads and passed the WebView
  fixture and the Android 11, 13 and 15 lifecycle and native checks. These are
  emulator results, not physical-phone tests.
- iPhone run `44470289140` passed the storage and path checks, the 13 GiB
  import, the unsigned device IPA and simulator startup and recovery. These
  are simulator results, not a physical-iPhone test.
- I checked all twelve files: the eight Android and two iPhone manifest
  entries, both APK signatures (the same certificate as 1.5.5), 16 KiB ELF
  alignment of all six native libraries, both verifiers against the supplied
  provenance, and 6,124 source ZIP files against `git archive` of the release
  commit. The re-downloaded published files matched byte for byte and matched
  GitHub's SHA-256 digests; the release is public and marked latest.
- The handbook took `f0ce71f` (the 1.5.6 candidate, Pages run `44288908909`)
  and, after publication, `7cfd565` (published wording and the release commit,
  Pages run `44474813735`). I checked the changed pages on the live site.
- The README on main and staging names 1.5.6 and links its release page; the
  mirror check passes. Main stays at the release commit. Staging starts 1.5.7
  in `2168e797`; its 4 boundary tests and lint passed.

### 15 November 2026: 1.5.5 published, staging starts 1.5.6

I published [Neconyan 1.5.5](https://github.com/platberlitz/Neconyan/releases/tag/v1.5.5)
with annotated tag `v1.5.5` on `680a05f16fa08d5f8dc7b49ca0caa1682d27a33a`.
PR #691 prepared the release; PR #692 promoted staging to main by fast-forward,
without a merge commit. The release holds 99 merged PRs, #593 to #691. The
changelog bot had missed #594, #595 and #622, which I added by hand. The
running personal instance was not deployed as part of this release.

Verification and retained results:

- Local checks at `52af1a29`, the readiness head, passed 678 Jest suites and
  9,917 tests, with three existing skips; all 4,262 Node tests; and 129
  Mewmory checks. Root lint, test lint, frontend budgets, the production build
  and README mirror passed. Existing test lint warnings remain. The release
  commit differs from that head only by the merge and one changelog line.
- Readiness PR checks `43725888758` and exact-head promotion checks
  `43726854274` passed without retries.
- Browser run `43726784853` at the release commit supplies all 20 groups:
  2,804 passes and 38 existing skips. Nothing is reused from earlier commits,
  because PR #691 changed a stylesheet and the cache version on every page.
  The two skips beyond the 36 in 1.5.4 are new Mewmory settings checks, which
  need a disposable Mewmory server. All 25 Mewmory browser checks passed
  locally at `52af1a29`, with a fresh disposable server for each file.
- Groups 4 and 18 passed on unchanged retry in attempt 2. Attempt 1 failed
  three checks: the missing Ollama model preflight never answered in 20
  seconds, a chat read was reset mid-request, and a synthetic touch drag did
  not scroll the phone Favourites rail. The preflight check passed ten local
  repeats. None of the three touches code changed since they last passed, and
  their causes remain unknown.
- Earlier full run `43715101359` at `ee62367e` passed 16 groups and exposed
  two application defects, both reproduced before fixing. The buttons above
  the Agents list ignored presses until start-up had finished, which failed
  about 3 runs in 22; they now stay disabled until their handlers are
  attached, and 24 repeats passed. PR #689's one-row Conversation header left
  66 pixels for the name at 320 pixels wide; under 360 pixels the action
  buttons now take their own row.
- Four browser checks were corrected in the same PR. The sleeper check now
  expects the smaller 58 by 46 Conversation cat from PR #689. The helper
  failure check looks only at the Agents warning, because start-up warnings
  can still be showing when the page stays open. The catch-up check no longer
  counts the automatic resubmission that follows a settings save, and the
  preset section check waits for both controls before measuring. The causes
  of the last two are inferred; neither failed locally. No assertion was
  weakened and no skip was added.
- Not fixed: on a brand-new account, Quick Image Gen shows two false warnings
  about three seconds after the first load, because it tries a confirmed
  settings save before settings are ready. Both messages already exist in
  1.5.4. A follow-up todo is recorded.
- Duplicate full runs `43726854359` and `43734438446` were cancelled because
  `43726784853` covered the same commit, not to hide failures.
- Assistant knowledge revision 99 adds 13 topics and 24 retrieval cases. It
  passed source, budget and retrieval checks, and all nine assistant variants
  and phone/desktop routes passed the 11 browser checks at `52af1a29`.
- Android run `43734478209` passed the signed build, WebView fixture and
  Android 11, 13 and 15 emulator checks on the first attempt. The optional
  older-release baseline comparison was not requested. These are emulator
  results, not physical-phone tests.
- iPhone run `43734480815` passed storage and path checks, the 13 GiB import,
  unsigned device IPA build and simulator startup and recovery checks on the
  first attempt. These are simulator results, not physical-iPhone tests.
- All twelve matching build files passed independent verification: eight
  Android and two iPhone manifest entries, both APK signatures against the
  same certificate as 1.5.4, native 16 KiB alignment, and the independent
  Android and iPhone verifiers, whose output matched the supplied provenance.
  All 6,056 source ZIP files matched `git archive` of the release commit.
  The twelve published files were downloaded again; their bytes match the
  verified build files and their SHA-256 digests match GitHub's records. The
  release is public and marked latest.
- The handbook was reworded for plainer reading and updated for 1.5.5 in
  `0682515`, published by Pages run `43728419263` and checked live at phone
  and desktop widths. After publication, `7b32313` marked 1.5.5 as published
  and Pages run `43737678138` put it live.
- The README on main and staging names 1.5.5 and links its release page; the
  mirror check passes. Main stays at the release commit. Staging starts 1.5.6
  in `0821b064`; its four boundary tests and lint passed.

### 11 November 2026: 1.5.4 published, staging starts 1.5.5

I published [Neconyan 1.5.4](https://github.com/platberlitz/Neconyan/releases/tag/v1.5.4)
with annotated tag `v1.5.4` on `e1f05ec67fc61676178ae8a60b366cf85fbfa577`.
PR #588 prepared the release; PR #589 promoted staging to main by fast-forward,
without a merge commit. The final candidate includes PRs #590, #591 and #592.
The running personal instance was not deployed as part of this release.

Verification and retained results:

- Final local checks at the release commit passed 657 Jest suites and 9,633
  tests, with three existing skips; 136 focused image, locale and assistant
  Node checks; and 114 Mewmory checks. Root lint, test lint, frontend budgets,
  the production build and README mirror passed. Existing test lint warnings
  remain. The full local Node suite earlier passed all 4,037 tests at `19874db1`.
- Exact-head PR checks `42825563764` passed without retries. Its server suite
  passed 4,036 tests with one existing skip: the small-Java-thread Android JNI
  check had no Node development headers on that runner. Its unit run matched
  the final local counts. Required native checks ran separately on all three
  Android emulators. Windows checks `42825563618`, README sync `42825563729`
  and metadata `42825563604` also passed at the release commit.
- Browser coverage accounts for all 20 groups: 2,628 passes and 36 existing
  skips. Run `42811135583` at `5eac597b` supplies groups 1, 4, 5, 7, 8, 9, 10,
  12, 14, 16, 17, 18, 19 and 20. Unchanged retry `42824361595` at `5eac597b`
  supplies group 3. Run `42825687406` at the release commit supplies groups
  2, 6, 11, 13 and 15. The intervening changes were PR #592's messages and
  translations, the isolated opaque-card setup correction and release copy;
  the five selected groups cover the affected swipe, reasoning and locale
  paths. The group plan and test counts did not change.
- Earlier browser runs `42763361752`, `42773515838` and `42788626664` exposed
  two application defects: a desktop resize handler moved the reader when
  reply controls closed, and a slow phone drawer close could leave its saved
  bounds behind. Both were reproduced before fixing them. The group reading
  regression keeps its original four-pixel limit and also checks the visible
  paragraph; the slow-close regression fails without its callback bounds sync.
- Corrected browser fixtures now expect all five Settings categories, wait for
  the actual saved quote colour and completed assistant loading, keep synthetic
  scrolling active throughout its observation window, clear their own accent
  toasts before pressing the blocked link, read group games from the opened
  character's thread and explicitly select opaque surfaces for the opaque-card
  check. No assertion was weakened and no skip was added. Opaque group 15
  also passed separately in `42824570103` before its final-head verification.
- Unexpected Roleplay and Expressions navigations passed on unchanged retry
  `42824361595`; their cause remains unknown after 12 instrumented Roleplay
  and six Expressions checks passed locally without an application reload.
  Earlier drawer/startup timing failures and the strict Showdown parser timing
  check also passed unchanged retries where recorded. The security log-write
  race passed an unchanged targeted retry in readiness run `42760538640`.
  Duplicate full runs `42825563622` and `42833328084` were cancelled because
  the retained and focused results covered the candidate, not to hide failures.
- Assistant knowledge revision 70 passed source, budget and retrieval checks.
  All nine assistant variants and phone/desktop routes passed the 11 browser
  checks at `19874db1`; the final candidate passed the affected source checks
  again. The 24 README and handbook captures were retaken at `999b46b3` on
  10 November with the default Calico accent and synthetic data. The real
  Proofreader workflow used a fixed intercepted response; edit, Undo and Redo
  passed at both widths. This was not a live model demonstration.
- Android run `42833350719` passed the signed build, WebView fixture and
  Android 11, 13 and 15 emulator checks. Every emulator log confirms the
  1,600-message prompt/token path, streaming regeneration, stack and WebAssembly
  guards and text segmentation. The optional older-release baseline comparison
  was not requested. These are emulator results, not physical-phone tests.
- iPhone run `42833350778`, attempt 2, passed storage and path checks, the real
  13 GiB import, unsigned device IPA build and simulator startup, relaunch and
  all explicit recovery scenarios. Attempt 1 hit Node's `open ENOTTY` while
  creating its error-output stream before the final injected navigation case.
  Separate diagnostic run `42840515083` at `20990834` passed all five launches
  with correct log descriptors and did not reproduce the fault. The original
  release job then passed unchanged; the cause remains unknown, no speculative
  production fix was shipped and the diagnostic IPA was excluded. These are
  simulator results, not physical-iPhone tests.
- All twelve matching build files passed independent verification: eight
  Android and two iPhone manifest entries, both official APK signatures,
  package versions, native 16 KiB load alignment, stored ZIP alignment,
  embedded commit/version/frontend files and supplied provenance. Compressed
  Android libraries are explicitly extracted at installation; their ELF
  alignment was checked independently. All 5,944 source files and permissions
  matched `git archive` of the release commit, including archive line endings.
- All twelve public downloads were downloaded again and compared byte for
  byte with the verified build files, including their sizes and GitHub SHA-256
  digests. The annotated tag resolves to the exact release commit; the release
  is public and marked latest. No diagnostic artifact was published.
- Handbook commit `4452af628a20040ce815c6b693636341c9639cd5` marks 1.5.4 as
  published while keeping the actual screenshot source and historical snapshots.
  Strict build, link/asset/macro checks and phone/desktop browser checks passed.
  Pages run `42865685632` passed; seven live pages passed at both widths and all
  24 live screenshot hashes match the checked files. The previous candidate
  publication was `d581d04`, Pages `42811380115`.
- Staging starts 1.5.5 in `87148537`; package metadata and all three version
  expectations agree. All four project-boundary tests, touched-test lint and
  the README mirror check passed. Main retains the published 1.5.4 commit;
  both branches' README links name the published release. No README mirror
  commit was needed on main.

### 10 November 2026: 1.5.3 published, staging starts 1.5.4

I published [Neconyan 1.5.3](https://github.com/platberlitz/Neconyan/releases/tag/v1.5.3)
with annotated tag `v1.5.3` on `39d78676ec96c6e4a1cdc24d922177abf12a9733`.
PR #580 promoted staging to main by fast-forward, without a merge commit.
The release includes the refreshed README, thanks to El Topo, thinner Catline
icons, corrected background controls and the actual passages picked by Mewmory.
The running personal instance was not deployed as part of this release.

Verification and retained results:

- The final full local Jest run passed 653 suites and 9,564 tests, with three
  existing skips. The full Node suite passed 4,000 tests; Mewmory passed 114.
  Root lint, test lint, frontend budgets and the production build passed.
  Test lint retains its existing warnings. Blocking CSS was 1,022.4 KiB.
- Assistant knowledge revision 69 passed 18 source, budget and retrieval
  checks and 11 browser checks covering all nine assistants on phone and
  desktop. Mewmory's actual recalled text and the fixed-response Proofreader
  edit, undo and redo were checked in the browser. The demonstration is
  labelled as a staged response, not a live model conversation.
- Browser run `42646769385` at `e15eef23` supplied 18 passing groups.
  Run `42657662352` at the release commit supplied groups 5 and 14. Together
  they cover all 20 groups: 2,572 passes and 36 existing skips. Between these
  commits, only the final README images and the cloud test fixture changed.
  The gallery passed unchanged on retry; the cloud fixture was corrected to
  select a transparent canvas and an opaque background image before checking
  the cloud pixels. No assertion was weakened and no skip was added.
- Earlier runs `42611950737` and `42626975623` led to shared startup download
  reductions, the SVG fragment export fix and corrected browser fixtures.
  Settings replay, completed-reply waiting, popup animation completion and
  hashed-asset lookups were fixed. The Windows caption matrix was split into
  smaller independent cases without removing coverage. Earlier settings and
  group-game persistence failures passed unchanged in the final full run;
  no separate application fix is claimed for those retries. An attempted
  single-job retry of the first matrix reran all its groups; later validation
  used explicit group selection. Duplicate runs `42657678407` and
  `42664584381` were cancelled because retained results covered the candidate.
- Exact-head PR checks `42657678208`, Windows checks `42657678378`, README
  sync `42657678813` and metadata `42657798165` passed. Main README sync
  `42664584552` passed without introducing another commit.
- Android run `42664576462` passed the signed build, WebView fixture and
  Android 11, 13 and 15 emulator checks. The optional older-release baseline
  probe was not requested. iPhone run `42664581125`, attempt 2, passed storage
  and startup checks, the real 13 GiB import, unsigned device IPA build and
  simulator startup/relaunch. Attempt 1 never acquired a hosted runner; the
  unchanged job was retried. These are emulator and simulator results, not
  physical-phone tests.
- All twelve build assets were independently checked: eight Android and two
  iPhone manifest entries, both official APK signatures, ZIP and native 16 KiB
  alignment, embedded version/commit/frontend contents and supplied provenance.
  Every source ZIP file matched `git archive` of the release commit, including
  archive line-ending conversions. Both platform builds match that exact commit.
  All twelve public downloads were then downloaded again, compared byte for
  byte with the verified build files and checked against GitHub's SHA-256
  digests. The public release is marked latest. Interrupted transfers were
  resumed in verified HTTP ranges; they did not require rebuilding any asset.
- Handbook commit `f60c44e` was published by Pages run `42647812372`.
  Strict build, site checks and the full phone/desktop browser check passed.
  All 22 public default-accent screenshots matched the source files byte for
  byte; seven updated guides passed live phone and desktop checks. The image
  provenance retains the actual 9 November capture at `e15eef23`.
- Handbook commit `1efd4a72` marks 1.5.3 as published. Pages run
  `42673857811`, attempt 2, passed; the first attempt failed before creating
  a build job, so the unchanged workflow was retried. Strict build, site and
  local browser checks passed again. After publication, all 22 screenshot
  files matched byte for byte and all seven guides passed live phone and
  desktop checks, including the published version and release link.

I started staging version 1.5.4 by updating the package metadata, both root
lockfile entries and the version boundary expectations. All four boundary
tests and their lint check passed. The README continues to name the published
1.5.3 release; its mirror check passed before promotion.

### 8 November 2026: 1.5.2 published, staging starts 1.5.3

Published [Neconyan 1.5.2](https://github.com/platberlitz/Neconyan/releases/tag/v1.5.2)
with annotated tag `v1.5.2` on `5450796acac7f3fd9bbfd3cf09adfa0a97f9148a`.
Main was fast-forwarded from the 1.5.1 release to staging, then to the native
download fix. No personal instance was deployed as part of the release. The
README update `469f0b75` was fast-forwarded to both main and staging; mirror
run `42475082837` passed without adding another commit.

The handbook review, PRs #7 to #10 in `platberlitz/neconyan-docs`, was
published in Pages runs `42432585004`, `42433233113`, `42458935878` and
`42464813858`. PR #11 then marked 1.5.2 as published; its checks and Pages run
`42475379733` passed, and the live About page was verified. Strict build, site
checks and desktop/phone browser checks passed; the changed live pages and
starter download were verified. Its review at `e0ed8b95` retained the actual
screenshot capture provenance. Assistant
knowledge revision 67 passed source, budget and retrieval checks; phone and
desktop runs checked 4,077 questions per viewport across all nine assistants.

Verification and retained scope:

- Browser run `42451067093` at `da5229b2` passed groups 1-12, 14-15 and
  17-20. Groups 13 and 16 had one failure each: a stale Conversation surface
  assertion and Scratchpad theme setup. Both corrected groups passed in
  `42455387289` at `7ce828f5`. The narrow Scratchpad header fix was checked
  in groups 1, 7, 8, 16 and 20 of `42457310867` at `721f5836`. Later changes
  affected assistant knowledge, changelog and native build tooling, not the
  previously covered browser behaviour; the assistant change had its own
  phone and desktop checks. Existing skips remained. Duplicate main browser
  runs `42465081537` and `42472861081` were cancelled after retaining the
  applicable passing coverage, not while needed runs were pending.
- Earlier browser fixture and startup-resource failures were corrected and
  checked in scoped runs `42445529699`, `42442956414` and `42439759975`.
  The Roleplay flicker regression passed Chromium and Linux WebKit checks;
  those were not physical-iPhone tests. No assertion was weakened or skip
  added to make the release pass.
- At `a2f371c0`, the full Jest suite passed 643 suites and 9,438 tests with
  three existing skips; the full Node suite passed 3,964 tests with no skips.
  The separate Mewmory suite passed 113 tests at `8f48ea47`. Root and test
  lint, frontend budgets and the production build passed; the changed native
  tooling and its tests passed matching-head PR checks `42470864762`.
- Android run `42472864072` at the release commit passed signed packaging,
  the WebView fixture and Android 11, 13 and 15 emulator checks. The optional
  older-release comparison wasn't requested. Earlier run `42465089202` at
  `e0ed8b95` failed three attempts while downloading Gradle or ICU; it did not
  reach the emulator jobs. PR #551 added a checksum-preserving download
  fallback and passed Android verification run `42470913064` before the final
  build. This was a corrected download path, not an unchanged passing retry.
- iPhone run `42472864113` at the release commit passed storage checks, the
  real 13 GiB import, unsigned device IPA verification and simulator startup
  and relaunch. Earlier run `42465088908` at `e0ed8b95` passed unchanged on
  its third attempt after two runtime-download failures, but its IPA belongs
  to that older commit. Android and iPhone checks used emulators and a
  simulator, not physical phones.

All twelve release assets were independently verified before publication.
The eight Android and two iPhone listed checksums passed; both APK signatures
match the official certificate SHA-256
`49ed1e770b8a5269a008ed0d4763dd19a499377e35c85eec798c554178c4826c`.
ZIP offsets and all native ELF segments passed the applicable 16 KiB checks.
Android provenance matched the independent verifier; all 5,120 source ZIP
entries matched `git archive` of the release commit. The unsigned IPA's ARM64
device binaries, commit, version, 2,053 frontend assets and embedded
provenance passed independent checks. All twelve published assets were
downloaded again; their bytes and GitHub SHA-256 digests match the verified
files. The release is public and marked latest.

Staging starts 1.5.3 with matching package metadata and boundary expectations.
All four current boundary tests and lint on that test passed.

### 6 November 2026: 1.5.1 published, staging starts 1.5.2

Published [Neconyan 1.5.1](https://github.com/platberlitz/Neconyan/releases/tag/v1.5.1)
with annotated tag `v1.5.1` on `ddd1fb9ce117ddbab49694ae12ee74ec5149f9ea`.
PRs #502, #503, #505, #507, #508, #509 and #510 were merged since 1.5.0.
Main was fast-forwarded from `6507b0b6` to the staging commit without a merge
commit. The README mirror run `42207917639` passed and added no commit.
No personal instance was deployed.

The handbook update was published in `platberlitz/neconyan-docs` commits
`c7b1171` and `ce646a72afe6d8b818ff775199e7a47806361276`; Pages runs
`42202216310` and `42202901694` passed. The live About page names `ddd1fb9c`
and the live Tools page documents 'Reuse the lore when swiping'. Assistant
knowledge revision 63 covers the release.

Verification and retained scope:

- Browser checks were waived by the owner for this release and did not gate
  publication. Staging run `42204091973` at the release commit was still running
  when the release was published. Groups 1, 7, 8, 9, 10, 11, 13, 15 and 16
  passed. Group 12 failed `mobile-field-layout.e2e.js:127` (focus outline offset)
  and `mobile-swipe-rails.e2e.js:17` (120-second timeout). Group 14 failed eight
  sidebar tests in `neconyan-rail-order.e2e.js` and `neconyan-rail-sections.e2e.js`
  (section toggles never became visible or stable). These were not investigated,
  fixed or retried; the sidebar failures may relate to the Quick Actions changes
  in #505. Duplicate main browser run `42207917622` was cancelled.
- Local checks at the release commit with Node 24: Jest 637 suites, 9,342 passed
  and 3 existing skips; Node checks 3,784 passed; Mewmory 113 passed. Root/test
  lint, frontend budgets and the production build passed. No CI unit run exists
  on this commit.
- Android run `42207933900` at the release commit passed signed packaging, the
  WebView fixture and Android 11, 13 and 15 lifecycle/native checks first time.
- iPhone run `42207937803` at the release commit passed storage checks, the real
  13 GiB import, device IPA verification and simulator startup/relaunch first
  time. Native checks used emulators and a simulator, not physical phones.

All twelve release assets were independently verified before publication.
All eight Android and two iPhone listed checksums passed. Both APK signatures
match the official certificate SHA-256
`49ed1e770b8a5269a008ed0d4763dd19a499377e35c85eec798c554178c4826c`.
Native ELF and ZIP alignment passed the 16 KiB checks. Android provenance
matched the independent verifier; all 4,795 source ZIP entries matched `git archive`
of the release commit, including the `CLAUDE.md` symlink. The IPA's ARM64 device
binaries, version, commit, 2,032 frontend assets and embedded provenance passed
independent verification. All twelve published assets were downloaded again;
their bytes matched the verified build files and their SHA-256 digests matched
GitHub's records. The release is public and marked latest.

Staging starts 1.5.2 with matching package metadata and boundary expectations.
All four current boundary tests and lint on that test passed.
The README already names 1.5.1 using the author's wording and latest-release link.

### 6 November 2026: 1.5.0 published, staging starts 1.5.1

Published [Neconyan 1.5.0](https://github.com/platberlitz/Neconyan/releases/tag/v1.5.0)
with annotated tag `v1.5.0` on `6507b0b60c38988b6474f46503de21636fd487c5`.
Readiness PR #500 merged as `6ef6f3ff`; separate fixes #497, #498 and #499
were merged first. Main and staging were promoted together after reconciling
the prior main README commit. The author's staging README was restored exactly
in the release commit. No personal instance was deployed.

The handbook update, `platberlitz/neconyan-docs` PR #6, was published at
`89d79480d732c02805193184fb502152ec0cd875`. Pages run `42111919650` passed;
all eleven changed live pages passed desktop and touch-phone checks without
page errors or horizontal overflow. Assistant knowledge revision 60 covers
all nine variants; source anchors, retrieval and eleven browser checks passed.

Verification and retained scope:

- Browser coverage: 2,398 passes and 36 existing skips across all sixteen groups.
  Run `42125350099` at `cfb43edf` supplies groups 1, 2, 3, 4, 5, 6, 7, 8, 11
  and 13. Unaffected groups 9, 10, 12, 14, 15 and 16 retain their passing
  results from `42060448985` at `b1a488f1`. That earlier run remains failed.
  Later release commits changed only the changelog and README, not application
  behaviour. Duplicate main browser run `42137625123` was cancelled.
- Corrected application defects included the coalesced composer caret update,
  Agent search redraws intercepting clicks, refused lorebook folder selection
  and Sunken Reef ripple bounds. Tests were corrected to await rendered filters,
  settled colour transitions and acknowledged settings saves, restore their
  shell baseline, and verify saved full-size portrait bytes. The real renderer
  crash check passed after its actual group, 8, was moved to Ubuntu 22.04.
  No crash assertion was replaced, no contrast threshold lowered and no skip added.
- Full PR checks `42125222945` at `cfb43edf` passed Jest, server checks, Bun,
  frontend assets, default-data checks and lint. Local Node checks passed
  3,717 tests; Mewmory passed 113. Root/test lint, frontend budgets and the
  production build passed. The production minifier now handles the extension's
  top-level-await module without losing classic-script globals. The one local
  server-status failure involved unavailable SSH authentication during fetch;
  it passed alone and in the full PR checks without changing the test.
- Android run `42138731138` at the release commit passed signed packaging,
  the WebView fixture and Android 11, 13 and 15 lifecycle/native checks.
  Android 15 initially failed while downloading an invalid SDK emulator ZIP,
  before the app ran; the failed job passed unchanged on retry. Passing jobs
  were retained. The optional older-release comparison was not requested.
- iPhone run `42138735028` at the release commit passed storage checks,
  the real 13 GiB import, device IPA verification and simulator startup/relaunch.
  Earlier Android run `42137623962` passed on `3ea5866b`, but its files were
  superseded after restoring the README. The matching older iPhone run
  `42137627426` was cancelled. Native checks used emulators and a simulator,
  not physical phones.

All twelve release assets were independently verified before publication.
All eight Android and two iPhone listed checksums passed. Both APK signatures
match the official certificate SHA-256
`49ed1e770b8a5269a008ed0d4763dd19a499377e35c85eec798c554178c4826c`.
Native ELF and ZIP alignment passed the 16 KiB checks. Android provenance
matched the independent verifier; all 4,788 source ZIP files matched `git archive`
of the release commit. The IPA's ARM64 device binaries, version, commit,
2,031 frontend assets and embedded provenance passed independent verification.
All twelve published assets were downloaded again; their bytes matched the
verified build files and their SHA-256 digests matched GitHub's records. The
release is public and marked latest.

Staging starts 1.5.1 with matching package metadata and boundary expectations.
All four current boundary tests and lint on that test passed. The README mirror
check passed.
The README already names 1.5.0 using the author's wording and latest-release link;
it is preserved on both branches.

### 2 November 2026: 1.4.1 published, staging starts 1.4.2

Published [Neconyan 1.4.1](https://github.com/platberlitz/Neconyan/releases/tag/v1.4.1)
with annotated tag `v1.4.1` on `6f48ccd96a9d2711ba7b75838df109dc73b5d032`.
PR #401 was merged into staging by local fast-forward at `f39b085d`, then main
was fast-forwarded to it. The later iPhone packaging correction `6f48ccd9`
was applied to both branches before the final native builds. No personal
instance was deployed.

The handbook update, `platberlitz/neconyan-docs` PR #4, was merged as
`c15aa94dde9ff401fcab9a6ddbfbb32ef2d8042c`. Pages run `41370366607` passed;
all eight changed live pages passed desktop and touch-phone checks, 16 checks
in total. Assistant knowledge revision 53 covers all nine variants, with
source-anchor, retrieval and desktop/phone checks passing.

Verification and retained scope:

- Browser coverage: 2,229 passes and 34 existing skips across all 16 groups.
  Run `41378730385` at `ed20f9ab` supplies 13 passing groups; corrected groups
  10, 13 and 16 passed in `41389787839` at `f39b085d`. The first run remains
  recorded as failed. Picker focus, live-lock ownership and notebook update
  handling were corrected and verified, rather than retried unchanged.
  No assertions were weakened or skips added.
- Final application PR checks, run `41389780359` at `f39b085d`: 610 Jest
  suites, 8,788 passes and three existing skips; 3,434 Node passes and one
  existing environment skip for unavailable Node development headers;
  109 Mewmory passes. Bun runtime, frontend assets, root/test lint, frontend
  budgets and frontend build passed. The packaging-only correction retains
  those application results and adds seven focused Node checks, six boundary
  checks and lint. Duplicate main browser runs `41396333871` and `41397566927`
  were cancelled because the retained and focused results cover those commits.
- Android run `41397565780` at the release commit passed signed packaging,
  the WebView fixture and Android 11, 13 and 15 lifecycle/native checks.
  The optional older-release comparison was not requested and was skipped.
- iPhone run `41397568697` at the release commit passed storage checks,
  the real 13 GiB ZIP import, device IPA verification and simulator startup
  and relaunch. The first iPhone build, `41396340792`, caught hardcoded
  native versions; both version fields now come from the release package.
  The earlier passing Android run `41396340096` was superseded by a matching
  rebuild. Native runtime checks use emulators/simulators, not physical phones.

All twelve assets were independently verified before publication: eight
Android and two iPhone listed checksums, both APK signatures against the
existing official signing certificate, native 16 KiB alignment, embedded
versions/commits, frontend files and provenance. The source ZIP's 4,588 files
and archive metadata match `git archive` of the release commit. Separate
platform builds have different frontend manifest hashes; each was verified
against its own payload. After publication, all twelve downloads were fetched
again and matched byte for byte, with matching sizes and GitHub SHA-256
digests. The release is public and marked latest.

Next staging version: **1.4.2**. Both root lockfile version entries and the
boundary expectations were updated; all six boundary tests and their lint
passed. Main and the release tag retain 1.4.1. The development root remains
on staging, tracking `origin/staging`.

### 8 October: automatic Termux startup and recovery upgrades

PR #74, branch `codex/fix-termux-file-identity` from staging `d520b8885`, now
covers normal startup as well as the 1.2.1 recovery tools. New native Termux Node
installs probe their actual data filesystem before protected storage opens.
Affected fresh data records a durable zero-birthtime policy in
`_termux-file-identity.json`. The policy survives restarts and later runtimes
which expose native creation times. File workers receive the same policy without
changing global Node options for unrelated child processes.

A normal launch in `~/Neconyan` follows the saved recovery choice in
`~/.neconyan-import-folder` and keeps port 5534. Explicit data-root choices,
custom configured data folders, global mode and other installations retain their
own data; an explicit CLI port wins. Missing or invalid choices stop instead of
opening an empty replacement instance. The server requests the Termux wake lock.
Older unmarked protected data is kept unchanged and gets recovery instructions
if its runtime is affected. Its saved identities are never silently converted.

The 1.2.1 launcher remains available and remembers one folder across repeated
runs. It finds saved imports among the earlier random folders, requires an exact
key when ambiguous, refuses occupied ports or unreadable/missing selections, and
never clears browser requests or removes data folders. Updated backport files
also include `src/termux-file-identity.js` beside the preload and `runtime.js`.
Previously supplied pinned backport commands remain self-contained and valid.

Verified on Node 24: 442 Jest suites (5,763 passed, two skipped), 2,002 server
tests, root/test lint (zero errors), frontend budgets and whitespace. Eight
Chromium cases passed: fresh normal-start imports/restarts and upgrades from the
actual 1.2.1 recovery runtime, plus retained-result reconnection regressions on
current and 1.2.1 code, at desktop and touch-phone sizes. The upgrade cases use
no compatibility preload or explicit data-root override on the updated server.
Targeted checks cover actual notebook workers, later native-birthtime support,
malformed policies, explicit overrides and older-data preservation.

Physical Termux/Fennec remains unverified; the failing timestamps were simulated.
Next action: review/merge the updated PR for 1.2.2 and confirm the reporting phone
can update and use its usual launcher with the same recovery data. The current
behaviour and 1.2.1 backport are documented in `docs/termux-import-recovery.md`.

### 8 October: recover replacement ZIP imports and stale security tokens

Investigated on `codex/fix-replacement-zip-import`, based on staging `910356095`.
The reported upload-key conflict was reproduced in desktop and touch Chromium.
Explicit ZIP selections now verify their bytes, even when picker metadata is
unchanged. A confirmed byte conflict starts a separate retained upload; earlier
uploads remain saved, uncertain attempts keep their key, and accepted imports
keep their original request. Incomplete earlier uploads remain resumable.

ZIP uploads and the shared native-operation transport now refresh a rejected
CSRF token once, preserving the request and checking the account again before
retrying. Production API CSRF rejections return a recognisable, non-cacheable
JSON error; ordinary permission failures are not retried.

Verified with Node 24: all 442 Jest suites (5,744 passed, two skipped), all 1,960
server tests, root lint, frontend budgets and changed-test lint. All 25 account
import Chromium cases passed across two serial runs, including replacement ZIPs,
reselection/reinstall, production CSRF recovery, process death and page closure.
The full test-folder lint command still reports 31 existing errors in ten files
unchanged from staging. Before/after screenshots are in the ignored
`screenshots/{phone,desktop}-replacement-zip-{before,after}.png` files. Their
test archive deliberately contains a damaged card to retain the visible report.

The physical Fold/APK and Fennec remain unverified. The supplied screenshots
were inspected, but the recording could not be played; the cause of the user's
first interrupted attempt is therefore not established. Next action: review
the PR against staging and validate the resulting APK on the reporting device.

## Release preparation: 1.0.0

### 29 October: 1.4.0 published and 1.4.1 started

The earlier blocked-release entry below is historical. I finished the remaining
browser corrections and fast-forwarded main to the settled release commit,
`5f9229c49524019497bd8b3f983dda8ed2cda997`. Application PR #344 and handbook
PR neconyan-docs#2 are merged. Handbook commit `beb35cb7` was published by
run `40865305039`; all fourteen changed pages passed live desktop and touch-phone
checks, with no horizontal overflow or page errors. Historical documentation
snapshots weren't relabelled as current.

Browser evidence combines group 1 from `40865337550` at `95581bc9` with groups
2-16 from `40867699100` at `5275bf93`: 2,096 passed checks, thirteen failures,
32 existing skips and three blocked tour checks. The original failed runs stay
failed. Every failed and blocked case subsequently passed a focused check of its
correction; passing unrelated groups weren't rerun. Nineteen Mewmory cases that
need disposable data also passed separately, using a fresh server for each file.
No new skips or reduced assertions were introduced.

The verified corrections are:

- `5275bf93` pins groups 2-16 to Ubuntu 24.04. Their first attempt failed before
  tests because Playwright didn't support the newly selected Ubuntu 26.04 image.
  Group 1 retains Ubuntu 22.04 and its passing real-crash assertion.
- `a8f026d6` supplies the missing Companion-window dependency in a fixture that
  extracts functions without their imports. All eight reorder checks passed.
- `adf320f3` measures the phone rail's visible clipped boundary. The corrected
  spacing case, compact-phone case and narrow-composer case passed. At 320 pixels,
  Dice and Options are visible and Extensions is one sideways swipe away.
- `f1ce3216` updates Presets and connection-acknowledgement checks for the two
  supported reply formats, and identifies Dice Roller as the eighth built-in
  extension. All six affected shell checks and both connection cases passed.
- `3b3c65de` observes the held Time Machine save's actual conflict response inside
  the page. Its focused check passed with exactly one changed save, the 409
  response, the recovery deadline and unchanged local/server indexes. The old
  competing-save explanation remains inferred, not reproduced.
- `a7430928` removes retired reply-format selections from the accent checks and
  waits for CSS colour transitions before reading Scratchpad contrast. All four
  desktop/phone checks passed. The original transient low-contrast sample wasn't
  reproduced; the timing explanation remains inferred.
- `c3818485` scrolls the stable chat container after the retained reply is visible,
  instead of holding a message element that can be replaced. Desktop and phone
  checks passed with exactly one retained reply. The original redraw timing is
  inferred from the completed job and saved reply, not a captured trace.
- `292093ec` defers disabled speech providers until settings are opened or speech
  is enabled. Review also caught and corrected empty disabled-provider controls
  and immediate narration readiness. The final startup-resource check passed its
  unchanged below-1,000 limit; an exact final count wasn't retained. Enabled
  Roleplay/Conversation narration and the new disabled-settings, voice-list and
  refresh case passed. The new case's setup errors were corrected before passing;
  its final refresh check requires a fresh success event and readiness update.

Retained broad checks comprise 590 unit suites with 8,174 passed tests and three
existing skips, 3,275 server checks plus ten assistant-knowledge checks, and 106
Mewmory checks. All nine assistant variants passed desktop/phone retrieval checks,
with 112 affected unit checks after the help update. After the final speech
change, 172 affected unit tests and 56 speech/server checks passed, followed by
root lint, test lint, frontend budgets and the frontend build. These are scoped
combined results, not a claim that every suite ran again at the final commit.

The main push queued duplicate full browser run `40886809411`; it was cancelled
after the retained and focused coverage was complete. The README mirror run
`40886809319` passed without changing the release commit.

Android run `40886800583` passed the signed build, WebView fixture and Android 11,
13 and 15 lifecycle/native checks. The optional native-baseline comparison job
kept its existing conditional skip. iPhone run `40886806377` passed storage/path
checks, the real 13 GiB import, the packaged device IPA checks, and simulator
startup and relaunch. These results cover emulators and a simulator, not physical
phones. Both builds used the exact release commit above, with no retries.

Independent verification passed all twelve files from those two build artifacts:
eight Android checksum entries and two iPhone checksum entries; both Android APK
signatures against the existing official certificate; ZIP and native 16 KiB
alignment checks; embedded version, commit and frontend contents; and exact
provenance comparisons. All 4,411 source ZIP files matched `git archive` of the
release commit, including paths, contents and file modes. The iPhone verifier
checked 1,941 frontend assets and confirmed the unsigned 1.4.0 device package.
The annotated `v1.4.0` tag points to the exact commit used by both builds.

[Neconyan 1.4.0](https://github.com/platberlitz/Neconyan/releases/tag/v1.4.0)
is public and marked latest. I downloaded all twelve published assets again;
every file matched the verified build byte for byte, and GitHub's SHA-256 digests
and recorded sizes matched too.

Commit `470d6757` starts staging 1.4.1, updating the root package, both root lock
entries and the three package-boundary expectations. All six boundary checks
and the test's lint passed. Main and the release tag stay on the verified 1.4.0
commit. Release preparation didn't deploy to the running personal instance.

### 29 October: 1.4.0 merged, release blocked by browser checks

I fast-forwarded application PR #344 into staging at `95581bc9` and handbook
PR neconyan-docs#2 into its main branch at `beb35cb7`. Handbook publication run
`40865305039` passed, followed by 28 live checks across fourteen changed pages on
desktop and touch-phone viewports. Historical source snapshots stayed historical.
Main in this repository remains on the published 1.3.7 commit, `6e0269d0`.

The retained local checks passed: 590 unit suites with 8,174 passed tests and
three existing skips, 3,275 server checks plus ten final assistant knowledge
checks, 106 Mewmory checks, both lint commands, frontend budgets and the build.
All nine assistant variants passed desktop and phone retrieval checks; 112
affected unit checks passed after the help settled. PR checks `40859992024`
passed at `95581bc9`. Nineteen additional Mewmory browser checks passed with a
fresh disposable server for each file and no skips.

The first release browser run, `40865337550`, passed group 1: 134 tests at
`95581bc9`. The other fifteen groups couldn't install Playwright browsers on
GitHub's newly selected Ubuntu 26.04 image. Commit `5275bf93` pins those groups
to supported Ubuntu 24.04 while retaining group 1's required Ubuntu 22.04.
Run `40867699100` checks only groups 2-16 at that corrected commit. Group 1's
result remains valid because its runner and application code didn't change.

At the 12:24 UTC stop, groups 1, 2, 3, 4 and 9 had passed; groups 5, 6, 7, 8
and 16 had failed; groups 10-15 were still running. The ten completed groups
contained 1,298 passed checks, nine failures, thirty existing skips and three
checks that didn't run. These are partial results, not release approval.

Two test corrections are verified separately from that run. Commit `a8f026d6`
supplies the missing Companion-window dependency in the extracted-function
fixture; its full file passed all eight checks. Commit `adf320f3` measures the
phone rail's visible clipped edge rather than an off-screen child's rectangle.
At 320x568 the real gap is 6 pixels, not the old formula's -40. The corrected
file, compact-phone case and narrow-composer smoke case all passed, with clean
affected-file lint. Dice and Options are visible; Extensions occupies the next
slot in the existing sideways-scroll rail. These are Chromium touch checks with
an iPhone user agent, not physical-iPhone or WebKit verification. Those fixes
cover three of the nine recorded failures; the older CI result stays failed.

Six failures still need diagnosis or repair:

- Group 5: `frontend-performance.e2e.js` recorded 1,001 startup resources
  against a strict limit below 1,000. The retained list includes a second
  loading-cat image entry and both versioned and unversioned TTS entry modules.
  Both duplications pre-date this release. A new shared speech-provider module
  would add a resource of its own, so that proposal alone wouldn't pass. I
  haven't raised the limit, filtered resources or merged an unverified refactor.
- Group 7: the Presets tour in `neconyan-header-tours.e2e.js` exceeded its
  five-minute timeout. The final error came from closing an already-closed
  browser context; that doesn't establish the original cause. Three later
  header-tour checks didn't run.
- Group 8: `neconyan-native-extensions.e2e.js` expected seven built-in entries
  and found eight. Identify the extra entry before changing the expectation.
- Group 16: both desktop and phone Kobold connection-change checks in
  `text-generation-parity.e2e.js` received a non-iterable value where they
  expected the 'Save the active connection' error text.
- Group 16: `time-machine-save-recovery.e2e.js` didn't observe the expected
  conflict response within ten seconds during its held-read case.

Commit `11a59bc9` separately corrects the changelog's Agent request-cost and
Mewmory prompt-omission wording. All follow-up changes through `adf320f3` are
on staging. No application code changed after the retained browser candidate.
The failed-job logs and the 12:24 snapshot are retained in the release workspace;
GitHub's corresponding failure artifacts have a fourteen-day retention period.

I stopped local testing and waiting at the one-hour limit. The already-started
GitHub jobs can finish, but no further runs were dispatched. No 1.4.0 tag, native
build or release was published, and staging stays on 1.4.0. Resume by collecting
the unfinished groups and resolving the recorded failures, retaining valid
passing results. Then follow the matching Android/iPhone builds, twelve-asset
verification, publication and next-version steps. The personal instance wasn't
deployed.

### 21 October: 1.3.7 release, staging starts 1.3.8

I completed the release-readiness review in PR #264 and fast-forwarded staging
and main to `6e0269d038f9ac59b9e736ec9ba3a29305eb1328`. The annotated tag
`v1.3.7` points to that exact commit, with message 'Neconyan 1.3.7'. All fourteen
readiness commits were made locally, with no merge commit or attribution trailer.
The running personal instance wasn't deployed as part of the release.

The review fixed four application problems. The new Thinking label called a
visibility method missing from older Safari; streamed replies now have a
fallback. Completed Conversation reactions no longer compare the whole chat
when the save is already known to have changed. Message-image exports disable
transitions in the export copy and reset the copied avatar's bottom position,
so the measured layout matches the downloaded image and its last lines fit.
Time Machine now recognises its own published snapshot index during a settings
save, adopts only its own fields and retries once with a fresh request. Recovery
has a ten-second limit. Captures keep normal settings saves and replies
responsive, preserve newer local choices and still reject real external changes.
The initial proposal to hold all settings saves for the whole capture was
rejected because it delayed replies and could overwrite local choices.

The changelog includes release highlights and eleven missing merged-PR entries.
Assistant knowledge revision 46 has 271 retrieval cases; source anchors, topic
sizes and retrieval passed across all nine assistants, including phone and
desktop browser checks. The handbook is published from `neconyan-docs` commit
`510775063070cd099d7429d69fe491960be1e02e`, with the reviewed source stamp
`6e0269d0`. Pages run `39535159687` passed. Strict build, site and browser checks
passed, followed by 22 live page/viewport checks covering eleven changed pages
on phone and desktop. Historical snapshot versions were preserved.

The full unit run on the release application code passed 565 suites and 7,781
tests, with three existing skips and one snapshot. The earlier full local server
run passed 2,934 tests at candidate `84bf399d`; the dedicated Mewmory suite passed
102 there, and twelve disposable-provider browser checks passed at `455ad53f`.
No server code changed afterwards. PR Checks run `39533353973` passed the server
suite and every other required job on the exact release commit. Root/test lint,
frontend budgets and the production build passed. Test lint retains 870 warnings
and no errors; the existing character-colours module remains unminified. The
build produced 1,913 assets, of which 1,609 have content-hashed names.

Full browser run `39533367859` passed all sixteen groups at the release commit:
1,975 passed, zero failures and 26 existing skips. No older browser results are
needed for this candidate. The earlier full run `39514627515` at `84bf399d`
finished with 1,957 passes, eleven failures and 26 skips; focused run
`39519902991` at `e2e9303e` had 596 passes, two failures and eight skips. These
remain recorded as failed runs. A fresh full run was required after the shared
settings-save repair. The duplicate main-push run `39539997198` was cancelled
only after the exact-commit full run had passed.

The browser failures were diagnosed before rerunning. Five rail tests mistook
the CI server's port for a live-instance identifier; they now require the
explicit disposable-fixture flag. Two phone suites now enable iOS-only CSS in
its original stylesheet position instead of appending it out of order.
Scratchpad waits for round-table controls before switching assistants.
Page-intro coverage is split by theme, retaining every assertion and the same
time limit. Ten traced diagnostic repetitions passed but took 113-115 seconds
against the 120-second limit; the original CI timeout's exact cause was not
established. All six split cases then passed locally and in CI. Tide cropping
and the Time Machine same-page conflict were both reproduced before repair.
No failing assertion was weakened and no new skip was added.

Additional checks passed: 131 focused Time Machine unit tests, eight controlled
recovery/conflict browser scenarios, three permanent browser regressions, the
three original audit checks and ten consecutive desktop audit repetitions.
Twenty focused image-export cases passed, including Linux WebKit; a deliberately
incomplete export fix failed the new image-boundary assertion. Five rail and
nine phone/history/Scratchpad checks passed. The Safari fix passed five unit and
three browser checks; the save-comparison change passed 27 focused checks. Real
map panels were checked at both viewport sizes and in both palettes. Forty-three
additional Bun storage, card-parser and process-death checks passed using an
outside-repository replacement for Bun's missing Node test mock API, without
changing application code or assertions.

Local setup corrections are distinct from unchanged retries: missing Chromium
and Firefox downloads were installed, two controlled-probe absent-index
comparisons were made null-safe, and the permanent direct-recovery test's drawer
initialisation was moved before its revision checkpoint. The original logs were
retained. All final browser CI groups passed on corrected code/tests without a
failed-job retry. Linux WebKit and touch-browser checks infer iPhone behaviour;
they aren't physical-phone verification. Twelve Mewmory checks covered their
disposable-provider cases locally; the 26 CI skips remain visible.

Android run `39540016640` passed without retries on the exact release commit:
signed build, WebView fixture and Android 11, 13 and 15 lifecycle/native checks.
These are emulator results. The optional historical native comparison wasn't
requested and remains skipped.

All nine build files passed independent verification: eight listed checksums,
both APK signatures against the existing official signing identity, all six
native libraries' 16 KiB alignment, embedded commit/frontend files and matching
provenance. Both APKs contain version `1.3.7`, code `1030700`, minimum API 30 and
target API 36. Every one of the 4,258 source ZIP files matches `git archive` of
the release commit, including configured line endings. The APKs intentionally
compress native libraries and extract them on installation; the first outside
verifier wrongly required uncompressed entries. It was corrected to check the
embedded extraction flag, ZIP alignment and each extracted library's load
alignment. No build or application change was needed.

The release is public, stable and latest at
https://github.com/platberlitz/Neconyan/releases/tag/v1.3.7. All nine public files
were downloaded again, matched the verified build files byte for byte and
matched GitHub's SHA-256 digests. Main and the tag retain the verified release.
Staging starts `1.3.8`, with the root package version, both root lockfile entries
and boundary expectations updated together. All six boundary tests and focused
lint passed on Node 24.

### 19 October: 1.3.6 release, staging starts 1.3.7

I audited PRs #210-232 against the assistant help, the handbook and the browser
suite before promoting main. The biggest change is browser-first replies:
ordinary Roleplay replies now build their prompts in the browser, so Macro
Enhanced macros work in them, while Conversation replies, selected Notebook
context, protected Guided corrections, Deep Swipe replacements and background
requests still build on the server. In-app Macro Enhanced help, the tool tour
and the assistant help still said Roleplay prompts refuse browser macros; they
were corrected, and a real browser probe confirmed that an ordinary reply sent
the expanded macro text to the provider.

The audit found and fixed two application defects. Editing or hiding a message
with automatic translation off asked the translation extension to clear a saved
translation that didn't exist, which saved and reloaded the chat a second time
and sent a server translation operation; Mewmory's new automatic hiding made it
happen after replies. Clearing now only runs when a saved translation exists.
An opened **Swipes** list in Scratchpad **Context** snapped shut whenever Context
redrew in the background; its open state is now remembered per message. Both
fixes have browser tests that fail on the old code and pass on the new.

Startup had grown to 1,004 files against the unchanged 1,000-file budget, mostly
from the rebuilt Macro Enhanced page. That page now loads when it's first shown,
bringing the measured cold start to 982 files (1.3.5 measured 980). Three
browser tests were corrected for the new reply routing: the server-boundary
macro check now sends through the server workflow, the slash-command test
restores the macro engine it switches off, and the eleven-Companion preview
wait matches the existing 15-second wait in the same file. The preview delay
measured 3.9-4.3 s against 4.1-4.5 s on 1.3.5, so it isn't a regression. The
changelog bot had missed PRs #210 and #212-217; they were added by hand.

The release commit is `b1e5d7a230e37ccc0f03b2037e514e722c5385d1`. Main was
fast-forwarded to that exact staging commit through PR #233, without a merge
commit. The running personal instance wasn't deployed as part of this release.

The official handbook is published from `neconyan-docs` commit `9fbb4c8`,
through Pages run `39208990014`. It covers Scratchpad web search, **Rerun
agents**, Mewmory autosave, the Macro Enhanced page, the Regexes **Draft rule**
card and update reloads, and rewrites every passage that said Roleplay prompts
are built on the server. Strict build, 53-page site checks and the phone and
desktop browser checks passed; nine changed live pages were checked for their
new text. Assistant knowledge revision 44 passed source anchors, topic budgets
and retrieval across all nine assistants, then both phone and desktop browser
checks.

The root and test dependencies were installed afresh from their exact lockfiles:
905 root and 365 test packages. At `b1e5d7a2` the unit run passed 555 suites and
7,610 tests with three existing Windows-only skips, and the server run passed
2,886 tests. The explicit Mewmory script passed 100 tests at `56228549`; later
commits only changed Scratchpad and changelog lines. Root/test lint, frontend
budgets and the production build passed. Test lint retains 860 warnings and no
errors. The character-colours module remains unminified because of its
top-level await.

All 16 browser groups have passing coverage: 1,925 passing tests and 26 existing
skips. Passing groups were retained by exact commit and scope:

- Run `39219259861` at `e18912a2`: groups 1-8, 10-13 and 16.
- Run `39229117842` at the release commit: groups 9, 14 and 15, every group with
  a Scratchpad test, after the Swipes fix. Group test lists were compared and
  are identical between the two commits.

The first full run `39201504627` at `2ef0fd4d` found the startup budget and the
three outdated tests. PR #231 then added a browser test file, which changes how
Playwright splits tests across groups, so the second full run `39208733122` at
`104f489a` was needed; it surfaced the translation double save through the
Mewmory hiding test run locally. Two failures were judged intermittent rather
than corrected: a phone parallel-reply race in the server Agents suite (6/6
local passes) and the phone Notes hand-off (10/10 local passes). Neither was
retried on its own; the later full run covered both groups. The translation fix
and PR #232 changed group membership again, so `39219259861` reran all 16. No
assertion was weakened or skip added. The duplicate PR and main browser runs
`39236594651` and `39237624693` were cancelled after the retained coverage had
been verified. Pull Request Checks run `39236594488` passed all six jobs. The
Miso merge check failed because main didn't yet contain `.github/miso`; it
resolves now that main has the files.

The five extra skips since 1.3.5 are new Mewmory browser tests that need their
own disposable server. They were run locally against one, with the fixture
provider: settings switches 7, main 3 and history hiding 2, all passing. Phone
results are browser emulation, not physical-iPhone verification.

Android run `39237709034` passed on the release commit without retries: signed
build, WebView fixture and Android 11, 13 and 15 lifecycle/native checks. The
optional historical native comparison wasn't requested and remains skipped.
These are emulator results, not physical-phone tests.

All nine build files passed independent verification: eight listed checksums,
both APK signatures against the existing official certificate, native 16 KiB
alignment, embedded commit/frontend files and matching provenance. Android
manifest inspection confirmed the existing application ID, version `1.3.6`,
code `1030600`, minimum API 30 and target API 36 in both APKs. Every one of the
4,230 source ZIP files matches `git archive` of the release commit.

The annotated tag `v1.3.6` resolves to the exact verified release commit and has
message 'Neconyan 1.3.6'. The release is public, stable and latest, with all nine
verified assets, at https://github.com/platberlitz/Neconyan/releases/tag/v1.3.6.
All nine published files were downloaded again and matched the verified build
files byte for byte, and their GitHub SHA-256 digests matched.

Staging starts `1.3.7` with the root package version, both root lockfile version
entries and the project-boundary expectations updated together. All six boundary
tests and focused lint passed on Node 24. Main and the published tag retain the
verified `1.3.6` release commit.

### 18 October: 1.3.5 release, staging starts 1.3.6

I audited PRs #200-209 and fixed the release blockers before promoting main.
Finished Roleplay replies now survive failed optional helpers and server restarts,
without repeating the paid main request. The upgrade protects replies retained by
1.3.4.1 before cleanup, saves a verified result once when its chat still matches,
and preserves conflicting or unverifiable copies. Explicit cancellation and
dismissal remain final. The old recovery card isn't restored.

The audit also fixed malformed caption inputs that could hang or stop the server,
updated five dependency versions in both lockfiles, and changed speech startup to
load only the selected provider. A later browser failure exposed a real counter
bug: the final streaming chunk could cancel a delayed recount, leaving the
completed reply's token count stale until Companions finished. The completed
preview is now recounted before helpers start; urgent text publication, final
post-transformation counts and cancellation checks remain intact.

The release commit is `bfad3a15bb179850c45808405d8b624a125fb853`. Main was
fast-forwarded to that exact staging commit after the required checks passed.
The running personal instance wasn't deployed as part of this release.

The official handbook is published from `neconyan-docs` commit
`311f8e0d9b16d4660e7147c4b53e79e9581db6e7`, through Pages run `39040247142`.
Strict build, 53-page site checks, all-page phone checks and desktop browser
checks passed. The earlier guide refresh at `823032a` was also published and
verified. The final three changed live guides passed both 393x852 and 1280x900
checks, eight anchor checks and 54 internal-link targets. Historical snapshots
remain historical. Assistant knowledge revision 39 passed source anchors, full
topic-size checks and retrieval across all nine assistants, then both phone and
desktop browser checks.

The root and test dependencies were installed afresh from their exact lockfiles:
905 root and 364 test package versions matched. The fresh unit run passed 512
suites and failed two timing-sensitive tests in the unchanged jobs-client suite.
That suite passed all 13 tests alone, giving combined coverage of 513 suites and
7,100 passing tests, with three existing Windows-only skips. This was an unchanged
timing retry, not a test correction. The full server run passed 2,781 tests before
the final migration refinements; those refinements passed focused migration,
jobs, workflow, endpoint and optional-helper checks. The final counter correction
passed another 128 focused server tests. The explicit Mewmory script passed 96
tests. Root/test lint, frontend budgets and the production build passed. Test lint
retains 841 warnings and no errors. The unchanged character-colours module remains
unminified because the minification step doesn't accept its top-level await.

All 16 browser groups have passing coverage: 1,840 passing tests and 21 existing
skips. Passing groups were retained by exact commit and scope:

- Run `39037860334` at `b43571c9`: groups 1-6, 8-10, 12 and 13.
- Run `39041460339` at `dd278d86`: corrected server-status and translation
  fixtures, groups 7 and 11.
- Run `39043006140` at the release commit: affected Roleplay groups 14-16,
  including the completed-preview counter fix. Group 16 had also passed in
  `39040171048` at `059dad82` after correcting the speech fixture.

The browser failures were resolved with corrections, not unchanged retries:
initial Companion fixtures lacked search state; preview measurements ran before
the throttled note had rendered; the speech fixture counted greeting narration;
a background update request could consume the status fixture's intended failure;
and delayed composer auto-focus could close the translation menu before submission.
Startup exceeded its unchanged request budget until lazy speech loading reduced
the measured default from 1,004 requests to 978. The stale completed-preview count
was an application defect, verified before and after while a Companion was held.
No assertion was weakened or skip added. The duplicate main browser run
`39046879145` was cancelled only after the retained coverage had been verified.

Existing browser skips cover three WebKit screenshot cases under Chromium,
eight separately configured Mewmory fixtures, two credential-gated login cases,
two explicit before-screenshot cases and six opt-in Termux environments. Focused
restart checks used real process termination with all browser pages closed and
verified one main request, one optional request and one saved reply across two
restarts. Phone results are browser emulation, not physical-iPhone verification.
The deliberately populated latency fixture passed both execution orders; the
last local observations showed pending cards after 219/239 ms and the first
Companion request after 1,347/1,414 ms. These are individual local measurements,
not general performance guarantees.

The production dependency audit retains 15 affected dependency entries. The
reachable caption-parser path is protected by the tested input guard; the other
findings were reviewed against actual callers. The audit isn't claimed clean,
and incompatible major upgrades weren't forced to remove advisory counts.

Android run `39046878168` passed on the release commit without retries: signed
build, WebView fixture and Android 11, 13 and 15 lifecycle/native checks. The
optional historical native comparison wasn't requested and remains skipped.
These are emulator results, not physical-phone tests.

All nine build files passed independent verification: eight listed checksums,
both APK signatures against the existing official certificate, native 16 KiB
ELF/ZIP alignment, embedded commit/frontend files and matching provenance.
Independent Android manifest inspection confirmed the existing application ID,
version `1.3.5`, code `1030500`, minimum API 30 and target API 36 in both APKs.
Every one of the 4,118 source ZIP files matches `git archive` of the release
commit, including configured line endings.

The annotated tag `v1.3.5` resolves to the exact verified release commit and has
message 'Neconyan 1.3.5'. The release is public, stable and latest, with all nine
verified assets, at https://github.com/platberlitz/Neconyan/releases/tag/v1.3.5.
All nine published files were downloaded again and matched the verified build
files byte for byte. Their GitHub SHA-256 digests also matched, and the complete
signature, checksum, payload, alignment and source comparison passed again.

Staging starts `1.3.6` with the root package version, both root lockfile version
entries and the project-boundary expectations updated together. All six boundary
tests and focused lint passed on Node 24. Main and the published tag retain the
verified `1.3.5` release commit.

### 17 October: 1.3.4.1 reply hotfix, staging returns to 1.3.5

I fixed the server-run Roleplay regression in PR #198. Reopening a running chat
restored its reply preview without restoring the busy controls. A new message
could then change the saved chat while Agents were still working, and the failed
job removed the completed reply from view. Reopening now restores Stop and blocks
Send. Completed Agent additions and sequential rewrites appear while remaining
Agents work. A failed reply keeps a read-only copy with Copy, Download and Dismiss,
including after a server restart, without overwriting chat edits or repeating a
model request. Older completed previews are recovered where their files remain.

PR #198 was merged by fast-forwarding staging to `74a6e1dd`. The explicit merged-PR
changelog entry is commit `0cb201fbc2f87b4d325304bec57a79c4d62c3cfc`, also the
verified release commit promoted to main. The annotated tag `v1.3.4.1` has message
'Neconyan 1.3.4.1'. This hotfix covers regular Node/Bun installations, the source
download and both signed Android downloads. The running personal instance was
not deployed as part of this release.

The handbook is published from `neconyan-docs` commit
`97a37450aad89e0008b4c797b1a1bd984481c3b0`, through successful Pages run
`38928367282`. Its strict build, 53-page link/asset checks and phone/desktop browser
checks passed. The changed Roleplay and About pages were verified again on the
live site at 393x852 and 1280x900. Assistant knowledge is revision 33; source,
retrieval and focused phone/desktop browser checks passed across all nine variants.

All 497 unit suites passed with 6,772 passing tests and three existing skips.
The 2,558 server tests and 96 Mewmory tests passed. The initial local server run
exposed a progress-callback collision with Companion notes, a retention-test setup
error and a new help-query mismatch; the fixes passed 121 focused checks. Full PR
checks then passed in run `38926372668` at `74a6e1dd`. Root/test lint, frontend
budgets and the production build passed; test lint retains 832 warnings and no
errors. The later release commit changes only the merged-PR changelog entry.

All 16 browser groups passed at the exact release commit in run `38927619426`:
1,791 passed and 21 existing skips. Fifteen passing groups were retained. Group 11
had one Bubbles scroll-position failure; its screenshot showed the chat at the
natural message bottom rather than the requested crossing position. The test and
the Bubbles module are unchanged from 1.3.4. The unchanged test passed locally,
then the failed group alone passed all 113 tests on retry. No assertion or skip
was changed. Duplicate main browser run `38941306802` was cancelled only after
the retained run covered the identical commit.

Focused phone/desktop checks passed for reattachment, Stop preserving the main
reply, early Agent progress, independent chat edits, copying/downloading recovery,
actual server restart, dismissal and no additional model calls. All three recovery
buttons passed size and contrast checks across light/dark themes and default,
pale and dark accents. Phone behaviour was emulated in Chromium; physical iPhones
were not tested. Before/after screenshots are attached to PR #198.

Android run `38941330916` passed without retries: signed build, WebView fixture and
Android 11, 13 and 15 lifecycle/native checks. The optional historical native
baseline was not requested and remains skipped. These are emulator results, not
physical-phone tests. All nine built files passed independent verification:
eight checksums, both signatures against the existing official signing identity,
Android version `1.3.4.1` and code `1030401`, native 16 KiB ELF/ZIP alignment,
embedded commit/frontend files and matching provenance. Every one of the 4,068
source ZIP files matches `git archive` of the release commit, including its
configured line endings.

The release is public, stable and latest at
https://github.com/platberlitz/Neconyan/releases/tag/v1.3.4.1. All nine published
files were downloaded again and matched the verified build byte for byte; their
GitHub SHA-256 digests also matched. The tag resolves to the exact build commit.

Staging returns to `1.3.5`: the root package version, both root lockfile entries
and the boundary expectations were updated together. All six boundary tests and
lint for that test passed. Main and the published tag retain the verified hotfix.

### 16 October: 1.3.4 release, staging starts 1.3.5

The release includes PRs #185-195 and #197. PR #197 adds live elapsed timers,
continuous reply bubbles through saved readback, captured Dialogue Colors
instructions and the schedule editor's immediate keyboard focus. I merged it by
fast-forwarding staging to `c04bf449`, then refreshed assistant help and the
changelog in separate commits. PR #196 was promoted by fast-forwarding main to
`02ea7a926b294a12b2acd321cd876a66e22c3990`. The final release commit is
`b472b1e068b55e20552c9652f5816d78fdcec036`, which adds Android test diagnostics and
bounded retries for temporary emulator startup connection failures.

The handbook is published from `neconyan-docs` commits
`e3979fb6502d09bbdd152ca4906efc4e92481dbb` and
`32b49ad26d39d9112cbccac3d39f5d79dd191cca`, through successful Pages runs
`38890780077` and `38902374325`. Strict builds, the 53-page link and asset checks,
and the handbook's phone and desktop browser checks passed. All ten changed
guides were checked again on the live site at 393x852 and 1280x900. Assistant
knowledge is revision 32; its ten source/retrieval checks and both browser checks
covering all nine assistant variants passed after the final refresh.

All 497 unit suites passed at `c04bf449`: 6,770 tests passed and three existing
tests remained skipped. The 2,553 server tests and 96 Mewmory tests passed at
`3be2aeec`; later changes did not change server behaviour. Root and test lint,
frontend budgets and the build passed, with affected checks repeated after the
help refresh. All six final PR check jobs passed at `02ea7a92` in run
`38909867893`. The Android harness follow-up passed eight new Python checks and
the three existing wake-marker checks, including rejection of non-root or
unrelated connection errors and preservation of the original failing assertion.

Browser coverage is 1,788 passed and 21 existing skips across all 16 groups.
Thirteen passing groups are retained from run `38891808553` at `3be2aeec`;
corrected groups 8, 10 and 15 passed in run `38901175219` at `c04bf449`. The
corrections made closed-page fixtures capture the real browser colour macro,
allowed cold browser process startup within the four multi-profile locale
checks, and fixed initial schedule-dialogue focus. Language assertions and their
timeouts were unchanged. Forty-two affected local browser cases passed, plus the
final assistant checks. Earlier readiness repairs addressed the first-run tour
race, a lost theme-restoration save, an outdated Companion harness, font-save
debouncing and resize settling. The preview-state comparison excludes only empty
World Info timer slots added by an unrelated background scan. No new skips were
added. Duplicate full browser runs were cancelled only where retained groups and
focused checks already covered the candidate.

Android run `38910944290` first passed the build, WebView and Android 15 checks,
but Android 13 lost its connection before installation and Android 11 failed its
final wake-release check. Its failure logs were collected after emulator shutdown
and did not establish the wake failure's cause. The test-only follow-up preserves
the 120/20/20-second idle/acquire/release assertions and captures diagnostics while
the emulator is still available. Fresh matching files were built in run
`38913689272` at the final release commit. The build, WebView fixture and Android
11 and 15 lifecycle/native checks passed. Android 11 passed its unchanged wake
assertion; this does not prove the cause of the earlier failure.

Only the unchanged Android 13 job was retried in the final run. Its first attempt
reported a changed process during token counting, although both token requests
succeeded and retained logs and the process list showed the same server process.
The process probe discarded command errors, so a failed probe is plausible but
unproven. The retry passed, including token counting, wake release and the
lifecycle/native checks. The other successful jobs were retained. The optional
historical native baseline was not requested and remains skipped. These are
emulator checks; physical phones were not tested. Phone-sized Linux WebKit checks
also passed for live replies, with iPhone behaviour inferred rather than measured
on a device.

All nine built files passed independent verification: eight listed checksums,
both APK signatures against the existing official identity, native 16 KiB ELF
and ZIP alignment, embedded version/commit/frontend files and matching
provenance. All 4,067 source ZIP files match `git archive` of the exact release
commit byte for byte, including the configured line-ending conversions.

The annotated tag `v1.3.4`, with message 'Neconyan 1.3.4', points to
`b472b1e068b55e20552c9652f5816d78fdcec036`. The release and its nine verified files
are published at https://github.com/platberlitz/Neconyan/releases/tag/v1.3.4.
All nine published files were downloaded again and matched the verified build
byte for byte. Their GitHub SHA-256 digests and sizes matched too. The release
was confirmed public, stable and latest.

Staging starts `1.3.5`: the root package version, both root lockfile entries and
the matching boundary expectations were updated together. All six boundary
tests and lint for that test passed. Main and the published tag retain the
verified `1.3.4` release commit.

### 15 October: 1.3.3 release, staging starts 1.3.4

I refreshed the handbook for the grouped sidebar tools, Dialogue Colors (Narrator
cards, 'Not characters' and 'Clean messages'), Low-memory mode, bounded
Conversation history, Roleplay replies in hidden tabs, card-script widgets and the
Scratchpad prompt review. A second pass covered the Continuity Companion and
Corrector link, the sceptical Director's Commentary, the two new continuity
placeholders, idle Android sleep and finished replies joining the chat in place.
It is published from `neconyan-docs` commits
`2e1f51604f71d84d21024a806810d189c8193ffe`,
`b9127c562d7254e4cb21dbfca0c6eebc7bb0842e` and
`afd4a51a8c1451629978e694d789042aaf6471b2` by Pages runs `38638224264`,
`38639321694` and `38720851042`. Strict build, all 53 page link and asset checks
and phone and desktop browser checks passed each time, and the changed pages were
checked on the live site. The shared assistant reference is now revision 28, with
155 shared retrieval cases. Changelog highlights were added before promotion.

The release was paused mid-way for performance reports from an iPhone 16 and a
Samsung S24 Ultra. Fixes shipped to staging before promotion: finished server
replies join the chat in place instead of redrawing it (the owner confirmed this
on a real iPhone); hidden tabs stop receiving the live preview; the Android app
holds its wake lock only while the server works, plus 30 seconds; background
Mewmory scans skip unchanged chats and yield between stories; start-up skips
settings uploads that match what the server already has; Dialogue Colors measures
readability against a chat message rather than the bare start-up page; phones
load phone-sized avatars at start-up. The live instance's idle server CPU fell
from about 25 seconds per minute to under a tenth of a second.

`main` was fast-forwarded to `7e2006c0d31e373fa4a6d00fc38af655698fba82`.
Neconyan 1.3.3 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.3.3 with annotated tag
`v1.3.3` and nine assets. Signed Android run `38735126597` passed the Android 11,
13 and 15 emulator lifecycle and native checks on this exact commit. Both APK
signatures match the existing official signing identity. Their embedded commit,
version and frontend files were checked with `scripts/verify-android-release.py`,
whose output matches `provenance.json`; the native libraries' 16 KiB ELF alignment
passed, and all eight listed checksums matched. All 4,016 source files match
`git archive`. All nine published assets were downloaded again and matched the
verified build files byte for byte; GitHub's SHA-256 digests also matched.
Physical phones were not tested.

On Android 11 the new idle wake-lock check once missed its 20-second release
window after the test removed the busy marker by hand. Only two Mewmory files had
changed since the same check passed on all three versions at `c31aca79`, and the
unchanged job-only retry passed. The likeliest cause is a request re-marking the
server busy with its 30-second grace, which outlasts the test's window; that is
inferred, not proven. If it recurs, widen the window or log the marker state.

Full local checks passed at `d03e9ce9`: 488 unit suites (6,605 tests, three
skipped), 2,371 server tests, the dedicated Mewmory tests, root and test lint,
frontend budgets and the production build. The focused assistant browser checks
passed across all nine variants on phone and desktop.

Every browser failure was resolved and verified before publication. Combined
coverage is 1,749 passed and 19 existing skips across all 16 groups. Run
`38720413901` at `3a012579` passed groups 1-9, 11 and 13-15; run `38727329467` at
`7e2006c0` passed groups 10, 12 and 16. Earlier runs at `d105183a` and `9c0bd6ae`
found and fixed two outdated tests after the sidebar regrouping and locale
start-up change, a real Echo name-plate defect after jump scrolls, the sign-in
page fetching the language list twice, and outdated language expectations. The
Notes full-screen check failed three times on GitHub: reduced motion still gives
every element a 0.01 ms transition, so a single box read right after the switch
could catch the starting size. The test now waits for the box to settle. Two
settings tests relied on uploads that 1.3.3 deliberately skips when nothing
changed; they now change an unrelated setting first. No assertions were weakened
or skipped. Duplicate full runs were cancelled; passing groups were preserved.
The six project-boundary tests and changed-test lint passed for the 1.3.4 staging
version bump.

### 13 October: 1.3.2 release, staging starts 1.3.3

I refreshed the handbook for General Scratchpad, image and portrait reviews,
saved crash reports, Agent versions and manual queues, card-script isolation and
preset controls. The update is published from `neconyan-docs` commit
`2b41e89d2fc7a7f901acb65df6b8af47b959b0db`. Strict build, all 53 page link and
asset checks, and phone and desktop browser checks passed. Pages run
`38391117519` published it; all six changed pages were checked on the live site.
The shared assistant reference is now revision 25, with ten new retrieval cases
and 144 shared cases in total. Changelog highlights were added before promotion.

`main` was fast-forwarded to `308ac115743bc70dd016ae53091843215add7370`.
Neconyan 1.3.2 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.3.2 with annotated tag
`v1.3.2` and nine assets. Signed Android run `38406336667` passed the Android 11,
13 and 15 emulator lifecycle and native checks on this exact commit. Both APK
signatures match the existing official signing identity. Their embedded commit,
version, frontend files and native 16 KiB alignment were independently checked,
along with all eight listed checksums. All 3,960 source files match `git archive`,
including its line-ending conversion rules. All nine published assets were
downloaded again and matched the verified build files byte for byte; GitHub's
SHA-256 checksums also matched. Physical phones were not tested.

The first Android run caught a real false-positive crash notice: routine cleanup
of an unused isolated browser process was reported as an app crash. Commit
`7d5251a8` excludes only the known reason-13, zero-status cleanup descriptions;
regression checks retain real and unknown failures. All three Android versions
then passed normal force-stop and reopening. The smoke test was updated to scroll
through the new native crash report and inspect both actions and the server
details after an intentional crash. An earlier Android 13 attempt lost its adb
connection before installing the app and passed unchanged on a job-only retry;
the final signed run passed all three versions on its first attempt.

Full local checks passed: 478 unit suites (6,351 tests, three skipped), 2,252 server
tests, 91 dedicated Mewmory tests, root and test lint, frontend budgets and the
production build. The later Android fix passed all 39 Android host tests. Both
focused assistant browser checks passed across all nine variants on phone and
desktop. Corrected browser fixtures and timing checks passed locally, including
real WebKit, before their affected CI groups were rerun.

Every browser failure was resolved and verified before publication. Combined
coverage is 1,640 passed and 23 existing skips across all 16 groups. Ten unaffected
passing groups were retained from run `38390292984` at `89a85865`. Run
`38399306747` at `0a9095e9` passed groups 7, 8, 14, 15 and 16: 498 passed and 21
skipped. Those corrections cover crash-status and reader fixtures, the expected
notice after a deliberate server kill, settled accent and prompt controls, and
installing WebKit. The workflow now accepts a manual list of groups while keeping
the normal 16-group split.

Group 1 twice stalled before the application recovery assertions because
Chromium never dispatched its induced crash event on the Ubuntu 24.04 runner.
Playwright 1.60 documents the same platform issue in its own crash-event tests.
Only group 1 now uses Ubuntu 22.04. Run `38400917454` at `308ac115` passed all 104
tests, including the real renderer crash and recovery, with no weakened or skipped
assertions. Duplicate full runs were cancelled; passing groups were preserved.
The six project-boundary tests and changed-test lint passed for the 1.3.3 staging
version bump.

### 12 October: 1.3.1 release, staging starts 1.3.2

The handbook now covers Continuity Corrector, tracker repair connections and time
limits, saved model labels, shared Scratchpad sessions, Android updates, pinned
prompts, bulk lorebook vectorisation and Meower's Add all control. Its 1.3.1
refresh is published from `neconyan-docs` commit
`dfbfcf711dbc9450a273de53eb0b5eddd0b4fb3a`. Strict build, all 53 page link and
asset checks, and phone and desktop browser checks passed. Pages run
`38249527616` published it; the changed pages were checked on the live site.
The shared assistant reference was refreshed to revision 24, with nine new
retrieval cases, and the changelog highlights were added before promotion.

`main` was fast-forwarded to `3208b991596e483122685664af1bb133b07eda9f`.
Neconyan 1.3.1 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.3.1 with annotated tag
`v1.3.1` and nine assets. Both APK signatures match the existing signing identity.
Their embedded release commit, version, bundled frontend assets and native
16 KiB alignment were independently verified, as were all eight listed
checksums. All 3,911 source files match `git archive`, including its line-ending
conversion rules. All nine published assets were downloaded again and matched
the verified build files byte for byte; GitHub's SHA-256 checksums also matched.

All 470 unit suites passed (6,149 tests, two skipped), along with all 2,162 server
tests, 91 dedicated Mewmory tests, root and test lint, frontend budgets and the
production build. Both focused assistant browser checks passed: the refreshed
help loaded for all nine assistant variants on phone and desktop. Signed Android
run `38251084525` passed the Android 11, 13 and 15 emulator checks.

Full browser run `38248886869` finished successfully after publication: all 16
groups passed, with 1,599 tests passed and 23 skipped. Its summaries reported no
failed or flaky tests, and no job rerun was needed. It covers application commit
`9ef5d4c1834e1065920435ace4ab49355aa5190f`; only assistant-reference text, its
tests and release highlights were added afterwards. The focused browser checks
cover those reference changes. The duplicate full run queued by the main push
was cancelled, preserving the original run's results. Release notes were updated
with the completed browser result.
The six project-boundary tests and changed-test lint passed for the 1.3.2
staging version bump.

### 11 October: 1.3.0 release, staging starts 1.3.1

The handbook now covers Scratchpad assistants, round tables, global instructions,
shared cleanup, full character cards and sharing the current preset, alongside the
Conversation, appearance and server prompt changes. Its 1.3.0 update was merged in
`neconyan-docs` at `03d88025524091b71e15311801dde7fcd4a11ede`; strict build, link
checks and phone and desktop browser checks passed. Pages run `38125906628`
published it. The shared assistant help reference and release highlights were
refreshed before promotion.

`main` was fast-forwarded to `3103e133364e3991294027e781bf017a8dc692e3`.
Neconyan 1.3.0 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.3.0 with annotated tag
`v1.3.0` and nine assets. Both APK payloads, checksums, the existing signing
identity, native 16 KiB page alignment and all 3,874 source files were verified.
The source ZIP was compared with `git archive`, including the repository's
line-ending conversion rules. All nine uploaded files were downloaded again and
matched the verified build files byte for byte; GitHub's asset checksums also
matched.

All 462 unit suites passed (5,993 tests, two skipped), along with 2,117 server
tests (one additional test skipped), 91 dedicated Mewmory tests, root lint,
frontend budgets and the production build. Signed Android run `38136987750`
passed the Android 11 and 15 emulator launch, lifecycle and native runtime checks.

The first browser run exposed two application bugs: Conversation rejected a
complete JSON reply from a provider that ignored streaming, and Notebooks list
windows could remain open when tapped during their opening animation. Fixes
`b3bc8867e` and `a65d1f066` are included in the release, with regression tests.
The focused 170-test Conversation group passed locally, and the previously
failing Conversation groups passed in the subsequent GitHub run. Test-only
corrections also isolated settings changes and waited for animations, background
metadata, notices and Scratchpad saves before checking their results.

Full browser run `38136983756` had not finished at publication and was not all
green: completed groups reported server-status, restarted-import, input-validation
and Streaming failures. The server-status, import and input-validation checks each
passed three times unchanged locally. The unmodified focused repeat run passed
13 of 15 checks, reproducing the desktop Streaming failure twice. That test
closed its page before the delayed setting save;
waiting for the saved setting made both phone and desktop checks pass without an
application change. Follow-up staging commit `fd016c3cf` adds that wait. The
server-status fixture's background update request can consume its planned first
failure; that explanation is inferred from its request ordering. The owner
approved publication with timing-only browser failures, and the release notes
record the incomplete browser result. The six project-boundary checks for the
1.3.1 version bump and changed-test lint passed.

### 10 October: 1.2.5 release, staging starts 1.2.6

The handbook now covers the rebuilt Agents and Formatting pages, Companion
batching, Character Authenticity Checker, reviewed Scratchpad character
creation, expression sets, reply-aware scripts and the new appearance choices.
Its practical guides were checked against `41e6ff6`; the shared assistant help
reference was already refreshed at revision 22. The handbook update is
`64be603bdec9897b0df806666c66f2e44f5240bc` in `neconyan-docs`. Strict build,
local links, assets, all 201 registered macro references and phone and desktop
browser checks passed. Pages run `38013904383` published it, and the changed
Agents, Scratchpad and review-date text was checked on the live site.

`main` was fast-forwarded to `a9f5a18873f8f95366900d9304df672cf22815b4`,
including the release highlights in the changelog. Neconyan 1.2.5 is published
at https://github.com/platberlitz/Neconyan/releases/tag/v1.2.5 with annotated
tag `v1.2.5` and nine assets. Both APK payloads, checksums, the existing signing
identity, native 16 KiB page alignment and all 3,749 source files were verified.
The source ZIP was compared with `git archive`, including the repository's
line-ending conversion rules. The published files were downloaded again and
passed the same checks.

All 457 unit suites passed (5,892 tests, two skipped), along with 2,057 server
tests, 91 dedicated Mewmory tests, root lint, frontend budgets and the production
build. Signed Android run `38013934210` passed the Android 11 and 15 emulator
lifecycle and native runtime checks.

The full browser runs `38013187823` on staging and `38013934880` on main were
still running at publication. Five failed checks from the completed staging
jobs were reproduced locally: one tried to measure expression actions before
opening their new collapsed section, and four read notebook state before
Decline or Cancel had finished. The follow-up tests open the real expression
section and wait for the notebook action to complete, keeping the original
layout, saved-text and cancelled-import assertions. All five corrected checks
passed locally in 2.8 minutes, and the test-only fix is `297799e`. The six
project-boundary checks for the 1.2.6 version bump and changed-test lint also
passed. At that point the release notes recorded the browser failures, and the
full suite had not passed. Follow-up staging run `38016971324` started with
those five corrections. Use a 60-second watch interval for large runs.

The completed main run reported ten failed checks across six jobs. Two more
were reproduced and corrected in test-only commit `867025d`: the desktop
layout check now measures reply clearance outside Echo's reserved button
padding, and the Scratchpad check keeps its simulated save failure in place
until automatic retries finish. It then follows the requested page reload
before retrying, checking that the failed attempt changed neither the saved
chat nor the proposal's saved state. Each corrected check passed three
consecutive local runs. The phone sidebar and Story-link checks also passed
three consecutive runs without changes; their original failures have not
been reproduced. Changed-test lint passed with no errors and nine existing
warnings. The desktop workflow check that reported a reset connection while
reading a job passed three consecutive local runs unchanged. That failure has
not been reproduced either.

The intermediate staging run passed the five expression and notebook checks,
but reported an Agents close-button layout failure. That case passed three
local runs unchanged. Its helper now reads the header and close-button
positions together, preventing drawer motion between separate measurements;
the exact timing behind the CI failure remains inferred. All seven screen
widths passed with that change, and lint reported no errors and 21 existing
warnings. Full staging run `38019269682` included those corrections and passed
fourteen of sixteen groups. Four checks failed: the desktop Notes review
matched both the closing list and the opening review dialog; both import
checks removed their simulated connection failure before the closing dialog
sent its request; and the phone hidden-Companions check received a reset
connection while reading a job.

The import failure reproduced locally. The review and hidden-Companions cases
each passed three unchanged runs; the connection reset's cause remains
unproven. The follow-up tests target the actual review dialog, wait for the
aborted import request before removing the simulation, and allow two retries
for reset connections on read-only job requests. HTTP errors and failed jobs
still reach the original assertions. All fifteen repeated checks passed in
11.6 minutes, with no lint errors and 24 existing warnings. These changes
affect tests only.

Full staging run `38024345908` then passed fifteen of sixteen groups. Two
phone-sidebar checks failed: changing chat views with drafts, and keyboard
section toggles. Both passed three unchanged local runs. A separate browser
probe confirmed that the old body-class check reads 'open' during the closing
animation even though the sidebar is already hidden from accessibility tools
and inert. The helpers now use the immediate open state and check that the
sidebar is interactive. The keyboard test also waits for a visible, stable
target before taking focus; its exact CI failure remains unreproduced. All
nine repeated phone and desktop checks passed in 6.4 minutes. Lint reported
no errors and 55 existing warnings.

Browser validation is now complete: run `38028494153` passed all sixteen groups
on `3f6777fa29d7472b3f8e50c3dbd07c52a54b721b`. Its first attempt passed fifteen
groups; the remaining group had one failed check and 99 passes. The failed
check expected a saved Conversation branch within five seconds of a server
restart, while the captured page still showed its loading screen. It passed
three unchanged local repeats in 3.7 minutes. Only the failed group was rerun,
on the same commit, and it passed; the other fifteen results were retained.
No application changes were needed during the browser follow-up. The published
release notes now record the successful result and the retry explicitly.

Commit `7eba28c` adds the requested rerun-scope rules to `AGENTS.md`: preserve
unaffected passing results, check isolated fixes on their actual commit, and
justify full reruns by broad or uncertain impact. A new commit alone isn't a
reason to repeat the whole matrix. The root remains clean on `staging`, now
version 1.2.6; `main` and the published 1.2.5 assets remain at the release commit.

### 9 October: Android word-splitting hotfix 1.2.4.2, staging returns to 1.2.5

The 1.2.4.1 crash record from the issue #80 reporter showed a null pointer
dereference on the server's main thread in `libnode.so`. Symbolised against the
unstripped nodejs-mobile 24.21.0-0 runtime (matching build ID), the frames are
`JSSegments::Create`, `Builtin_SegmenterPrototypeSegment` and the builtin exit
stub: the crash is inside `Intl.Segmenter.prototype.segment()`. The runtime is
built with small, English-only ICU data whose break-iterator folder holds no
word rules, so creating a word segmenter fails and V8 dereferences the missing
iterator. Mewmory memory search splits words with `Intl.Segmenter`
(`public/scripts/util/lexical-search.js`), and recall runs it in every chat with
Mewmory switched on, which is why the long chat crashed on send or regenerate.
That the reporter's fresh chat had Mewmory off is inferred.

The APK payload now ships the official ICU 78.3 data file (zip and file
checksums pinned in `scripts/build-android-payload.js`) and the server starts
with `--icu-data-dir`. `terms()` also falls back to a Unicode word pattern when a
Node runtime has small ICU and no external data. Saved chats are not changed.

The Android workflow's baseline job ran the published 1.2.4.1 APK on an
Android 15 emulator and it crashed in the same V8 functions as the phone. The
1.2.4.2 build splits words on Android 11 and 15 and passed the existing
1,600-message, crash-record, safe-mode and runtime guard checks.

`main` was fast-forwarded to `61b8819b5ce3661a91d4f6c2ef5bedf17981979a`.
Neconyan 1.2.4.2 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.2.4.2 with annotated
tag `v1.2.4.2` and nine assets. Build checksums, both APK payloads (the arm64
payload carries the ICU file with the pinned checksum), native 16 KiB page
alignment, the existing signing identity and all 3,652 source files were
verified. The published assets were downloaded again and passed the same
checks.

All 444 unit suites passed (5,787 tests, two skipped), along with 2,032 server
tests, lint and frontend budgets. The final signed Android run `37881782936`
passed. The browser run `37881773981` on `main` was still running at
publication; the previous run on 1.2.4.1 failed one desktop Agents and Quick
Reply check that passed locally. The handbook update is `bd1c785` in
`neconyan-docs`. Next: the reporter's confirmation on the phone, then close
issue #80.

### 9 October: Android crash-record hotfix 1.2.4.1, staging returns to 1.2.5

The reporter for issue #80 confirmed that 1.2.4 still restarts the server on
send or regenerate in the existing chat, while a new chat with the same card and
persona works. A read-only console check showed the chat is 44 messages, about
225,000 text characters, with 40 to 105 KB of message metadata per message and
Agents data in the chat metadata, so it is a few megabytes at most. Exit records
say signal 11 with no crash record, which rules out memory (an out-of-memory
abort is signal 6) and points to an unrecognised fault. The exact cause remains
unproven and the issue remains open.

Hotfix versions now use four parts (`X.Y.Z.A`), so this release is 1.2.4.1 and
the Android version code accounts for the fourth part (1.2.4.1 becomes
1020401). The Android server starts with `--disable-wasm-trap-handler`, so
Android's crash dumper keeps SIGSEGV and a tombstone is produced. After the
restart the app decodes the tombstone (signal, crashing thread, backtrace, last
log lines) into `native-crash.txt`, and 'Copy details for a bug report' includes
it with a trace of the most recent server requests that survives the restart.
Saved chats are not rewritten.

`main` was fast-forwarded to `09bb4d296242b994ad3436afee7980ea20c59533`.
Neconyan 1.2.4.1 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.2.4.1 with annotated
tag `v1.2.4.1` and nine assets. Build checksums, both APK payloads, native
16 KiB page alignment, the existing signing identity and all 3,651 source files
were verified. The published assets were downloaded again and passed the same
checks.

All 444 unit suites passed (5,787 tests, two skipped), along with 2,029 server
tests, lint and frontend budgets. The final signed Android run `37876597957`
passed Android 11 and 15: the packaged check now stops the server with a real
segmentation fault and, on Android 12 and later, expects the decoded crash
record with a backtrace and the surviving request trace, alongside the existing
1,600-message, safe-mode restart and runtime guard checks.

Browser run `37872584269` on the previous staging commit failed two groups not
attributed to this change: the Story-navigation exact-bytes check (flaky since
1.2.3) and a Notes button-colour test whose fixture intercepted a request after
its page had closed. The automatic main run `37876597945` was still in progress
at publication. Handbook commit `259910c` is published with the crash-record
instructions. Next: collect the reporter's full copied details from 1.2.4.1 and
read the backtrace and in-flight request.

### 9 October: Android native-stack hotfix 1.2.4, staging moves to 1.2.5

The reporter for issue #80 could reopen the app with 1.2.3, but sending or
regenerating in the existing chat still stopped the server with signal 11.
A new chat with the same character and persona worked. This does not establish
chat corruption or an out-of-memory failure. The issue remains open for physical
Samsung confirmation.

The APK now runs Node on a dedicated native thread with an explicit 8 MiB stack,
rather than relying on the Java caller's default stack. A constrained-stack host
reproduction crashes the original JNI code and survives with the fix. The old
1.2.3 APK also passed a simpler recursion check on an Android emulator, so the
exact handset cause remains unconfirmed. Copied diagnostics include the native
stack size. Saved chats are not rewritten by this change.

`main` was fast-forwarded to `1d72f4bbb209e26574d6c290541d0933b5e812d7`.
Neconyan 1.2.4 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.2.4 with annotated tag
`v1.2.4` and nine assets. Build checksums, both APK payloads, native 16 KiB page
alignment, the existing signing identity and all 3,647 source files were verified.
The published assets were downloaded again and passed the same checks.

All 444 unit suites passed (5,787 tests, two skipped), along with 2,023 server
tests, lint, frontend budgets and the production build. The final signed Android
run `37868199420` passed Android 11 and 15: 1,600-message token counts, a combined
long prompt, sends and streaming regeneration against a local test provider,
forced-server-stop recovery, saved-data retention and caught JavaScript/Wasm
runtime errors. These checks do not exercise the reporter's NanoGPT account.

Browser run `37867561826` is tracked separately; publication did not wait for its
result. The duplicate automatic main run `37868199377` was cancelled. Earlier
1.2.3 browser validation retained an unresolved Story-navigation metadata check;
do not report a full browser pass without confirming the new run.

Assistant crash guidance was refreshed and its retrieval tests passed. Handbook
commit `8b2ba40` is published with generation-crash reporting instructions; strict
build, links and phone/desktop Chromium checks passed. Next: confirm sends and
regeneration in the reporter's existing chat, collect the complete updated report
if it still fails, and record the remaining browser result.

### 9 October: Android recovery hotfix 1.2.3, staging moves to 1.2.4

Issue #80 reported a dead local server after an overnight phone restart, with
`ERR_CONNECTION_RESET` and `kill failed: ESRCH`. I repaired the launcher so it
detects a stopped server and tries one safe-mode restart. If recovery fails,
the native recovery screen can export a backup without the server and copy
startup diagnostics. Safe mode pauses replayed jobs, interrupted Mewmory work
and automatic messages for that run. The server heap allowance scales with RAM,
and the previous startup log is kept. The original Samsung crash cause remains
unconfirmed; no physical-phone verification is claimed.

`main` was fast-forwarded to `4f0f702ee21befbb6fc8e0fde8694b1ede8c3fb2`.
Neconyan 1.2.3 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.2.3 with the annotated
tag `v1.2.3` and nine assets. The existing signing certificate is retained.
The published files were downloaded again: checksums match the validated build,
both APK payloads match the release commit, native libraries support 16 KiB
pages, and all 3,645 source files match a local archive of the commit.

All 444 unit suites passed (5,787 tests, two skipped), along with 2,022 server
tests, 91 Mewmory tests, root lint, frontend budgets and the production build.
Android run `37855748205` passed the signed build and Android 11/15 emulator
checks, including forced server death, safe-mode recovery and retained data.
The pure-Java rescue ZIP was accepted by the account-backup importer in tests.
The official handbook's Android recovery page was published in `869d249`; strict
build, link and phone/desktop browser checks passed. Assistant knowledge and
the changelog cover the hotfix.

Release browser run `37855710806` passed 13 of 16 groups on its first attempt.
The three failing checks were server-status initial failure, Story navigation
and Scratchpad swipe selection. The failed groups are being rerun, and the
release notes explicitly mark full browser validation as pending. Issue #80
has upgrade and backup instructions requesting confirmation from the reporter.
Staging advances to `1.2.4`.

### 9 October: 1.2.2 released from main, staging moves to 1.2.3

The official handbook was refreshed against staging `e25ae4d` and published at
https://platberlitz.github.io/neconyan-docs/. Its strict build, link checks and
phone/desktop browser checks passed. The assistants' app-help reference moved to
revision 21 with new topics for the swipe picker, Desktop response controls,
NSFW Enhancer and the refusal guard, kept-note placement, Termux recovery and
JannyAI import failures. The Agents glossary and the Mewmory guide now cover the
refusal guard, kept-note placement and the instantly saved Automatic memory
switches.

The first release browser run, `37793388440`, failed two groups. The desktop
Roleplay replacement check found a real regression from Desktop response
controls (#66): a reply detached for a replacement preview lost its swipe
controls when it was put back after a cancellation. Bisecting pointed at
`a1b0bec`; `f92a01d` now checks whether the marker is still inside the message
rather than on the page, with a browser regression for a detached and restored
reply. The other failure, the server panel's initial status check, passed eight
repeated local runs and touches no changed code, so it is treated as a timing
flake. Run `37804853782` then passed all 16 groups on `f92a01d`.

`main` was fast-forwarded to `f92a01d86161087cec15d97133cc367f7a721bd7`.
All 444 unit suites passed (5,787 tests, two skipped), along with 2,013 server
tests, 90 Mewmory tests, root lint, frontend budgets and the production build.

Release E2E run `37812008143` on `main` passed all 16 groups after one rerun:
the tracker repair check read the saved chat before the debounced chat save had
landed, while the screen already showed the repair, and the same commit had
passed that check on staging. A follow-up staging commit makes the check wait
for the save. Android run `37812012210` passed the signed build and Android
11/15 emulator checks after one rerun, because GitHub's Android 15 emulator
image failed to download. The nine downloaded assets passed checksum,
signing-record, 16 KiB alignment-record and APK payload/provenance checks; all
3,869 source ZIP entries and file modes match a local archive of the release
commit. The published assets were downloaded again and match byte for byte.

Neconyan 1.2.2 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.2.2 with the annotated
tag `v1.2.2` and nine assets. No physical phone testing is claimed. Staging
advances to `1.2.3`.

### 8 October: Guided Regenerate prepared for review

Branch `feat/guided-regenerate` starts from staging `b4a21ee23` in the isolated
`guided-regenerate` worktree. Guided Generations
1.8.0 adds Guided Regenerate beside Guided Swipe, with its own prompt, depth,
reset and visibility setting. It replaces the latest AI reply using the composer
instruction; empty input uses ordinary regeneration. The server owns the named
`guided.regenerate` replacement. The browser fallback shares Correction's recovery
and group-speaker handling, with chat-switch guards before submission and draft
changes. Input History and the seven guided buttons share one compact row. The controls
use 32px at the usual phone width, scaling down to 26px on narrow phones, with
tighter gaps and no clipping. The cache version is `20261008-guided-row`.

Verification on this base: all 442 Jest suites passed (5,756 tests, two skipped),
all 1,961 server tests passed, and root lint, changed-test lint and frontend
budgets passed. The full tests-folder lint has 31 errors in ten unchanged files.
Both Chromium browser tests passed at touch 393x852 with iPhone emulation and
desktop 1280x900: durable replacement, no retained old swipe, ordinary regeneration
with empty input, composer preservation, keyboard focus, six theme/accent
combinations per viewport and saved visibility/prompt/depth settings. The helper
row also stays on one line without overlap at widths 320, 375, 393, 600 and 768. Before/after
and settings screenshots are in the worktree's ignored `screenshots/` folder.
Safari/WebKit and physical phones were not tested; model replies used a local
fixture. Next action: review the PR against staging before merging.

### 8 October: 1.2.1 released from main, staging moves to 1.2.2

The official handbook was refreshed against the release candidate and published
at https://platberlitz.github.io/neconyan-docs/. Its strict build, link checks and
phone/desktop browser checks passed. Optional GitHub statistics requests now use
fixed responses in the browser tests, with a separate check for a refused request.

The first release browser run found stale help-revision expectations, a search
test filling an input while the previous navigation dialog still owned focus,
and a real Scratchpad sharing failure during an active note autosave. The help
and search tests were corrected in `f467dbf`. The shared note-saving path now
waits for an active save in `bb586c4`; a held-save browser regression and two
unit regressions cover joining a save and keeping account changes isolated.

`main` was fast-forwarded to `f467dbf67760d336d91a39c0aa33eebeb3248ae6`.
All 440 unit suites passed (5,717 tests, two skipped), along with 1,959 server
tests, 89 Mewmory tests, root lint, frontend budgets and the production build.
All 11 focused search/Scratchpad browser checks and 12 notebook recovery checks
passed. Android run `37718819351` passed the signed build and Android 11/15
emulator checks. The nine downloaded assets passed checksum, signing-record,
16 KiB alignment-record and APK payload/provenance checks; all 3,843 source ZIP
entries and file modes match a local archive of the release commit.

Neconyan 1.2.1 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.2.1 with the annotated
tag `v1.2.1` and nine assets. At the owner's request, it was published while full
browser run `37718820673` was pending, as stated in the release notes at the time.
All 16 groups have now passed on the published commit. One desktop Windows XP
wallpaper check initially read the default wallpaper; its failure screenshot
already showed the XP wallpaper. The original desktop/phone checks passed six
local repeats, and the failed CI group passed on rerun without a release change.
Staging commit `9764f34` makes the wallpaper assertion wait for the expected
computed style at selection and reload; both updated browser checks passed.
The release notes now record the completed results and initial failure. No
physical phone testing is claimed. Staging advances to `1.2.2`.

### 7 October: 1.2.0 released from main, staging moves to 1.2.1

Release E2E had not run on staging since 1.1.0, so the first run on the 1.2.0
candidate (`37480481087`) failed eight groups. Most were browser tests that had
not caught up with staging (the knowledge revision, the slimmer chat bar, the
smaller phone avatars, the rebuilt Persona page, Debugger being on by default
and the new Portuguese translations), but four were real bugs that never
reached a release: text-completion replies without a model name were refused
by the roleplay save (`b351e04`); a new Conversation branch copied with another
chat link ID never merged with the server copy, so the next Send did nothing
(`e6918c6`); Home refused to open while the composer held a draft (`e6918c6`);
and Scratchpad wrapped Miso, Taro and Nori under the fold button in a narrow
panel. Those are fixed in `9b2e0ba`, `5a22103`, `4496af9` and `e76bd76`. Later
runs each failed one to three groups on timing in the tests (late chat-load
steps, startup notices covering buttons, settings left in flight at teardown,
a background update check taking a planned failure, a store edit racing a page
save); each test was hardened and rerun locally. Pull requests #38 to #42 were
reviewed and squash-merged before the release.

`main` was fast-forwarded to staging `2de24c5` without a merge commit. All 435
unit-test suites passed (5,637 tests, two skipped), all 1,905 server tests and
89 Mewmory tests passed, and root lint, frontend budgets, the production build
and Bun server initialisation passed. Release E2E run `37556681748` passed all
16 browser-test groups. Android run `37556684322` passed the signed build and
Android 11 and 15 emulator lifecycle checks. The downloaded checksums,
provenance for `2de24c50a7c05e7c00e18745261bcc78ac0bf9dd`, signing-certificate
records (the same certificate as 1.1.0) and 16 KiB alignment checks were
verified. All source ZIP contents and file modes match a local `git archive` of
the release commit. Neconyan 1.2.0 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.2.0 with the annotated
tag `v1.2.0` and all nine release assets. It has not been tested on a physical
phone. Staging now moves to `1.2.1`, including the version displayed in the app.

### 4 October: 1.1.0 released from main, staging moves to 1.1.1

`main` was fast-forwarded to staging `11e64e3` without a merge commit. All 419
unit-test suites passed (5,413 tests, two skipped), all 1,819 server tests and
89 Mewmory tests passed, and root lint, frontend budgets and the production
build passed. Release E2E run `37176070881` then failed five groups, all from
browser tests that had not caught up with this release rather than app faults:
the Obsidian sync test for Notes depended on a hand-built local preview under
`/tmp`; the assistant tools test still expected 14 tools instead of 25 (the
Notes tools); the sidebar order test did not know about Notes; the relative
data root test's 'Home' region lookup also matched the new 'Home layout' bar;
and the sidebar sections test left a settings request in flight at teardown.
The message action layout test also failed in CI with the More menu collapsed
after its click, on short messages only. That one did not reproduce locally on
a Bun-served copy of the CI setup, so the cause is not proven; the test now
retries opening the menu until the action is visible. Android run
`37176072650` failed only because the emulator image download for Android 15
broke.

`e3b143e` brings those six tests up to date (the Obsidian test now starts its
own disposable server and fake client) and was fast-forwarded to `main`.
Release E2E run `37180167768` passed all 16 browser-test groups on the first
attempt, including Bun server initialisation. Android run `37180171690` passed
the signed build and Android 11 and 15 emulator lifecycle checks. The
downloaded checksums, provenance for
`e3b143e56976f5fcd0966660303800cf22692523`, signing-certificate records and
16 KiB alignment checks were verified. All source ZIP contents and file modes
match the release commit. Neconyan 1.1.0 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.1.0 with the annotated
tag `v1.1.0` and all nine release assets. It has not been tested on a physical
phone. Staging now moves to `1.1.1`, including the version displayed in the app.

### 2 October: 1.0.6 released from main, staging moves to 1.0.7

The first Release E2E run on staging `d5fe7f5` failed six groups, so `main`
was held back while three fixes and one test update landed on staging:
`466c8e2` stops Prompt Manager token counts from running `{{setvar}}` macros and
saving the open chat in the background (this set off group chat integrity
popups); `cff3662` updates browser tests for the tools that moved to full pages,
the eighteenth native extension (CSS Snippets) and partial settings reads;
`d139055` makes Dialogue Colors read back the regex block its save check
compares, which stops the repeated settings saves introduced by `76c5723` (they
caused 'Settings changed on another device' popups, refused account backups and
a refused Conversation reply); `068091a` keeps a loader shown just after startup
from being emptied by startup cleanup (an empty, unclosable popup on phones;
present since before 1.0.5).

`main` was then fast-forwarded to `068091a` without a merge commit. All 395
unit-test suites passed (5,030 tests, two skipped), all 1,572 server tests and
89 Mewmory tests passed, and root lint, frontend budgets, the production build
and Bun server initialisation passed. Tests-folder lint still reports 25
existing errors and 380 warnings that were already on staging before this
release; they did not block it. Release E2E run `36946470037` passed all 16
browser-test groups after one rerun of group 16: the sidebar sections test
reloaded before the debounced settings save carrying the Quick Actions section
state had fired. Staging `40b97c8` makes that test wait for the save first; the
app itself still has no settings flush when a page is closed within a second of
a change, which predates this release.

Android run `36946473578` passed the signed build and Android 11 and 15 emulator
lifecycle checks. The downloaded checksums, embedded payloads, provenance for
`068091aefe4bddcbcde5754e94c1190af911557c`, signing-certificate records and
16 KiB alignment checks were verified. All source ZIP contents and file modes
match the release commit. Neconyan 1.0.6 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.0.6 with the annotated
tag `v1.0.6` and all nine release assets. It has not been tested on a physical
phone. Staging now moves to `1.0.7`, including the version displayed in the app.

### 30 September: 1.0.5 released from main, staging moves to 1.0.6

`main` was fast-forwarded to staging at `3d5c367` without a merge commit.
All 373 unit-test suites passed (4,825 tests, two skipped), all 1,542 server
tests passed, and root lint, tests-folder lint, frontend budgets, the production
build and Bun server initialisation passed. Release E2E run `36687808683`
passed all 16 browser-test groups without a workflow rerun.

Android run `36687808404` passed the signed build and Android 11 and 15 emulator
lifecycle checks. The downloaded checksums, embedded payloads, provenance for
`3d5c367989730d2915df436cd2de7badf4be1a27`, signing-certificate records and
16 KiB alignment checks were verified. All source ZIP contents and file modes
match the release commit. Neconyan 1.0.5 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.0.5 with the annotated
tag `v1.0.5` and all nine release assets. It has not been tested on a physical
phone. Staging now moves to `1.0.6`, including the version displayed in the app.

### 30 September: 1.0.3 released from main, staging moves to 1.0.4

`main` was fast-forwarded to staging at `100f6b0`, then both branches received
`268bc57` to fix two browser checks: scroll the Agents Edit button into view
before checking its click target, and wait for colour transitions before
sampling accents. All nine focused browser tests passed. Release E2E run
`36589113980` passed all 16 batches after rerunning a dropped connection and a
browser screenshot capture failure. Unit tests passed after one connection
retry; all 1,503 server tests, root lint, frontend budgets and the frontend
build passed. The optional tests-folder lint still reports existing errors;
lint on the two edited browser tests has no errors.

Android run `36589135776` passed the signed build and the Android 11 and 15
emulator checks. The downloaded artifacts' checksums, provenance commit
`268bc5717835070126f64879a051b3f8a0ab7f7a` and unchanged signing certificate
were verified before publication. Neconyan 1.0.3 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.0.3 with the annotated
tag `v1.0.3`, both signed APKs, source ZIP, provenance and checksums. It hasn't
been tested on a real phone. Staging now moves to `1.0.4`.

### 29 September: 1.0.2 released from main, staging moves to 1.0.3

`main` was fast-forwarded to staging at `a645ddd` (no merge commit). Android run
`36502755050` passed the signed build and both emulator checks; the artifact's
checksums, provenance commit and signing certificate were verified before
upload. Release E2E run `36502749981` failed three tests on its first attempt
(two connection resets in `neconyan-roleplay-workflow-browser.e2e.js`, one
closed browser in `neconyan-rail-order.e2e.js`) and passed all 16 shards when the
failed shards were rerun. Neconyan 1.0.2 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.0.2 with the annotated
tag `v1.0.2`. It has not been run on a real phone yet. Staging now moves to
`1.0.3`.

### 28 September: Android hotfix 1.0.1, staging moves to 1.0.2

The 1.0.0 APK refused to start on real phones: Android formats f2fs without
file creation times, and startup demanded them. The emulators use ext4, which
has them. `032aead` on branch `hotfix/android-1.0.1` (cut from `v1.0.0`) uses a
constant zero creation time on such storage, so file identity rests on device
and inode as it does on desktop filesystems without creation times. Android run
`36439112215` passed the signed build and both emulator checks, and Neconyan
1.0.1 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.0.1 with the annotated
tag `v1.0.1`. It has not been run on a real phone yet. The hotfix branch is
merged into staging, which now moves to `1.0.2`. The Android workflow also
builds `hotfix/*` branches, for the next Android-only fix.

### 28 September: 1.0.0 republished with the rename

Neconyan 1.0.0 is published at
https://github.com/platberlitz/Neconyan/releases/tag/v1.0.0. The annotated tag
`v1.0.0` points at `a3ea905442c94a7d990acb1b069b5bbe6c6ca114`, which holds
the rename in `843bc83` and the 16-batch browser workflow in `a3ea905`. The
repository is public again. Main was deleted briefly, then recreated at
`a3ea905` and set back as the default branch; creating it did not trigger a
README mirror commit.

Android run `36432817753` on `a3ea905` passed the WebView fixture, the signed
build and the Android 11 and Android 15 emulator checks. The release assets are
that run's artifact: both signed APKs, the source zip, `SHA256SUMS` and
`provenance.json`. `sha256sum -c SHA256SUMS` and
`scripts/verify-android-release.py --commit a3ea905... --version 1.0.0` passed,
both APKs carry signing certificate SHA-256
`49ed1e770b8a5269a008ed0d4763dd19a499377e35c85eec798c554178c4826c`, and the
files downloaded back from the release matched the checksums. The owner chose
to skip the browser run for this release; a local run of the 23 browser files
the rename touched passed apart from two timing failures that also happen on the
commit before the rename.

The live service now sets `NECONYAN_USE_BUN=1` and `NECONYAN_BUN_SMOL=0`
instead of the old `SILLYBUNNY_*` names; systemd was reloaded without a
restart. Staging moves to `1.0.1` for the next release.

### 28 September: 1.0.0 published, then pulled

Neconyan 1.0.0 was briefly published with the annotated tag `v1.0.0` on
`303b792b8736ccf55d57aabe2bf07b5b3707511d`. The owner wanted the whole
Neconyan rename inside 1.0.0, so the release and the GitHub tag were deleted
the same day. Staging keeps version `1.0.0`; the rename, with first-start
migrations for every saved old name, lands on staging, and 1.0.0 is rebuilt and
republished from there. Main is still `8f567b1`, the README mirror workflow's
commit on top of `303b792`, which only adds the Android section to
`.github/readme.md`. Staging merged it back in `07f243f` so the next promotion
can fast-forward.

Android run `36379247096` on `303b792` passed all four jobs. The published assets are
that run's artifact: both signed APKs, the source zip, `SHA256SUMS` and
`provenance.json`. Before upload, `sha256sum -c SHA256SUMS` and
`scripts/verify-android-release.py --commit 303b792... --version 1.0.0` passed,
and an independent APK Signature Scheme v2 check found signing certificate
SHA-256 `49ed1e770b8a5269a008ed0d4763dd19a499377e35c85eec798c554178c4826c`
in both APKs. The files downloaded back from the release matched the checksums.

Browser run `36379238931` on `303b792` passed batches 1-6. Batches 7 and 8 failed on
three test timing problems, not application faults. Staging `0459c5b` fixed them:
the Send button was measured before it appeared, the app's own favicon refresh
replaced a test badge, and a mid-run push to main made the update notice cover the
cat ears. The workflow now removes the checkout's upstream so the server never
shows that notice during a run. The repository returned to private, so GitHub
Actions could not rerun. The owner reran the failed batches on his desktop against
`303b792` with the fixed tests; they passed after one more test-only repair,
`4b88f52`, which returns a settings revision from the retired-content save mock.

Those artifacts no longer match the release: the republished 1.0.0 needs a new
signed Android build and browser run on the renamed staging commit. Staging's
Android validation needs GitHub Actions or the signing key. No Oracle
application deployment or restart was performed.

### 28 September: rename finished for the republished 1.0.0

`843bc83` renames every remaining SillyBunny name in code, tests, launchers and
docs to Neconyan. README.md and `.github/readme.md` keep their history note, and
real links to `SillyBunnyTeam/SillyBunny-*` and `platberlitz/SillyBunny-*`
repositories stay because no Neconyan-named copies exist. The old
`SILLYBUNNY_*` environment names, the `sillybunny:` supervisor messages, the
`/api/sillybunny-conversation` routes and the old asset redirects are gone.

`src/legacy-name-migration.js` runs on every start before roleplay storage
opens. It moves old `extension_settings` keys, the Time Machine card marker,
disabled add-on entries and `accountStorage` keys in `settings.json`, bumps
`_version` and `_settingsRevision` so stale tabs cannot write old names back,
carries the Conversation automation acknowledgement forward, moves old world
book keys, renames `.sillybunny-write-recovery` journals and deletes old
temporary and lock files. Imported settings and world books pass through the
same rules; character cards and old export formats are still read. Bundled
agents saved with the old credit are rewritten in one library write. On a copy
of the owner's data the first start moved eight settings blocks and the second
changed nothing; user content such as `SillyBunnyGuide` stayed untouched.

The browser workflow now runs 16 batches of about 69 tests each instead of 8.
Each batch still uses one worker because every test shares one server and one
data folder.

### 28 September continuation: validation in progress

This release work started from staging `16687a0285b65ca9dcdd3f76c5bb66a5472f5063`, including
the Pura and Ethereal tracker themes added during this release work. Preserve that
commit and the later Agent fixes. The earlier release notes below are historical
checkpoints, not instructions to reset staging. Main remains at `86b5475f5`.

The first candidate was committed and pushed to staging as
`e294394c9b62188b47bf0c6c3f5411921b7e36ec`. Android validation run `36334373139`
and the eight-part browser run `36334373000` test that exact commit.
Neither main promotion nor release publication has taken place.
The runner and settings-fixture follow-up is pushed as `b94a0e9`; Android run
`36337607593` passed the signed app's server lifecycle checks on Android 11 and 15.
The screen check added in `adc2988` then exposed a separate Android 11 startup
failure. Diagnostics from `d573c77`, run `36338862101`, identify its stock WebView
83.0.4103.120 rejecting top-level await and logical assignment syntax. Android 15
loads the interface with WebView 124.0.6367.219. The app now checks for
WebView 124 before starting the server and gives native update instructions.
Its Android 11 test checks that screen first, then updates the emulator with the
WebView from the Android 15 SDK image and repeats the full acceptance checks.
That updated-WebView acceptance passed in run `36341009250` at `e50a6af`.
The guard is pushed in `71d2f29`. Its first Android 11 run reached the native update
screen but the test compared mixed-case labels against Android's uppercase buttons.
The test correction is pushed in `0a36b87`. Its next run stopped while exporting
the SDK WebView. Bounded export retries and diagnostics in `e50a6af` completed
successfully. All four jobs passed: signed build, SDK fixture, Android 11 and Android
15. Android 11 verifies the old-WebView update screen before installing the fixture;
both versions then verify the visible workspace and the server lifecycle checks.
These are emulator results, not physical ARM64 device results.

The web follow-up includes these further fixes:

- Account opens without waiting for the backup and reset history requests. Both run
  independently; failures appear in their own status areas. The held-request browser
  test confirms the profile opens within one second and Close remains usable.
- An Agent's Edit menu now appears above the category selector instead of losing
  clicks to it. Desktop and phone hit-testing and the real editor workflow pass.
- Archive searches use a distinct saved-request scope for each query. Previously a
  new query could reuse an older request whose acceptance was still pending. All 15
  archive browser cases pass, including that race, cancellation, retained results,
  mention filters and desktop/phone controls.
- Character badges move to the visible Characters button. The browser check also
  verifies that a badge attached before the workspace rail exists moves across as
  the same node, with no duplicate.
- Mode selection closes navigation before waiting for the selected view to open.
  Finishing an earlier selection no longer closes navigation the user reopened.
  Held-activation tests and the phone mode/draft workflow pass.
- Screenshot capture preserves the natural height of nested content wrappers when
  Chromium reflows fonts in its export document. Fixed-height content still keeps
  its declared size. Modern-colour exports, text reflow, end markers, range/wand
  downloads, desktop and Android area limits, unfinished-image recovery and the
  stalled-render deadline pass; WebKit is unavailable on this machine.

The first candidate's complete browser run finished with 994 passes, 72 failures
and nine skips. Follow-up tests have corrected obsolete save receipts,
hidden-control assumptions and shared test
data. Protected solo/group edit retries and stale-write refusal now pass on both
layouts. The closed-page phone backup check and all three character-library layouts
also pass. NanoGPT routing persistence, Ripple expression history, Pawthfinder's
conditional saves and Stop handling, assistant-copy preservation, the extension
catalogue, Termeownal and the visible character badges pass their follow-up checks.
These focused results do not replace a complete run of the next candidate.

The second candidate, `f196549521fda8156d77afb2e1cd78c112635599`, passed all four
Android jobs in run `36345292384`, including both visible-workspace checks.
Its browser run `36345292688` finished with 870 passes and 15 failures across seven
completed batches, plus nine skips and five tests not reached. The remaining batch
hit its two-hour limit after 144 of 208 cases. The large Conversation file now lets
the runner distribute its independent cases; the new eight-batch plan has between
134 and 142 cases per batch. Two-worker Conversation and closed-page Agent/group
checks pass locally.

I also traced a real send-scroll regression: a delayed resize callback restored the
reading position from before Send, hiding the new message again. A new bottom scroll
now invalidates those older callbacks and updates the saved viewport state immediately.
The browser check verifies the message is visible within one second and stays there
after a delayed save. Loading older history, late image resizing, pruning old rows
and reading above a streaming reply also pass. The focused scroll unit checks pass
all 120 tests. The subsequent full run passed 355 suites and 4,668 tests, with two
skipped; root lint, changed-test lint, frontend limits and a fresh build also pass.
The next candidate still needs complete browser and signed Android validation.

The third candidate, `4eef59e0078ea0144de6233b7344b6c668bb511d`, passed all four
Android jobs in run `36358201151`. Browser run `36358200917` has nine failed checks
across three completed batches; four other batches have passed and one is still
running at this checkpoint.

I reproduced a real group-reply problem in that run. The page confirmed its settings
before saving the chat, and chat-save listeners could make that confirmation stale.
Group replies now confirm settings after the chat save. A definitive stale-settings
refusal refreshes the confirmation and repeats the same turn key once. Uncertain
responses, other refusals and stopped turns are not repeated. Desktop and phone
browser checks pass, including a real racing settings save that produces a refusal
followed by acceptance and exactly one model request, even after reopening the chat.

The other failed checks now use completed assistant activation, current connection
state and an already-running archive scan rather than racing those transitions.
Undo uses the built-in read-only prompts instead of inheriting a preset that writes
extra metadata during the test. Both strict save-count regressions pass. The help
reference check now uses a controlled HTTP provider for both chat and text completion;
it passes without function tools and keeps the hidden reference out of saved messages.
The subsequent full unit run passed 355 suites and 4,673 tests, with two skipped.
Root lint, changed-test lint, frontend limits and a fresh frontend build pass.
The next staging checkpoint still needs complete browser and Android validation.

The fourth candidate, `85fddc4f58dc9ece919be2b0bce06a151596ba7e`, passed all four
Android jobs in run `36364659562`. Browser run `36364659643` exposed three settings
readiness assertions in batch three and an expression timing assumption in batch
eight. The group replies themselves completed, including the deliberate settings
race with one model request. The checks now wait for a genuinely settled saved
confirmation after reopening; the pending-save and edited-controls checks still
require an immediate refusal. Repeated desktop and phone checks pass.

I also traced the late NanoGPT test failure to Chromium reporting 'Promise was
collected', which Playwright described as a lost execution context. There was no
application reload. The fixture now observes completion separately while retaining
the real settings loads, preset changes, save and reload assertions. The complete
scenario passes. Ripple now checks the existing offline inheritance from the previous
message before changing an alternate swipe, and still verifies that the original
swipe keeps its own expression across reloads. All four repeated desktop and phone
checks pass. Changed-test lint passes. These test-only changes still need a complete
browser run and signed Android validation from their committed checkpoint.

The fifth candidate, `5693a1b4ec225c129f7dde04d75f205cb1db809b`, is on staging.
GitHub refused to start both Android run `36370388501` and browser run `36370388632`.
Every job stopped before its first step. The check annotation reports failed account
payments or an Actions spending limit and directs the account owner to 'Billing &
plans'. This is an external validation blocker, not a failed build or test assertion.
No billing or spending settings were changed.

The final results available from the preceding browser run are four successful batches,
two failed batches and two batches cancelled when the next run superseded them. The
six completed batches recorded 817 passes, four failures and nine skips. One cancelled
batch also recorded the NanoGPT protocol failure described above; the other recorded
no failed test. All five known failures have passing focused follow-ups in the fifth
candidate, but this does not replace a complete green run.

The account owner must resolve the GitHub billing or spending restriction before the
complete checks and final signed build can run. Main remains at
`86b5475f5a3a668855634d95dc3e855400442ba7`; no `v1.0.0` tag or official release has been
published. Once validation passes, promote that exact staging commit, rebuild and
verify the final release assets from main, publish the release, then advance staging
to `1.0.1` with its relevant lockfile. The version bump has not been applied. No Oracle
application deployment or restart was performed.

- Automatic and manual captions now compare the same settings fingerprint, excluding
  save counters and account bookkeeping. All 42 caption tests pass. All six desktop
  and phone browser cases pass for captions, translation, Pawthfinder, speech, image
  generation and interrupted paid work across closed pages and server restarts.
- Individual Agent settings and shared on/off switches use one conditional record
  save rather than a complete setup transaction. Concurrent edits still refuse the
  save. Selection updates existing cards, retaining keyboard focus. Both full browser
  cases pass; the measured phone history switch fell from 2,813 ms to 536 ms in the
  development preview. Multi-record recovery remains covered by the setup tests.
- Accepted jobs and newly available worker slots trigger immediate dispatch. A shared
  account-scoped event connection prompts browsers to read saved state immediately,
  with polling retained if the connection fails. Events contain no job contents.
  Real browser checks measured cancellation readback below one second on desktop and
  phone; unit and HTTP tests cover account isolation, shared connections and recovery.
- Startup no longer scans new controls for an empty translation dictionary. Keyboard
  observers batch affected subtrees and avoid rescanning the page for unrelated class
  changes. Original tab order and live translations pass real browser checks. Phone
  sheets skip desktop-only resize measurements. Further startup and panel profiling
  remains open; development-preview timings are not physical-phone measurements.
- Prompt variables no longer schedule whole-chat or settings saves when their value
  has not changed. Explicit chat saves also clear the redundant metadata-save timer.
  Browser checks pass for exact Undo restoration, failed-save Retry and group Undo.
- Phone opening now batches drawer measurements before style writes and removes
  duplicate opening-frame measurements. Rapidly closing a sheet cannot reopen it on
  the following frame. Desktop and phone geometry and focus checks pass. The latest
  preview measured job readback at 121-173 ms and Settings first paint at 379-432 ms;
  first opening of the phone Agents sheet still took 2.29 seconds.
- Reading server update status preserves local and staged files. Remote checks are
  coalesced, and update notices dismiss after eight seconds unless hovered or focused.
- The new manual Android validation workflow builds from a clean commit, records the
  embedded source and frontend hashes, verifies both signed APKs and 16 KiB native
  alignment, and exercises the signed app on Android 11 and 15 emulators. Remote
  builds pass signature, source-content and alignment checks. Both Android versions
  pass private login, background operation, process-death recovery and reinstallation;
  both now pass the visible-interface check with WebView 124. The runner uses a
  4 GiB emulator disk after an 8 GiB request exhausted its available storage.
  The owner authorised a fresh signing key because the
  desktop key was unavailable. The new key and password are stored outside Git and
  in encrypted repository secrets. Older desktop-signed test installations require
  backup and reinstallation; future releases must retain the new key.

The earlier eight-way browser run had 120 failures and 927 passes. Several fixtures
predated protected chat-save receipts and current control labels; genuine caption and
update-notice failures were also found. Four repaired browser cases now pass for the
current page title, first group chat and closed-page scene comparisons on desktop and
phone. The isolated lorebook/persona workflow also passes saved edits, connections,
reload and layouts at 1280, 390 and 320 pixels. All 1,431 server tests pass on the current changes. The full unit run passes
355 suites, with 4,668 tests passing and two skipped; the serial run required a 4 GiB
Node heap after exhausting the default 2 GiB limit. Root lint, changed-test lint,
frontend budgets and a fresh frontend build pass. The dependency audit reports eight
moderate advisories and no high or critical advisories. Focused browser checks do not
replace a fresh complete browser run. The complete browser rerun, Android validation
and release publication are still in progress. A later native-tools fixture repair
now supplies the required settings revision and verifies that the real client accepts
the save. All seven focused font and draft-preservation cases pass at desktop and
both phone widths. It accompanies the Android runner correction in the next staging
checkpoint.

Commit and push each verified follow-up to staging first, promote the
exact verified commit to main, publish 1.0.0, then advance staging to 1.0.1. This task
does not deploy or restart the Oracle service.

### Earlier release checkpoints

The owner requested a main release, a self-contained Android APK and staging prepared
for 1.0.1. The release base is the latest verified GitHub staging commit
`76a90f18a7d2e620e0903c0297a1a0e12dc80158`. Main was created and its initial release
preparation pushed as `86b5475f5`. The owner subsequently requested the latest fixes
be committed and pushed to staging first; further release work now follows that order.
This task does not deploy the Oracle service; older deployment notes below are historical.

- Fixed the shared sprite archive/restore copy for Node 26, retaining exclusive
  destination creation and no-overwrite checks. The full unit run passed 352 suites,
  with 4,634 tests passing and two skipped. The server suite passed 1,409 tests;
  a further ONNX/Protobuf compatibility test passed separately.
- Updated compatible dependencies and synchronised npm and Bun 1.3.14 lockfiles.
  The audit has zero high or critical findings and eight moderate dependency findings
  remain. Do not describe this as a clean security audit.
- Root lint, changed-test lint with zero errors, frontend build, asset budgets and
  whitespace checks pass. Desktop 1280x900 and touch 393x852 migration checks passed
  all 24 cases. Six further glossary, Story and native-workspace cases passed after
  correcting stale test fixtures and the intentional phone header expectation.
- The release browser workflow now explicitly prepares disposable data and divides
  the full suite between eight isolated runners. Its complete remote result is still
  required; local focused checks are not a claim that every browser test passed.
- Android implementation and local acceptance are complete. The embedded Node 24 server
  passed startup, private authentication, background availability, process-death and
  APK-reinstallation data checks on Android 11 and 15 emulators. Native document-picker
  import and PNG export preserved the exact character data. An update to a different
  payload retained the imported card, generated reply, server preferences and custom
  global extension; a name collision was preserved in the account's Files backups.
  Final debug lifecycle checks passed on Android 11 and 15, and the actual signed
  release APK reached its fully loaded Home screen. Both release signatures and APK
  alignment verify; all packaged native LOAD segments use 16 KiB alignment. Android
  lint has zero errors and seven warnings. Signing material is backed up outside Git.
  No APK has been published. Physical ARM devices and iOS/WebKit remain unverified.
- The pre-release Agent review restores bundled CYOA and skill-check rows as real
  accessible buttons after sanitisation, both in replies and companion notes. Click,
  touch and keyboard insert once into the draft without sending. All four full-app
  choice cases and six companion DOM cases passed, with desktop and phone screenshots
  inspected and 44-pixel choice targets checked.
- Paw sounds now sit in the outer composer, above the nested control layers. All five
  browser cases passed paint order, position, busy sending and Stop-button checks,
  including simulated Safari keyboard coordinates. This is not direct iOS verification.
- Agent refreshes now visit displayed messages rather than searching the whole chat.
  In the same synthetic 10,000-message browser test with 24 displayed, seven-sample
  median refresh time fell from 1,154 ms to 9.6 ms; lookups fell from 10,000 to 24.
  Loading older messages still decorates their choices. The broader startup review
  removed an unnecessary extension prefetch pass, including the unused Kokoro engine;
  that pass accounted for 100 requests and 1.63 MiB of encoded response bodies.
- After these changes, all 352 unit suites pass (4,635 tests, two skipped), root lint,
  changed-test lint, budgets and production build pass. The unchanged server suite's
  earlier passing result remains applicable. Old browser fixtures now acknowledge
  settings revisions and use current character controls; all three touch-editor cases
  pass. The startup smoke checks actual static assets, excludes retained-job API polling
  from its stability wait, and no longer truncates timings at 1,000 entries. Its corrected
  case passes separately. All 19 Agent workspace and full companion-interface cases
  pass, including saved setups, failed saves, retry, and widths from 320 to 1280 pixels.

The reviewed web fixes were committed and pushed to staging as `4176c8d41` before
further main changes. The Android source follows on staging. Main still points to
the earlier preparation commit; there is no release tag or published APK yet.

Next: finish the remaining remote browser checks, publish the verified main release, then advance staging
to 1.0.1. Keep signing material and generated artefacts
out of Git. Reuse the passing common-code checks while those files stay unchanged.

## Status and authority

The full migration's thirteen stages are implemented and verified locally; deployment remains a separate owner decision. The Oracle VM runs `staging` up to `9e87a12`, which contains verified Stages 1-9 and was deployed on 26 September 2026; Stages 10-13 have not been deployed. Small, coherent local checkpoint commits are authorised within stages. They record implementation progress and are not reviewed stage completion. Do not push, deploy, or commit credentials, runtime data, generated builds or test artefacts without an explicit request. Stage 10 onwards is developed in a separate clone on the VM, `/srv/projects/Neconyan`, whose push URL is disabled; the live checkout in `/home/ubuntu/Neconyan` self-updates from GitHub and must never be edited, tested or committed in.

Current workflow: the owner-selected session model plans and implements the whole current stage itself, without separate planner or implementer agents or model switching. Once the complete stage is implemented and validated, the same model performs one stage-end self-review of the whole stage, including every checkpoint commit. Separate reviewer agents require an explicit user request for that task. Findings are batched into one correction pass; follow-up review covers only the corrections and affected callers. After two failed reviews, reassess the shared cause with failing reproductions. A stage is accepted only after its findings are resolved and final verification passes. Earlier provider lineups and per-checkpoint review wording below are historical.

The goal is server ownership of accepted workflows, authoritative state, scheduling, cancellation, recovery and completion writes. Server provider calls alone are insufficient. WebLLM and bundled browser Kokoro are the only approved browser-only exceptions so far. Their controls say to keep the page open. Do not silently replace those providers.

Read the repository instructions, product and design documents, the phase checklist and the ownership audit before changing code. Preserve this checkpoint; do not restart the audit or create another competing job system.

## Current checkpoint: Stage 13 remaining application and final audit (verified)

- Stage 13 is accepted locally on top of Stage 12 at `5eedc53`. Implementation, one whole-stage self-review, batched corrections and correction-only follow-up are complete. Nothing from Stages 10-13 is pushed or deployed.
- A shared permanent record store (`src/jobs/operation-records.js`) now backs both Labs and the new application workflows under `/api/operations`, on the existing job runner. Records, reservations and local publication evidence sit outside imported or reset user data and outlive job pruning. Unknown provider outcomes are never re-sent automatically; explicit recovery only finishes recorded local writes.
- Moved to the server as whole accepted workflows: manual and automatic chat translation, vector indexing, search, purge and the vector part of native Roleplay replies (with WebLLM as a page hand-off step), storage maintenance reports and reviewed deletions, chat archive inventory, search, export and organisation, account backup, confirmed account reset, folder/ZIP/extension imports, chat backup cleanup, custom CSS generation, background (quiet) and raw prompts for supported shapes, Time Machine 'Snapshot everything', and ordinary group turns through the existing native group family. Meower receipts are archived before any reset deletes user data. BotSearcher replacement and delete now repeat the revision check inside the host write lock. The old page-owned HTTP routes for these workflows answer 409 and point at the native job.
- Retired Stage 10 leftovers: the page raw Conversation helper and `binding/generate` route, page image and schedule helpers and their constants. Agents and Pawthfinder no longer re-send a request whose result is unknown, and the Connection Manager command only retries without streaming after a definite refusal before any text arrived.
- The review found two issues, both corrected: the reset confirmation reply returned the private operation record, and the page could send reply limits the server refuses. Settings reset and snapshot restore were confirmed to finish inside one synchronous server request, so they stay as they are.
- Checks passed: 351 Jest suites (4,608 passing tests, 2 skipped, 1 snapshot), 1,405 Node tests, root lint, frontend budgets (17 blocking stylesheets at 1023.8 KiB, 24 startup scripts at 2214.9 KiB) and whitespace. Tests-folder lint keeps its 183 existing errors and adds none. Serial disposable Chromium runs at 1280x900 and 393x852 with touch passed: translation 4/4, vectors 4/4, archive, maintenance, backup and reset 8/8, imports 6/6, group turns 2/2 and the retired Conversation route 1/1. Providers were local fixtures. iOS behaviour is inferred because WebKit cannot run on this machine.
- Remaining page-owned work, recorded deliberately: WebLLM and browser Kokoro; Quick Reply auto-run chains (arbitrary user scripts on page events; the native World Info Quick Reply subset stays server-side); quiet and raw prompts that use quiet-to-loud, prefill, schemas, a named API, temperature, instruct overrides, message arrays or group chats; group swipe, continue, impersonate and quiet turns; the Token Ledger, which records only page-assembled requests; Time Machine per-item captures and restores; and the BotSearcher bulk intake queue, where each card is its own conditional write. An identical quiet or raw prompt whose earlier result is unknown reports that saved error rather than being re-sent.

### Stage 13 continuation entry points

- Shared records and runner: `src/jobs/operation-records.js`, `src/operations/store.js`, `src/operations/jobs.js`, `src/endpoints/operations.js`, `public/scripts/operations-client.js`, `public/scripts/labs-client.js`.
- Workflows: `src/operations/*.js` (translation, vectors, maintenance, archive, account backup/reset/import, backup deletion, custom CSS, quiet and raw generation, Time Machine), `src/generation/roleplay-vectors.js`, `src/meower-retirement.js`, `src/account-reset-content.js`, group acceptance in `src/generation/roleplay-acceptance.js`.
- Tests: `tests/application-*.node.js`, `tests/application-*.e2e.js`, `tests/account-reset.node.js`, `tests/roleplay-vectors.node.js`, `tests/roleplay-group-acceptance.node.js`, `tests/roleplay-group-native.e2e.js`.

## Historical checkpoint: Stage 12 Labs (verified)

Stage 12 is accepted locally on top of Stage 11 at `220ba45`. Its single whole-stage self-review, batched corrections and correction-only follow-up are complete. Continue with the full Stage 13 application migration and final audit. Nothing has been pushed or deployed.

- The existing job runner now owns Distiller, LoreStitch, World Info Lab and Prompting Lab workflows. Permanent account-scoped Labs records live outside imported user data. They retain captured inputs, proposals, results and publication evidence after job pruning. Normal records reserve 16 MiB before acceptance; suite transfers reserve 64 MiB, within a shared 512 MiB limit. Exhaustion refuses new work without deleting evidence.
- Distiller captures saved chat text and produces retained proposals. LoreStitch transformations, World Info scans, health checks, batch previews and saved test replays run on the server. Lorebook and character-test proposals require a separate reviewed apply with source-version checks. Interrupted local publication retains physical write evidence and has an explicit recovery control; it cannot start another provider request.
- Prompting Lab captures saved cards, personas, templates, connection profiles, lorebooks and read-only Mewmory snapshots. Native suites compile and measure prompts, compare baselines and publish run records. Comparisons, analyses and multi-turn scenes retain each known provider result. Preset publication, suite transfers, embedded character tests and record maintenance have native completion writes. Old scene replies remain visible until replacements are saved. Unknown provider outcomes never repeat automatically.
- Browser controls submit, observe and read retained results. Closing a page detaches observation; Stop requests durable cancellation. Late cancellation still records a known completed write. Saved-result controls work independently of the submitting page, and recovery requires permanent local publication evidence. The original browser-only WebLLM and Kokoro exceptions remain part of the full migration contract.
- Non-browser verification passed: 349 Jest suites, 4,620 tests passing, 2 skipped and 1 snapshot; all 1,319 Node tests; root lint, frontend budgets and whitespace. Changed-file comparison found no added production lint errors. Tests-folder lint retains the same 183 existing errors. Budgets remain 17 blocking stylesheets at 1023.8 KiB and 24 startup scripts at 2210.5 KiB.
- All 18 serial disposable Chromium acceptance cases pass at 1280x900 and touch 393x852. The initial run passed 16; the two World Info review/replay/health cases passed after correcting settings refreshes that detached observation or blocked review of a retained result. Their regression forces a refresh both during observation and after completion. Coverage includes closed-page Distiller proposals and reviewed writes, LoreStitch, World Info scans/batches/saved tests/health, prompt suites, preset publication, suite transfers, reviewed character tests, multi-turn scenes, comparisons, retained readback and Stop after reopening. Providers were controlled local fixtures. WebKit is unavailable, so iOS behaviour is inferred from Chromium.

### Stage 12 continuation entry points

- Admission, permanent records and recovery: `src/endpoints/labs.js`, `src/labs/jobs.js`, `store.js`, `books.js`, `recovery.js` and `public/scripts/labs-client.js`.
- Native computation and captured sources: `src/labs/compute.js`, `compute-worker.js`, `sources.js`, `distill.js`, `world-info*.js` and `prompting-*.js`. Shared prompt assembly, lore macros and read-only Mewmory helpers remain in their existing generation and memory modules.
- Browser callers: Distiller, World Info Lab and Prompting Lab under `public/scripts/extensions/third-party/`, plus `public/scripts/neconyan-lorebook-tools.js` and the shared entry defaults in `public/scripts/world-info-entry.js`.
- Acceptance: `tests/labs-jobs.node.js`, `tests/labs-client.test.js`, `tests/labs-scene-replacement.test.js` and `tests/labs-native.e2e.js`. The disposable browser fixture permits a 60-second initial application boot for Labs; interaction timeouts remain 20 seconds. This accommodates the source-mode module load and is not a production performance claim.

## Historical checkpoint: Stage 11 Meower (verified)

I have completed Stage 11 locally, building on Stage 10 and the subsequent owner changes already present at `4af51fb`. Meower refreshes, character profiles and persona profile drafts now finish on the server after every page closes. Stages 12 and 13 remain authorised and unfinished. Continue with Labs, then the remaining application and final audit. Nothing from this stage has been pushed or deployed.

- Native `meower.refresh` and `meower.profile` jobs capture a saved session, character cards, persona and scenario notes, connection, feed epoch and once-selected participants. A selected connection that is unavailable refuses precisely instead of switching providers. Saved chat profiles keep Meower's reasoning overrides without applying unrelated preset controls; saved text profiles keep its no-preset/no-instruct request. Active connections require the saved settings acknowledgement and use the captured character/persona macro context. The page contributes only bounded scene text, local time and an optional topic.
- The worker owns profile generation, incremental or batch activity, native Quick Image Gen images, interaction reconciliation, follows, strangers, trends and refresh time. Persona generation returns a saved draft for review; character profile writes compare their original profile snapshots. A changed or deleted session/feed epoch stops the write, while unrelated manual feed edits survive. Definite image failures can save text-only activity; unknown provider outcomes and failed image publication retain recovery evidence rather than paying again.
- Native and browser writes share the existing Meower write queue and physical store lock. Private permanent submission and unit receipts are published atomically with their feed/profile writes, survive job/artifact pruning and post deletion, and cannot be removed by a browser store upload. Receipt capacity is reserved before acceptance and on subsequent store writes; exhaustion refuses new work without evicting evidence. Frozen provider inputs, saved results, deterministic row IDs and materialised activity prevent a restart from selecting a new cast, paying twice or restoring a deliberately deleted post. Paused acceptance can recover its plan before dispatch.
- The page submits and observes, merges saved snapshots without discarding unsaved edits, and reads the saved result for its summary. Closing or switching the workspace detaches observation. Only Stop cancels the server job, and a failed cancellation is reported as unconfirmed. Reopening running work exposes Stop again. Lost submission or result responses retain the same operation, including distinct character-profile targets, rather than starting another paid request. Meower's existing carryover remains a page prompt addition.
- I completed one whole-stage self-review, batched its findings into one correction pass and then checked only corrections and affected callers. Corrections included receipt reservation and account checks, saved text and macro parity, image-write failure handling, retained browser operation identity, Stop reporting, reattachment and the snapshot merge call. The final browser checks exercise reading a completed result again as well as server completion while every page is closed.
- Final checks: 347 Jest suites passed, with 4,608 tests passing, 2 skipped and 1 snapshot; all 1,285 Node tests passed. All seven serial disposable Chromium cases passed at desktop 1280x900 and touch 393x852: refresh plus image, profile generation, reopening without another provider call, Stop after reopening and an actual serving-process kill/restart with an unknown provider result. Root lint, changed/new-file lint and whitespace checks passed. The separate tests-folder lint reports 183 existing errors; comparison of modified legacy tests found no added errors. Frontend budgets passed at 17 blocking stylesheets totalling 1023.8 KiB and 24 startup scripts totalling 2210.5 KiB. Providers were controlled local fixtures. WebKit is unavailable, so iOS behaviour is inferred from Chromium.
- Stage 13 must include Meower's receipt preservation in the application-wide import/reset audit. The existing physical store lock is never stolen automatically after a process dies while holding it. These are explicit storage boundaries, not permission to replay an unknown outcome.

### Stage 11 continuation entry points

- Native admission and execution: `src/endpoints/meower.js`, `src/generation/meower-plan.js` and `src/generation/meower-jobs.js`. Parser, startup recovery and generic-job refusal: `src/server-main.js`, `src/server-startup.js` and `src/endpoints/jobs.js`.
- Shared store and permanent receipts: `public/scripts/extensions/third-party/Neconyan-Hopper/server/index.js` and `server/job-receipts.js`.
- Browser submission and observation: the extension's `src/native-jobs.js`, `src/api.js`, `src/storage-client.js` and `src/ui.js`. Shared saved-profile request options: `src/generation/profiles.js`, `service.js` and `text-request.js`.
- Verification: `tests/meower-jobs.node.js`, `tests/meower-native-client.test.js`, `tests/meower-native.e2e.js`, `tests/neconyan-native-storage.test.js` and `tests/generation-profiles.node.js`.

## Historical Stage 10 remaining manual Conversation work (verified)

I have completed Stage 10 locally, on top of verified Stage 9. Every manual Conversation helper that asks a model for text now runs as a native server job and saves its own result, so closing the page after pressing a button no longer loses or half-applies the work. Stage 10 is not deployed. Stages 11-13 remain authorised for continuation. Do not push.

- Regenerate and Rewrite (polish) are one job type, `conversation.rewrite`, accepted by `POST /api/neconyan-conversation/rewrite/submit`. The page still builds the prompt, but the server checks it, binds the captured connection, pays once, caches the paid text in a `reply` artifact before writing, and then replaces the message text in one receipt-protected write. For Regenerate the same write stores the command metadata and applies any reminder or status command from the new reply. The write depends only on the messages the rewrite used (the target message, and for Regenerate the history before it), so an unrelated new message or reaction no longer throws away a paid result, while an edit or deletion of those messages keeps the original reply and never pays again.
- Selfies are `conversation.selfie`, accepted by `POST /api/neconyan-conversation/selfie/submit` from the quick action, the `/selfie` command and a character's selfie request. The server writes the image prompt, renders the picture through the account's Quick Image Gen settings, writes a caption (with the old stock caption when the caption request is definitely refused), narrates it through saved speech and posts it as the character or group partner. The picture is saved as an artifact before posting, so a restart or a failed caption never pays for a second image. An unknown caption outcome keeps the picture and waits for an explicit retry. The pending image bubble's Stop button cancels the server job. Selfies no longer require automatic images to be switched on, and a second manual selfie is no longer refused while one is running.
- Generate schedule submits the existing `conversation.schedule` job and no longer writes anything in the page. A hand-edited schedule is normalised and saved by the server as a version-checked write through the same route with a `schedule` field. Group schedules were previously written onto the group thread, where neither the page nor the server ever read them; they are now saved on the character's own store and update the owned group's pacing. Legacy file-backed groups keep their pacing unchanged, which is a documented residual.
- The browser completion writers these helpers used (`postCharacterReply`, `generateSelfieFromContext` and the rest of the page reply path) are deleted. A page that stops watching a helper job reports that the server is still working instead of reporting a failure.
- Provider refusals are now classified. A definite refusal (HTTP 4xx except 408, 503 and 529) settles the provider step as a known outcome, so the job is `failed` and an explicit retry may send again; 500, 502, 504, network errors and missing statuses stay unknown and `interrupted`. The OpenAI-compatible chat path keeps the upstream status behind its safe client status for this purpose; other chat sources that report a bare 500 remain unknown, which is conservative. An explicit retry (`POST /api/jobs/:id/retry` and the Conversation family retry) now clears the unknown-outcome markers it is deliberately overriding; nothing retries automatically.
- Saved speech fails softly: a definite speech refusal or a response that is not audio saves the reply text with failed narration instead of failing the whole reply, and replays the failed result without asking again.
- The six durable browser failures that pre-dated Stage 9 are fixed: the reminder retry (the definite 503 is now `failed`), the two-tab narration and Stop cases (the test's audio URL filter predated saved speech at `/api/jobs/<id>/audio/<artifact>`), unknown speech after a crash (explicit retry now clears the recovery markers) and speech returning an error or HTML (text is delivered with failed narration).
- Stage 7 follow-ups: items a-h in 'Preserved Conversation integration checkpoints' were re-checked against their tests and the durable browser run. The one gap found, selfie captions not being narrated, is closed.
- Stage-end self-review findings, corrected in one pass: an unknown caption outcome fell back to the stock caption and would then have blocked narration; a schedule job the page stopped watching was reported as a failure; the new manual-helpers browser suite ran under the default 30-second test timeout.
- Final checks: the full Jest suite passed 343 suites with 4,568 tests passing, 2 skipped and 1 snapshot (run with an 8 GiB heap because the default heap ran out on this VM). The full Node suite passed 1,257 of 1,257. Frontend budgets are unchanged at 17 blocking stylesheets totalling 1022.9 KiB and 24 startup scripts totalling 2198.8 KiB. Disposable Chromium checks at 1280x900 and at 393x852 with touch passed all six new manual-helper tests (Regenerate and Rewrite, schedule generation and hand edit, selfie), every formerly failing durable test on both viewports, and all eleven regeneration-area durable tests; four of those eleven first failed at the fixture's 20-second first page load while the Node suite shared the four cores, and passed when rerun on a quiet machine. Lint of the changed files reports no errors and `git diff --check` is clean. All providers were local fakes. WebKit cannot run here, so iOS behaviour is inferred from Chromium. Root lint still needs the missing `eslint-plugin-jsdoc`.
- Not part of this stage: Meower, Labs and the remaining application (Stages 11-13). `POST /api/neconyan-conversation/binding/generate` and several browser image and schedule helpers now have no product caller and are left for the Stage 13 audit: `generateConversationRaw`, `generateConversationImage`, `buildCharacterImagePrompt` and `getCharacterImageDetails` in `media.js`, `stripSpeakerPrefix`, `markImageGenerated`, `getImageCooldownRemainingSeconds`, `saveStoredSchedule` and `SCHEDULE_GENERATION_RESPONSE_TOKENS`.

### Stage 10 continuation entry points

- Rewrite: `src/generation/conversation-rewrite.js`; browser caller `submitConversationRewrite` in `public/scripts/neconyan-conversation/generation.js`, used by `regenerateConversationMessage` in `timeline-render.js` and `handleCharacterMessagePolish` in `interface.js`.
- Selfie: `src/generation/conversation-selfie.js` with `renderConversationImage` in `src/generation/conversation-images.js`; browser caller `requestConversationSelfie` in `generation.js`.
- Schedule: `acceptConversationSchedule`, `applyConversationSchedule` and `saveEditedConversationSchedule` in `src/generation/conversation-maintenance.js`, `normalizeEditedSchedule` in `public/scripts/neconyan-conversation/schedule-utils.js`, browser callers in `schedule.js`, `chrome.js` and `settings-panel.js`.
- Anchor-scoped writes: the `verify` option of `commitConversationEffect`, `appendConversationJobMessage` and `assertConversationEffectSource`, and `applyConversationJobCommands`, in `src/generation/conversation-effects.js`.
- Provider refusal and retry: `isDefiniteProviderRefusal` and `providerRefused` in `src/jobs/artifacts.js`, `explicitRetryRecovery` in `src/jobs/store.js`, `failSoft` in `generateSavedSpeech` (`src/generation/speech-jobs.js`).
- Crash recovery for paused helper jobs: `src/generation/conversation-worker.js`; reserved job types: `src/endpoints/jobs.js`; page reattachment: `OBSERVED_ROOT_TYPES` in `public/scripts/neconyan-conversation/native-jobs.js`.
- Disposable verification: `tests/conversation-rewrite.node.js`, `tests/conversation-selfie.node.js`, `tests/conversation-maintenance.node.js`, `tests/speech-jobs.node.js`, `tests/jobs.node.js`, `tests/neconyan-conversation-manual-helpers.e2e.js` and `tests/neconyan-conversation-durable.e2e.js`.
- `tests/roleplay-transactions.node.js` no longer compares file access times, which this VM's filesystem refreshes on read; those three cases failed on the untouched Stage 9 commit here.

## Historical Stage 9 named Roleplay workflows and browser cutover (verified)

I have completed Stage 9 locally, on top of verified Stage 8. A migrated Roleplay control now names one server workflow, hands over only what the user typed or what a saved extension had already written down, observes the accepted job and adopts the durable result. Story, Guided and Deep Swipe own real server semantics, private asides are sampled by the server from a stated fact, and a reopened page reattaches to accepted work without submitting anything again. Neither Stage 8 nor Stage 9 is deployed: the Oracle VM still runs committed Stages 1-7. Provide a copyable handover prompt for Stage 10. Stages 10-13 remain authorised for later continuation. Do not push.

- The server owns the whole named vocabulary: `roleplay.reply`, `roleplay.continue`, `roleplay.swipe`, `roleplay.correct`, `story.passage`, `guided.response`, `guided.swipe`, `guided.correction`, `deep-swipe.reply` and `deep-swipe.user`. `src/generation/roleplay-workflow-named.js` maps each name to one effect, one anchor rule and one prompt slot, and refuses an unknown name, a missing or extra instruction, a guided or Story prompt that does not match the saved inject, a macro the server cannot substitute and a tampered record before any paid work. The four plain controls keep the saved automatic swipe and continuation policy, frozen at admission exactly as in Stage 8, so a plain send on the server path loses nothing the browser used to do after it. Story, Guided and Deep Swipe never capture that policy, so each is exactly one bounded model turn. A Deep Swipe instruction is published on every turn, ahead of any saved tool history.
- A new `alternative` effect joins the Stage 8 effect set for Deep Swipe: it appends one more swipe and one more `swipe_info` entry to the anchored message and leaves `swipe_id`, `mes` and the message's own metadata untouched, so an alternative never hides the text the user was reading. Its prompt window excludes the anchored message, which is what makes it a new answer to the history before that message.
- `POST /api/roleplay/workflow/submit` accepts a named workflow natively, because generic `POST /api/jobs/submit` refuses every `roleplay.*` and `media.*` type. The server reads the saved chat under the account lock, resolves the anchor itself and refuses a caller whose index or message revision disagrees, captures the acknowledged active connection, reserves capacity, records its permanent receipt and releases one paused job. A named workflow refuses a group turn, and a group turn refuses `alternative`, so neither pays for a workflow it cannot finish. `GET /api/roleplay/workflow/receipt?key=` reads the receipt back by account and operation key alone, which survives the job it describes being pruned.
- The browser takes one decision, in one place. `willRunNativeRoleplayWorkflow` in `public/script.js` is the only owner of the refusals, so the host's destructive browser steps and the native workflow cannot disagree: a migrated regenerate or swipe skips the host's delete-then-regenerate entirely and keeps the old text until the server's own journalled replacement is durable. `Generate` still runs `processCommands`, consumes the composer, saves the user message and emits its own start and end events, so slash commands, attachments, the active-connection acknowledgement and the busy markers behave exactly as before. `/ask` and the logprobs helper ask for the browser path explicitly, because they read the provider's own reply.
- A lost submission response keeps its whole payload and key, so an identical retry replays instead of paying twice; a refusal is final and never falls through to a second paid call; an accepted job whose outcome is unknown stays unknown and is read back from its receipt instead of being regenerated. A host stop cancels the accepted job, the host reloads the chat the server wrote rather than merging a local guess, and the finished event carries the server's own result facts, including the Story cut and the Deep Swipe index.
- Extensions adopt those semantics instead of keeping their own browser surgery. Story Mode records its cut and its undo state from the saved result after the server's write, with no local pre-cut and no second write. Guided Generations submits its filled template as one guided prompt at the saved depth, role and scan setting, so the browser never injects, truncates or edits a message. Deep Swipe submits its own prompt and the message the user chose as one unselected alternative. Guided Impersonate stays browser-owned and is documented as such, because it writes a user text-box message rather than a model chat write. Story Mode's rules and direction are read from the page's own extension prompts, which is where Story Mode writes them.
- Page-only prompt additions travel with the workflow. `capturePagePrompts` resolves every extension prompt the server cannot rebuild itself, for example Dialogue Colours (whose interceptor is run first so its prompt is current), a summary or an `/inject` value, into at most 32 sorted, macro-free entries with position, depth and role, capped at 120 KiB. The server re-validates and hashes them into the named record (at most 32 entries and 128 KiB) and publishes them on every turn as `page_<key>` contributions, which cannot replace a protected slot. Keys the server rebuilds itself, such as the author's note, persona description, depth prompts and World Info outlets, are not sent. An addition that cannot travel exactly keeps the whole generation on the browser path: a non-empty Agent, Pathfinder or vector prompt, a scan-enabled inject, a failing filter, an unresolved macro, enabled vector retrieval or any other generation interceptor. A committed regenerate or swipe refuses instead, because the host has already kept the old reply for a server replacement. The built-in helper assistant also stays on the browser path, because its help reference and tools are added in the page.
- Private asides are now native events. The browser states only the fact, `POST /api/neconyan-conversation/aside/event` rolls the sample, chooses the recipient from the saved group members and the solo thread, and reuses the existing acceptance for the cooldown, activity, busy check, occurrence key and permanent receipt. Roleplay reactions stay opt-in exactly as before: only a solo thread or group member whose saved settings enable the thread and Roleplay reactions can be chosen, and opted-out members are filtered out before any choice is made. A rendered message samples at the same 18 per cent for solo chats and groups, with the same 65 per cent speaker preference in a group. This narrows the earlier browser behaviour deliberately in one way: a mention answers the first eligible member the saved message names rather than every mentioned member.
- I reviewed the complete Stage 9 diff and batched the findings into one correction pass, then reviewed only the corrections and their callers: an anchor kind that captured no anchor at all, a replacement workflow that could never prove its own result, a continuation anchor that could not follow a user block, a misplaced generation funnel that would have broken slash commands and dropped the user's own text, a refused workflow that fell through to a second paid call, an aside event key that overflowed the server's key limit, and a missing throw in the new event's owner check. The disposable browser run then exposed four more, corrected the same way: every plain send was refused because the composer check ran before the host had saved the user's text, a settings save still queued in the page made the acknowledgement unreadable so nothing was submitted, Story Mode's prompt was read from a place Story Mode never writes, and plain controls had silently dropped the saved automatic policy. The prompt-order browser suite, now served by the server path, exposed three more: the World Info binding hashed the whole settings file, so a routine page save between acceptance and the model turn (save counters, mirrored browser storage, the Conversation store) failed the reply safely but left the user with nothing, which `roleplaySettingsHash` now fixes by ignoring only that bookkeeping while every setting a prompt reads still stops the turn before paying; the page now saves its settings before each submission and retries a save it cannot finish yet a bounded number of times; and the server aside port had lost the opt-in and the sampling roll for solo chats, which fired an unrequested private message after an ordinary reply. A final audit found that page-only prompt additions such as Dialogue Colours would have been dropped on the server path, which the page-prompt contract above now carries or refuses.
- Final checks: 342 Jest suites, 4,563 passed tests and two skipped tests, one snapshot; 1,237 Node tests; frontend budgets (17 blocking stylesheets at 1022.9 KiB, 24 startup scripts at 2198.8 KiB); whitespace; changed-test lint across the twelve Stage 9 test files with zero errors. The serial disposable Chromium run of `tests/neconyan-roleplay-workflow-browser.e2e.js` and `tests/neconyan-roleplay-prompt.e2e.js` passed 8 of 8 at desktop 1280x900 and touch 393x852: the named reply completes once, closes its page and reopens without another provider request, a failed workflow keeps the saved chat and never generates twice, and the native server prompt matches the exact text-instruct and custom-depth prompt orders the browser used to send. The combined `tests/neconyan-server-workflow.e2e.js` and `tests/neconyan-conversation-durable.e2e.js` run finished 143 passed and 6 failed; all four server-workflow cases passed, and the six durable failures (reminder retry at line 109, two-tab narration at line 152 on both viewports, unknown speech after a crash at line 310, speech returning HTML at line 328) failed the same way on the Stage 8 commit plus the uncommitted Oracle performance patch without any Stage 9 code, and the first also on the Stage 8 commit alone, so they pre-date this stage. Stage 10 fixed all six.
- Storage boundary: every official writer still takes the per-account lock. The publisher does not promise an atomic filesystem compare-and-swap against a writer that ignores the lock after the final check. Providers were controlled local fixtures. WebKit was unavailable, so iOS behaviour is inferred from Chromium. The repository lint script cannot run on this machine because the root ESLint configuration needs `eslint-plugin-jsdoc`, which is not installed here; the changed files were checked with the project's own ESLint and the tests configuration instead.
- Not part of this stage: Conversation regeneration, polishing, schedule controls and selfie coordination with native completion writes; Meower; Labs; and the final audit. Those belong to Stage 10 and later. Group turns still start from the browser's own group controls and generate in the page, and chats whose prompt additions cannot travel (see above) still generate in the page as before.

### Stage 9 continuation entry points

- Named semantics, acceptance and receipts: `src/generation/roleplay-workflow-named.js`, `src/generation/roleplay-acceptance.js`, `src/endpoints/roleplay.js` and `readNativeMediaJobResultForOwner` in `src/generation/media-jobs.js`. The effect layer is `src/roleplay-jobs.js`; the root workflow is `src/generation/roleplay-workflow.js`.
- Native aside events: `src/generation/conversation-aside-events.js` with `readConversationAsideEventSource` in `src/generation/conversation-roleplay-source.js` and the route in `src/endpoints/neconyan-conversation.js`. The browser states the fact in `public/scripts/neconyan-conversation/auto-engine.js` and `init.js`.
- Browser caller: `public/scripts/neconyan-conversation/roleplay-workflows.js`, the `willRunNativeRoleplayWorkflow` funnel in `public/script.js`, and `initNativeRoleplayWorkflows` for reattach on load, on tab focus and when the Roleplay account binds.
- Disposable verification: `tests/neconyan-roleplay-workflow-browser.e2e.js`, `tests/neconyan-roleplay-workflows.test.js`, `tests/roleplay-workflow-named.node.js` and `tests/conversation-aside-events.node.js`, with the existing `tests/neconyan-server-workflow.e2e.js` and `tests/neconyan-conversation-durable.e2e.js`. The browser fixture requires `NECONYAN_CONVERSATION_TEST_DISPOSABLE=1` and starts the real server with `NECONYAN_SUPERVISED=1`.
- Local evidence logs: `/tmp/opencode/stage9-final-jest2.log`, `/tmp/opencode/stage9-final-node.log`, `/tmp/opencode/stage9-prompt-browser4.log`, the combined durable run and `/tmp/opencode/stage9-baseline-failures.log`. These are disposable evidence, not deployment inputs.
- The World Info settings binding is `roleplaySettingsHash` in `src/roleplay-store.js`; every whole-file settings comparison in World Info, the automatic policy, Agent drafts and Quick Image Gen uses it.

## Historical Stage 8 whole-Roleplay execution (verified)

I have completed Stage 8 locally, on top of verified Stage 7. One saved progressive workflow now carries a whole accepted Roleplay turn: model turns, bound tool children, automatic swipes, continuations and group speakers, with native completion. Stage 8 is not deployed. The Oracle VM still runs committed Stages 1-7. Stages 9-13 remain authorised for later continuation. Do not push.

- A private root workflow admits itself once with a permanent media receipt, then progresses through indexed `roleplay.candidate` children that are attached to the parent in one ledger write before release. A candidate saves its result without writing chat, so the old reply, its selected swipe and unrelated history stay intact until one journalled protected write publishes the final text. That write is journalled as `writing` before it happens and closed only after the current chat is proved equal to the last owned write.
- A model tool call becomes a real child job attached to the root, and the root resumes the model with a complete, server-proven assistant function-call and tool-result pair. A child that changes a book, Agent, preset, character or the chat proves its own permanent physical effect, and only that proof lets the root recapture the protected source and bound World Info for the next turn. Several tool calls in one model reply progress in order, each with its own proof, and a read-only result changes nothing.
- Automatic swipes and continuations are frozen from saved settings at admission and decided before the next paid turn. A rejected reply is kept as an earlier swipe in the final write, with its own saved decision, instead of being discarded. Continuations assemble into one final message, and previous selected swipes are never rewritten. The saved decision is read and verified before anything is recomputed, so a restart cannot change an accepted answer.
- Group turns freeze their speakers, order, per-speaker model override, context instruction and generation id under the account lock. Each complete speaker is published in its own journalled write, and the next speaker starts from a source proved to be the previous speaker's own write. Cancelling a parent stops its queued children; a first speaker that already completed durably stays completed.
- I reviewed the complete Stage 8 diff and batched six correction findings into one pass: decisions recomputed before their saved value was read, no proof that the chat still matched the final owned write, missing 64 MiB chat and Companion capacity admission checks, a catastrophic-backtracking risk in the saved automatic-swipe blacklist, an unsafe cache copied from the performance patch, and a per-candidate tool history limit too small for a progressive workflow. The correction-only follow-up re-read each corrected path and its callers and found no further reproduced failure.
- Final checks: 341 Jest suites, 4,539 passed tests and two skipped tests, one snapshot; 1,219 Node tests; frontend budgets; whitespace; changed-test lint across the five Stage 8 test files with zero errors. The serial disposable Chromium run passed 16/16 at desktop 1280x900 and touch 393x852, with every page closed for native work, the actual serving process killed and restarted, and reopened without another provider request. Providers were controlled local fixtures. WebKit was unavailable, so iOS behaviour is inferred from Chromium. The repository lint script cannot run on this machine because the root has no ESLint install and the resolver reaches ESLint 10, which refuses the repo's legacy config; the changed files were checked with the project's own ESLint 8.57.0 instead.
- Not part of this stage: a production browser Roleplay caller, real submit and observe controls, reopen-without-replay in the UI, and the named Story, Guided and Deep Swipe workflows. Those belong to Stage 9. Private admission is the only path that starts a Stage 8 workflow today.

### Stage 8 continuation entry points

- Root workflow, candidates and protected publication: `src/generation/roleplay-workflow.js`, `src/generation/roleplay-workflow-{records,alternatives,capacity}.js`, `src/roleplay-jobs.js` and `src/roleplay-store.js`. Candidate workers live in `src/generation/roleplay-execution.js`; family attachment and waiting recovery are in `src/jobs/store.js` and `src/jobs/runner.js`.
- Progressive sources: `src/generation/roleplay-workflow-lineage.js` and `readNativeMediaJobProof` in `src/generation/media-jobs.js`. Group selection and automatic decisions: `roleplay-workflow-groups.js` and `roleplay-workflow-policy.js` with `roleplay-workflow-filter-worker.cjs`. Per-call tool admission: `src/generation/roleplay-tool-dispatch.js`.
- Disposable verification: `tests/neconyan-server-workflow.e2e.js` plus the native workflow, group, candidate and capacity cases in `tests/roleplay-workflow*.node.js`. The browser fixture requires `NECONYAN_CONVERSATION_TEST_DISPOSABLE=1` and starts the real server with `NECONYAN_SUPERVISED=1`.
- Local evidence logs: `/tmp/opencode/stage8-final2-jest.log`, `/tmp/opencode/stage8-final2-node.log`, `/tmp/opencode/stage8-test-lint.log` and `/tmp/opencode/stage8-final2-browser.log`. These are disposable evidence, not deployment inputs.

## Historical Stage 7 tools, Agents and generation hooks (verified)

I have completed Stage 7 at local implementation commit `fa5050578`, on top of verified Stage 6. Stages 1-7 are reviewed, verified and deployed to the Oracle VM at the committed documentation checkpoint `93dba912e`. Stage 8 is now verified locally and un-deployed; Stage 9 is next. Stages 9-13 remain part of the full migration, but they were not part of this deployment. Do not push.

- The private Roleplay worker now binds enabled Agent records, their model profiles, companion context and native function definitions to protected account files before paying a provider. Pre-generation prompts and complete-context interceptors, post-main interceptors, rewrites, shared-baseline append batches, raw and display regex, tracker state, hidden and retained Companion history, feedback and bounded dependency waves save their inputs and results. A saved owner decision gates a post-main review; unknown parallel provider outcomes cannot be cleared by another completed call.
- Linked Quick Reply actions with supported local variable commands save their exact scripts and changes before the main request, then commit variables only with the finished reply. Browser-only commands or composer actions explicitly refuse rather than pretending to run. Older accepted Stage 6 prompts keep their original source and tool definitions; newly admitted work uses account-bound native schemas instead of trusting browser-supplied ones.
- Manual Agent message edits, undo and redo, tracker repair, selected Companion notes and draft processing have protected source anchors and durable effects. The Neconyan Assistant's 14 native tool definitions retain their browser ask-first wording. Pathfinder book actions and Notebook, and reviewed Assistant edits of lorebooks, Agents, presets and characters, use physical file evidence, permanent receipts and real owner approval where needed. A model's `userConfirmed` flag alone never authorises a mutation. Ordinary authoring routes share the account lock and cannot overwrite a target with unfinished native work.
- Model tool calls can be normalised from saved bound provider output into exact native child jobs. Those children can obtain owner approval, finish with no pages open and retain results after job pruning or an owned chat mutation. Their parent Roleplay reply still refuses delivery on a tool-call result; Stage 8 must coordinate its saved tool/Agent turns and resume the model before completing that parent. This private boundary is not the Stage 9 browser cutover.
- I reviewed the complete Stage 7 diff and corrected prompt-result proof, exact tool guidance, Agent ordering, approved-work capacity and Companion output capacity in one batch. The correction-only follow-up found no additional reproduced failure in those paths. Capacity exhaustion refuses admission before paid work; it does not clip notes or silently change the selected tool.
- Final checks: 341 Jest suites, 4,539 passed tests and two skipped tests, one snapshot; 1,191 Node tests; root lint; changed-test lint across 24 files with zero errors and 84 existing-style warnings; frontend budgets and whitespace. The serial disposable Chromium Agent, prompt and World Info run passed 12/12 at desktop 1280x900 and touch 393x852. All pages were closed for native work; the actual serving process was killed and restarted, then reopened without another provider request. Providers and approval were controlled local fixtures, not live vendor checks. WebKit was unavailable, so iOS behaviour is inferred from Chromium.
- On 25 September 2026, the owner-authorised Oracle deployment used the committed Stage 7 checkpoint only. An exact-path private backup of all 187 previously present changed files and the previous Bun executable was verified before replacement. The deployed 353 committed files and two exact deletions were independently checked against their committed hashes; Bun was upgraded to the supported `1.3.14` while keeping the existing service runtime. The service restarted with a new process, and unauthenticated responses plus authenticated public page and new-asset checks passed. The existing private configuration and user data were not copied over, and the public service-worker override was left untouched. These checks do not establish live paid-provider behaviour or a Stage 8 browser caller.

### Stage 7 continuation entry points

- Account-bound Agent selection, processing and completion: `src/generation/roleplay-agents-source.js`, `roleplay-agent-processing.js`, `roleplay-companions.js`, `agent-completion-records.js` and `src/generation/world-info.js`. Private manual and draft workers: `agent-jobs.js` and `agent-draft-jobs.js`.
- Native tool ownership and approval: `src/generation/roleplay-tool-bindings.js`, `roleplay-tool-calls.js`, `roleplay-tool-dispatch.js`, `assistant-tool-jobs.js`, `pathfinder-tool-jobs.js`, `pathfinder-notebook-jobs.js`, `job-approvals.js`, `media-jobs.js` and `src/authoring-store.js`. Linked variable actions: `roleplay-quick-replies.js`. `src/jobs/store.js` and `src/jobs/artifacts.js` retain every parallel provider uncertainty.
- Disposable verification: `tests/neconyan-server-agents.e2e.js`, `tests/neconyan-roleplay-prompt.e2e.js`, `tests/neconyan-roleplay-world-info.e2e.js` and the native Agent, Companion, Quick Reply, tool, approval and authoring cases in `tests/*.node.js`. The browser fixture requires `NECONYAN_CONVERSATION_TEST_DISPOSABLE=1` and starts the real server with `NECONYAN_SUPERVISED=1`.
- Local evidence logs: `/tmp/opencode/stage7-final-jest.log`, `/tmp/opencode/stage7-final-node.log`, `/tmp/opencode/stage7-final-test-lint.log` and `/tmp/opencode/stage7-final-browser.log`. These are disposable evidence, not deployment inputs.

The two owner-authored workflow edits in this document and the plan remain uncommitted. Preserve them and exclude them from checkpoint commits. The Stage 7 implementation commit contains neither edit.

## Historical Stage 6 prompt contributors and media (verified)

I have completed Stage 6 at local implementation commit `9ebd74334`, on top of the owner's newer `5f1e1c120` layout and lorebook work. Stages 1-6 are verified. Continue with Stage 7 and then Stage 8 in order. The owner has requested a pause after Stage 8 is fully implemented, reviewed and verified, with a copyable handover prompt for Stage 9. The remaining Stage 9-13 scope is still authorised for continuation; nothing has been pushed or deployed.

- Enabled Pathfinder retrieval now captures its selected agent, readable books, exact file identities and saved model bindings. Legacy waypoint selection and configured multi-pass retrieval retain their inputs and results before contributing to the private Roleplay prompt. A failed or uncertain named request cannot select a different model.
- Incoming and outgoing automatic Roleplay translation saves each translated part, keeps Markdown image links and retains the original display text. Outgoing translation and completed caption metadata are committed with the reply, so an unfinished main request leaves the old chat intact. Captions run before prompt history and lore selection. Local, Horde and bundled multimodal paths include supported video inputs; reviewed manual captions use their own anchored, repeat-safe chat effect.
- Native Quick Image Gen owns configured providers, saved character settings and references, separate text-model and preset bindings, two-pass prompts, lore, styles, contextual filters, reference preparation, wildcard choices and complete batches. Advanced A1111 and ComfyUI controls remain bound to the accepted request. Queryable providers, including asynchronous Custom API jobs, save the submission ID before polling. Partial files and completed provider results survive restart. URL-only reference requests use a narrowly scoped link to the saved image bytes; they need a configured public reference address.
- Individual sprites, sheets, splitting and cleanup use saved character prompts, exact destination identities and native image processing. Ordinary sprite uploads, replacement and imports use the same account lock and refuse a target owned by unfinished native work. A replacement is durable before its previous format is removed.
- Speech captures the selected provider, voices, text preparation and playback rate. Native manual speech, Roleplay completion and newly accepted Conversation narration save ordered audio parts, including multi-voice output. The browser only plays saved parts and retains Stop and visibility checks. Bundled browser Kokoro keeps its explicit page-open exception; unavailable configured native voices or services are refused without substitution.
- Account-first locking, immutable binary inputs/results and permanent completion receipts cover the new media workflows. Open media receipts reserve their full bounded capacity before acceptance. Generic job submission cannot bypass private Roleplay or media admission. An unresolved provider step remains blocked after recovery changes the job's status. Local model replacement waits for active inference to finish.
- I reviewed the complete Stage 6 diff, batched twelve concrete correction findings, and checked only the corrections and affected callers afterwards. Regressions cover private-admission bypasses, maximum-size sprite receipts, immutable image evidence, cancellation of reference links, selected speech personas, malformed audio and output URLs, Conversation image source changes, image preflight and redirects, asynchronous Custom API recovery, and white sprite detail. The follow-up also tightened source checks for older accepted Conversation image requests without changing their saved prompt semantics.
- Final checks: 341 Jest suites, 4,538 passed tests and two skipped tests, one snapshot; 1,099 Node tests; root lint; changed-test lint across 24 files with zero errors and 213 existing-style warnings; frontend budgets; and whitespace. The serial disposable Chromium media, prompt and World Info run passed 14/14 at 1280x900 desktop and 393x852 touch-phone sizes. Two additional affected Conversation image cases passed after the last source-check correction. These checks include all pages closed, killing and restarting the actual serving process, saved-ID recovery, unknown-outcome interruption, retained files/messages and reopening without another paid request. Provider responses were controlled local fixtures, not live vendor availability checks. WebKit was unavailable, so iOS behaviour is inferred from Chromium.
- Stage 7 still owns actual tools, Agents, mutating before/after hooks and approvals. Stage 8 owns the saved progressive Roleplay workflow. Stage 9 owns production Roleplay controls and named-workflow browser cutover. The private native entry points above are verified; the current browser Roleplay generation path has not been switched over.

### Stage 6 continuation entry points

- Contributor preparation and final atomic chat effects: `src/generation/roleplay-execution.js`, `world-info.js`, `pathfinder-retrieval.js`, `roleplay-captions.js`, `roleplay-translation.js`, and `src/roleplay-jobs.js`.
- Native media admission and ownership: `src/generation/media-jobs.js`, `caption-jobs.js`, `sprite-jobs.js`, `sprite-storage.js`, `speech-jobs.js`, and `quick-image-gen-workflow.js`. Private jobs are registered during server startup; do not route their intents through generic submission.
- Saved provider inputs: `src/generation/quick-image-gen-{request,text,scoped,job,reference}.js`, provider-specific image modules, `speech-{config,voices,transports,local-requests,edge,system}.js`, and `caption-transports.js`. Binary evidence is in `src/jobs/{image,audio,binary}-artifacts.js`; common unknown-result protection is in `src/jobs/artifacts.js`.
- Disposable verification: `tests/neconyan-server-media.e2e.js`, `tests/neconyan-roleplay-prompt.e2e.js`, `tests/neconyan-roleplay-world-info.e2e.js`, and the native image cases in `tests/neconyan-conversation-durable.e2e.js`. The fixture requires `NECONYAN_CONVERSATION_TEST_DISPOSABLE=1` and starts the actual server with `NECONYAN_SUPERVISED=1`.
- Local evidence logs: `/tmp/opencode/stage6-final-jest.log`, `/tmp/opencode/stage6-final-node.log`, `/tmp/opencode/stage6-final-test-lint.log`, and `/tmp/opencode/stage6-correction-browser.log`. These are disposable evidence, not repository inputs.

The two owner-authored workflow edits in this document and the plan remain uncommitted. Preserve them and exclude them from checkpoint commits. The Stage 6 implementation commit contains neither edit.

## Historical Stage 5 authoritative prompts (verified; owner-requested pause)

- Stage 5 builds the private Roleplay prompt from protected saved history, character and persona fields, group member policy, account settings and the bound connection. It covers saved PromptManager order and depth roles, notes, examples, lore outlets, shared instruct/context formatting, reply bias and guidance prompts, reasoning, names, local file text and supported image inputs. Append, continuation, swipe and replacement use their correct saved history view. Prompt transformations and scanned notes are retained before scanning; fitting the context does not reroll their macros.
- Provider-specific chat and text counters cover the complete formatted input, image allowances and function schemas. Optional examples use spare context; required progressive results and Mewmory context cannot be discarded by ordinary history trimming. Mewmory uses the shared native preparation path with account-before-chat/memory access and checks its source fingerprint again before dispatch. Saved model capability metadata governs media, tools and signatures.
- Completed native contributors can publish immutable extension prompts, linked tool-call/results and function schemas before preparation. The worker builds the next prompt from those saved inputs, preserves literal model-produced text, and stores the prepared prompt and macro state. Chat, text and legacy provider preparation retains request controls before dispatch without saving transport credentials. Known completed results can be delivered after restart even if the connection is subsequently removed; unknown outcomes remain interrupted.
- This is the prompt-assembly boundary. Stage 6 still owns execution of retrieval, translation, captions, sprites, speech and the complete configured Quick Image Gen pipeline. Stage 7 owns actual tools, Agents and mutating hooks; Stage 8 owns the progressive workflow and speaker/swipe orchestration; Stage 9 owns the real browser cutover. Enabled Pathfinder, Quick Reply and unsupported scan contributors still refuse before paid work. Local Mewmory recall does not silently launch an unrecorded background retrieval. Saved responses containing tool calls, with or without ordinary reply text, remain pending native tool execution and cannot repeat the provider request. No production Roleplay browser caller submits the private job yet.
- The selected model reviewed the whole Stage 5 diff from `7d0b7f268`, including local checkpoints `78fcdb320` and `e941f17e6`; the final implementation is `62379dd1d`, then batched corrections and checked only those corrections and their callers. Regressions cover one-time scanned-note expansion, empty transformed history, guidance depth, legacy preparation replay, and late anchor-compatible delivery without a needless timing write. The correction-only follow-up also reproduced and corrected mixed text/tool results being treated as complete; their saved replay now stays pending. Strict range anchors and genuine timed-effect conflicts remain enforced.
- Final evidence: 338 Jest suites (4,521 passed, two skipped; one snapshot), 901 Node tests, root lint, changed-test lint (zero errors; existing test-style warnings), frontend budgets and whitespace passed. The serial disposable Chromium prompt/lore suite passed 8/8 at desktop 1280x900 and touch phone 393x852, including real chat/text Send, native completion with all pages closed, duplicate-key reuse, and restart/reopen without another provider call. The full Jest and frontend-budget results were reused after server-only corrections; affected server and browser checks were rerun. The last tool-result-only correction was covered by the complete 901-test Node rerun; the eight browser cases do not request tools. Safari/WebKit was unavailable, so iOS behaviour is inferred from Chromium.
- Repository: `/home/platinum/Neconyan`, branch `staging`; final implementation checkpoint `62379dd1d`. No push or deployment occurred. The two owner-authored workflow edits in this document and the plan remain uncommitted and must be preserved. The owner requested a pause after Stage 5; Stage 6 has not started. In the next session, resume Stage 6 and continue Stages 6-13 in order under the same authority and verification rules.

### Stage 5 continuation entry points

Use `src/generation/roleplay-execution.js` for the private compiler and delivery boundary; `roleplay-chat-prompt.js`, `roleplay-text-prompt.js`, `roleplay-prompt.js` and `roleplay-budget.js` for construction and fitting. `roleplay-contributions.js` publishes already completed native inputs; it does not execute a contributor. `roleplay-capabilities.js` saves selected-model input metadata. `service.js`, `text-request.js` and `legacy-request.js` retain bound request preparation. `src/mewmory/prepare.js` supplies shared recall preparation. Focused regressions are `tests/roleplay-prompt-assembly.node.js`, `tests/roleplay-text-prompt.node.js`, `tests/roleplay-budget.node.js`, `tests/roleplay-capabilities.node.js`, `tests/generation-profiles.node.js` and `tests/neconyan-roleplay-prompt.e2e.js`.

## Historical Stage 4 saved World Info activation (verified)

- Stage 4 builds the real World Info selection on the server from a protected chat and its saved character, persona, account settings and selected books. The browser and server share keyword, regex-key, inclusion-group, probability, entry-order and timed-window decisions. The server runs recursive passes with exact local token counts and a bound provider context limit, saves random draws and bounded per-pass hook decisions before any paid provider request, and applies selected timing metadata only with the recorded chat effect. Selected books, local files, the effective chat-locked or connected persona, and the account are rechecked before dispatch. The browser now installs a depth-position persona prompt before scanning rather than after it.
- The private reply worker keeps the saved scan and final activation through replay; it does not reroll a saved result or repeat an unknown paid-provider call. Per-job MacroEnhanced lore macros are the supported production read-only activation consumer. The saved hook policy records eligible Pathfinder agents, linked Quick Reply action identities and other scan contributors under the account lock, without storing their scripts or credentials in the job. Enabled Pathfinder retrieval, linked Quick Reply actions, and vector or Agent scan contributions that need later server ownership refuse before provider work. Their retrieval and action execution belong to Stages 6, 7 and 13, not to this Stage 4 acceptance. Browser-only observers such as Prompting Lab remain for Stage 12. No production Roleplay browser caller exists yet.
- The Stage 4 self-review covered the scanner, browser shared callers, source and book identity, account-specific hook policy, saved passes and private worker across all local Stage 4 commits (`349f0f7cf` through `2eb54b7ea`). Reproduced findings about timed windows, third-state book aliases, wrong-trigger and damaged artefact replay, unbudgeted hook changes, missed scan-eligible prompts, saved persona selection, hook ordering and omitted vector/Agent contributions were corrected with focused regressions. The correction-only follow-up found no further reproduced Stage 4 defect in the supported selection path.
- Verification at `2eb54b7ea`: 338 Jest suites (4,521 passed, two skipped), 854 Node tests, root lint, changed-test lint (zero errors), frontend budgets and whitespace passed. The disposable Chromium World Info suite passed 4/4 at desktop 1280x900 and touch phone 393x852, including a real Roleplay generation with a saved depth persona. These checks establish private server selection and the affected browser scan, not whole-workflow browser cutover or Safari/WebKit behaviour. Selected books are limited to 8 MiB each and 16 MiB combined; protected snapshot, hook-pass and job-artefact budgets refuse before paid work when exceeded.
- The owner requested a pause after Stage 4. Start the next session with Stage 5 full server prompt construction, then continue Stages 6-13 in order. No push or deployment was performed; preserve the local working tree and accepted checkpoints.

### Stage 3 accepted bound execution

- Stage 3 checkpoints: `5196f4345` private accepted Roleplay reply worker and unknown-provider interruption; `267c0ed8b` shared reasoning and signatures; `94f83e73d` bounded native stream completion; `9d9db297d` safe bound custom request controls; `20f4b7fe0` bound chat cleanup and unsupported stream-output refusal; `0e80ef58e`, `5a4f9d812` native Responses API and Ollama completion checks; `2f69847f0`, `92955c39d` Mistral reasoning, split UTF-8 and late stream errors; `29c0e7901` active Kobold, NovelAI and Horde bindings; `e489a8bfe`, `46be9d544`, `3c123683f` stage-end self-review corrections for legacy controls, NovelAI account tier, renamed job sources and post-completion stream output. The independent stage-end review was unavailable; the selected model reviewed the full Stage 3 path and affected callers itself, with focused failure reproductions.
- The private `roleplay.reply` worker checks accepted account and source identity before dispatch, resolves only the captured connection at execution, preserves a complete provider result before applying a recorded append, continuation, swipe or range replacement, and replays saved output without calling the provider again. Request credentials are resolved server-side and excluded from prepared artefacts; provider output is saved as received. An accepted job follows its chat through a recorded rename; unrelated later edits are allowed only when its captured message or range anchor still holds.
- Named chat/text profiles, acknowledged active chat/text connections and active Kobold, NovelAI and Horde selections use native server handlers. Chat/text streaming requires complete bounded output; malformed, incomplete and error events are refused. Kobold and NovelAI token-only streams have no reliable terminal marker, so bound work uses their non-streaming native result and explicitly refuses a streaming request. Horde saves its accepted task ID before polling and never repeats an uncertain submission; NovelAI checks the account tier before requesting a Kayra/Erato output length. Unknown paid-provider outcomes remain interrupted, not retried automatically.
- Verification: at `3c123683f`, 338 Jest suites (4,510 passed, two skipped), 744 Node tests, root lint, budgets, changed-test lint (zero errors) and whitespace passed. The Kobold settings acknowledgement passed 2/2 disposable Chromium cases at desktop and phone sizes. The full Stage 2 browser result remains 167/167 at `3093d0ec2`; these Stage 3 checks exercise private work with controlled local providers, not browser cutover or Safari.
- Stage 5 owns complete server prompt construction, Stage 8 whole Roleplay workflows and Stage 9 browser cutover. There is no browser caller for the private Roleplay admission yet. Do not push or deploy.

### Stage 2 accepted storage boundary

- Last accepted checkpoint commit: `9fddf069004d7a349dd95f255af40a819a9e3395` (`feat: record durable chat imports`), with protected storage/editor authority (`54d97f8f8`) and recorded existing-group updates (`5c4d2729b`). Its details are in the historical records below.
- Stage 2 checkpoints since then: `7702a14db` recorded protected chat deletes and renames; `8a7c05c43` recorded group creation and deletion; `08f424c43` recorded character create, import, edit, duplicate, rename and delete; `c05b5c673` recorded Data Maid deletion, bundled-content retirement and restore, seeding and folder/ZIP backup imports of protected files; `df71fc588` account reset and admin purge with a fresh data epoch, retired jobs and recreation with a new account identity; `fc872e2cd` private paused-job admission with typed append, continuation, swipe and range-replacement effects, late-callback rejection, and Conversation asides bound to the chat instance; `7cb542609` documentation; `275e02e58` the first stage-end correction pass; `2dc037f96` the correction-only follow-up's physical-publication and alias findings; `3093d0ec2` recorded BYAF scenarios and first-time folder/ZIP protected-file imports.
- Shared mechanism: one recorded lifecycle transaction (`kind: 'lifecycle'`) with delete, move, discard, create and update steps plus auxiliary tasks (memory, recovery sidecars, date-added records, chat folders and loose-card cleanup). Capacity is checked before the pending record is saved, and the pending record is saved before any file changes. New and updated cards and groups are published through a temporary sibling: its exact physical identity is persisted before the rename, so recovery adopts only that file and retains third-state changes. This replaces in-place card and group updates; a successful update has a new physical identity in the saved head. Interrupted loose-card removal is completed before the receipt closes. Memory renames resume from every interrupted state, and a closed receipt replays the original result. Untracked legacy files keep their old code paths behind the untracked-file guard, which checks aliases as well as resources of the current account and data epoch.
- Receipts: client-keyed operations keep permanent receipts. Server-generated one-shot keys (card writes, Data Maid, seeding, retirement, imports and unkeyed lifecycle calls from extensions) delete their closed receipt and staged copies once the result is saved, because no caller can replay them.
- Reset and deletion: the reset is saved as pending maintenance first, then jobs are moved to a retired folder, preparing and accepted job receipts are voided, user files are removed (reset and purge) or kept (retire), resources become deleted and the data epoch increases. Deleting a user retires or purges its protected account before the user record is removed; recreating the name settles any interrupted reset and starts a new account identity. Stamped requests from an earlier epoch are refused as `ROLEPLAY_ACCOUNT_CHANGED`; Data Maid reports and folder/ZIP imports carry the stamp captured when they started. Late job callbacks are refused.
- Startup: reconciliation runs per account before migrations, plugins, listeners and workers; job pruning only happens during job writes. An account whose recovery fails is logged and keeps refusing protected writes; other accounts still start.
- Jobs: an admitted job reserves room for its completion write at admission, is bound to the chat identity (it follows a rename), checks the job ledger's intent against its receipt, and may shrink the chat only for an explicit range replacement. The native save refuses destructive shrinks before the transaction is saved.
- Limits: interrupted lifecycle work is finished by startup reconciliation, so the affected account refuses further protected writes until restart. Browser card and group edits and bundled seeding carry no account stamp, so they bind to the epoch current when the request arrives. A lifecycle transaction is capped at 4096 steps and 2 MiB of pending record, so a character with roughly 3,500 or more chats cannot be renamed or deleted in one operation. Mewmory readers take the chat lock before the account lock through the write-recovery guard; this is harmless with one serving process. Paused-job admission has no browser caller yet; Stages 8 and 9 connect it.
- Verification: the full combined Stage 2 browser command passed all 167 cases at `3093d0ec2` (1.5 hours), including the two group account-switch saves that failed in the earlier 165/167 run. At this checkpoint, 338 Jest suites (4,510 passed, two skipped), 713 Node tests, root lint, changed-test lint (zero errors), budgets and whitespace passed. The folder and ZIP settings-restore browser cases passed separately; BYAF scenario recording, first-time chat/card/group imports, interrupted BYAF creation and embedded `.png` folder ownership passed focused Node checks. Safari/WebKit remains unverified.
- The Stage 2 browser admission and whole-workflow ownership boundaries are covered by later stages; the Stage 2 result above is historical verification, not completion of the whole migration.

Work efficiently: targeted checks while editing, full unit/Node checks, root lint, changed-test lint, budgets and whitespace before each local checkpoint commit, and no review after individual helpers, fixes or checkpoints. Do not restart the full migration analysis after each helper. The full combined serial browser suite and whole-stage audit were required and completed for Stage 2. Historical counts below are not current approval.

## Implemented and checked

- Saved per-account jobs, bounded acceptance and storage, fair dispatch, cancellation, private provider-result files, explicit retry and recovery of known results. Unknown provider outcomes require explicit retry. Damaged ledgers fail closed for that account, preserving completion records.
- Mewmory automatic extraction and backfill have a saved server worker. Manual recall and full index rebuild use saved jobs. Indexing retains valid vectors when a message arrives during a batch. Native deletion and source checks remain in place.
- Modern and legacy macros share browser/server code with per-operation state. A 22-case historical browser fixture set verifies variables, selection/random helpers, basic transforms, conditions and legacy substitutions. It does not cover every time, chat, character-card or persona macro. Node resolves the existing dependencies through a package import; the browser uses an import map. Runtime minimums were not raised.
- Chat-profile controls, preset conversion, provider parameters and Conversation prompt/reply composition share pure functions. Named chat profiles without a preset retain their existing raw-request behaviour. Saved bindings contain references and fingerprints, not resolved credentials.
- The accepted Conversation reply API captures an existing saved branch, named chat or text-completion profiles, persona notes, group-memory and schedule context. Eligible participants' connection references are recorded before input acceptance; later mentions still select speakers, while a changed connection selection starts a separate batch. Provider results are retained separately from native delivery. Bubbles, reminders and status effects are saved together with records preventing duplicate application. Completed replies can finish delivery after the saved profile is removed.
- Named text requests reuse the browser's provider parameters and scoped instruct formatting for all 15 text providers. Saved template substitutions, stopping strings, token bans/bias, service tiers and credential references stay request-scoped. Unavailable or substituted tokenisers are refused. Prepared random values and completed results are reused during recovery.
- Saved-active requests use the actual acknowledged controls, URL, model and credential references, independently of the selected named profile. Acknowledgement comes from the exact serialised successful settings save and refuses newer unsaved edits. Validation runs before composer uploads and acceptance, using the same raw formatting, macro order and stopping-string passes as execution. Unsupported browser capabilities and dynamic output transformations are refused rather than silently omitted.
- Manual regeneration and polishing run as native `conversation.rewrite` jobs, manual selfies as native `conversation.selfie` jobs and manual schedule generation as the native `conversation.schedule` job (Stage 10). A failed named profile cannot fall back to active settings. Captured source hashes, branch identity and speaker eligibility are checked before dispatch and again before the one receipt-protected completion write; the browser no longer writes any of these results. Memory refresh submits a native summary job; handwritten memory, clearing and hand-edited schedules use a native version-checked write. Native summary/schedule jobs accept acknowledged active bindings and retain exact retry identity.
- The older Conversation send API retains user messages on provider failure, preserves an old reply during failed regeneration and merges completed replies without overwriting unrelated threads. External callers must retry a failed generation using the returned version and `reuseLastUser: true`; repeating the original message ID is rejected as a duplicate.
- Reminder clock parsing now treats a value such as '21:30' as a local clock time rather than 21 minutes; timezone, daylight-saving and spelled-out duration units have checks.

## Committed Stage 1: Roleplay storage preparation

The first Roleplay preparation stage adds a trusted native read-modify-write operation through the existing chat lock, save, backup, exact recovery and branch-memory paths. It requires the captured raw-file hash even when legacy integrity checks are disabled, refuses unsafe or corrupt sources before mutation, validates synchronous JSON-only changes and returns authoritative records with their saved integrity value. No-op writes retain original bytes and file identity; native metadata changes are not discarded by legacy display-equivalence comparisons.

Errors distinguish a committed chat with failed follow-up cleanup or memory capture from an uncertain write. Callers must reconcile uncertain saved/recovered content before repeating a mutation or associated external work. Lock cleanup cannot replace an earlier error or erase its outcome. At that Stage 1 commit, this was storage preparation only: it added no Roleplay job handler, acceptance endpoint, protected receipt schema or browser generation cutover.

Stage 2 continues protected Roleplay instance identity, full-intent acceptance records and repeat-safe completion mutations across ordinary saves, forced saves, branches, imports, restores, renames and deletion. Its current state is recorded above. The ordered continuation stages are recorded in the phase checklist. Full prompt construction, progressive group turns, tools and extension processing must run without further browser-prepared requests; the earlier single-request-only proposal was rejected, not accepted as a reduced scope.

## Preserved Conversation integration checkpoints

The main Conversation composer, the forced-reply action and the branch-from-message reply now submit to the accepted-reply API. These entry points observe accepted jobs and read the server's saved messages. Their browser checks are recorded below; this does not establish complete Conversation migration.

Automatic ownership is implemented and verified. Continue with Roleplay generation and completion writes, then the remaining whole-application scope. This is not completion of the full migration.

The integrity checkpoint resolves findings a-e:

- a. The downloaded Conversation baseline and its exact version are captured before migration; unrelated general saves cannot advance that pair.
- b. Server-derived history fingerprints and edit counters distinguish legitimate 250-message retention from destructive changes. New work stamps legacy history before capture; unprovable older captures remain refused. Snapshot restoration, folder/ZIP settings imports and settings reset preserve increasing versions and invalidate changed history.
- c. Acceptance saves branch creation identity, and batch repair validates each member's own anchors and partial progress. Replacement branches cannot inherit old work.
- d. Member retry keys compare complete canonical intent. Historical members whose full intent was never recorded refuse ambiguous replay rather than guessing from the leader.
- e. Identifier-less messages merge by content and occurrence count. Ambiguous concurrent additions, deletions and replacements preserve local data and refuse saving. A lost successful new-branch save can recover without treating server metadata as a content conflict.

Latest integration checkpoints:

- f. Done. Native solo replies have send-triggered partner chimes through the durable jobs. Saved ownership prevents a periodic scan from accepting the same occurrence again, including after cancellation and job-history pruning. The earlier browser observation fence has been removed with the browser worker.
- g. Done for native delivery. Incoming messages save unread and pending presentation records with their completion receipts. Atomic claims select one presenting tab; observed read boundaries cannot clear newer unseen messages. Visible-page discovery retries claims and read acknowledgements independently of job completion or repainting. OpenAI, OpenAI Compatible, ElevenLabs and Pollinations narration uses saved audio; Kokoro remains page-open-only. Server-side narration refuses System, unsupported providers and multi-voice configurations explicitly; Kokoro retains its browser behaviour. Image captions, including manual selfie captions since Stage 10, use the same narration path. A definite speech refusal or a non-audio response now saves the reply text with a failed narration instead of stopping the reply.
- h. Done. Loading the app for an account with existing Conversation usage, or starting Conversation usage, persists server ownership, timezone and the revision of settings actually saved for background use. Visiting the Conversation panel is not required for existing users. Later successful general saves acknowledge the new revision atomically. The browser periodic sender, automatic timers, memory-summary timer and chime observation fence are removed. The 20-second browser poll only discovers saved work and presents it. Roleplay rendered-message sampling still submits native asides.
- Ownership and accepted occurrences survive stale saves and settings replacement. Server memory is protected on surviving threads and branches; removing those threads also removes their memory. Legacy message identities and unread boundaries migrate without dropping empty history or invalidating an exact identity-only repair. Exact copies of saved automatic messages can start branches or group histories; newly generated stale-browser automatic messages cannot be appended. Staging-era bound automatic and memory requests are refused before provider dispatch. Generic provider calls from pre-migration pages cannot be attributed to Conversation, but their automatic completion writes are rejected or restored to authoritative state.
- Reminder identity survives old retry-window keys, branch changes and job pruning. Startup preserves old ownership before plugins, listeners or runners can prune its evidence; a failed migration holds pruning for that account. Acceptance markers are never evicted to make room: the existing store-size limit fails closed. Failed/interrupted work needs explicit retry; cancellation does not create a replacement occurrence. An autonomous preparation failure can be retried through its original saved job.
- Automatic summaries recheck enabled state, include attachment-only messages and retain both scanned and frozen history identities before dispatch. Manual refresh, overwrite and clear are native; clear advances coverage so the same history is not immediately summarised again. A pending result cannot overwrite later memory changes. Unfinished legacy summaries without a memory fingerprint are interrupted before a provider request and require a new explicit refresh.

1. Done. Named text-completion/instruct requests and acknowledged saved-active bindings are implemented. Composer validation precedes uploads and acceptance; the manual helper has no error-driven fallback. An uncertain accepted submission retains its exact body and key through a rate-limited retry and later settings changes.
2. Participant selection, group concurrency, availability/autoresponder delays, assistant context and image delivery have native implementations. Images use the account's own Quick Image Gen provider only; unsupported providers are refused without substitution. Explicit reply targets override mention-weighted selection. Send-triggered solo partner chimes run through durable jobs and have saved occurrence ownership. Participant preparation retains the accepted binding through the batching window; legacy unfinished records without that evidence cannot reconstruct it from current settings.
3. Done. The composer submission and the already-appended-message reply event now submit to durable acceptance (`POST /reply/submit`). Attachment-only sends, blank forced replies, server-side coalescing, explicit reply targets and message-revision checks are preserved; the composer appends no messages and clears the draft only after acceptance and the required user-message writes are durable.
4. Done. The browser observes accepted native jobs (`public/scripts/neconyan-conversation/native-jobs.js`) and merges authoritative results by reading the saved store; observation never executes delivery. A separate version-checked Conversation save path (`public/scripts/neconyan-conversation/store-sync.js`, `store-sync-utils.js`) keeps browser edits honest, and the settings guard protects server-owned messages, records and bookkeeping from old whole-store writes while allowing intentional edits and deletions.
5. Reminders, weekly and legacy schedules, idle and proactive messages, chimes, character chat and memory summaries run on the server worker, with deterministic occurrence keys, one-time bookkeeping claims and a per-account saved timezone (`POST /automation/configure`). The manual schedule control now submits the native schedule-generation job and hand edits save through the same route as a version-checked write (Stage 10). The Roleplay/group-aside bridge is native: `POST /aside/submit` accepts a saved source locator and revisions, builds the directive server-side, delays 900 ms for a mention or 2000 ms otherwise through the durable job delay, records the group-aside cooldown by persona, source group and recipient, and re-asserts the saved source through generation, narration, receipt reuse, command writes and image delivery.

Use the shared reply-delivery function with a native host. Preserve first-bubble command timing, partial output, reply references, image requests and per-effect completion records. Never hold a filesystem lock while awaiting a provider.

## Remaining whole-application scope

- Roleplay group turns started from the browser's group controls, and Roleplay chats whose page-only prompt additions cannot travel, still generate in the page (Stage 9 boundary).
- Server-capable attachment, caption, sprite, audio and image workflows not already covered by Stages 5-10.
- Meower feed/profile/interaction waves using its existing revisioned native store.
- Prompting Lab, Distiller, LoreStitch and World Info Lab, retaining proposals and explicit review before applying changes.
- Remaining translation, vector, automation, archive, import, backup and maintenance workflows. Preserve existing data formats and per-file recovery where operations span multiple files.

Do not treat arbitrary DOM-dependent user scripts as portable server code. Identify incompatible dependencies before accepting their work. Do not add hidden browsers or fake DOMs to claim server ownership.

## Verification and release gates

Historical committed Stage 1 Roleplay storage preparation: all 335 Jest suites passed, with 4,413 tests passed and two skipped (4,415 total), plus one snapshot. All 294 Node tests passed, including 27 new native-mutation checks. Root lint, frontend budgets and whitespace checks passed. Lint of the four changed test files had zero errors and 14 warnings; no full tests-folder lint claim is made.

All 149 disposable Chromium cases passed in one complete serial run (1.3 hours): the existing 145 Conversation cases and four new solo/group storage cases at desktop 1280x900 and touch 393x852. The new cases use real edit and branch controls, close every page, invoke the trusted storage helper on the disposable branch, restart the actual serving process and reopen its authoritative content. They check retained swipes/reasoning, visible chat geometry and zero model-provider calls. They do not establish native Roleplay generation. The first full run passed 148/149; a phone Conversation message-edit setup received a settings-version conflict. That unchanged case passed in isolation, then the complete second run passed. No served runtime files changed during either full browser run. Safari remains unverified.

The fresh independent reviewer's actual assistant-message metadata was verified as pura-openai/gpt-6-astra, variant max before assignment and checked again after review. Three initial findings and one follow-up were fixed and re-reviewed: committed/uncertain writes retain their outcome through write and lock cleanup failures, unsafe paths cannot trigger recovery before rejection, and exact snapshots preserve an opening UTF-8 marker. Added failure-injection checks reproduced these failures before their fixes. The final source review found no remaining concrete stage-local problem. The final lint-safe cleanup structure was re-reviewed and the full checks rerun.

Historical automatic-ownership checkpoint: all 335 Jest suites passed, with 4,409 tests passed and two skipped (4,411 total), plus one snapshot. All 267 Node tests passed. Root lint, frontend budgets and whitespace checks passed. Changed-test lint had zero errors and 45 warnings; this is not a clean full tests-folder lint claim.

All 145 disposable Conversation cases passed in one complete serial Chromium run (1.3 hours), at desktop 1280x900 and touch 393x852. Eight added ownership cases cover saved-active acknowledgement followed by zero-page reminders, failed reminders remaining stopped for 65 seconds before explicit retry, stale automatic append refusal, actual memory controls completing with the page closed, a live memory panel updating and a later clear surviving an earlier pending result. Existing presentation, chime, retention, restore, account-isolation and real-process crash cases also passed. The first full run passed 144/145: one older test expected a duplicate chime job that the new pre-acceptance ownership correctly prevents. Its replacement asserts no duplicate job, retained ownership, unchanged provider calls across two scan intervals and a later reminder firing after restart. It passed in isolation and in the second full run. The earlier focused 21-case run is a separate result.

Independent review used actual assistant-message metadata verified as pura-openai/gpt-6-astra, variant max. An exhausted reviewer session was replaced only after explicit owner permission; the replacement was verified before assignment. All stage-local findings were corrected and re-reviewed. Node checks, rather than browser claims, establish upgrade-before-prune ordering, failed-migration pruning holds, old reminder/chime/summary ownership recovery, exact identity repair, copied automatic history, fresh eligibility, memory conflict rejection, insecure-context submission-key fallback and attachment-aware automatic summary selection across successive batches. Safari remains unverified.

Historical unread/presentation/narration checkpoint: all 335 Jest suites passed, with 4,395 tests passed and two skipped (4,397 total), plus one snapshot. All 257 Node tests passed. Root lint, frontend budgets and whitespace checks passed. Changed-test lint passed with zero errors and 43 warnings.

All 137 disposable Conversation cases passed in one complete serial Chromium run (1.2 hours), including all 21 new presentation cases. Desktop 1280x900 and touch 393x852 checks cover zero-page synthesis, one presenting tab across two pages, actual saved-audio retrieval and playback, read badges, Stop during claims and downloads, thread/message changes, controlled hidden-page state, automatic claim/read-only retry and two idle tabs without save churn. Speech-provider failure and rejected HTML retain the text; a real serving-process SIGKILL during synthesis stays interrupted until explicit retry. Hidden-page state is simulated in Chromium; Safari remains unverified. The first full run passed 136 of 137, failing the previously recorded legacy merge fixture's startup-save race. That test now waits for a bounded quiet settings version before its single exact-version append, without retrying the append or weakening merge assertions. It passed five focused repetitions and then the complete 137-case run. Earlier 19-case and two-case focused presentation runs are separate results, not substitutes for the final full run.

Independent review used a fresh reviewer whose actual assistant-message metadata was verified as pura-openai/gpt-6-astra, variant max. Earlier wrong-provider reviews do not satisfy this gate. All stage-local findings were fixed and re-reviewed: uncertain speech outcomes and damaged artifacts cannot trigger silent repeat billing; completed effects avoid repeat synthesis while revalidating their sources; content types and response cleanup are checked; read boundaries, stale claims, edited sources, persona/group changes, freshness, Stop and asynchronous playback waits are guarded; idle discovery causes no settings-save churn. Failed read-only acknowledgements retry, and late acknowledgements cannot hide newer unread messages. Known-mode browser-worker guards are verified code changes, not a claim of complete automatic ownership.

Historical active-binding checkpoint: 334 unit suites passed, 4,335 tests passed and two skipped; all 230 Node tests passed. The full tests-folder lint run reported historical errors in untouched files. These are earlier results, not proof that unfinished callers have migrated.

The chime checkpoint ran the full disposable Conversation suite: all 116 cases passed in one serial Chromium run (57.8 minutes). The 12 added chime cases cover desktop and touch Send/Enter with a zero-page completion and an offline partner, a two-profile duplicate race, five exclusion cases (offline or autoresponder primary, an explicit reply target, an already-answered mention and an unmentioned partner), an image-only chime with a real process restart and a 65-second server rescan, and a refused chime-only occurrence that skips the whole family and retries later. A first run of the same suite passed 115 of 116; the single failure was an unrelated pre-existing flake ('legacy repeated messages survive concurrent native additions and unrelated local edits'), which is untouched by this change, passes 5 of 5 in isolation, and passed in the second full run. The close-the-page chime cases cannot observe the browser-worker duplicate race, which is pinned by unit checks on the observation fence instead.

Earlier active-binding checkpoint: The complete browser run passed all 95 then-current durable Conversation cases and both scoped-formatting cases. Two acknowledgement tests exposed a fixture race: a queued later save genuinely acknowledged the edited controls. Holding that later save before forwarding fixed the test; both acknowledgement cases then passed. Nine added durable cases also passed in focused runs, bringing coverage to 104 durable cases plus four formatting/acknowledgement cases. This was not a single green 108-case run. Active Chat and Text controls were exercised at 1280x900 and touch 393x852, including zero-page completion. Additional checks cover rejection before uploads, exact retry after a lost response and 429, changed character scripts, manual source/speaker changes during preparation, stored inline images and hashing without native Web Crypto.

The following named-text and integrity results describe earlier checkpoints.

Eight new named-text Chromium cases passed for real Send, Enter, 'Ask for reply' and 'Branch from here' at both required sizes, including zero-page completion and reopening. Two group cases passed for later mention selection and changed-binding batch separation. The suite now contains 62 cases; this checkpoint reran those ten cases, not the entire expanded suite. Two separate browser parity cases previously verified the shared formatting and provider helpers.

The disposable Conversation Chromium suite has 52 cases: 51 passed in the complete run; the lost-new-branch-response test passed after correcting its interception to drop a successful save rather than an initial version conflict. Real Send, Enter, 'Ask for reply' and 'Branch from here' were exercised at 1280x900 and touch 393x852. Checks cover zero-page bubbles/reminders/status/images, reopening without repeat calls, retained drafts, lost acceptance retry, cancellation during preparation/generation/delivery, source and target conflicts, stale unrelated saves and two-account isolation. Three restart boundaries kill the actual serving process with SIGKILL, then restart with the same disposable data. Added cases cover multi-bubble retention at 249/250 messages, restart during capped delivery, startup migration racing native completion, same-key branch replacement, legacy merging and all four settings-replacement paths. Unknown text-provider outcomes remain interrupted.

Browser reproduction and independent review fixed a broken account-getter import, a decorative cat intercepting the message menu, cross-account submission/upload/preliminary-chat-write gaps, startup ownership binding, queued-save ownership and observer refresh coalescing. Review also corrected the test's original supervisor-only kill and added collection-time opt-in skipping. A deterministic thumbnail cache regression now covers different bytes with identical file size and modification time; cached responses identify their actual contents.

Limits: Safari is unverified; generation cancellation uses the real HTTP endpoint because no Conversation generation Stop control is wired. Narration Stop is exercised through the actual TTS control. Lost-send-response retry identity is page-memory-only. Completed-image reopening does not prove recovery during an unresolved image request. Manual Conversation regeneration, polishing, scheduling and selfie coordination still need native completion writes. An account with existing Conversation usage must load the updated app once to persist the new ownership; the most recently configured page supplies its timezone. Non-browser general settings saves leave a background active binding stale until a subsequent browser save or ownership acknowledgement. Browser-only connections are refused for server automation without provider substitution. Visible discovery polls every 20 seconds and the server scans automatic work every 30 seconds. Claim atomicity assumes one serving process. Active Text structured JSON/reasoning-budget requests and unavailable browser macros are refused; supported static output transformations retain their captured permissions and character-script hash.

Earlier Chromium checks passed for all three Mewmory scenarios and macro parity at desktop and touch-phone sizes. Their saved-state recovery checks should not be confused with the later real-process Conversation restart checks.

For every migrated workflow, verify its real interface entry point, zero-client completion, reopening without replay, cancellation and late results, duplicate keys, changed/deleted targets, two-account isolation and actual process restart on disposable data. Unknown unqueryable provider outcomes should remain interrupted, not trigger an automatic charged repeat. Use controlled fake providers rather than paid requests.

Earlier Fable reviews covered jobs, macros and Mewmory and prompted fixes. A later Mewmory follow-up was cancelled. A bounded whole-checkpoint Fable review was completed before this commit. Its reminder-unit, artifact-cleanup, idle recovery-write and damaged-ledger panel findings were fixed and checked. The final complete-migration review has not happened; this checkpoint is not release-ready.

Known continuation tradeoffs: the dispatcher still reads known account ledgers every 500 ms while idle, and completed provider artifacts remain until their job is pruned. Consider idle scheduling and storage retention once their recovery requirements are settled; do not delete intermediate results needed for explicit retry. Artifact cleanup after byte-cap pruning is covered by a regression check. Damaged job ledgers remain untouched and fail closed for job operations while readable Mewmory state remains inspectable.

Before deployment, read the stored deployment references and verify them against the live service. The live installation is a copied checkout rather than a Git working tree. Determine the actual deployed baseline, back up exactly the changed paths and deletions, preserve real configuration and data, copy only committed runtime files, compare hashes, restart, then verify authenticated assets and an accepted workflow. Keep hostnames, paths to keys and credentials out of repository documentation. The live tests tree is stale and should not be copied as application runtime.

Verify automatic Mewmory settings before starting the deployed server: startup can process pending sources in every enabled saved story for accounts with auto-update and an extractor enabled, even with no browser open. This is broader than the old open-chat behaviour and can make paid provider calls. Include the affected saved state in the backup and rollback assessment. Idle job recovery no longer creates or rewrites an empty ledger at every startup.

## Files and commands

```text
Instructions: AGENTS.md, PRODUCT.md, DESIGN.md
Progress: docs/server-migration-plan.md
Ownership: docs/server-architecture.md

Jobs: src/jobs/{store,runner,artifacts}.js
Job API and client: src/endpoints/jobs.js, public/scripts/jobs.js
Mewmory: src/mewmory/{worker,operations,retrieval}.js
Macros: public/scripts/macros/, src/macros/
Profile execution: src/generation/{profiles,service,context}.js
Conversation jobs: src/generation/conversation-jobs.js
Native effects: src/generation/conversation-effects.js
Captured context: src/generation/conversation-context.js
Conversation API: src/endpoints/neconyan-conversation.js
Native settings: src/endpoints/conversation-store.js, src/settings-version.js
Composer and acceptance: public/scripts/neconyan-conversation/attachments.js (browser), src/generation/conversation-jobs.js (server)
Native observation: public/scripts/neconyan-conversation/native-jobs.js
Conversation sync: public/scripts/neconyan-conversation/store-sync.js, store-sync-utils.js
Browser delivery: public/scripts/neconyan-conversation/generation.js
Shared delivery: public/scripts/neconyan-conversation/reply-delivery.js
Browser persistence: public/scripts/neconyan-conversation/context.js
Native chat mutation: src/endpoints/chats.js (mutateChat)
Storage regressions: tests/chat-mutation.node.js, tests/chat-save-interprocess-lock.test.js,
                     tests/chat-recovery-endpoints.test.js, tests/neconyan-roleplay-storage.e2e.js,
                     tests/neconyan-roleplay-import-retry.e2e.js, tests/roleplay-import.node.js

Focused checks: tests/neconyan-conversation-api.test.js
               tests/generation-profiles.node.js
               tests/conversation-*.node.js
               tests/jobs*.{test,node}.js
                tests/mewmory.e2e.js
                tests/neconyan-conversation-durable.e2e.js
               tests/macros.node.js, tests/macro-parity-browser.mjs
```

```bash
export PATH=/home/ubuntu/.nvm/versions/node/v24.13.0/bin:$PATH TMPDIR=/tmp/opencode
NODE_OPTIONS=--max-old-space-size=8192 npm run test:unit --prefix tests -- --runInBand --silent
node --test tests/*.node.js
npm run lint
npm run check:frontend-budgets
git diff --check
NECONYAN_CONVERSATION_TEST_DISPOSABLE=1 node tests/node_modules/@playwright/test/cli.js test --config tests/playwright.config.js neconyan-conversation-durable.e2e.js neconyan-conversation-manual-helpers.e2e.js --browser=chromium --workers=1 --reporter=line --trace=retain-on-failure
NECONYAN_CONVERSATION_TEST_DISPOSABLE=1 node tests/node_modules/@playwright/test/cli.js test --config tests/playwright.config.js neconyan-conversation-durable.e2e.js neconyan-roleplay-storage.e2e.js neconyan-roleplay-import-retry.e2e.js --browser=chromium --workers=1 --reporter=line --trace=retain-on-failure
```

On the Oracle VM the system `node` is too old, so put nvm Node 24 first on `PATH`, and give the single-process Jest run an 8 GiB heap, because the default heap runs out after about 300 suites. Allow at least 7,200,000 ms for the full combined browser run. Use disposable data and controlled local providers, preserve `NECONYAN_SUPERVISED=1` in the serving-process fixture, await actual process death before cleanup or test-lock ageing, and do not edit served code during a run.

Run browser checks at 1280x900 and touch 393x852 with the Chromium installed under the tests package. The existing Mewmory fixture server and disposable-data safeguards are documented in its test. Lint changed tests using their own configuration; historical unrelated test-folder lint errors are not permission to add new ones.
