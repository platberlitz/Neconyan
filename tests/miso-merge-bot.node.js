import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import YAML from 'yaml';

const require = createRequire(import.meta.url);
const miso = require('../.github/miso/merge-bot.cjs');
const gallery = require('../.github/miso/gallery.json');

const SHA = 'abcdef1234567890';

function pr(overrides = {}) {
    return { number: 7, state: 'open', draft: false, mergeable: true, labels: [], base: { ref: 'staging' }, head: { sha: SHA }, ...overrides };
}

function check(name, conclusion = 'success', overrides = {}) {
    return { id: 1, name, status: 'completed', conclusion, ...overrides };
}

function workflowRun(name = '✅ Pull Request Checks', overrides = {}) {
    return { id: 1, name, event: 'pull_request', head_sha: SHA, status: 'completed', conclusion: 'success', ...overrides };
}

function prChecksRuns(overrides = {}) {
    return [...miso.REQUIRED_PR_CHECK_NAMES].map((name, index) => check(name, 'success', { id: index + 10, ...overrides }));
}

function fakeGitHub({ pull, pulls = [pull], checkRuns = [], checkRunsQueue, workflowRuns = [], workflowRunsQueue, actionsError = null, omitActions = false, statuses = [], reviews = [], comments = [], commentsQueue, createdId = 100, onGet }) {
    const calls = { created: [], updated: [], deleted: [], checks: 0, workflowRuns: 0, workflowRunArgs: [], gets: 0, lists: 0, gotNumbers: [] };
    const rest = {
        pulls: {
            list: () => {},
            get: async ({ pull_number }) => {
                calls.gets += 1;
                calls.gotNumbers.push(pull_number);
                onGet?.();
                return { data: pulls.find(item => item.number === pull_number) || pull };
            },
            listReviews: () => {},
        },
        checks: { listForRef: () => {} },
        ...(omitActions ? {} : { actions: { listWorkflowRunsForRepo: () => {} } }),
        repos: { getCombinedStatusForRef: async () => ({ data: { statuses } }) },
        issues: {
            listComments: () => {},
            createComment: async args => { calls.created.push(args); return { data: { id: createdId } }; },
            updateComment: async args => { calls.updated.push(args); },
            deleteComment: async args => { calls.deleted.push(args); },
        },
    };
    const pages = new Map([
        [rest.pulls.list, pulls],
        [rest.pulls.listReviews, reviews],
        [rest.checks.listForRef, checkRuns],
        ...(rest.actions ? [[rest.actions.listWorkflowRunsForRepo, workflowRuns]] : []),
        [rest.issues.listComments, comments],
    ]);
    const paginate = async (method, args) => {
        if (method === rest.pulls.list) {
            calls.lists += 1;
        }
        if (method === rest.checks.listForRef) {
            calls.checks += 1;
            if (checkRunsQueue) {
                return checkRunsQueue.length > 1 ? checkRunsQueue.shift() : checkRunsQueue[0];
            }
        }
        if (rest.actions && method === rest.actions.listWorkflowRunsForRepo) {
            calls.workflowRuns += 1;
            calls.workflowRunArgs.push(args);
            if (actionsError) {
                throw actionsError;
            }
            if (workflowRunsQueue) {
                return workflowRunsQueue.length > 1 ? workflowRunsQueue.shift() : workflowRunsQueue[0];
            }
        }
        if (method === rest.issues.listComments && commentsQueue) {
            return commentsQueue.length > 1 ? commentsQueue.shift() : commentsQueue[0];
        }
        return pages.get(method);
    };
    return { calls, github: { rest, paginate } };
}

const context = { repo: { owner: 'platberlitz', repo: 'Neconyan' } };
const core = { info() {}, warning(message) { throw new Error(message); } };
const sleep = async () => {};

test('a clean pull request with finished checks is ready', () => {
    const result = miso.evaluatePullRequest({ pr: pr(), checkRuns: [check('lint'), check('tests', 'skipped'), check('PR Label Warning', 'neutral')], workflowRuns: [workflowRun()] });
    assert.deepEqual(result, { state: 'ready', reasons: [] });
});

test('drafts and closed pull requests are skipped', () => {
    assert.equal(miso.evaluatePullRequest({ pr: pr({ draft: true }), checkRuns: [check('lint')] }).state, 'skip');
    assert.equal(miso.evaluatePullRequest({ pr: pr({ state: 'closed' }), checkRuns: [check('lint')] }).state, 'skip');
});

test('Miso stays quiet while checks run or before any check exists', () => {
    assert.equal(miso.evaluatePullRequest({ pr: pr(), checkRuns: [check('lint'), check('tests', null, { status: 'in_progress' })] }).state, 'pending');
    assert.equal(miso.evaluatePullRequest({ pr: pr(), checkRuns: [] }).state, 'pending');
    assert.equal(miso.evaluatePullRequest({ pr: pr({ mergeable: null }), checkRuns: [check('lint')] }).state, 'pending');
    assert.equal(miso.evaluatePullRequest({ pr: pr(), checkRuns: [check('lint')], statuses: [{ context: 'ci', state: 'pending' }] }).state, 'pending');
});

