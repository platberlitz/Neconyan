// The parts only a kamige build has, and its settings in the Brief. This file checks
// shape alone: known fields, ids, counts, depth and lengths, so that nothing typed or
// imported can be stored that later code cannot read. What the parts mean together is
// checked once, by checkKamige, when the build is compiled. Rules data is never cut to
// fit, because half a condition is a different condition: what does not fit is refused.

import { GM_AVATAR_ID } from '../rules/gm-avatar.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';

export const KAMIGE_PART_IDS = Object.freeze(['scenes', 'talks', 'script', 'testimonies', 'bonds', 'routes', 'loops']);
export const KAMIGE_FOCUS = Object.freeze(['mystery', 'romance', 'both']);
export const KAMIGE_SCRIPTS = Object.freeze(['live', 'ahead']);
export const EARLY_STOPS = Object.freeze(['health', 'resolve', 'doom', 'forfeit']);
export const SCRIPT_CHARACTERS = KAMIGE_TABLES.script.total;
export const BOND_ROUTE_TYPE_MAX = 120;

const TEXT_MAX = KAMIGE_TABLES.script.line;
const DATA = Object.freeze({ depth: 10, values: 600 });
const COUNTS = Object.freeze({
    scenes: 120, decisions: 4, options: 8, present: 8, talks: 24, people: 12, events: 12, tags: 24,
    routes: 8, testimonies: 24, deductions: 24, statements: 12, contradictions: 6, flags: 64, actions: 8,
    facts: 40, endings: 16, hearts: 72, after: 64, named: 40,
});
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FOLLOW_UP = /^[a-z0-9][a-z0-9_-]{0,63}:[a-z0-9][a-z0-9_-]{0,63}$/;
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g; // eslint-disable-line no-control-regex

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const refuse = (ctx, code) => void ctx.errors.push(code);

// Every check takes (ctx, value, where) and returns the clean value, or undefined after a refusal.

const words = (max = TEXT_MAX) => (ctx, value, where) => {
    if (typeof value !== 'string') return refuse(ctx, `${where}:shape`);
    const clean = value.replace(/\r\n?/g, '\n').replace(CONTROL, '');
    return clean.length > max ? refuse(ctx, `${where}:too-long`) : clean;
};

const id = (ctx, value, where) => (typeof value === 'string' && ID.test(value) && !UNSAFE.has(value) ? value : refuse(ctx, `${where}:id`));
const flag = (ctx, value, where) => (typeof value === 'boolean' ? value : refuse(ctx, `${where}:shape`));
const whole = (min, max) => (ctx, value, where) => (Number.isInteger(value) && value >= min && value <= max ? value : refuse(ctx, `${where}:shape`));
const oneOf = values => (ctx, value, where) => (values.includes(value) ? value : refuse(ctx, `${where}:shape`));

const listOf = (max, check) => (ctx, value, where) => {
    if (!Array.isArray(value)) return refuse(ctx, `${where}:shape`);
    if (value.length > max) return refuse(ctx, `${where}:too-many`);
    return value.map((item, index) => check(ctx, item, `${where}.${index + 1}`)).filter(item => item !== undefined);
};

const mapOf = (max, check, key = ID) => (ctx, value, where) => {
    if (!isObject(value)) return refuse(ctx, `${where}:shape`);
    const entries = Object.entries(value);
    if (entries.length > max) return refuse(ctx, `${where}:too-many`);
    return Object.fromEntries(entries.map(([name, item]) => {
        if (!key.test(name) || UNSAFE.has(name)) return refuse(ctx, `${where}:id`);
        const clean = check(ctx, item, `${where}.${name}`);
        return clean === undefined ? undefined : [name, clean];
    }).filter(Boolean));
};

const record = fields => (ctx, value, where) => {
    if (!isObject(value)) return refuse(ctx, `${where}:shape`);
    const clean = {};
    for (const [name, item] of Object.entries(value)) {
        if (!Object.hasOwn(fields, name)) {
            ctx.advisories.push(`${where}.${name}:dropped`);
            continue;
        }
        const kept = fields[name](ctx, item, `${where}.${name}`);
        if (kept !== undefined) clean[name] = kept;
    }
    return clean;
};

/** Conditions, effects and other nested rules data: plain values only, not too deep and not too many. */
function data(ctx, value, where) {
    let left = DATA.values;
    let fault = null;
    const copy = (item, depth) => {
        if (fault) return null;
        left -= 1;
        if (left < 0) fault = 'too-many';
        else if (depth > DATA.depth) fault = 'too-deep';
        else if (item === null || typeof item === 'boolean') return item;
        else if (typeof item === 'number') {
            if (Number.isFinite(item)) return item;
            fault = 'shape';
        } else if (typeof item === 'string') {
            const clean = item.replace(CONTROL, '');
            if (clean.length <= TEXT_MAX) return clean;
            fault = 'too-long';
        } else if (Array.isArray(item)) return item.map(entry => copy(entry, depth + 1));
        else if (isObject(item)) {
            const names = Object.keys(item);
            if (names.every(name => name.length <= 80 && !UNSAFE.has(name))) return Object.fromEntries(names.map(name => [name, copy(item[name], depth + 1)]));
            fault = 'name';
        } else fault = 'shape';
        return null;
    };
    const clean = copy(value, 0);
    return fault ? refuse(ctx, `${where}:${fault}`) : clean;
}

