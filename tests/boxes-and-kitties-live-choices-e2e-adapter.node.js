import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createMewmoryProvider } from './mewmory-provider.js';
import {
    detectLiveChoiceStepNamespace,
    disableBkLiveChoices,
    enableBkLiveChoices,
    liveChoiceHttpReply,
} from './boxes-and-kitties-live-choices-e2e-adapter.js';
import choicesModule from '../src/boxes-and-kitties/modules/choices.js';
import {
    rewordChoicesModule,
    sceneChoicesModule,
    talkChoicesModule,
} from '../src/boxes-and-kitties/modules/live-choices.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { choiceCtx, offerEvent } from '../src/boxes-and-kitties/rules/turn-machine.js';
import { reduce } from '../src/boxes-and-kitties/store/reducer.js';
import { bundledEntry } from '../src/boxes-and-kitties/scenarios.js';

function sampleOfferAndCampaign() {
    const scenario = bundledEntry('the-lantern-below');
    const world = scenario.world;
    const sheet = buildCharacter({ name: 'Wren', archetype: 'scout' }, 'alley-cat');
    const baseState = createInitialState({ world, sheet, tierId: 'alley-cat', lengthId: 'short' });
    const game = { world, at: () => '2027-01-01T00:00:00.000Z', lengthId: 'short', tierId: 'alley-cat', seed: '0123456789abcdef0123456789abcdef' };
    const event = offerEvent(baseState, game, 0);
    const state = reduce(baseState, event);
    const offer = {
        campaignId: 'cmp_adapter_test',
        world,
        state,
        seal: choiceCtx(state, game, 0),
    };
    const campaign = {
        id: 'cmp_adapter_test',
        scenario,
        world,
        state,
        voice: { choiceWording: 'plain' },
    };
    return { offer, campaign };
}

function postJson(url, body) {
    return new Promise((resolve, reject) => {
        const payload = JSON.stringify(body);
        const req = http.request(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
            },
        }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = JSON.parse(text); } catch { /* raw text */ }
                resolve({ status: res.statusCode, text, json });
            });
        });
        req.on('error', reject);
        req.end(payload);
    });
}

function closeProvider(provider) {
    return new Promise(resolve => {
        provider.server.closeAllConnections?.();
        provider.server.close(() => resolve());
    });
}

function toMessages(compiled) {
    return Array.isArray(compiled) ? compiled : compiled.messages;
}

test('detects all four real Boxes & Kitties live-choice prompt shapes and passes real app validators', () => {
    const { offer, campaign } = sampleOfferAndCampaign();
    const ruling = { sheet: 'Condition: on their feet' };

    const ordinaryCtx = { offer, campaign, ruling };
    const ordinaryMessages = toMessages(choicesModule.buildMessages(ordinaryCtx));
    assert.equal(detectLiveChoiceStepNamespace({ messages: ordinaryMessages }), 'bk:choices');
    const ordinaryReply = liveChoiceHttpReply({ model: 'mock', messages: ordinaryMessages });
    const ordinaryText = ordinaryReply.choices[0].message.content;
    const ordinaryChecked = choicesModule.validate(choicesModule.parse(ordinaryText), ordinaryCtx);
    assert.equal(ordinaryChecked.ok, true, `ordinary choices failed validation: ${JSON.stringify(ordinaryChecked.errors || ordinaryChecked.reason)}`);

    const repairMessages = [
        ...ordinaryMessages,
        { role: 'assistant', content: 'bad prose' },
        { role: 'user', content: choicesModule.repairHint(['need-four']) },
    ];
    assert.equal(detectLiveChoiceStepNamespace({ messages: repairMessages }), 'bk:choices:repair');
    const repairText = liveChoiceHttpReply({ model: 'mock', messages: repairMessages }).choices[0].message.content;
    assert.equal(choicesModule.validate(choicesModule.parse(repairText), ordinaryCtx).ok, true);

    const sceneCtx = {
        campaign: {
            ...campaign,
            scenario: { ...campaign.scenario, title: 'Saltmere Quay' },
        },
        offer: {
            ...offer,
            state: {
                ...offer.state,
                phase: 'awaiting_choice',
                location: 'Saltmere Pier',
                narration: 'Lantern light trembles over the wet flagstones.',
            },
        },
        target: 4,
        avoidLabels: [],
        keptLabels: [],
    };
    const sceneMessages = toMessages(sceneChoicesModule.buildMessages(sceneCtx));
    assert.equal(detectLiveChoiceStepNamespace({ messages: sceneMessages }), 'bk-live:scene:browser');
    const sceneText = liveChoiceHttpReply({ model: 'mock', messages: sceneMessages }).choices[0].message.content;
    const sceneChecked = sceneChoicesModule.validate(sceneChoicesModule.parse(sceneText), sceneCtx);
    assert.equal(sceneChecked.ok, true, `scene choices failed validation: ${sceneChecked.reason}`);

    const talkCtx = {
        campaign,
        offer,
        partnerName: 'Nadia',
        partnerBio: 'Harbour archivist',
        setting: 'Saltmere Pier',
        exchange: [{ speaker: 'Nadia', text: 'You are late.' }],
        beats: [
            { id: 'ask-manifest', kind: 'ask', label: 'Ask about the missing manifest' },
            { id: 'press-alibi', kind: 'probe', label: 'Question her alibi at midnight' },
        ],
        target: 4,
        avoidLabels: [],
    };
    const talkMessages = toMessages(talkChoicesModule.buildMessages(talkCtx));
    assert.equal(detectLiveChoiceStepNamespace({ messages: talkMessages }), 'bk-live:talk:browser');
    const talkText = liveChoiceHttpReply({ model: 'mock', messages: talkMessages }).choices[0].message.content;
    const talkChecked = talkChoicesModule.validate(talkChoicesModule.parse(talkText), talkCtx);
    assert.equal(talkChecked.ok, true, `talk choices failed validation: ${talkChecked.reason}`);

    const rewordCards = [
        { id: 'c1', kind: 'decision', skill: 'notice', label: 'Inspect the cracked lantern seal' },
        { id: 'c2', kind: 'decision', skill: 'charm', label: 'Warn the watchman by the gate' },
    ];
    const rewordCtx = {
        campaign,
        offer: { ...offer, cards: rewordCards },
        cards: rewordCards,
        recentNarration: 'Rain drums on the timber roof.',
        situation: 'Decide before the ferry sounds.',
    };
    const rewordMessages = toMessages(rewordChoicesModule.buildMessages(rewordCtx));
    assert.equal(detectLiveChoiceStepNamespace({ messages: rewordMessages }), 'bk-reword:browser');
    const rewordText = liveChoiceHttpReply({ model: 'mock', messages: rewordMessages }).choices[0].message.content;
    const rewordChecked = rewordChoicesModule.validate(rewordChoicesModule.parse(rewordText), rewordCtx);
    assert.equal(rewordChecked.ok, true, `reword choices failed validation: ${JSON.stringify(rewordChecked.errors)}`);
});

