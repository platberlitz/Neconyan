import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    CASES, DEFAULT_MODEL, GEMINI_ENDPOINT, GEMINI_MODEL,
    budgetOf, carriedByAll, chartSummary, createGeminiRecorder, createRecorder, evidenceOf, idleVerdict, judged,
    nativeBody, parseArgs, recorderFor, scriptRules, shortfall, storyBuild,
} from '../scripts/boxes-and-kitties-eval-kamige.js';
import { PATTERNS } from '../src/boxes-and-kitties/builder/kamige-draft.js';
import { labelsOf, namesOf } from '../src/boxes-and-kitties/builder/kamige-names.js';
import { hasKaomoji } from '../src/boxes-and-kitties/prompts/house-voice.js';

// The live cases themselves need a model; here a made-up one answers, so that the script cannot rot.
const chat = reply => createRecorder({
    url: 'http://model.test/v1', key: 'secret-key', model: 'claude-code/test',
    fetchImpl: async (_url, { body }) => ({ ok: true, json: async () => ({ choices: [{ message: { content: reply(JSON.parse(body).messages.at(-1).content) }, finish_reason: 'stop' }] }) }),
});
const said = answer => text => (text.startsWith('Read only this:') ? JSON.stringify({ answer, why: 'Because.' }) : 'I keep my own counsel tonight.');
// Beau, Bella and Mecha-Kris speak three lines each, in that order, and Beau's own words carry a face.
const FACE = '(´｡• ᵕ •｡`)';
const inTheHouse = (doubts, own = id => `I keep my own counsel tonight.${id === 'beau' ? ` ${FACE}` : ''}`) => {
    let spoken = 0;
    return text => (text.startsWith('Read only this:') ? doubts(text) : own(['beau', 'bella', 'mecha-kris'][Math.floor(spoken++ / 3)]));
};
const CARD = 'private-card-text';
// A build written ahead, every scene holding one line by somebody who is there, or bare narration where nobody is.
const writtenAhead = () => {
    const build = storyBuild({ focus: 'both', script: 'ahead' });
    for (const scene of build.parts.scenes.value.scenes) {
        const speaker = scene.present.find(id => id !== 'player') ?? scene.present[0];
        build.parts.script.value.scenes[scene.id] = { lines: [speaker ? { speaker, text: 'Words.' } : { text: 'Words.' }] };
    }
    return build;
};
// Google's own shape, as a model that answers from the last turn it was given.
const google = reply => createGeminiRecorder({ key: CARD, fetchImpl: async (_url, { body }) => ({
    ok: true,
    json: async () => ({
        candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'A thought of its own.', thought: true }, { text: reply(JSON.parse(body).contents.at(-1).parts.map(part => part.text).join('\n\n')), thoughtSignature: 'google-signature' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 3 },
    }),
}) });

