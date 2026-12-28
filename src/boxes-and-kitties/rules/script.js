// The written-ahead script of a kamige (bk.script/1): the words of a scene,
// shown as they were written, with no model. A scene without a script keeps
// the usual words. `after` holds what follows an answer ('<decision>:<option>')
// and what someone says to a line ('line:<line id>'), and `closing` what a
// scene ends on, whichever way it closed. `hearts` holds the words
// of each heart event, which follow the answer that opened it.

import { EXPRESSIONS } from '../prompts/narration-format.js';
import { evaluateCondition } from './endings.js';
import { heartAt } from './hearts.js';
import { outcomeKey } from './outcome.js';
import { decisionsOf } from './routes.js';
import { guestLine, guestLineProblems } from './script-guest.js';
import { isStoryGenderCondition, storyWords, STORY_GENDERS } from './story-gender.js';
import { KAMIGE_TABLES } from './tables/kamige-v1.js';

export const SCRIPT_SCHEMA = 'bk.script/1';

const TAGS = new Set(['narrate', 'say', 'aside']);
const list = value => (Array.isArray(value) ? value : []);

function sceneScript(world, sceneId) {
    const scenes = world.sealed?.kamige?.scripts?.scenes;
    return scenes && Object.hasOwn(scenes, sceneId) ? scenes[sceneId] : null;
}

function spoken(lines, state, world) {
    const genders = world.sealed?.storyGenders;
    const matches = line => !line.when || (isStoryGenderCondition(line.when)
        ? genders?.[line.when.gender.npc] === line.when.gender.value
        : evaluateCondition(line.when, state));
    return list(lines).filter(matches).map(line => ({
        tag: line.tag,
        ...(line.speaker ? { speaker: line.speaker } : {}),
        ...(line.expression ? { expression: line.expression } : {}),
        text: storyWords(line.text, genders),
    }));
}

/** Whether the open scene has its words written ahead. */
export function scripted(state, world) {
    return Boolean(sceneScript(world, state.kamige?.scene?.id));
}

/** The lines a scene opens with, as the state stands once it is open. */
export function openingLines(state, world) {
    const id = state.kamige?.scene?.id;
    if (!id) return [];
    const lines = spoken(sceneScript(world, id)?.lines, state, world);
    const guest = guestLine(world, state, 'scenes', id);
    if (guest) lines.splice(Math.max(1, lines.length - 1), 0, { tag: 'narrate', text: guest });
    return lines;
}

/** The lines a scene ends on, however it was brought to its end. */
export function closingLines(state, world) {
    const scene = state.kamige?.scene;
    return scene?.closed ? spoken(sceneScript(world, scene.id)?.closing, state, world) : [];
}

/** The lines that follow an answer the player chose. */
export function answerLines(state, world, decision) {
    if (!decision) return [];
    const heart = heartAt(state, world, decision);
    return spoken([
        ...list(sceneScript(world, decision.scene)?.after?.[`${decision.decision}:${decision.option}`]),
        ...(heart ? list(world.sealed.kamige.scripts?.hearts?.[heart.id]) : []),
    ], state, world);
}

/** What someone says to a written line, or null when the script leaves it open. */
export function scriptedReply(state, world, topicId) {
    const id = state.kamige?.scene?.id;
    if (!id || !String(topicId).startsWith('line-')) return null;
    const lines = spoken(sceneScript(world, id)?.after?.[`line:${topicId.slice(5)}`], state, world);
    if (!lines.length) return null;
    const voice = lines.find(line => line.tag === 'say');
    // A reply is shown as one text, so speech beside narration carries its own quotes.
    const mixed = lines.some(line => line.tag !== 'say');
    const text = plainWords(lines.map(line => (mixed && line.tag === 'say' ? { ...line, text: `'${line.text}'` } : line)));
    return { text, source: 'script', ...(voice?.expression ? { expression: voice.expression } : {}) };
}

/** The reply that ended a conversation, for the turn it closes. Leaving a talk repeats nothing. */
export function partingLines(state, world) {
    const last = state.adventure?.lastTalk;
    const topic = String(list(last?.log).at(-1)?.topic ?? '');
    if (last?.answered !== true || !topic.startsWith('line-')) return [];
    return spoken(sceneScript(world, state.kamige?.scene?.id)?.after?.[`line:${topic.slice(5)}`], state, world);
}

/** What a written story says about the roll of one of its own actions, or null: typed actions have no words here. */
export function rolledWords(state, world, choice, outcome) {
    if (!outcome || !choice || choice.origin === 'free-action' || !scripted(state, world)) return null;
    const { sealed } = world;
    const entry = choice.hearing
        ? list(sealed.kamige.testimonies).find(hearing => hearing.id === choice.hearing.id)?.routes[choice.hearing.route]
        : [...list(sealed.finale), ...list(sealed.locations).flatMap(place => list(place.affordances))].find(action => action.id === choice.affordance);
    return entry?.results?.[outcomeKey(outcome)] ?? null;
}

/** Lines as one piece of text, for the record and for search. */
export function plainWords(lines) {
    return lines.map(line => line.text).join('\n\n');
}

