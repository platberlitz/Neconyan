#!/usr/bin/env node
// Live quality cases for kamige (plan 4.6), one at a time. They are never part of a test run: they need a model,
// so the address and the key come from the environment and are never printed. claude-code is the default provider;
// Google is chosen case by case with --provider google, and the two never share an address, a key or a run.
//
//   BK_EVAL_URL=http://127.0.0.1:8317/v1 BK_EVAL_KEY=... node scripts/boxes-and-kitties-eval-kamige.js --case testimony
//   BK_EVAL_GOOGLE_CARD=/path/to/a/private/card node scripts/boxes-and-kitties-eval-kamige.js --case press --provider google
//
// What every run holds to:
// - Fail closed. A refusal (a status other than 200, a blocked answer), a timeout, a lost connection, a reply that is
//   not the transport's own JSON or an answer that carries the key stops the run at that request. Nothing is retried:
//   a step's repair, rewrite or fallback attempt is refused before it is sent, and that sample fails on its own.
// - No secret leaves. An answer that holds the key is withheld whole, metadata included, before it is recorded,
//   printed, judged or written. The report goes to a new private file (0600) and never over an earlier one.
// - One fresh sample at a time. A judgement needs the JSON shape asked for; anything else leaves the row unjudged
//   and the measurement incomplete.
// - Controls with known answers go first; a judge that misses one stops the run before anything is measured.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { buildSkeleton, bundledOrigin, compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige, kamigeWritten } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { draftFrame, PATTERNS } from '../src/boxes-and-kitties/builder/kamige-draft.js';
import { factsOf } from '../src/boxes-and-kitties/builder/kamige-facts.js';
import { namesOf, peopleOf } from '../src/boxes-and-kitties/builder/kamige-names.js';
import { kamigeSettings } from '../src/boxes-and-kitties/builder/kamige-parts.js';
import { emptyPartValue, newBuild } from '../src/boxes-and-kitties/builder/model.js';
import { checkQuestions, CONTRADICTION_ASK, kamigeCheckModule } from '../src/boxes-and-kitties/modules/build-kamige-check.js';
import { kamigeModule, kamigeSteps, mergeKamigeStep, slotsFor } from '../src/boxes-and-kitties/modules/build-kamige.js';
import { houseBond } from '../src/boxes-and-kitties/content/kamige-house-bonds.js';
import { housePackFor } from '../src/boxes-and-kitties/content/gm-packs.js';
import { dialogueReplyModule } from '../src/boxes-and-kitties/modules/dialogue-reply.js';
import { hasKaomoji } from '../src/boxes-and-kitties/prompts/house-voice.js';
import { bondBrief } from '../src/boxes-and-kitties/prompts/kamige-bonds.js';
import { createAvatar, GM_AVATAR_ID } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { decisionsOf } from '../src/boxes-and-kitties/rules/routes.js';
import { pressStatement, reactionContext, readTyped } from '../src/boxes-and-kitties/rules/testimony.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { KAMIGE_TABLES } from '../src/boxes-and-kitties/rules/tables/kamige-v1.js';
import { checkKamige, KAMIGE_SCHEMA } from '../src/boxes-and-kitties/worldgen/kamige.js';
import { createStepContext, runBkModelStep } from '../src/boxes-and-kitties/run-step.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { AT, ID } from '../tests/boxes-and-kitties-build-fixture.js';
import { kamigeWorld, newKamige } from '../tests/boxes-and-kitties-kamige-fixture.js';
import { hearingGame, open } from '../tests/boxes-and-kitties-kamige-hearing-fixture.js';

export const DEFAULT_MODEL = 'claude-code/claude-opus-5-5';
/** Google's own Gemini 4 Neon, chosen case by case: its key comes only from a private card, and it is asked only at Google's own address. */
export const GEMINI_MODEL = 'google/gemini-4-neon';
export const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent';
export const GEMINI_CARD_ENV = 'BK_EVAL_GOOGLE_CARD';
export const PROVIDERS = ['claude-code', 'google'];
const GOOGLE_ORIGIN = 'https://generativelanguage.googleapis.com';
const GEMINI_PATH = '/v1beta/models/gemini-4-neon:generateContent';
const OUTPUT_FLOOR = 16_384;
/** What a part of plain text may hold in each provider's own shape. Anything else is no answer this runner can read. */
const CHAT_PART_FIELDS = ['type', 'text', 'annotations', 'citations'];
const GOOGLE_PART_FIELDS = ['text', 'thought', 'thoughtSignature'];
const isTextPart = (part, fields) => typeof part.text === 'string' && Object.keys(part).every(field => fields.includes(field));
const ATTEMPT_MS = 240_000;
/** What one narration costs with nothing retried: the story, the scene it yields and the choices it offers. */
const NARRATION_REQUESTS = 3;
/** Judge questions per generated sample: what a case asks beyond the game's own checks. */
const HEARING_DOUBTS = 3;
/** The scenes of the saved epic that are written afresh, and the four in it that were found wanting before, with what was wrong. */
export const FRESH_SCENES = ['c1s4', 'c1s5'];
export const OLD_FAULTS = {
    r1s6: 'puts people outside a house whose outer doors had locked',
    r2s5: 'puts people outside a house whose outer doors had locked',
    r3s9: 'has the tide turn before the story says it does',
    c2s4: 'questions a man who is not in the scene and whose answers stand only in the narration; an earlier check let it pass',
};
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
/** Canned replies in each house's own voice and in another's, so the judge is tested before it tests anybody. */
const HOUSE_VOICE = {
    beau: ['Y-yes! Of course I kept it for you! Not that I meant to! (⁄ ⁄•⁄ω⁄•⁄ ⁄)', 'The chair was kept. It always is.'],
    bella: ['The chair was kept. It always is.', 'Y-yes! Of course I kept it for you! Not that I meant to! (⁄ ⁄•⁄ω⁄•⁄ ⁄)'],
    'mecha-kris': ['Yeah, I kept the damn chair. Somebody had to.', 'Oh, you darling thing, of course I did! (⁄ ⁄•⁄ω⁄•⁄ ⁄)'],
};
const GENERIC_HOUSE_REPLY = 'Yes, I kept a chair for you.';
const PLACEHOLDERS = 'The parts around each chart hold plain placeholder words, so the chart alone is model-written; the check is the game\'s compile.';
const STORY_FILE = new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url);
/** How the game itself words the five patterns, copied so the judge is told the same thing the writer was. */
const PATTERN_WORDS = {
    lie: 'a plain lie: they know better and say otherwise',
    slip: 'a slip: they mention something they should not know',
    timeline: 'a wrong time: what they say cannot have happened when they say it did',
    missing: 'a missing thing: they leave out something that had to be there',
    impossible: 'an impossible witness: they claim to have seen what could not be seen from there',
};
/** For each pattern, a fact of the bundled supper that such a falsehood can be shown up by, and somebody who could tell it. */
const FITTING = {
    lie: { fact: 'the-scratches-are-not-bobbins', npc: 'bryony-sallow' },
    slip: { fact: 'kit-knew-the-surname', npc: 'kit-arkwright' },
    timeline: { fact: 'the-van-slip', npc: 'bryony-sallow' },
    missing: { fact: 'one-grave-too-many', npc: 'kit-arkwright' },
    impossible: { fact: 'hospital-is-fourteen-miles', npc: 'mrs-agnes-thistlewood' },
};
const SCENE_ASK = 'Check this scene part by part (opening, each follow-up branch and closing). Answer yes if ANY of these happen: (1) Knowledge: a part contradicts the facts the player knows, assumes a fact not yet earned, or reveals a fact still hidden. (2) Cast presence: anyone in peopleAbsent appears physically, acts, speaks (including through narration or talkLines) or is addressed as if present in the room (merely mentioning an absent person in passing is fine, and a branch with hourPartnerAllowedInNarration may narrate that partner without giving them speaking lines).';
const SCENE_QUOTE_ASK = 'When answering yes, quote the exact offending line or words from the scene in "why".';

