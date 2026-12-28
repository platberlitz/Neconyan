// A scripted connection that can write every part of whatever kamige it is asked about.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { buildSkeleton } from '../src/boxes-and-kitties/builder/compile.js';
import { kamigeCast } from '../src/boxes-and-kitties/builder/kamige-cast.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { emptyPartValue } from '../src/boxes-and-kitties/builder/model.js';
import { KAMIGE_WORD_PARTS, kamigeSteps, slotsFor } from '../src/boxes-and-kitties/modules/build-kamige.js';
import { allowedGenres } from '../src/boxes-and-kitties/modules/build-part.js';
import { requireBuild, updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { setConfigFilePath } from '../src/util.js';
import { PART_VALUES, call, makeBuild, moduleOf, settled } from './boxes-and-kitties-build-run-fixture.js';
import { ok } from './boxes-and-kitties-kamige-server.js';

// A narration job's lore counter reads the server config, which the server process has set before any job runs.
setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

export const SUPPER = buildFromKamige(JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url), 'utf8'))).parts;

const LEADS = ['The Shut Pantry', 'The Stopped Clock'].map(title => ({
    title, goal: 'Find out why it was shut before supper.', holder: null, skill: 'Read the marks on the door with care.', costly: 'Force the lock and spoil what is inside.',
}));

const plainValue = part => (part === 'puzzles' ? LEADS : SUPPER[part]?.value ?? PART_VALUES[part]);

const said = word => (typeof word === 'function' ? word() : word);

/** Puts a word at the front of every sentence, so that a test can tell where the words of a part turn up. */
function marked(value, word) {
    if (typeof value === 'string') return word && value.trim().split(/\s+/).length > 3 ? value.replace(/^\S+/, said(word)) : value;
    if (Array.isArray(value)) return value.map(item => marked(item, word));
    return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, marked(item, word)])) : value;
}

function filled(slots, word) {
    return Object.fromEntries(slots.map((slot, n) => [slot.key,
        slot.speakers ? [{ tag: 'narrate', text: `${said(word)} rain has not stopped.` }, ...slot.speakers.slice(0, 1).map(speaker => ({ tag: 'say', speaker, expression: 'thinking', text: `${said(word)}, you came back.` }))]
            : slot.from ? (slot.key.endsWith('dislikes') ? slot.from.slice(4, 7) : slot.from.slice(0, slot.least))
                : `${said(word)} words for blank ${n + 1}`.slice(0, slot.max)]));
}

/**
 * Answers every step of a build job. `word` marks what the player of a sealed kamige must not be sent.
 * Given as a function, it is asked for a new mark each time, so that a mark names one single sentence.
 */
export function writeAnything(server, word = 'Plain') {
    const answer = async request => {
        const pieces = String(request.stepNamespace).split(':');
        const at = pieces.findIndex(piece => piece.startsWith('build-'));
        const part = moduleOf(request).slice('build-'.length);
        const { build } = requireBuild(server.root, pieces[pieces.indexOf('bk-build') + 1]);
        const label = pieces[at - 1];
        // The label joins scene ids with the same dash the ids hold, so the step is looked up, never taken apart.
        const step = kamigeSteps(part, build).find(one => [one].flat().join('-') === label);
        const context = { build, skeleton: buildSkeleton(build), ...kamigeCast(server.root, build), material: null, cards: [], people: [], genres: null, secondaryGenres: null };
        const value = KAMIGE_WORD_PARTS.includes(part) ? filled(slotsFor(part, context, step), word)
            : part === 'premise' ? { ...plainValue(part), secondaryGenre: null, intensity: null, genre: build.brief.genres[0] ?? allowedGenres(build.brief, [])[0], length: 'short' }
                : marked(plainValue(part), word === 'Plain' ? '' : word);
        return { text: JSON.stringify({ value, coverage: `${said(word)} is what this step says of its ${part}.`, questions: [], characterChecks: [] }), model: 'mock' };
    };
    for (const part of new Set([...KAMIGE_WORD_PARTS, ...Object.keys(PART_VALUES)])) server.model.answers.set(`build-${part}`, answer);
}

/** Empties parts of a stored build, as if nobody had written them yet. */
export function withoutParts(server, id, parts) {
    return updateBuild(server.root, id, {}, build => ({
        ...build, parts: { ...build.parts, ...Object.fromEntries(parts.map(part => [part, { ...build.parts[part], value: emptyPartValue(part, build.kind), status: 'empty' }])) },
    }));
}

/** What the page does when Play says that parts are missing: has them written, then waits. */
export async function finishWriting(server, id) {
    const { build } = requireBuild(server.root, id);
    const started = await call(server, 'POST', `/builds/${id}/run`, { revision: build.revision, action: 'write', finish: true });
    if (started.status !== 202) return { started, done: null };
    return { started, done: await settled(server, started.data.generation.operationId) };
}

/** Play on a finished build, through to the open game. */
export async function beginBuild(server, buildId) {
    let { draft } = await ok(server, 'POST', '/drafts', { buildId });
    if (!draft.worldReady) await ok(server, 'POST', `/drafts/${draft.id}/world`, { revision: draft.revision });
    for (let tries = 0; tries < 200 && !draft.worldReady; tries++) {
        await new Promise(resolve => setTimeout(resolve, 25));
        ({ draft } = await ok(server, 'GET', `/drafts/${draft.id}`));
    }
    const { scenario } = draft;
    return (await ok(server, 'POST', `/drafts/${draft.id}/begin`, {
        revision: draft.revision, character: { name: 'Pip', archetype: 'scout' }, accept: true, tier: scenario.recommendedTier, length: scenario.length,
    })).campaignId;
}

/** A campaign build that really holds these part values, so no test converts or plays an empty one by mistake. */
export async function writtenCampaign(server, { parts = PART_VALUES, ...options } = {}) {
    const build = await makeBuild(server, { ...options, parts: Object.fromEntries(Object.entries(parts).map(([part, value]) => [part, { value, status: 'edited' }])) });
    const held = requireBuild(server.root, build.id).build.parts;
    for (const part of Object.keys(parts)) assert.notEqual(held[part].status, 'empty', `the campaign holds its ${part}`);
    return build;
}