test('her own running check does not hold the verdict back', () => {
    const result = miso.evaluatePullRequest({ pr: pr(), checkRuns: [check('lint'), check('🐯 Miso merge check', null, { status: 'in_progress' })], workflowRuns: [workflowRun()] });
    assert.equal(result.state, 'ready');
});

test('only the latest run of each check counts', () => {
    const checkRuns = [check('tests', 'failure', { id: 1 }), check('tests', 'success', { id: 2 })];
    assert.equal(miso.evaluatePullRequest({ pr: pr(), checkRuns, workflowRuns: [workflowRun()] }).state, 'ready');
    const rerunFailed = [check('tests', 'success', { id: 1 }), check('tests', 'failure', { id: 2 })];
    assert.equal(miso.evaluatePullRequest({ pr: pr(), checkRuns: rerunFailed }).state, 'blocked');
});

test('every kind of blocker is listed, even while other checks still run', () => {
    const result = miso.evaluatePullRequest({
        pr: pr({ mergeable: false, labels: [{ name: '🔨 Needs Work' }, { name: '🟩 ⬤○○○○' }] }),
        checkRuns: [check('lint', 'failure'), check('e2e', 'timed_out'), check('tests', null, { status: 'queued' })],
        statuses: [{ context: 'deploy', state: 'error' }],
        reviews: [
            { user: { login: 'reviewer' }, state: 'APPROVED' },
            { user: { login: 'reviewer' }, state: 'CHANGES_REQUESTED' },
            { user: { login: 'reviewer' }, state: 'COMMENTED' },
            { user: { login: 'helper' }, state: 'CHANGES_REQUESTED' },
            { user: { login: 'helper' }, state: 'DISMISSED' },
        ],
    });
    assert.equal(result.state, 'blocked');
    assert.deepEqual(result.reasons, [
        'This branch has merge conflicts with `staging`.',
        'The **lint** check failed.',
        'The **e2e** check timed out.',
        'The **deploy** status reported an error.',
        '@reviewer asked for changes.',
        'It has the **🔨 Needs Work** label.',
    ]);
});

test('every blocking label from the Pull Request Manager blocks Miso too', () => {
    const workflow = fs.readFileSync(new URL('../.github/workflows/pr-auto-manager.yml', import.meta.url), 'utf8');
    const shared = require('../.github/miso/labels.cjs');
    assert.equal(miso.BLOCKING_LABELS, shared.BLOCKING_LABELS);
    assert.match(workflow, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
    assert.match(workflow, /const \{ BLOCKING_LABELS \} = require\(`\$\{process\.env\.GITHUB_WORKSPACE\}\/\.github\/miso\/labels\.cjs`\)/);
    assert.match(workflow, /BLOCKING_LABELS\.has\(name\)/);
    for (const [oldName, newName] of [
        ['⛔ Don\'t Merge', 'Do not merge (claws out)'],
        ['🔨 Needs Work', 'Needs work (back to the basket)'],
        ['🔬 Needs Testing', 'Needs testing (paw check)'],
        ['⛔ Waiting For External/Upstream', 'Waiting on upstream (catnap)'],
        ['💥💣 Breaking Changes', 'Breaking change (hiss)'],
    ]) {
        for (const name of [oldName, newName]) {
            const result = miso.evaluatePullRequest({ pr: pr({ labels: [{ name }] }), checkRuns: [check('lint')] });
            assert.deepEqual(result, { state: 'blocked', reasons: [`It has the **${name}** label.`] });
        }
    }
});

test('every character has Sunburst and Flare pictures and lines for both states', () => {
    const ids = new Set();
    for (const state of ['ready', 'blocked']) {
        assert.deepEqual(Object.keys(gallery[state]).sort(), ['kris', 'miso', 'nori', 'taro']);
        for (const [character, models] of Object.entries(gallery[state])) {
            assert.ok(miso.CHARACTERS[character].headings[state]);
            assert.ok(miso.CHARACTERS[character].messages[state].length > 0);
            assert.deepEqual(Object.keys(models).sort(), character === 'kris' ? ['sunburst'] : ['flare', 'sunburst']);
            for (const [model, pictures] of Object.entries(models)) {
                assert.ok(pictures.length > 0);
                for (const picture of pictures) {
                    assert.match(picture.id, new RegExp(`^${character}-${state}-\\d+-${model}$`));
                    assert.match(picture.url, /^https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]{36}$/);
                    assert.ok(picture.alt.length > 0);
                    assert.ok(!ids.has(picture.id), `duplicate picture id ${picture.id}`);
                    ids.add(picture.id);
                }
            }
        }
    }
});

