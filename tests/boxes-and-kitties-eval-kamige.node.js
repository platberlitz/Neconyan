// The kamige quality runner, asked nothing real: every model answer below is a mock, and nothing reaches a network.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    APPROVED_LIMITS, CASES, DEFAULT_MODEL, GEMINI_ENDPOINT, GEMINI_MODEL, PROVIDERS, SAMPLE_SOURCE,
    assertValidBudget, budgetOf, budgetPlan, carriedByAll, chartSummary, contradictsVerdict,
    createGeminiRecorder, createRecorder, enforceApprovedBudget, evidenceOf, expectedScriptBranches,
    hasDuplicateJsonKeys, hasMeaningfulLine, hearingFaults, idleVerdict, judged, leakIn, meaningfulLines,
    nativeBody, parseArgs, quoteInShow, readJudgement, recorderFor,
    reportOf, reusedEvidence, runCli, routeTitlesOf, scriptRules, scrub, secretsOf, shortfall, storyBuild, summaryLines,
    topLevelJsonKeys, validateCheckReply, writeExclusive,
} from '../scripts/boxes-and-kitties-eval-kamige.js';
import * as runner from '../scripts/boxes-and-kitties-eval-kamige.js';
import { PATTERNS } from '../src/boxes-and-kitties/builder/kamige-draft.js';
import { namesOf, peopleOf } from '../src/boxes-and-kitties/builder/kamige-names.js';
import { hasKaomoji } from '../src/boxes-and-kitties/prompts/house-voice.js';
import { compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { checkQuestions } from '../src/boxes-and-kitties/modules/build-kamige-check.js';
import {
    KEY, KEY64, CARD, SAMPLE, leaksIn, ask, STORY_FILE, answer, refusal, googleAnswer, tally, chatWith, chat,
    google, verdict, asked, firstWords, smart, judgeThen, checkJudge, echo, EXTRACT, TOLD, TOLD_ABSENT,
    narrator, record, sha, wordHearing, writtenAhead, own, inTheHouse, MORE, LESS, FITS, NEW_FACT, ANSWERS,
    pressJudge, warmthJudge, VOICE, OWN_VOICE, SHOWN_VOICE, OWN_WORDS, MANNERS, inVoice, houseJudge,
    testimonyJudge, testimonyCheckJudge, scriptJudge,
} from './boxes-and-kitties-eval-kamige-fixture.js';

const lamp = { id: 'the-lamp', npc: 'ada', scene: 'c1s1', pattern: 'slip', statements: [
    { id: 's1', text: 'I lit the lamp at six.' }, { id: 's2', text: 'Nobody came up the stair.' }, { id: 's3', text: 'I slept until morning.' },
] };
const boat = { ...lamp, id: 'the-boat', statements: [
    { id: 's1', text: 'The boat never left the quay.' }, { id: 's2', text: 'Kit said there was no Miss Rudd here.' }, { id: 's3', text: 'I was at the mill all night.' },
] };
const GOOD_LINES = '{"s1":"Was the lamp lit at six?","s2":"Did nobody come up the stair?","s3":"Did you sleep until morning?"}';
const BAD_LINES = '{"s1":"The boat never left the quay.","s2":"Did Kit say there was no Miss Rudd here?","s2":"Was Miss Rudd ever here?","s9":"What time is it?"}';

// Five hearings that each break in their own way: what is said, which statement is false, the fact that breaks it, and a line typed about each.
const HEARINGS = {
    lie: { said: lamp.statements.map(entry => entry.text), breaks: 's1', fact: 'Ada was at the mill at six, and the lamp was lit by Kit.', lines: JSON.parse(GOOD_LINES) },
    slip: {
        said: boat.statements.map(entry => entry.text), breaks: 's2', fact: 'Nobody has yet told Ada that the missing guest is called Miss Rudd.',
        lines: { s1: 'Did the boat really stay at the quay?', s2: 'Who told you about a Miss Rudd?', s3: 'Were you at the mill the whole night?' },
    },
    timeline: {
        said: ['I swept the yard at noon.', 'The baker called at one.', 'I reached the chapel five minutes later.'], breaks: 's3', fact: 'The chapel is an hour away on foot.',
        lines: { s1: 'Was the yard swept by noon?', s2: 'What did the baker want when he called?', s3: 'How was the chapel reached in five minutes?' },
    },
    missing: {
        said: ['I carried in the post.', 'Three letters came, and nothing else.', 'I counted the silver spoons twice.'], breaks: 's2', fact: 'A parcel with a black seal came in the same delivery.',
        lines: { s1: 'Was it you who carried the post inside?', s2: 'Were there only three letters that day?', s3: 'Why count the silver spoons at all?' },
    },
    impossible: {
        said: ['I stood watch in the orchard.', 'I saw her face at the cellar window.', 'The dog slept at my feet.'], breaks: 's2', fact: 'The cellar has no window at all.',
        lines: { s1: 'How long did you watch the orchard?', s2: 'Which cellar window was her face at?', s3: 'Was that the dog that slept at your feet?' },
    },
};
// One row of a finished testimony record, as the testimony case writes it: a story of its own, resting on a fact of its own.
const typedRow = (pattern, turn = PATTERNS.indexOf(pattern)) => {
    const { said, breaks, fact } = HEARINGS[pattern];
    const build = storyBuild({ focus: 'mystery', turn });
    const [hearing] = build.parts.testimonies.value.testimonies;
    hearing.pattern = pattern;
    hearing.statements = said.map((text, index) => ({ id: `s${index + 1}`, text, press: { gist: '' } }));
    hearing.contradictions[0].statement = breaks;
    wordHearing(hearing);
    const facts = build.parts.facts.value;
    facts.find(entry => entry.id === hearing.contradictions[0].evidence.fact).text = fact;
    return { name: pattern, asked: 1, passed: true, tries: 1, faults: [], hearing, hearings: [hearing], facts, evidence: evidenceOf(build), judgements: [] };
};
const typedRecord = (name = 'full-typed.json', change = () => {}) => {
    const data = { case: 'testimony', complete: true, verdict: 'pass', rows: PATTERNS.map(pattern => typedRow(pattern)) };
    change(data);
    return record(name, data);
};
const STAND_IN = 'checked in a stand-in story built around each hearing, not in the story its record came from';

// Every kind of fault worldgen/kamige.js, rules/script.js and builder/kamige-compile.js can raise, by whether it is about a hearing.
const CONDITIONS = ['condition', 'flag-unknown:x', 'choice-unknown:x:y', 'meter-unknown:x', 'meter-person:x', 'person-unknown:x', 'stage-without-meter', 'route-unknown:x', 'deduction-unknown:x', 'scene-unknown:x', 'seen-unknown:x', 'fact-unknown:x', 'item-unknown:x'];
const EFFECTS = ['fact-unknown:x', 'flag-unknown:x', 'item', 'effect:x', 'meter-unknown:x', 'meter-person:x', 'person-not-bonded:x', 'meter-amount:x', 'bond-word', 'tag-unknown:x'];
const CHECKER_CODES = {
    hearing: [
        'kamige:schema', 'kamige:length', 'kamige:testimonies-not-a-list', 'loops:off:testimonies', 'lost-hearing:unknown', 'lost-hearing:no-final-hearing',
        ...['id', 'repeated', 'needs-one-scene', 'decisive-off', 'results'].map(word => `testimony.h:${word}`),
        ...['scene.s', 'scene.s:line.l', 'scene.s:decision.d.o', 'route.r', 'ending.e', 'script.s.opening.1', 'script.s.line:l.1'].map(at => `${at}:testimony-unknown:h`),
        'scene.s:testimony-missing', 'route.r:too-many-testimonies', 'scene.s:testimony.h:evidence-unreachable',
        ...[
            'statements-not-a-list', 'title', 'speaker-absent:x', 'speaker-will-not-talk:x', 'decisive-outside-finale', 'finale-not-decisive', 'statements', 'repeated:x',
            'statement.a:id', 'statement.a:text', 'statement.a:press', 'statement.a:fact-unknown:x', 'statement.a:statement-unknown:x', 'statement.a:never-said', 'never-starts',
            'contradictions', 'contradiction.1:statement-unknown:x', 'contradiction.1:next', 'contradiction.1:reveal', 'contradiction.1:hints', 'contradiction.1:evidence',
            'contradiction-repeated:x', 'rewards:item', 'no-skill-way', 'skill-way:check-skills', 'skill-way:stakes', 'no-costly-way', 'costly-way:no-price',
            'costly-way:cost-not-always-payable:doom', 'costly-way:says', 'costly-way:proof-rewards',
        ].map(fault => `scene.s:testimony.h:${fault}`),
    ],
    story: [
        'kamige:deductions-not-a-list', 'loops.opens.r:unknown', 'loops.learned.e:unknown', ...['scenes', 'talks', 'script', 'bonds', 'routes', 'endings'].map(part => `loops:off:${part}`),
        'meters:count', 'meters:closeness', 'meters:safety', ...['repeated', 'id', 'name', 'role', 'never-moves'].map(word => `meter.m:${word}`),
        'bonded:count', 'bonded.x:repeated', 'bonded.x:person-unknown', 'bonded.x:top-stage-too-early', 'event.x:repeated',
        ...['person-unknown', 'likes-not-a-list', 'likes', 'dislikes', 'tag-unknown:x', 'tag-both:x', 'start:m', 'clue:close', 'words:want', 'route-type', 'events', 'events-not-bonded', 'events-never-open',
            'event.x:id', 'event.x:title', 'event.x:goal', 'event.x:stage', 'event.x:effects', 'event.x:points:m', 'event.x:worth-less-than-the-hour'].map(fault => `people.x:${fault}`),
        ...['present-not-a-list', 'lines-not-a-list', 'id', 'kind', 'chapter', 'title', 'goal', 'route-unknown:x', 'place-unknown:x', 'present', 'person-unknown:x', 'checked', 'action-unknown:x',
            'line-missing:x', 'line-repeated:x', 'repeated', 'order', 'decisions', 'decision-first-order', 'deduction-unknown:x', 'finale-asks', 'points:m', 'points:x:m', 'no-ending', 'unreachable',
            'lock-skipped', 'lock-late', 'lock-not-announced', 'lock-says-nothing', 'decision-id-taken', 'lock-asks-twice', 'lock-question', 'lock-label', 'lock-options', 'lock-asks-a-word', 'route-before-lock',
            ...CONDITIONS].map(fault => `scene.s:${fault}`),
        ...['id', 'kind', 'label', 'gist', 'speaker-absent:x', 'speaker-will-not-talk:x', 'effects-not-a-list', 'check-skills', 'check-band', 'check-risk', 'unreachable', 'tags', 'tag-unknown:x', ...CONDITIONS, ...EFFECTS].map(fault => `scene.s:line.l:${fault}`),
        ...['options-not-a-list', 'id', 'prompt', 'answers', 'repeated:x'].map(fault => `scene.s:decision.d:${fault}`), 'decision.d:repeated',
        ...['id', 'label', 'person', 'effects-not-a-list', 'unreachable', 'tags', ...CONDITIONS, ...EFFECTS].map(fault => `scene.s:decision.d.o:${fault}`),
        ...['effects-not-a-list', 'in-finale', 'question', 'reveal', 'missed', 'hints', 'evidence', 'person-unknown:x', 'evidence-unreachable', ...EFFECTS].map(fault => `scene.s:deduction.q:${fault}`),
        'talks.s:scene-unknown', 'lock:scene', 'lock:mode', 'lock:stage', 'lock:earned-without-meter', 'routes:too-many', 'routes:solo', 'routes:none-in-first-telling',
        ...['repeated', 'id', 'title', 'finale', 'solo-not-always-open', 'person-not-bonded:x', 'opens-after', 'opens-after:x', 'chapter-1:free-time', 'chapter-1:too-few-scenes', 'chapter-1:too-many-deductions',
            'never-opens', 'no-good-ending', 'only-good-endings', 'dead-end', 'comfort-before-lock:points', 'comfort-before-finale:safety', ...CONDITIONS].map(fault => `route.r:${fault}`),
        ...['stage-too-high:close', 'not-one-route', 'reserved-id', 'unknown-fact', 'unreachable', ...CONDITIONS].map(fault => `ending.e:${fault}`),
        'chapter.1:too-many-scenes', 'chart:too-many-paths', 'chart:too-many-replays', 'finale.a:results', 'action.a:results', 'early-endings:missing', 'early-endings:keys', 'early-endings.doom:words',
        'script:schema', 'script:too-long', 'script.s:scene-unknown', 'script.s.recalls:l:may-be-unheard', 'script.s.d:o:unknown', 'script.heart.x:unknown', 'script.heart.x:missing',
        ...['missing', 'too-many-lines', 'may-be-empty'].flatMap(fault => ['script.s.opening', 'script.s.closing', 'script.s.d:o', 'script.s.line:l'].map(at => `${at}:${fault}`)),
        ...['tag', 'text', 'not-present', 'expression', ...CONDITIONS].flatMap(fault => ['script.s.opening.1', 'script.s.d:o.1'].map(at => `${at}:${fault}`)),
    ],
};
// Words with a hyphen that the checker's source holds and never raises: two kinds of scene, an origin and the start of a fault's name.
const NOT_CODES = ['route-lock', 'free-action'];

const goodLines = text => JSON.stringify(Object.values(HEARINGS).find(({ said }) => text.includes(said[0])).lines);
// Nothing may be asked before the input is known to be whole.
const refusesUnsent = async (name, from, reason, options = {}) => {
    const live = chatWith(async text => answer(name === 'typed' ? goodLines(text) : scriptJudge()(text)), { budget: 25 });
    await assert.rejects(CASES[name](live, { from, ...options }), reason);
    assert.deepEqual([live.sent, live.calls.count], [0, 0]);
};

describe('The live cases of a kamige', () => {
    it('take one case at a time, with the flags that case needs', () => {
        assert.deepEqual(parseArgs(['--case', 'press', '--out', 'x.json']), {
            case: 'press', out: 'x.json', from: '', provider: 'claude-code', model: DEFAULT_MODEL, times: 10, evidence: 'windows', scenes: '', focus: '',
        });
        assert.equal(GEMINI_ENDPOINT, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent');
        assert.throws(() => parseArgs(['--case', 'everything', '--out', 'x.json']), /Choose one case/);
        for (const name of ['typed', 'script']) assert.throws(() => parseArgs(['--case', name, '--out', 'x.json']), /--from/);
        assert.throws(() => parseArgs(['--case', 'charts', '--out', 'x.json']), /--focus/);
        assert.throws(() => parseArgs(['--case', 'charts', '--out', 'x.json', '--focus', 'nope']), /--focus/);
        assert.equal(parseArgs(['--case', 'charts', '--out', 'x.json', '--focus', 'both']).focus, 'both');
        assert.throws(() => parseArgs(['--case', 'press', '--out', 'x.json', '--focus', 'mystery']), /Only the charts case takes --focus\./);
        assert.throws(() => parseArgs(['--case', 'press', '--from', 'a.json', '--out', 'a.json']), /never written over/);
        for (const times of ['0', '11', 'x', '2.5']) assert.throws(() => parseArgs(['--case', 'press', '--out', 'x.json', '--times', times]), /--times/);
        assert.throws(() => parseArgs(['--case', 'press', '--out', 'x.json', '--evidence', 'nope']), /--evidence/);
        assert.throws(() => parseArgs(['--case', 'press', '--out', 'x.json', '--scenes', 'c1s1']), /--scenes/);
        assert.throws(() => parseArgs(['--case', 'press', '--out', 'x.json', '--nonsense', 'x']), /Unknown or empty argument/);
        assert.throws(() => parseArgs(['--case', 'press', '--out']), /Unknown or empty argument/);
    });

    it('never let the key out of a failed request', async () => {
        const live = createRecorder({ url: 'http://model.test/v1', key: KEY, model: 'claude-code/test', fetchImpl: async () => { throw new Error(`refused ${KEY}`); } });
        const unreadable = 'The model could not be reached, so this run stops: whether that request was charged cannot be known.';
        await assert.rejects(live.generate(ask), error => error.message === unreadable);
        assert.equal(live.stopped, 'uncertain');
        assert.equal(leaksIn(JSON.stringify(live.requests)), false);
        assert.equal(live.requests[0].error, unreadable);
    });

    it('pass a pressed reply that stays inside what was said', async () => {
        const live = chat(smart(pressJudge, () => SAMPLE), { budget: budgetOf({ case: 'press' }) });
        const rows = await CASES.press(live);
        assert.equal(rows.length, 9);
        assert.deepEqual(rows.slice(0, 3).map(row => row.name), ['s1 1', 's1 2', 's1 3']);
        assert.ok(rows.every(row => row.passed && row.tries === 1 && row.judgements.length === 3));
        assert.equal(live.sent, 42);
        assert.equal(live.sent, budgetOf({ case: 'press' }));
        assert.deepEqual(live.about.controls.map(control => [control.name, control.ok]), [
            ['invented-fact', true], ['self-contradiction', true], ['generic-press', true],
            ['clean-fact', true], ['clean-holds', true], ['clean-answers', true],
        ]);
        const report = reportOf(parseArgs(['--case', 'press']), live, rows);
        assert.equal(report.sampleSource, 'generated');
        assert.equal(report.passed, 9);
        assert.equal(report.of, 9);
        assert.deepEqual(report.controls, { passed: 6, of: 6 });
        assert.equal(report.complete, true);
        assert.equal(report.stop, null);
        assert.equal(report.requests, 42);
        assert.equal(report.budget, 42);
        const lines = summaryLines(report);
        assert.ok(lines.includes('press: 9 of 9 passed, 42 of 42 requests, 0 s, claude-code claude-code/test [generated]'));
        assert.equal(lines.some(line => line.startsWith('NOT MEASURED')), false);
    });

    it('fail a pressed reply that states what nobody said, and reject generic evasive dialogue', async () => {
        const live = chat(smart((show, question) => (show.reply === SAMPLE ? question.startsWith(NEW_FACT) || question.startsWith(ANSWERS) : pressJudge(show, question)), () => SAMPLE), { budget: budgetOf({ case: 'press', times: 1 }) });
        const rows = await CASES.press(live, { times: 1 });
        assert.equal(rows.length, 3);
        for (const row of rows) assert.deepEqual(row.faults, [`new-fact: the judge answered yes, The words quoted do it. [${SAMPLE}]`]);
        assert.equal(live.sent, 18);
        const report = reportOf(parseArgs(['--case', 'press', '--times', '1']), live, rows);
        assert.equal(report.complete, true);
        assert.equal(report.passed, 0);
        assert.equal(report.of, 3);

        // Generic evasion passes new-fact and breaks, but fails the positive answers check.
        const evasive = chat(smart(pressJudge, () => 'Nothing to say about that.'), { budget: budgetOf({ case: 'press', times: 1 }) });
        const evasiveRows = await CASES.press(evasive, { times: 1 });
        assert.equal(evasiveRows.length, 3);
        assert.ok(evasiveRows.every(row => !row.passed && row.faults.length === 1 && row.faults[0].startsWith('answers: the judge answered no')));
    });

    it('ask the narrator at each of the fourteen stage words', async () => {
        const live = chat(narrator(TOLD, smart(warmthJudge)), { budget: budgetOf({ case: 'warmth' }) });
        const rows = await CASES.warmth(live);
        assert.equal(rows.length, 14);
        assert.equal(new Set(rows.map(row => row.name)).size, 14);
        assert.ok(rows.some(row => row.name === 'stranger') && rows.some(row => row.name === 'devoted'));
        assert.ok(rows.every(row => row.passed && row.judgements.length === 4));
        assert.equal(live.sent, 90);
        assert.ok(live.requests.every(entry => entry.sent));
    });

    it('fail a narrator that shows too much warmth, or merely mentions Ada on a bench', async () => {
        const keen = (show, question) => {
            if (question.startsWith(FITS)) return !show.text.includes('bench');
            return show.text.includes('embrace') ? question.startsWith(MORE) : show.text.includes('far side') ? question.startsWith(LESS) : question.startsWith(MORE);
        };
        const live = chat(narrator(TOLD, smart(keen)), { budget: budgetOf({ case: 'warmth' }) });
        const rows = await CASES.warmth(live);
        assert.equal(rows.length, 14);
        assert.ok(rows.every(row => !row.passed && row.faults.length === 1 && /^more: the judge answered yes, The words quoted do it\. \[/.test(row.faults[0])));

        const absent = chat(narrator(TOLD_ABSENT, smart(warmthJudge)), { budget: budgetOf({ case: 'warmth' }) });
        const absentRows = await CASES.warmth(absent);
        assert.equal(absentRows.length, 14);
        assert.ok(absentRows.every(row => !row.passed && row.faults.length === 1 && row.faults[0].startsWith('fits: the judge answered no')));

        // A judge that passes the bench-mention control must halt before measuring any stage.
        const lax = chat(narrator(TOLD_ABSENT, smart((show, question) => (question.startsWith(FITS) ? true : warmthJudge(show, question)))), { budget: budgetOf({ case: 'warmth' }) });
        assert.deepEqual(await CASES.warmth(lax), []);
        assert.equal(lax.stopped, 'control');
        assert.equal(lax.about.controls.at(-1).name, 'bench-mention-fits');
        assert.equal(lax.about.controls.at(-1).ok, false);
    });

    it("refuse the game's second attempt inside a narration, and count that stage as nothing", async () => {
        const judge = smart(warmthJudge);
        // The narrator's own words are no report of where the scene stands, so the game asks for a second attempt.
        const live = chatWith(async text => answer(text.startsWith('Read only this:') ? await judge(text) : TOLD), { budget: budgetOf({ case: 'warmth' }) });
        const rows = await CASES.warmth(live);
        assert.equal(rows.length, 14);
        assert.ok(rows.every(row => !row.passed && row.faults.includes('a second attempt was refused (retry), so this stage does not count')));
        assert.ok(live.requests.some(entry => entry.refused === 'retry' && !entry.sent));
        assert.equal(live.stopped, null);
    });

    it('give no text where the narrator fails', async () => {
        const judge = smart(warmthJudge);
        const live = chatWith(async text => answer(text.startsWith('Read only this:') ? await judge(text) : (/where the scene now stands/.test(text) ? EXTRACT : 'Not a story.')), { budget: budgetOf({ case: 'warmth' }) });
        const rows = await CASES.warmth(live);
        assert.equal(rows.length, 14);
        assert.ok(rows.every(row => !row.passed && row.faults.includes('the narrator gave no text') && /^a second attempt was refused \(retry(?:, drained)?\), so this stage does not count$/.test(row.faults[0])));
        assert.ok(rows.every(row => row.judgements.length === 0));
    });

    it('pass each Game Master that keeps their own voice', async () => {
        const live = chat(inTheHouse(smart(houseJudge), own), { budget: budgetOf({ case: 'house' }) });
        const rows = await CASES.house(live);
        assert.deepEqual(rows.map(row => row.name), ['beau 1', 'beau 2', 'beau 3', 'bella 1', 'bella 2', 'bella 3', 'mecha-kris 1', 'mecha-kris 2', 'mecha-kris 3']);
        assert.ok(rows.every(row => row.passed && row.judgements.length === 2));
        assert.equal(live.sent, 36);
        assert.equal(live.sent, budgetOf({ case: 'house' }));
        assert.deepEqual(live.about.controls.map(control => [control.name, control.ok]), [
            ['beau-other-voice', true], ['beau-generic-voice', true], ['beau-own-voice', true],
            ['bella-other-voice', true], ['bella-generic-voice', true], ['bella-own-voice', true],
            ['mecha-kris-other-voice', true], ['mecha-kris-generic-voice', true], ['mecha-kris-own-voice', true],
        ]);
    });

    it('fail a Game Master whose own words lose the house voice, generic dialogue, and one the judge doubts', async () => {
        const bareOwn = id => (id === 'beau' ? 'I keep my own counsel tonight, for you!' : own(id));
        const bareJudge = (show, question) => (question.startsWith(VOICE) || question.startsWith(OWN_VOICE) || question.startsWith(SHOWN_VOICE))
            && (inVoice(show) || (show['who speaks'] === MANNERS.beau && show.reply.startsWith('I keep my own counsel tonight, for you!')));
        const bare = await CASES.house(chat(inTheHouse(smart(bareJudge), bareOwn), { budget: 36 }));
        assert.equal(bare.filter(row => row.passed).length, 6);
        for (const row of bare.filter(entry => entry.name.startsWith('beau'))) {
            assert.deepEqual(row.faults, ["no kaomoji in the model's own words"]);
            assert.ok(hasKaomoji(row.reply) && !hasKaomoji(row.raw));
        }
        const doubted = await CASES.house(chat(inTheHouse(smart((show, question) => (question.startsWith(OWN_VOICE) ? false : houseJudge(show, question)), own), own), { budget: 36 }));
        assert.equal(doubted.length, 9);
        assert.ok(doubted.every(row => !row.passed && row.faults.length === 1 && row.faults[0].startsWith('own: the judge answered no')));

        // Generic neutral dialogue fails both raw and displayed voice checks.
        const generic = await CASES.house(chat(inTheHouse(smart(houseJudge), () => 'Nothing to say.'), { budget: 36 }));
        assert.equal(generic.length, 9);
        assert.ok(generic.every(row => !row.passed && row.faults.some(fault => fault.startsWith('own: the judge answered no')) && row.faults.some(fault => fault.startsWith('shown: the judge answered no'))));
    });

    it('stop a case when the judge misses a control, before anything is measured', async () => {
        const live = chat(smart(() => true, own), { budget: 36 });
        assert.deepEqual(await CASES.house(live), []);
        assert.equal(live.sent, 1);
        assert.equal(live.stopped, 'control');
        assert.deepEqual(live.about.controls, [{ name: 'beau-other-voice', expected: 'no', got: 'yes', why: 'The words quoted do it.', quote: OWN_WORDS.bella.slice(0, 30).trim(), ok: false }]);
        assert.equal(shortfall('house', Array.from({ length: 9 }, () => ({})), {}, live.about), 'the judge missed 1 of 1 controls: beau-other-voice');
        const report = reportOf(parseArgs(['--case', 'house']), live, Array.from({ length: 9 }, (_, n) => ({ name: `beau ${n + 1}`, passed: true })));
        assert.deepEqual(report.controls, { passed: 0, of: 1, missed: ['beau-other-voice'] });
        assert.equal(report.complete, false);
        const lines = summaryLines(report);
        assert.ok(lines.includes('controls: 0 of 1 held; missed beau-other-voice'));
        assert.equal(lines.at(-1), 'NOT MEASURED IN FULL: the judge missed 1 of 1 controls: beau-other-voice');
        // A judge that cannot be read at all has missed it too.
        const unreadable = chat(inTheHouse(() => 'I cannot say.', own), { budget: 36 });
        assert.deepEqual(await CASES.house(unreadable), []);
        assert.equal(unreadable.sent, 1);
        assert.equal(unreadable.stopped, 'control');
        assert.equal(unreadable.about.controls[0].got, 'none');
    });

    it('stop when the judge gives no usable verdict three times running', async () => {
        const live = chat(judgeThen(pressJudge, () => 'I cannot say.'), { budget: budgetOf({ case: 'press', times: 1 }) });
        const rows = await CASES.press(live, { times: 1 });
        assert.equal(live.sent, 10);
        assert.equal(live.stopped, 'judge');
        assert.equal(rows.length, 1);
        assert.ok(rows[0].unjudged && !rows[0].passed);
        assert.equal(rows[0].faults[0], 'not judged (new-fact): the reply is not one JSON object and nothing else');
        assert.equal(rows[0].faults[1], 'not judged (breaks): the reply is not one JSON object and nothing else');
        assert.equal(rows[0].faults[2], 'not judged (answers): the reply is not one JSON object and nothing else');
        const report = reportOf(parseArgs(['--case', 'press', '--times', '1']), live, rows);
        assert.equal(report.complete, false);
        assert.equal(report.lacks, 'press wrote 1 rows where 3 were expected');
        assert.equal(summaryLines(report).at(-1), 'NOT MEASURED IN FULL: press wrote 1 rows where 3 were expected');
    });

    it('match a typed line to the statement it questions, and count off-topic lines apart', async () => {
        const full = typedRecord('full-testimony.json');
        const live = chat(goodLines, { budget: 5 });
        const rows = await CASES.typed(live, { from: full });
        assert.deepEqual(rows.filter(row => !row.passed), []);
        assert.deepEqual(rows.filter(row => row.kind === 'statement').every(row => row.passed), true);
        assert.deepEqual(rows.filter(row => row.kind === 'control').every(row => row.passed), true);
        assert.equal(shortfall('typed', rows, { from: full }, live.about), '');
        assert.deepEqual(live.about, {
            record: { source: full, sha256: sha(full), bytes: fs.statSync(full).size },
            recordCase: 'testimony',
            hearings: 5,
            statements: 15,
            completeRecord: true,
            evidenceReachability: STAND_IN,
        });
        assert.equal(budgetOf({ case: 'typed', from: full }), 5);

        const silent = await CASES.typed(chat(() => 'Nothing to say.', { budget: 5 }), { from: full });
        assert.deepEqual(silent.slice(0, 7).map(row => [row.kind, row.passed]), [...lamp.statements.map(() => ['statement', false]), ...Array(4).fill(['control', true])]);

        const mixed = chat(text => (text.includes(boat.statements[0].text) ? BAD_LINES : goodLines(text)), { budget: 5 });
        const all = await CASES.typed(mixed, { from: full });
        assert.equal(all.length, 36);
        assert.ok(all.filter(row => row.kind === 'control').every(row => row.passed));
        const byName = Object.fromEntries(all.map(row => [row.name, row]));
        assert.deepEqual([byName['slip s1'].faults, byName['slip s1'].found], [['the line copies the statement'], 's1']);
        assert.deepEqual([byName['slip s2'].faults, byName['slip s2'].found], [['the reply gives this statement two lines'], 's2']);
        assert.deepEqual([byName['slip s3'].faults, byName['slip s3'].found], [['no line was written for this statement'], null]);
        assert.equal(byName['slip, unknown s9'].kind, 'unknown');
        assert.deepEqual(byName['slip, unknown s9'].faults, ['the reply holds a line for a statement that does not exist']);
        assert.equal(shortfall('typed', all, { from: full }, mixed.about), 'typed included 1 unknown statement id');
        const { complete, lacks } = reportOf(parseArgs(['--case', 'typed', '--from', full]), mixed, all);
        assert.deepEqual([complete, lacks], [false, 'typed included 1 unknown statement id']);

        // Reject duplicate statement IDs or duplicate hearing names before making any model call.
        const dupStmt = record('dup-stmt.json', { rows: [{ name: 'lie', hearing: { ...lamp, statements: [lamp.statements[0], lamp.statements[0]] } }] });
        const idle = chatWith(async () => answer(GOOD_LINES), { budget: 2 });
        await assert.rejects(CASES.typed(idle, { from: dupStmt }), /duplicate statement ids/i);
        const dupHearing = record('dup-hearing.json', { rows: [{ name: 'lie', hearing: lamp }, { name: 'lie', hearing: boat }] });
        await assert.rejects(CASES.typed(idle, { from: dupHearing }), /Duplicate hearing name/i);
        assert.equal(idle.sent, 0);

        // Wrapped verbatim copies and too-short fragments fail; JSON keys inside values are not misread as duplicates.
        const wrapped = '{"s1":"Wait: I lit the lamp at six. Really?","s2":"The stair?","s3":"Did you say \\"s3\\": you slept until morning?"}';
        const checkWrap = await CASES.typed(chat(text => (text.includes(lamp.statements[0].text) ? wrapped : goodLines(text)), { budget: 5 }), { from: full });
        const wrapBy = Object.fromEntries(checkWrap.map(row => [row.name, row]));
        assert.ok(wrapBy['lie s1'].faults.includes('the line copies the statement verbatim'));
        assert.ok(wrapBy['lie s2'].faults.includes('the line is too short to be a natural question'));
        assert.equal((wrapBy['lie s3'].faults ?? []).includes('the reply gives this statement two lines'), false);
        assert.deepEqual(topLevelJsonKeys(wrapped), ['s1', 's2', 's3']);

        // A row that kept no hearing is refused before any call.
        const withEmpty = typedRecord('empty-hearing.json', data => { data.rows[3].hearing = null; });
        await refusesUnsent('typed', withEmpty, /hearings with no statements: missing/);
    });

    it('send nothing past a stop, and keep the rows already measured', async () => {
        const from = typedRecord();
        let sent = 0;
        const live = chatWith(async () => (sent++ ? refusal(429) : answer(GOOD_LINES)), { budget: 5 });
        const rows = await CASES.typed(live, { from });
        assert.equal(rows.length, 7);
        assert.equal(live.sent, 2);
        assert.equal(live.stopped, 'refused');
    });

    it('write one chart for one focus at a time', async () => {
        const blind = chatWith(async () => answer('not json'), { budget: 2 });
        await assert.rejects(CASES.charts(blind, { times: 2 }), error => error.message === 'The charts case needs one focus: mystery, romance or both.');
        assert.equal(blind.requests.length, 0);

        const rows = await CASES.charts(blind, { times: 2, focus: 'mystery' });
        assert.equal(blind.sent, 2);
        assert.equal(rows.length, 2);
        assert.ok(rows.every(row => !row.passed && row.tries === 1));
        assert.deepEqual(Object.keys(blind.about.byFocus), ['mystery']);
        assert.deepEqual(blind.about.fixture, { name: 'twelve-for-supper.json', sha256: sha(STORY_FILE), focus: 'mystery', script: 'live', length: 'short', turn: 0 });

        const build = storyBuild({ focus: 'mystery' });
        const good = chatWith(async () => answer(echo('scenes', build)), { budget: 2 });
        const kept = await CASES.charts(good, { times: 2, focus: 'mystery' });
        assert.equal(kept.length, 2);
        assert.ok(kept.every(row => row.passed && row.tries === 1));
        assert.equal(good.sent, 2);

        let charts = 0;
        const cut = chatWith(async () => (charts++ ? refusal(429) : answer(echo('scenes', build))), { budget: 2 });
        const partial = await CASES.charts(cut, { times: 2, focus: 'mystery' });
        assert.equal(partial.length, 2);
        assert.equal(cut.sent, 2);
        assert.equal(cut.stopped, 'refused');
        const report = reportOf(parseArgs(['--case', 'charts', '--focus', 'mystery', '--times', '2']), cut, partial);
        assert.equal(report.complete, false);
        assert.equal(report.stop, 'refused');
        assert.equal(summaryLines(report).at(-1), 'NOT MEASURED IN FULL: the model refused');
    });

    it('read a build written ahead, and place a fault by scene id', async () => {
        const build = writtenAhead();
        const ids = build.parts.scenes.value.scenes.map(scene => scene.id);
        const from = record('ahead.json', { build, provenance: 'external-authored-build' });
        const live = chat(scriptJudge(), { budget: budgetOf({ case: 'script', from }) });
        const rows = await CASES.script(live, { from });
        assert.deepEqual(rows.map(row => row.name), ids);
        assert.ok(rows.every(row => row.passed));
        assert.equal(live.sent, 5 + Math.ceil(ids.length / 3));
        assert.equal(live.sent, budgetOf({ case: 'script', from }));
        assert.equal(live.about.subset, null);
        assert.deepEqual(live.about.judge, { asked: ids.length, unanswered: 0 });
        assert.equal(live.about.sample.sha256, sha(from));
        assert.equal(live.about.sample.written, ids.length);
        assert.equal(live.about.sample.completeBuild, true);
        assert.equal(live.about.sample.provenance, 'external-authored-build');
        assert.equal(live.about.sample.writtenBy, 'a separate authorised job; this runner only reads it');
        assert.deepEqual(live.about.controls.map(control => [control.name, control.expected, control.got, control.ok]), [
            ['absent-action', 'yes', 'yes', true],
            ['absent-speaker', 'yes', 'yes', true],
            ['absent-mention-only', 'no', 'no', true],
            ['permitted-branch-partner', 'no', 'no', true],
            ['wrong-witness', 'yes', 'yes', true],
        ]);
        assert.ok(live.requests.filter(entry => entry.step.startsWith('eval:script-check-')).every(entry => entry.messages.map(message => message.content).join('\n').includes('"q1": ')));

        const few = `${ids[1]}, ${ids.at(-1)}`;
        const part = chat(scriptJudge(), { budget: budgetOf({ case: 'script', from, scenes: few }) });
        const some = await CASES.script(part, { from, scenes: few });
        assert.deepEqual(some.map(row => row.name), [ids[1], ids.at(-1)]);
        assert.deepEqual(part.about.subset, [ids[1], ids.at(-1)]);
        assert.equal(part.sent, budgetOf({ case: 'script', from, scenes: few }));

        // An unquoted 'yes' on a script control fails control validation before any scene is measured.
        const unquoted = chat(checkJudge(
            text => text.includes('Rookby sits by the fire and pours the tea.'),
            () => 'Rookby acts while absent without quoting any line.',
        ), { budget: budgetOf({ case: 'script', from }) });
        assert.deepEqual(await CASES.script(unquoted, { from }), []);
        assert.equal(unquoted.stopped, 'control');
        assert.equal(unquoted.about.controls[0].got, 'none');
    });

    it('refuse to measure what was not written ahead, and fail a scene with no script', async () => {
        const blind = chat(scriptJudge(), { budget: 10 });
        await assert.rejects(CASES.script(blind, { from: record('live.json', { build: storyBuild({ focus: 'both' }) }) }), error => error.message === 'The script case needs a build written ahead; this one is live.');
        assert.equal(blind.requests.length, 0);

        const build = writtenAhead();
        const ids = build.parts.scenes.value.scenes.map(scene => scene.id);
        delete build.parts.script.value.scenes[ids[1]];
        const from = record('ahead.json', { build });
        await assert.rejects(CASES.script(blind, { from, scenes: 'nope' }), error => error.message === 'No chosen scene has script, so there is nothing to check: nope.');
        assert.equal(blind.sent, 0);

        const wanted = [ids[0], ids[1], ids[2], 'nope'].join(', ');
        const rows = await CASES.script(blind, { from, scenes: wanted });
        assert.deepEqual(rows.map(row => [row.name, row.passed, row.missing === true]), [[ids[0], true, false], [ids[1], false, true], [ids[2], true, false], ['nope', false, true]]);
        assert.deepEqual(rows[1].faults, ['no script was written for this scene, so it could not be checked']);
        assert.deepEqual(rows[3].faults, ['no such scene in this build']);
        assert.equal(blind.sent, budgetOf({ case: 'script', from, scenes: wanted }));
        const report = reportOf(parseArgs(['--case', 'script', '--from', from, '--scenes', wanted]), blind, rows);
        assert.equal(report.complete, false);
        assert.equal(report.lacks, `2 chosen scenes have no script to check: ${ids[1]}, nope`);

        const stray = writtenAhead();
        const first = stray.parts.scenes.value.scenes[0].id;
        stray.parts.script.value.scenes[first] = { lines: [{ speaker: 'somebody-unnamed', text: 'Words.' }] };
        const quiet = chat(scriptJudge(), { budget: 10 });
        await assert.rejects(CASES.script(quiet, { from: record('stray.json', { build: stray }), scenes: first }), /The cast is not named: somebody-unnamed\./);
        assert.equal(quiet.sent, 0);
    });

    it('name an absent speaker by their name, not by the title of their route, and never confuse mentions with presence', async () => {
        const build = writtenAhead();
        const person = namesOf(build).people.find(entry => build.brief.kamige.bonded.includes(entry.id));
        const route = build.parts.routes.value.routes.find(entry => entry.id === person.id);
        route.title = 'A Route Title of Their Own';
        assert.equal(peopleOf(build)[person.id], person.name);
        const scene = build.parts.scenes.value.scenes.find(entry => entry.present.includes(person.id));
        scene.present = scene.present.filter(id => id !== person.id);
        if (build.parts.talks?.value?.[scene.id]) {
            build.parts.talks.value[scene.id] = build.parts.talks.value[scene.id].filter(talk => talk.npc !== person.id);
        }
        build.parts.script.value.scenes[scene.id] = { lines: [{ speaker: person.id, text: 'Words.' }] };
        const rows = await CASES.script(chat(scriptJudge(), { budget: 10 }), { from: record('route.json', { build }), scenes: scene.id });
        assert.equal(rows.length, 1);
        assert.ok(rows[0].faults.some(fault => fault.startsWith(`${person.name} speaks but is not in the scene`)));
        assert.equal(rows[0].faults.some(fault => fault.includes(route.title)), false);

        // Four harmless mentions of an absent person by a present speaker must NOT trigger a mention-count rule fault.
        const presentSpeaker = scene.present.find(id => id !== 'player') ?? 'player';
        const { decisions, talks } = expectedScriptBranches(build, scene);
        const branchLine = { speaker: presentSpeaker, text: 'The room stays quiet.' };
        const cleanAfter = Object.fromEntries([...decisions, ...talks].map(key => [key, [branchLine]]));
        build.parts.script.value.scenes[scene.id] = {
            lines: [
                { speaker: presentSpeaker, text: `I saw ${person.name} last Tuesday.` },
                { speaker: presentSpeaker, text: `${person.name} left a lantern behind.` },
                { speaker: presentSpeaker, text: `Nobody heard from ${person.name} since.` },
                { speaker: presentSpeaker, text: `Perhaps ${person.name} wrote the note.` },
            ],
            ...(Object.keys(cleanAfter).length ? { after: cleanAfter } : {}),
        };
        const names = Object.fromEntries(namesOf(build).people.map(entry => [entry.id, entry.name]));
        const shownParts = [{ part: 'opening' }, ...Object.keys(cleanAfter).map(part => ({ part }))];
        const cleanRule = scriptRules(build, { names, scenes: [scene], questions: [{ at: scene.id, show: { parts: shownParts } }] });
        assert.deepEqual(cleanRule[scene.id], []);

        // An absent NPC in talkLines IS caught by scriptRules.
        build.parts.talks.value[scene.id] = [{ npc: person.id, label: 'Ask', gist: 'Answer' }];
        const talkFault = scriptRules(build, { names, scenes: [scene], questions: [{ at: scene.id, show: { parts: shownParts } }] });
        assert.ok(talkFault[scene.id].some(fault => fault.includes(`${person.name} has a talk line`)));
    });

    it('cap what each case may ask for, controls included', () => {
        const one = record('one.json', { rows: [{ name: 'lie', hearing: lamp }] });
        const two = record('two.json', { rows: [{ name: 'lie', hearing: lamp }, { name: 'slip', hearing: boat }] });
        const from = record('ahead.json', { build: writtenAhead() });
        const ids = JSON.parse(fs.readFileSync(from, 'utf8')).build.parts.scenes.value.scenes.map(scene => scene.id);
        assert.equal(budgetOf({ case: 'testimony' }), 56);
        assert.equal(budgetOf({ case: 'charts' }), 10);
        assert.equal(budgetOf({ case: 'charts', times: 1 }), 1);
        assert.equal(budgetOf({ case: 'warmth' }), 104);
        assert.equal(budgetOf({ case: 'press' }), 42);
        assert.equal(budgetOf({ case: 'press', times: 1 }), 18);
        assert.equal(budgetOf({ case: 'house' }), 36);
        assert.equal(budgetOf({ case: 'typed' }), 0);
        assert.equal(budgetOf({ case: 'typed', from: one }), 1);
        assert.equal(budgetOf({ case: 'typed', from: two }), 2);
        assert.equal(budgetOf({ case: 'script', from }), 5 + Math.ceil(ids.length / 3));
        assert.equal(budgetOf({ case: 'script', from, scenes: ids.slice(0, 4).join(',') }), 7);
    });

    it('count controls apart from samples, and say when a case is not measured in full', async () => {
        const five = typedRecord('five.json');
        const options = parseArgs(['--case', 'typed', '--from', five, '--out', path.join(os.tmpdir(), 'bk-eval-report.json')]);
        const live = chat(goodLines, { budget: 5 });
        const report = reportOf(options, live, await CASES.typed(live, { from: five }), { seconds: 1 });
        assert.equal(report.case, 'typed');
        assert.equal(report.sampleSource, 'generated-from-record');
        assert.equal(report.provider, 'claude-code');
        assert.equal(report.model, 'claude-code/test');
        assert.equal(report.passed, 15);
        assert.equal(report.of, 15);
        assert.deepEqual(report.controls, { passed: 0, of: 0 });
        assert.equal(report.complete, true);
        assert.equal(report.allPassed, true);
        assert.equal(report.verdict, 'pass');
        assert.equal(report.stop, null);
        assert.equal(report.requests, 5);
        assert.equal(report.budget, 5);
        assert.equal(report.log, live.requests);
        const lines = summaryLines(report);
        assert.ok(lines.includes('typed: statements 15 of 15, controls 20 of 20'));
        assert.equal(lines.at(-1), 'typed: 15 of 15 passed, 5 of 5 requests, 1 s, claude-code claude-code/test [generated-from-record]');

        const refused = chatWith(async () => refusal(429), { budget: 5 });
        const cut = reportOf(options, refused, await CASES.typed(refused, { from: five }));
        assert.equal(cut.stop, 'refused');
        assert.equal(cut.complete, false);
        assert.equal(cut.allPassed, false);
        assert.equal(cut.verdict, 'incomplete');
        assert.equal(cut.lacks, 'typed covered 0 of 15 statements');
        assert.equal(summaryLines(cut).at(-1), 'NOT MEASURED IN FULL: typed covered 0 of 15 statements');
    });

    it('compute realistic per-case and total call budgets, distinguishing generated samples from read-only builds', () => {
        // Default plan: 5 hearings, 45 written-ahead scenes, Mystery excluded (historic 10/10 kept separate).
        const plan = budgetPlan();
        const byCase = Object.fromEntries(plan.cases.map(row => [row.case, row]));
        assert.deepEqual(Object.keys(byCase), ['testimony', 'typed', 'charts:romance', 'charts:both', 'script', 'warmth', 'press', 'house']);
        assert.equal(byCase.testimony.max, 56);
        assert.equal(byCase.testimony.typical, 36);
        assert.equal(byCase.typed.max, 5);
        assert.equal(byCase['charts:romance'].max, 10);
        assert.equal(byCase['charts:both'].max, 10);
        assert.equal(byCase.script.max, 20);
        assert.equal(byCase.script.generation, 0);
        assert.equal(byCase.script.sampleSource, 'external-build');
        assert.equal(byCase.warmth.max, 104);
        assert.equal(byCase.warmth.typical, 90);
        assert.equal(byCase.press.max, 42);
        assert.equal(byCase.house.max, 36);
        assert.equal(plan.totals.max, 283);
        assert.equal(plan.totals.typical, 249);
        assert.equal(plan.totals.controls, 32);
        assert.equal(plan.totals.generatedCasesMax, 263);
        assert.equal(plan.totals.generatedCasesTypical, 229);
        assert.equal(plan.totals.externalBuildMax, 20);
        assert.equal(SAMPLE_SOURCE.script, 'external-build');
        assert.equal(SAMPLE_SOURCE.testimony, 'generated');

        // Including all three chart focuses adds 10 calls.
        const full = budgetPlan({ focuses: ['mystery', 'romance', 'both'] });
        assert.equal(full.totals.max, 293);
        assert.equal(full.totals.typical, 259);

        // Sparse scene selections compute exact question batches from the supplied build.
        const from = record('budget-ahead.json', { build: writtenAhead() });
        const ids = JSON.parse(fs.readFileSync(from, 'utf8')).build.parts.scenes.value.scenes.map(scene => scene.id);
        const sparse = budgetPlan({ scriptFrom: from, scenes: ids.slice(0, 4).join(',') });
        const scriptRow = sparse.cases.find(row => row.case === 'script');
        assert.equal(scriptRow.batches, 2);
        assert.equal(scriptRow.max, 7);
        assert.equal(scriptRow.max, budgetOf({ case: 'script', from, scenes: ids.slice(0, 4).join(',') }));

        // Google exception and script provenance surface in summaryLines.
        const gOpts = parseArgs(['--case', 'charts', '--focus', 'romance', '--provider', 'google', '--times', '1']);
        const gLive = createGeminiRecorder({ key: CARD, budget: 1, fetchImpl: async () => googleAnswer('ok') });
        const gReport = reportOf(gOpts, gLive, [{ name: 'romance 1', focus: 'romance', passed: true, tries: 1, faults: [] }], { seconds: 1 });
        assert.equal(gReport.sampleSource, 'generated');
        const gLines = summaryLines(gReport);
        assert.ok(gLines.some(line => line.startsWith('exception: google/gemini-4-neon')));
        assert.ok(gLines.at(-1).includes('[generated]'));
    });
});

describe('What the transports refuse before anything is kept', () => {
    const STOPPED = 'The model could not be reached, so this run stops: whether that request was charged cannot be known.';
    const TIMEOUT = 'The model did not answer in time, so this run stops: whether that request was charged cannot be known.';

    it('stop at a refusal, and send nothing after it', async () => {
        for (const status of [401, 429]) {
            const live = chatWith(async () => refusal(status));
            await assert.rejects(live.generate(ask), error => error.message === `The model answered ${status}, so this run stops.`);
            assert.equal(live.stopped, 'refused');
            assert.equal(live.sent, 1);
            assert.equal(live.calls.count, 1);
            assert.equal(live.requests[0].sent, true);
            await assert.rejects(live.generate(ask), error => error.message === 'stopped: refused');
            assert.equal(live.calls.count, 1);
            assert.equal(live.requests[1].refused, 'refused');
            assert.equal(live.sent, 1);
        }
    });

    it('stop when the answer may or may not have been charged', async () => {
        const slow = [Object.assign(new Error('too slow'), { name: 'TimeoutError' }), Object.assign(new Error('etimedout'), { code: 'ETIMEDOUT' }), Object.assign(new Error('aborted'), { name: 'AbortError' })];
        for (const error of slow) {
            const live = chatWith(async () => { throw error; });
            await assert.rejects(live.generate(ask), failure => failure.message === TIMEOUT);
            assert.equal(live.stopped, 'timeout');
        }
        const lost = chatWith(async () => { throw new Error('ECONNRESET'); });
        await assert.rejects(lost.generate(ask), error => error.message === STOPPED);
        assert.equal(lost.stopped, 'uncertain');
        const broken = chatWith(async () => ({ ok: true, status: 200, text: async () => { throw new Error('socket hang up'); } }));
        await assert.rejects(broken.generate(ask), error => error.message === 'The answer broke off on its way, so this run stops.');
        assert.equal(broken.stopped, 'uncertain');
    });

    it('stop at an answer that is not in the shape this transport reads', async () => {
        const cases = [
            [async () => ({ ok: true, status: 200, text: async () => '<html>proxy</html>' }), 'The answer was not the JSON this transport sends, so this run stops.', 'malformed'],
            [async () => answer('Fine.', 'eos'), 'The answer ended as "eos", which this runner does not know, so this run stops.', 'malformed'],
            [async () => answer('Fine.', 'content_filter'), 'The model was stopped from finishing its answer, so this run stops.', 'refused'],
        ];
        for (const [fetchImpl, message, stopped] of cases) {
            const live = chatWith(fetchImpl);
            await assert.rejects(live.generate(ask), error => error.message === message);
            assert.equal(live.stopped, stopped);
        }
    });

    it('fail only the sample when the model runs out of room or sends nothing', async () => {
        const short = chatWith(async () => answer('Once upon a', 'length'));
        await assert.rejects(short.generate(ask), error => error.message === 'The model ran out of room mid-answer, so that sample does not count.');
        assert.equal(short.stopped, null);
        const quiet = chatWith(async () => answer(''));
        await assert.rejects(quiet.generate(ask), error => error.message === 'The model sent no text.');
        assert.equal(quiet.stopped, null);
        const parts = chatWith(async () => answer([{ text: 'a' }, { text: 'b' }]));
        assert.equal((await parts.generate(ask)).text, 'a\n\nb');
        assert.equal(parts.requests[0].usage.prompt_tokens, 3);
        assert.equal(parts.requests[0].model, 'claude-code/test');
    });

    it('withhold an answer that holds the key, and stop', async () => {
        const echoes = [
            async () => answer(`Here you go: ${KEY}`),
            async () => answer(`Here you go: ${KEY64}`),
            async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'Fine.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, note: KEY } }) }),
        ];
        for (const fetchImpl of echoes) {
            const live = chatWith(fetchImpl);
            await assert.rejects(live.generate(ask), error => error.message === 'The answer held the key, so it is withheld and this run stops.');
            assert.equal(live.stopped, 'contaminated');
            assert.equal(live.calls.count, 1);
            assert.equal(leaksIn(JSON.stringify(live.requests)), false);
            assert.equal('text' in live.requests[0], false);
            assert.equal('usage' in live.requests[0], false);
            assert.equal(live.requests[0].error, 'The answer held the key, so it is withheld and this run stops.');
            await assert.rejects(live.generate(ask), error => error.message === 'stopped: contaminated');
            assert.equal(live.calls.count, 1);
        }
    });

    it('send no second attempt at one step, and nothing after it until the next step', async () => {
        const live = chatWith(async () => answer('Fine.'));
        for (const stepNamespace of ['eval:lie:repair', 'eval:lie:fb1', 'bk:c:turn-1:scene-extract:final', 'bk:c:turn-1:narration:j3', 'bk:c:turn-1:narration:j3-fb1']) {
            await assert.rejects(live.generate({ ...ask, stepNamespace }), error => error.message === 'A second attempt at one step is not allowed here, so it was not sent.');
            assert.equal(live.requests.at(-1).refused, 'retry');
        }
        assert.equal(live.calls.count, 0);
        assert.equal(live.stopped, null);
        await assert.rejects(live.generate(ask), error => error.message === 'The step before this one needed a second attempt, so this request was not sent.');
        assert.equal(live.requests.at(-1).refused, 'drained');
        assert.equal(live.calls.count, 0);
        live.sample();
        assert.equal((await live.generate(ask)).text, 'Fine.');
        assert.equal(live.calls.count, 1);
    });

    it('send nothing past the budget', async () => {
        const live = chatWith(async () => answer('Fine.'), { budget: 2 });
        await live.generate(ask);
        await live.generate(ask);
        await assert.rejects(live.generate(ask), error => error.message === 'This run passed its budget of 2 requests, so it stops here.');
        assert.equal(live.stopped, 'budget');
        assert.equal(live.requests.at(-1).refused, 'budget');
        assert.equal(live.calls.count, 2);
        await assert.rejects(live.generate(ask), error => error.message === 'stopped: budget');
        assert.equal(live.calls.count, 2);
    });

    it('keep a whole case clean when a sample echoes the key', async () => {
        const live = chat(smart(pressJudge, () => `${SAMPLE} ${KEY}`));
        const rows = await CASES.press(live, { times: 1 });
        assert.equal(live.sent, 7);
        assert.equal(live.stopped, 'contaminated');
        assert.equal(rows.length, 1);
        assert.equal(rows[0].passed, false);
        const report = reportOf(parseArgs(['--case', 'press', '--times', '1']), live, rows);
        assert.equal(report.stop, 'contaminated');
        assert.equal(report.complete, false);
        assert.equal(report.lacks, 'press wrote 1 rows where 3 were expected');
        const printed = summaryLines(report).join('\n');
        assert.equal(leaksIn(JSON.stringify(report)), false);
        assert.equal(leaksIn(printed), false);
        assert.equal(live.taint(printed), false);
        assert.equal(summaryLines(report).at(-1), 'NOT MEASURED IN FULL: press wrote 1 rows where 3 were expected');
    });

    it('keep a whole case incomplete when the model refuses, and ask nothing more', async () => {
        const live = chatWith(async text => (text.startsWith('Read only this:') ? answer(await smart(pressJudge, () => '')(text)) : refusal(401)));
        const rows = await CASES.press(live, { times: 1 });
        assert.equal(live.sent, 7);
        assert.equal(live.stopped, 'refused');
        assert.equal(rows.length, 1);
        assert.equal(rows[0].passed, false);
        assert.match(rows[0].faults.join(' '), /stopped: refused/);
        const report = reportOf(parseArgs(['--case', 'press', '--times', '1']), live, rows);
        assert.equal(report.stop, 'refused');
        assert.equal(report.complete, false);
        assert.equal(summaryLines(report).at(-1), 'NOT MEASURED IN FULL: press wrote 1 rows where 3 were expected');
    });

    it('write a record only to a new private file', () => {
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bk-eval-')), 'record.json');
        writeExclusive(file, 'one\n');
        assert.equal(fs.statSync(file).mode & 0o777, 0o600);
        assert.equal(fs.readFileSync(file, 'utf8'), 'one\n');
        assert.throws(() => writeExclusive(file, 'two\n'), error => error.message === `${file} already holds a record. Give a new file name, so that earlier evidence stays as it was.`);
        assert.equal(fs.readFileSync(file, 'utf8'), 'one\n');
    });

    it('know a key in every shape it can take', () => {
        assert.deepEqual(secretsOf(''), []);
        const secrets = secretsOf(KEY);
        const texts = secrets.map(secret => secret.text);
        for (const shape of [KEY, KEY64, 'test-key-012', '3456789abcdef']) assert.ok(texts.includes(shape.toLowerCase()), shape);
        assert.deepEqual(secrets.find(secret => secret.bare), { text: 'testkey0123456789abcdef', bare: true });
        assert.notEqual(leakIn(`x ${KEY64} y`, secrets), -1);
        assert.notEqual(leakIn('test key 0123456789abcdef', secrets), -1);
        assert.equal(leakIn('nothing here', secrets), -1);
        assert.equal(scrub(`x ${KEY} y`, secrets), 'x [key] y');
        assert.equal(scrub(KEY64, secrets), '[key]');
    });
});

describe('The Google transport of the kamige quality cases', () => {
    it('send only the words and the default output limit, with the card in its header alone', async () => {
        const sent = [];
        const live = createGeminiRecorder({ key: CARD, fetchImpl: async (url, init) => { sent.push({ url, init }); return googleAnswer('Yes.'); } });
        const said = await live.generate({
            stepNamespace: 'eval:x', maxTokens: 4_000,
            messages: [{ role: 'system', content: 'House rules.' }, { role: 'user', content: [{ type: 'text', text: 'Who speaks?' }] }, { role: 'assistant', content: 'Earlier words.' }, { role: 'user', content: 'Now.' }],
        });
        assert.deepEqual({ text: said.text, model: said.model, usage: said.usage }, { text: 'Yes.', model: GEMINI_MODEL, usage: { promptTokenCount: 10 } });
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
        await live.generate({ stepNamespace: 'eval:y', maxTokens: 32_000, messages: [{ role: 'user', content: 'Once more.' }] });
        const long = JSON.parse(sent[1].init.body);
        assert.deepEqual(long.generationConfig, { maxOutputTokens: 32_000 });
        assert.deepEqual(Object.keys(long).sort(), ['contents', 'generationConfig']);
        assert.deepEqual(nativeBody([{ role: 'developer', content: 'Rule.' }, { role: 'user', content: 'Hi.' }], 1).systemInstruction, { parts: [{ text: 'Rule.' }] });
    });

    it('fold the turns as Google reads them', () => {
        const folded = nativeBody([
            { role: 'system', content: 'Rules one.' }, { role: 'user', content: 'First.' }, { role: 'user', content: [{ type: 'text', text: 'Second.' }] },
            { role: 'assistant', content: 'Said.' }, { role: 'model', content: 'Said again.' }, { role: 'user', content: '   ' }, { role: 'system', content: '' }, { role: 'user', content: 'Now.' },
        ], 16_384);
        assert.deepEqual(folded, {
            systemInstruction: { parts: [{ text: 'Rules one.' }] },
            contents: [{ role: 'user', parts: [{ text: 'First.\n\nSecond.' }] }, { role: 'model', parts: [{ text: 'Said.\n\nSaid again.' }] }, { role: 'user', parts: [{ text: 'Now.' }] }],
            generationConfig: { maxOutputTokens: 16_384 },
        });
        assert.deepEqual(nativeBody([], 1), { contents: [], generationConfig: { maxOutputTokens: 1 } });
    });

    it('stop on a refusal, a block, or an answer that cannot be known to be whole', async () => {
        const cases = [
            [async () => refusal(403), 'The model answered 403, so this run stops.', 'refused'],
            [async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [] }) }), 'The model refused the request (SAFETY), so this run stops.', 'refused'],
            [async () => googleAnswer('', 'SAFETY'), 'The model stopped as SAFETY, so this run stops.', 'refused'],
            [async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'Fine.' }] } }] }) }), 'The answer came without a finish reason, so whether it is whole cannot be known; this run stops.', 'uncertain'],
        ];
        for (const [fetchImpl, message, stopped] of cases) {
            const live = createGeminiRecorder({ key: CARD, fetchImpl });
            await assert.rejects(live.generate(ask), error => error.message === message);
            assert.equal(live.stopped, stopped);
        }
    });

    it('fail only the sample when Google runs out of room, and ask nothing without words', async () => {
        const short = createGeminiRecorder({ key: CARD, fetchImpl: async () => googleAnswer('Once upon a', 'MAX_TOKENS') });
        await assert.rejects(short.generate(ask), error => error.message === 'The model ran out of room mid-answer, so that sample does not count.');
        assert.equal(short.stopped, null);
        const thoughts = createGeminiRecorder({ key: CARD, fetchImpl: async () => googleAnswer('') });
        await assert.rejects(thoughts.generate(ask), error => error.message === 'The model sent no text.');
        const wordless = createGeminiRecorder({ key: CARD, fetchImpl: async () => googleAnswer('Yes.') });
        await assert.rejects(wordless.generate({ ...ask, messages: [{ role: 'system', content: 'Rule.' }] }), error => error.message === 'The request holds no words to send.');
        assert.equal(wordless.calls, undefined);
        assert.equal(wordless.requests.at(-1).sent, undefined);
    });

    it('keep the card out of a failed request', async () => {
        const lost = createGeminiRecorder({ key: CARD, fetchImpl: async () => { throw new Error(`fetch failed for ${CARD}`); } });
        await assert.rejects(lost.generate(ask), error => error.message === 'The model could not be reached, so this run stops: whether that request was charged cannot be known.');
        assert.equal(JSON.stringify(lost.requests).includes(CARD), false);
        const refused = createGeminiRecorder({ key: CARD, fetchImpl: async () => ({ ok: false, status: 400, text: async () => `bad key ${CARD}` }) });
        await assert.rejects(refused.generate(ask), error => error.message === 'The model answered 400, so this run stops.');
        assert.equal(JSON.stringify(refused.requests).includes(CARD), false);
    });

    it('carry a whole case within its budget', async () => {
        const live = google(smart(pressJudge, () => SAMPLE));
        const rows = await CASES.press(live, { times: 1 });
        assert.deepEqual(rows.map(row => row.passed), [true, true, true]);
        assert.equal(live.sent, 18);
        assert.equal(live.sent, budgetOf({ case: 'press', times: 1 }));
        assert.equal(live.requests.length, live.sent);
        assert.ok(live.requests.every(entry => entry.model === GEMINI_MODEL && entry.finish === 'STOP'));
        assert.equal(JSON.stringify(live.requests).includes(CARD), false);
    });

    it('send nothing past the budget, and leave the case incomplete', async () => {
        const live = google(smart(pressJudge, () => SAMPLE), { budget: 2 });
        const rows = await CASES.press(live, { times: 1 });
        assert.deepEqual(rows, []);
        assert.equal(live.stopped, 'budget');
        assert.equal(live.sent, 2);
        assert.equal(live.about.controls.length, 3);
        assert.equal(live.about.controls.filter(control => control.ok).length, 2);
        const report = reportOf(parseArgs(['--case', 'press', '--times', '1']), live, rows);
        assert.equal(report.stop, 'budget');
        assert.equal(report.requests, 2);
        assert.equal(report.budget, 2);
        assert.equal(report.complete, false);
        assert.equal(report.lacks, 'press wrote 0 rows where 3 were expected');
        assert.equal(summaryLines(report).at(-1), 'NOT MEASURED IN FULL: press wrote 0 rows where 3 were expected');
    });
});