const ids = max => listOf(max, id);

/** What a roll says, one text for each way it can go. */
const results = record(Object.fromEntries(['criticalSuccess', 'success', 'partial', 'failure', 'criticalFailure'].map(key => [key, words()])));

/** An action that names its own skill, as a kamige needs it, or its plain sentence. */
export const kamigeAction = (ctx, value, where) => (typeof value === 'string'
    ? words()(ctx, value, where)
    : record({ key: id, skill: id, text: words(), stakes: data, reward: data, risk: data, band: data, results })(ctx, value, where));

export const kamigeFact = (ctx, value, where) => (typeof value === 'string'
    ? words()(ctx, value, where)
    : record({ id, text: words() })(ctx, value, where));

export const kamigeEnding = record({
    id, title: words(), class: id, priority: whole(0, 1000), when: data, epilogue: words(),
    epilogueFacts: listOf(8, words()), learned: ids(COUNTS.facts),
});

const option = record({ id, label: words(), npc: id, effects: data, tags: ids(COUNTS.tags) });
const decision = record({ id, prompt: words(), first: data, when: data, options: listOf(COUNTS.options, option) });
const scene = record({
    id, act: whole(1, KAMIGE_TABLES.chapters), title: words(), kind: oneOf(KAMIGE_TABLES.sceneKinds), place: id, goal: words(),
    present: ids(COUNTS.present), route: id, announces: flag, when: data, required: ids(COUNTS.talks), checked: ids(COUNTS.actions),
    testimony: id, deduction: id, decisions: listOf(COUNTS.decisions, decision),
});
const talk = record({ id, npc: id, kind: id, label: words(), gist: words(), effects: data, when: data, check: data, tags: ids(COUNTS.tags) });

const scriptLine = record({ tag: id, speaker: id, expression: id, text: words(), when: data, recalls: id });
const followUps = listOf(KAMIGE_TABLES.script.followUps, scriptLine);
const scriptScene = record({
    lines: listOf(KAMIGE_TABLES.script.linesPerScene, scriptLine),
    closing: followUps,
    after: mapOf(COUNTS.after, followUps, FOLLOW_UP),
});

const person = record({
    age: data, pronouns: words(), arc: data, hook: words(), gift: data, likes: ids(COUNTS.tags), dislikes: ids(COUNTS.tags),
    words: mapOf(COUNTS.tags, words(), /^[A-Za-z][A-Za-z-]{0,39}$/), clues: mapOf(COUNTS.tags, words()), start: mapOf(4, whole(-5, 10)),
    routeType: words(), attitude: data,
    events: listOf(COUNTS.events, record({ id, title: words(), goal: words(), atStage: id, effects: data, when: data })),
});

const hearing = record({
    id, act: whole(1, KAMIGE_TABLES.chapters), scene: id, npc: id, title: words(), pattern: data, decisive: flag, patience: data,
    statements: listOf(COUNTS.statements, record({ id, text: words(), press: data })),
    contradictions: listOf(COUNTS.contradictions, data), routes: data, rewards: data,
});
const deduction = record({ id, act: data, scene: id, question: words(), answer: data, hints: data, reveal: words(), missed: data, effects: data, rewards: data });

/** Every word of a script, as its limit counts them. */
export function scriptCharacters(script) {
    const lines = [
        ...Object.values(script?.scenes ?? {}).flatMap(entry => [entry.lines, entry.closing, ...Object.values(entry.after ?? {})]),
        ...Object.values(script?.hearts ?? {}),
    ].flatMap(list => list ?? []);
    return lines.reduce((sum, line) => sum + (line.text ?? '').trim().length, 0);
}

const script = (ctx, value, where) => {
    const clean = record({
        scenes: mapOf(COUNTS.scenes, scriptScene),
        hearts: mapOf(COUNTS.hearts, followUps),
        earlyEndings: record(Object.fromEntries(EARLY_STOPS.map(how => [how, record({ title: words(), cause: words(), lines: listOf(8, words()) })]))),
    })(ctx, value, where);
    if (clean && scriptCharacters(clean) > SCRIPT_CHARACTERS) return refuse(ctx, 'script:too-long');
    return clean;
};