test('the character is rolled first, then the model, then one of its pictures', () => {
    assert.equal(miso.pickPicture('ready', () => 0).id, gallery.ready.miso.sunburst[0].id);
    assert.equal(miso.pickPicture('blocked', () => 0.99).id, gallery.blocked.kris.sunburst.at(-1).id);
    assert.equal(miso.pickPicture('blocked', () => 0.5).character, 'taro');
    const rolls = [0.7, 0.99, 0];
    const nori = miso.pickPicture('blocked', () => rolls.shift());
    assert.equal(nori.id, gallery.blocked.nori.flare[0].id);
    assert.equal(nori.character, 'nori');
    assert.equal(nori.model, 'flare');
});

test('Yukkuri Kris is the rare one', () => {
    const weights = Object.fromEntries(Object.entries(miso.CHARACTERS).map(([name, character]) => [name, character.weight]));
    const total = Object.values(weights).reduce((sum, weight) => sum + weight, 0);
    assert.equal(weights.kris / total, 0.1);
    assert.equal(weights.miso, weights.taro);
    assert.equal(weights.taro, weights.nori);
    assert.equal(miso.pickPicture('ready', () => 0.89).character, 'nori');
    assert.equal(miso.pickPicture('ready', () => 0.9).character, 'kris');
});

test('every line follows the house writing rules', () => {
    for (const character of Object.values(miso.CHARACTERS)) {
        const lines = [...Object.values(character.headings), ...character.messages.ready, ...character.messages.blocked];
        for (const line of lines) {
            assert.doesNotMatch(line, /\u2014/, line);
            assert.doesNotMatch(line, /\bpurr/i, line);
            assert.doesNotMatch(line, /\b(color|favorite|realize|organize)\b/i, line);
        }
    }
});

test('the comment keeps its picture while the state holds and redraws when it flips', () => {
    const blocked = { state: 'blocked', reasons: ['The **lint** check failed.'] };
    const first = miso.planComment({ evaluation: blocked, existingBody: undefined, sha: SHA, random: () => 0 });
    assert.match(first, /state=blocked picture=miso-blocked-1-sunburst message=0/);
    assert.match(first, /Miso says: merge blocked/);
    assert.match(first, /- The \*\*lint\*\* check failed\./);
    assert.match(first, /Picture drawn by Sunburst\. Checked at commit `abcdef1`\./);
    assert.doesNotMatch(first, /\u2014/);

    assert.equal(miso.planComment({ evaluation: blocked, existingBody: first, sha: SHA, random: () => 0.99 }), null);

    const moreReasons = { state: 'blocked', reasons: ['The **lint** check failed.', 'It has the **🔨 Needs Work** label.'] };
    const updated = miso.planComment({ evaluation: moreReasons, existingBody: first, sha: SHA, random: () => 0.99 });
    assert.match(updated, /picture=miso-blocked-1-sunburst message=0/);
    assert.match(updated, /Needs Work/);

    const ready = miso.planComment({ evaluation: { state: 'ready', reasons: [] }, existingBody: updated, sha: SHA, random: () => 0.99 });
    assert.match(ready, /state=ready picture=kris-ready-1-sunburst message=1/);
    assert.match(ready, /A wild Yukkuri Kris appeared: ready to merge/);
    assert.match(ready, /Picture drawn by Sunburst/);
    assert.doesNotMatch(ready, /^- /m);

    assert.equal(miso.planComment({ evaluation: { state: 'pending', reasons: [] }, existingBody: ready, sha: SHA }), null);
});

test('run posts one comment and later edits it in place', async () => {
    const fresh = fakeGitHub({ pull: pr(), checkRuns: [check('lint')], workflowRuns: [workflowRun()] });
    assert.deepEqual(await miso.run({ ...fresh, context, core, sleep, random: () => 0 }), { 7: 'ready' });
    assert.equal(fresh.calls.created.length, 1);
    assert.equal(fresh.calls.created[0].issue_number, 7);
    assert.match(fresh.calls.created[0].body, /ready to merge/);

    const existing = { id: 99, user: { login: 'github-actions[bot]' }, body: fresh.calls.created[0].body };
    const flipped = fakeGitHub({ pull: pr(), checkRuns: [check('lint', 'failure')], workflowRuns: [workflowRun()], comments: [{ id: 5, user: { login: 'someone' }, body: miso.MARKER }, existing] });
    assert.deepEqual(await miso.run({ ...flipped, context, core, sleep, random: () => 0 }), { 7: 'blocked' });
    assert.equal(flipped.calls.created.length, 0);
    assert.equal(flipped.calls.updated.length, 1);
    assert.equal(flipped.calls.updated[0].comment_id, 99);
    assert.match(flipped.calls.updated[0].body, /merge blocked/);
});

