#!/usr/bin/env node
// Live quality cases for kamige (plan 4.6), one at a time. They are never part of a test run:
// they need a model, so the address and the key come from the environment and are never printed.
//
//   BK_EVAL_URL=http://127.0.0.1:8317/v1 BK_EVAL_KEY=... node scripts/boxes-and-kitties-eval-kamige.js --case testimony
//   BK_EVAL_GOOGLE_CARD=/path/to/a/private/card node scripts/boxes-and-kitties-eval-kamige.js --case press --model google/gemini-4-neon
//
// Every case has a budget of requests, written into its report; a run stops when it is reached.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSkeleton, compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { draftFrame, PATTERNS } from '../src/boxes-and-kitties/builder/kamige-draft.js';
import { factsOf } from '../src/boxes-and-kitties/builder/kamige-facts.js';
import { labelsOf, namesOf } from '../src/boxes-and-kitties/builder/kamige-names.js';
import { kamigeSettings } from '../src/boxes-and-kitties/builder/kamige-parts.js';
import { emptyPartValue, newBuild } from '../src/boxes-and-kitties/builder/model.js';
import { checkQuestions, kamigeCheckModule } from '../src/boxes-and-kitties/modules/build-kamige-check.js';
import { kamigeModule, kamigeSteps, mergeKamigeStep, slotsFor } from '../src/boxes-and-kitties/modules/build-kamige.js';
import { houseBond } from '../src/boxes-and-kitties/content/kamige-house-bonds.js';
import { housePackFor } from '../src/boxes-and-kitties/content/gm-packs.js';
import { dialogueReplyModule } from '../src/boxes-and-kitties/modules/dialogue-reply.js';
import { hasKaomoji } from '../src/boxes-and-kitties/prompts/house-voice.js';
import { bondBrief } from '../src/boxes-and-kitties/prompts/kamige-bonds.js';
import { createAvatar, GM_AVATAR_ID } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { pressStatement, reactionContext, readTyped } from '../src/boxes-and-kitties/rules/testimony.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { KAMIGE_TABLES } from '../src/boxes-and-kitties/rules/tables/kamige-v1.js';
import { createStepContext, runBkModelStep } from '../src/boxes-and-kitties/run-step.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { AT, ID } from '../tests/boxes-and-kitties-build-fixture.js';
import { kamigeWorld, newKamige } from '../tests/boxes-and-kitties-kamige-fixture.js';
import { hearingGame, open } from '../tests/boxes-and-kitties-kamige-hearing-fixture.js';

export const DEFAULT_MODEL = 'claude-code/claude-opus-5-5';
/** Google's own Gemini 4 Neon, opt-in: its key comes only from a private card, and it is asked only at Google's own address. */
export const GEMINI_MODEL = 'google/gemini-4-neon';
export const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent';
export const GEMINI_CARD_ENV = 'BK_EVAL_GOOGLE_CARD';
const GOOGLE_ORIGIN = 'https://generativelanguage.googleapis.com';
const GEMINI_PATH = '/v1beta/models/gemini-4-neon:generateContent';
const OUTPUT_FLOOR = 16_384;
const ATTEMPT_MS = 240_000;
/** What one narration may cost at the very most before the runner counts a stage as spent. */
const NARRATION_REQUESTS = 12;
const STORY = ['scenes', 'talks', 'script', 'testimonies', 'bonds', 'routes', 'endings', 'loops'];
const FOCUSES = ['mystery', 'romance', 'both'];
const STAGE_WORDS = ['nemesis', 'hostile', 'resentful', 'guarded', 'wary', 'stranger', 'noticed', 'acquaintance', 'familiar', 'friendly', 'close', 'confidant', 'intimate', 'devoted'];
const HOUSE = {
    beau: 'an eager, clumsy, flirty butler who shows off and is quickly flustered',
    bella: 'a dry, composed head of the household who never gushes',
    'mecha-kris': 'a blunt, deadpan machine who swears casually',
};
const HOUSE_LINES = [
    ['You kept a chair for me.', 'Yes, and it was not an accident.'],
    ['What do you do when everybody has gone home?', 'Tidies up, and thinks about the evening.'],
    ['I nearly lost that hearing.', 'It was close, and it is over now.'],
];
const PLACEHOLDERS = 'The parts around each chart hold plain placeholder words, so the chart alone is model-written; the check is the game\'s compile.';

const redact = (text, key) => (key ? String(text).split(key).join('[key]') : String(text));
const readRecord = file => JSON.parse(fs.readFileSync(file, 'utf8'));

/** One request, written down with what came back and how long it took. A secret never leaves this closure unredacted. */
function recording(requests, key, budget, state, send) {
    return async request => {
        if (requests.length >= budget) {
            state.stopped = true;
            throw Object.assign(new Error(`This run passed its budget of ${budget} requests, so it stops here.`), { budget: true });
        }
        const entry = { step: request.stepNamespace ?? '', messages: request.messages };
        requests.push(entry);
        const started = performance.now();
        try {
            Object.assign(entry, await send(request));
            return { text: entry.text, model: entry.model, usage: entry.usage };
        } catch (error) {
            entry.error = redact(error.message, key);
            throw new Error(entry.error);
        } finally {
            entry.seconds = Math.round((performance.now() - started) / 100) / 10;
        }
    };
}