export const KAMIGE_SHAPES = Object.freeze({
    scenes: record({ scenes: listOf(COUNTS.scenes, scene), flags: listOf(COUNTS.flags, data) }),
    talks: mapOf(COUNTS.scenes, listOf(COUNTS.talks, talk)),
    script,
    testimonies: record({
        testimonies: listOf(COUNTS.testimonies, hearing), deductions: listOf(COUNTS.deductions, deduction), lostHearing: data,
    }),
    bonds: record({ people: mapOf(COUNTS.people, person) }),
    routes: record({
        lock: record({ scene: id, mode: oneOf(['earned', 'chosen']), stage: id, ask: data, said: data }),
        routes: listOf(COUNTS.routes, record({ id, npc: id, title: words(), when: data })),
    }),
    // What a finished telling opens and teaches. The lines that remember stay with the talks and the script.
    loops: record({
        opens: mapOf(COUNTS.routes, ids(COUNTS.routes)),
        learned: mapOf(COUNTS.endings, ids(COUNTS.facts)),
    }),
});

const EMPTY = Object.freeze({
    scenes: { scenes: [], flags: [] },
    talks: {},
    script: { scenes: {}, hearts: {}, earlyEndings: {} },
    testimonies: { testimonies: [], deductions: [] },
    bonds: { people: {} },
    routes: { lock: {}, routes: [] },
    loops: { opens: {}, learned: {} },
});

/** A blank value; every field is there, so the Maker never has to guess. */
export const emptyKamigePart = part => structuredClone(EMPTY[part]);

/** The clean value of a kamige's own part. A field left out is blank; a refusal goes to `ctx.errors`. */
export function kamigePartValue(ctx, part, value, where = part) {
    const clean = value === null || value === undefined ? {} : KAMIGE_SHAPES[part](ctx, value, where);
    return { ...emptyKamigePart(part), ...clean };
}

const METERS = Object.freeze({
    mystery: Object.freeze([Object.freeze({ id: 'dread', name: 'Dread', icon: 'eye' })]),
    romance: Object.freeze([
        Object.freeze({ id: 'heart', name: 'Heart', icon: 'heart', role: 'closeness' }),
        Object.freeze({ id: 'trust', name: 'Trust', icon: 'shield', role: 'safety' }),
    ]),
});
const SYSTEMS = Object.freeze(['fights', 'trading', 'calamities', 'levels']);

const meterList = listOf(KAMIGE_TABLES.meters.max, record({
    id, name: words(KAMIGE_TABLES.meters.name), icon: id, role: oneOf(['closeness', 'safety', 'free']), scope: oneOf(['person', 'story']), start: whole(-5, 10),
}));

const brief = record({
    focus: oneOf(KAMIGE_FOCUS),
    script: oneOf(KAMIGE_SCRIPTS),
    meters: meterList,
    // The meters for people, kept while bonds are off.
    kept: meterList,
    bonds: flag,
    bonded: ids(KAMIGE_TABLES.bonded.max),
    loops: flag,
    decisive: flag,
    polish: flag,
    exactNumbers: flag,
    systems: record(Object.fromEntries(SYSTEMS.map(name => [name, flag]))),
});

/** The Brief's kamige settings as saved: only what was chosen. */
export const sanitiseKamigeBrief = (ctx, value) => brief(ctx, value, 'brief.kamige');

/**
 * The same settings with every default filled in. Romance and Both always have bonds.
 * The Game Master is one of the bondable people only while they take part in the story: a choice
 * kept from before stays in the Brief and counts again when they are put back.
 */
export function kamigeSettings(build) {
    const saved = build.brief?.kamige ?? {};
    const focus = saved.focus ?? 'both';
    const bonds = focus !== 'mystery' || saved.bonds === true;
    const settings = {
        script: 'live',
        meters: structuredClone(bonds ? METERS.romance : METERS.mystery),
        bonded: [],
        loops: true,
        decisive: true,
        polish: false,
        exactNumbers: false,
        ...structuredClone(saved),
        focus,
        bonds,
        systems: { fights: false, trading: false, calamities: false, levels: false, ...saved.systems },
    };
    if (build.setup?.gmInStory !== true) settings.bonded = settings.bonded.filter(id => id !== GM_AVATAR_ID);
    return settings;
}

/** What a save must not change for the required character checks to stay as they are. */
export function checkSignature(build) {
    const cast = build.setup?.castSelection;
    return JSON.stringify([
        kamigeSettings(build).bonded,
        build.setup?.gm ?? null,
        build.setup?.gmInStory === true,
        cast?.id ?? null,
        cast?.revision ?? null,
        cast?.manifestHash ?? null,
        // and every check as it stands, so a decision edited or forced on a
        // card that has changed is settled by the save too.
        (build.interview?.characterChecks ?? []).map(check => [check.subject?.key ?? null, check.trait ?? null, check.subject?.cardHash ?? null, check.decision ?? null]),
    ]);
}