test('run leaves drafts, running checks and unchanged comments alone', async () => {
    const draft = fakeGitHub({ pull: pr({ draft: true }), checkRuns: [check('lint')] });
    assert.deepEqual(await miso.run({ ...draft, context, core, sleep }), { 7: 'skip' });

    const running = fakeGitHub({ pull: pr(), checkRuns: [check('lint', null, { status: 'in_progress' })] });
    assert.deepEqual(await miso.run({ ...running, context, core, sleep }), { 7: 'pending' });

    const body = miso.planComment({ evaluation: { state: 'ready', reasons: [] }, sha: SHA, random: () => 0 });
    const same = fakeGitHub({ pull: pr(), checkRuns: [check('lint')], workflowRuns: [workflowRun()], comments: [{ id: 99, user: { login: 'github-actions[bot]' }, body }] });
    await miso.run({ ...same, context, core, sleep });
    for (const fake of [draft, running, same]) {
        assert.equal(fake.calls.created.length + fake.calls.updated.length, 0);
    }
});

function fakeClock() {
    const clock = { time: 0, naps: [] };
    clock.now = () => clock.time;
    clock.sleep = async ms => { clock.naps.push(ms); clock.time += ms; };
    return clock;
}

test('Miso waits for running checks before judging', async () => {
    const clock = fakeClock();
    const fake = fakeGitHub({
        pull: pr(),
        checkRunsQueue: [
            [check('lint'), check('tests', null, { status: 'in_progress' })],
            [check('lint'), check('tests')],
        ],
    });
    await miso.waitForFinishedChecks({ ...fake, owner: 'platberlitz', repo: 'Neconyan', sha: SHA, sleep: clock.sleep, core, now: clock.now });
    assert.equal(fake.calls.checks, 2);
    assert.deepEqual(clock.naps, [15000]);
});

test('an empty check list only settles after a quiet minute', async () => {
    const clock = fakeClock();
    const fake = fakeGitHub({ pull: pr(), checkRunsQueue: [[]] });
    await miso.waitForFinishedChecks({ ...fake, owner: 'platberlitz', repo: 'Neconyan', sha: SHA, sleep: clock.sleep, core, now: clock.now });
    assert.equal(fake.calls.checks, 5);
    assert.equal(clock.time, 60000);
});

test('the shared deadline stops the wait and warns', async () => {
    const clock = fakeClock();
    const warnings = [];
    const fake = fakeGitHub({ pull: pr(), checkRunsQueue: [[check('tests', null, { status: 'in_progress' })]] });
    const deadline = clock.now() + 60000;
    await miso.waitForFinishedChecks({
        ...fake,
        owner: 'platberlitz',
        repo: 'Neconyan',
        sha: SHA,
        sleep: clock.sleep,
        core: { warning: message => warnings.push(message) },
        now: clock.now,
        deadline,
    });
    assert.equal(clock.time, 60000);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /still running after 15 minutes/);
});

test('settleChecks waits, then re-reads the pull request before posting', async () => {
    const clock = fakeClock();
    const fake = fakeGitHub({
        pull: pr(),
        checkRunsQueue: [
            [check('tests', null, { status: 'in_progress' })],
            [check('tests')],
        ],
        workflowRuns: [workflowRun()],
    });
    assert.deepEqual(await miso.run({ ...fake, context, core, settleChecks: true, sleep: clock.sleep, now: clock.now, random: () => 0 }), { 7: 'ready' });
    assert.equal(fake.calls.created.length, 1);
    assert.ok(fake.calls.gets >= 2, 'the pull request is read again after the wait');
});

test('settleChecks stops when the pull request closes while waiting', async () => {
    const clock = fakeClock();
    let reads = 0;
    const pull = pr();
    const fake = fakeGitHub({
        pull,
        onGet: () => { if (++reads > 1) pull.state = 'closed'; },
        checkRunsQueue: [
            [check('tests', null, { status: 'in_progress' })],
            [check('tests')],
        ],
    });
    assert.deepEqual(await miso.run({ ...fake, context, core, settleChecks: true, sleep: clock.sleep, now: clock.now }), { 7: 'skip' });
    assert.equal(fake.calls.created.length, 0);
    assert.equal(fake.calls.updated.length, 0);
});

test('the workflow job name matches the check Miso ignores', () => {
    const workflow = fs.readFileSync(new URL('../.github/workflows/pr-miso.yml', import.meta.url), 'utf8');
    assert.match(workflow, /name: 🐯 Miso merge check\n/);
    assert.match(workflow, /sparse-checkout: \.github\/miso/);
    assert.match(workflow, /push:\n\s{4}branches: \[staging\]/);
    assert.match(workflow, /pull_request:\n\s{4}types: \[[^\]]*opened[^\]]*synchronize/);
    assert.doesNotMatch(workflow, /pull_request_target:|workflow_run:/);
    assert.match(workflow, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
    assert.match(workflow, /ref: \$\{\{ github\.event\.pull_request\.base\.ref \|\| github\.ref \}\}/);
    assert.match(workflow, /timeout-minutes: 20/);
    assert.match(workflow, /miso\.optionsForEvent\?\.\(context\) \?\? \{ settleChecks: true \}/);
    assert.match(workflow, /miso\.run\(\{ github, context, core, \.\.\.options \}\)/);
});

