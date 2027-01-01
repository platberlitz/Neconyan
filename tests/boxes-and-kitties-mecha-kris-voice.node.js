import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { loadCampaign, readPersona, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { housePackFor } from '../src/boxes-and-kitties/content/gm-packs.js';
import { gmVoiceFor, narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { baseContext } from '../src/boxes-and-kitties/prompts/context.js';
import { compilePrompt } from '../src/boxes-and-kitties/prompts/compiler.js';
import { houseVoicePolicy } from '../src/boxes-and-kitties/prompts/house-voice.js';
import { renderVoiceSheet, VOICE_RENDER_CAP } from '../src/boxes-and-kitties/prompts/voice.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

// His Home card swears casually: '"Shit," Mecha-Kris mutters... "Did it again."' and
// 'Running or lifting stuff? Fuck that.', with the card's other defining traits.
const SWEARING = [
    'contractions, swearing (shit, fuck, bullshit, as hell)',
    'Running or lifting stuff? Fuck that.',
    'the odd Like, or Wait, mid-thought',
    'someone hot flusters him: stares at the floor, loses his words',
    'a flat, misanthropic front over real kindness and a deep fear of being left behind',
    'swears at mishaps ("Shit. Did it again."), never at the player; stops if asked',
    'He swears casually and offhand',
    'If the player asks him to keep it clean, he stops.',
];

// The sheet frozen into Mecha-Kris campaigns begun before the correction.
function oldSheet() {
    const sheet = structuredClone(housePackFor('mecha-kris').voiceSheet);
    return {
        ...sheet,
        identity: 'Mecha-Kris, synthetic man built by Kris: blunt, literal, a patient tutor with puzzles, fiercely protective, audible cooling fans.',
        register: 'flat, light, blunt; casual contractions (gonna, \'cause); the odd Uh, um or man; British spelling',
        humour: 'deadpan, obviously absurd claims about himself; a bit bratty and sarcastic at daft moves; never lies about rules or odds',
        tics: ['a quiet Uh or tongue click before an obvious hazard', 'cooling fans spin up at risky stunts', 'one straight-faced absurd boast, then back to facts'],
    };
}

function withSheet(campaign, voiceSheet) {
    const copy = structuredClone(campaign);
    copy.frozen.gm.voiceSheet = voiceSheet;
    return copy;
}

const textOf = messages => messages.map(message => message.content).join('\n');

function assertSwears(text, where) {
    for (const phrase of SWEARING) assert.ok(text.includes(phrase), `${where} is missing: ${phrase}`);
    for (const line of housePackFor('mecha-kris').voiceSheet.sampleLines) {
        assert.ok(text.includes(line), `${where} dropped the sample line: ${line}`);
    }
    assert.doesNotMatch(text, /\b(?:no|avoid|never use) (?:swearing|profanity|swear words)\b|family[- ]friendly/i, `${where} forbids swearing`);
}

async function startServer(t, generate) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-mk-voice-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'default-user' }, directories: { root: accountRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mk-voice', fingerprint: 'fp-mk-voice' },
        orchestration: 'off',
        streamStory: false,
        storyCalls: 'single',
        generate: async request => {
            const live = liveChoiceText(request);
            if (live !== null) return { text: live, model: 'mock' };
            return generate(request);
        },
    });
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.setNarrator(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { url: `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`, bkRoot: path.join(accountRoot, 'boxes-and-kitties') };
}

async function call(url, method, pathname, body) {
    const response = await fetch(url + pathname, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, data: type.includes('json') ? await response.json() : await response.text() };
}

async function begin(srv, extra) {
    const res = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
        ...extra,
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    await testing.idle();
    return res.data.campaignId;
}

async function playTurn(srv, id) {
    await testing.idle();
    const view = await call(srv.url, 'GET', `/campaigns/${id}`);
    assert.equal(view.status, 200, JSON.stringify(view.data));
    const res = await call(srv.url, 'POST', `/campaigns/${id}/choose`, {
        seq: view.data.state.seq,
        choiceId: view.data.state.choices.offered[0].id,
    });
    assert.equal(res.status, 202, JSON.stringify(res.data));
    await testing.idle();
}

const recorder = calls => async request => {
    calls.push({ namespace: String(request.stepNamespace || ''), text: textOf(request.messages ?? []) });
    return { text: '@narrate (neutral): You step into the lantern light.', model: 'mock' };
};