test('does not match arbitrary prose, story narration, summaries, or non-game prompts', () => {
    const negatives = [
        [{ role: 'user', content: 'Open the story in two brisk paragraphs.' }],
        [{ role: 'user', content: 'Write four choices for the user in plain prose.' }],
        [{ role: 'user', content: 'Return a JSON array of four items about cats.' }],
        [{ role: 'user', content: 'Rewrite these two sentences in vivid phrasing:\n1 | Hello\n2 | World' }],
        [{ role: 'user', content: 'Judge this free action: I check the crate.' }],
        [{ role: 'user', content: 'Summarise what happened so far in this story.' }],
        [],
    ];
    for (const messages of negatives) {
        assert.equal(detectLiveChoiceStepNamespace({ messages }), null);
        assert.equal(liveChoiceHttpReply({ model: 'mock', messages }), undefined);
    }
});

test('mewmory-provider leaves non-game behaviour unchanged by default and preserves calls, errors, prose callbacks, and malformed opt-out', async () => {
    const { offer, campaign } = sampleOfferAndCampaign();
    const ordinaryMessages = toMessages(choicesModule.buildMessages({
        offer,
        campaign,
        ruling: { sheet: 'Condition: on their feet' },
    }));
    const proseMessages = [{ role: 'user', content: 'Open the story in two paragraphs.' }];

    const provider = await createMewmoryProvider();
    try {
        const completionsUrl = `${provider.url}/chat/completions`;
        let proseCalls = 0;
        provider.mode.reply = () => {
            proseCalls += 1;
            return { choices: [{ message: { role: 'assistant', content: 'Plain story prose.' } }] };
        };

        // 1. Default OFF (non-game tests): provider returns mode.reply unchanged even for a live-choice prompt.
        const offRes = await postJson(completionsUrl, { model: 'mock', messages: ordinaryMessages });
        assert.equal(offRes.status, 200);
        assert.equal(offRes.json.choices[0].message.content, 'Plain story prose.');
        assert.equal(proseCalls, 1);

        // 2. Opt-in ON: live-choice prompt returns valid choices without invoking the prose callback, while still recording provider.calls.
        enableBkLiveChoices(provider);
        const onChoiceRes = await postJson(completionsUrl, { model: 'mock', messages: ordinaryMessages });
        assert.equal(onChoiceRes.status, 200);
        assert.match(onChoiceRes.json.choices[0].message.content, /^1 \| stealth \|/m);
        assert.equal(proseCalls, 1, 'prose callback must not run for intercepted live-choice calls');
        assert.equal(provider.calls.length, 2, 'provider.calls must record every HTTP request');

        // 3. Opt-in ON + prose prompt: delegates to mode.reply untouched.
        const onProseRes = await postJson(completionsUrl, { model: 'mock', messages: proseMessages });
        assert.equal(onProseRes.status, 200);
        assert.equal(onProseRes.json.choices[0].message.content, 'Plain story prose.');
        assert.equal(proseCalls, 2);

        // 4. Opt-in ON + deliberate HTTP error and mode.fail: errors are preserved, never converted to success.
        provider.mode.httpError = { status: 503, body: { error: { message: 'outage' } } };
        const errRes = await postJson(completionsUrl, { model: 'mock', messages: ordinaryMessages });
        assert.equal(errRes.status, 503);
        provider.mode.httpError = null;

        const savedReply = provider.mode.reply;
        provider.mode.reply = null;
        provider.mode.fail = true;
        const failRes = await postJson(completionsUrl, { model: 'mock', messages: ordinaryMessages });
        assert.equal(failRes.status, 503);
        provider.mode.fail = false;
        provider.mode.reply = savedReply;

        // 5. Explicit opt-out (e.g. reroll / malformed-choice tests): custom malformed output is preserved verbatim.
        disableBkLiveChoices(provider);
        provider.mode.reply = () => ({ choices: [{ message: { role: 'assistant', content: 'deliberately malformed choices' } }] });
        const malformedRes = await postJson(completionsUrl, { model: 'mock', messages: ordinaryMessages });
        assert.equal(malformedRes.status, 200);
        assert.equal(malformedRes.json.choices[0].message.content, 'deliberately malformed choices');
    } finally {
        await closeProvider(provider);
    }
});