test('each pull request has its own concurrency queue', () => {
    const workflow = fs.readFileSync(new URL('../.github/workflows/pr-miso.yml', import.meta.url), 'utf8');
    const concurrency = workflow.match(/^concurrency:\n((?:\s{2}.*\n)+)/m)?.[1] || '';
    assert.match(concurrency, /^\s{2}group: miso-merge-check-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}$/m);
    assert.match(concurrency, /^\s{2}cancel-in-progress: true$/m);
    assert.doesNotMatch(workflow, /group: miso-merge-check\s*$/m, 'one shared group lets any pull request cancel the others');
});

test('pull request events check one pull request and staging pushes sweep without waiting', () => {
    assert.deepEqual(miso.optionsForEvent({ payload: { pull_request: { number: 434 } } }), { pullNumber: 434, settleChecks: true });
    assert.deepEqual(miso.optionsForEvent({ payload: { review: {}, pull_request: { number: 433 } } }), { pullNumber: 433, settleChecks: true });
    assert.deepEqual(miso.optionsForEvent({ payload: { ref: 'refs/heads/staging' } }), { pullNumber: null, settleChecks: false });
    assert.deepEqual(miso.optionsForEvent({ payload: {} }), { pullNumber: null, settleChecks: false });
});

test('a pull request run never waits on another pull request', async () => {
    const clock = fakeClock();
    const ready = pr({ number: 434 });
    const busy = pr({ number: 433, head: { sha: 'busy' } });
    const fake = fakeGitHub({ pull: ready, pulls: [busy, ready], checkRuns: [check('lint')], workflowRuns: [workflowRun()] });
    const results = await miso.run({ ...fake, context, core, ...miso.optionsForEvent({ payload: { pull_request: { number: 434 } } }), sleep: clock.sleep, now: clock.now, random: () => 0 });
    assert.deepEqual(results, { 434: 'ready' });
    assert.equal(fake.calls.lists, 0, 'the open pull request list is not read');
    assert.deepEqual([...new Set(fake.calls.gotNumbers)], [434]);
    assert.equal(fake.calls.created.length, 1);
    assert.equal(fake.calls.created[0].issue_number, 434);
    assert.equal(clock.time, 0);
});

test('a staging sweep reports every pull request without waiting for running checks', async () => {
    const clock = fakeClock();
    const fake = fakeGitHub({
        pull: pr(),
        pulls: [pr({ number: 7 }), pr({ number: 8, mergeable: false })],
        checkRuns: [check('lint'), check('tests', null, { status: 'in_progress' })],
    });
    const results = await miso.run({ ...fake, context, core, ...miso.optionsForEvent({ payload: { ref: 'refs/heads/staging' } }), sleep: clock.sleep, now: clock.now, random: () => 0 });
    assert.deepEqual(results, { 7: 'pending', 8: 'blocked' });
    assert.deepEqual(clock.naps, []);
    assert.equal(fake.calls.created.length, 1);
    assert.equal(fake.calls.created[0].issue_number, 8);
});

test('when two runs post at once the oldest comment is kept', async () => {
    const earlier = { id: 50, user: { login: 'github-actions[bot]' }, body: miso.planComment({ evaluation: { state: 'ready', reasons: [] }, sha: SHA, random: () => 0.5 }) };
    const fake = fakeGitHub({
        pull: pr(),
        checkRuns: [check('lint')],
        workflowRuns: [workflowRun()],
        createdId: 60,
        commentsQueue: [[], [earlier, { id: 60, user: { login: 'github-actions[bot]' }, body: 'ours' }]],
    });
    assert.deepEqual(await miso.run({ ...fake, context, core, sleep, random: () => 0 }), { 7: 'ready' });
    assert.deepEqual(fake.calls.deleted.map(call => call.comment_id), [60]);
    assert.equal(fake.calls.updated.length, 1);
    assert.equal(fake.calls.updated[0].comment_id, 50);
    assert.equal(fake.calls.updated[0].body, fake.calls.created[0].body);

    const alone = fakeGitHub({ pull: pr(), checkRuns: [check('lint')], workflowRuns: [workflowRun()], createdId: 60, commentsQueue: [[], [{ id: 60, user: { login: 'github-actions[bot]' }, body: 'ours' }]] });
    await miso.run({ ...alone, context, core, sleep, random: () => 0 });
    assert.equal(alone.calls.deleted.length + alone.calls.updated.length, 0);
});

