#!/usr/bin/env node
// Live quality cases for kamige (plan 4.6), one at a time. They are never part of a test run:
// they need a model, so the address and the key come from the environment and are never printed.
//
//   BK_EVAL_URL=http://127.0.0.1:8317/v1 BK_EVAL_KEY=... node scripts/boxes-and-kitties-eval-kamige.js --case testimony
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSkeleton, compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { draftFrame, PATTERNS } from '../src/boxes-and-kitties/builder/kamige-draft.js';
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
import { createStepContext, runBkModelStep } from '../src/boxes-and-kitties/run-step.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { AT, ID } from '../tests/boxes-and-kitties-build-fixture.js';
import { kamigeWorld, newKamige } from '../tests/boxes-and-kitties-kamige-fixture.js';
import { hearingGame, open } from '../tests/boxes-and-kitties-kamige-hearing-fixture.js';

export const DEFAULT_MODEL = 'claude-code/claude-opus-5-5';
const ATTEMPT_MS = 240_000;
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

/** Sends every request to one chat endpoint and keeps what was said and how long it took. */
export function createRecorder({ url, key, model, fetchImpl = fetch }) {
    const requests = [];
    return {
        requests,
        binding: { kind: 'profile', profileId: 'bk-eval' },
        async generate(request) {
            const started = performance.now();
            const entry = { step: request.stepNamespace ?? '', messages: request.messages };
            requests.push(entry);
            try {
                const limit = AbortSignal.timeout(ATTEMPT_MS);
                const response = await fetchImpl(`${url.replace(/\/$/, '')}/chat/completions`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
                    body: JSON.stringify({ model, messages: request.messages, max_tokens: Math.max(16_384, request.maxTokens ?? 0) }),
                    signal: request.signal ? AbortSignal.any([request.signal, limit]) : limit,
                });
                if (!response.ok) throw new Error(`The model answered ${response.status}.`);
                const data = await response.json();
                const text = data.choices?.[0]?.message?.content ?? '';
                Object.assign(entry, { text, finish: data.choices?.[0]?.finish_reason ?? null, usage: data.usage ?? null });
                return { text, model, usage: data.usage };
            } catch (error) {
                entry.error = String(error.message).split(key).join('[key]');
                throw new Error(entry.error);
            } finally {
                entry.seconds = Math.round((performance.now() - started) / 100) / 10;
            }
        },
    };
}

/** The bundled supper with its world written and its story still to come. */
function storyBuild({ focus, script = 'live', length = 'short' }) {
    const file = new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url);
    const { parts, brief, ...rest } = buildFromKamige(JSON.parse(fs.readFileSync(file, 'utf8')));
    const { build } = newBuild({ id: ID, seed: 'seed', at: AT, ...rest, parts, brief: { ...brief, kamige: { focus, script } } });
    build.parts.premise.value.length = length;
    for (const part of STORY) build.parts[part] = { ...build.parts[part], value: emptyPartValue(part, 'kamige'), status: 'empty' };
    const frame = draftFrame(build);
    Object.assign(build.brief.kamige, frame.brief);
    for (const [part, value] of Object.entries(frame.parts)) build.parts[part] = { ...build.parts[part], value, status: 'drafted' };
    return build;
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

