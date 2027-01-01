// The optional Chatroom's server half (plan 10, C1): the feed checker, the
// prompt built only from the browser's view, the file beside the campaign with
// its endpoints, and the one background call after a narrated turn. Off is
// exactly the calls a turn makes today and on is exactly one more, sent once
// the reply and the choices are stored; whatever happens to that call, the
// turn, the event log and the rules stay as they were. Mock connections only.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import roomModule, { ROOM_LIMITS, checkedFeed, fitRows, publicRows } from '../src/boxes-and-kitties/modules/chatroom.js';
import { SPECIALIST_ROLE_IDS, expandRoleChoices, roleForModuleId } from '../src/boxes-and-kitties/model-routing.js';
import { canonicalJson } from '../src/boxes-and-kitties/rules/canonical.js';
import { RULES_HASH } from '../src/boxes-and-kitties/rules/version.js';
import { loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { CHATROOM_FILE_BYTES, cleanRoom, readRoom, roomAtTurn } from '../src/boxes-and-kitties/store/chatroom.js';
import { archiveDir, campaignDir, familySlotDir } from '../src/boxes-and-kitties/store/paths.js';
import { reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { verifyArchive } from '../src/boxes-and-kitties/store/seal.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { setConfigFilePath } from '../src/util.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { call, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const PART1 = fileURLToPath(new URL('./fixtures/boxes-and-kitties/part1-campaign/', import.meta.url));
const PART1_ID = 'rte5t2gvacofmrmp4t5h';
const FEED = [
    'chatroom-style|in-world',
    'chatroom|Ada Marsh|Lighthouse|42|That bell has not rung in years.',
    'chatroom-reply|Netmender|Dockside|150|Ada Marsh|You say that every spring.',
    'chatroom-end',
].join('\n');
const BEGIN = { scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true };

const stepOf = request => String(request.stepNamespace ?? '').replace(/:repair$/, '').split(':').at(-1);
const promptOf = request => request.messages.map(message => message.content).join('\n');
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function storyReply(step) {
    if (step === 'scene-plan') return '- Pip checks the quay.\n- The fog lifts a little.\n- The harbour waits.';
    if (step === 'choices') {
        return [
            ' sneak | normal | medium | exposure | progress | Slip past the harbour watch',
            '2 | lore | easy | low | time | info | Inspect the chalk mark on the pier',
            '3 | persuade | normal | medium | relationship | ally | Question Tam Wren by the lantern',
        ].join('\n');
    }
    return ' Pip stepped along the slick stone pier, heard the harbour bell ring twice, and spotted the chalk cipher beside the mooring ring.';
}

/** A story model that also writes the room; `room` answers, holds or fails the room's calls. */
function narrate(t, room = () => FEED) {
    const calls = [];
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock-story', fingerprint: 'mock-fp' },
        limits: { configured: 24576, context: 400000 },
        streamStory: false,
        generate: async request => {
            const step = stepOf(request);
            calls.push({ step, request });
            const live = liveChoiceText(request);
            if (live !== null) return { text: live, model: 'mock' };
            return { text: step === 'chatroom' ? await room(request) : storyReply(step), model: 'mock' };
        },
    });
    t.after(() => testing.setNarrator(null));
    return { calls, steps: () => calls.map(entry => entry.step), rooms: () => calls.filter(entry => entry.step === 'chatroom') };
}

async function begin(server, extra = {}) {
    const made = await call(server, 'POST', '/begin', { ...BEGIN, ...extra });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    await testing.idle();
    return made.data.campaignId;
}

const viewOf = async (server, id) => (await call(server, 'GET', `/campaigns/${id}`)).data;
const roomOf = async (server, id) => (await call(server, 'GET', `/campaigns/${id}/chatroom`)).data;

async function turnOn(server, id, extra = {}) {
    const { revision } = await roomOf(server, id);
    const on = await call(server, 'PUT', `/campaigns/${id}/chatroom`, { revision, enabled: true, ...extra });
    assert.equal(on.status, 200, JSON.stringify(on.data));
    return on.data;
}

async function until(check, message) {
    for (let round = 0; round < 1500; round += 1) {
        if (await check()) return;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(message);
}

async function play(server, id, { idle = true } = {}) {
    const view = await viewOf(server, id);
    const card = view.state.choices.offered.find(choice => choice.risk !== 'deadly') ?? view.state.choices.offered[0];
    const sent = await call(server, 'POST', `/campaigns/${id}/choose`, { seq: view.state.seq, choiceId: card.id });
    assert.equal(sent.status, 202, JSON.stringify(sent.data));
    if (idle) await testing.idle();
    else await until(async () => (await viewOf(server, id)).state.phase !== 'narrating', 'the turn is told');
}

test('the feed checker clamps style, tone, lengths, markup and polls, and stops at chatroom-end', () => {
    const feed = checkedFeed([
        'Here is your feed:',
        '```',
        'chatroom-style|myspace',
        `chatroom|${'N'.repeat(90)}|${'L'.repeat(90)}|18|${'word '.repeat(300)}`,
        'chatroom|Odd|tone|99|Not one of the seven.',
        'chatroom|Bold|x|42|<b onclick="x()">Loud</b> <script>alert(1)</script>words | with a pipe <3',
        'chatroom-poll|Ada|Who rang it?',
        'chatroom-option|The sea|70',
        'chatroom-option|Tam|30',
        'chatroom-poll|Bram|A second poll?',
        'chatroom-option|Yes|50',
        'chatroom-option|No|50',
        'chatroom-you|Pip|I never said this.',
        'chatroom|Anon||205|> be me',
        '> hear bell',
        'chatroom-event|Notice pinned by the Harbourmaster',
        'chatroom-end',
        'chatroom|Late|x|42|After the end.',
    ].join('\n'), { style: 'reddit' });
    assert.equal(feed.style, 'reddit', 'an unknown style falls back to the campaign\'s');
    const rows = publicRows(feed.rows);
    assert.deepEqual(rows.map(row => row.kind), ['post', 'post', 'poll', 'post', 'event']);
    assert.equal(rows[0].name.length, ROOM_LIMITS.name);
    assert.equal(rows[0].label.length, ROOM_LIMITS.label);
    assert.ok(rows[0].text.length <= ROOM_LIMITS.text);
    assert.equal(rows[1].text, 'Loud alert(1)words / with a pipe <3');
    assert.deepEqual(rows[2], { kind: 'poll', name: 'Ada', question: 'Who rang it?', options: [{ label: 'The sea', percent: 70 }, { label: 'Tam', percent: 30 }] });
    assert.equal(rows[3].text, '> be me\n> hear bell');
    assert.ok(!JSON.stringify(rows).includes('After the end'));
    // The chosen style decides, whatever platform the reply's own first line names.
    for (const header of ['4chan', 'thread-board/4chan', 'mixed', 'Reddit', 'custom', '']) {
        for (const style of ['reddit', 'in-world', 'custom:abcdefghijklmnopqrst']) {
            assert.equal(checkedFeed(`chatroom-style|${header}\nchatroom|Anonymous|No.1|18|hi`, { style }).style, style, `${header} under ${style}`);
        }
    }
    assert.equal(checkedFeed('chatroom-style|4chan\nchatroom|Anonymous|No.1|18|hi').style, 'in-world');
    assert.deepEqual(checkedFeed('The room falls silent.').rows, []);
    assert.deepEqual(checkedFeed('chatroom-event|Only an event').rows, [], 'a feed needs at least one post');
    assert.deepEqual(checkedFeed('chatroom|A||18|hi\nchatroom-poll|A|One option?\nchatroom-option|Yes|100').rows, ['chatroom|A||18|hi'], 'a poll needs two options');
});

test('feeds and the file stay inside their caps, oldest first, and a damaged file is an empty room', t => {
    const post = n => `chatroom|N${n}||18|${'x'.repeat(100)}`;
    const many = Array.from({ length: 80 }, (_, n) => post(n));
    assert.equal(fitRows(many).length, 60);
    assert.equal(fitRows(many)[0], many[20]);
    const heavy = Array.from({ length: 40 }, (_, n) => `chatroom|N${n}||18|${'é'.repeat(290)}`);
    assert.ok(fitRows(heavy).join('\n').length > 0 && Buffer.byteLength(fitRows(heavy).join('\n')) <= 8 * 1024);
    assert.equal(fitRows(['chatroom-poll|A|Q?', 'chatroom-option|1|50', 'chatroom-option|2|50', post(1)], { rows: 3 }).length, 1, 'never starts on a poll option');
    const room = cleanRoom({
        enabled: true, style: 'nonsense', revision: 4, extraCards: ['a.png', 'a.png', '../b.png', ...Array.from({ length: 20 }, (_, n) => `c${n}.png`)],
        feeds: Array.from({ length: 300 }, (_, n) => ({ turn: 300 - n, rows: heavy })),
    });
    assert.equal(room.style, 'in-world');
    assert.equal(room.extraCards.length, 12);
    assert.ok(Buffer.byteLength(JSON.stringify(room, null, 2)) <= CHATROOM_FILE_BYTES);
    assert.equal(room.feeds.at(-1).turn, 300, 'the newest feed is kept');
    assert.ok(room.feeds[0].turn > 1);
    assert.deepEqual(roomAtTurn(room, 200).feeds.map(feed => feed.turn).filter(turn => turn > 200), []);
    const dir = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'neconyan-bk-room-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    assert.equal(readRoom(dir), null);
    fs.writeFileSync(path.join(dir, 'chatroom.json'), '{ broken');
    assert.equal(readRoom(dir).enabled, false);
});

test('the chatroom role follows the Storyteller until the player picks its own model', () => {
    assert.ok(SPECIALIST_ROLE_IDS.includes('chatroom'));
    assert.equal(roleForModuleId('chatroom'), 'chatroom');
    const story = { narrator: { kind: 'profile', profileId: 'story' } };
    assert.deepEqual(expandRoleChoices('chatroom', story).choices, [story.narrator]);
    const own = { ...story, chatroom: { primary: { kind: 'profile', profileId: 'cheap' }, fallbacks: [] } };
    assert.deepEqual(expandRoleChoices('chatroom', own).choices, [{ kind: 'profile', profileId: 'cheap' }]);
    assert.deepEqual(expandRoleChoices('story', own).choices, [story.narrator]);
});

test('off is exactly today\'s calls, on is exactly one more, sent once the reply and choices are stored', async t => {
    const server = await startServer(t);
    let stored = null;
    let id = null;
    const model = narrate(t, () => {
        const { state } = loadCampaign(server.root, id);
        stored = { phase: state.phase, told: state.turns.at(-1)?.narration ?? '', offered: state.choices.offered.length };
        return FEED;
    });
    id = await begin(server);
    const openingCalls = model.calls.length;
    assert.equal(model.rooms().length, 0, 'the opening is not a turn');
    await play(server, id);
    const off = model.steps().slice(openingCalls);
    assert.ok(off.includes('narration') && off.includes('choices'));
    assert.equal(fs.existsSync(path.join(campaignDir(server.root, id), 'chatroom.json')), false, 'a room that was never on leaves no file');
    assert.equal((await viewOf(server, id)).chatroom, undefined);

    await turnOn(server, id);
    assert.equal(model.calls.length, openingCalls + off.length, 'the switch itself calls nothing');
    await play(server, id);
    const on = model.steps().slice(openingCalls + off.length);
    assert.equal(on.at(-1), 'chatroom', 'the room asks after everything the turn asks');
    assert.deepEqual(on.toSorted(), [...off, 'chatroom'].toSorted(), 'exactly one call more');
    assert.equal(stored.phase, 'awaiting-choice');
    assert.match(stored.told, /harbour bell/);
    assert.ok(stored.offered >= 3);
    const room = await roomOf(server, id);
    assert.equal(room.status.state, 'idle');
    assert.deepEqual(room.feeds.map(feed => feed.turn), [2]);
    assert.deepEqual(room.feeds[0].rows, [
        { kind: 'post', name: 'Ada Marsh', label: 'Lighthouse', tone: 42, text: 'That bell has not rung in years.' },
        { kind: 'reply', name: 'Netmender', label: 'Dockside', tone: 150, to: 'Ada Marsh', text: 'You say that every spring.' },
    ]);
    assert.deepEqual((await viewOf(server, id)).chatroom, { enabled: true, revision: room.revision, style: 'in-world', last: '2:2' });

    const offAgain = await call(server, 'PUT', `/campaigns/${id}/chatroom`, { revision: room.revision, enabled: false });
    assert.equal(offAgain.data.feeds.length, 1, 'turning it off keeps the saved feeds');
    const before = model.calls.length;
    await play(server, id);
    assert.deepEqual(model.steps().slice(before).toSorted(), off.toSorted());
});

test('nothing the player has not been shown reaches the prompt', async t => {
    const server = await startServer(t);
    const model = narrate(t);
    const id = await begin(server);
    const dir = campaignDir(server.root, id);
    // Plant markers in every hidden place of the saved campaign.
    const edit = (name, change) => {
        const file = path.join(dir, name);
        const value = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
        fs.writeFileSync(file, JSON.stringify(change(value), null, 2));
    };
    const hidden = name => `PLANTED ${name} SECRET`;
    edit('world.json', world => {
        for (const person of world.sealed.cast) Object.assign(person, { secret: hidden('cast'), wants: hidden('wants'), knows: hidden('knows') });
        for (const place of world.sealed.locations) place.notes = hidden('location');
        for (const fact of world.sealed.facts) fact.text = hidden('fact');
        return { ...world, sealed: { ...world.sealed, truth: hidden('truth'), plan: hidden('plan') } };
    });
    edit('campaign.json', campaign => ({ ...campaign, bible: [{ title: 'Court', text: hidden('bible'), spoiler: true }], worldInput: { premise: hidden('premise') }, openingDirection: hidden('direction') }));
    edit('persona.json', () => ({ schema: 'bk.persona/1', name: 'Pip', description: hidden('persona'), notes: [{ name: 'Note', description: hidden('note') }], campaignNotes: hidden('campaign notes') }));
    await turnOn(server, id);
    await play(server, id);
    assert.equal(model.rooms().length, 1);
    const prompt = promptOf(model.rooms()[0].request);
    assert.ok(!prompt.includes('PLANTED'), prompt.slice(Math.max(0, prompt.indexOf('PLANTED') - 80), prompt.indexOf('PLANTED') + 80));

    // And every string the files hold but the player's own view does not.
    const loaded = loadCampaign(server.root, id);
    const shown = JSON.stringify(await viewOf(server, id));
    const secrets = new Set();
    const collect = value => {
        if (typeof value === 'string') {
            const text = value.trim();
            if (text.length >= 16 && /\s/.test(text) && !shown.includes(JSON.stringify(text).slice(1, -1))) secrets.add(text);
        } else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(JSON.parse(fs.readFileSync(path.join(dir, 'world.json'), 'utf8')));
    collect(loaded.campaign);
    collect(loaded.state);
    assert.ok(secrets.size > 40, `the campaign really holds hidden text (${secrets.size})`);
    for (const secret of secrets) assert.ok(!prompt.includes(secret), secret);
    const { seed } = JSON.parse(fs.readFileSync(path.join(dir, 'secret.json'), 'utf8'));
    assert.ok(!prompt.includes(seed));
    // What it does hold: the told turn, the action, the hero by name.
    assert.match(prompt, /harbour bell ring twice/);
    assert.match(prompt, /Player character: Pip/);
    assert.match(prompt, /Ruling: /);
    assert.match(prompt, /the scene itself stays with the main story/i);
});

test('extra library characters join with their whole card, and a missing one is skipped', async t => {
    const server = await startServer(t);
    const tail = 'LAST LINE OF THE CARD.';
    const card = `Bram is a loud ferryman. ${'He counts every gull he has ever insulted. '.repeat(120)}${tail}`;
    fs.writeFileSync(path.join(server.directories.characters, 'bram.png'), makeCharacterPng({ name: 'Bram', description: card, personality: 'Loud.' }));
    const model = narrate(t);
    const id = await begin(server);
    const on = await turnOn(server, id, { extraCards: ['bram.png', 'gone.png'], style: 'reddit' });
    assert.deepEqual([on.extraCards, on.style], [['bram.png', 'gone.png'], 'reddit']);
    await play(server, id);
    const prompt = promptOf(model.rooms()[0].request);
    assert.ok(prompt.includes(tail));
    assert.ok(prompt.includes('chatroom-style|reddit'));
    assert.equal((await roomOf(server, id)).feeds.length, 1);
});

test('a failed, malformed or silent room leaves the turn, the event log and the rules unchanged', async t => {
    const server = await startServer(t);
    let mode = 'throw';
    let release = null;
    const model = narrate(t, () => {
        if (mode === 'throw') throw new Error('provider exploded');
        if (mode === 'prose') return 'The crowd murmurs, and nobody posts a thing.';
        if (mode === 'empty') return '';
        return new Promise(resolve => { release = () => resolve(FEED); });
    });
    let id;
    for (mode of ['throw', 'prose', 'empty']) {
        id = await begin(server);
        await turnOn(server, id);
        const count = model.rooms().length;
        await play(server, id);
        assert.equal(model.rooms().length, count + 1, `${mode}: one call, no repair`);
        const view = await viewOf(server, id);
        assert.equal(view.state.phase, 'awaiting-choice');
        assert.equal(view.storyteller.notice, null, 'the story\'s own notice says nothing about the room');
        assert.equal(view.state.turns.at(-1).narrationSource, 'model');
        const room = await roomOf(server, id);
        assert.deepEqual([room.status.state, room.status.kind, room.status.turn, room.status.canRetry], ['quiet', 'turn', view.state.turns.at(-1).n, true]);
        assert.ok(room.status.reason);
        assert.equal(room.feeds.length, 0);
    }

    // A silent provider: the turn is told and the next one is playable while the room still waits.
    mode = 'hold';
    id = await begin(server);
    const log = path.join(campaignDir(server.root, id), 'events.jsonl');
    await turnOn(server, id);
    await play(server, id, { idle: false });
    await until(() => release, 'the room asked');
    const told = digest(log);
    const state = canonicalJson(loadCampaign(server.root, id).state);
    assert.equal((await roomOf(server, id)).status.state, 'writing');
    assert.equal((await viewOf(server, id)).state.pending, null, 'nothing is pending for the player');
    release();
    await testing.idle();
    assert.equal((await roomOf(server, id)).feeds.length, 1);
    assert.equal(digest(log), told, 'a feed adds nothing to the event log');
    const after = loadCampaign(server.root, id);
    assert.equal(canonicalJson(after.state), state);
    assert.equal(after.campaign.frozen.rulesHash, RULES_HASH);
    assert.equal(canonicalJson(reduceAll(after.log.events)), state, 'the log replays the same with the room\'s file beside it');
    assert.ok(!fs.readFileSync(log, 'utf8').includes('Netmender'));
});

test('a room for a turn that has passed is dropped, before its call and in the middle of it', async t => {
    const server = await startServer(t);
    const holds = [];
    const model = narrate(t, () => new Promise(resolve => { holds.push(() => resolve(FEED)); }));
    const id = await begin(server);
    await turnOn(server, id);
    await play(server, id, { idle: false });
    await until(() => holds.length === 1, 'turn 1\'s room asked');
    await play(server, id, { idle: false });
    await until(() => holds.length === 2, 'turn 2\'s room asked');
    holds.forEach(release => release());
    await testing.idle();
    assert.deepEqual((await roomOf(server, id)).feeds.map(feed => feed.turn), [2]);
    // A job that only starts now for turn 1 makes no call at all.
    const before = model.rooms().length;
    testing.runner.accept({ key: 'late', kind: 'chatroom', root: server.root, id, turn: 1 });
    await testing.idle();
    assert.equal(model.rooms().length, before);
    assert.deepEqual((await roomOf(server, id)).feeds.map(feed => feed.turn), [2]);
});

test('a slow room gives up on its own, and a one-request connection lets the next turn go first', async t => {
    const server = await startServer(t);
    const signals = [];
    const model = narrate(t, request => new Promise((_, reject) => {
        signals.push(request.signal);
        request.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }));
    const id = await begin(server);
    await play(server, id);
    await turnOn(server, id);
    assert.deepEqual((await roomOf(server, id)).status, { state: 'idle', kind: 'turn', turn: 1, canRetry: true }, 'the present turn may be asked for by hand');
    testing.runner.accept({ key: 'slow', kind: 'chatroom', root: server.root, id, turn: 1, attemptTimeoutMs: 60 });
    await testing.idle();
    const { status } = await roomOf(server, id);
    assert.deepEqual([status.state, status.reason, status.canRetry], ['quiet', 'timeout', true]);
    assert.equal(model.rooms().length, 1);

    const settings = (await call(server, 'GET', '/settings')).data;
    await call(server, 'PUT', '/settings', { revision: settings.revision, patch: { concurrency: 'single-slot' } });
    await play(server, id, { idle: false });
    await until(() => signals.length === 2, 'the room asked about turn 2');
    assert.equal(signals[1].aborted, false);
    const view = await viewOf(server, id);
    const sent = await call(server, 'POST', `/campaigns/${id}/choose`, { seq: view.state.seq, choiceId: view.state.choices.offered[0].id });
    assert.equal(sent.status, 202);
    assert.equal(signals[1].aborted, true, 'the room gave up its place before the turn was written');
    const { revision } = await roomOf(server, id);
    await call(server, 'PUT', `/campaigns/${id}/chatroom`, { revision, enabled: false });
    await testing.idle();
});

test('a post cut off by a restart is kept and can be tried again', async t => {
    const server = await startServer(t);
    let feed = FEED;
    narrate(t, () => feed);
    const id = await begin(server);
    await turnOn(server, id);
    await play(server, id);
    const file = path.join(campaignDir(server.root, id), 'chatroom.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    saved.feeds[0].rows.push('chatroom-you|Pip|Anyone there?');
    fs.writeFileSync(file, JSON.stringify(saved));
    const room = await roomOf(server, id);
    assert.deepEqual(room.status, { state: 'quiet', kind: 'reply', turn: 1, reason: 'interrupted', canRetry: true });
    feed = 'chatroom-reply|Ada Marsh|Lighthouse|42|Pip|Only the gulls.';
    assert.equal((await call(server, 'POST', `/campaigns/${id}/chatroom/retry`, { revision: room.revision })).status, 202);
    await testing.idle();
    assert.equal((await roomOf(server, id)).status.state, 'idle');
});

test('the player posts, the room answers below, and a failed answer keeps the post and can be tried again', async t => {
    const server = await startServer(t);
    let answer = FEED;
    const model = narrate(t, () => answer);
    const id = await begin(server);
    const off = await call(server, 'POST', `/campaigns/${id}/chatroom/reply`, { revision: 0, text: 'Hello?' });
    assert.deepEqual([off.status, off.data.error], [409, 'chatroom_off']);
    let room = await turnOn(server, id);
    const early = await call(server, 'POST', `/campaigns/${id}/chatroom/reply`, { revision: room.revision, text: 'Hello?' });
    assert.deepEqual([early.status, early.data.error], [409, 'nothing_to_answer']);
    await play(server, id);
    room = await roomOf(server, id);
    const seq = (await viewOf(server, id)).state.seq;

    const stale = await call(server, 'POST', `/campaigns/${id}/chatroom/reply`, { revision: room.revision - 1, text: 'Hello?' });
    assert.deepEqual([stale.status, stale.data.error, stale.data.chatroom.revision], [409, 'chatroom_changed', room.revision]);
    for (const body of [{ revision: room.revision, text: '  ' }, { revision: room.revision, text: 'x'.repeat(2001) }, { revision: room.revision }, { revision: room.revision, text: 'x', seq }]) {
        assert.equal((await call(server, 'POST', `/campaigns/${id}/chatroom/reply`, body)).status, 400);
    }

    answer = '';
    const calls = model.rooms().length;
    const sent = await call(server, 'POST', `/campaigns/${id}/chatroom/reply`, { revision: room.revision, text: 'I vote | the sea' });
    assert.equal(sent.status, 202);
    assert.equal(sent.data.status.state, 'writing');
    assert.deepEqual(sent.data.feeds[0].rows.at(-1), { kind: 'you', name: 'Pip', text: 'I vote / the sea' });
    await testing.idle();
    room = await roomOf(server, id);
    assert.deepEqual([room.status.state, room.status.kind, room.status.canRetry], ['quiet', 'reply', true]);
    assert.equal(room.feeds[0].rows.at(-1).kind, 'you', 'the post is kept');

    answer = 'chatroom-style|in-world\nchatroom-reply|Ada Marsh|Lighthouse|42|Pip|The sea votes back.\nchatroom-end';
    const again = await call(server, 'POST', `/campaigns/${id}/chatroom/retry`, { revision: room.revision });
    assert.equal(again.status, 202, JSON.stringify(again.data));
    await testing.idle();
    room = await roomOf(server, id);
    assert.equal(model.rooms().length, calls + 2, 'one call for the post and one for trying again');
    const prompt = promptOf(model.rooms().at(-1).request);
    assert.match(prompt, /\[Viewer reply\]/);
    assert.match(prompt, /Pip: I vote \/ the sea/);
    assert.match(prompt, /That bell has not rung in years/);
    assert.deepEqual(room.feeds[0].rows.map(row => row.kind), ['post', 'reply', 'you', 'reply']);
    assert.equal(room.feeds[0].viewerPosts, 1);
    assert.equal(room.status.state, 'idle');
    assert.equal((await call(server, 'POST', `/campaigns/${id}/chatroom/retry`, { revision: room.revision })).data.error, 'turn_passed');
    assert.equal((await viewOf(server, id)).state.seq, seq, 'talk never moves the campaign');
});

test('a battle has no room until it is over', async t => {
    const server = await startServer(t);
    const model = narrate(t);
    const id = await begin(server, { character: { name: 'Pip', archetype: 'bruiser' }, companion: 'beau' });
    await turnOn(server, id);
    let view = await viewOf(server, id);
    const fight = view.state.choices.encounter;
    assert.ok(fight);
    assert.equal((await call(server, 'POST', `/campaigns/${id}/choose`, { seq: view.state.seq, choiceId: fight.id })).status, 202);
    await testing.idle();
    view = await viewOf(server, id);
    let rounds = 0;
    while (view.state?.mode === 'battle' && view.state.status === 'active') {
        assert.equal(model.rooms().length, 0, 'no call while the fight lasts');
        const card = view.state.choices.offered.find(choice => choice.card.type === 'strike') ?? view.state.choices.offered[0];
        await call(server, 'POST', `/campaigns/${id}/choose`, { seq: view.state.seq, choiceId: card.id });
        await testing.idle();
        view = await viewOf(server, id);
        rounds += 1;
        assert.ok(rounds <= 12);
    }
    assert.ok(rounds > 0);
    assert.equal(model.rooms().length, view.state?.status === 'active' ? 1 : 0, 'once, after the fight');
});

test('an older campaign reads unchanged with no chatroom.json, and its room can be turned on, Ironcat too', async t => {
    const server = await startServer(t);
    fs.cpSync(PART1, server.root, { recursive: true });
    const dir = campaignDir(server.root, PART1_ID);
    const files = () => Object.fromEntries(fs.readdirSync(dir).sort().map(name => [name, digest(path.join(dir, name))]));
    const settingsBefore = (await call(server, 'GET', '/settings')).data;
    assert.equal((await call(server, 'PUT', '/settings', { revision: settingsBefore.revision, patch: { narrator: { kind: 'none' } } })).status, 200);
    testing.setNarrator(null);
    const before = files();
    assert.equal((await viewOf(server, PART1_ID)).chatroom, undefined);
    const room = await roomOf(server, PART1_ID);
    assert.deepEqual([room.enabled, room.revision, room.style, room.feeds, room.readOnly, room.status], [false, 0, 'in-world', [], false, { state: 'idle', canRetry: false }]);
    assert.equal(room.styles.length, 9);
    assert.deepEqual(files(), before, 'offline reading writes nothing');
    await turnOn(server, PART1_ID);
    const afterRoom = files();
    assert.deepEqual({ ...afterRoom, 'chatroom.json': undefined }, { ...before, 'chatroom.json': undefined }, 'only the room\'s own file is added offline');

    // Online: reading an older save missing live choices upgrades choices once without touching unrelated files, and subsequent reads are byte-stable.
    const settingsOffline = (await call(server, 'GET', '/settings')).data;
    assert.equal((await call(server, 'PUT', '/settings', { revision: settingsOffline.revision, patch: { narrator: { kind: 'profile', profileId: 'mock-story' } } })).status, 200);
    const onlineModel = narrate(t);
    const upgraded = await viewOf(server, PART1_ID);
    assert.equal(upgraded.state.choices.live?.source, 'model');
    assert.equal(onlineModel.calls.length, 1, 'exactly one live-choice upgrade call on first online read');
    const afterUpgrade = files();
    for (const untouched of ['campaign.json', 'chatroom.json', 'powers.json', 'secret.json', 'world.json']) {
        assert.equal(afterUpgrade[untouched], afterRoom[untouched], `${untouched} stays untouched on live-choice upgrade`);
    }
    await viewOf(server, PART1_ID);
    assert.equal(onlineModel.calls.length, 1, 'subsequent online read makes no duplicate LLM call');
    assert.deepEqual(files(), afterUpgrade, 'subsequent online read writes nothing');

    testing.setNarrator(null);
    const ironcat = await begin(server, { tier: 'ironcat' });
    assert.equal((await turnOn(server, ironcat)).enabled, true);
    for (const body of [{ revision: 1, style: 'custom' }, { revision: 1, extraCards: ['../a.png'] }, { revision: 1, enabled: 'yes' }, { enabled: true }, { revision: 1, feeds: [] }]) {
        assert.equal((await call(server, 'PUT', `/campaigns/${ironcat}/chatroom`, body)).status, 400, JSON.stringify(body));
    }
});

test('an ended campaign keeps its feeds read only, and its seal still verifies', async t => {
    const server = await startServer(t);
    const model = narrate(t);
    const id = await begin(server);
    await turnOn(server, id);
    await play(server, id);
    const { state } = await viewOf(server, id);
    const calls = model.rooms().length;
    assert.equal((await call(server, 'POST', `/campaigns/${id}/forfeit`, { seq: state.seq, confirm: 'forfeit' })).status, 202);
    await testing.idle();
    assert.equal(model.rooms().length, calls, 'no call for an ended campaign');
    const room = await roomOf(server, id);
    assert.deepEqual([room.readOnly, room.feeds.length, room.status.canRetry], [true, 1, false]);
    assert.equal(verifyArchive(server.root, id).verified, true);
    assert.ok(fs.existsSync(path.join(archiveDir(server.root, id), 'chatroom.json')));
    const refused = await call(server, 'PUT', `/campaigns/${id}/chatroom`, { revision: room.revision, enabled: false });
    assert.deepEqual([refused.status, refused.data.error], [409, 'campaign_sealed']);
    const exported = await call(server, 'GET', `/archive/${id}/export?format=json`);
    assert.ok(!JSON.stringify(exported.data).includes('Netmender'), 'the Chronicle and its export leave the room out');
    const archived = (await call(server, 'GET', `/archive/${id}`)).data;
    assert.equal(archived.chatroom.last, '1:2', 'the Chronicle\'s page knows there is a room to read');
    assert.equal(archived.chronicle.chatroom, undefined);
});

test('a save carries the feeds told so far; loading it drops the later ones, and a save without a room has none', async t => {
    const server = await startServer(t);
    narrate(t);
    const id = await begin(server);
    await turnOn(server, id, { style: 'reddit' });
    await play(server, id);
    let view = await viewOf(server, id);
    const saved = await call(server, 'POST', `/campaigns/${id}/save`, { confirm: true, seq: view.state.seq, requestId: 'room-save' });
    assert.ok([200, 201].includes(saved.status), JSON.stringify(saved.data));
    await play(server, id);
    assert.deepEqual((await roomOf(server, id)).feeds.map(feed => feed.turn), [1, 2]);
    view = await viewOf(server, id);
    const loaded = await call(server, 'POST', `/campaigns/${id}/load`, { confirm: true, requestId: 'room-load', currentId: id, currentSeq: view.state.seq });
    assert.ok([200, 201].includes(loaded.status), JSON.stringify(loaded.data));
    const room = await roomOf(server, loaded.data.campaignId);
    assert.deepEqual([room.enabled, room.style, room.feeds.map(feed => feed.turn)], [true, 'reddit', [1]]);

    // Play again: from the save the saved feeds come along; from the beginning it starts empty while following the global Chatroom setting.
    for (const [from, expected] of [['save', [true, [1]]], ['beginning', [true, []]]]) {
        const again = await call(server, 'POST', `/archive/${id}/restart`, { from, requestId: `room-again-${from}`, confirm: true });
        assert.ok([200, 201].includes(again.status), JSON.stringify(again.data));
        await testing.idle();
        const copy = await roomOf(server, again.data.campaignId);
        assert.deepEqual([copy.enabled, copy.feeds.map(feed => feed.turn)], expected, from);
    }

    const plain = await begin(server);
    // Turn global Chatroom off before saving a campaign that never used it.
    const settings = (await call(server, 'GET', '/settings')).data;
    await call(server, 'PUT', '/settings', { revision: settings.revision, patch: { chatroomEnabled: false } });
    view = await viewOf(server, plain);
    await call(server, 'POST', `/campaigns/${plain}/save`, { confirm: true, seq: view.state.seq, requestId: 'plain-save' });
    assert.ok(fs.existsSync(familySlotDir(server.root, plain)));
    assert.equal(fs.existsSync(path.join(familySlotDir(server.root, plain), 'chatroom.json')), false);
});

test('global Chatroom on/off and style apply live across active campaigns, abort jobs on turn-off, and preserve historical feeds', async t => {
    const server = await startServer(t);
    let release;
    let entered;
    const held = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { entered = resolve; });
    let holdNext = false;
    let aborted = false;
    const model = narrate(t, request => {
        if (holdNext) {
            holdNext = false;
            entered();
            return new Promise((resolve, reject) => {
                request.signal?.addEventListener('abort', () => {
                    aborted = true;
                    reject(new Error('aborted'));
                }, { once: true });
                held.then(() => resolve(FEED));
            });
        }
        return FEED;
    });

    const first = await begin(server);
    const second = await begin(server);
    // Default global settings: off and in-world.
    const initial = (await call(server, 'GET', '/settings')).data;
    assert.equal(initial.values.chatroomEnabled, false);
    assert.equal(initial.values.chatroomStyle, 'in-world');
    assert.equal(initial.chatroomStyleMissing, false);

    // Reject invalid style id with 400 and missing custom style with 409.
    const invalid = await call(server, 'PUT', '/settings', { revision: initial.revision, patch: { chatroomStyle: 'custom:gone' } });
    assert.deepEqual([invalid.status, invalid.data.error], [400, 'bad_chatroom_style']);
    const missing = await call(server, 'PUT', '/settings', { revision: initial.revision, patch: { chatroomStyle: 'custom:aaaaaaaaaaaaaaaaaaaa' } });
    assert.deepEqual([missing.status, missing.data.error], [409, 'chatroom_style_missing']);

    // Turn global Chatroom on with reddit style via /settings: both active campaigns pick it up immediately.
    const on = await call(server, 'PUT', '/settings', { revision: initial.revision, patch: { chatroomEnabled: true, chatroomStyle: 'reddit' } });
    assert.equal(on.status, 200, JSON.stringify(on.data));
    assert.deepEqual([on.data.values.chatroomEnabled, on.data.values.chatroomStyle], [true, 'reddit']);

    assert.deepEqual([(await roomOf(server, first)).enabled, (await roomOf(server, first)).style], [true, 'reddit']);
    assert.deepEqual([(await roomOf(server, second)).enabled, (await roomOf(server, second)).style], [true, 'reddit']);

    await play(server, first);
    await play(server, second);
    assert.equal((await roomOf(server, first)).feeds[0].style, 'reddit');
    assert.equal((await roomOf(server, second)).feeds[0].style, 'reddit');

    // Switch global style from campaign 1's chatroom endpoint: campaign 2's next feed uses newsroom while feed 1 stays reddit.
    const r1 = await roomOf(server, first);
    const switched = await call(server, 'PUT', `/campaigns/${first}/chatroom`, { revision: r1.revision, style: 'newsroom' });
    assert.equal(switched.status, 200, JSON.stringify(switched.data));
    assert.equal((await call(server, 'GET', '/settings')).data.values.chatroomStyle, 'newsroom');
    assert.equal((await roomOf(server, second)).style, 'newsroom');

    await play(server, second);
    assert.deepEqual((await roomOf(server, second)).feeds.map(f => f.style), ['reddit', 'newsroom']);

    // Start a live room job on campaign 1, then turn global Chatroom off via /settings: job aborts and saved feeds stay intact.
    holdNext = true;
    await play(server, first, { idle: false });
    await started;

    const latest = (await call(server, 'GET', '/settings')).data;
    const off = await call(server, 'PUT', '/settings', { revision: latest.revision, patch: { chatroomEnabled: false } });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    release();
    await testing.idle();
    assert.equal(aborted, true, 'turning global Chatroom off aborts the in-flight room job');

    const firstAfterOff = await roomOf(server, first);
    const secondAfterOff = await roomOf(server, second);
    assert.equal(firstAfterOff.enabled, false);
    assert.equal(secondAfterOff.enabled, false);
    assert.equal(firstAfterOff.feeds.length, 1, 'saved feeds stay intact after global turn-off');
    assert.equal(secondAfterOff.feeds.length, 2, 'historical feeds stay intact on other campaigns');
    assert.ok(model.rooms().length >= 3);
});

test('one connection per call: the role\'s own model, no repair and no fallback after a bad feed', async t => {
    const server = await startServer(t);
    const settings = (await call(server, 'GET', '/settings')).data;
    assert.deepEqual(settings.values.chatroom, { primary: { kind: 'story' }, fallbacks: [] });
    const put = await call(server, 'PUT', '/settings', { revision: settings.revision, patch: { chatroom: { primary: { kind: 'profile', profileId: 'castp' }, fallbacks: [{ kind: 'active' }] } } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    server.model.answers.set(null, request => ({ text: stepOf(request) === 'chatroom' ? 'No posts here.' : storyReply(stepOf(request)), model: 'mock' }));
    const id = await begin(server);
    await turnOn(server, id);
    await play(server, id);
    const rooms = server.model.requests.filter(request => stepOf(request) === 'chatroom');
    assert.equal(rooms.length, 1);
    assert.equal(rooms[0].binding.profileId, 'castp');
    assert.ok(server.model.requests.filter(request => stepOf(request) !== 'chatroom').every(request => request.binding.kind === 'active'));
    assert.equal((await roomOf(server, id)).status.state, 'quiet');
    assert.equal(roomModule.id, 'chatroom');
});