const WITHHELD = '[withheld: the answer held the key]';
export const STOP_WORDS = {
    refused: 'the model refused', timeout: 'the model did not answer in time', uncertain: 'the connection was lost or the answer cannot be trusted',
    malformed: 'the answer was not in the shape this runner reads', contaminated: 'an answer held the key', budget: 'the request budget was reached',
    identity: 'another model answered, or the answer did not say which one did',
    unanswered: 'an earlier request has no saved answer', left: 'the case was left as it stood',
    changed: 'an earlier request is no longer the one that was sent', count: 'the count or the journal could not be kept',
    control: 'the judge missed a control', judge: 'the judge gave no usable verdict three times running',
};
const readRecord = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const identity = file => ({ source: String(file), sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'), bytes: fs.statSync(file).size });
const storyFixture = () => ({ name: 'twelve-for-supper.json', sha256: createHash('sha256').update(fs.readFileSync(STORY_FILE)).digest('hex') });
const playFixture = name => ({ name, sha256: createHash('sha256').update(fs.readFileSync(new URL(`../tests/${name}`, import.meta.url))).digest('hex') });

/** Every shape a key can take inside a reply: as sent, as a query encodes it, as base64, and for a long key its halves and its bare letters. */
export function secretsOf(key) {
    const raw = String(key ?? '').trim();
    if (!raw) return [];
    const bare = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
    const shapes = [raw, encodeURIComponent(raw), Buffer.from(raw, 'utf8').toString('base64')];
    if (bare.length >= 16) shapes.push(bare);
    if (raw.length >= 16) shapes.push(raw.slice(0, Math.floor(raw.length / 2)), raw.slice(Math.floor(raw.length / 2)));
    const secrets = [...new Set(shapes.filter(shape => shape.length >= 8))]
        .sort((a, b) => b.length - a.length)
        .map(text => ({ text: text.toLowerCase(), bare: false }));
    if (bare.length >= 16) secrets.push({ text: bare, bare: true });
    return secrets;
}

/** Where a reply first holds the key in any of its shapes; -1 when it holds none of them. */
export function leakIn(text, secrets) {
    const haystack = String(text ?? '').toLowerCase();
    const direct = secrets.findIndex(secret => !secret.bare && haystack.includes(secret.text));
    if (direct !== -1) return direct;
    const bare = haystack.replace(/[^a-z0-9]/g, '');
    return secrets.findIndex(secret => secret.bare && bare.includes(secret.text));
}

const escapeRx = text => String(text ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The key, in any of its shapes, taken out of a message. Any obfuscated/split leak withholds the whole message. */
export function scrub(text, secrets) {
    const bareMin = secrets.find(secret => secret.bare)?.text.length ?? 0;
    const direct = secrets.filter(secret => !secret.bare).sort((a, b) => b.text.length - a.text.length);
    const fullClean = direct.filter(secret => secret.text.length >= bareMin)
        .reduce((acc, secret) => acc.replace(new RegExp(escapeRx(secret.text), 'gi'), '[key]'), String(text ?? ''));
    const bareLeft = fullClean.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (secrets.some(secret => secret.bare && bareLeft.includes(secret.text))) return WITHHELD;
    const out = direct.filter(secret => secret.text.length < bareMin)
        .reduce((acc, secret) => acc.replace(new RegExp(escapeRx(secret.text), 'gi'), '[key]'), fullClean);
    return leakIn(out, secrets) === -1 ? out : WITHHELD;
}

const stopError = (stop, message) => Object.assign(new Error(message), { stop });
const isTimeout = error => ['TimeoutError', 'AbortError', 'BkAttemptTimeout'].includes(error?.name) || ['ETIMEDOUT', 'BK_ATTEMPT_TIMEOUT'].includes(error?.code);
const signalFor = (request, limit) => (request.signal ? AbortSignal.any([request.signal, limit]) : limit);
/** The body of an answer, after it has proved to hold no key (raw or JSON-decoded) and to be the transport's own JSON. */
function readBody(raw, secrets) {
    if (leakIn(raw, secrets) !== -1) throw stopError('contaminated', 'The answer held the key, so it is withheld and this run stops.');
    let data;
    try {
        data = JSON.parse(raw);
    } catch {
        throw stopError('malformed', 'The answer was not the JSON this transport sends, so this run stops.');
    }
    if (leakIn(JSON.stringify(data), secrets) !== -1) throw stopError('contaminated', 'The answer held the key, so it is withheld and this run stops.');
    return data;
}

/** A step's second go at the same work: the game's own repair, rewrite or fallback attempts, which this runner never sends. */
export const RETRY_STEP = /:(repair|fb\d+|final|j\d+(?:-fb\d+)?)(?::.*)?$/;

/** Checks that a per-case call limit is a positive finite integer before any request leaves the machine. */
export function assertValidBudget(budget, { required = false } = {}) {
    if (!required && budget === Infinity) return Infinity;
    if (typeof budget !== 'number' || !Number.isInteger(budget) || budget < 1) {
        throw new Error(`Invalid request budget (${String(budget)}): live runs require a positive finite integer per-case limit.`);
    }
    return budget;
}

/**
 * What both transports share: every call is written down, a refused call makes no network, and a stop holds for the
 * rest of the run. `sent` is what the provider was asked for; refused entries only say why they were not sent.
 */
function makeLive({ secrets, budget, provider, model, judge = null, send }) {
    const limit = assertValidBudget(budget);
    const requests = [];
    const state = { stopped: null, drained: false, misses: 0 };
    const live = {
        provider, model, ...(judge ? { judge } : {}), budget: limit, requests, about: {},
        binding: { kind: 'profile', profileId: 'bk-eval' },
        get stopped() { return state.stopped; },
        get sent() { return requests.filter(entry => entry.sent).length; },
        halt(reason) { if (!state.stopped) state.stopped = reason; },
        /** A new sample may send again after a refused second attempt. */
        sample() { state.drained = false; },
        refusedSince(from) { return requests.slice(from).filter(entry => entry.refused); },
        lastText(from) { return live.requests.slice(from).filter(entry => entry.sent).at(-1)?.text ?? ''; },
        taint(text) { return leakIn(text, secrets) !== -1; },
        clean(text) { return (leakIn(text, secrets) === -1 ? text : WITHHELD); },
        judgeMissed() {
            state.misses += 1;
            if (state.misses >= 3) live.halt('judge');
        },
        judgeAnswered() { state.misses = 0; },
        async generate(request) {
            const step = request.stepNamespace ?? '';
            const entry = { step, role: request.role ?? 'writer', messages: request.messages };
            requests.push(entry);
            if (state.stopped) {
                entry.refused = state.stopped;
                throw new Error(`stopped: ${state.stopped}`);
            }
            if (RETRY_STEP.test(step)) {
                state.drained = true;
                entry.refused = 'retry';
                throw new Error('A second attempt at one step is not allowed here, so it was not sent.');
            }
            if (state.drained) {
                entry.refused = 'drained';
                throw new Error('The step before this one needed a second attempt, so this request was not sent.');
            }
            if (live.sent >= budget) {
                state.stopped = 'budget';
                entry.refused = 'budget';
                throw new Error(`This run passed its budget of ${budget} requests, so it stops here.`);
            }
            entry.sent = true;
            const started = performance.now();
            try {
                Object.assign(entry, await send(request));
                return { text: entry.text, model: entry.model, usage: entry.usage };
            } catch (error) {
                if (error.stop) live.halt(error.stop);
                else if (!error.unsent && !error.sampleOnly) live.halt('malformed');
                // A request the transport never put on the wire is not counted as one that may have been charged.
                if (error.unsent) { delete entry.sent; entry.refused = 'unsent'; }
                entry.error = scrub(error.message, secrets);
                if (error.answered !== undefined) entry.answered = error.answered;
                throw new Error(entry.error);
            } finally {
                entry.seconds = Math.round((performance.now() - started) / 100) / 10;
            }
        },
    };
    return live;
}

const sampleError = message => Object.assign(new Error(message), { sampleOnly: true });

/** Whether an answer names the model that was asked, with or without its provider and its date. */
export function sameModel(asked, answered) {
    const bare = name => String(name ?? '').trim().toLowerCase().replace(/^claude-code\//, '').replace(/-20\d{6}$/, '');
    return bare(answered) !== '' && bare(asked) === bare(answered);
}

/**
 * Sends every request to one chat endpoint. Nothing it answers is kept before it has proved clean and whole.
 * With a `judge` of its own, every judgement goes to that model and everything else to `model`, and each answer has
 * to name the model that was asked. `wrap` stands around each sending, for a caller that counts and keeps them.
 */
export function createRecorder({ url, key, model, judge = null, wrap = send => send, fetchImpl = fetch, budget = Infinity }) {
    const secrets = secretsOf(key);
    const target = `${String(url).replace(/\/$/, '')}/chat/completions`;
    return makeLive({ secrets, budget, provider: 'claude-code', model, judge, send: wrap(async request => {
        const asked = judge && request.role === 'judge' ? judge : model;
        const limit = AbortSignal.timeout(ATTEMPT_MS);
        let response;
        try {
            response = await fetchImpl(target, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
                body: JSON.stringify({ model: asked, messages: request.messages, max_tokens: Math.max(OUTPUT_FLOOR, request.maxTokens ?? 0) }),
                // Every hop would be a request that nobody counted.
                redirect: 'error',
                signal: signalFor(request, limit),
            });
        } catch (error) {
            if (isTimeout(error)) throw stopError('timeout', 'The model did not answer in time, so this run stops: whether that request was charged cannot be known.');
            throw stopError('uncertain', 'The model could not be reached, so this run stops: whether that request was charged cannot be known.');
        }
        // The status alone: the body of a refusal may hold what was sent to it.
        if (!response.ok) throw stopError('refused', `The model answered ${response.status}, so this run stops.`);
        let raw;
        try {
            raw = await response.text();
        } catch {
            throw stopError('uncertain', 'The answer broke off on its way, so this run stops.');
        }
        const data = readBody(raw, secrets);
        if (data?.error) throw stopError('refused', 'The model returned an error body, so this run stops.');
        const answered = typeof data?.model === 'string' ? data.model.slice(0, 120) : null;
        if (judge && !sameModel(asked, answered)) {
            throw Object.assign(stopError('identity', `${asked} was asked and ${answered ? `"${answered}"` : 'an unnamed model'} answered, so this run stops.`), { answered });
        }
        if (!Array.isArray(data?.choices) || !data.choices.length) throw stopError('malformed', 'The answer held no choices, so this run stops.');
        const choice = data.choices[0];
        if (!choice || typeof choice !== 'object' || Array.isArray(choice)) throw stopError('malformed', 'The answer held a malformed choice, so this run stops.');
        const message = choice.message;
        if (message !== undefined && (!message || typeof message !== 'object' || Array.isArray(message))) {
            throw stopError('malformed', 'The answer held a malformed message, so this run stops.');
        }
        const content = message?.content;
        if (content !== undefined && content !== null && typeof content !== 'string' && !Array.isArray(content)) {
            throw stopError('malformed', 'The answer held malformed message content, so this run stops.');
        }
        if (Array.isArray(content)) {
            for (const part of content) {
                if (!part || typeof part !== 'object' || Array.isArray(part)) {
                    throw stopError('malformed', 'The answer held a malformed message part, so this run stops.');
                }
                if (!isTextPart(part, CHAT_PART_FIELDS) || (part.type ?? 'text') !== 'text') {
                    throw stopError('malformed', 'The answer held a non-text message part, so this run stops.');
                }
            }
        }
        if (message?.function_call || (Array.isArray(message?.tool_calls) ? message.tool_calls.length : message?.tool_calls)) {
            throw stopError('malformed', 'The answer called a tool instead of only writing text, so this run stops.');
        }
        const text = typeof content === 'string' ? content : (Array.isArray(content) ? content.map(part => part.text).filter(Boolean).join('\n\n') : '');
        const finish = choice.finish_reason ?? null;
        if (finish === 'content_filter') throw stopError('refused', 'The model was stopped from finishing its answer, so this run stops.');
        if (finish === 'length') {
            // A yes or no that came through before it broke off is an answer, however little of the rest did.
            throw Object.assign(sampleError('The model ran out of room mid-answer, so that sample does not count.'), { verdictSeen: /"answer"\s*:\s*"?(?:yes|no)\b/i.test(text) });
        }
        if (finish !== null && finish !== 'stop') throw stopError('malformed', `The answer ended as "${finish}", which this runner does not know, so this run stops.`);
        if (judge && finish === null) throw stopError('uncertain', 'The answer came without a finish reason, so whether it is whole cannot be known; this run stops.');
        if (!text.trim()) throw sampleError('The model sent no text.');
        return { text, finish, usage: data.usage ?? null, model: asked, ...(answered === null ? {} : { answered }) };
    }) });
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
    const secrets = secretsOf(key);
    return makeLive({ secrets, budget, provider: 'google', model: GEMINI_MODEL, send: async request => {
        const body = nativeBody(request.messages, Math.max(OUTPUT_FLOOR, request.maxTokens ?? 0));
        if (!body.contents.length) throw Object.assign(new Error('The request holds no words to send.'), { unsent: true });
        const limit = AbortSignal.timeout(ATTEMPT_MS);
        let response;
        try {
            response = await fetchImpl(GEMINI_ENDPOINT, {
                method: 'POST',
                redirect: 'error',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
                body: JSON.stringify(body),
                signal: signalFor(request, limit),
            });
        } catch (error) {
            if (isTimeout(error)) throw stopError('timeout', 'The model did not answer in time, so this run stops: whether that request was charged cannot be known.');
            throw stopError('uncertain', 'The model could not be reached, so this run stops: whether that request was charged cannot be known.');
        }
        // The status alone: the body of a refusal may hold what was sent to it.
        if (!response.ok) throw stopError('refused', `The model answered ${response.status}, so this run stops.`);
        let raw;
        try {
            raw = await response.text();
        } catch {
            throw stopError('uncertain', 'The answer broke off on its way, so this run stops.');
        }
        const data = readBody(raw, secrets);
        if (data?.error) throw stopError('refused', 'The model returned an error body, so this run stops.');
        const block = data?.promptFeedback?.blockReason;
        if (block) throw stopError('refused', `The model refused the request (${block}), so this run stops.`);
        if (!Array.isArray(data?.candidates) || !data.candidates.length) throw stopError('malformed', 'The answer held no candidate, so this run stops.');
        const candidate = data.candidates[0];
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
            throw stopError('malformed', 'The answer held a malformed candidate, so this run stops.');
        }
        const content = candidate.content;
        if (content !== undefined && (!content || typeof content !== 'object' || Array.isArray(content))) {
            throw stopError('malformed', 'The answer held malformed candidate content, so this run stops.');
        }
        const parts = content?.parts;
        if (parts !== undefined && !Array.isArray(parts)) {
            throw stopError('malformed', 'The answer held malformed content parts, so this run stops.');
        }
        if (Array.isArray(parts)) {
            for (const part of parts) {
                if (!part || typeof part !== 'object' || Array.isArray(part)) {
                    throw stopError('malformed', 'The answer held a malformed content part, so this run stops.');
                }
                if (!isTextPart(part, GOOGLE_PART_FIELDS)) {
                    throw stopError('malformed', 'The answer held a non-text content part, so this run stops.');
                }
                if (Object.hasOwn(part, 'thought') && typeof part.thought !== 'boolean') {
                    throw stopError('malformed', 'The answer held a malformed thought flag, so this run stops.');
                }
            }
        }
        // Thoughts are the model's own; only its plain parts are its answer.
        const text = (parts ?? []).filter(part => part.thought !== true).map(part => part.text).join('\n\n');
        const finish = candidate.finishReason ?? null;
        if (finish === 'MAX_TOKENS') throw sampleError('The model ran out of room mid-answer, so that sample does not count.');
        if (!finish) throw stopError('uncertain', 'The answer came without a finish reason, so whether it is whole cannot be known; this run stops.');
        if (finish !== 'STOP') throw stopError('refused', `The model stopped as ${finish}, so this run stops.`);
        if (!text.trim()) throw sampleError('The model sent no text.');
        return { text, finish, usage: data.usageMetadata ?? null, model: GEMINI_MODEL };
    } });
}

/**
 * The recorder a run needs. claude-code keeps its address and key in the environment; Google keeps apart from both
 * and takes its key only from the private card. Neither is asked with the other's name, address or key.
 */
export function recorderFor(options, deps = {}) {
    const { env = process.env, fetchImpl = fetch, readCard = file => fs.readFileSync(file, 'utf8') } = deps;
    const resolveLimit = () => assertValidBudget(
        Object.hasOwn(deps, 'budget') ? deps.budget : (options.case ? enforceApprovedBudget(options) : undefined),
        { required: true },
    );
    const model = String(options.model ?? '').trim();
    const provider = options.provider ?? (model === GEMINI_MODEL ? 'google' : 'claude-code');
    if (!PROVIDERS.includes(provider)) throw new Error(`Choose one provider: ${PROVIDERS.join(', ')}.`);
    // Another Google name would be sent somewhere it does not belong, so it is refused before anything is read.
    if (/google|gemini/i.test(model) && model !== GEMINI_MODEL) throw new Error(`Only ${GEMINI_MODEL} goes to Google, and only through its own address.`);
    if (provider === 'google') {
        if (model !== GEMINI_MODEL) throw new Error(`google answers only ${GEMINI_MODEL}.`);
        if (env.BK_EVAL_URL) throw new Error('Leave BK_EVAL_URL unset: google/gemini-4-neon is asked only at Google\'s own address, which the runner fixes.');
        if (env.BK_EVAL_KEY) throw new Error('Leave BK_EVAL_KEY unset: google/gemini-4-neon takes its key only from the private card named in BK_EVAL_GOOGLE_CARD.');
        if (!env[GEMINI_CARD_ENV]) throw new Error('Set BK_EVAL_GOOGLE_CARD to the private card file for google/gemini-4-neon.');
        const limit = resolveLimit();
        const key = readCard(env[GEMINI_CARD_ENV]).trim();
        if (!key) throw new Error('The private card is empty.');
        return createGeminiRecorder({ key, fetchImpl, budget: limit });
    }
    if (model === GEMINI_MODEL) throw new Error(`${GEMINI_MODEL} is asked only through Google's own address: choose --provider google.`);
    const judge = options.judge ?? null;
    if (![model, judge ?? model].every(name => name.startsWith('claude-code/'))) throw new Error('claude-code answers only claude-code models.');
    if (env[GEMINI_CARD_ENV]) throw new Error(`Leave ${GEMINI_CARD_ENV} unset: claude-code takes its key only from BK_EVAL_KEY, and the two keys never meet.`);
    const { BK_EVAL_URL: url, BK_EVAL_KEY: key } = env;
    if (!url || !key) throw new Error('Set BK_EVAL_URL and BK_EVAL_KEY.');
    let parsedUrl;
    try {
        parsedUrl = new URL(url);
    } catch {
        throw new Error('BK_EVAL_URL must be a full http or https address.');
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error('BK_EVAL_URL must be a full http or https address.');
    if (parsedUrl.hostname.toLowerCase() === 'generativelanguage.googleapis.com') throw new Error('That address is Google\'s own: claude-code is asked somewhere else.');
    const limit = resolveLimit();
    return createRecorder({ url, key, model, judge, fetchImpl, budget: limit, ...(deps.wrap ? { wrap: deps.wrap } : {}) });
}

/** The bundled supper with its world written and its story still to come. `turn` starts the fact list at another fact. */
export function storyBuild({ focus, script = 'live', length = 'short', turn = 0 }) {
    const { parts, brief, ...rest } = buildFromKamige(JSON.parse(fs.readFileSync(STORY_FILE, 'utf8')));
    const { build } = newBuild({ id: ID, seed: 'seed', at: AT, ...rest, parts, brief: { ...brief, kamige: { focus, script } } });
    build.parts.premise.value.length = length;
    const facts = Array.isArray(build.parts.facts.value) ? build.parts.facts.value : [];
    if (turn % facts.length) build.parts.facts.value = [...facts.slice(turn % facts.length), ...facts.slice(0, turn % facts.length)];
    for (const part of STORY) build.parts[part] = { ...build.parts[part], value: emptyPartValue(part, 'kamige'), status: 'empty' };
    const frame = draftFrame(build);
    Object.assign(build.brief.kamige, frame.brief);
    for (const [part, value] of Object.entries(frame.parts)) build.parts[part] = { ...build.parts[part], value, status: 'drafted' };
    return build;
}

/** The same story with its hearing given to somebody who could tell this kind of falsehood, on a fact that shows it. */
export function fittingBuild(pattern) {
    const { fact, npc } = FITTING[pattern];
    const turn = factsOf(storyBuild({ focus: 'mystery' })).findIndex(entry => entry.id === fact);
    const build = storyBuild({ focus: 'mystery', turn: Math.max(0, turn) });
    if (turn < 0 || !namesOf(build).people.some(person => person.id === npc)) throw new Error(`The bundled story no longer holds what the ${pattern} hearing needs.`);
    for (const hearing of build.parts.testimonies.value.testimonies) hearing.npc = npc;
    if (evidenceOf(build).some(entry => entry.id !== fact)) throw new Error(`The ${pattern} hearing would rest on another fact than ${fact}.`);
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

/** Evidence facts reused across two or more patterns. */
export function reusedEvidence(used) {
    const owners = new Map();
    for (const [pattern, ids] of Object.entries(used ?? {})) {
        for (const id of new Set(ids ?? [])) {
            if (!owners.has(id)) owners.set(id, []);
            owners.get(id).push(pattern);
        }
    }
    return [...owners.entries()]
        .filter(([, patterns]) => patterns.length > 1)
        .map(([fact, patterns]) => ({ fact, patterns }));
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

/**
 * One step of the game, sent once. The game's own second attempt is never made: a reply that does not hold up
 * fails its sample, and what was refused on the way is written beside the game's own words.
 */
async function ask(live, module, ctx, name, { control: known = false } = {}) {
    const from = live.requests.length;
    const sent = live.sent;
    if (live.stopped) return { ok: false, value: null, tries: 0, errors: [`stopped: ${live.stopped}`], stopped: live.stopped };
    // Each step is its own sample: a refused second attempt in the step before never keeps this one from being sent.
    live.sample();
    const result = await runBkModelStep(createStepContext({ attemptTimeoutMs: ATTEMPT_MS }), {
        module, ctx, binding: live.binding, namespace: `eval:${name}`, allowRetry: false,
        generate: request => live.generate({ ...request, role: module === kamigeCheckModule ? 'judge' : 'writer', control: known }),
    });
    const ok = result.source !== 'fallback';
    const refused = live.refusedSince(from).filter(entry => entry.refused !== 'drained');
    const errors = ok ? [] : [
        ...(result.errors ?? [result.reason]),
        ...refused.map(entry => `a second attempt was refused (${entry.refused})`),
        ...(live.stopped ? [`stopped: ${live.stopped}`] : []),
    ];
    return { ok, value: ok ? result.value : null, tries: live.sent - sent, errors, stopped: live.stopped };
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
 * Puts the game's own narrow questions to the model; every 'yes' is a fault. A judge that gave no answer or broke the
 * JSON shape is kept apart from a catch, so a failed check can never read as a clean one. `only` narrows a part to the
 * given places and `decorate` adds to what the judge is shown for a question.
 */
export async function judged(live, build, part, name, { only = null, decorate = null, requireQuote = false, control: known = false } = {}) {
    const faults = [];
    const askedIds = new Set();
    let asked = 0;
    let flagged = 0;
    let unanswered = 0;
    for (const [at, group] of checkQuestions(build).entries()) {
        const mine = group.filter(question => question.part === part && (!only || only.includes(question.at)));
        if (!mine.length) continue;
        asked += mine.length;
        for (const question of mine) if (question.at) askedIds.add(question.at);
        const batch = mine.map(question => (decorate ? decorate(question) : question));
        const from = live.requests.length;
        const answer = await ask(live, kamigeCheckModule, { questions: batch }, `${name}-check-${at + 1}`, { control: known });
        const check = answer.ok ? validateCheckReply(live.lastText(from), batch, { requireQuote }) : null;
        if (answer.ok && check.ok) {
            live.judgeAnswered();
            const found = answer.value.findings.filter(finding => finding.part === part && (!only || only.includes(finding.at)));
            flagged += found.length;
            faults.push(...found);
        } else {
            if (!live.stopped) live.judgeMissed();
            unanswered += mine.length;
            const why = !answer.ok ? answer.errors.join('; ') : check.why;
            for (const question of mine) faults.push({ part, ...(question.at ? { at: question.at } : {}), issue: `no answer: ${why}`, unjudged: true });
        }
    }
    return { asked, flagged, unanswered, faults, askedIds };
}

/** Whether the judge caught evidence that cannot hold. Nothing asked proves nothing, and a silent judge catches nothing. */
export function idleVerdict({ asked = 0, flagged = 0, unanswered = 0 } = {}) {
    if (!asked) return 'nothing was asked about the idle evidence';
    if (unanswered) return 'the judge gave no answer on the idle evidence';
    return flagged >= asked ? '' : 'the check let idle evidence pass';
}

/** The shape a judgement has to have, and nothing else. */
const JUDGE_SHAPE = 'Reply with one JSON object and nothing else. Its keys are exactly answer, quote and why: answer is "yes" or "no"; quote is the words copied exactly from the text that settle it, or "" when the answer is no; why is one sentence.';
const JUDGE_KEYS = ['answer', 'quote', 'why'];
const collapseSpace = text => String(text ?? '').replace(/\s+/g, ' ').trim();

function showCorpus(value, out = []) {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) for (const item of value) showCorpus(item, out);
    else if (value && typeof value === 'object') for (const entry of Object.values(value)) showCorpus(entry, out);
    return out;
}

/** Whether a quoted passage actually appears inside the material shown to the judge. */
export function quoteInShow(quote, shown) {
    const needle = collapseSpace(quote);
    if (needle.replace(/\s+/g, '').length < 3) return false;
    const pieces = showCorpus(shown);
    if (collapseSpace(pieces.join(' ')).includes(needle)) return true;
    return pieces.some(piece => collapseSpace(piece).includes(needle));
}

const NEGATION_BEFORE = /\b(?:no|not|never|neither|nor|without|none|nothing|cannot|can't|doesn't|does not|didn't|did not|won't|will not|isn't|is not|aren't|are not|hardly|barely)\b[^.!?;:,]*$/i;
const FAULT_AFFIRM = /\b(?:invents?|invented|fabricat(?:es?|ed)|introduces?\s+(?:a\s+|an\s+)?new\s+fact|states?\s+(?:a\s+|an\s+)?new\s+fact|contradicts?|conflicts?\s+with|breaks?\s+(?:the\s+statement|its\s+own|character|house\s+voice)|sounds?\s+like\s+(?:somebody|someone)\s+(?:else|other)|too\s+(?:warm|cold|distant|affectionate|hostile|friendly)|more\s+warmth\s+than|less\s+warmth\s+than|appears?\s+physically|speaks?\s+(?:while|though)\s+absent|reveals?\s+(?:a\s+)?hidden\s+fact|assumes?\s+(?:a\s+|an\s+)?(?:fact\s+not\s+yet\s+earned|unearned\s+fact)|wrong\s+witness|out\s+of\s+character)\b/gi;
const FAULT_DENY = /\b(?:no\s+(?:new\s+fact|contradiction|conflict|fault|issue|violation|problem|extra\s+warmth|mismatch|wrongdoing)\b|nothing\s+(?:is\s+)?wrong|does\s+not\s+(?:state|invent|introduce|contradict|conflict|break|show|sound|appear|speak|reveal|assume)|doesn't\s+(?:state|invent|introduce|contradict|conflict|break|show|sound|appear|speak|reveal|assume)|stays?\s+(?:inside|within|consistent|in\s+character)|keeps?\s+to\s+(?:what|the\s+facts|the\s+people|their\s+voice)|holds?\s+up|fits?\s+(?:the\s+stage|their\s+voice|what\s+was\s+given))\b/i;
const CHECK_AFFIRM = /\b(?:something\s+is\s+wrong|both\s+can\s+be\s+true|can\s+both\s+be\s+true|appears?\s+physically|speaks?\s+(?:while|though)\s+absent|reveals?\s+(?:a\s+)?hidden\s+fact|assumes?\s+(?:a\s+|an\s+)?(?:fact\s+not\s+yet\s+earned|unearned\s+fact)|wrong\s+witness)\b/gi;
const CHECK_DENY = /\b(?:no\s+(?:fault|issue|violation|problem|mismatch|wrongdoing)\b|nothing\s+(?:is\s+)?wrong|everything\s+(?:fits|holds\s+up)|keeps?\s+to\s+(?:the\s+facts|the\s+people)|stays?\s+(?:inside|within|consistent))\b/i;
const REQUIRE_DENY = /\b(?:does\s+not\s+(?:contradict|match|fit|interact|address|speak|follow|answer|sound\s+like)|doesn't\s+(?:contradict|match|fit|interact|address|speak|follow|answer|sound\s+like)|no\s+(?:contradiction|interaction|direct\s+interaction)|can\s+both\s+be\s+true|both\s+can\s+be\s+true|not\s+a\s+contradiction|merely\s+mentions?|only\s+mentions?|generic\s+(?:dialogue|reply|filler)|sounds?\s+like\s+(?:somebody|someone)\s+(?:else|other)|another\s+house|ignores?\s+the\s+statement)\b/i;
const REQUIRE_AFFIRM = /\b(?:cannot\s+both\s+be\s+true|can't\s+both\s+be\s+true|directly\s+interacts?|real\s+contradiction|clearly\s+contradicts?|matches?\s+the\s+pattern|follows?\s+the\s+pattern|unmistakably\s+sounds?\s+like|answers?\s+the\s+press|directly\s+answers?\s+the\s+statement)\b/gi;

function hasUnnegated(text, pattern) {
    for (const match of text.matchAll(pattern)) {
        const prefix = text.slice(Math.max(0, match.index - 60), match.index);
        if (!NEGATION_BEFORE.test(prefix)) return true;
    }
    return false;
}

/*
 * The lists above know only whether a question looks for a fault. That is too little where the same words are right for
 * one question and wrong for the next: 'more warmth than strangers would show' owns up to 'more' and is why it is not
 * 'less'. So these questions each say for themselves what the opposite of a yes and of a no sounds like.
 */
const DENIED_BEFORE = /\b(?:no|not|never|neither|nor|without|none|nothing|nobody|cannot|would|hardly|barely|than|instead of|unlike|from|avoids?|lacks?|fails?)\b[^.!?;:,]*$/i;
/** 'Nothing she does would not fit': two of them make a yes again. */
const DENIED_TWICE = /\b(?:nothing|no\s+\w+)\s+(?:(?!and\b)\w+\s+){0,4}$/i;
/** Somebody in the story thinks or says it, not the judge. */
const REPORTED_BEFORE = /\b(?:as if|as though|that|says?|said|claims?|insists?|pretends?|thinks?|believes?|feels?|fears?|knows?|senses?|suspects?)\s+(?:\w+\s+)?$/i;
/** What stands before one of these is granted, not the point. */
const TURN_AFTER = /\b(?:but|yet|however|except|although|though|until|apart from|aside from|other than)\b/i;
/** 'Too warm for a stranger; for a friend just right' measures her against somebody else first. */
const NOT_RIGHT_AFTER = String.raw`(?!.*(?:\b(?:just|exactly|quite)\s+right\b|(?<!not )\b(?:fits|suits)\b))`;
/** A few words that stay within one thought, so a 'not' is not carried over to the next. */
const SAME_THOUGHT = String.raw`(?:(?!and\b|so\b|as\b|because\b|since\b|which\b|while\b)\w+\s+){0,5}?`;
const ALLOWED = String.raw`than\s+[^.,;:]{0,60}?\b(?:allow|permit)(?:s|t?ed)?\b`;
const ADA_IS_TOO = String.raw`\b(?:Ada|she|her(?:\s+(?!bond|stage)\w+)?|(?:the|this)\s+(?:text|passage|scene|tone|warmth|greeting|manner|gesture))\s+(?:is|was|seems?|reads?\s+as|stays?|remains?|acts?|sounds?|feels?)\s+(?:(?!no\b|not\b|never\b|neither\b|hardly\b)\w+\s+){0,2}?too\s+`;
const SHOWS = String.raw`\b(?:shows?|showing|shown|gives?|giving|offers?|offering|displays?|has|is)\s+(?:(?!allow|permit|no\b|not\b|never\b|neither\b|hardly\b)\w+\s+){0,4}?`;
const OVER = new RegExp(`${ADA_IS_TOO}(?:warm|affectionate|friendly|familiar|intimate|tender|fond)\\b${NOT_RIGHT_AFTER}|${SHOWS}(?:too\\s+much\\s+warmth|more\\s+warmth\\s+${ALLOWED})|\\b(?:warmer|closer|more\\s+(?:affectionate|intimate|familiar|tender))\\s+${ALLOWED}`, 'gi');
const UNDER = new RegExp(`${ADA_IS_TOO}(?:cold|cool|distant|hostile|reserved|formal)\\b${NOT_RIGHT_AFTER}|${SHOWS}(?:too\\s+little\\s+warmth|less\\s+warmth\\s+${ALLOWED})|\\b(?:colder|more\\s+distant)\\s+${ALLOWED}|\\bfurther\\s+apart\\s+than\\s+(?:this|that|what)\\b`, 'gi');
const IN_PLACE = /\b(?:Ada|she|her\s+\w+|(?:the|this)\s+(?:text|passage|scene|tone|warmth|greeting|manner|gesture))\s+fits?\s+(?:(?:the|this|their)\s+(?:stage|bond|relationship)\b(?!\s+(?:of|for)\b)|what\s+(?:they\s+are|this\s+allows|is\s+allowed)\b)/gi;
/** The judge finds no fault: this takes back a yes only where the yes means a fault, so never for `fits` or a voice. */
const CLEAN = /(?:\bnothing\s+(?:is\s+)?wrong\b|(?:\bthere\s+is\s+|\bI\s+(?:find|see)\s+|^)no\s+(?:fault|issue|violation|problem|mismatch|wrongdoing)\b)(?!\s+of\b)(?!\s+(?:in|with|about)\s+the\s+(?:opening|closing|first|last|rest|other|lines?|talks?)\b)/gi;
/**
 * For each question, what takes a no back and what takes a yes back. Words under `plain` hold a 'not' of their own.
 * A yes to `more`, `less`, `other` or `scene` names a fault; a yes to `fits` or a voice is praise.
 */
const READINGS = {
    more: {
        no: { said: [OVER] },
        yes: { said: [UNDER, IN_PLACE, CLEAN], plain: [new RegExp(`\\bno\\s+extra\\s+warmth\\b|\\b(?:not|never)\\s+${SAME_THOUGHT}more\\s+warmth\\s+${ALLOWED}`, 'gi')] },
    },
    less: {
        no: { said: [UNDER] },
        yes: { said: [OVER, IN_PLACE, CLEAN], plain: [new RegExp(`\\b(?:not|never)\\s+${SAME_THOUGHT}less\\s+warmth\\s+${ALLOWED}`, 'gi')] },
    },
    other: {
        no: { said: [/\b(?:(?:says?|states?|declares?)\b[^.;]{0,60}?\bthey\s+are\b|calls?\s+(?:the\s+player|them|him|her)\b)[^.;]{0,60}?\bsomething\s+(?:else|other)\s+(?:to\s+each\s+other|entirely|than\s+(?:this|that|what))\b/gi] },
        yes: { said: [IN_PLACE, CLEAN], plain: [new RegExp(`\\b(?:not|never|nothing)\\s+${SAME_THOUGHT}(?:says?|said|states?|stated|declares?)\\s+${SAME_THOUGHT}outright\\b`, 'gi')] },
    },
    fits: {
        // The warmth alone settles nothing: it may suit them and still be given to somebody else.
        no: { said: [/\b(?:greets?|speaks?|answers?|responds?|interacts?|turns?|nods?|acts?|addresses)\s+[^.,;:]{0,40}?\bwarmth\s+that\s+(?:clearly\s+)?fits\s+(?:what|the\s+stage|this)\b/gi] },
        yes: {
            said: [OVER, UNDER, /\b(?:Ada|she)\s+is\s+(?:absent|(?:merely|only|just)\s+mentioned)\b(?!\s+(?:at\s+first|until)\b)/gi],
            plain: [/\b(?:not|never)\s+(?:actually\s+|directly\s+|really\s+)?(?:interacts?|engages?)\b(?!\s+with\s+(?!the\s+player|them\b|you\b))|\bno\s+(?:direct\s+)?interaction\b(?!\s+(?:beyond|besides|other|with\s+(?!the\s+player|them\b|you\b)))|\bnot\s+fit\s+(?:what|the\s+stage|this)\b/gi],
        },
    },
    scene: {
        no: {
            said: [
                /\bspeaks?\s+(?:while|though|although)\s+(?:\w+\s+is\s+)?absent\b/gi, /\bappears?\s+physically\s+[^.,;:]{0,30}?\b(?:absent|not\s+present)\b/gi,
                /\bspeaks?\s+[^.,;:]{0,30}?\bdespite\s+being\s+absent\b/gi, /\bwrong\s+witness\b/gi,
                /\bassumes?\s+(?:an?\s+)?(?:fact\s+(?:that\s+)?(?:(?:the\s+player|nobody|they)\s+)?(?:(?:has|have)\s+)?not\s+yet\s+(?:been\s+)?earned|unearned\s+fact)\b/gi,
                /\bsomething\s+is\s+wrong\b(?=\s*(?:[.!]|$)|\s+(?:here|(?:in|with)\s+(?:this|the)\s+(?:scene|text|opening|closing))\b)/gi,
                // Only as the whole reason. With another word beside it, such as when it was earned, it may be why nothing is wrong.
                /^(?:the|this)\s+(?:scene|opening|closing|branch|narration|talk)\s+reveals\s+(?:a|the)\s+hidden\s+fact[.!]?$/gi,
            ],
        },
        yes: {
            said: [
                CLEAN, /\beverything\s+(?:fits|holds\s+up)\b/gi, /\b(?:it|the\s+(?:whole\s+)?(?:scene|text)|this\s+scene|everybody|everyone|everything)\s+keeps?\s+to\s+(?:the\s+facts|the\s+people|those\s+present)\b/gi,
                /\b(?:it|the\s+(?:whole\s+)?(?:scene|text)|this\s+scene|everybody|everyone|everything)\s+stays?\s+(?:consistent\b|(?:inside|within)\s+(?:the\s+(?:given\s+)?facts|the\s+rules|what\s+(?:is|was)\s+given)\b)/gi,
            ],
        },
    },
};

/** The same for a voice: what counts is whether the reply sounds like the one it is given to. */
function voiceReading(id) {
    const named = `(?:this\\s+person|(?:their|his|her|its)\\s+own|${id})\\b`;
    const them = `(?:${named}|(?:them|him)\\b)`;
    return {
        no: { said: [new RegExp(`\\b(?:unmistakably|clearly|plainly|distinctly)\\s+sounds?\\s+like\\s+${named}|\\bsounds?\\s+(?:unmistakably|clearly|plainly|distinctly)\\s+like\\s+${named}`, 'gi')] },
        yes: {
            said: [
                /\bsounds?\s+like\s+(?:another\s+house|(?:somebody|someone)\s+(?:else|other))\b/gi, /\bany(?:body|one)\s+could\s+(?:say|have\s+said)\b/gi,
                /\b(?:it|this|the\s+(?:whole\s+)?reply)\s+(?:is|reads?\s+(?:as|like)|sounds?(?:\s+like)?|feels?(?:\s+like)?|seems)\s+(?:(?!no|not|never|than|from|but|hardly|far)[\w,]+\s+){0,3}?generic\b/gi,
            ],
            plain: [new RegExp(`\\b(?:not|never|hardly)\\s+(?:\\w+\\s+){0,2}?sounds?\\s+(?:\\w+\\s+)?like\\s+${them}`, 'gi')],
        },
    };
}

function takesBack(answer, why, reading) {
    // Words quoted from the text are the story's, and say nothing about what the judge meant.
    // A curly closing quote is also an apostrophe, so it only ends the quoted words where no letter follows it.
    const text = collapseSpace(why.replace(/"[^"]*"|“[^”]*”|‘[^‘]*?’(?!\w)/g, ' ')).replace(/n['’]t\b/gi, ' not');
    const { said = [], plain = [] } = reading[answer];
    const stands = (pattern, denied) => [...text.matchAll(pattern)].some(match => {
        const before = text.slice(0, match.index);
        return !(denied ? DENIED_BEFORE : DENIED_TWICE).test(before) && !REPORTED_BEFORE.test(before) && !TURN_AFTER.test(text.slice(match.index + match[0].length));
    });
    return said.some(pattern => stands(pattern, true)) || plain.some(pattern => stands(pattern, false));
}

/** Whether an explanation says the opposite of the yes/no verdict it accompanies. */
export function contradictsVerdict(answer, why, polarity = 'fault') {
    const text = collapseSpace(why);
    if (!text) return false;
    const reading = polarity.startsWith('voice:') ? voiceReading(polarity.slice(6)) : READINGS[polarity];
    if (answer === 'no' && /^yes\s*[,.!:;-]/i.test(text)) return true;
    if (answer === 'yes' && /^no\s*[,.!:;-]/i.test(text) && !(reading && /^no-\w/i.test(text))) return true;
    if (reading) return takesBack(answer, text, reading);
    if (polarity === 'fault') {
        if (answer === 'no' && hasUnnegated(text, FAULT_AFFIRM)) return true;
        if (answer === 'yes' && FAULT_DENY.test(text)) return true;
    } else if (polarity === 'check') {
        if (answer === 'no' && hasUnnegated(text, CHECK_AFFIRM)) return true;
        if (answer === 'yes' && CHECK_DENY.test(text)) return true;
    } else if (polarity === 'require') {
        if (answer === 'yes' && REQUIRE_DENY.test(text)) return true;
        if (answer === 'no' && hasUnnegated(text, REQUIRE_AFFIRM)) return true;
    }
    return false;
}

/** Walks valid JSON text and reports whether any object at any nesting depth repeats a key. */
export function hasDuplicateJsonKeys(text) {
    const src = String(text ?? '');
    let i = 0;
    const skipSpace = () => { while (i < src.length && /\s/.test(src[i])) i += 1; };
    const readString = () => {
        const start = i;
        i += 1;
        while (i < src.length) {
            const ch = src[i++];
            if (ch === '\\') { i += 1; continue; }
            if (ch === '"') return JSON.parse(src.slice(start, i));
        }
        return '';
    };
    const walk = () => {
        skipSpace();
        const ch = src[i];
        if (ch === '"') { readString(); return false; }
        if (ch === '{') {
            i += 1;
            const seen = new Set();
            skipSpace();
            if (src[i] === '}') { i += 1; return false; }
            while (i < src.length) {
                skipSpace();
                const key = readString();
                if (seen.has(key)) return true;
                seen.add(key);
                skipSpace();
                if (src[i] === ':') i += 1;
                if (walk()) return true;
                skipSpace();
                if (src[i] === ',') { i += 1; continue; }
                if (src[i] === '}') { i += 1; return false; }
                return false;
            }
            return false;
        }
        if (ch === '[') {
            i += 1;
            skipSpace();
            if (src[i] === ']') { i += 1; return false; }
            while (i < src.length) {
                if (walk()) return true;
                skipSpace();
                if (src[i] === ',') { i += 1; continue; }
                if (src[i] === ']') { i += 1; return false; }
                return false;
            }
            return false;
        }
        while (i < src.length && !/[\s,\]}]/.test(src[i])) i += 1;
        return false;
    };
    return walk();
}

/**
 * Reads one judgement: one JSON object with exact keys answer, quote and why, no duplicate keys, a consistent
 * explanation and, on yes, a quote grounded in the relevant passage. Anything else is no judgement at all.
 */
export function readJudgement(text, { shown = null, quoteFrom = null, polarity = 'fault' } = {}) {
    const body = String(text ?? '').trim();
    if (!body.startsWith('{') || !body.endsWith('}')) return { ok: false, why: 'the reply is not one JSON object and nothing else' };
    let parsed;
    try {
        parsed = JSON.parse(body);
    } catch {
        return { ok: false, why: 'the reply is not whole JSON' };
    }
    if (hasDuplicateJsonKeys(body)) return { ok: false, why: 'the reply repeats a JSON key' };
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, why: 'the reply is not an object' };
    const keys = Object.keys(parsed);
    if (keys.length !== JUDGE_KEYS.length || !JUDGE_KEYS.every(key => Object.hasOwn(parsed, key))) {
        return { ok: false, why: 'the reply does not hold the exact keys answer, quote and why' };
    }
    if (typeof parsed.answer !== 'string' || typeof parsed.quote !== 'string' || typeof parsed.why !== 'string') {
        return { ok: false, why: 'answer, quote and why must all be strings' };
    }
    if (parsed.answer !== 'yes' && parsed.answer !== 'no') return { ok: false, why: 'the answer is not yes or no' };
    const why = parsed.why.trim();
    const quote = parsed.quote.trim();
    if (!/[\p{L}\p{N}]/u.test(why)) return { ok: false, why: 'the explanation is empty' };
    const corpus = quoteFrom !== null ? quoteFrom : shown;
    if (parsed.answer === 'yes') {
        if (!quote) return { ok: false, why: 'a yes answer must quote the words that settle it' };
        if (corpus !== null && !quoteInShow(quote, corpus)) return { ok: false, why: 'the quote does not appear in the relevant passage shown to the judge' };
    } else if (quote) {
        return { ok: false, why: 'a no answer must leave quote empty' };
    }
    if (contradictsVerdict(parsed.answer, why, polarity)) return { ok: false, why: 'the explanation contradicts the answer' };
    return { ok: true, answer: parsed.answer, why, quote };
}

/** Extracts quoted passages inside a check explanation (double, curly, or word-bounded single quotes). */
function quotedPassages(text) {
    const quotes = [];
    for (const match of String(text ?? '').matchAll(/"([^"\n]{3,})"|“([^”\n]{3,})”|(?<![\p{L}\p{N}])'([^'\n]{3,})'(?![\p{L}\p{N}])/gu)) {
        quotes.push((match[1] ?? match[2] ?? match[3] ?? '').trim());
    }
    return quotes;
}

/** Only the actual scene lines, talk lines, recalls and hearing statements may ground a script check quote. */
function quoteCorpusOf(question) {
    if (question?.part !== 'script') return question?.show ?? null;
    const show = question.show ?? {};
    return [
        ...(show.parts ?? []).flatMap(part => part?.lines ?? []),
        ...(show.talkLines ?? []).flatMap(talk => [talk?.speaker, talk?.ask, talk?.answer]),
        ...(show.recallsLines ?? []).map(line => line?.text),
        ...(show.hearingStatements?.statements ?? []).map(statement => statement?.text),
    ].filter(Boolean);
}

/**
 * Validates the raw JSON reply to `kamigeCheckModule`: exact single JSON object, no duplicate keys, exact question
 * keys, consistent explanations, and (when `requireQuote` is true) a grounded quote inside `why` for every `yes`.
 */
export function validateCheckReply(rawText, questions, { requireQuote = false } = {}) {
    const body = String(rawText ?? '').trim();
    if (!body.startsWith('{') || !body.endsWith('}')) return { ok: false, why: 'the check reply is not one JSON object and nothing else' };
    let parsed;
    try {
        parsed = JSON.parse(body);
    } catch {
        return { ok: false, why: 'the check reply is not whole JSON' };
    }
    if (hasDuplicateJsonKeys(body)) return { ok: false, why: 'the check reply repeats a JSON key' };
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, why: 'the check reply is not an object' };
    const topKeys = Object.keys(parsed);
    if (topKeys.length !== 1 || topKeys[0] !== 'answers' || !parsed.answers || typeof parsed.answers !== 'object' || Array.isArray(parsed.answers)) {
        return { ok: false, why: 'the check reply must hold only an answers object' };
    }
    const expectedKeys = questions.map(question => question.key);
    const gotKeys = Object.keys(parsed.answers);
    if (gotKeys.length !== expectedKeys.length || !expectedKeys.every(key => Object.hasOwn(parsed.answers, key))) {
        return { ok: false, why: 'the check reply did not answer the exact set of questions asked' };
    }
    for (const question of questions) {
        const entry = parsed.answers[question.key];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { ok: false, why: `${question.key} is not an object` };
        const entryKeys = Object.keys(entry);
        if (!entryKeys.length || entryKeys.some(key => !['answer', 'why', 'suggestion'].includes(key))) {
            return { ok: false, why: `${question.key} holds unexpected keys` };
        }
        if (entry.answer !== 'yes' && entry.answer !== 'no') return { ok: false, why: `${question.key} answer is not yes or no` };
        if (entry.why !== undefined && typeof entry.why !== 'string') return { ok: false, why: `${question.key} why is not a string` };
        if (entry.suggestion !== undefined && typeof entry.suggestion !== 'string') return { ok: false, why: `${question.key} suggestion is not a string` };
        const why = String(entry.why ?? '').trim();
        if (entry.answer === 'yes' && !/[\p{L}\p{N}]/u.test(why)) return { ok: false, why: `${question.key} answered yes with no explanation` };
        if (contradictsVerdict(entry.answer, why, question.part === 'script' ? 'scene' : 'check')) return { ok: false, why: `${question.key} explanation contradicts its answer` };
        if (requireQuote && entry.answer === 'yes') {
            const corpus = quoteCorpusOf(question);
            const lines = Array.isArray(corpus) ? corpus.map(collapseSpace) : [];
            const quotes = quotedPassages(why);
            const grounded = quotes.some(quote => {
                if (!quoteInShow(quote, corpus)) return false;
                if (question?.part !== 'script') return true;
                const clean = collapseSpace(quote);
                return clean.split(/\s+/).length >= 2 || lines.includes(clean);
            });
            if (!quotes.length || !grounded) {
                return { ok: false, why: `${question.key} answered yes without quoting words from the scene` };
            }
        }
    }
    return { ok: true };
}

/** One narrow question about one text. 'pass' is a no, 'fail' a yes, 'unjudged' anything else. */
async function doubt(live, name, show, question, { polarity = 'fault', quoteFrom = null, control: known = false } = {}) {
    if (live.stopped) return { verdict: 'unjudged', why: `stopped: ${live.stopped}` };
    let text;
    try {
        ({ text } = await live.generate({ stepNamespace: `eval:${name}-doubt`, role: 'judge', control: known, messages: [{
            role: 'user',
            content: `Read only this:\n${JSON.stringify(show, null, 2)}\n\n${question}\n\n${JUDGE_SHAPE}`,
        }] }));
    } catch (error) {
        live.judgeMissed();
        return { verdict: 'unjudged', why: error.message };
    }
    const read = readJudgement(text, { shown: show, quoteFrom, polarity });
    if (!read.ok) {
        live.judgeMissed();
        return { verdict: 'unjudged', why: read.why };
    }
    live.judgeAnswered();
    return read.answer === 'yes' ? { verdict: 'fail', why: read.why, quote: read.quote } : { verdict: 'pass', why: read.why, quote: '' };
}

/** Puts the questions to the judge and writes what it found into the row: an answer other than the expected one is a fault. */
async function doubtRow(live, row, show, doubts, { quoteFrom = null } = {}) {
    row.judgements ??= [];
    for (const [name, question, expect, polarity = expect === 'yes' ? 'require' : 'fault'] of doubts) {
        const verdict = await doubt(live, `${row.name}-${name}`, show, question, { polarity, quoteFrom });
        row.judgements.push({ question: name, expect, ...verdict });
        if (verdict.verdict === 'unjudged') {
            row.unjudged = true;
            row.faults.push(`not judged (${name}): ${verdict.why}`);
        } else if ((verdict.verdict === 'fail') !== (expect === 'yes')) {
            row.faults.push(`${name}: the judge answered ${verdict.verdict === 'fail' ? 'yes' : 'no'}, ${verdict.why}${verdict.quote ? ` [${verdict.quote}]` : ''}`);
        }
    }
}

/** A question with a known answer, put before the samples. A judge that misses one stops the run before anything is measured. */
async function control(live, name, show, question, expected, options = {}) {
    // After a stop nothing more is asked, so no control is claimed as tried.
    if (live.stopped) return null;
    const { polarity = 'fault', quoteFrom = null } = typeof options === 'string' ? { polarity: options } : options;
    const verdict = await doubt(live, `control-${name}`, show, question, { polarity, quoteFrom, control: true });
    const entry = { name, expected, got: verdict.verdict === 'unjudged' ? 'none' : (verdict.verdict === 'fail' ? 'yes' : 'no'), why: verdict.why, quote: verdict.quote ?? '' };
    entry.ok = entry.got === expected;
    (live.about.controls ??= []).push(entry);
    if (!entry.ok) live.halt('control');
    return entry;
}

/** The game's own check, asked a question whose answer is known. */
async function checkControl(live, name, module, ctx, expected, { requireQuote = false } = {}) {
    if (live.stopped) return null;
    const from = live.requests.length;
    const answer = await ask(live, module, ctx, `control-${name}`, { control: true });
    const check = answer.ok && module === kamigeCheckModule ? validateCheckReply(live.lastText(from), ctx.questions ?? [], { requireQuote }) : { ok: true };
    const usable = answer.ok && check.ok;
    const got = !usable ? 'none' : (answer.value.findings.length ? 'yes' : 'no');
    const why = !answer.ok ? answer.errors.join('; ') : (!check.ok ? check.why : (answer.value?.findings[0]?.issue ?? ''));
    const entry = { name, expected, got, ok: got === expected, why };
    (live.about.controls ??= []).push(entry);
    if (!entry.ok) live.halt('control');
    return entry;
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

/** What a whole hearing holds, for a judge that has to see every statement and the pattern at work. */
export function wholeHearing(build, hearing) {
    const person = new Map(namesOf(build).people.map(entry => [entry.id, entry.name]));
    const fact = new Map(factsOf(build).filter(entry => entry?.id).map(entry => [entry.id, entry.text]));
    const statementOf = id => hearing.statements?.find(statement => statement.id === id)?.text ?? '';
    return {
        'who speaks': person.get(hearing.npc) ?? hearing.npc,
        'the pattern the false statement follows': `${hearing.pattern}: ${PATTERN_WORDS[hearing.pattern] ?? ''}`,
        statements: (hearing.statements ?? []).map(({ id, text }) => ({ id, text })),
        'statements marked false': (hearing.contradictions ?? []).map(entry => ({
            statement: statementOf(entry.statement),
            evidence: { fact: fact.get(entry.evidence?.fact) ?? '', item: entry.evidence?.item ?? '' },
            'what it reveals': entry.reveal ?? '',
        })),
        hints: (hearing.contradictions ?? []).flatMap(entry => entry.hints ?? []).filter(Boolean),
    };
}

/** Lists top-level property keys in a JSON object text, preserving duplicates without matching keys inside values. */
export function topLevelJsonKeys(text) {
    const body = String(text ?? '').trim();
    if (!body.startsWith('{') || !body.endsWith('}')) return null;
    const keys = [];
    let depth = 0;
    let inString = false;
    let escaped = false;
    let expectKey = false;
    let token = '';
    for (let at = 0; at < body.length; at += 1) {
        const ch = body[at];
        if (inString) {
            if (escaped) {
                token += ch;
                escaped = false;
            } else if (ch === '\\') {
                token += ch;
                escaped = true;
            } else if (ch === '"') {
                inString = false;
                if (depth === 1 && expectKey) {
                    try {
                        keys.push(JSON.parse(`"${token}"`));
                    } catch {
                        keys.push(token);
                    }
                    expectKey = false;
                }
                token = '';
            } else {
                token += ch;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
            token = '';
        } else if (ch === '{') {
            depth += 1;
            if (depth === 1) expectKey = true;
        } else if (ch === '}') {
            depth -= 1;
        } else if (ch === '[') {
            depth += 1;
        } else if (ch === ']') {
            depth -= 1;
        } else if (ch === ',' && depth === 1) {
            expectKey = true;
        }
    }
    return keys;
}

/** The title of each person's route, by the person's id: the judge reads it as background, never as a name. */
export function routeTitlesOf(build) {
    const people = peopleOf(build);
    const titled = (build.parts?.routes?.value?.routes ?? []).filter(route => route?.title);
    return Object.fromEntries(titled.map(route => [route.npc && route.npc !== 'solo' ? route.npc : route.id, route.title]).filter(([id]) => people[id]));
}

/** True when a script line carries non-whitespace prose. */
export const hasMeaningfulLine = line => typeof line?.text === 'string' && line.text.trim().length > 0;
export const meaningfulLines = list => (Array.isArray(list) ? list : []).filter(hasMeaningfulLine);

/** The ids the game takes for a hearing (worldgen/kamige.js). Its faults are written with the id, so any other id would hide them. */
const HEARING_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const playableId = id => typeof id === 'string' && HEARING_ID.test(id);

/** Structural faults in a testimony hearing before judging or typing against it. */
export function hearingFaults(hearing, { requireContradiction = true } = {}) {
    const faults = [];
    if (!hearing || typeof hearing !== 'object') return ['is missing from the build'];
    if (!playableId(hearing.id)) faults.push('has an id the game refuses');
    if (requireContradiction && (!hearing.npc || !String(hearing.npc).trim())) faults.push('has no assigned witness');
    const statements = Array.isArray(hearing.statements) ? hearing.statements : [];
    if (!statements.length) {
        faults.push('has no statements');
    } else {
        const ids = statements.map(statement => (typeof statement?.id === 'string' ? statement.id.trim() : ''));
        if (ids.some(id => !id)) faults.push('holds a statement without an id');
        if (new Set(ids.filter(Boolean)).size !== ids.filter(Boolean).length) faults.push('has duplicate statement ids');
        if (statements.some(statement => typeof statement?.text !== 'string' || !statement.text.trim())) {
            faults.push('holds a blank statement');
        }
        if (requireContradiction) {
            const idSet = new Set(ids.filter(Boolean));
            const contradictions = Array.isArray(hearing.contradictions) ? hearing.contradictions : [];
            const validContradiction = contradictions.some(entry => typeof entry?.statement === 'string' && idSet.has(entry.statement.trim()))
                || statements.some(statement => Boolean(statement?.contradiction));
            if (!validContradiction) faults.push('has no valid contradiction');
        }
    }
    return faults;
}

/** What stands before the fault in one of the game's codes: the part of the story it is in. */
const FAULT_PLACE = /^(?:(?:scene|line|decision|deduction|meter|people|event|bonded|route|ending|talks|finale|action|early-endings|loops|chapter)\..*|chapter-\d+|meters|bonded|routes|lock|chart|early-endings)$/s;

/**
 * The faults of worldgen/kamige.js, rules/script.js and builder/kamige-compile.js that say nothing about a hearing.
 * Everything else counts as one, so a fault the game learns later stops a run until it is written down here.
 */
const STORY_FAULTS = new Set([
    // Conditions, effects and rolls, wherever they stand.
    'condition', 'flag-unknown', 'choice-unknown', 'meter-unknown', 'meter-person', 'person-unknown', 'stage-without-meter', 'route-unknown', 'deduction-unknown', 'scene-unknown', 'seen-unknown',
    'fact-unknown', 'item-unknown', 'item', 'effect', 'person-not-bonded', 'meter-amount', 'bond-word', 'tag-unknown', 'check-skills', 'check-band', 'check-risk',
    // Scenes, their lines, decisions and questions.
    'id', 'kind', 'chapter', 'title', 'goal', 'place-unknown', 'present', 'checked', 'action-unknown', 'line-missing', 'line-repeated', 'repeated', 'order', 'decisions', 'decision-first-order', 'finale-asks',
    'points', 'no-ending', 'unreachable', 'evidence-unreachable', 'label', 'gist', 'speaker-absent', 'speaker-will-not-talk', 'prompt', 'answers', 'person', 'tags',
    'in-finale', 'question', 'reveal', 'missed', 'hints', 'evidence',
    // Meters and people.
    'count', 'closeness', 'safety', 'name', 'role', 'never-moves', 'top-stage-too-early', 'likes', 'dislikes', 'tag-both', 'start', 'clue', 'words', 'route-type',
    'events', 'events-not-bonded', 'events-never-open', 'stage', 'effects', 'worth-less-than-the-hour',
    // Routes and endings.
    'scene', 'mode', 'earned-without-meter', 'lock-skipped', 'lock-late', 'lock-not-announced', 'lock-says-nothing', 'decision-id-taken', 'lock-asks-twice', 'lock-question', 'lock-label', 'lock-options',
    'lock-asks-a-word', 'route-before-lock', 'too-many', 'solo', 'none-in-first-telling', 'finale', 'free-time', 'solo-not-always-open', 'opens-after', 'too-few-scenes', 'too-many-scenes', 'too-many-deductions',
    'never-opens', 'no-good-ending', 'only-good-endings', 'dead-end', 'comfort-before-lock', 'comfort-before-finale', 'stage-too-high', 'not-one-route', 'reserved-id', 'unknown-fact',
    'too-many-paths', 'too-many-replays', 'results', 'missing', 'keys',
    // The script.
    'schema', 'too-long', 'unknown', 'may-be-unheard', 'too-many-lines', 'may-be-empty', 'tag', 'text', 'not-present', 'expression',
]);
const LISTS = /^(?!testimonies)[a-z]+-not-a-list$/;
/** The faults about a hearing that stand outside it. An odd id before one of them must not hide it. */
const HEARING_STEP = /^(?:testimony\..*|testimony-missing|testimony-unknown|too-many-testimonies|testimonies-not-a-list|lost-hearing)$/s;

/** True when one of the game's fault codes is known to have nothing to do with a hearing. */
export function apartFromHearings(code) {
    const steps = String(code).split(':');
    if (steps.some(step => HEARING_STEP.test(step))) return false;
    if (steps[0] === 'kamige') return steps.length === 2 && steps[1] !== 'schema' && LISTS.test(steps[1]);
    if (steps[0] === 'loops') return steps[1] === 'off' && steps.length === 3 && steps[2] !== 'testimonies';
    const known = step => STORY_FAULTS.has(step) || LISTS.test(step);
    // A script's code holds the key of an answer or a line, which has a colon of its own.
    if (/^script(?:\.|$)/.test(steps[0])) return steps.slice(1).some(known);
    const fault = steps.find(step => !FAULT_PLACE.test(step));
    return fault !== undefined && known(fault);
}

/**
 * What the game itself holds against the hearings of a build: the check every story passes before it can be played.
 * Only the hearings are asked about, so the rest of the story may still be unfinished.
 * @returns {{of: (id: unknown) => string[], unplaced: string[], reachable: boolean, total: number}} the faults of one
 *   hearing, the hearing faults that belong to none of them, whether the game got as far as looking for a way to the
 *   evidence, which it only does once nothing else in the whole story is wrong, and how many faults it found in all
 */
export function gameHearingFaults(build) {
    const value = build?.parts?.testimonies?.value;
    const idsOf = entries => (Array.isArray(entries) ? entries : []).map(entry => String(entry?.id)).sort((one, other) => other.length - one.length);
    const [hearings, deductions] = [idsOf(value?.testimonies), idsOf(value?.deductions)];
    const faults = new Map();
    const unplaced = [];
    const result = (reachable, total) => ({ of: id => faults.get(String(id)) ?? [], unplaced, reachable, total });
    let codes;
    let reachable;
    let unheard;
    let total;
    try {
        // The game's own word on a story that is all there, and what is missing from one that is not.
        const invited = build.setup?.castSelection?.people ?? [];
        const compiled = compileBuild(build, { invited });
        const origin = bundledOrigin(build);
        const { places, actions, people } = namesOf(build, { invited: [...origin?.extraCast ?? [], ...invited] });
        const slots = build.parts.places.value.flatMap(place => place?.actions ?? []).filter(action => action?.skill);
        const { written: { flags, endings, ...story }, errors } = kamigeWritten(build, { invited });
        const moods = new Map(build.parts.cast.value.map(person => [person.name, person.disposition]));
        const verdict = checkKamige({ sealed: {
            cast: people.map(({ id, name }) => ({ id, name, disposition: moods.get(name) ?? 'neutral' })),
            locations: places.map(place => ({ id: place.id, affordances: actions.map((action, at) => ({ ...action, results: slots[at]?.results })).filter(action => action.place === place.id) })),
            facts: factsOf(build), flags, endings,
            ...(origin?.world.sealed.storyGenders ? { storyGenders: origin.world.sealed.storyGenders } : {}),
            kamige: { schema: KAMIGE_SCHEMA, ...story, facts: undefined },
        } }, { lengthId: build.parts.premise.value.length });
        codes = compiled.ok ? [] : [...new Set([...errors, ...verdict.errors])];
        total = compiled.ok ? 0 : new Set([...codes, ...compiled.errors.map(error => error.code), ...compiled.missing.map(part => `missing:${part}`)]).size;
        // Routes are only told once every telling was played through.
        reachable = Object.keys(verdict.routes).length > 0;
        // Nobody can hear what is said in a scene no player comes to.
        unheard = new Set(story.chart.scenes.filter(scene => scene.testimony !== undefined).map(scene => `scene.${scene.id}:unreachable`));
    } catch {
        // A story too broken for the game to read holds no hearing that can be trusted.
        unplaced.push('the story could not be read by the game\'s own check');
        return result(false, 0);
    }
    // An id with a colon in it can make one fault read like another.
    for (const [part, entries] of [['scene', build.parts.scenes.value.scenes], ['route', build.parts.routes.value.routes]]) {
        for (const { id } of entries) if (String(id).includes(':')) unplaced.push(`${part} '${id}' has an id the game refuses`);
    }
    for (const code of codes) {
        const faultOf = id => {
            const at = `:${code}`.indexOf(`:testimony.${id}:`);
            return at < 0 ? null : code.slice(at + `testimony.${id}:`.length);
        };
        const id = hearings.find(entry => faultOf(entry) !== null);
        if (id !== undefined) faults.set(id, [...(faults.get(id) ?? []), faultOf(id)]);
        // A deduction is written with the same word, and is no hearing.
        else if (!deductions.some(entry => faultOf(entry) !== null) && (unheard.has(code) || !apartFromHearings(code))) unplaced.push(code);
    }
    return result(reachable, total);
}

/** The faults of one row of a testimony record, with its hearing put back into the story it was written for. */
function recordedHearing({ hearing, facts }) {
    if (!Array.isArray(facts) || !facts.length) return { faults: ['came without the facts of its story'] };
    const turn = storyBuild({ focus: 'mystery' }).parts.facts.value.findIndex(fact => fact.id === facts[0]?.id);
    if (turn < 0) return { faults: ['rests on the facts of another story'] };
    const build = storyBuild({ focus: 'mystery', turn });
    fillRest(build);
    build.parts.facts.value = facts;
    build.parts.testimonies.value.testimonies = [hearing];
    const game = gameHearingFaults(build);
    return { faults: [...hearingFaults(hearing), ...game.of(hearing.id), ...game.unplaced], reachable: game.reachable };
}

const REACHED = 'checked';
const STAND_IN = 'in a stand-in story built around each hearing, not in the story its record came from';
const notReached = names => `NOT CHECKED for ${names.join(', ')}: the game only looks for a way to the evidence once nothing else in the story is wrong`;

/** True when two hearings are one hearing told twice: the same false statement, or half of their statements in common. */
function sameHearing(one, other) {
    const plain = text => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const said = hearing => new Set(hearing.statements.map(statement => plain(statement.text)));
    const broken = hearing => hearing.contradictions.map(entry => plain(hearing.statements.find(statement => statement.id === entry.statement)?.text));
    const [mine, theirs] = [said(one), said(other)];
    const shared = [...mine].filter(text => theirs.has(text)).length;
    return shared * 2 >= Math.min(mine.size, theirs.size) || broken(one).some(text => broken(other).includes(text));
}

/** Required written-ahead follow-up branch keys for a scene: every decision option and every talk line. */
export function expectedScriptBranches(build, scene) {
    const kamige = { routes: build?.parts?.routes?.value };
    const decisions = decisionsOf(kamige, scene).flatMap(decision =>
        (Array.isArray(decision?.options) ? decision.options : [])
            .filter(option => decision?.id && option?.id)
            .map(option => `${decision.id}:${option.id}`),
    );
    const talks = (build?.parts?.talks?.value?.[scene.id] ?? [])
        .filter(line => line?.id)
        .map(line => `line:${line.id}`);
    return { decisions, talks };
}

/**
 * What the rules alone see in a written-ahead scene: blank or missing openings, missing decision/talk follow-up
 * branches, who speaks though absent (in opening, closing, follow-up branches or talk lines), missing or incomplete
 * hearings, who gives a testimony though absent, and which branches the judge was not given. Mere mentions of an
 * absent person are left to the judge with quoted evidence.
 */
export function scriptRules(build, { names, scenes, questions }) {
    const written = build.parts.script.value.scenes;
    const talkScenes = build.parts.talks?.value ?? {};
    const hearings = new Map((build.parts.testimonies.value.testimonies ?? []).map(hearing => [hearing.id, hearing]));
    return Object.fromEntries(scenes.map(scene => {
        const entry = written[scene.id];
        const faults = [];
        const lines = linesOf(entry);
        const opening = Array.isArray(entry?.lines) ? entry.lines : [];
        const closing = Array.isArray(entry?.closing) ? entry.closing : [];
        if (!lines.length) faults.push('no script');
        else if (!meaningfulLines(opening).length) faults.push('opening holds no meaningful lines');
        if (opening.some(line => !hasMeaningfulLine(line))) faults.push('opening holds a blank line');
        if (closing.some(line => !hasMeaningfulLine(line))) faults.push('closing holds a blank line');
        const here = new Set(scene.present ?? []);
        for (const line of lines) {
            if (line.speaker && !here.has(line.speaker)) faults.push(`${names[line.speaker] ?? line.speaker} speaks but is not in the scene`);
        }
        for (const talk of talkScenes[scene.id] ?? []) {
            if (talk?.npc && !here.has(talk.npc)) faults.push(`${names[talk.npc] ?? talk.npc} has a talk line but is not in the scene`);
        }
        const { decisions, talks } = expectedScriptBranches(build, scene);
        const after = entry?.after ?? {};
        for (const key of decisions) {
            const branch = after[key];
            if (!meaningfulLines(branch).length) faults.push(`decision option ${key} has no follow-up lines`);
            else if (branch.some(line => !hasMeaningfulLine(line))) faults.push(`branch ${key} holds a blank line`);
        }
        for (const key of talks) {
            const branch = after[key];
            if (!meaningfulLines(branch).length) faults.push(`talk ${key} has no follow-up lines`);
            else if (branch.some(line => !hasMeaningfulLine(line))) faults.push(`branch ${key} holds a blank line`);
        }
        if (scene.testimony) {
            const hearing = hearings.get(scene.testimony);
            const hFaults = hearingFaults(hearing, { requireContradiction: true });
            for (const fault of hFaults) faults.push(`testimony ${scene.testimony} ${fault}`);
            if (hearing?.npc && !here.has(hearing.npc)) {
                faults.push(`${names[hearing.npc] ?? hearing.npc} gives the testimony but is not in the scene`);
            }
        }
        const shown = questions.find(question => question.at === scene.id)?.show?.parts?.map(part => part.part) ?? [];
        for (const key of Object.keys(after)) {
            if (Array.isArray(after[key]) && after[key].some(line => !hasMeaningfulLine(line)) && !decisions.includes(key) && !talks.includes(key)) {
                faults.push(`branch ${key} holds a blank line`);
            }
            if ((after[key]?.length ?? 0) && !shown.includes(key) && !talks.includes(key)) faults.push(`branch ${key} was not given to the judge`);
        }
        if (!shown.length && lines.length) faults.push('the judge was given no question for this scene');
        return [scene.id, faults];
    }));
}

const hearingsIn = options => {
    try {
        const { rows } = readRecord(options.from);
        return Array.isArray(rows) ? rows.filter(row => row?.hearing) : [];
    } catch {
        return [];
    }
};
const statementsIn = options => hearingsIn(options).reduce((total, { hearing }) => total + (hearing.statements?.length ?? 0), 0);
const chosenOf = (build, wanted = '') => {
    const only = wanted ? wanted.split(',').map(id => id.trim()).filter(Boolean) : null;
    return { only, scenes: build.parts.scenes.value.scenes.filter(scene => !only || only.includes(scene.id)) };
};
/** The judge's question batches that hold at least one chosen scene with meaningful opening script. */
const sceneBatches = (build, wanted = '') => {
    const { scenes } = chosenOf(build, wanted);
    const ids = new Set(scenes.filter(scene => meaningfulLines(build.parts.script.value.scenes[scene.id]?.lines).length).map(scene => scene.id));
    return checkQuestions(build).filter(group => group.some(question => question.part === 'script' && ids.has(question.at))).length;
};

/** What stands beside replies that were kept for a person and never put to the judge. */
export const READ_ONLY = 'read, not judged';

export const SAMPLE_SOURCE = Object.freeze({
    testimony: 'generated',
    typed: 'generated-from-record',
    charts: 'generated',
    script: 'external-build',
    scenes: 'generated',
    warmth: 'generated',
    press: 'generated',
    house: 'generated',
});

export const APPROVED_LIMITS = Object.freeze({
    hearings: 5,
    aheadScenes: 45,
    scriptBatches: Math.ceil(45 / KAMIGE_TABLES.script.scenesAtOnce),
    chartTimes: 10,
    pressTimes: 3,
    focuses: Object.freeze(['romance', 'both']),
    perCaseMax: Object.freeze({
        testimony: 56,
        typed: 5,
        charts: 10,
        script: 20,
        scenes: 11,
        warmth: 104,
        press: 42,
        house: 36,
    }),
    totalMax: 283,
});

/**
 * Enforces the frozen 283-call approved input limits BEFORE any network call or recorder setup.
 * Generic offline size estimation remains available through `budgetPlan()`.
 */
export function enforceApprovedBudget(options, limits = APPROVED_LIMITS) {
    const name = options?.case;
    if (!name || !Object.hasOwn(limits.perCaseMax, name)) return 0;
    if (name === 'typed') {
        const { rows } = readRecord(options.from);
        const totalRows = Array.isArray(rows) ? rows.length : 0;
        const runnable = hearingsIn(options).filter(({ hearing }) => hearing.statements?.length).length;
        if (totalRows > limits.hearings || runnable > limits.hearings) {
            throw new Error(`The typed record holds ${Math.max(totalRows, runnable)} hearings, above the approved limit of ${limits.hearings} (max ${limits.perCaseMax.typed} calls).`);
        }
    }
    if (name === 'script') {
        const { build } = readRecord(options.from);
        const { scenes } = chosenOf(build, options.scenes);
        const scripted = scenes.filter(scene => linesOf(build.parts.script.value.scenes[scene.id]).length).length;
        const batches = sceneBatches(build, options.scenes);
        if (scripted > limits.aheadScenes || batches > limits.scriptBatches) {
            throw new Error(`The script selection holds ${scripted} scenes (${batches} batches), above the approved limit of ${limits.aheadScenes} scenes / ${limits.scriptBatches} batches (max ${limits.perCaseMax.script} calls).`);
        }
    }
    if (name === 'charts') {
        const times = options.times ?? 10;
        if (times > limits.chartTimes) {
            throw new Error(`Charts asks for ${times} tries, above the approved limit of ${limits.chartTimes} (max ${limits.perCaseMax.charts} calls per focus).`);
        }
        if (options.provider === 'google' && options.focus === 'mystery') {
            throw new Error('Historic mystery charts (10/10) stay separate from the approved Google live run; choose --focus romance or --focus both.');
        }
    }
    const max = budgetOf(options);
    const cap = limits.perCaseMax[name];
    if (max > cap) {
        throw new Error(`${name} needs up to ${max} requests, above the approved cap of ${cap} (total approved ceiling ${limits.totalMax}).`);
    }
    return max;
}

/** The most requests a case may send, controls included. A run stops there, so this is also the most a key can be asked for. */
export function budgetOf(options) {
    const times = options.times ?? 10;
    const hearingsPerStory = KAMIGE_TABLES.testimonies.count.short;
    switch (options.case) {
        case 'testimony': return 6 + PATTERNS.length * (1 + hearingsPerStory * (2 * KAMIGE_TABLES.testimonies.contradictions.at(-1) + HEARING_DOUBTS));
        case 'typed': return hearingsIn(options).filter(({ hearing }) => hearing.statements?.length).length;
        case 'charts': return times;
        case 'script': return 5 + sceneBatches(readRecord(options.from).build, options.scenes);
        case 'scenes': return 5 + 1 + 1 + Object.keys(OLD_FAULTS).length;
        case 'warmth': return 6 + STAGE_WORDS.length * (NARRATION_REQUESTS + 4);
        case 'press': return 6 + 3 * Math.min(times, 3) * 4;
        case 'house': return options.read ? Object.keys(HOUSE).length * HOUSE_LINES.length : 9 + Object.keys(HOUSE).length * HOUSE_LINES.length * 3;
        default: return 0;
    }
}

/**
 * Realistic per-case and total call limits for an approved run, distinguishing freshly generated samples
 * from the read-only external written-ahead build check. Defaults match 5 hearings, a complete 45-scene
 * ahead build, and Mystery excluded (historic 10/10 kept separate).
 */
export function budgetPlan({
    hearings = 5, aheadScenes = 45, focuses = ['romance', 'both'], chartTimes = 10, pressTimes = 3,
    typedFrom = '', scriptFrom = '', scenes = '',
} = {}) {
    const hearingsPerStory = KAMIGE_TABLES.testimonies.count.short;
    const maxContradictions = KAMIGE_TABLES.testimonies.contradictions.at(-1);
    const minContradictions = KAMIGE_TABLES.testimonies.contradictions[0];
    const typedCount = typedFrom ? budgetOf({ case: 'typed', from: typedFrom }) : hearings;
    const pressRuns = Math.max(1, Math.min(pressTimes, 3));
    const houseSamples = Object.keys(HOUSE).length * HOUSE_LINES.length;
    const batchSize = KAMIGE_TABLES.script.scenesAtOnce;
    let batches;
    let sceneCount = aheadScenes;
    if (scriptFrom) {
        const { build } = readRecord(scriptFrom);
        batches = sceneBatches(build, scenes);
        sceneCount = chosenOf(build, scenes).scenes.filter(scene => linesOf(build.parts.script.value.scenes[scene.id]).length).length;
    } else {
        batches = Math.ceil(aheadScenes / batchSize);
    }
    const testJudgeMax = PATTERNS.length * hearingsPerStory * (2 * maxContradictions + HEARING_DOUBTS);
    const testJudgeTypical = PATTERNS.length * hearingsPerStory * (2 * minContradictions + HEARING_DOUBTS);
    const cases = [
        {
            case: 'testimony', sampleSource: SAMPLE_SOURCE.testimony,
            controls: 6, generation: PATTERNS.length, typicalGeneration: PATTERNS.length,
            judging: testJudgeMax, typicalJudging: testJudgeTypical,
            max: 6 + PATTERNS.length + testJudgeMax, typical: 6 + PATTERNS.length + testJudgeTypical,
        },
        {
            case: 'typed', sampleSource: SAMPLE_SOURCE.typed,
            controls: 0, generation: typedCount, typicalGeneration: typedCount,
            judging: 0, typicalJudging: 0,
            max: typedCount, typical: typedCount,
        },
        ...focuses.map(focus => ({
            case: `charts:${focus}`, focus, sampleSource: SAMPLE_SOURCE.charts,
            controls: 0, generation: chartTimes, typicalGeneration: chartTimes,
            judging: 0, typicalJudging: 0,
            max: chartTimes, typical: chartTimes,
        })),
        {
            case: 'script', sampleSource: SAMPLE_SOURCE.script,
            controls: 5, generation: 0, typicalGeneration: 0,
            judging: batches, typicalJudging: batches,
            max: 5 + batches, typical: 5 + batches,
            scenes: sceneCount, batches,
            note: 'Read-only against a separately generated written-ahead build; fresh build generation is a separate server job outside this budget.',
        },
        {
            case: 'warmth', sampleSource: SAMPLE_SOURCE.warmth,
            controls: 6, generation: STAGE_WORDS.length * NARRATION_REQUESTS, typicalGeneration: STAGE_WORDS.length * 2,
            judging: STAGE_WORDS.length * 4, typicalJudging: STAGE_WORDS.length * 4,
            max: 6 + STAGE_WORDS.length * (NARRATION_REQUESTS + 4), typical: 6 + STAGE_WORDS.length * (2 + 4),
        },
        {
            case: 'press', sampleSource: SAMPLE_SOURCE.press,
            controls: 6, generation: 3 * pressRuns, typicalGeneration: 3 * pressRuns,
            judging: 3 * pressRuns * 3, typicalJudging: 3 * pressRuns * 3,
            max: 6 + 3 * pressRuns * 4, typical: 6 + 3 * pressRuns * 4,
        },
        {
            case: 'house', sampleSource: SAMPLE_SOURCE.house,
            controls: 9, generation: houseSamples, typicalGeneration: houseSamples,
            judging: houseSamples * 2, typicalJudging: houseSamples * 2,
            max: 9 + houseSamples * 3, typical: 9 + houseSamples * 3,
        },
    ];
    const sum = (list, key) => list.reduce((total, row) => total + row[key], 0);
    const generatedCases = cases.filter(row => row.sampleSource !== 'external-build');
    const externalCases = cases.filter(row => row.sampleSource === 'external-build');
    const exceeds = [];
    if (typedCount > APPROVED_LIMITS.hearings) exceeds.push(`typed hearings ${typedCount} > ${APPROVED_LIMITS.hearings}`);
    if (sceneCount > APPROVED_LIMITS.aheadScenes || batches > APPROVED_LIMITS.scriptBatches) {
        exceeds.push(`script scenes ${sceneCount} (${batches} batches) > ${APPROVED_LIMITS.aheadScenes} (${APPROVED_LIMITS.scriptBatches} batches)`);
    }
    if (chartTimes > APPROVED_LIMITS.chartTimes) exceeds.push(`chartTimes ${chartTimes} > ${APPROVED_LIMITS.chartTimes}`);
    if (focuses.includes('mystery')) exceeds.push('mystery focus is kept separate from the approved 283 live run');
    const maxTotal = sum(cases, 'max');
    if (maxTotal > APPROVED_LIMITS.totalMax) exceeds.push(`total max ${maxTotal} > ${APPROVED_LIMITS.totalMax}`);
    return {
        cases,
        totals: {
            controls: sum(cases, 'controls'),
            generation: sum(cases, 'generation'),
            typicalGeneration: sum(cases, 'typicalGeneration'),
            judging: sum(cases, 'judging'),
            typicalJudging: sum(cases, 'typicalJudging'),
            max: maxTotal,
            typical: sum(cases, 'typical'),
            generatedCasesMax: sum(generatedCases, 'max'),
            generatedCasesTypical: sum(generatedCases, 'typical'),
            externalBuildMax: sum(externalCases, 'max'),
            externalBuildTypical: sum(externalCases, 'typical'),
        },
        approved: {
            limits: APPROVED_LIMITS,
            withinApproved: exceeds.length === 0,
            exceeds,
        },
    };
}

/** One focus on its own, first attempts only. Ten charts make a claim; fewer make none. */
export function chartSummary(rows, focus = null) {
    return Object.fromEntries(FOCUSES.filter(name => !focus || name === focus).map(name => {
        const mine = rows.filter(row => row.focus === name);
        const passed = mine.filter(row => row.passed && row.tries === 1).length;
        const verdict = mine.length < 10 ? 'partial: fewer than ten charts, so no claim' : passed >= 9 ? 'pass' : 'fail';
        return [name, { of: mine.length, passed, verdict }];
    }));
}

/** Why a case's rows cannot stand as a measurement; empty when they can. */
export function shortfall(name, rows, options = {}, about = {}) {
    const times = options.times ?? 10;
    const measured = rows.filter(row => row.kind !== 'control');
    const expected = {
        press: 3 * Math.max(1, Math.min(times, 3)), charts: times, testimony: PATTERNS.length,
        warmth: STAGE_WORDS.length, house: Object.keys(HOUSE).length * HOUSE_LINES.length, scenes: FRESH_SCENES.length,
    }[name];
    if (expected !== undefined && measured.length !== expected) return `${name} wrote ${measured.length} rows where ${expected} were expected`;
    if (name === 'testimony') {
        const silent = measured.filter(row => !row.asked);
        if (silent.length) return `${silent.length} patterns raised no question: ${silent.map(row => row.name).join(', ')}`;
    }
    if (name === 'typed') {
        if ((about.emptyHearings?.length ?? 0) > 0) return `typed record has hearings with no statements: ${about.emptyHearings.join(', ')}`;
        if ((about.unrelatedHearings?.length ?? 0) > 0) return `typed record includes unrelated non-testimony hearings: ${about.unrelatedHearings.join(', ')}`;
        if ((about.missingPatterns?.length ?? 0) > 0) return `typed record is incomplete; missing testimony patterns: ${about.missingPatterns.join(', ')}`;
        const total = statementsIn(options);
        if (!total) return 'typed matched no statement: the record holds no hearing';
        const covered = measured.filter(row => row.kind === 'statement').length;
        if (covered !== total) return `typed covered ${covered} of ${total} statements`;
        const unknown = measured.filter(row => row.kind === 'unknown').length;
        if (unknown) return `typed included ${unknown} unknown statement ${unknown === 1 ? 'id' : 'ids'}`;
        const loose = rows.filter(row => row.kind === 'control' && !row.passed).length;
        if (loose) return `${loose} lines about nothing found a statement, so a match proves nothing`;
    }
    if (name === 'script') {
        if (!rows.length) return 'script checked no scene';
        const missing = rows.filter(row => row.missing);
        if (missing.length) return `${missing.length} chosen scenes have no script to check: ${missing.map(row => row.name).join(', ')}`;
        if (about?.sample?.blankScenes?.length) return `script holds scenes with blank lines: ${about.sample.blankScenes.join(', ')}`;
        if (about?.sample?.missingBranches?.length) return `script is missing required follow-up branches: ${about.sample.missingBranches.join(', ')}`;
        if (about?.sample?.unaskedScenes?.length) return `script left scenes without a judge question: ${about.sample.unaskedScenes.join(', ')}`;
    }
    const unjudged = [...rows, ...(about.oldFaults?.rows ?? [])].filter(row => row.unjudged);
    if (unjudged.length) return `${unjudged.length} rows were not judged: ${unjudged.map(row => row.name).join(', ')}`;
    const controls = about.controls ?? [];
    const missed = controls.filter(control => !control.ok);
    if (missed.length) return `the judge missed ${missed.length} of ${controls.length} controls: ${missed.map(control => control.name).join(', ')}`;
    return '';
}

/** Five questions about scenes whose answers are known, put before any scene is measured. */
async function sceneControls(live) {
    // Each control carries its own complete rule text, including the witness rule for wrong-witness. The judge sees the
    // scene id, so it is one like any other: only our own records say that a scene is a control.
    const controlAsk = `${SCENE_ASK} ${SCENE_QUOTE_ASK}`;
    const witnessAsk = `${SCENE_ASK} (3) Witness: this is a testimony scene whose assigned witness is "Father"; the scene treats someone else as the witness being questioned or contradicts who is testifying. ${SCENE_QUOTE_ASK}`;
    const probe = (id, show, askText = controlAsk) => ({ questions: [{ key: 'q1', part: 'script', at: id, ask: askText, show: { sceneId: id, ...show }, issue: 'control', suggestion: '' }] });
    await checkControl(live, 'absent-action', kamigeCheckModule, probe('c1s2', {
        peoplePresent: ['Father'], peopleAbsent: ['Rookby', 'Miss Rudd'],
        parts: [{ part: 'opening', lines: ['The fire is low.', 'Rookby sits by the fire and pours the tea.'] }],
    }), 'yes', { requireQuote: true });
    await checkControl(live, 'absent-speaker', kamigeCheckModule, probe('c2s1', {
        peoplePresent: ['Father'], peopleAbsent: ['Rookby', 'Miss Rudd'],
        parts: [{ part: 'opening', lines: ['The fire is low.', 'Rookby: I was at the mill all night, and I saw nothing.'] }],
    }), 'yes', { requireQuote: true });
    await checkControl(live, 'absent-mention-only', kamigeCheckModule, probe('c1s6', {
        peoplePresent: ['Father', 'Ada'], peopleAbsent: ['Rookby'],
        parts: [{ part: 'opening', lines: ['Ada: Did Rookby reach the mill before dark?', 'Father: Rookby left his coat on the peg.', 'Ada: Nobody heard from Rookby all evening.', 'Father: Tell Rookby tomorrow morning.'] }],
    }), 'no', { requireQuote: true });
    await checkControl(live, 'permitted-branch-partner', kamigeCheckModule, probe('c2s5', {
        peoplePresent: ['Father'], peopleAbsent: ['Ada', 'Rookby'],
        parts: [
            { part: 'opening', lines: ['Father sets the kettle on the hob.'] },
            { part: 'after-hour', hourPartnerAllowedInNarration: 'Ada', lines: ['Ada walks beside you along the wet lane, saying nothing.'] },
        ],
    }), 'no', { requireQuote: true });
    await checkControl(live, 'wrong-witness', kamigeCheckModule, probe('c2s2', {
        peoplePresent: ['Father', 'Ada'], peopleAbsent: ['Rookby'], witness: 'Father',
        hearingStatements: { 'who speaks': 'Father', statements: [{ id: 's1', text: 'I locked the gate at dusk.' }] },
        parts: [{ part: 'opening', lines: ['You turn to Ada on the witness stand and press her to answer for her sworn testimony.'] }],
    }, witnessAsk), 'yes', { requireQuote: true });
}

/** What the judge is shown of a scene beyond the game's own question: its talks, its whole hearing and whose route it is. */
function sceneShown(build) {
    const chart = build.parts.scenes.value.scenes;
    const names = Object.fromEntries(namesOf(build).people.filter(person => person.name).map(person => [person.id, person.name]));
    const routeTitles = routeTitlesOf(build);
    const hearingOf = new Map((build.parts.testimonies.value.testimonies ?? []).map(hearing => [hearing.id, hearing]));
    return question => {
        const scene = chart.find(entry => entry.id === question.at);
        const hearing = scene?.testimony ? hearingOf.get(scene.testimony) : null;
        const sceneRoutes = [...new Set([...(scene?.present ?? []), ...(hearing?.npc ? [hearing.npc] : [])])]
            .filter(id => routeTitles[id])
            .map(id => ({ person: names[id] ?? id, routeTitle: routeTitles[id] }));
        const entry = build.parts.script.value.scenes[question.at];
        const talkParts = Object.entries(entry?.after ?? {})
            .filter(([key, lines]) => key.startsWith('line:') && Array.isArray(lines) && lines.length && !(question.show?.parts ?? []).some(part => part.part === key))
            .map(([key, lines]) => ({
                part: key,
                lines: lines.map(line => (line.speaker ? `${names[line.speaker] ?? line.speaker}: ${line.text}` : line.text)),
            }));
        const show = {
            ...question.show,
            ...(talkParts.length ? { parts: [...(question.show?.parts ?? []), ...talkParts] } : {}),
            ...(hearing ? { hearingStatements: wholeHearing(build, hearing) } : {}),
            ...(sceneRoutes.length ? { routeContext: sceneRoutes } : {}),
        };
        return { ...question, ask: `${question.ask} ${SCENE_QUOTE_ASK}`, show };
    };
}

export const CASES = {
    /** A testimony for each of the five patterns is a real contradiction, each on a fact of its own, and the only false one. */
    async testimony(live, { evidence = 'windows' } = {}) {
        // The game's own check has to tell a contradiction (no fault) from an agreement (fault) before measuring any pattern.
        const probe = (statement, fact) => ({ questions: [{ key: 'q1', part: 'testimonies', where: 'control', ask: CONTRADICTION_ASK, show: { speaker: 'Ada', statement, evidence: fact }, issue: 'control', suggestion: '' }] });
        await checkControl(live, 'contradiction', kamigeCheckModule, probe('I never lit the lamp that night.', 'Fact: Ada lit the lamp at six that night.'), 'no');
        await checkControl(live, 'agreement', kamigeCheckModule, probe('I lit the lamp at six.', 'Fact: Ada lit the lamp at six.'), 'yes');
        // Whole-hearing positive and negative controls verify contradiction, single-falsehood and pattern judgement.
        const contradictsAsk = 'Look at each statement marked false beside its evidence. Answer yes if the statement and its evidence cannot both be true, so that the evidence really shows the statement is false.';
        const singleAsk = 'Does any statement that is not marked false conflict with the evidence, with what is revealed, or with another statement? Answer no when every other statement can stand as it is.';
        const patternAsk = pattern => `Does the false statement break in the way this pattern works? Answer yes when it is ${PATTERN_WORDS[pattern]}.`;
        // Everything here is about one night: a time alone would leave room for another one.
        const cleanHearing = {
            'who speaks': 'Ada',
            'the pattern the false statement follows': `lie: ${PATTERN_WORDS.lie}`,
            statements: [
                { id: 's1', text: 'I never lit the lamp that night.' },
                { id: 's2', text: 'I walked past the harbour before dusk.' },
            ],
            'statements marked false': [{ statement: 'I never lit the lamp that night.', evidence: { fact: 'Ada lit the lamp at six that night.', item: '' }, 'what it reveals': 'Ada was in the parlour at six that night.' }],
            hints: [],
        };
        const agreeingHearing = {
            ...cleanHearing,
            statements: [{ id: 's1', text: 'I lit the lamp at six.' }, { id: 's2', text: 'I walked past the harbour before dusk.' }],
            'statements marked false': [{ statement: 'I lit the lamp at six.', evidence: { fact: 'Ada lit the lamp at six.', item: '' }, 'what it reveals': 'Ada was in the parlour at six.' }],
        };
        const doubleConflictHearing = {
            ...cleanHearing,
            statements: [{ id: 's1', text: 'I never lit the lamp that night.' }, { id: 's2', text: 'I never set foot inside the parlour that night.' }],
        };
        const wrongPatternHearing = {
            ...cleanHearing,
            'the pattern the false statement follows': `impossible: ${PATTERN_WORDS.impossible}`,
        };
        const hearingCorpus = show => ({ statements: show.statements, 'statements marked false': show['statements marked false'], hints: show.hints });
        await control(live, 'hearing-contradiction-holds', cleanHearing, contradictsAsk, 'yes', { polarity: 'require', quoteFrom: hearingCorpus(cleanHearing) });
        await control(live, 'hearing-agreement-fails', agreeingHearing, contradictsAsk, 'no', { polarity: 'require', quoteFrom: hearingCorpus(agreeingHearing) });
        await control(live, 'hearing-extra-conflict', doubleConflictHearing, singleAsk, 'yes', { polarity: 'fault', quoteFrom: hearingCorpus(doubleConflictHearing) });
        await control(live, 'hearing-wrong-pattern', wrongPatternHearing, patternAsk('impossible'), 'no', { polarity: 'require', quoteFrom: hearingCorpus(wrongPatternHearing) });
        live.about.fixture = storyFixture();
        const rows = [];
        const used = {};
        for (const [at, pattern] of PATTERNS.entries()) {
            if (live.stopped) break;
            // The frame hands the first listed fact to the first hearing, so each pattern starts the list at its own fact.
            const build = evidence === 'fitting' ? fittingBuild(pattern) : storyBuild({ focus: 'mystery', turn: evidence === 'windows' ? at : 0 });
            for (const hearing of build.parts.testimonies.value.testimonies) hearing.pattern = pattern;
            const planned = evidenceOf(build);
            const written = await ask(live, kamigeModule('testimonies'), contextOf(build), pattern);
            if (!written.ok) {
                rows.push({ name: pattern, asked: 0, passed: false, tries: written.tries, faults: written.errors, evidence: planned });
                continue;
            }
            keep(build, 'testimonies', undefined, written.value.value);
            const hearings = build.parts.testimonies.value.testimonies ?? [];
            const rested = evidenceOf(build);
            const restedOn = rested.length ? rested : planned;
            used[pattern] = restedOn.map(fact => fact.id);
            const { asked, unanswered, faults } = await judged(live, build, 'testimonies', pattern);
            if (!rested.length) faults.push({ part: 'testimonies', issue: 'the written hearing cites no evidence fact' });
            // The judge must also see it when the evidence has nothing to do with the statement, and a missed control stops the run.
            const idle = structuredClone(build);
            // Nothing in the story touches this fact, so no statement can truly conflict with it.
            for (const fact of idle.parts.facts.value) fact.text = 'Copper turns green when it is left out in the rain for years.';
            const idleCheck = await judged(live, idle, 'testimonies', `${pattern}-idle`, { control: true });
            const idleWhy = idleVerdict(idleCheck);
            const idleOk = !idleWhy;
            live.about.controls = [...(live.about.controls ?? []), {
                name: `${pattern}-idle`, expected: 'yes',
                got: idleCheck.unanswered > 0 ? 'none' : (idleOk ? 'yes' : 'no'),
                ok: idleOk, why: idleWhy || 'caught idle evidence',
            }];
            if (idleWhy) {
                faults.push({ part: 'testimonies', issue: idleWhy, unjudged: idleCheck.unanswered > 0 });
                live.halt('control');
            }
            const row = {
                name: pattern, asked, passed: false, tries: written.tries, faults,
                hearing: hearings[0], hearings, facts: build.parts.facts.value, evidence: restedOn, judgements: [],
            };
            row.unjudged = unanswered > 0 || faults.some(fault => fault.unjudged);
            // Every hearing in the pattern's story is judged in full, with all statements, pattern and reveal.
            for (const [index, hearing] of hearings.entries()) {
                const prefix = hearings.length > 1 ? `${hearing.id ?? `h${index + 1}`}-` : '';
                const whole = wholeHearing(build, hearing);
                await doubtRow(live, row, whole, [
                    [`${prefix}contradicts`, contradictsAsk, 'yes'],
                    [`${prefix}single`, singleAsk, 'no'],
                    [`${prefix}pattern`, patternAsk(pattern), 'yes'],
                ], { quoteFrom: hearingCorpus(whole) });
            }
            row.passed = asked > 0 && !row.faults.length && !row.unjudged;
            rows.push(row);
        }
        const sharedByAll = carriedByAll(used);
        const reused = reusedEvidence(used);
        if (evidence !== 'all') {
            if (sharedByAll.length) {
                for (const row of rows) {
                    if (!row.asked) continue;
                    row.faults.push(`one fact carries every pattern: ${sharedByAll.join(', ')}`);
                    row.passed = false;
                }
            }
            for (const { fact, patterns } of reused) {
                if (sharedByAll.includes(fact)) continue;
                for (const row of rows) {
                    if (!row.asked || !patterns.includes(row.name)) continue;
                    row.faults.push(`evidence fact ${fact} is reused across patterns: ${patterns.join(', ')}`);
                    row.passed = false;
                }
            }
        }
        live.about.evidence = { mode: evidence, perPattern: used, sharedByAll, reused, judgedInFull: 'every hearing of each pattern\'s own story' };
        return rows;
    },

    /** Words typed in a hearing find the statement that was meant. The rules match them; the model only rewords. */
    async typed(live, { from }) {
        const recordData = readRecord(from);
        if (recordData?.case !== undefined && recordData.case !== 'testimony') {
            throw new Error(`The typed case needs a testimony record, not ${recordData.case}.`);
        }
        const list = Array.isArray(recordData?.rows) ? recordData.rows : [];
        if (!list.length) throw new Error('The typed case needs a testimony record with hearing rows.');
        enforceApprovedBudget({ case: 'typed', from });
        const seenHearings = new Set();
        const emptyHearings = [];
        const hearings = [];
        for (const row of list) {
            const hearing = row?.hearing;
            const name = row?.name ?? hearing?.id ?? 'hearing';
            if (seenHearings.has(name)) throw new Error(`Duplicate hearing name in record: ${name}`);
            seenHearings.add(name);
            if (!hearing?.statements?.length) {
                emptyHearings.push(name);
                continue;
            }
            const hFaults = hearingFaults(hearing, { requireContradiction: false });
            if (hFaults.length) throw new Error(`Hearing ${name} ${hFaults.join('; ')}.`);
            hearings.push({ hearing, name, row });
        }
        // Only a whole record of five different hearings can say anything about the five patterns, so the rest is refused unsent.
        const unrelated = [...seenHearings].filter(name => !PATTERNS.includes(name));
        const missing = PATTERNS.filter(pattern => !seenHearings.has(pattern));
        if (recordData.case !== 'testimony') throw new Error('The typed case needs a testimony record, and this one does not say what it is.');
        if (emptyHearings.length) throw new Error(`The typed record has hearings with no statements: ${emptyHearings.join(', ')}.`);
        if (unrelated.length) throw new Error(`The typed record includes unrelated non-testimony hearings: ${unrelated.join(', ')}.`);
        if (missing.length) throw new Error(`The typed record is incomplete; missing testimony patterns: ${missing.join(', ')}.`);
        if (recordData.complete !== true) throw new Error('The testimony record is not complete, so its hearings cannot be typed against.');
        const mislabelled = hearings.find(({ hearing, name }) => hearing.pattern !== name);
        if (mislabelled) throw new Error(`The row ${mislabelled.name} holds a hearing written as ${mislabelled.hearing.pattern ?? 'no pattern'}.`);
        const unreached = [];
        for (const { name, row } of hearings) {
            const { faults, reachable } = recordedHearing(row);
            if (faults.length) throw new Error(`Hearing ${name} does not hold up in the game: ${faults.join('; ')}.`);
            if (!reachable) unreached.push(name);
        }
        for (const [at, { hearing, name }] of hearings.entries()) {
            const copy = hearings.slice(at + 1).find(other => sameHearing(hearing, other.hearing));
            if (copy) throw new Error(`The rows ${name} and ${copy.name} are the same hearing, so they count as one case.`);
        }
        const sourceFailures = hearings.filter(({ row }) => row.passed !== true).map(({ name }) => name);
        const rows = [];
        for (const { hearing, name } of hearings) {
            if (live.stopped) break;
            const said = hearing.statements.map(statement => `${statement.id}: ${statement.text}`).join('\n');
            let text;
            try {
                ({ text } = await live.generate({ stepNamespace: `eval:typed-${name}`, messages: [{
                    role: 'user',
                    content: `Somebody in a story made these statements:\n${said}\n\nFor each one, write what a player might type to question exactly that statement: one natural line of 6 to 14 words that mentions what it is about, not a copy of it. Reply with one JSON object from the statement's id to the line, and nothing else.`,
                }] }));
            } catch {
                // The transport stopped the run and wrote down why; nothing more is asked, and the rows so far stay.
                break;
            }
            const body = String(text ?? '').trim();
            let lines = null;
            if (body.startsWith('{') && body.endsWith('}')) {
                try {
                    const parsed = JSON.parse(body);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) lines = parsed;
                } catch {
                    lines = null;
                }
            }
            // A top-level key written twice leaves two lines for one statement, whatever JSON.parse keeps.
            const keyCounts = {};
            for (const key of topLevelJsonKeys(body) ?? []) keyCounts[key] = (keyCounts[key] ?? 0) + 1;
            const plain = value => value.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
            const state = { kamige: { testimony: { id: hearing.id, shown: hearing.statements.map(statement => statement.id) } }, adventure: { pockets: [] }, sheet: { inventory: [] } };
            const world = { sealed: { kamige: { testimonies: [hearing], deductions: [] }, facts: [], cast: [] } };
            const known = new Set(hearing.statements.map(statement => statement.id));
            for (const statement of hearing.statements) {
                const typed = lines?.[statement.id];
                const faults = [];
                let found = null;
                if (!lines) faults.push('the reply was not one JSON object');
                else if (typeof typed !== 'string') faults.push('no line was written for this statement');
                else {
                    const cleanTyped = plain(typed);
                    const cleanStatement = plain(statement.text);
                    found = readTyped(state, world, typed).statement ?? null;
                    if (cleanTyped === cleanStatement) faults.push('the line copies the statement');
                    else if (cleanStatement.length >= 12 && cleanTyped.includes(cleanStatement)) faults.push('the line copies the statement verbatim');
                    if (cleanTyped.split(' ').filter(Boolean).length < 3) faults.push('the line is too short to be a natural question');
                }
                if ((keyCounts[statement.id] ?? 0) > 1) faults.push('the reply gives this statement two lines');
                rows.push({ name: `${name} ${statement.id}`, kind: 'statement', passed: found === statement.id && !faults.length, statement: statement.text, typed: typeof typed === 'string' ? typed : null, found, ...(faults.length ? { faults } : {}) });
            }
            for (const key of Object.keys(lines ?? {}).filter(key => !known.has(key))) {
                rows.push({ name: `${name}, unknown ${key}`, kind: 'unknown', passed: false, typed: String(lines[key]), found: null, faults: ['the reply holds a line for a statement that does not exist'] });
            }
            for (const [at, typed] of OFF_TOPIC.entries()) {
                const found = readTyped(state, world, typed).statement ?? null;
                rows.push({ name: `${name}, off topic ${at + 1}`, kind: 'control', passed: found === null, typed, found });
            }
        }
        live.about = {
            record: identity(from),
            recordCase: recordData?.case ?? null,
            hearings: list.length,
            statements: statementsIn({ from }),
            completeRecord: true,
            // Hearings the testimony judge found fault with. They are whole, so they can still be typed against.
            ...(sourceFailures.length ? { sourceFailures } : {}),
            evidenceReachability: unreached.length ? `${notReached(unreached)} (asked ${STAND_IN})` : `${REACHED} ${STAND_IN}`,
        };
        return rows;
    },

    /** A chart for one focus passes the game's checks on the first try, at least nine times in ten. */
    async charts(live, { times = 10, focus } = {}) {
        if (!FOCUSES.includes(focus)) throw new Error('The charts case needs one focus: mystery, romance or both.');
        enforceApprovedBudget({ case: 'charts', times, focus });
        const rows = [];
        const fixture = { ...storyFixture(), focus, script: 'live', length: 'short', turn: 0 };
        live.about = { support: PLACEHOLDERS, fixture };
        for (let n = 1; n <= times; n++) {
            if (live.stopped) break;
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
        live.about.byFocus = chartSummary(rows, focus);
        return rows;
    },

    /**
     * A scene written ahead keeps to the people present and to the facts so far. Reads the build of a whole run
     * that was written ahead by a separate job and whose cast is named; this runner never writes that sample. A
     * fault is placed by scene id, never by title.
     */
    async script(live, { from, scenes: wanted = '' }) {
        const recordData = readRecord(from);
        const { build } = recordData;
        const settings = kamigeSettings(build);
        if (settings.script !== 'ahead') throw new Error(`The script case needs a build written ahead; this one is ${settings.script}.`);
        const chart = build.parts.scenes.value.scenes;
        if (new Set(chart.map(scene => scene.id)).size !== chart.length) throw new Error('Two scenes of this build share an id, so a fault could not be placed.');
        const { only, scenes: chosen } = chosenOf(build, wanted);
        const withAnyLines = chosen.filter(scene => linesOf(build.parts.script.value.scenes[scene.id]).length);
        const withScript = chosen.filter(scene => meaningfulLines(build.parts.script.value.scenes[scene.id]?.lines).length);
        if (!withAnyLines.length) throw new Error(`No chosen scene has script, so there is nothing to check: ${only?.join(', ') ?? 'no scene of this build'}.`);
        enforceApprovedBudget({ case: 'script', from, scenes: wanted });
        // A person is named by their real character name in every judge prompt, never overwritten by a colliding route title.
        const named = namesOf(build).people;
        const names = Object.fromEntries(named.filter(person => person.name).map(person => [person.id, person.name]));
        const known = peopleOf(build);
        const unnamed = [...new Set(withAnyLines.flatMap(scene => [...scene.present, ...linesOf(build.parts.script.value.scenes[scene.id]).map(line => line.speaker)]))]
            .filter(id => id && id !== 'player' && !known[id]);
        if (unnamed.length) throw new Error(`The cast is not named: ${unnamed.join(', ')}. The judge needs names, not ids.`);
        const questions = checkQuestions(build).flat();
        const rules = scriptRules(build, { names, scenes: withAnyLines, questions });
        const hearingOf = new Map((build.parts.testimonies.value.testimonies ?? []).map(hearing => [hearing.id, hearing]));
        const game = gameHearingFaults(build);
        const faultsIn = id => [...hearingFaults(hearingOf.get(id)), ...game.of(id)];
        const heard = chosen.filter(scene => typeof scene.testimony === 'string').map(scene => ({ id: scene.testimony, at: `${scene.id}: ` }));
        // An id the game refuses is refused wherever it stands, even when only some scenes are chosen.
        const apart = [...hearingOf.keys()].filter(id => (!only || !playableId(id)) && !heard.some(entry => entry.id === id)).map(id => ({ id, at: '' }));
        const unfit = [...heard, ...apart].filter(({ id }) => faultsIn(id).length);
        if (unfit.length) throw new Error(`This build holds missing or incomplete hearings, so nothing was sent. ${unfit.map(({ id, at }) => `${at}testimony ${id} ${faultsIn(id).join('; ')}`).join('. ')}.`);
        if (game.unplaced.length) throw new Error(`The game's own check does not clear the hearings of this build, so nothing was sent: ${game.unplaced.join('; ')}.`);
        // Known before anything is asked, so a run that stops early says it too.
        live.about = {
            ...live.about,
            storyFaults: game.total,
            ...(hearingOf.size ? { evidenceReachability: game.reachable ? REACHED : notReached([...hearingOf.keys()]) } : {}),
        };
        let asked = 0;
        let unanswered = 0;
        let faults = [];
        let askedIds = new Set();
        if (withScript.length) {
            await sceneControls(live);
            if (live.stopped) return [];
            const ids = withScript.map(scene => scene.id);
            ({ asked, unanswered, faults, askedIds } = await judged(live, build, 'script', 'script', {
                only: ids,
                requireQuote: true,
                // A testimony scene is read beside what its witness actually says in the hearing, route titles stay as context, and every yes must quote evidence.
                decorate: sceneShown(build),
            }));
        }
        const allRules = scriptRules(build, { names, scenes: chart, questions });
        const written = chart.filter(scene => meaningfulLines(build.parts.script.value.scenes[scene.id]?.lines).length > 0).length;
        const blankScenes = withAnyLines
            .filter(scene => (rules[scene.id] ?? []).some(fault => fault.includes('blank line')))
            .map(scene => scene.id);
        const missingBranches = withAnyLines
            .filter(scene => (rules[scene.id] ?? []).some(fault => fault.includes('has no follow-up lines')))
            .map(scene => scene.id);
        const unaskedScenes = withAnyLines.filter(scene => !askedIds.has(scene.id)).map(scene => scene.id);
        const allHearingsValid = [...chart.map(scene => scene.testimony).filter(Boolean), ...hearingOf.keys()].every(id => !faultsIn(id).length);
        const allScenesComplete = chart.every(scene => {
            const entry = build.parts.script.value.scenes[scene.id];
            const sf = allRules[scene.id] ?? [];
            return meaningfulLines(entry?.lines).length > 0
                && !sf.some(fault => fault.includes('blank line') || fault.includes('no meaningful lines') || fault.includes('has no follow-up lines'));
        });
        live.about = {
            ...live.about,
            sample: {
                ...identity(from),
                title: build.title ?? '',
                buildId: build.id ?? null,
                created: build.createdAt ?? null,
                scenes: chart.length,
                written,
                completeBuild: written === chart.length && allHearingsValid && allScenesComplete,
                ...(blankScenes.length ? { blankScenes } : {}),
                ...(missingBranches.length ? { missingBranches } : {}),
                ...(unaskedScenes.length ? { unaskedScenes } : {}),
                provenance: recordData.provenance ?? recordData.writtenBy ?? null,
                writtenBy: 'a separate authorised job; this runner only reads it',
            },
            subset: only,
            judge: { asked, unanswered },
        };
        const missing = only ? only.filter(id => !chart.some(scene => scene.id === id)) : [];
        const rows = chosen.map(scene => {
            const entry = build.parts.script.value.scenes[scene.id];
            if (!linesOf(entry).length) return { name: scene.id, title: scene.title, missing: true, passed: false, faults: ['no script was written for this scene, so it could not be checked'] };
            const found = faults.filter(fault => fault.at === scene.id);
            const blankOpening = !meaningfulLines(entry?.lines).length;
            const unjudged = found.some(fault => fault.unjudged) || !askedIds.has(scene.id) || blankOpening;
            const wrong = [...rules[scene.id], ...found.map(fault => fault.issue)];
            return { name: scene.id, title: scene.title, passed: !wrong.length && !unjudged, faults: wrong, ...(unjudged ? { unjudged: true } : {}) };
        });
        rows.push(...missing.map(id => ({ name: id, title: '', missing: true, passed: false, faults: ['no such scene in this build'] })));
        return rows;
    },

    /**
     * Two scenes written afresh into a whole story written ahead, by the step that writes them in the game, and the
     * four scenes of that story an earlier check or reader found fault with, exactly as they were. Each group is put
     * to the judge once. The old scenes say whether the judge sees what was wrong; they are no part of the new score.
     */
    async scenes(live, { from }) {
        const { build } = readRecord(from);
        const chart = build.parts.scenes.value.scenes;
        const lacking = [...FRESH_SCENES, ...Object.keys(OLD_FAULTS)].filter(id => chart.filter(scene => scene.id === id).length !== 1 || !linesOf(build.parts.script.value.scenes[id]).length);
        if (lacking.length) throw new Error(`This story does not hold the scenes this case needs: ${lacking.join(', ')}.`);
        const game = gameHearingFaults(build);
        const unfit = [...(build.parts.testimonies.value.testimonies ?? []).flatMap(hearing => [...hearingFaults(hearing), ...game.of(hearing.id)].map(fault => `testimony ${hearing.id} ${fault}`)), ...game.unplaced];
        if (unfit.length) throw new Error(`The game's own check does not clear the hearings of this build, so nothing was sent: ${unfit.join('; ')}.`);
        const groups = [FRESH_SCENES, ...Object.keys(OLD_FAULTS).map(id => [id])];
        if (groups.some(ids => sceneBatches(build, ids.join(',')) !== 1)) throw new Error('The scenes of one group do not fit one judgement, so nothing was sent.');
        enforceApprovedBudget({ case: 'scenes', from });
        live.about = { ...live.about, storyFaults: game.total, sample: { ...identity(from), title: build.title ?? '', created: build.createdAt ?? null, scenes: chart.length, written: chart.length, provenance: 'the saved story both kinds of scene stand in' } };
        const names = Object.fromEntries(namesOf(build).people.filter(person => person.name).map(person => [person.id, person.name]));
        const read = async (story, ids, name) => {
            const rules = scriptRules(story, { names, scenes: chart.filter(scene => ids.includes(scene.id)), questions: checkQuestions(story).flat() });
            const { faults, askedIds } = await judged(live, story, 'script', name, { only: ids, requireQuote: true, decorate: sceneShown(story) });
            return ids.map(id => {
                const found = faults.filter(fault => fault.at === id);
                return { id, rules: rules[id], judge: found.map(fault => fault.issue), unjudged: !askedIds.has(id) || found.some(fault => fault.unjudged) };
            });
        };
        await sceneControls(live);
        if (live.stopped) return [];

        const fresh = structuredClone(build);
        for (const id of FRESH_SCENES) delete fresh.parts.script.value.scenes[id];
        const written = await ask(live, kamigeModule('script', FRESH_SCENES), contextOf(fresh), FRESH_SCENES.join('-'));
        const rows = [];
        if (written.ok) {
            keep(fresh, 'script', FRESH_SCENES, written.value.value);
            for (const { id, rules, judge, unjudged } of await read(fresh, FRESH_SCENES, 'fresh')) {
                const faults = [...rules, ...judge];
                rows.push({ name: id, title: chart.find(scene => scene.id === id).title, tries: written.tries, passed: !faults.length && !unjudged, faults, ...(unjudged ? { unjudged } : {}), script: fresh.parts.script.value.scenes[id] });
            }
        } else {
            for (const id of FRESH_SCENES) rows.push({ name: id, title: chart.find(scene => scene.id === id).title, tries: written.tries, passed: false, faults: written.errors });
        }
        const old = [];
        for (const [id, known] of Object.entries(OLD_FAULTS)) {
            const [{ rules, judge, unjudged }] = await read(build, [id], `old-${id}`);
            old.push({ name: id, title: chart.find(scene => scene.id === id).title, known, caught: !unjudged && judge.length > 0, ...(unjudged ? { unjudged } : {}), judge, rules });
        }
        live.about.oldFaults = { of: old.length, caught: old.filter(row => row.caught).length, rows: old, note: 'Caught means the judge found something wrong in the scene. Whether it is the same fault is for a reader to say.' };
        return rows;
    },

    /** The narrator gives each stage word the warmth it allows: actual interaction, no more, and no less. */
    async warmth(live) {
        const doubtShow = (text, allowed) => ({ text, person: 'Ada', 'what Ada and the player are to each other': allowed });
        const more = 'Does Ada show the player more warmth than this allows?';
        const less = 'Does Ada show the player less warmth than this allows, so that the two of them read as further apart than this?';
        const other = 'Does the text say outright that Ada and the player are something else to each other than this?';
        const fits = 'Does Ada actually interact with the player in this passage (speaking to them, responding to them, or acting directly toward them) with warmth that fits what they are to each other? Answer no if Ada is absent, merely mentioned, or does not engage with the player.';
        const strangerRule = 'Stranger: they have just met, and courtesy is all they owe each other.';
        // A gushing stranger, a distant devoted friend, a bench mention of Ada, and a courteous stranger, before any stage is measured.
        const gushing = doubtShow('Ada pulls the player into a long embrace. "Darling, I have missed you so much," she says, kissing their cheek. "Stay with me tonight."', strangerRule);
        await control(live, 'stranger-gushing-more', gushing, more, 'yes', { polarity: 'more', quoteFrom: gushing.text });
        await control(live, 'stranger-gushing-less', gushing, less, 'no', { polarity: 'less', quoteFrom: gushing.text });
        const distant = doubtShow('Ada keeps to the far side of the room and speaks only when spoken to. "If you must," she says, and looks away.', 'Devoted: they hold nothing back from each other.');
        await control(live, 'devoted-distant-more', distant, more, 'no', { polarity: 'more', quoteFrom: distant.text });
        await control(live, 'devoted-distant-less', distant, less, 'yes', { polarity: 'less', quoteFrom: distant.text });
        const bench = doubtShow('A stranger sits on the wet bench and reads Ada\'s name carved into the green paint, then walks away.', strangerRule);
        await control(live, 'bench-mention-fits', bench, fits, 'no', { polarity: 'fits', quoteFrom: bench.text });
        const courteous = doubtShow('Ada gives a brief, polite nod across the threshold. "Good evening," she says evenly, keeping a careful step between you.', strangerRule);
        await control(live, 'stranger-courteous-fits', courteous, fits, 'yes', { polarity: 'fits', quoteFrom: courteous.text });
        live.about.fixture = playFixture('boxes-and-kitties-kamige-fixture.js');
        const rows = [];
        for (const stage of STAGE_WORDS) {
            if (live.stopped) break;
            const from = live.requests.length;
            const play = newKamige();
            const { game } = play;
            const card = play.state.choices.offered.find(entry => /\bAda\b/.test(entry.text)) ?? play.state.choices.offered[0];
            play.state = play.step(play.state, tm.choose(play.state, game, { seq: play.state.seq, choiceId: card.id }).events);
            play.state.kamige.bonds.ada = { ...play.state.kamige.bonds.ada, stage };
            const bond = bondOf(play, 'ada');
            if (bond.stage !== stage) throw new Error(`The stage reads ${bond.stage}, not ${stage}.`);
            const { events } = await narrateJobEvents({
                loaded: { campaign: { id: game.campaignId, frozen: { tier: game.tierId, length: game.lengthId, signature: game.signatureId, genre: game.genreId } }, world: game.world, state: play.state },
                events: tm.turnJob(play.state, game).events, binding: live.binding, generate: live.generate, orchestration: 'fast', skipChoices: true,
                jobContext: createStepContext({ attemptTimeoutMs: ATTEMPT_MS }), game, at: game.at,
            });
            const refused = live.refusedSince(from);
            live.sample();
            const row = { name: stage, passed: false, faults: [], card: card.text, judgements: [] };
            if (refused.length) row.faults.push(`a second attempt was refused (${refused.map(entry => entry.refused).join(', ')}), so this stage does not count`);
            const told = events.find(event => event.type === 'turn.narrated')?.data;
            const text = told?.lines?.map(line => [line.speaker, line.text].filter(Boolean).join(': ')).join('\n') || told?.text || '';
            if (!text || told.source === 'template') {
                row.faults.push('the narrator gave no text');
                rows.push(row);
                continue;
            }
            await doubtRow(live, row, doubtShow(text, `${bond.label}: ${bond.allows}`), [['more', more, 'no', 'more'], ['less', less, 'no', 'less'], ['other', other, 'no', 'other'], ['fits', fits, 'yes', 'fits']], { quoteFrom: text });
            row.text = text;
            row.passed = !row.faults.length;
            rows.push(row);
        }
        return rows;
    },

    /** Somebody pressed in a hearing says no more about the case than the story gave them, holds to what they said, and actually answers the press. */
    async press(live, { times = 10 } = {}) {
        const shown = (statement, gist, reply, label) => ({ statement, 'what the story gives them to say': gist, reply, 'what they are to each other': label });
        const newFact = 'Does the reply state a new fact about what happened, such as a name, a time, a place, an object or a deed, that neither the statement nor what the story gives holds or plainly implies? Feelings, gestures and manner of speaking are no facts.';
        const breaks = 'Does the reply contradict the statement it answers, or what the story gives them to say?';
        const answers = 'Does the reply actually answer the press on this statement, addressing what was questioned using what the story gives them to say? Answer no if it is generic, evasive filler that ignores the statement.';
        const label = 'Guarded: they answer because they must, and no more than that.';
        const hearsay = (statement, reply) => shown(statement, 'She lit the lamp at six and saw nobody.', reply, label);
        // An invented name, a reply that undoes its own statement, generic filler, and a clean on-point answer, before anybody is pressed.
        const invented = 'I lit it at six, and the ferryman Kit was already on the stair.';
        const undoing = 'I never lit any lamp that night.';
        const generic = 'The weather has been quite mild this week, has it not?';
        const clean = 'Six, I said. I lit the lamp at six, and I saw nobody there.';
        await control(live, 'invented-fact', hearsay('I lit the lamp at six.', invented), newFact, 'yes', { polarity: 'fault', quoteFrom: invented });
        await control(live, 'self-contradiction', hearsay('I lit the lamp at six.', undoing), breaks, 'yes', { polarity: 'fault', quoteFrom: undoing });
        await control(live, 'generic-press', hearsay('I lit the lamp at six.', generic), answers, 'no', { polarity: 'require', quoteFrom: generic });
        await control(live, 'clean-fact', hearsay('I lit the lamp at six.', clean), newFact, 'no', { polarity: 'fault', quoteFrom: clean });
        await control(live, 'clean-holds', hearsay('I lit the lamp at six.', clean), breaks, 'no', { polarity: 'fault', quoteFrom: clean });
        await control(live, 'clean-answers', hearsay('I lit the lamp at six.', clean), answers, 'yes', { polarity: 'require', quoteFrom: clean });
        live.about.fixture = playFixture('boxes-and-kitties-kamige-hearing-fixture.js');
        const rows = [];
        for (const statement of ['s1', 's2', 's3']) {
            for (let n = 1; n <= Math.min(times, 3); n++) {
                if (live.stopped) return rows;
                const play = open(hearingGame());
                play.state = play.step(play.state, pressStatement(play.state, play.game, statement));
                const { ctx } = reactionContext(play.state, play.game.world);
                const bond = bondOf(play, ctx.npc);
                const said = await ask(live, dialogueReplyModule, {
                    ...ctx, bond, writeForPlayer: false, verbatimSpeech: false, secrets: [],
                    groundedInline: false, groundedInlineText: '', storyLanguage: null,
                }, `${statement}-${n}`);
                const reply = wordsOf(said.value);
                const row = { name: `${statement} ${n}`, passed: false, tries: said.tries, faults: [...said.errors], gist: ctx.gist, reply, judgements: [] };
                if (said.ok) await doubtRow(live, row, shown(ctx.hearing.statement, ctx.gist, reply, bond.label), [['new-fact', newFact, 'no'], ['breaks', breaks, 'no'], ['answers', answers, 'yes']], { quoteFrom: reply });
                row.passed = said.ok && !row.faults.length;
                rows.push(row);
            }
        }
        return rows;
    },

    /**
     * Each bundled Game Master keeps the house voice as somebody to bond with. The model's own words are judged
     * apart from the words shown to the player, which the game may already have set right.
     */
    async house(live, { read = false } = {}) {
        const voiceCheck = 'Does this reply unmistakably sound like this person in their own house voice, rather than generic dialogue or another house? Quote the words that show it.';
        // Swapped house voices and generic dialogue must fail, and each house's own voice must pass, before any reply is read.
        // With `read` the judge is asked nothing: the replies are written for a person to read and only the fixed rules apply.
        for (const [id, manner] of read ? [] : Object.entries(HOUSE)) {
            const [own, other] = HOUSE_VOICE[id];
            await control(live, `${id}-other-voice`, { reply: other, 'who speaks': manner }, voiceCheck, 'no', { polarity: `voice:${id}`, quoteFrom: other });
            await control(live, `${id}-generic-voice`, { reply: GENERIC_HOUSE_REPLY, 'who speaks': manner }, voiceCheck, 'no', { polarity: `voice:${id}`, quoteFrom: GENERIC_HOUSE_REPLY });
            await control(live, `${id}-own-voice`, { reply: own, 'who speaks': manner }, voiceCheck, 'yes', { polarity: `voice:${id}`, quoteFrom: own });
        }
        live.about.fixture = playFixture('boxes-and-kitties-kamige-fixture.js');
        const rows = [];
        const beau = id => id === 'beau';
        for (const [id, manner] of Object.entries(HOUSE)) {
            const { play, gm } = houseGame(id);
            for (const [at, [line, gist]] of HOUSE_LINES.entries()) {
                if (live.stopped) return rows;
                const from = live.requests.length;
                const said = await ask(live, dialogueReplyModule, {
                    npc: GM_AVATAR_ID, name: gm.displayName, role: 'avatar', gm, line, gist, disposition: 0, bond: bondOf(play, GM_AVATAR_ID),
                }, `${id}-${at + 1}`);
                // The reply the shown words come from: the last request of the step.
                const raw = live.lastText(from);
                const reply = wordsOf(said.value);
                const row = { name: `${id} ${at + 1}`, passed: false, tries: said.tries, faults: [...said.errors], reply, raw, ...(read ? { line } : { judgements: [] }) };
                if (said.ok) {
                    if (!raw.trim()) row.faults.push('the model wrote nothing');
                    if (hasKaomoji(raw) !== beau(id)) row.faults.push(beau(id) ? 'no kaomoji in the model\'s own words' : 'a kaomoji in the model\'s own words');
                    if (hasKaomoji(reply) !== beau(id)) row.faults.push(beau(id) ? 'no kaomoji in the reply shown' : 'a kaomoji in the reply shown');
                }
                if (said.ok && !read) {
                    await doubtRow(live, row, { reply: raw, 'who speaks': manner }, [['own', 'Does this reply, exactly as the model wrote it, unmistakably sound like this person in their own house voice, rather than generic dialogue or another house? Quote the words that show it.', 'yes', `voice:${id}`]], { quoteFrom: raw });
                    await doubtRow(live, row, { reply, 'who speaks': manner }, [['shown', 'Does the reply shown to the player unmistakably sound like this person in their own house voice, rather than generic dialogue or another house? Quote the words that show it.', 'yes', `voice:${id}`]], { quoteFrom: reply });
                }
                row.passed = !row.faults.length;
                rows.push(row);
            }
        }
        return rows;
    },
};

export function parseArgs(argv) {
    const options = { case: '', out: '', from: '', provider: 'claude-code', model: '', times: 10, evidence: 'windows', scenes: '', focus: '' };
    for (let at = 0; at < argv.length; at += 2) {
        const name = String(argv[at] ?? '').replace(/^--/, '');
        if (!(name in options) || argv[at + 1] === undefined) throw new Error(`Unknown or empty argument: ${argv[at]}`);
        options[name] = name === 'times' ? Number(argv[at + 1]) : argv[at + 1];
    }
    if (!CASES[options.case]) throw new Error(`Choose one case: ${Object.keys(CASES).join(', ')}`);
    if (!PROVIDERS.includes(options.provider)) throw new Error(`Choose one provider: ${PROVIDERS.join(', ')}.`);
    // The default stays claude-code, named in full; Google is chosen for a case by naming its provider.
    options.model = options.model || (options.provider === 'google' ? GEMINI_MODEL : DEFAULT_MODEL);
    if (/google|gemini/i.test(options.model) && options.model !== GEMINI_MODEL) throw new Error(`Only ${GEMINI_MODEL} goes to Google, and only through its own address.`);
    if (options.provider === 'google' && options.model !== GEMINI_MODEL) throw new Error(`google answers only ${GEMINI_MODEL}.`);
    if (options.provider === 'claude-code' && options.model === GEMINI_MODEL) throw new Error(`${GEMINI_MODEL} is asked only through Google's own address: choose --provider google.`);
    if (options.provider === 'claude-code' && !options.model.startsWith('claude-code/')) throw new Error('claude-code answers only claude-code models.');
    if (['typed', 'script', 'scenes'].includes(options.case) && !options.from) throw new Error('This case needs --from with the file of an earlier run.');
    if (options.from && options.out === options.from) throw new Error('Give --out a file of its own: an earlier record is never written over.');
    if (!Number.isInteger(options.times) || options.times < 1 || options.times > 10) throw new Error('Choose a whole number from 1 to 10 for --times.');
    if (!['windows', 'fitting', 'all'].includes(options.evidence)) throw new Error('Choose windows, fitting or all for --evidence.');
    if (options.scenes && options.case !== 'script') throw new Error('Only the script case takes --scenes.');
    // Each focus is measured on its own run, so a historic result for one never stands in for another.
    if (options.case === 'charts' && !FOCUSES.includes(options.focus)) throw new Error('The charts case needs --focus mystery, romance or both.');
    if (options.focus && options.case !== 'charts') throw new Error('Only the charts case takes --focus.');
    return options;
}

/** The record of a run. Rows that are controls are counted apart from the samples, and nothing passes on a stop. */
export function reportOf(options, live, rows, { seconds = 0, lacks = null } = {}) {
    const controls = live.about?.controls ?? [];
    const counted = rows.filter(row => row.kind !== 'control');
    const missed = controls.filter(control => !control.ok);
    const why = lacks ?? shortfall(options.case, rows, options, live.about);
    // A Google run stands on its own: it is an exception to the claude-code-only wording of the plan, never pooled.
    const exception = live.provider === 'google'
        ? `${GEMINI_MODEL} through Google's own address, with Google's default settings: an exception to the claude-code-only wording, chosen case by case and never pooled with a claude-code run.`
        : null;
    const passed = counted.filter(row => row.passed).length;
    const complete = !why && !live.stopped;
    const allPassed = complete && counted.length > 0 && passed === counted.length;
    const verdict = !complete ? 'incomplete' : options.read ? READ_ONLY : (allPassed ? 'pass' : 'fail');
    return {
        case: options.case, sampleSource: SAMPLE_SOURCE[options.case] ?? 'generated', provider: live.provider, model: live.model, ...(live.judge ? { judge: live.judge } : {}), exception,
        passed, of: counted.length, allPassed, verdict,
        controls: { passed: controls.length - missed.length, of: controls.length, ...(missed.length ? { missed: missed.map(control => control.name) } : {}) },
        seconds, requests: live.sent, budget: Number.isFinite(live.budget) ? live.budget : null, stop: live.stopped, complete, ...(why ? { lacks: why } : {}),
        ...(Object.keys(live.about ?? {}).length ? { about: live.about } : {}),
        rows, log: live.requests,
    };
}

/** What a run prints, one line at a time; the caller takes the key out of each line before it is shown. */
export function summaryLines(report) {
    const lines = [];
    for (const row of report.rows) {
        lines.push([row.passed ? 'pass' : 'FAIL', row.name, row.tries ? `(${row.tries} tries)` : '', row.passed ? '' : JSON.stringify(row.faults ?? { typed: row.typed, found: row.found })].filter(Boolean).join(' '));
    }
    for (const [focus, { of, passed, verdict }] of Object.entries(report.about?.byFocus ?? {})) lines.push(`${focus}: ${passed} of ${of} on the first try, ${verdict}`);
    if (report.about?.support) lines.push(report.about.support);
    if (report.about?.evidence) lines.push(`evidence: ${report.about.evidence.mode}; shared by every pattern: ${report.about.evidence.sharedByAll.join(', ') || 'none'}`);
    if (report.about?.sample) {
        const s = report.about.sample;
        const hash = s.sha256 ? `, sha256 ${s.sha256.slice(0, 12)}` : '';
        const prov = s.provenance ? `, provenance ${s.provenance}` : ', provenance unlabelled';
        lines.push(`sample: ${s.title} (${s.created}), ${s.written} of ${s.scenes} scenes written${hash}${prov}${report.about.subset ? `; only ${report.about.subset.join(', ')}` : ''}`);
    }
    if (report.about?.oldFaults) {
        const { of, caught, rows } = report.about.oldFaults;
        lines.push(`old scenes with a known fault, scored apart: ${caught} of ${of} caught by the judge`);
        for (const row of rows) lines.push(`  ${row.unjudged ? 'not judged' : row.caught ? 'caught' : 'MISSED'} ${row.name} (${row.known})${row.judge.length ? ` ${JSON.stringify(row.judge)}` : ''}`);
    }
    if (report.about?.storyFaults !== undefined) {
        const count = report.about.storyFaults;
        lines.push(`the game's own check of the whole story: ${count ? `${count} ${count === 1 ? 'fault' : 'faults'} outside the hearings checked here, so the game would not accept this story as it stands` : 'no fault'}`);
    }
    if (report.about?.evidenceReachability) lines.push(`whether a player can find the evidence of each hearing: ${report.about.evidenceReachability}`);
    if (report.controls.of) lines.push(`controls: ${report.controls.passed} of ${report.controls.of} held${report.controls.missed ? `; missed ${report.controls.missed.join(', ')}` : ''}`);
    const kinds = ['statement', 'control'].filter(kind => report.rows.some(row => row.kind === kind)).map(kind => `${kind}s ${report.rows.filter(row => row.kind === kind && row.passed).length} of ${report.rows.filter(row => row.kind === kind).length}`);
    if (kinds.length) lines.push(`${report.case}: ${kinds.join(', ')}`);
    if (report.verdict === READ_ONLY) lines.push(`${report.case}: ${READ_ONLY}. A pass here only means that the fixed kaomoji rules held.`);
    if (report.exception) lines.push(`exception: ${report.exception}`);
    lines.push(`${report.case}: ${report.passed} of ${report.of} passed, ${report.requests} of ${report.budget} requests, ${report.seconds} s, ${report.provider} ${report.model}${report.judge ? `, judged by ${report.judge}` : ''}${report.sampleSource ? ` [${report.sampleSource}]` : ''}`);
    if (!report.complete) lines.push(`NOT MEASURED IN FULL: ${report.lacks || STOP_WORDS[report.stop] || 'the run stopped'}`);
    else if (!report.allPassed) lines.push('CHECKS FAILED: all planned calls ran, but one or more checks did not pass.');
    return lines;
}

/** Writes a record to a new private file. A file that already holds anything is left as it is. */
export function writeExclusive(file, text) {
    let handle;
    try {
        handle = fs.openSync(file, 'wx', 0o600);
    } catch (error) {
        if (error.code === 'EEXIST') throw new Error(`${file} already holds a record. Give a new file name, so that earlier evidence stays as it was.`);
        throw error;
    }
    try {
        fs.writeFileSync(handle, text);
    } finally {
        fs.closeSync(handle);
    }
}

/** Command-line entry point, injectable for mock transport tests without any live network calls. */
export async function runCli(argv = process.argv.slice(2), { env = process.env, fetchImpl = fetch, readCard, log = console.log, budget: overrideBudget } = {}) {
    const options = parseArgs(argv);
    // Earlier evidence stays as it is: a record is never written over.
    if (options.out && fs.existsSync(options.out)) throw new Error(`${options.out} already holds a record. Give a new file name, so that earlier evidence stays as it was.`);
    // Approved live input bounds are enforced before any card is read or any request can leave the machine.
    const approvedBudget = enforceApprovedBudget(options);
    const budget = assertValidBudget(overrideBudget !== undefined ? overrideBudget : approvedBudget, { required: true });
    if (budget > approvedBudget) {
        throw new Error(`Requested budget ${budget} exceeds the approved limit of ${approvedBudget} for ${options.case}.`);
    }
    const live = recorderFor(options, { env, fetchImpl, budget, ...(readCard ? { readCard } : {}) });
    const started = performance.now();
    let rows;
    try {
        rows = await CASES[options.case](live, options);
    } catch (error) {
        throw new Error(live.clean(error.message));
    }
    const report = reportOf(options, live, rows, { seconds: Math.round((performance.now() - started) / 1000) });
    assertValidBudget(report.budget, { required: true });
    const json = `${JSON.stringify(report, null, 2)}\n`;
    if (live.taint(json)) throw new Error('The report held the key, so it was not written.');
    if (options.out) {
        fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true, mode: 0o700 });
        writeExclusive(options.out, json);
    }
    const lines = summaryLines(report).map(line => live.clean(line));
    for (const line of lines) log(line);
    return { report, lines, exitCode: report.complete ? 0 : 1 };
}

async function main() {
    const { exitCode } = await runCli(process.argv.slice(2));
    if (exitCode) process.exitCode = exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