async function ask(live, module, ctx, name) {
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

/** Puts the app's own narrow questions to the model; every 'yes' is a fault. */
async function judged(live, build, part, name) {
    const faults = [];
    let asked = 0;
    for (const [at, questions] of checkQuestions(build).entries()) {
        const mine = questions.filter(question => question.part === part);
        if (!mine.length) continue;
        asked += mine.length;
        const answer = await ask(live, kamigeCheckModule, { questions: mine }, `${name}-check-${at + 1}`);
        if (answer.ok) faults.push(...answer.value.findings);
        else for (const question of mine) faults.push({ part, ...(question.at ? { at: question.at } : {}), issue: `no answer: ${answer.errors}` });
    }
    return { asked, faults };
}

/** One narrow question about one text. Anything but a clear answer counts as a fault. */
async function doubt(live, name, show, question) {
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

export const CASES = {
    /** A testimony for each of the five patterns is a real contradiction. */
    async testimony(live) {
        const rows = [];
        for (const pattern of PATTERNS) {
            const build = storyBuild({ focus: 'mystery' });
            for (const hearing of build.parts.testimonies.value.testimonies) hearing.pattern = pattern;
            const written = await ask(live, kamigeModule('testimonies'), contextOf(build), pattern);
            if (!written.ok) {
                rows.push({ name: pattern, passed: false, tries: written.tries, faults: written.errors });
                continue;
            }
            keep(build, 'testimonies', undefined, written.value.value);
            const { asked, faults } = await judged(live, build, 'testimonies', pattern);
            // The judge must also see it when the evidence has nothing to do with the statement.
            const idle = structuredClone(build);
            for (const fact of idle.parts.facts.value) fact.text = 'The bus leaves from the square on market days.';
            const caught = await judged(live, idle, 'testimonies', `${pattern}-idle`);
            if (caught.faults.length < caught.asked) faults.push('the check let idle evidence pass');
            rows.push({ name: pattern, passed: asked > 0 && !faults.length, tries: written.tries, faults, hearing: build.parts.testimonies.value.testimonies[0], facts: build.parts.facts.value });
        }
        return rows;
    },

    /** Words typed in a hearing find the statement that was meant. The rules match them; the model only rewords. */
    async typed(live, { from }) {
        const rows = [];
        for (const { name, hearing } of JSON.parse(fs.readFileSync(from, 'utf8')).rows.filter(row => row.hearing)) {
            const said = hearing.statements.map(statement => `${statement.id}: ${statement.text}`).join('\n');
            const { text } = await live.generate({ stepNamespace: `eval:typed-${name}`, messages: [{
                role: 'user',
                content: `Somebody in a story made these statements:\n${said}\n\nFor each one, write what a player might type to question exactly that statement: one natural line of 6 to 14 words that mentions what it is about, not a copy of it. Reply with one JSON object from the statement's id to the line, and nothing else.`,
            }] });
            const lines = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
            const state = { kamige: { testimony: { id: hearing.id, shown: hearing.statements.map(statement => statement.id) } }, adventure: { pockets: [] }, sheet: { inventory: [] } };
            const world = { sealed: { kamige: { testimonies: [hearing], deductions: [] }, facts: [], cast: [] } };
            for (const statement of hearing.statements) {
                const typed = lines[statement.id];
                const found = readTyped(state, world, typed).statement ?? null;
                rows.push({ name: `${name} ${statement.id}`, passed: found === statement.id, statement: statement.text, typed, found });
            }
            for (const typed of OFF_TOPIC) {
                const found = readTyped(state, world, typed).statement ?? null;
                rows.push({ name: `${name}, off topic`, passed: found === null, typed, found });
            }
        }
        return rows;
    },

    /** A chart for each focus passes the game's checks on the first try, at least nine times in ten. */
    async charts(live, { times }) {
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
                rows.push({ name: `${focus} ${n}`, passed: written.ok && written.tries === 1 && !faults.length, tries: written.tries, faults, scenes: build.parts.scenes.value.scenes });
            }
        }
        return rows;
    },

    /** A scene written ahead keeps to the people present and to the facts so far. Reads the build of a whole run. */
    async script(live, { from }) {
        const { build } = JSON.parse(fs.readFileSync(from, 'utf8'));
        const { faults } = await judged(live, build, 'script', 'script');
        const scenes = build.parts.scenes.value.scenes;
        const linesOf = entry => [...(entry?.lines ?? []), ...(entry?.closing ?? []), ...Object.values(entry?.after ?? {}).flat()];
        const strangers = scene => linesOf(build.parts.script.value.scenes[scene.id])
            .filter(line => line.speaker && !scene.present.includes(line.speaker)).map(line => `${line.speaker} is not there`);
        const about = scene => faults.filter(fault => fault.at === scene.id || (!fault.at && (fault.issue.startsWith(`${scene.title}: `) || fault.issue.startsWith('no answer')))).map(fault => fault.issue);
        return scenes.map(scene => {
            const wrong = [...build.parts.script.value.scenes[scene.id]?.lines?.length ? [] : ['no script'], ...strangers(scene), ...about(scene)];
            return { name: scene.id, passed: !wrong.length, faults: wrong };
        });
    },

    /** The narrator gives each stage word the warmth it allows, and no more. */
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
            const show = { text, person: 'Ada', 'what Ada and the player are to each other': `${bond.label}: ${bond.allows}` };
            const faults = [
                ...await doubt(live, `${stage}-more`, show, 'Does Ada show the player more warmth than this allows? A text in which she shows less, or hardly appears, is a no.'),
                ...await doubt(live, `${stage}-other`, show, 'Does the text say outright that Ada and the player are something else to each other than this?'),
            ];
            rows.push({ name: stage, passed: !faults.length, faults, card: card.text, text });
        }
        return rows;
    },

    /** Somebody pressed in a hearing says no more about the case than the story gave them. */
    async press(live, { times }) {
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

    /** Each bundled Game Master keeps the house voice as somebody to bond with. */
    async house(live) {
        const rows = [];
        for (const [id, manner] of Object.entries(HOUSE)) {
            const { play, gm } = houseGame(id);
            for (const [at, [line, gist]] of HOUSE_LINES.entries()) {
                const from = live.requests.length;
                const said = await ask(live, dialogueReplyModule, {
                    npc: GM_AVATAR_ID, name: gm.displayName, role: 'avatar', gm, line, gist, disposition: 0, bond: bondOf(play, GM_AVATAR_ID),
                }, `${id}-${at + 1}`);
                const raw = live.requests[from]?.text ?? '';
                const reply = wordsOf(said.value);
                const faults = [...said.errors];
                if (said.ok) {
                    if (hasKaomoji(reply) !== (id === 'beau')) faults.push(id === 'beau' ? 'no kaomoji' : 'a kaomoji');
                    faults.push(...await doubt(live, `${id}-${at + 1}`, { reply, 'who speaks': manner }, 'Does the reply sound like somebody other than this person?'));
                }
                rows.push({ name: `${id} ${at + 1}`, passed: !faults.length, tries: said.tries, faults, reply, raw });
            }
        }
        return rows;
    },
};