/** The earlier required conversation a script line recalls, or null when every path may not have heard it. */
export function requiredConversation({ chart, talks }, scene, lineId) {
    const scenes = list(chart?.scenes);
    const from = scenes.findIndex(entry => list(talks?.[entry.id]).some(line => line.id === lineId));
    const earlier = scenes[from];
    const { id, when, route, required } = earlier ?? {};
    const talk = list(talks?.[id]).find(line => line.id === lineId);
    const guaranteed = from >= 0 && from < scenes.indexOf(scene) && !when && ['common', scene.route].includes(route)
        && list(required).includes(lineId) && talk && !talk.when;
    return guaranteed ? { scene: earlier, talk } : null;
}

/**
 * What is wrong with a script. A scene may have none, but a scene that has one
 * is complete: an opening, a follow-up for every answer and a reply to every line.
 * A line that reminds the player of a talk line names it in `recalls`.
 * @param {object} sealed the sealed world, with `kamige`
 * @param {(when: object) => string[]} conditionProblems
 * @returns {string[]}
 */
export function scriptProblems(sealed, conditionProblems) {
    const { scripts, chart, talks } = sealed.kamige;
    if (scripts === undefined) return [];
    if (scripts?.schema !== SCRIPT_SCHEMA || !scripts.scenes || typeof scripts.scenes !== 'object') return ['script:schema'];
    const limits = KAMIGE_TABLES.script;
    const errors = [];
    let total = 0;
    const byGender = line => sealed.storyGenders && isStoryGenderCondition(line?.when);
    const coversEveryGender = lines => lines.some(line => byGender(line)
        && STORY_GENDERS.every(value => lines.some(other => byGender(other)
            && other.when.gender.npc === line.when.gender.npc && other.when.gender.value === value)));
    const check = (lines, at, max, present) => {
        if (!Array.isArray(lines) || !lines.length) return errors.push(`${at}:missing`);
        if (lines.length > max) errors.push(`${at}:too-many-lines`);
        if (lines.every(line => line?.when) && !coversEveryGender(lines)) errors.push(`${at}:may-be-empty`);
        for (const [index, line] of lines.entries()) {
            const spot = `${at}.${index + 1}`;
            const words = typeof line?.text === 'string' ? line.text.trim() : '';
            total += words.length;
            if (!TAGS.has(line?.tag)) errors.push(`${spot}:tag`);
            if (!words || words.length > limits.line) errors.push(`${spot}:text`);
            if (line?.tag === 'say' ? !present.has(line.speaker) : line?.speaker && !present.has(line.speaker)) errors.push(`${spot}:not-present`);
            if (line?.expression !== undefined && !EXPRESSIONS.includes(line.expression)) errors.push(`${spot}:expression`);
            if (line?.when && !byGender(line)) errors.push(...conditionProblems(line.when).map(problem => `${spot}:${problem}`));
        }
        return undefined;
    };
    const met = new Set();
    for (const [id, script] of Object.entries(scripts.scenes)) {
        const where = `script.${id}`;
        const scene = list(chart?.scenes).find(entry => entry.id === id);
        if (!scene) {
            errors.push(`${where}:scene-unknown`);
            continue;
        }
        const present = new Set(list(scene.present));
        check(script?.lines, `${where}.opening`, limits.linesPerScene, present);
        for (const option of list(scene.decisions).flatMap(decision => list(decision.options))) if (option?.npc) met.add(option.npc);
        const asked = [
            ...decisionsOf(sealed.kamige, scene).flatMap(decision => list(decision.options).map(option => `${decision.id}:${option.id}`)),
            ...list(talks?.[id]).map(line => `line:${line.id}`),
        ];
        const after = script?.after ?? {};
        if (script?.closing !== undefined) check(script.closing, `${where}.closing`, limits.followUps, present);
        for (const key of asked) check(after[key], `${where}.${key}`, limits.followUps, present);
        for (const { recalls } of [script?.lines, script?.closing, ...Object.values(after)].flatMap(list)) {
            if (recalls !== undefined && !requiredConversation(sealed.kamige, scene, recalls)) errors.push(`${where}.recalls:${recalls}:may-be-unheard`);
        }
        for (const key of Object.keys(after)) if (!asked.includes(key)) errors.push(`${where}.${key}:unknown`);
    }
    // Somebody met in a written scene brings their heart events with them, so those need words too.
    const hearts = scripts.hearts ?? {};
    const owners = new Map(Object.entries(sealed.kamige.people ?? {}).flatMap(([npc, person]) => list(person?.events).map(entry => [entry.id, npc])));
    for (const [id, npc] of owners) if (met.has(npc) || hearts[id]) check(hearts[id], `script.heart.${id}`, limits.followUps, new Set([npc]));
    for (const id of Object.keys(hearts)) if (!owners.has(id)) errors.push(`script.heart.${id}:unknown`);
    if (scripts.guest !== undefined) {
        const scenes = new Set(Object.keys(scripts.scenes));
        const endings = new Set([
            ...(sealed.endings ?? []).map(ending => ending.id),
            ...Object.keys(sealed.kamige.earlyEndings ?? {}).map(id => `early-${id}`),
        ]);
        errors.push(...guestLineProblems(scripts.guest, scenes, endings, limits.line));
    }
    if (total > limits.total) errors.push('script:too-long');
    return errors;
}