test('Mecha-Kris swears like his Home card in the opening and turns of a new campaign', async t => {
    const calls = [];
    const srv = await startServer(t, recorder(calls));
    const id = await begin(srv, { gm: 'mecha-kris' });
    const voiced = () => calls.filter(c => c.namespace.startsWith(`bk:${id}:`) && c.text.includes('House Game Master voice lock'));
    const opening = voiced().filter(c => c.namespace.startsWith(`bk:${id}:opening`));
    assert.ok(opening.length > 0, `the opening reached the model (${calls.map(c => c.namespace).join(', ')})`);
    assertSwears(opening[0].text, 'the opening prompt');

    const seenBefore = calls.length;
    await playTurn(srv, id);
    const turns = voiced().filter(c => !c.namespace.startsWith(`bk:${id}:opening`) && calls.indexOf(c) >= seenBefore);
    assert.ok(turns.length > 0, `a turn reached the model (${calls.slice(seenBefore).map(c => c.namespace).join(', ')})`);
    assertSwears(turns[0].text, 'the turn prompt');
});

test('a Mecha-Kris campaign frozen with his old sheet hears the corrected voice, while other GMs stay frozen', async t => {
    const calls = [];
    const srv = await startServer(t, recorder(calls));
    const id = await begin(srv, { gm: 'mecha-kris' });
    const loaded = loadCampaign(srv.bkRoot, id);
    const world = readWorld(loaded.dir);
    const persona = readPersona(loaded.dir);
    const before = fs.readFileSync(path.join(loaded.dir, 'campaign.json'), 'utf8');
    const old = withSheet(loaded.campaign, oldSheet());
    assert.equal(renderVoiceSheet(old.frozen.gm.voiceSheet).includes('swear'), false, 'the old sheet had no swearing');

    const gm = gmVoiceFor(old);
    assert.deepEqual(gm.voiceSheet, housePackFor('mecha-kris').voiceSheet);
    const cap = houseVoicePolicy(gm).voiceCap;
    assert.ok(cap > VOICE_RENDER_CAP && cap <= VOICE_RENDER_CAP + 200, 'only a small Mecha-Kris allowance');
    const rendered = renderVoiceSheet(gm.voiceSheet, { cap });
    assert.ok(rendered.length <= cap, `voice renders in ${rendered.length} characters`);
    for (const line of gm.voiceSheet.sampleLines) assert.ok(rendered.includes(line), 'every sample line survives');

    for (const moduleId of ['opening', 'narration', 'battle-narration', 'epilogue']) {
        const ctx = baseContext({ campaign: old, world, state: loaded.state, persona, gm });
        const ruling = {
            line: 'The latch gives on the second try.',
            outcome: 'success',
            mustShow: ['The latch opens.'],
            battle: '<round>The lantern wight staggers back.</round>',
        };
        const compiled = compilePrompt({ ...ctx, moduleId, ruling, task: 'Write the next scene.' });
        assertSwears(textOf(compiled.messages), `the ${moduleId} prompt`);
    }

    const seen = [];
    await narrateJobEvents({
        loaded: { ...loaded, campaign: old, world, persona },
        events: [{ type: 'opening.narrated', turn: 0, data: { narration: 'You step into the lantern light.' } }],
        binding: { kind: 'profile', profileId: 'mk-voice', fingerprint: 'fp-mk-voice' },
        generate: recorder(seen),
        orchestration: 'off',
        streamStory: false,
        storyCalls: 'single',
    });
    const replay = seen.filter(c => c.text.includes('House Game Master voice lock'));
    assert.ok(replay.length > 0, 'the narrator was asked');
    assertSwears(replay[0].text, 'the replayed opening prompt');
    assert.equal(fs.readFileSync(path.join(loaded.dir, 'campaign.json'), 'utf8'), before, 'nothing on disk changed');

    for (const gmId of ['beau', 'bella']) {
        const frozen = { ...structuredClone(housePackFor(gmId).voiceSheet), register: 'an older register kept at Begin' };
        const other = structuredClone(loaded.campaign);
        other.frozen.gm.id = gmId;
        assert.equal(gmVoiceFor(withSheet(other, frozen)).voiceSheet.register, 'an older register kept at Begin', `${gmId} keeps the sheet frozen at Begin`);
    }
    const custom = structuredClone(loaded.campaign);
    custom.frozen.gm.kind = 'custom';
    assert.equal(gmVoiceFor(withSheet(custom, oldSheet())).voiceSheet.register, oldSheet().register, 'a custom GM keeps its own sheet');
});

test('Mecha-Kris travelling as a companion keeps his voice and swearing under another GM', async t => {
    const calls = [];
    const srv = await startServer(t, recorder(calls));
    const id = await begin(srv, { gm: 'beau', companion: 'mecha-kris' });
    await playTurn(srv, id);
    const story = calls.filter(c => c.namespace.startsWith(`bk:${id}:`) && c.text.includes('House Game Master voice lock'));
    assert.ok(story.length > 0, 'the story reached the model');
    const companion = story.find(c => /Travelling with you: Mecha-Kris \(/.test(c.text));
    assert.ok(companion, 'Mecha-Kris is in the scene as a companion');
    assert.match(companion.text, /offhand swearing at mishaps \("Shit\. Did it again\.", "Fuck that\."\), never at the player/);
    assert.doesNotMatch(companion.text, /He swears casually and offhand/, 'Beau\'s own voice lock stays his');
});