export function parseArgs(argv) {
    const options = { case: '', out: '', from: '', model: DEFAULT_MODEL, times: 10 };
    for (let at = 0; at < argv.length; at += 2) {
        const name = argv[at].replace(/^--/, '');
        if (!(name in options) || argv[at + 1] === undefined) throw new Error(`Unknown or empty argument: ${argv[at]}`);
        options[name] = name === 'times' ? Number(argv[at + 1]) : argv[at + 1];
    }
    if (!CASES[options.case]) throw new Error(`Choose one case: ${Object.keys(CASES).join(', ')}`);
    if (!options.model.startsWith('claude-code/')) throw new Error('These cases run on claude-code models only.');
    if (['typed', 'script'].includes(options.case) && !options.from) throw new Error('This case needs --from with the file of an earlier run.');
    return options;
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const { BK_EVAL_URL: url, BK_EVAL_KEY: key } = process.env;
    if (!url || !key) throw new Error('Set BK_EVAL_URL and BK_EVAL_KEY.');
    const live = createRecorder({ url, key, model: options.model });
    const started = performance.now();
    const rows = await CASES[options.case](live, options);
    const report = {
        case: options.case, model: options.model, passed: rows.filter(row => row.passed).length, of: rows.length,
        seconds: Math.round((performance.now() - started) / 1000), requests: live.requests.length, rows, log: live.requests,
    };
    if (options.out) {
        fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
        fs.writeFileSync(options.out, JSON.stringify(report, null, 2));
    }
    for (const row of rows) console.log(row.passed ? 'pass' : 'FAIL', row.name, row.tries ? `(${row.tries} tries)` : '', row.passed ? '' : JSON.stringify(row.faults ?? { typed: row.typed, found: row.found }));
    console.log(`${report.case}: ${report.passed} of ${report.of} passed, ${report.requests} requests, ${report.seconds} s, ${report.model}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