test('unapproved fork PR with only PR Label Warning and label checks stays pending', async () => {
    const labelChecks = [
        check('Check Merge Blocking Labels'),
        check('Label PR by Title, Size and Files'),
        check('PR Label Warning', 'neutral'),
    ];
    const unapprovedRuns = [
        workflowRun('✅ Pull Request Checks', { id: 10, status: 'action_required', conclusion: null }),
        workflowRun('🧾 PR Metadata', { id: 11, status: 'action_required', conclusion: null }),
    ];
    assert.deepEqual(
        miso.evaluatePullRequest({ pr: pr(), checkRuns: labelChecks, workflowRuns: unapprovedRuns }),
        { state: 'pending', reasons: [] },
    );

    const fake = fakeGitHub({ pull: pr(), checkRuns: labelChecks, workflowRuns: unapprovedRuns });
    assert.deepEqual(await miso.run({ ...fake, context, core, sleep }), { 7: 'pending' });
    assert.equal(fake.calls.created.length, 0);
    assert.equal(fake.calls.workflowRuns, 1);
    assert.equal(fake.calls.workflowRunArgs[0].head_sha, SHA);
    assert.equal(fake.calls.workflowRunArgs[0].event, 'pull_request');
});

test('completed failing workflow with zero jobs blocks the pull request', () => {
    const labelChecks = [
        check('Check Merge Blocking Labels'),
        check('Label PR by Title, Size and Files'),
        check('PR Label Warning', 'neutral'),
    ];
    const failedResult = miso.evaluatePullRequest({
        pr: pr(),
        checkRuns: labelChecks,
        workflowRuns: [workflowRun('✅ Pull Request Checks', { status: 'completed', conclusion: 'failure' })],
    });
    assert.deepEqual(failedResult, {
        state: 'blocked',
        reasons: ['The **✅ Pull Request Checks** workflow failed.'],
    });

    const approvalRejected = miso.evaluatePullRequest({
        pr: pr(),
        checkRuns: labelChecks,
        workflowRuns: [workflowRun('✅ Pull Request Checks', { status: 'completed', conclusion: 'action_required' })],
    });
    assert.deepEqual(approvalRejected, {
        state: 'blocked',
        reasons: ['The **✅ Pull Request Checks** workflow is waiting for someone to approve it.'],
    });
});

test('draft-to-ready fork PR is not deadlocked by own action_required workflow', async () => {
    const fake = fakeGitHub({
        pull: pr(),
        checkRuns: [check('lint')],
        workflowRuns: [
            workflowRun('✅ Pull Request Checks', { id: 1 }),
            workflowRun('🧾 PR Metadata', { id: 2 }),
            workflowRun('🐯 Miso Merge Check', { id: 3, status: 'action_required', conclusion: null }),
        ],
    });
    assert.deepEqual(await miso.run({ ...fake, context, core, sleep, random: () => 0 }), { 7: 'ready' });
    assert.equal(fake.calls.created.length, 1);
    assert.match(fake.calls.created[0].body, /ready to merge/);
});

test('positive workflow evidence and event/SHA isolation hold premature ready', () => {
    assert.equal(
        miso.evaluatePullRequest({ pr: pr(), checkRuns: [check('lint')], workflowRuns: [] }).state,
        'pending',
    );
    assert.equal(
        miso.evaluatePullRequest({ pr: pr(), checkRuns: [check('lint')], workflowRuns: [workflowRun('🧾 PR Metadata')] }).state,
        'pending',
    );
    assert.equal(
        miso.evaluatePullRequest({
            pr: pr(),
            checkRuns: [check('Check Merge Blocking Labels'), check('Label PR by Title, Size and Files')],
            workflowRuns: [workflowRun('✅ Pull Request Checks', { conclusion: 'skipped' })],
        }).state,
        'pending',
    );

    for (const status of ['queued', 'in_progress', 'waiting', 'pending', 'requested']) {
        assert.equal(
            miso.evaluatePullRequest({
                pr: pr(),
                checkRuns: [check('lint')],
                workflowRuns: [workflowRun('✅ Pull Request Checks', { id: 1 }), workflowRun('🧾 PR Metadata', { id: 2, status, conclusion: null })],
            }).state,
            'pending',
        );
    }

    assert.equal(
        miso.evaluatePullRequest({
            pr: pr(),
            checkRuns: [check('lint')],
            workflowRuns: [
                workflowRun('✅ Pull Request Checks', { id: 1, head_sha: 'other-sha' }),
                workflowRun('🧾 PR Metadata', { id: 2, event: 'pull_request_target' }),
                workflowRun('Deploy', { id: 3, event: 'push' }),
                workflowRun('Manual', { id: 4, event: 'workflow_dispatch' }),
            ],
        }).state,
        'pending',
    );

    assert.equal(
        miso.evaluatePullRequest({
            pr: pr(),
            checkRuns: [check('lint')],
            workflowRuns: [
                workflowRun('✅ Pull Request Checks', { id: undefined, status: 'queued', conclusion: null }),
                workflowRun('✅ Pull Request Checks', { id: 5, status: 'completed', conclusion: 'success' }),
            ],
        }).state,
        'ready',
    );
});