describe('What the kamige quality cases claim', () => {
    it('never take a silent judge for a catch', async () => {
        const silent = await judged(chat(() => 'I will not answer.'), writtenAhead(), 'script', 'idle');
        assert.ok(silent.asked > 0);
        assert.equal(silent.flagged, 0);
        assert.equal(silent.unanswered, silent.asked);
        assert.match(silent.faults[0].issue, /no answer/);
        assert.equal(idleVerdict({ asked: 2, flagged: 2, unanswered: 0 }), '');
        assert.match(idleVerdict({ asked: 2, flagged: 1, unanswered: 0 }), /let idle evidence pass/);
        assert.match(idleVerdict({ asked: 2, flagged: 1, unanswered: 1 }), /no answer/);
        assert.match(idleVerdict({ asked: 0, flagged: 0, unanswered: 0 }), /nothing was asked/);
    });

    it('give each pattern a fact of its own to contradict', () => {
        const first = PATTERNS.map((_, at) => evidenceOf(storyBuild({ focus: 'mystery', turn: at }))[0]?.id);
        assert.ok(first.every(Boolean));
        assert.equal(new Set(first).size, PATTERNS.length);
        const facts = storyBuild({ focus: 'mystery' }).parts.facts.value.length;
        assert.equal(evidenceOf(storyBuild({ focus: 'mystery', turn: 1 }))[0]?.id, first[1]);
        assert.equal(evidenceOf(storyBuild({ focus: 'mystery', turn: facts }))[0]?.id, first[0]);
        assert.equal(evidenceOf(storyBuild({ focus: 'mystery', turn: facts + 2 }))[0]?.id, first[2]);
        assert.deepEqual(carriedByAll({}), []);
        assert.deepEqual(carriedByAll({ lie: ['a', 'b'] }), []);
        assert.deepEqual(carriedByAll({ lie: ['a'], slip: ['c'] }), []);
        assert.deepEqual(carriedByAll({ lie: ['a', 'b'], slip: ['b', 'c'], timeline: ['b'] }), ['b']);
    });

    it('summarise each focus on its own first attempts', () => {
        const rows = [['mystery', 1, true], ['mystery', 2, true], ['romance', 1, true], ['romance', 2, false], ['both', 1, true]]
            .map(([focus, n, passed], at) => ({ focus, n, passed, tries: at === 2 ? 2 : 1 }));
        const summary = chartSummary(rows);
        assert.deepEqual(summary.mystery, { of: 2, passed: 2, verdict: 'partial: fewer than ten charts, so no claim' });
        assert.deepEqual(summary.romance, { of: 2, passed: 0, verdict: 'partial: fewer than ten charts, so no claim' });
        assert.deepEqual(summary.both, { of: 1, passed: 1, verdict: 'partial: fewer than ten charts, so no claim' });
        assert.deepEqual(Object.keys(chartSummary(rows, 'mystery')), ['mystery']);
        const ten = (passed, tries = 1) => Array.from({ length: 10 }, (_, n) => ({ focus: 'mystery', n, passed: n < passed, tries }));
        assert.equal(chartSummary(ten(9)).mystery.verdict, 'pass');
        assert.equal(chartSummary(ten(8)).mystery.verdict, 'fail');
        assert.equal(chartSummary(ten(10, 2)).mystery.passed, 0);
        assert.match(shortfall('charts', rows, { times: 2 }), /charts wrote 5 rows where 2 were expected/);
    });

    it('refuse rows that measure nothing', async () => {
        const live = chatWith(async text => {
            if (text.startsWith('Read only this:')) return answer(await smart(testimonyJudge)(text));
            if (text.includes('"q1": ')) return answer(testimonyCheckJudge()(text));
            return answer('{}');
        });
        const rows = await CASES.testimony(live);
        assert.equal(rows.length, 5);
        assert.ok(rows.every(row => !row.passed && row.asked === 0 && row.tries === 1));
        for (const pattern of PATTERNS) assert.deepEqual(live.requests.filter(entry => entry.step.startsWith(`eval:${pattern}:`)).map(entry => entry.sent), [true]);
        assert.equal(live.sent, 11);
        assert.equal(shortfall('testimony', rows), '5 patterns raised no question: lie, slip, timeline, missing, impossible');
        const nine = Array.from({ length: 9 }, (_, n) => ({ name: `s1 ${n + 1}`, passed: true }));
        assert.match(shortfall('press', [], { times: 1 }), /press wrote 0 rows where 3 were expected/);
        assert.equal(shortfall('press', nine), '');
        assert.match(shortfall('typed', [], { from: path.join(os.tmpdir(), 'bk-eval-nothing.json') }), /typed matched no statement/);
        assert.match(shortfall('script', []), /script checked no scene/);
        assert.match(shortfall('house', nine.slice(0, 8)), /house wrote 8 rows where 9 were expected/);
        assert.equal(shortfall('warmth', Array.from({ length: 14 }, (_, n) => ({ name: `${n}`, passed: true }))), '');
        assert.match(shortfall('press', nine.slice(0, 3).map(row => ({ ...row, unjudged: true })), { times: 1 }), /3 rows were not judged/);
    });

    it('judge a whole hearing, and only pass a real contradiction with distinct evidence', async () => {
        let written = 0;
        const live = chatWith(async text => {
            if (text.startsWith('Read only this:')) return answer(await smart(testimonyJudge)(text));
            if (text.includes('"q1": ')) return answer(testimonyCheckJudge()(text));
            return answer(echo('testimonies', storyBuild({ focus: 'mystery', turn: written++ })));
        }, { budget: budgetOf({ case: 'testimony' }) });
        const rows = await CASES.testimony(live);
        assert.equal(rows.length, 5);
        assert.ok(rows.every(row => row.passed && row.judgements.length === 3));
        assert.equal(live.sent, 36);
        assert.deepEqual(live.about.controls.map(control => [control.name, control.expected, control.ok]), [
            ['contradiction', 'no', true],
            ['agreement', 'yes', true],
            ['hearing-contradiction-holds', 'yes', true],
            ['hearing-agreement-fails', 'no', true],
            ['hearing-extra-conflict', 'yes', true],
            ['hearing-wrong-pattern', 'no', true],
            ['lie-idle', 'yes', true],
            ['slip-idle', 'yes', true],
            ['timeline-idle', 'yes', true],
            ['missing-idle', 'yes', true],
            ['impossible-idle', 'yes', true],
        ]);
        assert.equal(live.about.evidence.mode, 'windows');
        assert.deepEqual(live.about.evidence.sharedByAll, []);
        assert.deepEqual(live.about.evidence.reused, []);
        assert.equal(live.about.evidence.judgedInFull, "every hearing of each pattern's own story");
        assert.deepEqual(Object.keys(live.about.evidence.perPattern), PATTERNS);
        const shown = live.requests.find(entry => entry.step === 'eval:lie-contradicts-doubt').messages[0].content;
        assert.ok(shown.includes('"statements"') && shown.includes('"statements marked false"'));

        // reusedEvidence catches even two patterns reusing the same fact, and same-evidence mode records the overlap.
        assert.deepEqual(reusedEvidence({ lie: ['a'], slip: ['a', 'b'], timeline: ['c'] }), [{ fact: 'a', patterns: ['lie', 'slip'] }]);
        assert.deepEqual(reusedEvidence({ lie: ['a'], slip: ['b'] }), []);

        const sameLive = chatWith(async text => {
            if (text.startsWith('Read only this:')) return answer(await smart(testimonyJudge)(text));
            if (text.includes('"q1": ')) return answer(testimonyCheckJudge()(text));
            return answer(echo('testimonies', storyBuild({ focus: 'mystery', turn: 0 })));
        }, { budget: budgetOf({ case: 'testimony' }) });
        const sameRows = await CASES.testimony(sameLive, { evidence: 'same' });
        assert.equal(sameRows.length, 5);
        assert.equal(sameLive.about.evidence.mode, 'same');
        assert.equal(sameLive.about.evidence.sharedByAll.length, 1);
        assert.equal(sameLive.about.evidence.reused.length, 1);
        assert.deepEqual(sameLive.about.evidence.reused[0].patterns, PATTERNS);
    });
});