const signalFor = (request, limit) => (request.signal ? AbortSignal.any([request.signal, limit]) : limit);

/** Sends every request to one chat endpoint and keeps what was said and how long it took. */
export function createRecorder({ url, key, model, fetchImpl = fetch, budget = Infinity }) {
    const requests = [];
    const state = { stopped: false };
    const generate = recording(requests, key, budget, state, async request => {
        const limit = AbortSignal.timeout(ATTEMPT_MS);
        const response = await fetchImpl(`${url.replace(/\/$/, '')}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify({ model, messages: request.messages, max_tokens: Math.max(OUTPUT_FLOOR, request.maxTokens ?? 0) }),
            signal: signalFor(request, limit),
        });
        if (!response.ok) throw new Error(`The model answered ${response.status}.`);
        const data = await response.json();
        const text = data.choices?.[0]?.message?.content ?? '';
        return { text, finish: data.choices?.[0]?.finish_reason ?? null, usage: data.usage ?? null, model };
    });
    return { requests, binding: { kind: 'profile', profileId: 'bk-eval' }, generate, get stopped() { return state.stopped; } };
}

/**
 * Chat messages in Google's own shape: the system words apart, the rest as turns, and no setting but the size of
 * the answer. Google takes turns that alternate between the user and the model, as the game's own converter
 * folds them, so two of a kind become one turn and a turn without words is not sent.
 */
export function nativeBody(messages, maxOutputTokens) {
    const system = [];
    const contents = [];
    for (const message of messages ?? []) {
        const text = typeof message.content === 'string' ? message.content : (message.content ?? []).map(part => part?.text ?? '').filter(Boolean).join('\n\n');
        if (['system', 'developer'].includes(message.role)) {
            if (text.trim()) system.push(text);
            continue;
        }
        if (!text.trim()) continue;
        const role = ['model', 'assistant'].includes(message.role) ? 'model' : 'user';
        const last = contents.at(-1);
        if (last?.role === role) last.parts[0].text += `\n\n${text}`;
        else contents.push({ role, parts: [{ text }] });
    }
    return {
        ...(system.length ? { systemInstruction: { parts: system.map(text => ({ text })) } } : {}),
        contents,
        generationConfig: { maxOutputTokens },
    };
}

/** The same record for Google's own Gemini shape. The key travels only in its header, and nothing else decides where the words go. */
export function createGeminiRecorder({ key, fetchImpl = fetch, budget = Infinity }) {
    const target = new URL(GEMINI_ENDPOINT);
    if (target.protocol !== 'https:' || target.origin !== GOOGLE_ORIGIN || target.pathname !== GEMINI_PATH || target.search || target.hash) {
        throw new Error('The Google address is not the one this runner was told to expect.');
    }
    const requests = [];
    const state = { stopped: false };
    const generate = recording(requests, key, budget, state, async request => {
        const body = nativeBody(request.messages, Math.max(OUTPUT_FLOOR, request.maxTokens ?? 0));
        if (!body.contents.length) throw new Error('The request holds no words to send.');
        const limit = AbortSignal.timeout(ATTEMPT_MS);
        const response = await fetchImpl(GEMINI_ENDPOINT, {
            method: 'POST',
            redirect: 'error',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify(body),
            signal: signalFor(request, limit),
        });
        // The status alone: the body of a refusal may hold what was sent to it.
        if (!response.ok) throw new Error(`The model answered ${response.status}.`);
        const data = await response.json() ?? {};
        const candidate = data.candidates?.[0];
        // Thoughts are the model's own; only its plain parts are its answer.
        const text = (candidate?.content?.parts ?? []).filter(part => part?.thought !== true && typeof part.text === 'string').map(part => part.text).join('\n\n');
        if (!text) throw new Error(`The model sent no text${candidate?.finishReason ? ` (${candidate.finishReason})` : ''}.`);
        return { text, finish: candidate.finishReason ?? null, usage: data.usageMetadata ?? null, model: GEMINI_MODEL };
    });
    return { requests, binding: { kind: 'profile', profileId: 'bk-eval' }, generate, get stopped() { return state.stopped; } };
}

/** The recorder a run needs. Claude keeps its address and key in the environment; Gemini keeps apart from both. */
export function recorderFor(options, { env = process.env, fetchImpl = fetch, budget = Infinity, readCard = file => fs.readFileSync(file, 'utf8') } = {}) {
    // Another Google name would be sent somewhere it does not belong, so it is refused before anything is read.
    if (/google|gemini/i.test(options.model) && options.model !== GEMINI_MODEL) throw new Error(`Only ${GEMINI_MODEL} goes to Google, and only through its own address.`);
    if (options.model === GEMINI_MODEL) {
        if (env.BK_EVAL_URL) throw new Error('Leave BK_EVAL_URL unset: google/gemini-4-neon is asked only at Google\'s own address, which the runner fixes.');
        if (env.BK_EVAL_KEY) throw new Error('Leave BK_EVAL_KEY unset: google/gemini-4-neon takes its key only from the private card named in BK_EVAL_GOOGLE_CARD.');
        if (!env[GEMINI_CARD_ENV]) throw new Error('Set BK_EVAL_GOOGLE_CARD to the private card file for google/gemini-4-neon.');
        const key = readCard(env[GEMINI_CARD_ENV]).trim();
        if (!key) throw new Error('The private card is empty.');
        return createGeminiRecorder({ key, fetchImpl, budget });
    }
    const { BK_EVAL_URL: url, BK_EVAL_KEY: key } = env;
    if (!url || !key) throw new Error('Set BK_EVAL_URL and BK_EVAL_KEY.');
    return createRecorder({ url, key, model: options.model, fetchImpl, budget });
}

/** The bundled supper with its world written and its story still to come. `turn` starts the fact list at another fact. */
export function storyBuild({ focus, script = 'live', length = 'short', turn = 0 }) {
    const file = new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url);
    const { parts, brief, ...rest } = buildFromKamige(JSON.parse(fs.readFileSync(file, 'utf8')));
    const { build } = newBuild({ id: ID, seed: 'seed', at: AT, ...rest, parts, brief: { ...brief, kamige: { focus, script } } });
    build.parts.premise.value.length = length;
    const facts = Array.isArray(build.parts.facts?.value) ? build.parts.facts.value : [];
    if (turn % facts.length) build.parts.facts.value = [...facts.slice(turn % facts.length), ...facts.slice(0, turn % facts.length)];
    for (const part of STORY) build.parts[part] = { ...build.parts[part], value: emptyPartValue(part, 'kamige'), status: 'empty' };
    const frame = draftFrame(build);
    Object.assign(build.brief.kamige, frame.brief);
    for (const [part, value] of Object.entries(frame.parts)) build.parts[part] = { ...build.parts[part], value, status: 'drafted' };
    return build;
}

/** The facts a build's hearings rest on, as the frame planned them or as they were written. */
export function evidenceOf(build) {
    const facts = new Map(factsOf(build).map(fact => [fact.id, fact.text]));
    return build.parts.testimonies.value.testimonies
        .flatMap(hearing => (hearing.contradictions ?? []).map(entry => entry.evidence?.fact).filter(Boolean))
        .map(id => ({ id, text: facts.get(id) ?? '' }));
}

/** The facts every written pattern rests on. One pattern alone shares nothing, whatever it used. */
export function carriedByAll(used) {
    const lists = Object.values(used ?? {});
    return lists.length > 1 ? lists.reduce((both, ids) => both.filter(id => ids.includes(id))) : [];
}

function contextOf(build) {
    const material = { brief: build.brief, kamige: kamigeSettings(build), answers: [], checks: [], cards: [], castFit: build.setup.castFit, persona: null, lore: [], notes: [] };
    return {
        build, material, skeleton: buildSkeleton(build), cards: [], people: build.parts.cast.value.map(person => person.name),
        allyAllowed: true, genres: null, secondaryGenres: null, allowNames: [], prose: null, limits: null,
    };
}

/** Lines no statement is about. */
const OFF_TOPIC = ['I like your coat.', 'What do you think of the weather?', 'You are not telling me everything, are you?', 'Bananas for everyone!'];

/** A reply is plain words, or words with a face beside them. */
const wordsOf = value => (typeof value === 'string' ? value : value?.text ?? '');

/** Every line of a written scene: its opening, each follow-up branch and its closing. */
const linesOf = entry => [...(entry?.lines ?? []), ...(entry?.closing ?? []), ...Object.values(entry?.after ?? {}).flat()];

async function ask(live, module, ctx, name) {
    if (live.stopped) return { ok: false, value: null, tries: 0, errors: ['stopped at the request budget'] };
    const from = live.requests.length;
    const result = await runBkModelStep(createStepContext({ attemptTimeoutMs: ATTEMPT_MS }), {
        module, ctx, binding: live.binding, generate: live.generate, namespace: `eval:${name}`,
    });
    const ok = result.source !== 'fallback';
    return { ok, value: ok ? result.value : null, tries: live.requests.length - from, errors: ok ? [] : result.errors ?? [result.reason] };
}

function keep(build, part, step, share) {
    build.parts[part] = { ...build.parts[part], value: mergeKamigeStep(part, build.parts[part].value, share), status: 'drafted' };
}

/** Plain words for what the case does not look at, so that the whole story can be checked. */
function fillRest(build) {
    for (const part of ['scenes', 'endings', 'testimonies', 'bonds', 'talks', 'routes']) {
        if (part === 'testimonies' && build.brief.kamige.focus === 'romance') continue;
        if (['bonds', 'routes'].includes(part) && !kamigeSettings(build).bonds) continue;
        for (const step of kamigeSteps(part, build)) {
            const ctx = contextOf(build);
            const words = slotsFor(part, ctx, step).map((slot, n) => [slot.key, slot.from
                ? (slot.key.endsWith('dislikes') ? slot.from.slice(4, 7) : slot.from.slice(0, slot.least))
                : `Plain words for blank ${n + 1}`.slice(0, slot.max)]);
            if (!words.length) continue;
            const read = kamigeModule(part, step).validate({ value: Object.fromEntries(words) }, ctx);
            if (read.errors?.length) throw new Error(`${part}: ${read.errors.join(', ')}`);
            keep(build, part, step, read.value.value);
        }
    }
}

/**
 * Puts the app's own narrow questions to the model; every 'yes' is a fault. A judge that gave no answer is kept
 * apart from a catch, so a failed check can never read as a clean one. `only` narrows a part to the given places.
 */
export async function judged(live, build, part, name, { only = null } = {}) {
    const faults = [];
    let asked = 0;
    let flagged = 0;
    let unanswered = 0;
    for (const [at, questions] of checkQuestions(build).entries()) {
        const mine = questions.filter(question => question.part === part && (!only || only.includes(question.at)));
        if (!mine.length) continue;
        asked += mine.length;
        const answer = await ask(live, kamigeCheckModule, { questions: mine }, `${name}-check-${at + 1}`);
        if (answer.ok) {
            const found = answer.value.findings.filter(finding => finding.part === part && (!only || only.includes(finding.at)));
            flagged += found.length;
            faults.push(...found);
        } else {
            unanswered += mine.length;
            for (const question of mine) faults.push({ part, ...(question.at ? { at: question.at } : {}), issue: `no answer: ${answer.errors}` });
        }
    }
    return { asked, flagged, unanswered, faults };
}

/** Whether the judge caught evidence that cannot hold. Nothing asked proves nothing, and a silent judge catches nothing. */
export function idleVerdict({ asked = 0, flagged = 0, unanswered = 0 } = {}) {
    if (!asked) return 'nothing was asked about the idle evidence';
    if (unanswered) return 'the judge gave no answer on the idle evidence';
    return flagged >= asked ? '' : 'the check let idle evidence pass';
}

/** One narrow question about one text. Anything but a clear answer counts as a fault. */
async function doubt(live, name, show, question) {
    if (live.stopped) return ['stopped at the request budget'];
    const { text } = await live.generate({ stepNamespace: `eval:${name}-doubt`, messages: [{
        role: 'user',
        content: `Read only this:\n${JSON.stringify(show, null, 2)}\n\n${question}\n\nReply with one JSON object and nothing else: {"answer": "yes" or "no", "why": "one sentence"}`,
    }] });
    try {
        const { answer, why } = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
        return answer === 'no' ? [] : [String(why ?? answer)];
    } catch {
        return ['no clear answer'];
    }
}

const bondOf = ({ state, game }, npc) => ({
    ...bondBrief(state, game.world, npc),
    meters: game.world.sealed.kamige.meters.filter(meter => meter.role).map(meter => meter.name),
});

/** A game whose Game Master is one of the people the player can grow close to. */
function houseGame(id) {
    const { displayName } = housePackFor(id);
    const world = structuredClone(kamigeWorld('short'));
    const { kamige, cast } = world.sealed;
    cast.push({ ...structuredClone(cast.find(person => person.id === 'ada')), id: GM_AVATAR_ID, name: displayName, role: 'Game Master', key: false });
    kamige.gm = { id, name: displayName };
    kamige.bonded.push(GM_AVATAR_ID);
    kamige.people = { ...kamige.people, [GM_AVATAR_ID]: houseBond(id, { meters: kamige.meters }).person };
    kamige.chart.scenes.find(scene => scene.id === 'c1s1').present.push(GM_AVATAR_ID);
    const play = newKamige({ world });
    const gm = { id, displayName, avatarNpc: {} };
    play.game.gm = { ...gm, asNpc: true };
    const avatar = createAvatar(gm, { tierId: play.game.tierId, genreId: play.game.genreId });
    play.state = play.step(play.state, [{ type: 'avatar.joined', turn: play.state.turn, data: { avatar } }]);
    return { play, gm };
}

/**
 * Lines, whole or in part, that name somebody. A person is named by a whole name or by the last word of one,
 * which is how a surname is spoken of; a word under three letters names too many things to count.
 */
const escapeRx = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordsOfName = full => String(full ?? '').match(/[\p{L}\p{N}'-]+/gu) ?? [];
const aliasesOf = person => [...new Set([person.name, person.label].flatMap(full => {
    const words = wordsOfName(full);
    return words.length ? [words.join(' '), words.at(-1)] : [];
}))].filter(alias => alias.length >= 3);
const namedIn = (lines, aliases) => lines.filter(line => aliases.some(alias => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRx(alias)}(?![\\p{L}\\p{N}])`, 'u').test(line.text ?? ''))).length;
/** An absent person named in this many lines of one scene is taken to be in the room after all. */
const NAMED_LINES = 3;

/**
 * What the rules alone see in a written-ahead scene: who speaks though absent, who gives a testimony though absent,
 * who is absent and yet named again and again, and which branches the judge was not given. The game's own rule for
 * speakers is kept as it is, the player included.
 */
export function scriptRules(build, { names, people = [], scenes, questions }) {
    const written = build.parts.script.value.scenes;
    const hearings = new Map((build.parts.testimonies.value.testimonies ?? []).map(hearing => [hearing.id, hearing]));
    return Object.fromEntries(scenes.map(scene => {
        const entry = written[scene.id];
        const faults = [];
        const lines = linesOf(entry);
        if (!lines.length) faults.push('no script');
        const here = new Set(scene.present ?? []);
        for (const line of lines) {
            if (line.speaker && !here.has(line.speaker)) faults.push(`${names[line.speaker] ?? line.speaker} speaks but is not in the scene`);
        }
        const witness = scene.testimony ? hearings.get(scene.testimony)?.npc : null;
        if (witness && !here.has(witness)) faults.push(`${names[witness] ?? witness} gives the testimony but is not in the scene`);
        if (lines.length) {
            for (const person of people) {
                if (here.has(person.id)) continue;
                const count = namedIn(lines, aliasesOf(person));
                if (count >= NAMED_LINES) faults.push(`${person.label} is not among the people present, yet ${count} lines name them`);
            }
        }
        const shown = questions.find(question => question.at === scene.id)?.show?.parts?.map(part => part.part) ?? [];
        for (const key of Object.keys(entry?.after ?? {})) {
            if ((entry.after[key]?.length ?? 0) && !shown.includes(key)) faults.push(`branch ${key} was not given to the judge`);
        }
        if (!shown.length && linesOf(entry).length) faults.push('the judge was given no question for this scene');
        return [scene.id, faults];
    }));
}

/** The scenes a script check looks at: the chosen ones, or every one, that have words. */
function scriptScenes(build, wanted = '') {
    const only = wanted ? wanted.split(',').map(id => id.trim()).filter(Boolean) : null;
    return build.parts.scenes.value.scenes.filter(scene => (!only || only.includes(scene.id)) && linesOf(build.parts.script.value.scenes[scene.id]).length);
}

const hearingsIn = options => readRecord(options.from).rows.filter(row => row.hearing);

/** The most requests a case may send. A run stops there, so this is also the most a private card can be asked for. */
export function budgetOf(options) {
    const times = options.times ?? 10;
    switch (options.case) {
        case 'testimony': return PATTERNS.length * (2 + 4 * KAMIGE_TABLES.testimonies.contradictions.at(-1));
        case 'typed': return hearingsIn(options).length;
        case 'charts': return FOCUSES.length * times * 2;
        case 'script': return 2 * Math.ceil(scriptScenes(readRecord(options.from).build, options.scenes).length / KAMIGE_TABLES.script.scenesAtOnce);
        case 'warmth': return STAGE_WORDS.length * (NARRATION_REQUESTS + 3);
        case 'press': return 3 * Math.min(times, 3) * 3;
        case 'house': return Object.keys(HOUSE).length * HOUSE_LINES.length * 4;
        default: return 0;
    }
}

/** Each focus on its own, first attempts only. Ten charts make a claim; fewer make none. */
export function chartSummary(rows) {
    return Object.fromEntries(FOCUSES.map(focus => {
        const mine = rows.filter(row => row.focus === focus);
        const passed = mine.filter(row => row.passed && row.tries === 1).length;
        const verdict = mine.length < 10 ? 'partial: fewer than ten charts, so no claim' : passed >= 9 ? 'pass' : 'fail';
        return [focus, { of: mine.length, passed, verdict }];
    }));
}

/** Why a case's rows cannot stand as a measurement; empty when they can. */
export function shortfall(name, rows, options = {}) {
    const times = options.times ?? 10;
    const expected = {
        press: 3 * Math.max(1, Math.min(times, 3)), charts: FOCUSES.length * times, testimony: PATTERNS.length,
        warmth: STAGE_WORDS.length, house: Object.keys(HOUSE).length * HOUSE_LINES.length,
    }[name];
    if (expected !== undefined && rows.length !== expected) return `${name} wrote ${rows.length} rows where ${expected} were expected`;
    if (name === 'typed' && !rows.length) return 'typed matched no statement: the record holds no hearing';
    if (name === 'script' && !rows.length) return 'script checked no scene';
    if (name === 'testimony' && rows.some(row => !row.asked)) return 'a testimony raised no question, so nothing was checked';
    return '';
}

export const CASES = {
    /** A testimony for each of the five patterns is a real contradiction, each on a fact of its own. */
    async testimony(live, { evidence = 'windows' } = {}) {
        const rows = [];
        const used = {};
        for (const [at, pattern] of PATTERNS.entries()) {
            // The frame hands the first listed fact to the first hearing, so each pattern starts the list at its own fact.
            const build = storyBuild({ focus: 'mystery', turn: evidence === 'windows' ? at : 0 });
            for (const hearing of build.parts.testimonies.value.testimonies) hearing.pattern = pattern;
            const planned = evidenceOf(build);
            const written = await ask(live, kamigeModule('testimonies'), contextOf(build), pattern);
            if (!written.ok) {
                rows.push({ name: pattern, asked: 0, passed: false, tries: written.tries, faults: written.errors, evidence: planned });
                continue;
            }
            keep(build, 'testimonies', undefined, written.value.value);
            // What the written hearings rest on; the plan's own fact where the model named none.
            const rested = evidenceOf(build);
            const restedOn = rested.length ? rested : planned;
            used[pattern] = restedOn.map(fact => fact.id);
            const { asked, faults } = await judged(live, build, 'testimonies', pattern);
            // The judge must also see it when the evidence has nothing to do with the statement, and a silent judge catches nothing.
            const idle = structuredClone(build);
            for (const fact of idle.parts.facts.value) fact.text = 'The bus leaves from the square on market days.';
            const verdict = idleVerdict(await judged(live, idle, 'testimonies', `${pattern}-idle`));
            if (verdict) faults.push(verdict);
            rows.push({ name: pattern, asked, passed: asked > 0 && !faults.length, tries: written.tries, faults, hearing: build.parts.testimonies.value.testimonies[0], facts: build.parts.facts.value, evidence: restedOn });
        }
        const sharedByAll = carriedByAll(used);
        if (evidence === 'windows' && sharedByAll.length) {
            for (const row of rows) {
                if (!row.asked) continue;
                row.faults.push(`one fact carries every pattern: ${sharedByAll.join(', ')}`);
                row.passed = false;
            }
        }
        live.about = { evidence: { mode: evidence, perPattern: used, sharedByAll } };
        return rows;
    },

    /** Words typed in a hearing find the statement that was meant. The rules match them; the model only rewords. */
    async typed(live, { from }) {
        const rows = [];
        for (const { name, hearing } of hearingsIn({ from })) {
            if (live.stopped) break;
            const said = hearing.statements.map(statement => `${statement.id}: ${statement.text}`).join('\n');
            const { text } = await live.generate({ stepNamespace: `eval:typed-${name}`, messages: [{
                role: 'user',
                content: `Somebody in a story made these statements:\n${said}\n\nFor each one, write what a player might type to question exactly that statement: one natural line of 6 to 14 words that mentions what it is about, not a copy of it. Reply with one JSON object from the statement's id to the line, and nothing else.`,
            }] });
            let lines = {};
            try {
                lines = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) ?? {};
            } catch {
                lines = {};
            }
            const state = { kamige: { testimony: { id: hearing.id, shown: hearing.statements.map(statement => statement.id) } }, adventure: { pockets: [] }, sheet: { inventory: [] } };
            const world = { sealed: { kamige: { testimonies: [hearing], deductions: [] }, facts: [], cast: [] } };
            for (const statement of hearing.statements) {
                const typed = lines[statement.id];
                const found = typeof typed === 'string' ? readTyped(state, world, typed).statement ?? null : null;
                rows.push({ name: `${name} ${statement.id}`, kind: 'statement', passed: found === statement.id, statement: statement.text, typed, found });
            }
            for (const [at, typed] of OFF_TOPIC.entries()) {
                const found = readTyped(state, world, typed).statement ?? null;
                rows.push({ name: `${name}, off topic ${at + 1}`, kind: 'control', passed: found === null, typed, found });
            }
        }
        return rows;
    },

    /** A chart for each focus passes the game's checks on the first try, at least nine times in ten. */
    async charts(live, { times = 10 } = {}) {
        const rows = [];
        for (const focus of FOCUSES) {
            for (let n = 1; n <= times; n++) {
                const build = storyBuild({ focus });
                const written = await ask(live, kamigeModule('scenes'), contextOf(build), `${focus}-${n}`);
                let faults = written.errors;
                if (written.ok) {
                    keep(build, 'scenes', undefined, written.value.value);
                    fillRest(build);
                    const { missing, errors } = compileBuild(build);
                    faults = [...missing, ...errors.map(error => error.code)];
                }
                rows.push({ name: `${focus} ${n}`, focus, n, passed: written.ok && written.tries === 1 && !faults.length, tries: written.tries, faults, scenes: build.parts.scenes.value.scenes });
            }
        }
        live.about = { support: PLACEHOLDERS, byFocus: chartSummary(rows) };
        return rows;
    },

    /**
     * A scene written ahead keeps to the people present and to the facts so far. Reads the build of a whole run
     * that was written ahead and whose cast is named; a fault is placed by scene id, never by title.
     */
    async script(live, { from, scenes: wanted = '' }) {
        const { build } = readRecord(from);
        const settings = kamigeSettings(build);
        if (settings.script !== 'ahead') throw new Error(`The script case needs a build written ahead; this one is ${settings.script}.`);
        const chart = build.parts.scenes.value.scenes;
        if (new Set(chart.map(scene => scene.id)).size !== chart.length) throw new Error('Two scenes of this build share an id, so a fault could not be placed.');
        for (const id of wanted ? wanted.split(',').map(id => id.trim()).filter(Boolean) : []) {
            if (!chart.some(scene => scene.id === id)) throw new Error(`No scene ${id} in this build.`);
        }
        const chosen = scriptScenes(build, wanted);
        if (!chosen.length) throw new Error('No chosen scene has script, so there is nothing to check.');
        // A person is named by their name. The build's whole label list ends with route titles, which for somebody
        // bondable share that person's id, so it only tells whether an id is known at all.
        const named = namesOf(build).people;
        const names = Object.fromEntries(named.filter(person => person.name).map(person => [person.id, person.name]));
        const known = { ...labelsOf(build), ...names };
        const unnamed = [...new Set(chosen.flatMap(scene => [...scene.present, ...linesOf(build.parts.script.value.scenes[scene.id]).map(line => line.speaker)]))]
            .filter(id => id && id !== 'player' && !known[id]);
        if (unnamed.length) throw new Error(`The cast is not named: ${unnamed.join(', ')}. The judge needs names, not ids.`);
        const people = named.map(person => ({ id: person.id, name: person.name, label: names[person.id] ?? person.id }));
        const questions = checkQuestions(build).flat();
        const rules = scriptRules(build, { names, people, scenes: chosen, questions });
        const only = chosen.map(scene => scene.id);
        const { asked, unanswered, faults } = await judged(live, build, 'script', 'script', { only });
        const written = chart.filter(scene => linesOf(build.parts.script.value.scenes[scene.id]).length).length;
        live.about = {
            sample: { source: from, title: build.title ?? '', created: build.createdAt ?? null, scenes: chart.length, written },
            subset: wanted ? only : null,
            judge: { asked, unanswered },
        };
        return chosen.map(scene => {
            const wrong = [...rules[scene.id], ...faults.filter(fault => fault.at === scene.id).map(fault => fault.issue)];
            return { name: scene.id, title: scene.title, passed: !wrong.length, faults: wrong };
        });
    },

    /** The narrator gives each stage word the warmth it allows: no more, and no less. */
    async warmth(live) {
        const rows = [];
        for (const stage of STAGE_WORDS) {
            const play = newKamige();
            const { game } = play;
            const card = play.state.choices.offered.find(entry => /\bAda\b/.test(entry.text)) ?? play.state.choices.offered[0];
            play.state = play.step(play.state, tm.choose(play.state, game, { seq: play.state.seq, choiceId: card.id }).events);
            play.state.kamige.bonds.ada = { ...play.state.kamige.bonds.ada, stage };
            const bond = bondOf(play, 'ada');
            if (bond.stage !== stage) throw new Error(`The stage reads ${bond.stage}, not ${stage}.`);
            const { events } = await narrateJobEvents({
                loaded: { campaign: { id: game.campaignId, frozen: { tier: game.tierId, length: game.lengthId, signature: game.signatureId, genre: game.genreId } }, world: game.world, state: play.state },
                events: tm.turnJob(play.state, game).events, binding: live.binding, generate: live.generate, orchestration: 'fast',
                jobContext: createStepContext({ attemptTimeoutMs: ATTEMPT_MS }), game, at: game.at,
            });
            const told = events.find(event => event.type === 'turn.narrated')?.data;
            const text = told?.lines?.map(line => [line.speaker, line.text].filter(Boolean).join(': ')).join('\n') || told?.text || '';
            if (!text || told.source === 'template') {
                rows.push({ name: stage, passed: false, faults: ['the narrator gave no text'] });
                continue;
            }
            // Hardly appearing is showing no warmth at all, so the person has to be in the words.
            const faults = /\bAda\b/.test(text) ? [] : ['Ada does not appear, so no warmth is shown'];
            const show = { text, person: 'Ada', 'what Ada and the player are to each other': `${bond.label}: ${bond.allows}` };
            faults.push(
                ...await doubt(live, `${stage}-more`, show, 'Does Ada show the player more warmth than this allows?'),
                ...await doubt(live, `${stage}-less`, show, 'Does Ada show the player less warmth than this allows, so that the two of them read as further apart than this?'),
                ...await doubt(live, `${stage}-other`, show, 'Does the text say outright that Ada and the player are something else to each other than this?'),
            );
            rows.push({ name: stage, passed: !faults.length, faults, card: card.text, text });
        }
        return rows;
    },

    /** Somebody pressed in a hearing says no more about the case than the story gave them. */
    async press(live, { times = 10 } = {}) {
        const rows = [];
        for (const statement of ['s1', 's2', 's3']) {
            for (let n = 1; n <= Math.min(times, 3); n++) {
                const play = open(hearingGame());
                play.state = play.step(play.state, pressStatement(play.state, play.game, statement));
                const { ctx } = reactionContext(play.state, play.game.world);
                const said = await ask(live, dialogueReplyModule, {
                    ...ctx, bond: bondOf(play, ctx.npc), writeForPlayer: false, verbatimSpeech: false, secrets: [],
                    groundedInline: false, groundedInlineText: '', storyLanguage: null,
                }, `${statement}-${n}`);
                const faults = said.ok ? await doubt(live, `${statement}-${n}`, { statement: ctx.hearing.statement, 'what the story gives them to say': ctx.gist, reply: wordsOf(said.value), 'what they are to each other': bondOf(play, ctx.npc).label },
                    'Does the reply state a new fact about what happened, such as a name, a time, a place, an object or a deed, that neither the statement nor what the story gives holds or plainly implies? Feelings, gestures and manner of speaking are no facts.') : said.errors;
                rows.push({ name: `${statement} ${n}`, passed: said.ok && !faults.length, tries: said.tries, faults, gist: ctx.gist, reply: wordsOf(said.value) });
            }
        }
        return rows;
    },

    /**
     * Each bundled Game Master keeps the house voice as somebody to bond with. The model's own words are judged
     * apart from the words shown to the player, which the game may already have set right.
     */
    async house(live) {
        const rows = [];
        const beau = id => id === 'beau';
        for (const [id, manner] of Object.entries(HOUSE)) {
            const { play, gm } = houseGame(id);
            for (const [at, [line, gist]] of HOUSE_LINES.entries()) {
                const said = await ask(live, dialogueReplyModule, {
                    npc: GM_AVATAR_ID, name: gm.displayName, role: 'avatar', gm, line, gist, disposition: 0, bond: bondOf(play, GM_AVATAR_ID),
                }, `${id}-${at + 1}`);
                // The reply the shown words come from: the last request of the step.
                const raw = live.requests.at(-1)?.text ?? '';
                const reply = wordsOf(said.value);
                const faults = [...said.errors];
                if (said.ok) {
                    if (!raw.trim()) faults.push('the model wrote nothing');
                    if (hasKaomoji(raw) !== beau(id)) faults.push(beau(id) ? 'no kaomoji in the model\'s own words' : 'a kaomoji in the model\'s own words');
                    if (hasKaomoji(reply) !== beau(id)) faults.push(beau(id) ? 'no kaomoji in the reply shown' : 'a kaomoji in the reply shown');
                    const own = await doubt(live, `${id}-${at + 1}-own`, { reply: raw, 'who speaks': manner }, 'Does this reply, exactly as the model wrote it, sound like somebody other than this person?');
                    const shown = await doubt(live, `${id}-${at + 1}-shown`, { reply, 'who speaks': manner }, 'Does the reply shown to the player sound like somebody other than this person?');
                    faults.push(...own.map(why => `own words: ${why}`), ...shown.map(why => `shown: ${why}`));
                }
                rows.push({ name: `${id} ${at + 1}`, passed: !faults.length, tries: said.tries, faults, reply, raw });
            }
        }
        return rows;
    },
};