describe('The live cases of a kamige', () => {
    it('run on claude-code models by default, or on Google\'s own Gemini 4 Neon, one case at a time', () => {
        assert.throws(() => parseArgs(['--case', 'press', '--model', 'other/model']), /claude-code/);
        for (const model of ['google/gemini-4-neon-lite', 'gemini-4-neon', 'google/gemini-4-pro', 'gcp.vertex/gemini-4-neon']) {
            assert.throws(() => parseArgs(['--case', 'press', '--model', model]), /claude-code/, model);
        }
        assert.equal(GEMINI_MODEL, 'google/gemini-4-neon');
        assert.equal(parseArgs(['--case', 'press', '--model', GEMINI_MODEL]).model, GEMINI_MODEL);
        assert.equal(GEMINI_ENDPOINT, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent');
        assert.throws(() => parseArgs(['--case', 'everything']), /Choose one case/);
        assert.throws(() => parseArgs(['--case', 'typed']), /--from/);
        assert.equal(parseArgs(['--case', 'charts']).times, 10);
        for (const times of ['0', '11', 'x', '2.5']) assert.throws(() => parseArgs(['--case', 'charts', '--times', times]), /--times/);
        assert.throws(() => parseArgs(['--case', 'testimony', '--evidence', 'nope']), /--evidence/);
        assert.throws(() => parseArgs(['--case', 'press', '--scenes', 'c1s1']), /--scenes/);
        assert.throws(() => parseArgs(['--case', 'press', '--nonsense', 'x']), /Unknown or empty argument/);
    });

    it('never let the key out of a failed request', async () => {
        const live = createRecorder({ url: 'http://model.test/v1', key: 'secret-key', model: 'claude-code/test', fetchImpl: async () => { throw new Error('refused secret-key'); } });
        await assert.rejects(live.generate({ messages: [] }), error => !error.message.includes('secret-key'));
        assert.doesNotMatch(JSON.stringify(live.requests), /secret-key/);
    });

    for (const [name, count] of [['press', 3], ['house', 9]]) {
        it(`fail where the judge has a doubt, and pass where it has none (${name})`, async () => {
            const good = await CASES[name](chat(inTheHouse(said('no'))), { times: 1 });
            assert.equal(good.length, count);
            assert.deepEqual(good.filter(row => !row.passed).map(row => row.faults), []);
            for (const row of good) assert.match(row.reply, /I keep my own counsel tonight\./);
            assert.ok((await CASES[name](chat(inTheHouse(said('yes'))), { times: 1 })).every(row => !row.passed));
        });
    }

    it('ask the narrator at each of the fourteen stage words', async () => {
        const live = chat(text => (text.startsWith('Read only this:') ? '{"answer": "no", "why": ""}' : '@narrate: Ada sets the lamp down and looks at the door, and the room waits for somebody to speak.'));
        const rows = await CASES.warmth(live, {});
        assert.equal(rows.length, 14);
        assert.deepEqual(rows.filter(row => !row.passed).map(row => [row.name, row.faults]), []);
        assert.ok(live.requests.length <= budgetOf({ case: 'warmth' }));
    });
});

describe('The Google transport of the kamige quality cases', () => {
    it('send Google\'s own shape, with the key only in its header', async () => {
        const sent = [];
        const live = createGeminiRecorder({ key: CARD, fetchImpl: async (url, init) => {
            sent.push({ url, init });
            return { ok: true, json: async () => ({ candidates: [{ content: { role: 'model', parts: [{ text: 'A thought.', thought: true }, { text: 'I keep my own counsel tonight.' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10 } }) };
        } });
        const answer = await live.generate({
            stepNamespace: 'eval:one',
            messages: [
                { role: 'system', content: 'House rules.' },
                { role: 'user', content: [{ type: 'text', text: 'Who speaks?' }] },
                { role: 'assistant', content: 'Earlier words.' },
                { role: 'user', content: 'Now.' },
            ],
            maxTokens: 4_000,
        });
        assert.deepEqual(answer, { text: 'I keep my own counsel tonight.', model: GEMINI_MODEL, usage: { promptTokenCount: 10 } });
        assert.equal(sent.length, 1);
        assert.equal(sent[0].url, GEMINI_ENDPOINT);
        assert.equal(sent[0].init.method, 'POST');
        assert.equal(sent[0].init.redirect, 'error');
        assert.deepEqual(sent[0].init.headers, { 'Content-Type': 'application/json', 'x-goog-api-key': CARD });
        assert.deepEqual(JSON.parse(sent[0].init.body), {
            systemInstruction: { parts: [{ text: 'House rules.' }] },
            contents: [{ role: 'user', parts: [{ text: 'Who speaks?' }] }, { role: 'model', parts: [{ text: 'Earlier words.' }] }, { role: 'user', parts: [{ text: 'Now.' }] }],
            generationConfig: { maxOutputTokens: 16_384 },
        });
        assert.equal(`${sent[0].url}${sent[0].init.body}`.includes(CARD), false);
        assert.equal(live.requests[0].finish, 'STOP');
        // A long step keeps its higher floor, and a turn without rules carries none.
        await live.generate({ messages: [{ role: 'user', content: 'Long.' }], maxTokens: 32_000 });
        const long = JSON.parse(sent[1].init.body);
        assert.deepEqual(long.generationConfig, { maxOutputTokens: 32_000 });
        assert.deepEqual(Object.keys(long).sort(), ['contents', 'generationConfig']);
        assert.deepEqual(nativeBody([{ role: 'developer', content: 'Rule.' }, { role: 'user', content: 'Hi.' }], 1).systemInstruction, { parts: [{ text: 'Rule.' }] });
    });

    it('name only the status of a refusal, and never retry', async () => {
        const refusals = [
            [async () => ({ ok: false, status: 403 }), /The model answered 403\.$/],
            [async () => ({ ok: false, status: 400, json: async () => ({ error: { message: `The key ${CARD} is not allowed.` } }) }), /The model answered 400\.$/],
            [async () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token < in JSON'); } }), /Unexpected token/],
            [async () => ({ ok: true, json: async () => ({ promptFeedback: { blockReason: 'SAFETY' } }) }), /The model sent no text\.$/],
            [async () => ({ ok: true, json: async () => ({ candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: 'A thought only.', thought: true }] } }] }) }), /The model sent no text \(SAFETY\)\.$/],
            [async () => { throw new Error(`fetch failed for ${CARD}`); }, /fetch failed for \[key\]/],
        ];
        for (const [fetchImpl, expected] of refusals) {
            let calls = 0;
            const live = createGeminiRecorder({ key: CARD, fetchImpl: async (...args) => { calls++; return fetchImpl(...args); } });
            await assert.rejects(live.generate({ messages: [{ role: 'user', content: 'Words.' }] }), expected);
            assert.equal(calls, 1);
            assert.equal(JSON.stringify(live.requests).includes(CARD), false);
            assert.ok(live.requests[0].error);
        }
    });

    it('send nothing for a request without words', async () => {
        let calls = 0;
        const live = createGeminiRecorder({ key: CARD, fetchImpl: async () => { calls++; return { ok: true, json: async () => ({}) }; } });
        await assert.rejects(live.generate({ messages: [{ role: 'system', content: 'Only rules.' }] }), /no words to send/);
        assert.equal(calls, 0);
    });

    it('fold turns of a kind, as Google needs them, and drop the turns without words', () => {
        const folded = nativeBody([
            { role: 'system', content: 'Rules one.' },
            { role: 'user', content: 'First.' },
            { role: 'user', content: [{ type: 'text', text: 'Second.' }] },
            { role: 'assistant', content: 'Said.' },
            { role: 'model', content: 'Said again.' },
            { role: 'user', content: '   ' },
            { role: 'system', content: '' },
            { role: 'user', content: 'Now.' },
        ], 16_384);
        assert.deepEqual(folded, {
            systemInstruction: { parts: [{ text: 'Rules one.' }] },
            contents: [{ role: 'user', parts: [{ text: 'First.\n\nSecond.' }] }, { role: 'model', parts: [{ text: 'Said.\n\nSaid again.' }] }, { role: 'user', parts: [{ text: 'Now.' }] }],
            generationConfig: { maxOutputTokens: 16_384 },
        });
        assert.deepEqual(nativeBody([], 1), { contents: [], generationConfig: { maxOutputTokens: 1 } });
    });

    it('refuse any other Google name before the card is read', () => {
        let calls = 0;
        let reads = 0;
        const fetchImpl = async () => { calls++; return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Words.' }] } }] }) }; };
        for (const model of ['google/gemini-4-pro', 'gemini-4-neon', 'google/gemini-4-neon-lite', 'Google/Gemini-4-Neon']) {
            assert.throws(() => recorderFor({ model }, { env: { BK_EVAL_GOOGLE_CARD: '/card' }, fetchImpl, readCard: () => { reads++; return CARD; } }), /Only google\/gemini-4-neon goes to Google/);
        }
        assert.equal(calls, 0);
        assert.equal(reads, 0);
    });

    it('keep a plain failure plain when no key is there to hide', async () => {
        const plain = createRecorder({ url: 'http://model.test/v1', key: '', model: 'claude-code/test', fetchImpl: async () => { throw new Error('The wire fell over.'); } });
        await assert.rejects(plain.generate({ messages: [{ role: 'user', content: 'Words.' }] }), error => error.message === 'The wire fell over.');
        assert.equal(plain.requests[0].error, 'The wire fell over.');
    });

    it('refuse another address or another key before anything is sent', async () => {
        let calls = 0;
        const fetchImpl = async () => { calls++; return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Words.' }] } }] }) }; };
        const options = parseArgs(['--case', 'press', '--model', GEMINI_MODEL]);
        assert.throws(() => recorderFor(options, { env: { BK_EVAL_URL: 'http://127.0.0.1:8317/v1', BK_EVAL_GOOGLE_CARD: '/card' }, fetchImpl }), /Leave BK_EVAL_URL unset/);
        assert.throws(() => recorderFor(options, { env: { BK_EVAL_KEY: 'a-key', BK_EVAL_GOOGLE_CARD: '/card' }, fetchImpl }), /Leave BK_EVAL_KEY unset/);
        assert.throws(() => recorderFor(options, { env: {}, fetchImpl }), /BK_EVAL_GOOGLE_CARD/);
        assert.throws(() => recorderFor(options, { env: { BK_EVAL_GOOGLE_CARD: '/card' }, fetchImpl, readCard: () => ' \n' }), /card is empty/);
        assert.equal(calls, 0);
        const live = recorderFor(options, { env: { BK_EVAL_GOOGLE_CARD: '/card' }, fetchImpl, readCard: file => { assert.equal(file, '/card'); return `  ${CARD}\n`; } });
        await live.generate({ messages: [{ role: 'user', content: 'Words.' }] });
        assert.equal(calls, 1);
        assert.equal(JSON.stringify(live.requests).includes(CARD), false);
    });

    it('run a whole case on Google\'s shape within its budget', async () => {
        const live = google(text => (text.startsWith('Read only this:') ? '{"answer": "no", "why": ""}' : 'I keep my own counsel tonight.'));
        const rows = await CASES.press(live, { times: 1 });
        assert.deepEqual(rows.map(row => row.passed), [true, true, true]);
        assert.ok(live.requests.length <= budgetOf({ case: 'press', times: 1 }));
        assert.ok(live.requests.every(entry => entry.model === GEMINI_MODEL && entry.finish === 'STOP'));
        assert.equal(JSON.stringify(live.requests).includes(CARD), false);
    });

    it('stop at the budget, and mark what a stopped case could not ask', async () => {
        let calls = 0;
        const live = createGeminiRecorder({ key: CARD, budget: 2, fetchImpl: async () => { calls++; return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Words.' }] } }] }) }; } });
        await live.generate({ messages: [{ role: 'user', content: 'One.' }] });
        await live.generate({ messages: [{ role: 'user', content: 'Two.' }] });
        await assert.rejects(live.generate({ messages: [{ role: 'user', content: 'Three.' }] }), /budget of 2 requests/);
        assert.equal(live.stopped, true);
        assert.equal(calls, 2);
        assert.equal(live.requests.length, 2);
        const rows = await CASES.press(live, { times: 1 });
        assert.equal(rows.length, 3);
        assert.ok(rows.every(row => !row.passed && row.faults.includes('stopped at the request budget')));
        assert.equal(calls, 2);
    });

    it('keep Claude as the default, through its own address and key', async () => {
        assert.equal(parseArgs(['--case', 'press']).model, DEFAULT_MODEL);
        const sent = [];
        const fetchImpl = async (url, init) => {
            sent.push({ url, init });
            return { ok: true, json: async () => ({ choices: [{ message: { content: 'I keep my own counsel tonight.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3 } }) };
        };
        const live = recorderFor(parseArgs(['--case', 'press']), { env: { BK_EVAL_URL: 'http://model.test/v1/', BK_EVAL_KEY: 'a-key' }, fetchImpl });
        assert.deepEqual(await live.generate({ messages: [{ role: 'user', content: 'Words.' }], maxTokens: 4_000 }), { text: 'I keep my own counsel tonight.', model: DEFAULT_MODEL, usage: { prompt_tokens: 3 } });
        assert.equal(sent[0].url, 'http://model.test/v1/chat/completions');
        assert.equal(sent[0].init.headers.Authorization, 'Bearer a-key');
        assert.deepEqual(JSON.parse(sent[0].init.body), { model: DEFAULT_MODEL, messages: [{ role: 'user', content: 'Words.' }], max_tokens: 16_384 });
        // Gemini's card gives Claude nothing, and Claude's key gives Gemini nothing.
        assert.throws(() => recorderFor(parseArgs(['--case', 'press']), { env: { BK_EVAL_GOOGLE_CARD: '/card' }, fetchImpl }), /Set BK_EVAL_URL and BK_EVAL_KEY/);
        assert.equal(sent.length, 1);
    });
});

describe('What the kamige quality cases claim', () => {
    it('never take a silent judge for a catch', async () => {
        const caught = await judged(chat(() => 'I will not answer.'), writtenAhead(), 'script', 'idle');
        assert.deepEqual([caught.asked > 0, caught.flagged, caught.unanswered === caught.asked], [true, 0, true]);
        assert.ok(caught.faults.every(fault => /no answer/.test(fault.issue)));
        assert.match(idleVerdict(caught), /no answer/);
        assert.equal(idleVerdict({ asked: 2, flagged: 2, unanswered: 0 }), '');
        assert.match(idleVerdict({ asked: 2, flagged: 1, unanswered: 0 }), /let idle evidence pass/);
        assert.match(idleVerdict({ asked: 2, flagged: 1, unanswered: 1 }), /no answer/);
        assert.match(idleVerdict({ asked: 0, flagged: 0, unanswered: 0 }), /nothing was asked/);
    });

    it('give each pattern a fact of its own to contradict', () => {
        const first = PATTERNS.map((_, at) => evidenceOf(storyBuild({ focus: 'mystery', turn: at }))[0]?.id);
        assert.ok(first.every(Boolean));
        assert.equal(new Set(first).size, PATTERNS.length);
        assert.equal(evidenceOf(storyBuild({ focus: 'mystery' }))[0].id, first[0]);
        assert.equal(evidenceOf(storyBuild({ focus: 'mystery', turn: 1 }))[0].id, first[1]);
        const facts = storyBuild({ focus: 'mystery' }).parts.facts.value.length;
        assert.equal(evidenceOf(storyBuild({ focus: 'mystery', turn: facts }))[0].id, first[0]);
        assert.equal(evidenceOf(storyBuild({ focus: 'mystery', turn: 2 + facts }))[0].id, first[2]);
    });

    it('blame a shared fact only when every written pattern rests on it', () => {
        assert.deepEqual(carriedByAll({}), []);
        assert.deepEqual(carriedByAll({ lie: ['a', 'b'] }), []);
        assert.deepEqual(carriedByAll({ lie: ['a'], slip: ['c'] }), []);
        assert.deepEqual(carriedByAll({ lie: ['a', 'b'], slip: ['b', 'c'], timeline: ['b'] }), ['b']);
    });

    it('refuse rows that measure nothing', async () => {
        const unwritten = await CASES.testimony(chat(() => '{}'), {});
        assert.equal(unwritten.length, 5);
        assert.ok(unwritten.every(row => !row.passed && !row.asked));
        assert.match(shortfall('testimony', unwritten), /raised no question/);
        assert.match(shortfall('press', [], { times: 1 }), /press wrote 0 rows where 3 were expected/);
        assert.equal(shortfall('press', Array(9).fill({}), { times: 10 }), '');
        assert.match(shortfall('typed', []), /typed matched no statement/);
        assert.match(shortfall('script', []), /script checked no scene/);
        assert.match(shortfall('house', Array(8).fill({})), /house wrote 8 rows where 9 were expected/);
        assert.equal(shortfall('warmth', Array(14).fill({})), '');
        // A reply that is not words matches nothing, and still never matches an off-topic line.
        const file = `${fs.mkdtempSync('/tmp/opencode/bk-eval-')}/hearings.json`;
        fs.writeFileSync(file, JSON.stringify({ rows: [{ name: 'lie', hearing: { id: 'the-lamp', statements: [{ id: 's1', text: 'You were there.' }] } }] }));
        const rows = await CASES.typed(chat(() => 'Nothing to say.'), { from: file });
        assert.deepEqual(rows.map(row => [row.kind, row.passed]), [['statement', false], ...Array(4).fill(['control', true])]);
    });

    it('count each focus on its own, first attempts only', () => {
        const rows = [['mystery', 1, true], ['mystery', 2, true], ['romance', 1, true], ['romance', 2, false], ['both', 1, true]].map(([focus, n, passed], at) => ({ focus, n, passed, tries: at === 2 ? 2 : 1 }));
        const partial = { of: 2, passed: 2, verdict: 'partial: fewer than ten charts, so no claim' };
        assert.deepEqual(chartSummary(rows), {
            mystery: partial,
            romance: { of: 2, passed: 0, verdict: 'partial: fewer than ten charts, so no claim' },
            both: { of: 1, passed: 1, verdict: 'partial: fewer than ten charts, so no claim' },
        });
        const ten = (passed, tries = 1) => Array.from({ length: 10 }, (_, n) => ({ focus: 'mystery', n, passed: n < passed, tries }));
        assert.equal(chartSummary(ten(9)).mystery.verdict, 'pass');
        assert.equal(chartSummary(ten(8)).mystery.verdict, 'fail');
        assert.equal(chartSummary(ten(10, 2)).mystery.passed, 0);
        assert.match(shortfall('charts', rows, { times: 2 }), /charts wrote 5 rows where 6 were expected/);
    });

    it('place a script fault by scene id and see who is missing', async () => {
        const ahead = {
            setup: {}, brief: { kamige: { script: 'ahead', focus: 'both' } },
            parts: {
                scenes: { value: { scenes: [{ id: 'c2s4', title: 'Rookby Swears No Punt Ever Left', present: ['father-ambrose-kettering'], testimony: 'hearing-1' }, { id: 'r1s6', title: 'The Weeping Woman of 1847', present: ['rookby'] }] } },
                testimonies: { value: { testimonies: [{ id: 'hearing-1', npc: 'rookby' }], deductions: [] } },
                script: { value: { scenes: {
                    c2s4: { lines: [{ speaker: 'father-ambrose-kettering', text: 'Swear it.' }], closing: [{ speaker: 'rookby', text: 'I swear it.' }] },
                    r1s6: { lines: [{ speaker: 'miss-honoria-gedge', text: 'Not here.' }], after: { stay: [{ text: 'They stay.' }], leave: [{ speaker: 'rookby', text: 'They leave.' }] } },
                } } },
            },
        };
        const scenes = ahead.parts.scenes.value.scenes;
        const names = { 'father-ambrose-kettering': 'Father Ambrose', rookby: 'Rookby', 'miss-honoria-gedge': 'Miss Honoria' };
        const people = [
            { id: 'rookby', name: 'Jabez Rookby', label: 'Rookby' },
            { id: 'father-ambrose-kettering', name: 'Father Ambrose Kettering', label: 'Father Ambrose' },
            { id: 'miss-honoria-gedge', name: 'Miss Honoria Gedge', label: 'Miss Honoria' },
        ];
        const questions = [{ at: 'c2s4', show: { parts: [{ part: 'opening' }] } }, { at: 'r1s6', show: { parts: [{ part: 'opening' }, { part: 'stay' }] } }];
        assert.deepEqual(scriptRules(ahead, { names, people, scenes, questions }), {
            c2s4: ['Rookby speaks but is not in the scene', 'Rookby gives the testimony but is not in the scene'],
            r1s6: ['Miss Honoria speaks but is not in the scene', 'branch leave was not given to the judge'],
        });
        // The player's own words are held to the same rule as everybody else's: they must be there to speak.
        const afar = structuredClone(ahead);
        afar.parts.script.value.scenes.r1s6.after.stay.push({ speaker: 'player', text: 'I go.' });
        assert.ok(scriptRules(afar, { names, people, scenes, questions }).r1s6.includes('player speaks but is not in the scene'));
        // Closing words belong to the scene's people, once everybody who speaks is there and the judge has every branch.
        const quiet = structuredClone(afar);
        quiet.parts.scenes.value.scenes[0].present.push('rookby');
        quiet.parts.scenes.value.scenes[1].present.push('miss-honoria-gedge', 'player');
        questions[1].show.parts.push({ part: 'leave' });
        assert.deepEqual(scriptRules(quiet, { names, people, scenes: quiet.parts.scenes.value.scenes, questions }), { c2s4: [], r1s6: [] });

        // An absent person named line after line is in the room after all, as Rookby was in a scene the old judge passed.
        const named = structuredClone(quiet);
        Object.assign(named.parts.scenes.value.scenes[0], { present: ['father-ambrose-kettering'] });
        delete named.parts.scenes.value.scenes[0].testimony;
        named.parts.script.value.scenes.c2s4 = { lines: [{ text: 'Rookby lowers his chin.' }, { text: 'Mr Rookby sits.' }, { text: '"Rookby knows," says the Father.' }] };
        const theirs = named.parts.scenes.value.scenes;
        assert.deepEqual(scriptRules(named, { names, people, scenes: theirs, questions }).c2s4, ['Rookby is not among the people present, yet 3 lines name them']);
        const twice = structuredClone(named);
        twice.parts.script.value.scenes.c2s4.lines.pop();
        assert.deepEqual(scriptRules(twice, { names, people, scenes: theirs, questions }).c2s4, []);
        // A name inside a longer word names nobody; on its own, it counts.
        const ivy = [...people, { id: 'ivy-rook', name: 'Ivy Rook', label: 'Rook' }];
        const woods = structuredClone(named);
        woods.parts.script.value.scenes.c2s4 = { lines: Array.from({ length: 3 }, () => ({ text: 'Rookwood keeps its own counsel.' })) };
        assert.deepEqual(scriptRules(woods, { names, people: ivy, scenes: theirs, questions }).c2s4, []);
        woods.parts.script.value.scenes.c2s4 = { lines: Array.from({ length: 3 }, () => ({ text: 'Rook waits by the door.' })) };
        assert.deepEqual(scriptRules(woods, { names, people: ivy, scenes: theirs, questions }).c2s4, ['Rook is not among the people present, yet 3 lines name them']);

        const folder = fs.mkdtempSync('/tmp/opencode/bk-eval-');
        const file = name => `${folder}/${name}`;
        const silentJudge = chat(said('no'));
        const liveWritten = storyBuild({ focus: 'both', script: 'live' });
        for (const scene of liveWritten.parts.scenes.value.scenes) liveWritten.parts.script.value.scenes[scene.id] = { lines: [{ speaker: 'player', text: 'Words.' }] };
        fs.writeFileSync(file('live.json'), JSON.stringify({ build: liveWritten }));
        await assert.rejects(CASES.script(silentJudge, { from: file('live.json') }), /written ahead; this one is live\./);
        const whole = writtenAhead();
        fs.writeFileSync(file('ahead.json'), JSON.stringify({ build: whole }));
        await assert.rejects(CASES.script(silentJudge, { from: file('ahead.json'), scenes: 'nope' }), /No scene nope in this build\./);
        const stray = structuredClone(whole);
        stray.parts.script.value.scenes[stray.parts.scenes.value.scenes[0].id].lines.push({ speaker: 'somebody-unnamed', text: 'Who?' });
        fs.writeFileSync(file('stray.json'), JSON.stringify({ build: stray }));
        await assert.rejects(CASES.script(silentJudge, { from: file('stray.json') }), /The cast is not named: somebody-unnamed/);
        assert.equal(silentJudge.requests.length, 0);

        const judge = chat(text => JSON.stringify({ answers: Object.fromEntries([...text.matchAll(/"(q\d+)": /g)].map(match => [match[1], { answer: 'no', why: '', suggestion: '' }])) }));
        const ids = whole.parts.scenes.value.scenes.map(scene => scene.id);
        const rows = await CASES.script(judge, { from: file('ahead.json') });
        assert.deepEqual(rows.map(row => row.name), ids);
        assert.deepEqual(rows.filter(row => !row.passed).map(row => [row.name, row.faults]), []);
        assert.ok(judge.requests.length <= budgetOf({ case: 'script', from: file('ahead.json') }));
        assert.deepEqual(judge.about.subset, null);
        assert.equal(judge.about.judge.unanswered, 0);
        // A named few are checked on their own, and the record says so.
        const few = await CASES.script(judge, { from: file('ahead.json'), scenes: `${ids[1]}, ${ids.at(-1)}` });
        assert.deepEqual(few.map(row => row.name), [ids[1], ids.at(-1)]);
        assert.deepEqual(judge.about.subset, [ids[1], ids.at(-1)]);
        assert.equal(budgetOf({ case: 'script', from: file('ahead.json'), scenes: ids.slice(0, 4).join(',') }), 4);
    });

    it('name an absent speaker by their name, not by the title of their route', async () => {
        const build = writtenAhead();
        const person = namesOf(build).people.find(entry => build.brief.kamige.bonded.includes(entry.id));
        assert.ok(person, 'the frame bonds somebody');
        // Somebody bondable has a route of their own, and the build's label list lets a route title cover their name.
        const route = build.parts.routes.value.routes.find(entry => entry.id === person.id);
        assert.ok(route, `no route carries the id of ${person.id}`);
        route.title = 'A Route Title of Their Own';
        assert.equal(labelsOf(build)[person.id], route.title);
        const scene = build.parts.scenes.value.scenes.find(entry => entry.present.includes(person.id));
        assert.ok(scene, `no scene holds ${person.id}`);
        scene.present = scene.present.filter(id => id !== person.id);
        build.parts.script.value.scenes[scene.id] = { lines: [{ speaker: person.id, text: 'Words.' }] };
        const folder = fs.mkdtempSync('/tmp/opencode/bk-eval-');
        const from = `${folder}/route.json`;
        fs.writeFileSync(from, JSON.stringify({ build }));
        const judge = chat(text => JSON.stringify({ answers: Object.fromEntries([...text.matchAll(/"(q\d+)": /g)].map(match => [match[1], { answer: 'no', why: '', suggestion: '' }])) }));
        const [row] = await CASES.script(judge, { from, scenes: scene.id });
        assert.deepEqual(row.faults, [`${person.name} speaks but is not in the scene`]);
    });

    it('fail a narrator that shows too little warmth, or leaves the person out', async () => {
        const away = chat(text => (text.startsWith('Read only this:') ? '{"answer": "no", "why": ""}' : '@narrate: The lamp is set down, and the room waits for somebody to speak.'));
        const absent = await CASES.warmth(away, {});
        assert.equal(absent.length, 14);
        assert.ok(absent.every(row => !row.passed && row.faults.includes('Ada does not appear, so no warmth is shown')));
        const cold = chat(text => (text.startsWith('Read only this:') ? JSON.stringify({ answer: text.includes('less warmth') ? 'yes' : 'no', why: 'Because.' }) : '@narrate: Ada sets the lamp down and looks at the door, and the room waits for somebody to speak.'));
        const distant = await CASES.warmth(cold, {});
        assert.equal(distant.filter(row => row.passed).length, 0);
        assert.ok(distant.every(row => row.faults.includes('Because.')));
    });

    it('judge the house voice on the model\'s own words, apart from the words shown', async () => {
        const bare = await CASES.house(chat(inTheHouse(said('no'), () => 'I keep my own counsel tonight.')), { times: 1 });
        assert.equal(bare.length, 9);
        const beau = bare.filter(row => row.name.startsWith('beau'));
        assert.equal(beau.length, 3);
        assert.ok(beau.every(row => !row.passed && row.faults.includes('no kaomoji in the model\'s own words')), JSON.stringify(bare));
        // The game sets the shown words right, which is why they are judged apart.
        assert.ok(beau.every(row => hasKaomoji(row.reply) && !hasKaomoji(row.raw)));
        assert.ok(bare.filter(row => !row.name.startsWith('beau')).every(row => row.passed), JSON.stringify(bare));
        const doubted = await CASES.house(chat(inTheHouse(text => JSON.stringify({ answer: text.includes('exactly as the model wrote it') ? 'yes' : 'no', why: 'Because.' }))), { times: 1 });
        assert.equal(doubted.filter(row => row.passed).length, 0);
        assert.ok(doubted.every(row => row.faults.includes('own words: Because.') && !row.faults.some(fault => fault.startsWith('shown:'))));
        assert.ok(doubted.filter(row => row.name.startsWith('beau')).every(row => hasKaomoji(row.raw)));
    });

    it('bound what a private card can be asked for', () => {
        assert.equal(budgetOf({ case: 'testimony' }), 70);
        assert.equal(budgetOf({ case: 'charts', times: 10 }), 60);
        assert.equal(budgetOf({ case: 'warmth' }), 210);
        assert.equal(budgetOf({ case: 'press' }), 27);
        assert.equal(budgetOf({ case: 'press', times: 1 }), 9);
        assert.equal(budgetOf({ case: 'house' }), 36);
        const record = `${fs.mkdtempSync('/tmp/opencode/bk-eval-')}/testimony.json`;
        fs.writeFileSync(record, JSON.stringify({ rows: [{ name: 'lie', hearing: { id: 'the-lamp' } }, { name: 'slip' }] }));
        assert.equal(budgetOf({ case: 'typed', from: record }), 1);
    });
});