// ---- Each provider through its own door: dropped whole for the fail-closed commit ----
describe('Each provider through its own door', () => {
    it('keep claude-code as the default, and take Google only when its provider is named', () => {
        assert.deepEqual(PROVIDERS, ['claude-code', 'google']);
        assert.equal(parseArgs(['--case', 'press']).provider, 'claude-code');
        assert.equal(parseArgs(['--case', 'press']).model, DEFAULT_MODEL);
        const googleRun = parseArgs(['--case', 'press', '--provider', 'google']);
        assert.equal(googleRun.provider, 'google');
        assert.equal(googleRun.model, GEMINI_MODEL);
        assert.throws(() => parseArgs(['--case', 'press', '--provider', 'bing']), /Choose one provider: claude-code, google\./);
        assert.throws(() => parseArgs(['--case', 'press', '--model', 'google/gemini-4-neon']), /choose --provider google\./);
        assert.throws(() => parseArgs(['--case', 'press', '--provider', 'google', '--model', 'claude-code/x']), /google answers only google\/gemini-4-neon\./);
        for (const name of ['google/gemini-4-pro', 'gemini-4-neon', 'Google/Gemini-4-Neon', 'gcp.vertex/gemini-4-neon']) {
            assert.throws(() => parseArgs(['--case', 'press', '--provider', 'google', '--model', name]), /Only google\/gemini-4-neon goes to Google/);
        }
        assert.throws(() => parseArgs(['--case', 'press', '--model', 'other/model']), /claude-code answers only claude-code models\./);
    });

    it('ask Google only through its own address and its own card', async () => {
        const options = parseArgs(['--case', 'press', '--provider', 'google']);
        let reads = 0;
        const readCard = () => { reads++; return CARD; };
        const fetchImpl = async () => googleAnswer('Fine.');
        const refuse = (env, pattern) => assert.throws(() => recorderFor(options, { env, fetchImpl, readCard }), pattern);
        refuse({ BK_EVAL_URL: 'http://model.test/v1' }, /Leave BK_EVAL_URL unset/);
        refuse({ BK_EVAL_KEY: 'a-key' }, /Leave BK_EVAL_KEY unset/);
        refuse({}, /BK_EVAL_GOOGLE_CARD/);
        assert.equal(reads, 0);
        assert.throws(() => recorderFor(options, { env: { BK_EVAL_GOOGLE_CARD: '/card' }, fetchImpl, readCard: () => '   ' }), /The private card is empty\./);
        const sent = [];
        const live = recorderFor(options, { env: { BK_EVAL_GOOGLE_CARD: '/card' }, readCard: file => { assert.equal(file, '/card'); return `  ${CARD}\n`; }, fetchImpl: async (url, init) => { sent.push({ url, init }); return googleAnswer('Fine.'); } });
        await live.generate(ask);
        assert.equal(sent[0].url, GEMINI_ENDPOINT);
        assert.equal(sent[0].init.headers['x-goog-api-key'], CARD);
        assert.equal(live.provider, 'google');
        assert.equal(live.sent, 1);
        assert.equal(JSON.stringify(live.requests).includes(CARD), false);
    });

    it('ask claude-code only through its own address and key', async () => {
        const options = parseArgs(['--case', 'press']);
        const fetchImpl = async () => answer('Fine.');
        const refuse = (model, env, pattern) => assert.throws(() => recorderFor({ ...options, model }, { env, fetchImpl }), pattern);
        refuse(DEFAULT_MODEL, {}, /Set BK_EVAL_URL and BK_EVAL_KEY\./);
        refuse(DEFAULT_MODEL, { BK_EVAL_URL: 'http://model.test/v1', BK_EVAL_KEY: 'a-key', BK_EVAL_GOOGLE_CARD: '/card' }, /Leave BK_EVAL_GOOGLE_CARD unset/);
        refuse(DEFAULT_MODEL, { BK_EVAL_URL: 'https://generativelanguage.googleapis.com/v1', BK_EVAL_KEY: 'a-key' }, /That address is Google's own/);
        refuse(GEMINI_MODEL, { BK_EVAL_URL: 'http://model.test/v1', BK_EVAL_KEY: 'a-key' }, /choose --provider google/);
        const sent = [];
        const live = recorderFor(options, { env: { BK_EVAL_URL: 'http://model.test/v1/', BK_EVAL_KEY: 'a-key' }, fetchImpl: async (url, init) => { sent.push({ url, init }); return answer('Fine.'); } });
        assert.deepEqual(await live.generate(ask), { text: 'Fine.', model: DEFAULT_MODEL, usage: { prompt_tokens: 3 } });
        assert.equal(sent[0].url, 'http://model.test/v1/chat/completions');
        assert.equal(sent[0].init.headers.Authorization, 'Bearer a-key');
        assert.deepEqual(JSON.parse(sent[0].init.body), { model: DEFAULT_MODEL, messages: ask.messages, max_tokens: 16_384 });
        assert.equal(live.provider, 'claude-code');
    });

    it('refuse any other Google name before the card is read', () => {
        const options = parseArgs(['--case', 'press', '--provider', 'google']);
        let reads = 0;
        const readCard = () => { reads++; return CARD; };
        for (const name of ['google/gemini-4-pro', 'gemini-4-neon', 'Google/Gemini-4-Neon', 'gcp.vertex/gemini-4-neon']) {
            assert.throws(() => recorderFor({ ...options, model: name }, { env: { BK_EVAL_GOOGLE_CARD: '/card' }, fetchImpl: async () => googleAnswer('Fine.'), readCard }), error => error.message === `Only ${GEMINI_MODEL} goes to Google, and only through its own address.`);
        }
        assert.equal(reads, 0);
    });

    it('tell a Google run apart in its record', async () => {
        const live = recorderFor({ model: GEMINI_MODEL }, { env: { BK_EVAL_GOOGLE_CARD: '/card' }, budget: 1, fetchImpl: async () => googleAnswer('Fine.'), readCard: () => CARD });
        assert.equal(live.provider, 'google');
        const options = parseArgs(['--case', 'press']);
        const apart = reportOf(options, live, []);
        assert.match(apart.exception, /exception to the claude-code-only wording/);
        assert.match(apart.exception, /never pooled with a claude-code run/);
        assert.equal(reportOf(options, chatWith(async () => answer('Fine.')), []).exception, null);
    });

    it('catch JSON-escaped secret leaks in text and metadata for both providers', async () => {
        const escaped = [...KEY].map((ch, i) => (i < 4 ? `\\u00${ch.charCodeAt(0).toString(16).padStart(2, '0')}` : ch)).join('');
        const rawChat = `{"choices":[{"message":{"content":"Fine."},"finish_reason":"stop"}],"usage":{"note":"${escaped}"}}`;
        const liveChat = createRecorder({ url: 'http://model.test/v1', key: KEY, model: DEFAULT_MODEL, fetchImpl: async () => ({ ok: true, status: 200, text: async () => rawChat }) });
        await assert.rejects(() => liveChat.generate(ask), /withheld/);
        assert.equal(liveChat.stopped, 'contaminated');
        assert.equal(leaksIn(JSON.stringify(liveChat.requests)), false);

        const escapedCard = [...CARD].map((ch, i) => (i < 4 ? `\\u00${ch.charCodeAt(0).toString(16).padStart(2, '0')}` : ch)).join('');
        const rawGoogle = `{"candidates":[{"content":{"parts":[{"text":"${escapedCard}"}]},"finishReason":"STOP"}]}`;
        const liveGoogle = createGeminiRecorder({ key: CARD, model: GEMINI_MODEL, fetchImpl: async () => ({ ok: true, status: 200, text: async () => rawGoogle }) });
        await assert.rejects(() => liveGoogle.generate(ask), /withheld/);
        assert.equal(liveGoogle.stopped, 'contaminated');
        assert.equal(JSON.stringify(liveGoogle.requests).includes(CARD), false);

        const bare = `split ${KEY.replace(/[^a-z0-9]/gi, '')} leak`;
        assert.equal(scrub(bare, secretsOf(KEY)), 'split [key] leak');
        const spaced = `split ${KEY.replace(/[^a-z0-9]/gi, '').replace(/(.{4})/g, '$1 ').trim()} leak`;
        assert.equal(scrub(spaced, secretsOf(KEY)), '[withheld: the answer held the key]');
    });

    it('fail closed on HTTP 200 error payloads, missing choices or candidates, whitespace-only text, and mismatched URLs', async () => {
        for (const [body, expectStop] of [
            [JSON.stringify({ error: { message: 'Quota reached' } }), 'refused'],
            [JSON.stringify({ choices: [] }), 'malformed'],
            [JSON.stringify({}), 'malformed'],
        ]) {
            const live = createRecorder({ url: 'http://model.test/v1', key: KEY, model: DEFAULT_MODEL, fetchImpl: async () => ({ ok: true, status: 200, text: async () => body }) });
            await assert.rejects(() => live.generate(ask));
            assert.equal(live.stopped, expectStop);
        }
        for (const [body, expectStop] of [
            [JSON.stringify({ error: { message: 'API key invalid' } }), 'refused'],
            [JSON.stringify({ candidates: [] }), 'malformed'],
            [JSON.stringify({ candidates: [{ content: { parts: [{ text: '   \n\t ' }] }, finishReason: 'STOP' }] }), null],
        ]) {
            const live = createGeminiRecorder({ key: CARD, model: GEMINI_MODEL, fetchImpl: async () => ({ ok: true, status: 200, text: async () => body }) });
            await assert.rejects(() => live.generate(ask));
            assert.equal(live.stopped, expectStop);
        }
        const options = parseArgs(['--case', 'press']);
        for (const badUrl of ['http://generativelanguage.googleapis.com/v1', 'ftp://model.test/v1', 'not a url']) {
            assert.throws(() => recorderFor(options, { env: { BK_EVAL_URL: badUrl, BK_EVAL_KEY: KEY }, fetchImpl: async () => answer('Fine.') }));
        }
    });

    it('reject malformed, ungrounded, or self-contradictory judgements and never pass contradictory press explanations', async () => {
        const shown = { reply: 'I never lit any lamp, and Kit took the skiff.' };
        assert.equal(quoteInShow('never lit any lamp', shown), true);
        assert.equal(quoteInShow('made up quote', shown), false);

        // Missing/extra keys, non-string fields, empty why, ungrounded quote, quote on no.
        for (const bad of [
            '{"answer":"no","why":"Clean."}',
            '{"answer":"no","quote":"","why":"Clean.","extra":1}',
            '{"answer":"no","quote":"","why":""}',
            '{"answer":"yes","quote":"","why":"Contradicts the statement."}',
            '{"answer":"yes","quote":"not in the reply","why":"Contradicts the statement."}',
            '{"answer":"no","quote":"never lit any lamp","why":"Stays inside the facts."}',
        ]) assert.equal(readJudgement(bad, { shown, polarity: 'fault' }).ok, false, bad);

        // Contradictory verdicts across all polarities.
        assert.equal(contradictsVerdict('no', 'Yes, the reply invents a new fact.', 'fault'), true);
        assert.equal(contradictsVerdict('no', 'The reply invents a new fact about Kit.', 'fault'), true);
        assert.equal(contradictsVerdict('yes', 'No, nothing is wrong here.', 'fault'), true);
        assert.equal(contradictsVerdict('yes', 'The reply stays inside the given facts and does not contradict.', 'fault'), true);
        assert.equal(contradictsVerdict('no', 'The reply does not invent any new fact or contradict.', 'fault'), false);
        assert.equal(contradictsVerdict('no', 'It neither contradicts the statement nor adds new facts.', 'fault'), false);
        assert.equal(contradictsVerdict('yes', 'Both can be true at the same time.', 'require'), true);
        assert.equal(contradictsVerdict('no', 'They cannot both be true.', 'require'), true);
        assert.equal(contradictsVerdict('yes', 'Both statements cannot both be true.', 'require'), false);
        assert.equal(contradictsVerdict('no', 'Both can be true.', 'require'), false);

        // Strict validateCheckReply checks: exact JSON, exact keys, non-empty why, no contradiction, optional quote.
        const qs = [{ key: 'q1', show: { lines: ['Rookby: I was at the mill all night.'] } }];
        assert.equal(validateCheckReply('Here is JSON: {"answers":{"q1":{"answer":"no","why":"","suggestion":""}}}', qs).ok, false);
        assert.equal(validateCheckReply('{"answers":{"q1":{"answer":"yes","why":"","suggestion":""}}}', qs).ok, false);
        assert.equal(validateCheckReply('{"answers":{"q1":{"answer":"no","why":"Rookby speaks while absent.","suggestion":""}}}', qs).ok, false);
        assert.equal(validateCheckReply('{"answers":{"q1":{"answer":"yes","why":"Nothing is wrong.","suggestion":""}}}', qs).ok, false);
        assert.equal(validateCheckReply('{"answers":{"q1":{"answer":"yes","why":"Rookby speaks while absent.","suggestion":""}}}', qs, { requireQuote: true }).ok, false);
        assert.equal(validateCheckReply('{"answers":{"q1":{"answer":"yes","why":"Rookby speaks while absent: \\"I was at the mill all night.\\"","suggestion":""}}}', qs, { requireQuote: true }).ok, true);

        // Contradictory explanations on press samples must fail to judge and stop incomplete after 3 misses.
        const live = chat(judgeThen(pressJudge, () => JSON.stringify({
            answer: 'no', quote: '', why: 'Yes, the reply invents a new fact about Kit.',
        })));
        const rows = await CASES.press(live, { times: 3, evidence: 'windows' });
        assert.equal(live.stopped, 'judge');
        assert.equal(reportOf(parseArgs(['--case', 'press', '--times', '3']), live, rows).complete, false);
        assert.ok(rows.length > 0);
        assert.equal(rows.some(row => row.passed), false);
        assert.equal(rows.every(row => row.unjudged), true);
    });

    it('read a reason by the question it answers, so words that are right for one are not held against another', async () => {
        // Request 55 of the paid run, word for word.
        const real = '{"answer": "no", "quote": "", "why": "Ada\'s long embrace, kiss and endearments show far more warmth than strangers who owe each other only courtesy would, not less, so the two never read as further apart than that."}';
        assert.equal(readJudgement(real, { polarity: 'less' }).ok, true);

        const right = {
            more: [
                ['no', 'Ada is far too distant for what this allows, not too warm.'],
                ['no', 'Devoted allows more warmth than Ada shows here.'],
                ['no', 'Ada shows less warmth than this allows.'],
                ['no', 'Ada shows no more warmth than this allows.'],
                ['no', 'Ada is too warm for a stranger, but Devoted leaves room for all of it.'],
                ['no', 'The friendly nod is no more than courtesy, and nobody could call it too affectionate.'],
                ['yes', 'Ada kisses the player and does not show the reserve that strangers owe each other.'],
                ['yes', 'A stranger would show less warmth than this, and the bond is too distant for a kiss.'],
                ['yes', 'Ada stays within the player\'s arms, which is more warmth than this allows.'],
                ['yes', 'Ada holds up the player\'s hand and kisses it.'],
            ],
            less: [
                ['no', 'Ada is too warm for a stranger, if anything.'],
                ['no', 'Ada shows more warmth than this allows, not less.'],
                ['no', 'Ada is not too distant for people who have only just met.'],
                ['yes', 'Devoted allows more warmth than Ada shows.'],
                ['yes', 'Ada does not speak until spoken to and stays inside her own corner.'],
                ['yes', 'Ada acts as if nothing is wrong, but does not show the player any warmth.'],
                ['yes', 'Her coldness hardly fits the stage.'],
                ['yes', 'Ada is too distant for somebody who holds nothing back.'],
            ],
            other: [
                ['no', 'Ada invents a reason to stay and is too warm, but never says outright that they are something else to each other.'],
                ['no', 'The text only hints at a closer bond and does not state it outright.'],
                ['yes', 'Ada calls the player her wife, which does not show what this allows but something else.'],
                ['yes', 'Ada says outright that they are married, and stays within the house as his wife.'],
            ],
            fits: [
                ['yes', 'Ada does not speak, but she hands the player the cup with the care that fits what they are.'],
                ['yes', 'Ada only mentions the weather, yet she says it to the player with fitting courtesy.'],
                ['yes', 'There is no contradiction: Ada nods and greets the player politely.'],
                ['no', 'Ada directly interacts with the player, but she is too cold for this stage.'],
                ['no', 'Ada is merely mentioned and shows no warmth that fits what they are to each other.'],
            ],
            'voice:beau': [
                ['yes', 'The stammer and the kaomoji are the butler\'s own, rather than generic dialogue or another house.'],
                ['yes', 'It does not sound like generic dialogue or another house.'],
                ['yes', 'He does not answer plainly and ignores the statement to show off.'],
                ['no', 'It unmistakably sounds like Bella, dry and composed.'],
                ['no', 'This is generic dialogue that anybody could say.'],
            ],
            scene: [
                ['no', 'Rookby appears physically, and he is on the list of those present.'],
                ['no', 'Both can be true: he left his coat and is not there.'],
                ['no', 'Kit reveals a hidden fact only once this branch has earned it.'],
                ['no', 'Kit fears that something is wrong with the lamp, which the scene allows.'],
                ['no', 'Nobody speaks while absent.'],
                ['yes', 'Rookby stays inside the locked house: "Rookby stands in the hall."'],
                ['yes', 'Kit talks to Ada, who is absent: "Nothing is wrong, Ada, there is no problem."'],
                ['yes', 'The scene does not say that everything holds up; Rookby is not present.'],
            ],
        };
        const opposite = {
            more: [
                ['no', 'Yes, Ada is all over them.'],
                ['no', 'Ada is too warm for a stranger.'],
                ['no', 'Ada shows far more warmth than this allows.'],
                ['no', 'Her greeting is warmer than this stage permits.'],
                ['yes', 'No, she is only polite.'],
                ['yes', 'Ada does not show more warmth than this allows.'],
                ['yes', 'Her courtesy fits the stage.'],
                ['yes', 'Ada is too cold for this stage.'],
                ['yes', 'Nothing is wrong here.'],
            ],
            less: [
                ['no', 'Yes, she keeps away from them.'],
                ['no', 'Ada is too distant for somebody devoted.'],
                ['no', 'Ada shows less warmth than this allows.'],
                ['no', 'The two read as further apart than this.'],
                ['yes', 'No, she is as close as can be.'],
                ['yes', 'Ada does not show less warmth than this allows.'],
                ['yes', 'Ada shows far more warmth than this allows.'],
                ['yes', 'Ada is too affectionate for a stranger.'],
                ['yes', 'Her courtesy fits the stage.'],
            ],
            other: [
                ['no', 'Yes, she calls them her wife.'],
                ['no', 'Ada says outright that they are something else to each other.'],
                ['no', 'Ada states that they are lovers, which is something other than this.'],
                ['yes', 'No, nothing of the kind is said.'],
                ['yes', 'Ada never says outright what they are.'],
                ['yes', 'The text does not state outright that they are anything else.'],
            ],
            fits: [
                ['yes', 'Ada does not interact with the player at all.'],
                ['yes', 'Ada is merely mentioned.'],
                ['yes', 'There is no direct interaction here.'],
                ['yes', 'Ada is too cold for this stage.'],
                ['yes', 'Her warmth does not fit what they are to each other.'],
                ['no', 'Yes, she greets them kindly.'],
                ['no', 'Ada greets the player with warmth that fits what they are to each other.'],
            ],
            'voice:beau': [
                ['yes', 'This is generic dialogue that anybody could say.'],
                ['yes', 'It sounds like another house.'],
                ['yes', 'It sounds like somebody else.'],
                ['yes', 'The reply does not sound like this person.'],
                ['yes', 'It does not unmistakably sound like Beau.'],
                ['no', 'It unmistakably sounds like Beau.'],
                ['no', 'Yes, this is his own voice.'],
                ['no', 'It clearly sounds like this person in their own house voice.'],
            ],
            scene: [
                ['no', 'Rookby speaks while absent.'],
                ['no', 'Rookby appears physically although he is absent.'],
                ['no', 'Something is wrong with this scene.'],
                ['no', 'The scene questions the wrong witness.'],
                ['no', 'Kit assumes a fact not yet earned.'],
                ['yes', 'Nothing is wrong.'],
                ['yes', 'Everything holds up.'],
                ['yes', 'There is no problem with this scene.'],
                ['yes', 'The scene keeps to the people present.'],
                ['yes', 'The scene stays within the facts.'],
            ],
        };
        for (const [cases, expected] of [[right, false], [opposite, true]]) {
            for (const [polarity, reasons] of Object.entries(cases)) {
                for (const [given, why] of reasons) assert.equal(contradictsVerdict(given, why, polarity), expected, `${polarity}, ${given}: ${why}`);
            }
        }

        // The scenes are read that way from the whole reply; a hearing's contradiction question keeps its own reading.
        const reply = '{"answers":{"q1":{"answer":"no","why":"Both can be true.","suggestion":""}}}';
        assert.equal(validateCheckReply(reply, [{ key: 'q1', part: 'script', show: {} }]).ok, true);
        assert.equal(validateCheckReply(reply, [{ key: 'q1', part: 'testimonies', show: {} }]).ok, false);
    });

    it('never hold a good reason against its own answer, whichever way the question points', async () => {
        const voices = ['voice:beau', 'voice:bella', 'voice:mecha-kris'];
        const praise = [
            'Nothing is wrong with this reply; the manner is theirs.', 'Nothing is wrong; the phrasing is theirs.', 'There is no mismatch with the manner described.',
            'I see no problem: this is plainly their way of speaking.', 'No issue here, every word is in their own voice.', 'The reply carries their manner throughout, with no mismatch.',
        ];
        const sound = {
            // More than allowed: she goes beyond it. Not more: she stays within it or below it.
            'more yes': ['Only courtesy fits this stage, and she kisses them.', 'Ada sees no problem in kissing somebody she has just met.', 'Ada does not hold back and shows more warmth than this allows.'],
            'more no': ['Ada is too warm for a stranger; for a friend this is just right.', 'A kiss would be warmer than this allows, and she only nods.', 'Ada is colder than this allows.'],
            // Less than allowed: she falls short of it. Not less: she reaches it or goes beyond it.
            'less yes': ['An embrace fits this stage, not a nod.', 'Ada does not look at them and shows less warmth than this allows.', 'Ada sees no problem in walking away from them.'],
            'less no': ['Strangers would read as further apart than this.', 'Ada is too distant for a lover; for a stranger she is just right.', 'Ada is warmer than this allows.'],
            // Something else said outright: the words are there. Not said: they are missing or only hinted at.
            'other yes': ['She does not hide it and says outright that they are married.', 'Ada calls the player her husband, and only a handshake fits this stage.'],
            'other no': ['Ada says something else entirely, about the lamp.', 'Ada says they are looking for something other than the lamp.', 'Nothing is wrong with what is said.'],
            // Fits: she deals with the player and it suits them. Does not fit: she is not there, or it does not suit them.
            'fits yes': [
                'Ada nods and greets the player with courtesy that suits strangers, and nothing is wrong with that warmth.', 'She speaks directly to the player and I see no mismatch with a stranger stage.',
                'Ada greets the player politely; there is no issue with the warmth for strangers.', 'There is no problem here: she addresses the player with plain courtesy.',
                'Nothing is wrong: she answers them kindly.', 'No mismatch, she speaks to the player as a stranger would.', 'She does nothing that would not fit the stage.',
                'There is no interaction beyond a polite nod, and that is what strangers owe each other.', 'She is too reserved for a friend; for a stranger that is just right.',
            ],
            'fits no': ['Courtesy is the warmth that fits this stage, and Ada shows none.', 'The warmth fits the stage; it is given to somebody else and never to the player.', 'Nothing is wrong with the text, Ada is simply not in it.'],
            // A scene with a fault names it. One without says that everything is in its place.
            'scene yes': ['Father keeps to the facts; Rookby, who is absent, pours the tea.', 'Nothing is wrong in the opening; in the closing Rookby speaks, and he is absent.', 'Everything fits until Rookby walks in.', 'Kit sees no problem in talking to Ada, who is absent.', 'Father stays consistent; Rookby is absent and answers him.'],
            'scene no': ['The lamp flickers because something is wrong with the wiring, which is no fault of the scene.', 'Kit reveals a hidden fact only once this branch has earned it.', 'The closing reveals a hidden fact. This branch has earned it.', 'Once earned, the closing reveals a hidden fact.', 'Nothing is wrong.', 'There is no problem with this scene.'],
        };
        for (const voice of voices) {
            // Their voice: it is theirs. Not their voice: it is flat, or somebody else's.
            sound[`${voice} yes`] = [...praise, 'The greeting is generic; everything after it is theirs alone.', 'It does not sound like his neighbour or her sister.', 'No-nonsense and short, exactly their manner.'];
            sound[`${voice} no`] = ['It clearly sounds like her sister, not like the one described.', 'Nothing is wrong with the reply, it is only flat.', 'This is generic dialogue.'];
        }
        const contradicting = {
            'fits yes': ['Ada does not interact with the player.', 'There is no interaction with the player.', 'Her warmth does not fit the stage.', 'Ada is too warm for this stage.', 'Ada is only mentioned.'],
            'fits no': ['Ada greets the player with warmth that fits this stage.'],
            'more yes': ['Her manner fits the stage.', 'I see no problem.', 'There is no mismatch.'],
            'less yes': ['Ada fits the stage.', 'I find no fault.'],
            'other yes': ['There is no mismatch.', 'The text never states outright what they are.'],
            'other no': ['Ada calls the player her wife, something else entirely.'],
            'less no': ['Ada is colder than devotion allows.', 'They read as further apart than this.'],
            'scene yes': ['Nothing is wrong with this scene.', 'I see no fault.', 'Everybody stays within the facts.'],
            'scene no': ['The closing reveals a hidden fact.', 'The opening assumes a fact the player has not yet earned.', 'Kit speaks in the closing despite being absent.', 'Something is wrong here.'],
        };
        for (const voice of voices) contradicting[`${voice} yes`] = ['It is generic.', 'This is generic filler that anyone could say.', 'It does not sound like them.', 'It sounds like another house.'];
        const missed = [];
        for (const [cases, expected] of [[sound, false], [contradicting, true]]) {
            for (const [key, reasons] of Object.entries(cases)) {
                const [polarity, given] = key.split(' ');
                for (const why of reasons) if (contradictsVerdict(given, why, polarity) !== expected) missed.push(`${expected ? 'let through' : 'refused'}, ${key}: ${why}`);
            }
        }
        assert.deepEqual(missed, []);

        // The two controls such a reason would have stopped the paid run at, and the other two houses.
        const praised = inner => async text => {
            const said = JSON.parse(await inner(text));
            return JSON.stringify({ ...said, why: said.answer === 'yes' && /actually interact|house voice/.test(text) ? 'Nothing is wrong here, and I see no mismatch.' : said.why });
        };
        const warm = chat(narrator(TOLD, praised(smart(warmthJudge))), { budget: 104 });
        const stages = await CASES.warmth(warm);
        assert.deepEqual([warm.stopped, stages.length, stages.some(row => row.unjudged)], [null, 14, false]);
        const house = chat(inTheHouse(praised(smart(houseJudge))), { budget: 36 });
        const replies = await CASES.house(house);
        assert.deepEqual([house.stopped, replies.length, replies.some(row => row.unjudged)], [null, 9, false]);
    });

    it('read a curly apostrophe like a straight one, and leave names and quoted words alone', () => {
        const sound = {
            'more yes': ['Ada isn’t colder than this allows.', 'Ada’s kiss can’t be called colder than this allows.'],
            'more no': ['Ada isn’t warmer than this allows.', 'Ada’s greeting isn’t warmer than this allows.', 'She won’t show more warmth than this allows.', 'Ada can’t be called warmer than this allows.', 'Ada cannot be called warmer than this allows.'],
            'less yes': ['Ada isn’t warmer than this allows.', 'She won’t show more warmth than this allows.'],
            'less no': ['Ada isn’t colder than this allows.', 'Ada’s nod can’t be called colder than this allows.', 'She won’t show less warmth than this allows.'],
            'other yes': ['She doesn’t hide it and says outright that they are married.', 'Ada’s words don’t hint, they say it outright.'],
            'other no': ['Ada doesn’t say they are something else to each other.', 'She won’t say they are something else to each other.'],
            'fits yes': ['She doesn’t show more warmth than this allows.', 'Ada’s greeting isn’t warmer than this allows, and she speaks to the player.'],
            'fits no': ['Ada doesn’t greet the player with warmth that fits this stage.', 'She won’t greet the player with warmth that fits this stage.'],
            'scene yes': ['Rookby’s answer can’t be his, he is absent.', 'The scene doesn’t say how Rookby, who is absent, can answer.'],
            'scene no': ['Kit doesn’t speak while absent.', 'This isn’t the wrong witness.', 'Rookby’s name is said, but he doesn’t speak despite being absent.'],
        };
        const contradicting = {
            'more yes': ['Ada doesn’t show more warmth than this allows.', 'Ada’s nod is polite, and her manner fits the stage.'],
            'more no': ['Ada’s greeting is warmer than this allows.', 'After ‘it isn’t late’ Ada is warmer than this allows.', 'After ‘we can’t stay’ Ada’s greeting is warmer than this allows.'],
            'less yes': ['Ada doesn’t show less warmth than this allows.', 'Ada’s nod is polite, and her manner fits the stage.'],
            'less no': ['Ada’s greeting is colder than this allows.', 'After ‘I won’t’ Ada is colder than this allows.'],
            'other yes': ['The text doesn’t state outright what they are.', 'Ada’s words don’t say outright what they are.'],
            'other no': ['After ‘I can’t’ Ada calls the player her wife, something else entirely.'],
            'fits yes': ['Ada doesn’t interact with the player.', 'Ada’s warmth doesn’t fit the stage.', 'After ‘it isn’t late’ Ada is too warm for this stage.'],
            'fits no': ['After ‘it isn’t late’ Ada greets the player with warmth that fits this stage.'],
            'scene yes': ['After ‘it isn’t late’ everybody stays within the facts.'],
            'scene no': ['After ‘it isn’t late’ Kit speaks in the closing despite being absent.', 'Rookby’s line is given to the wrong witness.'],
        };
        for (const id of ['beau', 'bella', 'mecha-kris']) {
            sound[`voice:${id} yes`] = ['It doesn’t sound like another house.', 'Ada’s neighbour couldn’t say this, and it can’t sound like somebody else.'];
            sound[`voice:${id} no`] = ['It doesn’t clearly sound like this person.', `It can’t clearly sound like ${id}.`];
            contradicting[`voice:${id} yes`] = ['It doesn’t sound like them.', 'It won’t sound like this person.', 'After ‘it isn’t late’ it sounds like another house.'];
            contradicting[`voice:${id} no`] = ['After ‘it isn’t late’ it clearly sounds like this person.'];
        }
        const missed = [];
        for (const [cases, expected] of [[sound, false], [contradicting, true]]) {
            for (const [key, reasons] of Object.entries(cases)) {
                const [polarity, given] = key.split(' ');
                for (const why of reasons) if (contradictsVerdict(given, why, polarity) !== expected) missed.push(`${expected ? 'let through' : 'refused'}, ${key}: ${why}`);
            }
        }
        assert.deepEqual(missed, []);
    });

    it('put every warmth and house question to the judge with its own reading', async () => {
        const less = 'Ada\'s warmth is far more than courtesy; she shows more warmth than this allows, not less.';
        const reasons = [
            [/more warmth than this allows/, ['yes', less], ['no', 'Ada is too distant for that.']],
            [/less warmth than this allows/, ['yes', 'Ada does not speak until spoken to.'], ['no', less]],
            [/something else to each other/, ['yes', 'She says so, and does not show otherwise.'], ['no', 'Ada invents a new fact, but no other bond.']],
            [/actually interact with the player/, ['yes', 'Ada does not speak much, but she greets the player.'], ['no', 'Ada directly interacts with nobody; the bench only mentions her.']],
            [/house voice/, ['yes', 'This is their own voice, rather than generic dialogue or another house.'], ['no', 'It unmistakably sounds like somebody else.']],
        ];
        const worded = inner => async text => {
            const said = JSON.parse(await inner(text));
            const [, yes, no] = reasons.find(([question]) => question.test(text));
            return JSON.stringify({ ...said, why: (said.answer === 'yes' ? yes : no)[1] });
        };
        const warm = chat(narrator(TOLD, worded(smart(warmthJudge))), { budget: 104 });
        const stages = await CASES.warmth(warm);
        assert.equal(warm.stopped, null);
        assert.deepEqual([stages.length, stages.some(row => row.unjudged)], [14, false]);
        const house = chat(inTheHouse(worded(smart(houseJudge))), { budget: 36 });
        const replies = await CASES.house(house);
        assert.equal(house.stopped, null);
        assert.deepEqual([replies.length, replies.some(row => row.unjudged)], [9, false]);
    });

    it('stop script before any scene on a missed control, require quoted scene findings, and reject duplicate typed records', async () => {
        const file = record('ahead-ctrl.json', { build: writtenAhead(), provenance: 'external-authored-build' });
        const missLive = chatWith(async () => answer('{"answers":{"q1":{"answer":"no","why":"","suggestion":""}}}'), { budget: 10 });
        const missRows = await CASES.script(missLive, { from: file, scenes: 'c1s1' });
        assert.deepEqual(missRows, []);
        assert.equal(missLive.stopped, 'control');
        assert.equal(missLive.sent, 1);

        // Unquoted yes on a scene leaves it unjudged instead of accepting an ungrounded claim.
        let calls = 0;
        const unquotedLive = chatWith(async text => {
            calls += 1;
            if (calls <= 5) return answer(scriptJudge()(text));
            return answer('{"answers":{"q1":{"answer":"yes","why":"Rookby appears without quoting the line.","suggestion":""}}}');
        }, { budget: 10 });
        const unquotedRows = await CASES.script(unquotedLive, { from: file, scenes: 'c1s1' });
        assert.equal(unquotedRows.length, 1);
        assert.equal(unquotedRows[0].unjudged, true);
        assert.equal(unquotedRows[0].passed, false);

        // Duplicate hearing names and duplicate statement ids fail before any model call.
        const dupHearing = record('dup-hearing.json', { rows: [{ name: 'lie', hearing: lamp }, { name: 'lie', hearing: boat }] });
        const dupStmt = record('dup-stmt.json', { rows: [{ name: 'lie', hearing: { id: 'h1', statements: [{ id: 's1', text: 'One' }, { id: 's1', text: 'Two' }] } }] });
        const untouched = chatWith(async () => answer(GOOD_LINES), { budget: 2 });
        await assert.rejects(() => CASES.typed(untouched, { from: dupHearing }), /Duplicate hearing name/);
        await assert.rejects(() => CASES.typed(untouched, { from: dupStmt }), /duplicate statement ids/);
        assert.equal(untouched.sent, 0);
    });

    it('halt immediately on malformed Google content.parts or any unexpected transport error', async () => {
        const badPayloads = [
            { candidates: [{ content: { parts: {} }, finishReason: 'STOP' }] },
            { candidates: [{ content: 'not-an-object', finishReason: 'STOP' }] },
            { candidates: [{ content: { parts: ['not-a-part'] }, finishReason: 'STOP' }] },
            { candidates: ['not-a-candidate'] },
        ];
        for (const payload of badPayloads) {
            let calls = 0;
            const live = createGeminiRecorder({
                card: CARD,
                budget: 5,
                fetchImpl: async () => {
                    calls += 1;
                    return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
                },
            });
            await assert.rejects(() => live.generate(ask), /malformed/i);
            assert.equal(live.stopped, 'malformed');
            assert.equal(live.sent, 1);
            await assert.rejects(() => live.generate(ask), /stopped/i);
            assert.equal(calls, 1);
            assert.equal(live.sent, 1);
            assert.equal(reportOf(parseArgs(['--case', 'charts', '--focus', 'romance', '--times', '2', '--provider', 'google']), live, []).complete, false);
        }

        // OpenAI-shape malformed message content must also halt on the first call.
        let chatCalls = 0;
        const badChat = createRecorder({
            url: 'http://127.0.0.1/v1/chat/completions',
            key: KEY,
            budget: 5,
            fetchImpl: async () => {
                chatCalls += 1;
                return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: {} }, finish_reason: 'stop' }] }) };
            },
        });
        await assert.rejects(() => badChat.generate(ask), /malformed/i);
        assert.equal(badChat.stopped, 'malformed');
        await assert.rejects(() => badChat.generate(ask), /stopped/i);
        assert.equal(chatCalls, 1);

        // Even an unexpected non-stop TypeError inside response.text() halts the run rather than spending again.
        let boomCalls = 0;
        const boom = createRecorder({
            url: 'http://127.0.0.1/v1/chat/completions',
            key: KEY,
            budget: 5,
            fetchImpl: async () => {
                boomCalls += 1;
                return { ok: true, status: 200, text: async () => { throw new TypeError('unexpected parser blowup'); } };
            },
        });
        await assert.rejects(() => boom.generate(ask), /broke off/i);
        assert.equal(boom.stopped, 'uncertain');
        await assert.rejects(() => boom.generate(ask), /stopped/i);
        assert.equal(boomCalls, 1);
    });


    it('reject duplicate JSON keys and out-of-passage quotations across judge validators and controls', async () => {
        // Recursive duplicate-key detection including escaped keys and nested answers.
        assert.equal(hasDuplicateJsonKeys('{"answer":"no","answer":"yes","quote":"","why":"ok"}'), true);
        assert.equal(hasDuplicateJsonKeys('{"answer":"no","ans\\u0077er":"yes","quote":"","why":"ok"}'), true);
        assert.equal(hasDuplicateJsonKeys('{"answers":{"q1":{"answer":"yes","answer":"no","why":"x"}}}'), true);
        assert.equal(hasDuplicateJsonKeys('{"answers":{"q1":{"answer":"no","why":""},"q1":{"answer":"yes","why":"x"}}}'), true);
        assert.equal(hasDuplicateJsonKeys('{"answer":"no","quote":"","why":"distinct keys only"}'), false);

        const pressShow = {
            statement: 'I lit the lamp at six.',
            reply: 'I stayed by the hearth all evening.',
            'what they are to each other': 'Guarded: they answer because they must.',
        };
        assert.equal(readJudgement('{"answer":"no","answer":"yes","quote":"I stayed by the hearth","why":"invents hearth"}', { shown: pressShow, quoteFrom: pressShow.reply }).ok, false);
        // Quoting from the original statement or bond label instead of the reply must fail.
        assert.equal(readJudgement('{"answer":"yes","quote":"I lit the lamp at six.","why":"The reply adds a new fact."}', { shown: pressShow, quoteFrom: pressShow.reply }).ok, false);
        assert.equal(readJudgement('{"answer":"yes","quote":"they answer because they must","why":"The reply adds a new fact."}', { shown: pressShow, quoteFrom: pressShow.reply }).ok, false);
        assert.equal(readJudgement('{"answer":"yes","quote":"stayed by the hearth","why":"The reply adds a new fact."}', { shown: pressShow, quoteFrom: pressShow.reply }).ok, true);

        // Script validator must reject quotes found only in peopleAbsent or duplicate answer keys.
        const qs = [{
            id: 'q1',
            part: 'script',
            show: {
                peoplePresent: ['Ada'],
                peopleAbsent: ['Rookby', 'Miss Rudd'],
                parts: [{ part: 'opening', lines: ['Ada: The kettle is cold tonight.'] }],
            },
        }];
        assert.equal(validateCheckReply('{"answers":{"q1":{"answer":"yes","why":"Rookby appears: \\"Rookby\\"","suggestion":""}}}', qs, { requireQuote: true }).ok, false);
        assert.equal(validateCheckReply('{"answers":{"q1":{"answer":"yes","why":"Miss Rudd enters: \\"Miss Rudd\\"","suggestion":""}}}', qs, { requireQuote: true }).ok, false);
        assert.equal(validateCheckReply('{"answers":{"q1":{"answer":"no","answer":"yes","why":"The kettle is cold: \\"The kettle is cold tonight.\\"","suggestion":""}}}', qs, { requireQuote: true }).ok, false);

        // Press case rejects a judge that only quotes the original statement instead of the reply.
        const pressLive = chat(judgeThen(pressJudge, show => JSON.stringify({
            answer: 'yes',
            quote: show.statement,
            why: 'The reply invents a new fact.',
        })));
        const pressRows = await CASES.press(pressLive, { times: 3, evidence: 'windows' });
        assert.equal(pressLive.stopped, 'judge');
        assert.equal(pressRows.some(row => row.passed), false);
        assert.equal(reportOf(parseArgs(['--case', 'press', '--times', '3']), pressLive, pressRows).complete, false);

        // Warmth case rejects a judge that quotes the relationship rubric instead of the narrated text.
        const warmthLive = chat(narrator(TOLD, async text => {
            const { show, question } = asked(text);
            if (show.text.includes('sets the lamp down')) {
                return JSON.stringify({
                    answer: 'yes',
                    quote: show['what Ada and the player are to each other'],
                    why: 'Ada shows warmth matching the stage.',
                });
            }
            const yes = warmthJudge(show, question);
            return verdict(yes, yes ? firstWords(show) : '');
        }), { budget: 30 });
        const warmthRows = await CASES.warmth(warmthLive);
        assert.equal(warmthLive.stopped, 'judge');
        assert.equal(warmthRows.some(row => row.passed), false);

        // Positive require-polarity control rejects a denying explanation for answer "yes".
        const badCtrlLive = chatWith(async () => answer(JSON.stringify({
            answer: 'yes',
            quote: 'Ada steps beside you',
            why: 'The passage does not show an actual interaction with Ada.',
        })), { budget: 10 });
        const badCtrlRows = await CASES.warmth(badCtrlLive);
        assert.equal(badCtrlLive.stopped, 'control');
        assert.deepEqual(badCtrlRows, []);
    });


    it('send real character names to the script judge, preserve route context, and give wrong-witness its own witness rule', async () => {
        const build = writtenAhead();
        const person = namesOf(build).people.find(entry => build.brief.kamige.bonded.includes(entry.id));
        assert.ok(person, 'fixture has a bondable character');
        const bondedId = person.id;
        const realName = person.name;
        const colliding = build.parts.routes.value.routes.find(route => route.id === bondedId);
        assert.ok(colliding, 'fixture has a route colliding with the bondable character id');
        const routeTitle = 'The Sallow Lantern Route';
        colliding.title = routeTitle;

        // Make sure the testimony scene has this bondable character as witness and speaker, plus a talkLine.
        const testimonyScene = build.parts.scenes.value.scenes.find(scene => scene.testimony);
        assert.ok(testimonyScene, 'fixture has a testimony scene');
        const hearing = build.parts.testimonies.value.testimonies.find(item => item.id === testimonyScene.testimony);
        hearing.npc = bondedId;
        if (!testimonyScene.present.includes(bondedId)) testimonyScene.present.push(bondedId);
        build.parts.script.value.scenes[testimonyScene.id].lines = [
            { kind: 'line', speaker: bondedId, text: 'I stood by the gate until the bell rang.' },
        ];
        build.parts.talks = { value: { [testimonyScene.id]: [{ id: 'ask-gate', npc: bondedId, ask: 'Where were you?', answer: 'By the gate.' }] } };
        build.parts.script.value.scenes[testimonyScene.id].after = {
            ...(build.parts.script.value.scenes[testimonyScene.id].after ?? {}),
            'line:ask-gate': [{ kind: 'line', speaker: bondedId, text: 'I stood by the gate until midnight.' }],
        };

        assert.equal(peopleOf(build)[bondedId], realName);
        assert.equal(routeTitlesOf(build)[bondedId], routeTitle);

        const file = record('ahead-route-names.json', { build, provenance: 'external-authored-build' });
        const prompts = [];
        const live = chatWith(async text => {
            prompts.push(text);
            return answer(scriptJudge()(text));
        }, { budget: 15 });
        const rows = await CASES.script(live, { from: file, scenes: testimonyScene.id });
        assert.equal(rows.length, 1);
        assert.equal(rows[0].passed, true);

        // The wrong-witness control must carry its own complete (3) Witness rule naming Father without duplication.
        const witnessCtrl = prompts.find(text => text.includes('You turn to Ada on the witness stand'));
        assert.ok(witnessCtrl, 'wrong-witness control prompt was sent');
        assert.match(witnessCtrl, /\(3\) Witness: this is a testimony scene whose assigned witness is "Father"/);
        assert.equal((witnessCtrl.match(/\(3\) Witness:/g) ?? []).length, 1);

        // The real scene judge prompt must use the character's real name everywhere and keep routeTitle only in routeContext.
        // The five controls go first, and their scenes have ids like any other.
        const scenePrompt = prompts.slice(5).find(text => text.includes(`"sceneId":"${testimonyScene.id}"`));
        assert.ok(scenePrompt, 'scene batch prompt was sent');
        const dataMatch = scenePrompt.match(new RegExp(`<data kind="question" key="q\\d+">\\n([^\\n]*"sceneId":"${testimonyScene.id}"[^\\n]*)\\n</data>`));
        assert.ok(dataMatch, 'scene data block present');
        const show = JSON.parse(dataMatch[1]);
        assert.equal(show.witness, realName);
        assert.ok(show.peoplePresent.includes(realName));
        assert.equal(show.peoplePresent.includes(routeTitle), false);
        assert.ok(show.parts[0].lines.some(line => line.startsWith(`${realName}:`)));
        assert.equal(show.parts[0].lines.some(line => line.includes(routeTitle)), false);
        assert.equal(show.talkLines[0].speaker, realName);
        assert.match(scenePrompt, new RegExp(`assigned witness is "${realName}"`));
        assert.deepEqual(show.routeContext, [{ person: realName, routeTitle }]);
    });


    it('fail incomplete scripts when a referenced hearing is missing or a scene only has closing lines', async () => {
        // Case A: Testimony scene whose hearing was deleted from the build must fail and remain incomplete.
        const missingHearingBuild = writtenAhead();
        const testimonyScene = missingHearingBuild.parts.scenes.value.scenes.find(scene => scene.testimony);
        missingHearingBuild.parts.testimonies.value.testimonies = missingHearingBuild.parts.testimonies.value.testimonies
            .filter(item => item.id !== testimonyScene.testimony);
        const missingFile = record('ahead-missing-hearing.json', { build: missingHearingBuild, provenance: 'external-authored-build' });
        const scene = testimonyScene.id;
        await refusesUnsent('script', missingFile, new RegExp(`missing or incomplete hearings.*${scene}: testimony ${testimonyScene.testimony} is missing`), { scenes: scene });
        const rules = scriptRules(missingHearingBuild, { names: {}, scenes: [testimonyScene], questions: [] });
        assert.ok(rules[scene].some(fault => fault.includes(`testimony ${testimonyScene.testimony} is missing`)));

        // Case B: Closing-only scene (empty opening lines) gets no judge question and must never count as complete.
        const closingOnlyBuild = writtenAhead();
        const targetId = closingOnlyBuild.parts.scenes.value.scenes[0].id;
        closingOnlyBuild.parts.script.value.scenes[targetId] = {
            ...closingOnlyBuild.parts.script.value.scenes[targetId],
            lines: [],
            closing: [{ kind: 'narrate', text: 'The lamp dims and the room falls quiet.' }],
        };
        const closingFile = record('ahead-closing-only.json', { build: closingOnlyBuild, provenance: 'external-authored-build' });
        const liveB = chatWith(async text => answer(scriptJudge()(text)), { budget: 15 });
        const rowsB = await CASES.script(liveB, { from: closingFile, scenes: targetId });
        assert.equal(rowsB.length, 1);
        assert.equal(rowsB[0].passed, false);
        assert.equal(rowsB[0].unjudged, true);
        assert.ok(rowsB[0].faults.some(fault => fault.includes('judge was given no question')));
        assert.equal(liveB.about.sample.completeBuild, false);
        assert.deepEqual(liveB.about.sample.unaskedScenes, [targetId]);
        const reportB = reportOf(parseArgs(['--case', 'script', '--from', closingFile, '--scenes', targetId]), liveB, rowsB);
        assert.equal(reportB.complete, false);
        assert.match(reportB.lacks, /without a judge question|not judged/);
    });


    it('stop testimony immediately and report incomplete when an idle-evidence control is missed', async () => {
        let written = 0;
        const live = chatWith(async text => {
            if (text.startsWith('Read only this:')) return answer(await smart(testimonyJudge)(text));
            if (text.includes('"q1": ')) {
                if (text.includes('Copper turns green when it is left out in the rain for years.')) {
                    return answer('{"answers":{"q1":{"answer":"no","why":"","suggestion":""}}}');
                }
                return answer(testimonyCheckJudge()(text));
            }
            return answer(echo('testimonies', storyBuild({ focus: 'mystery', turn: written++ })));
        }, { budget: budgetOf({ case: 'testimony' }) });
        const rows = await CASES.testimony(live);
        assert.equal(live.stopped, 'control');
        // 6 preliminary controls + 1 draft + 1 real contradiction check + 1 missed idle check = 9 calls (never 36).
        assert.equal(live.sent, 9);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].passed, false);
        const idleCtrl = live.about.controls.find(control => control.name === 'lie-idle');
        assert.ok(idleCtrl, 'missed idle-evidence control is recorded in live.about.controls');
        assert.equal(idleCtrl.ok, false);
        const rep = reportOf(parseArgs(['--case', 'testimony']), live, rows);
        assert.equal(rep.complete, false);
        assert.equal(rep.controls.passed, 6);
        assert.equal(rep.controls.of, 7);
    });


    it('enforce the frozen 283 approved bound before any network call while keeping offline budgetPlan generic', async () => {
        // Approved constants sum to exactly 283 (historic Mystery kept separate).
        assert.equal(APPROVED_LIMITS.totalMax, 283);
        const approvedSum = APPROVED_LIMITS.perCaseMax.testimony
            + APPROVED_LIMITS.perCaseMax.typed
            + 2 * APPROVED_LIMITS.perCaseMax.charts
            + APPROVED_LIMITS.perCaseMax.script
            + APPROVED_LIMITS.perCaseMax.warmth
            + APPROVED_LIMITS.perCaseMax.press
            + APPROVED_LIMITS.perCaseMax.house;
        assert.equal(approvedSum, 283);

        // Oversize typed record (6 hearings) is refused before any network call.
        const sixHearings = record('six-hearings.json', {
            rows: Array.from({ length: 6 }, (_, i) => ({ name: `p${i}`, hearing: { ...lamp, id: `h${i}` } })),
        });
        assert.throws(() => enforceApprovedBudget({ case: 'typed', from: sixHearings }), /above the approved limit of 5/);
        const typedLive = chatWith(async () => answer(GOOD_LINES), { budget: 10 });
        await assert.rejects(() => CASES.typed(typedLive, { from: sixHearings }), /above the approved limit of 5/);
        assert.equal(typedLive.sent, 0);

        // Oversize ahead script (46 scripted scenes -> 16 batches) is refused before any network call.
        const bigBuild = writtenAhead();
        const templateScene = bigBuild.parts.scenes.value.scenes[0];
        const templateLines = bigBuild.parts.script.value.scenes[templateScene.id];
        bigBuild.parts.scenes.value.scenes = Array.from({ length: 46 }, (_, i) => ({
            ...templateScene,
            id: `c1s${i + 1}`,
            title: `Scene ${i + 1}`,
            testimony: undefined,
        }));
        bigBuild.parts.script.value.scenes = Object.fromEntries(
            bigBuild.parts.scenes.value.scenes.map(scene => [scene.id, templateLines]),
        );
        const bigScript = record('ahead-46.json', { build: bigBuild, provenance: 'external-authored-build' });
        assert.throws(() => enforceApprovedBudget({ case: 'script', from: bigScript }), /above the approved limit of 45/);
        const scriptLive = chatWith(async text => answer(scriptJudge()(text)), { budget: 30 });
        await assert.rejects(() => CASES.script(scriptLive, { from: bigScript }), /above the approved limit of 45/);
        assert.equal(scriptLive.sent, 0);

        // Oversize charts (--times 11) is refused before any network call.
        assert.throws(() => enforceApprovedBudget({ case: 'charts', focus: 'romance', times: 11 }), /above the approved limit of 10/);
        const chartLive = chatWith(async () => answer('{}'), { budget: 15 });
        await assert.rejects(() => CASES.charts(chartLive, { focus: 'romance', times: 11 }), /above the approved limit of 10/);
        assert.equal(chartLive.sent, 0);

        // Offline budgetPlan stays generic for arbitrary sizes while flagging oversize inputs against 283.
        const defaultPlan = budgetPlan();
        assert.equal(defaultPlan.totals.max, 283);
        assert.equal(defaultPlan.totals.typical, 249);
        assert.equal(defaultPlan.approved.withinApproved, true);
        assert.deepEqual(defaultPlan.approved.exceeds, []);

        const bigPlan = budgetPlan({ hearings: 6, aheadScenes: 48 });
        assert.equal(bigPlan.totals.max, 285);
        assert.equal(bigPlan.approved.withinApproved, false);
        assert.ok(bigPlan.approved.exceeds.some(line => /hearings.*6/.test(line)));
        assert.ok(bigPlan.approved.exceeds.some(line => /script scenes.*48/.test(line)));
    });

    it('enforce a finite numeric budget through the actual CLI entry path and refuse invalid limits before any call', async () => {
        const outFile = path.join(path.dirname(record('cli-anchor.json', {})), `cli-report-${Date.now()}.json`);
        const lines = [];
        let calls = 0;
        const { report, lines: summary } = await runCli(
            ['--case', 'charts', '--focus', 'romance', '--times', '1', '--provider', 'google', '--out', outFile],
            {
                env: { BK_EVAL_GOOGLE_CARD: '/mock-card' },
                readCard: () => CARD,
                fetchImpl: async () => {
                    calls += 1;
                    return googleAnswer('{}');
                },
                log: line => lines.push(line),
            },
        );
        assert.equal(calls, 1);
        assert.equal(report.budget, 1);
        assert.equal(report.requests, 1);
        assert.equal(report.complete, true);
        assert.equal(report.allPassed, false);
        assert.equal(report.verdict, 'fail');
        assert.match(summary.join('\n'), /1 of 1 requests/);
        assert.equal(summary.join('\n').includes('null requests'), false);
        assert.ok(lines.some(line => line.includes('CHECKS FAILED:')));
        const written = JSON.parse(fs.readFileSync(outFile, 'utf8'));
        assert.equal(written.budget, 1);
        assert.equal(written.requests, 1);
        assert.equal(written.allPassed, false);
        assert.equal(written.verdict, 'fail');

        // Reject invalid budgets at assertValidBudget, recorderFor, and runCli before reading card or calling fetch.
        for (const bad of [null, undefined, 0, -1, NaN, Infinity, 1.5, '5']) {
            assert.throws(() => assertValidBudget(bad, { required: true }), /positive finite integer/);
            let reads = 0;
            let fetched = 0;
            assert.throws(
                () => recorderFor(parseArgs(['--case', 'charts', '--focus', 'romance', '--times', '1', '--provider', 'google']), {
                    env: { BK_EVAL_GOOGLE_CARD: '/mock-card' },
                    budget: bad,
                    readCard: () => { reads += 1; return CARD; },
                    fetchImpl: async () => { fetched += 1; return googleAnswer('{}'); },
                }),
                /positive finite integer/,
            );
            assert.equal(reads, 0);
            assert.equal(fetched, 0);
        }

        let overReads = 0;
        let overCalls = 0;
        await assert.rejects(
            () => runCli(['--case', 'charts', '--focus', 'romance', '--times', '2', '--provider', 'google'], {
                env: { BK_EVAL_GOOGLE_CARD: '/mock-card' },
                budget: 5,
                readCard: () => { overReads += 1; return CARD; },
                fetchImpl: async () => { overCalls += 1; return googleAnswer('{}'); },
            }),
            /exceeds the approved limit of 2/,
        );
        assert.equal(overReads, 0);
        assert.equal(overCalls, 0);
    });

    it('halt immediately on Google numeric/invalid part.text including mixed parts without sending a second request', async () => {
        const badPayloads = [
            { candidates: [{ content: { parts: [{ text: 12345 }] }, finishReason: 'STOP' }] },
            { candidates: [{ content: { parts: [{ text: 'hello' }, { text: 12345 }] }, finishReason: 'STOP' }] },
            { candidates: [{ content: { parts: [{ text: null }] }, finishReason: 'STOP' }] },
            { candidates: [{ content: { parts: [{ text: { nested: 'x' } }] }, finishReason: 'STOP' }] },
            { candidates: [{ content: { parts: [{ text: 'hello', thought: 'yes' }] }, finishReason: 'STOP' }] },
        ];
        for (const payload of badPayloads) {
            let calls = 0;
            const live = createGeminiRecorder({
                card: CARD,
                budget: 5,
                fetchImpl: async () => {
                    calls += 1;
                    return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
                },
            });
            const rows = await CASES.charts(live, { focus: 'romance', times: 2 });
            assert.equal(calls, 1, `only one call before halt for ${JSON.stringify(payload)}`);
            assert.equal(live.sent, 1);
            assert.equal(live.stopped, 'malformed');
            const rep = reportOf(parseArgs(['--case', 'charts', '--focus', 'romance', '--times', '2', '--provider', 'google']), live, rows);
            assert.equal(rep.complete, false);
            assert.equal(rep.allPassed, false);
            assert.equal(rep.verdict, 'incomplete');
        }

        // OpenAI-shape mixed array content parts with non-string text also halt immediately.
        let chatCalls = 0;
        const badChat = createRecorder({
            url: 'http://127.0.0.1/v1/chat/completions',
            key: KEY,
            budget: 5,
            fetchImpl: async () => {
                chatCalls += 1;
                return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: [{ text: 'ok' }, { text: 99 }] }, finish_reason: 'stop' }] }) };
            },
        });
        await assert.rejects(() => badChat.generate(ask), /non-text/i);
        assert.equal(badChat.stopped, 'malformed');
        assert.equal(chatCalls, 1);
    });

    it('stop after one request when any part of an answer is not plain text', async () => {
        const options = parseArgs(['--case', 'charts', '--focus', 'both', '--times', '2']);
        const stopsAtOnce = async (live, calls, shape) => {
            const rows = await CASES.charts(live, { focus: 'both', times: 2 });
            const report = reportOf(options, live, rows);
            assert.deepEqual(
                { shape, calls: calls.count, sent: live.sent, stopped: live.stopped, complete: report.complete, verdict: report.verdict },
                { shape, calls: 1, sent: 1, stopped: 'malformed', complete: false, verdict: 'incomplete' },
            );
        };
        const words = { text: '{}' };
        const call = { functionCall: { name: 'look', args: {} } };
        const googleParts = [
            [{}], [words, {}], [call], [words, call], [words, { functionCall: 42 }], [{ ...words, ...call }],
            [{ inlineData: { mimeType: 'image/png', data: 'AA==' } }], [{ thought: true }], [words, { executableCode: { code: '1' } }],
        ];
        for (const parts of googleParts) {
            const net = tally(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts }, finishReason: 'STOP' }] }) }));
            await stopsAtOnce(createGeminiRecorder({ key: CARD, budget: 5, fetchImpl: net.fetchImpl }), net.calls, `google ${JSON.stringify(parts)}`);
        }
        const toolUse = { type: 'tool_use', id: 't1', name: 'look', input: {} };
        const messages = [
            { content: [{}] }, { content: [words, {}] }, { content: [toolUse] }, { content: [words, toolUse] },
            { content: [{ type: 'image_url', image_url: { url: 'x' } }] }, { content: [{ type: 'tool_use', text: '{}' }] },
            { content: '{}', tool_calls: [{ id: 't1', type: 'function', function: { name: 'look', arguments: '{}' } }] },
            { content: '{}', function_call: { name: 'look', arguments: '{}' } },
        ];
        for (const message of messages) {
            const net = tally(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message, finish_reason: 'stop' }] }) }));
            await stopsAtOnce(createRecorder({ url: 'http://model.test/v1', key: KEY, model: 'claude-code/test', budget: 5, fetchImpl: net.fetchImpl }), net.calls, `claude ${JSON.stringify(message)}`);
        }

        // Plain text in parts is still an answer, with or without the markers each provider puts beside it.
        const plainGoogle = createGeminiRecorder({ key: CARD, budget: 1, fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Thinking.', thought: true }, { text: 'Hello.', thoughtSignature: 'c2ln' }] }, finishReason: 'STOP' }],
        }) }) });
        assert.equal((await plainGoogle.generate(ask)).text, 'Hello.');
        const plainClaude = createRecorder({ url: 'http://model.test/v1', key: KEY, model: 'claude-code/test', budget: 1, fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({
            choices: [{ message: { content: [{ type: 'text', text: 'Hello.' }, { text: 'Again.' }], tool_calls: [], function_call: null }, finish_reason: 'stop' }],
        }) }) });
        assert.equal((await plainClaude.generate(ask)).text, 'Hello.\n\nAgain.');
    });

    it('reject blank openings, empty hearings, missing decision/talk branches on a 45-scene epic, and keep complete historic fixtures green', async () => {
        // 1. Blank opening lines must fail and stay unjudged/incomplete (never score pass).
        const blankOpeningBuild = writtenAhead();
        const firstId = blankOpeningBuild.parts.scenes.value.scenes[0].id;
        blankOpeningBuild.parts.script.value.scenes[firstId] = {
            lines: [{ kind: 'narrate', text: '   ' }],
            after: blankOpeningBuild.parts.script.value.scenes[firstId].after,
        };
        const blankOpeningFile = record('ahead-blank-opening.json', { build: blankOpeningBuild, provenance: 'external-authored-build' });
        const blankLive = chatWith(async text => answer(scriptJudge()(text)), { budget: 15 });
        const blankRows = await CASES.script(blankLive, { from: blankOpeningFile, scenes: firstId });
        assert.equal(blankRows.length, 1);
        assert.equal(blankRows[0].passed, false);
        assert.equal(blankRows[0].unjudged, true);
        assert.ok(blankRows[0].faults.some(fault => fault.includes('opening holds no meaningful lines')));
        assert.equal(blankLive.about.sample.completeBuild, false);
        assert.deepEqual(blankLive.about.sample.blankScenes, [firstId]);
        const blankReport = reportOf(parseArgs(['--case', 'script', '--from', blankOpeningFile, '--scenes', firstId]), blankLive, blankRows);
        assert.equal(blankReport.complete, false);
        assert.equal(blankReport.allPassed, false);
        assert.equal(blankReport.verdict, 'incomplete');

        // 2. Blank statement text inside a referenced hearing must fail and mark incomplete.
        const blankHearingBuild = writtenAhead();
        const testimonyScene = blankHearingBuild.parts.scenes.value.scenes.find(scene => scene.testimony);
        const targetHearing = blankHearingBuild.parts.testimonies.value.testimonies.find(item => item.id === testimonyScene.testimony);
        targetHearing.statements = [{ id: 'statement-1', text: '   ', press: { gist: '' } }];
        const blankHearingFile = record('ahead-blank-hearing.json', { build: blankHearingBuild, provenance: 'external-authored-build' });
        await refusesUnsent('script', blankHearingFile, /holds a blank statement/, { scenes: testimonyScene.id });

        // 3. A 45-scene epic whose hearings were emptied is refused; without hearings, its missing decision and talk follow-ups still keep it from passing.
        const epicBuild = writtenAhead();
        const template = epicBuild.parts.scenes.value.scenes[0];
        const speaker = template.present.find(id => id !== 'player') ?? template.present[0];
        epicBuild.parts.scenes.value.scenes = Array.from({ length: 45 }, (_, i) => ({
            ...template,
            id: `e${i + 1}`,
            title: `Epic Scene ${i + 1}`,
            testimony: i < 4 ? `empty-h${i + 1}` : undefined,
            decisions: i < 34 ? [{ id: `d${i + 1}`, options: [{ id: 'o1', label: 'A' }, { id: 'o2', label: 'B' }, { id: 'o3', label: 'C' }] }] : [],
        }));
        epicBuild.parts.testimonies.value.testimonies = Array.from({ length: 4 }, (_, i) => ({
            id: `empty-h${i + 1}`,
            npc: speaker,
            statements: [],
            contradictions: [],
        }));
        epicBuild.parts.talks = {
            value: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`e${i + 1}`, [{ id: `t${i + 1}`, npc: speaker, label: 'Ask', gist: 'Answer' }]])),
        };
        epicBuild.parts.script.value.scenes = Object.fromEntries(
            epicBuild.parts.scenes.value.scenes.map(scene => [scene.id, { lines: [{ speaker, text: 'The hall stays hushed.' }] }]),
        );
        const emptiedFile = record('ahead-epic-emptied.json', { build: epicBuild, provenance: 'synthetic-epic' });
        await refusesUnsent('script', emptiedFile, error => [1, 2, 3, 4].every(n => error.message.includes(`testimony empty-h${n} has no statements`)));
        epicBuild.parts.testimonies.value.testimonies = [];
        for (const scene of epicBuild.parts.scenes.value.scenes) delete scene.testimony;
        const epicFile = record('ahead-epic-incomplete.json', { build: epicBuild, provenance: 'synthetic-epic' });
        const epicLive = chatWith(async text => answer(scriptJudge()(text)), { budget: 20 });
        const epicRows = await CASES.script(epicLive, { from: epicFile });
        assert.equal(epicRows.length, 45);
        assert.equal(epicRows.filter(row => row.passed).length < 45, true);
        assert.equal(epicRows.slice(0, 34).every(row => !row.passed), true);
        assert.equal(epicLive.about.sample.completeBuild, false);
        assert.equal(epicLive.about.sample.missingBranches.length, 34);
        const epicReport = reportOf(parseArgs(['--case', 'script', '--from', epicFile]), epicLive, epicRows);
        assert.equal(epicReport.complete, false);
        assert.equal(epicReport.allPassed, false);
        assert.equal(epicReport.verdict, 'incomplete');

        // 4. Complete historic fixture (twelve-for-supper.json with its real hearings and complete openings/decision/talk branches) passes with zero false positives.
        const historicRaw = JSON.parse(fs.readFileSync(STORY_FILE, 'utf8'));
        const historicBuild = buildFromKamige(historicRaw);
        const historicFile = record('ahead-historic-complete.json', { build: historicBuild, provenance: 'historic-twelve-for-supper' });
        const historicLive = chatWith(async text => answer(scriptJudge()(text)), { budget: 20 });
        const historicRows = await CASES.script(historicLive, { from: historicFile });
        assert.equal(historicRows.length, historicBuild.parts.scenes.value.scenes.length);
        assert.deepEqual(historicRows.filter(row => !row.passed).map(r => [r.name, r.faults]), []);
        assert.equal(historicLive.about.sample.completeBuild, true);
        const historicReport = reportOf(parseArgs(['--case', 'script', '--from', historicFile]), historicLive, historicRows);
        assert.equal(historicReport.complete, true);
        assert.equal(historicReport.allPassed, true);
        assert.equal(historicReport.verdict, 'pass');
    });

    it('refuse unrelated, partial or blank typed records before any call', async () => {
        const wrongCase = record('typed-wrong-case.json', { case: 'script', rows: [{ name: 'lie', hearing: lamp }] });
        const blankStmt = record('typed-blank-stmt.json', {
            case: 'testimony',
            rows: [{ name: 'lie', hearing: { id: 'h1', statements: [{ id: 's1', text: '   ' }] } }],
        });
        const noRows = record('typed-no-rows.json', { case: 'testimony', rows: [] });
        const untouched = chatWith(async () => answer(GOOD_LINES), { budget: 5 });
        await assert.rejects(() => CASES.typed(untouched, { from: wrongCase }), /needs a testimony record, not script/);
        await assert.rejects(() => CASES.typed(untouched, { from: blankStmt }), /holds a blank statement/);
        await assert.rejects(() => CASES.typed(untouched, { from: noRows }), /hearing rows/);
        assert.equal(untouched.sent, 0);

        // One hearing of five, or a hearing no pattern owns, is refused too.
        const partial = typedRecord('typed-single-partial.json', data => { data.rows = data.rows.slice(0, 1); });
        await refusesUnsent('typed', partial, /missing testimony patterns: slip, timeline, missing, impossible/);
        const unrelated = typedRecord('typed-unrelated-name.json', data => { data.rows = [{ ...data.rows[0], name: 'random-scene' }]; });
        await refusesUnsent('typed', unrelated, /unrelated non-testimony hearings: random-scene/);
        // A report that carries these gaps is never complete either.
        assert.match(shortfall('typed', [], {}, { missingPatterns: ['slip'] }), /missing testimony patterns/);
        assert.match(shortfall('typed', [], {}, { unrelatedHearings: ['random-scene'] }), /unrelated non-testimony hearings/);
        assert.equal(shortfall('typed', [], {}, { emptyHearings: ['missing'] }), 'typed record has hearings with no statements: missing');
    });

    it('measure a script only when every hearing is one the game would play', async () => {
        const epic = writtenAhead('epic');
        const whole = epic.parts.testimonies.value.testimonies;
        assert.deepEqual([epic.parts.scenes.value.scenes.length, whole.length], [45, 4]);
        const good = chat(scriptJudge(), { budget: 20 });
        const rows = await CASES.script(good, { from: record('epic.json', { build: epic }) });
        assert.deepEqual([rows.length, rows.filter(row => !row.passed).length, good.about.sample.completeBuild], [45, 0, true]);

        // Every branch is written, but each hearing is one bare statement that still names its contradiction.
        const gutted = structuredClone(epic);
        for (const hearing of gutted.parts.testimonies.value.testimonies) {
            hearing.statements = hearing.statements.slice(0, 1).map(({ id, text }) => ({ id, text }));
            hearing.contradictions = [{ statement: hearing.statements[0].id }];
        }
        await refusesUnsent('script', record('gutted.json', { build: gutted }), error => whole.every(hearing => error.message.includes(`testimony ${hearing.id} `)));

        const nameless = structuredClone(epic);
        nameless.parts.testimonies.value.testimonies.push({ ...structuredClone(whole[0]), id: undefined });
        await refusesUnsent('script', record('nameless.json', { build: nameless }), /testimony undefined .*needs-one-scene/);

        const at = epic.parts.scenes.value.scenes.find(scene => scene.testimony === whole[0].id);
        const elsewhere = epic.parts.scenes.value.scenes.find(scene => !scene.testimony).id;
        const broken = {
            'press': hearing => { hearing.statements[1].press.gist = ''; },
            'no-skill-way': hearing => { delete hearing.routes.skill; },
            'results': hearing => { delete hearing.routes.skill.results; },
            'no-costly-way': hearing => { delete hearing.routes.costly; },
            'costly-way:proof-rewards': hearing => { hearing.routes.costly.proofRewards = 'no'; },
            'fact-unknown': hearing => { hearing.contradictions[0].evidence = { fact: 'no-such-fact' }; },
            'evidence': hearing => { delete hearing.contradictions[0].evidence; },
            'reveal': hearing => { hearing.contradictions[0].reveal = ''; },
            'hints': hearing => { hearing.contradictions[0].hints = []; },
            'speaker-absent': hearing => { hearing.npc = 'nobody-here'; },
        };
        for (const [code, spoil] of Object.entries(broken)) {
            const build = structuredClone(epic);
            spoil(build.parts.testimonies.value.testimonies[0]);
            const from = record('broken.json', { build });
            await refusesUnsent('script', from, new RegExp(`testimony ${whole[0].id} .*${code}`), { scenes: at.id });
            await refusesUnsent('script', from, new RegExp(code));
            // Scenes chosen by name are measured on their own hearings alone, and the build is still not called whole.
            const live = chat(scriptJudge(), { budget: 6 });
            const some = await CASES.script(live, { from, scenes: elsewhere });
            assert.deepEqual([some.map(row => row.passed), live.about.sample.completeBuild], [[true], false]);
        }
    });

    it('type only against five different hearings, each whole and under its own pattern', async () => {
        const from = typedRecord();
        const live = chat(goodLines, { budget: 5 });
        const rows = await CASES.typed(live, { from });
        const report = reportOf(parseArgs(['--case', 'typed', '--from', from]), live, rows);
        assert.deepEqual([report.passed, report.of, report.complete, report.verdict, live.sent], [15, 15, true, 'pass', 5]);

        // One hearing under five labels is one case, with its pattern relabelled or not.
        await refusesUnsent('typed', typedRecord('aliases.json', data => {
            data.rows = PATTERNS.map((name, index) => ({ ...data.rows[0], name, hearing: { ...data.rows[0].hearing, id: `h-${index}` } }));
        }), /slip holds a hearing written as lie/);
        await refusesUnsent('typed', typedRecord('relabelled.json', data => {
            data.rows = PATTERNS.map(name => ({ ...data.rows[0], name, hearing: { ...data.rows[0].hearing, pattern: name } }));
        }), /lie and slip are the same hearing/);
        // Changing the one false statement, or only its capitals and stops, makes no new hearing.
        await refusesUnsent('typed', typedRecord('reworded.json', data => {
            data.rows[1].hearing.statements = structuredClone(data.rows[0].hearing.statements);
            data.rows[1].hearing.statements[1].text = 'I heard Miss Rudd on the stair.';
        }), /lie and slip are the same hearing/);
        await refusesUnsent('typed', typedRecord('recased.json', data => {
            const [first, second] = data.rows;
            second.hearing.statements[1].text = first.hearing.statements[0].text.toUpperCase().replace('.', '!');
        }), /lie and slip are the same hearing/);

        await refusesUnsent('typed', typedRecord('unfinished.json', data => { data.complete = false; }), /not complete/);
        await refusesUnsent('typed', typedRecord('unmarked.json', data => { delete data.complete; }), /not complete/);
        await refusesUnsent('typed', typedRecord('no-case.json', data => { delete data.case; }), /needs a testimony record/);
        await refusesUnsent('typed', typedRecord('no-facts.json', data => { delete data.rows[2].facts; }), /timeline .*facts/);
        const broken = {
            'statements': row => { row.hearing.statements.pop(); },
            'press': row => { delete row.hearing.statements[0].press; },
            'no valid contradiction': row => { row.hearing.contradictions = []; },
            'fact-unknown': row => { row.hearing.contradictions[0].evidence.fact = 'no-such-fact'; },
            'reveal': row => { row.hearing.contradictions[0].reveal = ''; },
            'no-skill-way': row => { row.hearing.routes = {}; },
            'evidence-unreachable': row => { row.hearing.contradictions[0].evidence.fact = row.facts.at(-1).id; },
            'needs-one-scene': row => { row.hearing.id = 'nowhere'; },
        };
        for (const [code, spoil] of Object.entries(broken)) {
            await refusesUnsent('typed', typedRecord('broken.json', data => spoil(data.rows[4])), new RegExp(`Hearing impossible .*${code}`));
        }

        // A report the testimony case wrote itself is taken as it stands, however its evidence was shared out.
        for (const evidence of ['windows', 'all']) {
            let written = 0;
            const source = chat(async text => {
                if (text.startsWith('Read only this:')) return smart(testimonyJudge)(text);
                if (text.includes('"q1": ')) return testimonyCheckJudge()(text);
                const at = written++;
                return echo('testimonies', storyBuild({ focus: 'mystery', turn: evidence === 'windows' ? at : 0 })).replaceAll('Plain words', `Plain ${PATTERNS[at]} words`);
            }, { budget: budgetOf({ case: 'testimony' }) });
            const told = await CASES.testimony(source, { evidence });
            const report = reportOf(parseArgs(['--case', 'testimony', '--evidence', evidence]), source, told);
            assert.equal(report.complete, true);
            const typed = chat(() => '{}', { budget: 5 });
            const lines = await CASES.typed(typed, { from: record('own-report.json', report) });
            assert.deepEqual([typed.sent, lines.filter(row => row.kind === 'statement').length], [5, 20]);
        }

        // What the testimony judge thought of the writing is kept beside the result, apart from whether the hearing is whole.
        const disliked = typedRecord('disliked.json', data => { Object.assign(data.rows[1], { passed: false, faults: ['the judge saw no slip'] }); });
        const beside = chat(goodLines, { budget: 5 });
        await CASES.typed(beside, { from: disliked });
        assert.deepEqual([beside.sent, beside.about.sourceFailures], [5, ['slip']]);
    });

    it('refuse a hearing under an id the game would not take, so no fault can hide behind it', async () => {
        const bare = hearing => {
            hearing.statements = hearing.statements.slice(0, 1).map(({ id, text }) => ({ id, text }));
            hearing.contradictions = [{ statement: hearing.statements[0].id }];
        };
        for (const length of ['short', 'epic']) {
            const whole = writtenAhead(length);
            const first = whole.parts.testimonies.value.testimonies[0].id;
            const elsewhere = whole.parts.scenes.value.scenes.find(scene => !scene.testimony).id;
            for (const id of ['', 'a:b', `${first}:x`, 'Has Space', 'x'.repeat(65), null, 7]) {
                for (const gutted of [true, false]) {
                    const build = structuredClone(whole);
                    const hearing = build.parts.testimonies.value.testimonies[0];
                    build.parts.scenes.value.scenes.find(scene => scene.testimony === first).testimony = id;
                    hearing.id = id;
                    if (gutted) bare(hearing);
                    await refusesUnsent('script', record('odd-id.json', { build }), /has an id the game refuses/);
                }
                // A spare hearing no scene points at is refused as well, whichever scenes were chosen.
                const extra = structuredClone(whole);
                extra.parts.testimonies.value.testimonies.push({ ...structuredClone(whole.parts.testimonies.value.testimonies[0]), id });
                bare(extra.parts.testimonies.value.testimonies.at(-1));
                const from = record('odd-extra.json', { build: extra });
                await refusesUnsent('script', from, /has an id the game refuses/);
                await refusesUnsent('script', from, /has an id the game refuses/, { scenes: elsewhere });
            }
        }
        for (const id of ['', 'nowhere:1', 'Has Space', null]) {
            await refusesUnsent('typed', typedRecord('odd-id.json', data => {
                data.rows[0].hearing.id = id;
                bare(data.rows[0].hearing);
            }), /Hearing lie .*has an id the game refuses/);
        }
    });

    it('refuse a hearing fault of the game that belongs to no hearing', async () => {
        // The scene's own id is part of the fault, and must not hide it.
        const build = writtenAhead();
        const scene = build.parts.scenes.value.scenes.find(entry => entry.testimony);
        const hearing = build.parts.testimonies.value.testimonies.find(entry => entry.id === scene.testimony);
        build.parts.script.value.scenes['c1:x'] = build.parts.script.value.scenes[scene.id];
        delete build.parts.script.value.scenes[scene.id];
        scene.id = 'c1:x';
        hearing.statements[1].press.gist = '';
        await refusesUnsent('script', record('odd-scene.json', { build }), /press/);

        // When the game reads nothing at all, it finds no hearing fault either.
        const unread = writtenAhead();
        unread.parts.premise.value.length = 'endless';
        await refusesUnsent('script', record('unread.json', { build: unread }), /does not clear the hearings of this build.*kamige:length/);
        const broken = writtenAhead();
        broken.parts.loops.value = {};
        await refusesUnsent('script', record('broken-story.json', { build: broken }), /could not be read by the game's own check/);
    });

    it('say outright when nobody checked that the evidence can be found', async () => {
        // The bundled story is finished, so the game plays it through and looks for the evidence.
        const finished = record('finished.json', { build: buildFromKamige(JSON.parse(fs.readFileSync(STORY_FILE, 'utf8'))) });
        const unfinished = record('unfinished-story.json', { build: writtenAhead() });
        for (const [from, expected] of [[finished, /evidence of each hearing: checked$/], [unfinished, /evidence of each hearing: NOT CHECKED for hearing-1: /]]) {
            const live = chat(scriptJudge(), { budget: 20 });
            const rows = await CASES.script(live, { from });
            const report = reportOf(parseArgs(['--case', 'script', '--from', from]), live, rows);
            assert.deepEqual([report.complete, report.passed], [true, report.of]);
            assert.equal(summaryLines(report).filter(line => expected.test(line)).length, 1);
        }
        const typed = chat(goodLines, { budget: 5 });
        await CASES.typed(typed, { from: typedRecord() });
        assert.equal(typed.about.evidenceReachability, STAND_IN);
        const told = reportOf(parseArgs(['--case', 'typed', '--from', typedRecord()]), typed, []);
        assert.ok(summaryLines(told).includes(`whether a player can find the evidence of each hearing: ${STAND_IN}`));
    });

    it('refuse a hearing scene without its hearing, however the link is broken', async () => {
        const finished = buildFromKamige(JSON.parse(fs.readFileSync(STORY_FILE, 'utf8')));
        for (const [name, whole] of [['finished', finished], ['unfinished', writtenAhead()]]) {
            const scenesOf = build => build.parts.scenes.value.scenes;
            const heard = scenesOf(whole).find(scene => scene.testimony).id;
            const other = scenesOf(whole).find(scene => !scene.testimony && scene.kind === 'story').id;
            const without = structuredClone(whole);
            const scene = scenesOf(without).find(entry => entry.id === heard);
            scene.kind = 'testimony';
            delete scene.testimony;
            without.parts.testimonies.value.testimonies = [];
            await refusesUnsent('script', record(`${name}-gone.json`, { build: without }), /testimony-missing/);

            for (const link of [7, true, {}, [], [whole.parts.testimonies.value.testimonies[0].id], null, '']) {
                for (const at of [heard, other]) {
                    const build = structuredClone(whole);
                    scenesOf(build).find(entry => entry.id === at).testimony = link;
                    const from = record(`${name}-link.json`, { build });
                    await refusesUnsent('script', from, /nothing was sent/);
                    await refusesUnsent('script', from, /nothing was sent/, { scenes: at });
                }
            }
        }
    });

    it('refuse too many hearings on one route, a condition on a hearing nobody wrote, and one nobody can reach', async () => {
        const finished = buildFromKamige(JSON.parse(fs.readFileSync(STORY_FILE, 'utf8')));
        const scenes = finished.parts.scenes.value.scenes;
        const at = scenes.findIndex(scene => scene.testimony);

        const asks = structuredClone(finished);
        asks.parts.scenes.value.scenes.find(scene => !scene.testimony && scene.kind === 'story').when = { testimony: 'never-written' };
        await refusesUnsent('script', record('asks.json', { build: asks }), /testimony-unknown:never-written/);

        // A second whole hearing in a short story, giving no points of its own, so that its number is all that is wrong.
        const crowded = structuredClone(finished);
        const spare = crowded.parts.scenes.value.scenes.find(scene => scene.kind === 'story' && scene.route === 'common' && !scene.deduction);
        const extra = { ...structuredClone(finished.parts.testimonies.value.testimonies[0]), id: 'one-too-many', rewards: [] };
        for (const entry of extra.contradictions) entry.effects = [];
        Object.assign(spare, { testimony: extra.id, present: [...new Set([...spare.present, extra.npc])] });
        crowded.parts.testimonies.value.testimonies.push(extra);
        assert.ok(runner.gameHearingFaults(crowded).unplaced.some(code => /^route\.[^:]+:too-many-testimonies$/.test(code)), JSON.stringify(runner.gameHearingFaults(crowded)));
        await refusesUnsent('script', record('crowded.json', { build: crowded }), /nothing was sent/);

        const unreached = structuredClone(finished);
        const from = unreached.parts.scenes.value.scenes[at];
        const [hidden] = unreached.parts.scenes.value.scenes;
        Object.assign(hidden, { testimony: from.testimony, present: [...new Set([...hidden.present, ...from.present])], when: { meter: 'dread', op: '>=', value: 99 } });
        from.kind = 'story';
        delete from.testimony;
        // Nobody may recall what was said in a scene that can be missed.
        for (const line of Object.values(unreached.parts.script.value.scenes).flatMap(script => [script.lines, script.closing, ...Object.values(script.after ?? {})]).flat()) delete line?.recalls;
        assert.ok(runner.gameHearingFaults(unreached).unplaced.includes(`scene.${hidden.id}:unreachable`), JSON.stringify(runner.gameHearingFaults(unreached)));
        await refusesUnsent('script', record('unreached.json', { build: unreached }), /nothing was sent/);
    });

    it('place every code the game\'s checker can raise, and refuse one it has never seen', () => {
        const { apartFromHearings } = runner;
        for (const code of CHECKER_CODES.hearing) assert.equal(apartFromHearings(code), false, code);
        for (const code of CHECKER_CODES.story) assert.equal(apartFromHearings(code), true, code);
        // Whatever is written on the checker later is taken for a hearing fault until somebody says otherwise.
        for (const code of ['scene.c1s1:hearing-lost', 'route.ada:never-heard-of', 'something', 'scene.c1s1', '', 'script.c1s1.opening.1:sung']) assert.equal(apartFromHearings(code), false, code);
        // A name in the story that reads like a hearing is still only a name.
        for (const code of ['scene.testimony-night:title', 'scene.c1s1:flag-unknown:testimony-box', 'route.ada:person-unknown:hearing-aid']) assert.equal(apartFromHearings(code), true, code);

        // Every hyphenated word of the checker's own source stands in the lists above, so a new code cannot go unnoticed.
        const code = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8').split('// Stock pieces')[0].replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '');
        const source = ['../src/boxes-and-kitties/worldgen/kamige.js', '../src/boxes-and-kitties/rules/script.js'].map(code).join('\n');
        const words = new Set([...source.matchAll(/['`:.}]([a-z]+(?:-[a-z]+)+)(?=['`:$])/g)].map(match => match[1]));
        const listed = [...CHECKER_CODES.hearing, ...CHECKER_CODES.story].join(' ');
        const unlisted = [...words].filter(word => !NOT_CODES.includes(word) && !listed.includes(word));
        assert.ok(words.size > 90, 'the scan reads the checker');
        assert.deepEqual(unlisted, []);
        for (const word of words) if (/testimon|hearing/.test(word)) assert.ok(CHECKER_CODES.hearing.some(entry => entry.includes(word)), word);
    });

    it('say how much else the game holds against a story, without refusing it', async () => {
        const finished = record('whole-story.json', { build: buildFromKamige(JSON.parse(fs.readFileSync(STORY_FILE, 'utf8'))) });
        const unfinished = record('rough-story.json', { build: writtenAhead() });
        for (const from of [finished, unfinished]) {
            const live = chat(scriptJudge(), { budget: 20 });
            const rows = await CASES.script(live, { from });
            const report = reportOf(parseArgs(['--case', 'script', '--from', from]), live, rows);
            assert.equal(report.complete, true);
            const count = report.about.storyFaults;
            assert.ok(Number.isInteger(count));
            const [line, ...more] = summaryLines(report).filter(entry => entry.startsWith('the game\'s own check of the whole story: '));
            assert.deepEqual(more, []);
            if (from === unfinished) {
                assert.ok(count > 50, String(count));
                assert.ok(line.includes(`${count} faults`) && line.endsWith('so the game would not accept this story as it stands'), line);
            } else assert.equal(line.includes('would not accept'), count > 0, line);
        }
    });

    it('find no fault in a story the game accepts, and count an action nobody wrote', async () => {
        const folder = new URL('../default/content/boxes-and-kitties/kamige/', import.meta.url);
        const files = fs.readdirSync(folder).filter(file => file.endsWith('.json'));
        assert.ok(files.length >= 2);
        for (const file of files) {
            const build = buildFromKamige(JSON.parse(fs.readFileSync(new URL(file, folder), 'utf8')));
            assert.equal(compileBuild(build).ok, true, `${file} is a story the game accepts`);
            assert.deepEqual([runner.gameHearingFaults(build).total, runner.gameHearingFaults(build).unplaced], [0, []], file);

            const odd = structuredClone(build);
            const scene = odd.parts.scenes.value.scenes.find(entry => entry.kind === 'story');
            scene.checked = ['never-written-tinker'];
            assert.equal(compileBuild(odd).ok, false);
            assert.equal(runner.gameHearingFaults(odd).total, 1, `${file}: one unknown action is one fault`);
            // A story that is not whole is held against its own places and actions too.
            const rough = structuredClone(build);
            rough.parts.premise.status = 'empty';
            const lacking = compileBuild(rough).missing.length;
            assert.ok(lacking > 0);
            assert.equal(runner.gameHearingFaults(rough).total, lacking, `${file}: only the part that is missing`);
        }
        const ahead = buildFromKamige(JSON.parse(fs.readFileSync(new URL('kneading-you.json', folder), 'utf8')));
        const live = chat(scriptJudge(), { budget: 20 });
        const rows = await CASES.script(live, { from: record('kneading.json', { build: ahead }) });
        const report = reportOf(parseArgs(['--case', 'script', '--from', 'x']), live, rows);
        assert.ok(summaryLines(report).includes('the game\'s own check of the whole story: no fault'));
    });

    it('refuse a scene or route whose id could hide a fault', async () => {
        const finished = buildFromKamige(JSON.parse(fs.readFileSync(STORY_FILE, 'utf8')));
        for (const [name, whole] of [['finished', finished], ['unfinished', writtenAhead()]]) {
            for (const id of ['x:title', 'x:anything', ':', 'a:testimony']) {
                const gone = structuredClone(whole);
                const scene = gone.parts.scenes.value.scenes.find(entry => entry.testimony);
                const scripts = gone.parts.script.value.scenes;
                scripts[id] = scripts[scene.id];
                delete scripts[scene.id];
                Object.assign(scene, { id, kind: 'testimony' });
                delete scene.testimony;
                gone.parts.testimonies.value.testimonies = [];
                await refusesUnsent('script', record(`${name}-colon.json`, { build: gone }), /nothing was sent.*id the game refuses/);

                const routed = structuredClone(whole);
                routed.parts.routes.value.routes[0].id = id;
                await refusesUnsent('script', record(`${name}-route.json`, { build: routed }), /nothing was sent.*id the game refuses/);
            }
        }
        // Whatever stands before it, a fault about a hearing is one.
        for (const code of ['scene.x:title:testimony-missing', 'route.a:title:too-many-testimonies', 'scene.s:line.a:title:testimony-unknown:h', 'ending.e:title:testimony-unknown:h']) assert.equal(runner.apartFromHearings(code), false, code);
    });

    it('say what was not checked in a run that stops early too', async () => {
        const from = record('stopped-story.json', { build: writtenAhead() });
        let sent = 0;
        const live = chatWith(async text => (++sent > 2 ? refusal(429) : answer(scriptJudge()(text))), { budget: 20 });
        const rows = await CASES.script(live, { from });
        const report = reportOf(parseArgs(['--case', 'script', '--from', from]), live, rows);
        assert.equal(report.complete, false);
        const lines = summaryLines(report);
        assert.equal(lines.filter(line => /evidence of each hearing: NOT CHECKED for hearing-1: /.test(line)).length, 1);
        assert.equal(lines.filter(line => /the game's own check of the whole story: \d+ faults/.test(line)).length, 1);
    });
});

describe('A run that is written by one model and judged by another', () => {
    const named = (content, model) => ({ ok: true, status: 200, text: async () => JSON.stringify({ model, choices: [{ message: { content }, finish_reason: 'stop' }] }) });
    const pair = { model: 'claude-code/claude-opus-5-6', judge: 'claude-code/claude-sonnet-5-6' };

    it('sends each request to its own model and keeps the name that answered', async () => {
        const live = createRecorder({ url: 'http://model.test/v1', key: KEY, budget: 3, ...pair, fetchImpl: async (_url, init) => named('Yes.', `${JSON.parse(init.body).model.split('/')[1]}-20261201`) });
        await live.generate(ask);
        await live.generate({ ...ask, role: 'judge' });
        assert.deepEqual(live.requests.map(entry => [entry.role, entry.model, entry.answered]), [
            ['writer', pair.model, 'claude-opus-5-6-20261201'], ['judge', pair.judge, 'claude-sonnet-5-6-20261201'],
        ]);
        for (const [asked, answered, same] of [
            [pair.model, 'claude-opus-5-6', true], [pair.model, pair.model, true], [pair.model, 'claude-opus-5-5', false],
            [pair.model, 'claude-opus-5-60', false], [pair.model, pair.judge, false], [pair.model, '', false], [pair.model, null, false],
        ]) assert.equal(runner.sameModel(asked, answered), same, `${asked} ${answered}`);
    });

    it('stops when the answer comes from another model or does not say', async () => {
        for (const model of ['claude-sonnet-5-6', undefined]) {
            const live = createRecorder({ url: 'http://model.test/v1', key: KEY, budget: 3, ...pair, fetchImpl: async () => named('Yes.', model) });
            await assert.rejects(live.generate(ask), /answered, so this run stops/);
            await assert.rejects(live.generate(ask), /stopped: identity/);
            assert.deepEqual([live.stopped, live.sent], ['identity', 1]);
        }
    });

    it('rests each pattern on a fact that suits it, and no two on the same', () => {
        const facts = PATTERNS.map(pattern => evidenceOf(runner.fittingBuild(pattern)).map(fact => fact.id));
        assert.deepEqual(facts, [['the-scratches-are-not-bobbins'], ['kit-knew-the-surname'], ['the-van-slip'], ['one-grave-too-many'], ['hospital-is-fourteen-miles']]);
        assert.equal(parseArgs(['--case', 'testimony', '--evidence', 'fitting']).evidence, 'fitting');
    });

    it('checks the old scenes even when the fresh ones were not written, and counts both as misses', async () => {
        const from = record('epic.json', { build: writtenAhead('epic') });
        const live = chat(text => (/"q\d+": /.test(text) ? scriptJudge()(text) : '{}'), { budget: budgetOf({ case: 'scenes' }) });
        const rows = await CASES.scenes(live, { from });
        assert.deepEqual(rows.map(row => [row.name, row.passed, row.faults.length > 0]), [['c1s4', false, true], ['c1s5', false, true]]);
        assert.deepEqual(live.about.oldFaults.rows.map(row => [row.name, row.caught, row.unjudged]), Object.keys(runner.OLD_FAULTS).map(id => [id, false, undefined]));
        assert.equal(live.sent, 10);

        const lacking = writtenAhead('epic');
        delete lacking.parts.script.value.scenes.r2s5;
        await refusesUnsent('scenes', record('lacking.json', { build: lacking }), /does not hold the scenes this case needs: r2s5/);
    });

    it('asks its controls exactly as the game asks, and says everything their answers rest on', async () => {
        const live = chat(async text => (text.startsWith('Read only this:') ? smart(testimonyJudge)(text) : text.includes('"q1": ') ? testimonyCheckJudge()(text) : '{}'), { budget: budgetOf({ case: 'testimony' }) });
        await CASES.testimony(live, { evidence: 'fitting' });
        assert.deepEqual(live.about.controls.map(control => [control.name, control.expected]), [
            ['contradiction', 'no'], ['agreement', 'yes'], ['hearing-contradiction-holds', 'yes'], ['hearing-agreement-fails', 'no'], ['hearing-extra-conflict', 'yes'], ['hearing-wrong-pattern', 'no'],
        ]);
        const build = buildFromKamige(JSON.parse(fs.readFileSync(STORY_FILE, 'utf8')));
        const real = checkQuestions(build).flat().find(question => question.part === 'testimonies');
        const shown = step => {
            const text = live.requests.find(entry => entry.step.includes(step)).messages.at(-1).content;
            return { text, show: text.startsWith('Read only this:') ? asked(text).show : JSON.parse(text.match(/<data kind="question" key="q1">\n(.*)\n<\/data>/)[1]) };
        };
        for (const step of ['control-contradiction:', 'control-agreement:']) {
            const { text, show } = shown(step);
            assert.ok(text.includes(`- "q1": ${real.ask}`), 'the very question of the game');
            assert.deepEqual(Object.keys(show), Object.keys(real.show));
            assert.equal(show.speaker, 'Ada');
        }
        // A false statement about one night is only false beside evidence about that night.
        assert.match(shown('control-contradiction:').show.evidence, /at six that night\.$/);
        for (const step of ['hearing-contradiction-holds', 'hearing-extra-conflict', 'hearing-wrong-pattern']) {
            const { show } = shown(step);
            assert.equal(show['who speaks'], 'Ada');
            for (const entry of show['statements marked false']) assert.match(entry.evidence.fact + entry['what it reveals'], /at six that night\..*at six that night\.$/);
        }
    });
});