test('own in-progress workflow on same-repo PR does not hold ready back', () => {
    const result = miso.evaluatePullRequest({
        pr: pr(),
        checkRuns: [check('lint')],
        workflowRuns: [
            workflowRun('✅ Pull Request Checks', { id: 1 }),
            workflowRun('🧾 PR Metadata', { id: 2 }),
            workflowRun('🐯 Miso Merge Check', { id: 3, status: 'in_progress', conclusion: null }),
        ],
    });
    assert.equal(result.state, 'ready');
});

test('unavailable workflow lookup requires all 10 PR checks and propagates non-403 errors', async () => {
    const labelChecks = [
        check('Check Merge Blocking Labels'),
        check('Label PR by Title, Size and Files'),
        check('PR Label Warning', 'neutral'),
    ];
    assert.equal(
        miso.evaluatePullRequest({ pr: pr(), checkRuns: labelChecks, workflowRunsAvailable: false }).state,
        'pending',
    );
    assert.equal(
        miso.evaluatePullRequest({ pr: pr(), checkRuns: [...labelChecks, ...prChecksRuns()], workflowRunsAvailable: false }).state,
        'ready',
    );
    assert.equal(
        miso.evaluatePullRequest({
            pr: pr(),
            checkRuns: [...labelChecks, ...prChecksRuns().filter(run => run.name !== '✅ Run Server Tests on PR (4/4)')],
            workflowRunsAvailable: false,
        }).state,
        'pending',
    );
    assert.deepEqual(
        miso.evaluatePullRequest({
            pr: pr(),
            checkRuns: [
                ...labelChecks,
                ...prChecksRuns().map(run => (
                    run.name === '✅ Run Server Tests on PR (2/4)'
                        ? { ...run, conclusion: 'failure' }
                        : run
                )),
            ],
            workflowRunsAvailable: false,
        }),
        {
            state: 'blocked',
            reasons: ['The **✅ Run Server Tests on PR (2/4)** check failed.'],
        },
    );
    assert.equal(
        miso.evaluatePullRequest({ pr: pr(), checkRuns: [...labelChecks, ...prChecksRuns({ conclusion: 'skipped' })], workflowRunsAvailable: false }).state,
        'pending',
    );

    const omittedPending = fakeGitHub({ pull: pr(), checkRuns: labelChecks, omitActions: true });
    assert.deepEqual(await miso.run({ ...omittedPending, context, core, sleep }), { 7: 'pending' });
    assert.equal(omittedPending.calls.created.length, 0);

    const forbiddenPending = fakeGitHub({ pull: pr(), checkRuns: labelChecks, actionsError: { status: 403, message: 'Resource not accessible by integration' } });
    assert.deepEqual(await miso.run({ ...forbiddenPending, context, core, sleep }), { 7: 'pending' });
    assert.equal(forbiddenPending.calls.created.length, 0);

    const omittedReady = fakeGitHub({ pull: pr(), checkRuns: prChecksRuns(), omitActions: true });
    assert.deepEqual(await miso.run({ ...omittedReady, context, core, sleep, random: () => 0 }), { 7: 'ready' });
    assert.equal(omittedReady.calls.created.length, 1);

    const forbiddenReady = fakeGitHub({ pull: pr(), checkRuns: prChecksRuns(), actionsError: { status: 403, message: 'Forbidden' } });
    assert.deepEqual(await miso.run({ ...forbiddenReady, context, core, sleep, random: () => 0 }), { 7: 'ready' });
    assert.equal(forbiddenReady.calls.created.length, 1);

    const warnings = [];
    const serverError = fakeGitHub({ pull: pr(), checkRuns: prChecksRuns(), actionsError: { status: 500, message: 'Internal Server Error' } });
    assert.deepEqual(await miso.run({ ...serverError, context, core: { info() {}, warning: msg => warnings.push(msg) }, sleep }), { 7: 'error' });
    assert.equal(warnings.length, 1);
});

test('real blockers still block when fork PR is unapproved or has PR Label Warning', () => {
    const labelChecks = [check('PR Label Warning', 'neutral')];
    const unapprovedRuns = [workflowRun('✅ Pull Request Checks', { status: 'action_required', conclusion: null })];

    assert.deepEqual(
        miso.evaluatePullRequest({ pr: pr({ mergeable: false }), checkRuns: labelChecks, workflowRuns: unapprovedRuns }),
        { state: 'blocked', reasons: ['This branch has merge conflicts with `staging`.'] },
    );
    assert.deepEqual(
        miso.evaluatePullRequest({ pr: pr({ labels: [{ name: '🔨 Needs Work' }] }), checkRuns: labelChecks, workflowRuns: unapprovedRuns }),
        { state: 'blocked', reasons: ['It has the **🔨 Needs Work** label.'] },
    );
});