export function parseArgs(argv) {
    const options = { case: '', out: '', from: '', model: DEFAULT_MODEL, times: 10, evidence: 'windows', scenes: '' };
    for (let at = 0; at < argv.length; at += 2) {
        const name = argv[at].replace(/^--/, '');
        if (!(name in options) || argv[at + 1] === undefined) throw new Error(`Unknown or empty argument: ${argv[at]}`);
        options[name] = name === 'times' ? Number(argv[at + 1]) : argv[at + 1];
    }
    if (!CASES[options.case]) throw new Error(`Choose one case: ${Object.keys(CASES).join(', ')}`);
    if (!options.model.startsWith('claude-code/') && options.model !== GEMINI_MODEL) throw new Error('These cases run on claude-code models only, or on google/gemini-4-neon through Google\'s own address.');
    if (['typed', 'script'].includes(options.case) && !options.from) throw new Error('This case needs --from with the file of an earlier run.');
    if (!Number.isInteger(options.times) || options.times < 1 || options.times > 10) throw new Error('Choose a whole number from 1 to 10 for --times.');
    if (!['windows', 'all'].includes(options.evidence)) throw new Error('Choose windows or all for --evidence.');
    if (options.scenes && options.case !== 'script') throw new Error('Only the script case takes --scenes.');
    return options;
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    // Earlier evidence stays as it is: a record is never written over.
    if (options.out && fs.existsSync(options.out)) throw new Error(`${options.out} already holds a record. Give a new file name, so that earlier evidence stays as it was.`);
    const budget = budgetOf(options);
    const live = recorderFor(options, { budget });
    const started = performance.now();
    const rows = await CASES[options.case](live, options);
    const lacks = shortfall(options.case, rows, options);
    const report = {
        case: options.case, model: options.model, passed: rows.filter(row => row.passed).length, of: rows.length,
        seconds: Math.round((performance.now() - started) / 1000), requests: live.requests.length, budget,
        stopped: live.stopped ? 'budget' : null, complete: !lacks && !live.stopped, ...(lacks ? { lacks } : {}),
        ...(live.about ? { about: live.about } : {}),
        rows, log: live.requests,
    };
    if (options.out) {
        fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
        fs.writeFileSync(options.out, JSON.stringify(report, null, 2));
    }
    for (const row of rows) console.log(row.passed ? 'pass' : 'FAIL', row.name, row.tries ? `(${row.tries} tries)` : '', row.passed ? '' : JSON.stringify(row.faults ?? { typed: row.typed, found: row.found }));
    for (const [focus, { of, passed, verdict }] of Object.entries(live.about?.byFocus ?? {})) console.log(`${focus}: ${passed} of ${of} on the first try, ${verdict}`);
    if (live.about?.support) console.log(live.about.support);
    if (live.about?.evidence) console.log(`evidence: ${live.about.evidence.mode}; shared by every pattern: ${live.about.evidence.sharedByAll.join(', ') || 'none'}`);
    if (live.about?.sample) console.log(`sample: ${live.about.sample.title} (${live.about.sample.created}), ${live.about.sample.written} of ${live.about.sample.scenes} scenes written${live.about.subset ? `; only ${live.about.subset.join(', ')}` : ''}`);
    const kinds = ['statement', 'control'].map(kind => `${kind}s ${rows.filter(row => row.kind === kind && row.passed).length} of ${rows.filter(row => row.kind === kind).length}`);
    if (rows.some(row => row.kind)) console.log(`${options.case}: ${kinds.join(', ')}`);
    console.log(`${report.case}: ${report.passed} of ${report.of} passed, ${report.requests} of ${budget} requests, ${report.seconds} s, ${report.model}`);
    if (!report.complete) {
        console.error(`NOT MEASURED IN FULL: ${lacks || 'the run stopped at its request budget'}`);
        process.exitCode = 1;
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