test('waitForFinishedChecks polls active workflows, skips stalling on action_required, and caches 403', async () => {
    const clock = fakeClock();
    const pollingFake = fakeGitHub({
        pull: pr(),
        checkRunsQueue: [
            [check('✅ Validate PR Metadata')],
            [check('✅ Validate PR Metadata'), check('lint')],
        ],
        workflowRunsQueue: [
            [workflowRun('🧾 PR Metadata', { id: 1 }), workflowRun('✅ Pull Request Checks', { id: 2, status: 'queued', conclusion: null })],
            [workflowRun('🧾 PR Metadata', { id: 1 }), workflowRun('✅ Pull Request Checks', { id: 2 })],
        ],
    });
    await miso.waitForFinishedChecks({ ...pollingFake, owner: 'platberlitz', repo: 'Neconyan', sha: SHA, sleep: clock.sleep, core, now: clock.now });
    assert.equal(pollingFake.calls.workflowRuns, 2);
    assert.deepEqual(clock.naps, [15000]);

    const approvalClock = fakeClock();
    const approvalFake = fakeGitHub({
        pull: pr(),
        checkRuns: [check('PR Label Warning', 'neutral')],
        workflowRuns: [workflowRun('✅ Pull Request Checks', { status: 'action_required', conclusion: null })],
    });
    await miso.waitForFinishedChecks({ ...approvalFake, owner: 'platberlitz', repo: 'Neconyan', sha: SHA, sleep: approvalClock.sleep, core, now: approvalClock.now });
    assert.equal(approvalClock.time, 0);
    assert.deepEqual(approvalClock.naps, []);

    const settleClock = fakeClock();
    const forbiddenSettle = fakeGitHub({
        pull: pr(),
        checkRunsQueue: [
            [check('PR Label Warning', 'neutral')],
            [check('PR Label Warning', 'neutral'), ...prChecksRuns()],
        ],
        actionsError: { status: 403, message: 'Forbidden' },
    });
    assert.deepEqual(
        await miso.run({ ...forbiddenSettle, context, core, settleChecks: true, sleep: settleClock.sleep, now: settleClock.now, random: () => 0 }),
        { 7: 'ready' },
    );
    assert.equal(forbiddenSettle.calls.workflowRuns, 1);
    assert.equal(forbiddenSettle.calls.checks, 3);
    assert.deepEqual(settleClock.naps, [15000]);
});

test('workflow names, permissions, and advisory checks stay synced with workflow files', () => {
    const misoWorkflow = fs.readFileSync(new URL('../.github/workflows/pr-miso.yml', import.meta.url), 'utf8');
    const misoName = misoWorkflow.match(/^name:\s*(.+)$/m)?.[1]?.trim();
    assert.ok(miso.OWN_WORKFLOW_NAMES.has(misoName));
    const permissions = misoWorkflow.match(/^permissions:\n((?:\s{2}.*\n)+)/m)?.[1] || '';
    assert.match(permissions, /^\s{2}actions: read$/m);

    const prChecksWorkflow = fs.readFileSync(new URL('../.github/workflows/pr-checks.yml', import.meta.url), 'utf8');
    const prChecksDoc = YAML.parse(prChecksWorkflow);
    assert.deepEqual([...miso.REQUIRED_WORKFLOW_NAMES], [prChecksDoc.name]);

    const expectedCheckNames = [];
    for (const [jobId, job] of Object.entries(prChecksDoc.jobs)) {
        const matrix = job.strategy?.matrix;
        if (!matrix) {
            expectedCheckNames.push(job.name);
            continue;
        }
        assert.equal(matrix.exclude, undefined, `${jobId} must not define strategy.matrix.exclude`);
        const axisEntries = Object.entries(matrix).filter(([key]) => key !== 'include' && key !== 'exclude');
        let combinations = [{}];
        for (const [axis, values] of axisEntries) {
            assert.ok(Array.isArray(values) && values.length > 0, `${jobId} matrix axis ${axis} must be a non-empty array`);
            combinations = combinations.flatMap(combo => values.map(value => ({ ...combo, [axis]: value })));
        }
        if (Array.isArray(matrix.include)) {
            combinations.push(...matrix.include);
        }
        for (const combo of combinations) {
            let expandedName = job.name;
            for (const [axis, value] of Object.entries(combo)) {
                const tokenRe = new RegExp(`\\$\\{\\{\\s*matrix\\.${axis}\\s*\\}\\}`, 'g');
                assert.match(expandedName, tokenRe, `${jobId} name must interpolate matrix.${axis}`);
                expandedName = expandedName.replace(tokenRe, String(value));
            }
            assert.doesNotMatch(expandedName, /\$\{\{/, `${jobId} name left unexpanded expression: ${expandedName}`);
            expectedCheckNames.push(expandedName);
        }
    }

    assert.equal(expectedCheckNames.length, 10);
    assert.deepEqual([...miso.REQUIRED_PR_CHECK_NAMES].sort(), [...expectedCheckNames].sort());

    const autoManagerWorkflow = fs.readFileSync(new URL('../.github/workflows/pr-auto-manager.yml', import.meta.url), 'utf8');
    const warningTitle = autoManagerWorkflow.match(/name:\s*'(PR Label Warning)'/)?.[1];
    assert.ok(miso.ADVISORY_CHECK_NAMES.has(warningTitle));
});
