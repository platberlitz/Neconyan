// Kamige worlds (visual novels): written parts laid over an authored world,
// stock pieces for the parts left empty, and the exact checks that refuse a
// story nobody could finish. No model takes part in any of it.
//
// The checks play the chart. Each route is searched with the game's own
// conditions and meter effects, telling by telling, and paths that can no
// longer differ are merged, so the search stays small at every length.

import { BOND_ROUTE_TYPE_MAX } from '../builder/kamige-parts.js';
import { approachEffects, stageStep } from '../rules/bonds.js';
import { deepFreeze } from '../rules/canonical.js';
import { chartEnding, endingRoute, evaluateCondition } from '../rules/endings.js';
import { applyKamigeEffect, bondStage, isKamigeEffect } from '../rules/kamige-conditions.js';
import { meterRange } from '../rules/meters.js';
import { decisionsOf, earnedRoute, reaches, ROUTE_DECISION, ROUTE_WARNING, routeOpen, SOLO } from '../rules/routes.js';
import { GM_AVATAR_ID } from '../rules/gm-avatar.js';
import { HEARTS_PER_PERSON } from '../rules/hearts.js';
import { scriptProblems } from '../rules/script.js';
import { answersStand, badEnding, costlyHearingEffects, namesPerson } from '../rules/testimony.js';
import { workroomStoryGenders } from '../rules/story-gender.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { BANDS, RISKS, SKILLS } from '../rules/tables/v1.js';
import { authoredWorld } from './authored.js';
import { checkWorld } from './checks.js';
import { houseBond } from '../content/kamige-house-bonds.js';
import { houseFaces } from '../rules/house-face.js';

export { chartEnding };

export const KAMIGE_SCHEMA = 'bk.kamige/1';
export const SCENES_SCHEMA = 'bk.scenes/1';
export const ROUTES_SCHEMA = 'bk.routes/1';

const COMMON = 'common';
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const OPS = new Set(['>=', '<=', '==']);
const GOOD = new Set(['triumph', 'victory']);
const GIST_MAX = 300;
const TEXT_MAX = 200;
const REVEAL_MAX = 280;
const PERSON_TEXT_MAX = 160;
const APPROACHES_MAX = 2;
const PERSON_WORDS = ['want', 'guard', 'tell', 'unsaid'];
// More paths than this at once cannot be proven in good time, so the chart is refused rather than waved through.
const PATHS_MAX = 60000;
// The same for what earlier tellings can leave behind, and for the replays those call for.
const HISTORIES_MAX = 2000;
const REPLAYS_MAX = 400;
// What a condition may ask about. One condition asks one thing: the game reads the first it knows and drops the rest.
const ASKS = ['all', 'any', 'not', 'flag', 'chose', 'meter', 'stage', 'route', 'scene', 'seen', 'telling', 'carried', 'item', 'fact', 'testimony', 'deduction'];

const RANK = new Map(KAMIGE_TABLES.stages.map((stage, index) => [stage.id, index]));
const stageOf = id => KAMIGE_TABLES.stages[RANK.get(id)];
const list = value => (Array.isArray(value) ? value : []);
const isText = (value, max, min = 1) => typeof value === 'string' && value.trim().length >= min && value.length <= max;
const effectsOf = entry => list(entry?.effects);
const isCommon = scene => !scene.route || scene.route === COMMON;
const applies = (entry, state) => !entry.when || evaluateCondition(entry.when, state);
const isGood = ending => GOOD.has(ending.class);

/** Every condition inside a condition, itself last. */
function leaves(condition, out = []) {
    if (!condition || typeof condition !== 'object') return out;
    if (Array.isArray(condition.all)) condition.all.forEach(part => leaves(part, out));
    else if (Array.isArray(condition.any)) condition.any.forEach(part => leaves(part, out));
    else if (condition.not) leaves(condition.not, out);
    else out.push(condition);
    return out;
}

/** Every condition that must hold, however deep the `all` it stands in. */
const musts = condition => (Array.isArray(condition?.all) ? condition.all.flatMap(musts) : [condition]);

/** The best stage an ending asks of someone, or null. */
function askedStage(ending, npc) {
    const asked = musts(ending.when).filter(part => part?.stage === true && part.npc === npc && part.op !== '<=' && RANK.has(part.value));
    return asked.map(part => part.value).sort((a, b) => RANK.get(b) - RANK.get(a))[0] ?? null;
}

// ---------------------------------------------------------------------------
// The parts one by one
// ---------------------------------------------------------------------------

function duplicates(ids) {
    const seen = new Set();
    return [...new Set(ids.filter(id => seen.has(id) || !seen.add(id)))];
}

/** Parts that must be lists. Read as empty they would pass unseen, so they are refused instead. */
const notLists = (entry, keys) => keys.filter(key => entry?.[key] !== undefined && !Array.isArray(entry[key])).map(key => `${key}-not-a-list`);

function conditionProblems(condition, known) {
    if (!condition || typeof condition !== 'object' || Array.isArray(condition)) return ['condition'];
    if (ASKS.filter(key => condition[key] !== undefined).length !== 1) return ['condition'];
    for (const group of ['all', 'any']) {
        if (condition[group] !== undefined) {
            if (!Array.isArray(condition[group]) || !condition[group].length) return ['condition'];
            return condition[group].flatMap(part => conditionProblems(part, known));
        }
    }
    if (condition.not) return conditionProblems(condition.not, known);
    const compares = value => OPS.has(condition.op) && value;
    if (typeof condition.flag === 'string') return known.flags.has(condition.flag) ? [] : [`flag-unknown:${condition.flag}`];
    if (typeof condition.chose === 'string') return known.options.has(condition.chose) ? [] : [`choice-unknown:${condition.chose}`];
    if (typeof condition.meter === 'string') {
        const meter = known.meters.get(condition.meter);
        if (!meter) return [`meter-unknown:${condition.meter}`];
        if (Boolean(meter.role) !== (typeof condition.npc === 'string')) return [`meter-person:${condition.meter}`];
        if (condition.npc && !known.people.has(condition.npc)) return [`person-unknown:${condition.npc}`];
        return compares(Number.isInteger(condition.value)) ? [] : ['condition'];
    }
    if (condition.stage === true) {
        if (!known.people.has(condition.npc)) return [`person-unknown:${condition.npc}`];
        if (![...known.meters.values()].some(meter => meter.role)) return ['stage-without-meter'];
        return compares(RANK.has(condition.value)) ? [] : ['condition'];
    }
    if (typeof condition.route === 'string') return known.routes.has(condition.route) ? [] : [`route-unknown:${condition.route}`];
    if (typeof condition.testimony === 'string') return known.testimonies.has(condition.testimony) ? [] : [`testimony-unknown:${condition.testimony}`];
    if (typeof condition.deduction === 'string') return known.deductions.has(condition.deduction) ? [] : [`deduction-unknown:${condition.deduction}`];
    if (typeof condition.scene === 'string') return known.scenes.has(condition.scene) ? [] : [`scene-unknown:${condition.scene}`];
    if (condition.seen && typeof condition.seen === 'object') {
        const { ending, route, scene } = condition.seen;
        const found = ending !== undefined ? known.endings.has(ending) : route !== undefined ? known.routes.has(route) : known.scenes.has(scene);
        return found ? [] : [`seen-unknown:${ending ?? route ?? scene}`];
    }
    if (condition.telling === true) return compares(Number.isInteger(condition.value)) ? [] : ['condition'];
    if (typeof condition.carried === 'string') return known.facts.has(condition.carried) ? [] : [`fact-unknown:${condition.carried}`];
    if (typeof condition.item === 'string') return known.items.has(condition.item) ? [] : [`item-unknown:${condition.item}`];
    if (typeof condition.fact === 'string') return known.facts.has(condition.fact) ? [] : [`fact-unknown:${condition.fact}`];
    // Health, leads and attitude are settled by dice, so no chart can be proven on them.
    return ['condition'];
}

function effectProblems(effect, known) {
    const type = effect?.type;
    if (type === 'fact.reveal') return known.facts.has(effect.id) ? [] : [`fact-unknown:${effect.id}`];
    if (type === 'flag.set') return known.flags.has(effect.id) ? [] : [`flag-unknown:${effect.id}`];
    if (type === 'item.add') return isText(effect.item?.key, 64) && isText(effect.item?.name, 60) ? [] : ['item'];
    if (!isKamigeEffect(type)) return [`effect:${type}`];
    if (type === 'meter.add') {
        const meter = known.meters.get(effect.meter);
        if (!meter) return [`meter-unknown:${effect.meter}`];
        if (Boolean(meter.role) !== (typeof effect.npc === 'string')) return [`meter-person:${effect.meter}`];
        if (meter.role && !known.bonded.has(effect.npc)) return [`person-not-bonded:${effect.npc}`];
        const [min, max] = KAMIGE_TABLES.meters.effect;
        return Number.isInteger(effect.amount) && effect.amount !== 0 && effect.amount >= min && effect.amount <= max ? [] : [`meter-amount:${effect.meter}`];
    }
    if (!known.bonded.has(effect.npc)) return [`person-not-bonded:${effect.npc}`];
    if (type === 'bond.condition') return isText(effect.word, 40) ? [] : ['bond-word'];
    const tag = effect.like ?? effect.dislike;
    return KAMIGE_TABLES.tags.includes(tag) ? [] : [`tag-unknown:${tag}`];
}

/** A line that rolls names its skills, how hard it is and what is at risk. */
function checkProblems(check) {
    if (check === undefined) return [];
    const skills = list(check?.skills);
    return [
        ...(skills.length && skills.every(skill => Object.hasOwn(SKILLS, skill)) ? [] : ['check-skills']),
        ...(Object.hasOwn(BANDS, String(check?.band)) ? [] : ['check-band']),
        ...(RISKS.includes(check?.risk) ? [] : ['check-risk']),
    ];
}

const hearingIn = (kamige, scene) => list(kamige.testimonies).find(entry => entry?.id !== undefined && entry.id === scene.testimony) ?? null;
const questionIn = (kamige, scene) => list(kamige.deductions).find(entry => entry?.id !== undefined && entry.id === scene.deduction) ?? null;

/** What a hearing gives when the evidence wins it or the costly way ends it. */
function hearingWays(hearing) {
    const won = [...list(hearing.contradictions).flatMap(entry => effectsOf(entry)), ...list(hearing.rewards)];
    return [{ effects: won }, { effects: costlyHearingEffects(hearing) }];
}

function offeredItems(kamige) {
    const sources = [
        ...list(kamige.chart.scenes).flatMap(scene => list(scene.decisions).flatMap(decision => list(decision.options))),
        ...Object.values(kamige.talks ?? {}).flat(),
        ...list(kamige.deductions).flatMap(entry => [entry, { effects: entry?.rewards }]),
        ...list(kamige.testimonies).flatMap(hearing => hearingWays(hearing ?? {})),
    ];
    return new Set(sources.flatMap(effectsOf).filter(effect => effect?.type === 'item.add').map(effect => effect.item?.key));
}

const COSTS = new Set(['resolve', 'supplies', 'doom']);

/** Only a meter's price can always be paid, so that no hearing is ever left without a way out. */
const costProblems = (effect, known) => (COSTS.has(effect?.type)
    ? [`cost-not-always-payable:${effect.type}`]
    : effectProblems(effect, known));

function evidenceProblems(evidence, kinds, known) {
    const found = kinds.filter(kind => evidence?.[kind] !== undefined);
    // The same proof may be carried and written in the Journal: then either one counts.
    const both = found.length === 2 && !found.includes('npc');
    if ((found.length !== 1 && !both) || Object.keys(evidence).length !== found.length) return ['evidence'];
    const pools = { item: known.items, fact: known.facts, npc: known.people };
    return found.filter(kind => !pools[kind].has(evidence[kind])).map(kind => `${kind === 'npc' ? 'person' : kind}-unknown:${evidence[kind]}`);
}

const hintProblems = hints => (Array.isArray(hints) && hints.length >= 2 && hints.length <= 3 && hints.every(hint => isText(hint, TEXT_MAX)) ? [] : ['hints']);

/** Every statement can be reached, every mistake has a price, and each of the three ways through exists. */
function hearingProblems(hearing, sealed, scene, known) {
    const { testimonies: caps, decisions: asks } = KAMIGE_TABLES;
    const found = notLists(hearing, ['statements', 'contradictions', 'rewards']);
    const statements = list(hearing.statements);
    const ids = new Set(statements.map(entry => entry?.id));
    if (!isText(hearing.title, KAMIGE_TABLES.scene.title)) found.push('title');
    if (!list(scene.present).includes(hearing.npc)) found.push(`speaker-absent:${hearing.npc}`);
    if (list(sealed.cast).find(person => person.id === hearing.npc)?.disposition === 'hostile') found.push(`speaker-will-not-talk:${hearing.npc}`);
    if ((hearing.decisive === true) !== (scene.kind === 'finale')) found.push(hearing.decisive === true ? 'decisive-outside-finale' : 'finale-not-decisive');
    if (statements.length < caps.statements[0] || statements.length > caps.statements[1]) found.push('statements');
    for (const id of duplicates(statements.map(entry => entry?.id))) found.push(`repeated:${id}`);
    const brought = new Set([...statements.map(entry => entry?.press?.adds), ...list(hearing.contradictions).map(entry => entry?.next)]);
    for (const statement of statements) {
        const at = `statement.${statement?.id}`;
        if (!ID.test(String(statement?.id ?? ''))) found.push(`${at}:id`);
        if (!isText(statement?.text, TEXT_MAX)) found.push(`${at}:text`);
        if (!isText(statement?.press?.gist, REVEAL_MAX)) found.push(`${at}:press`);
        if (statement?.press?.reveals !== undefined && !known.facts.has(statement.press.reveals)) found.push(`${at}:fact-unknown:${statement.press.reveals}`);
        if (statement?.press?.adds !== undefined && !ids.has(statement.press.adds)) found.push(`${at}:statement-unknown:${statement.press.adds}`);
        if (statement?.later && !brought.has(statement.id)) found.push(`${at}:never-said`);
    }
    if (statements.length && statements.every(statement => statement?.later)) found.push('never-starts');
    const contradictions = list(hearing.contradictions);
    if (contradictions.length < caps.contradictions[0] || contradictions.length > caps.contradictions[1]) found.push('contradictions');
    contradictions.forEach((entry, index) => {
        const at = `contradiction.${index + 1}`;
        if (!ids.has(entry?.statement)) found.push(`${at}:statement-unknown:${entry?.statement}`);
        if (entry?.next !== 'solved' && !ids.has(entry?.next)) found.push(`${at}:next`);
        if (!isText(entry?.reveal, REVEAL_MAX)) found.push(`${at}:reveal`);
        found.push(...[...notLists(entry, ['effects']), ...hintProblems(entry?.hints), ...evidenceProblems(entry?.evidence, ['item', 'fact'], known),
            ...effectsOf(entry ?? {}).flatMap(effect => effectProblems(effect, known))].map(error => `${at}:${error}`));
    });
    for (const id of duplicates(contradictions.map(entry => entry?.statement))) found.push(`contradiction-repeated:${id}`);
    found.push(...list(hearing.rewards).flatMap(effect => effectProblems(effect, known)).map(error => `rewards:${error}`));
    const { skill, costly } = hearing.routes ?? {};
    if (!skill || !isText(skill.text, asks.labelMax)) found.push('no-skill-way');
    else {
        found.push(...checkProblems({ ...skill, skills: list(skill.skills).length ? skill.skills : [skill.skill] }).map(error => `skill-way:${error}`));
        if (!list(skill.stakes).length) found.push('skill-way:stakes');
    }
    if (!costly || !isText(costly.text, asks.labelMax)) found.push('no-costly-way');
    else if (!list(costly.effects).length) found.push('costly-way:no-price');
    else found.push(...costly.effects.flatMap(effect => costProblems(effect, known)).map(error => `costly-way:${error}`));
    if (costly?.says !== undefined && !isText(costly.says, REVEAL_MAX)) found.push('costly-way:says');
    if (costly?.proofRewards !== undefined && typeof costly.proofRewards !== 'boolean') found.push('costly-way:proof-rewards');
    return found.map(error => `testimony.${hearing.id}:${error}`);
}

function questionProblems(question, scene, known) {
    const found = notLists(question, ['effects', 'rewards']);
    if (scene.kind === 'finale') found.push('in-finale');
    if (!isText(question.question, KAMIGE_TABLES.decisions.prompt)) found.push('question');
    if (!isText(question.reveal, REVEAL_MAX)) found.push('reveal');
    if (question.missed !== undefined && !isText(question.missed, REVEAL_MAX)) found.push('missed');
    found.push(...hintProblems(question.hints), ...evidenceProblems(question.answer, ['item', 'fact', 'npc'], known),
        ...[...effectsOf(question), ...list(question.rewards)].flatMap(effect => effectProblems(effect, known)));
    return found.map(error => `deduction.${question.id}:${error}`);
}

/** What one scene can add to and take from each meter, at its best and at its worst. */
export function sceneOffers(kamige, scene) {
    const roles = new Map(list(kamige.meters).map(meter => [meter.id, meter.role]));
    const meters = new Map();
    const people = new Map();
    const count = effects => {
        const own = new Map();
        for (const effect of effects) {
            if (effect?.type !== 'meter.add') continue;
            const key = `${effect.npc ?? ''}:${effect.meter}`;
            own.set(key, (own.get(key) ?? 0) + effect.amount);
        }
        return own;
    };
    const add = choices => {
        const totals = choices.map(choice => count(effectsOf(choice)));
        for (const key of new Set(totals.flatMap(own => [...own.keys()]))) {
            const amounts = totals.map(own => own.get(key) ?? 0);
            const offer = meters.get(key) ?? { up: 0, down: 0 };
            offer.up += Math.max(0, ...amounts);
            offer.down += Math.min(0, ...amounts);
            meters.set(key, offer);
        }
        for (const npc of list(kamige.bonded)) {
            const best = Math.max(0, ...totals.map(own => [...own].reduce((sum, [key, amount]) => {
                const [who, meter] = key.split(':');
                return who === npc && roles.get(meter) ? sum + Math.max(0, amount) : sum;
            }, 0)));
            people.set(npc, (people.get(npc) ?? 0) + best);
        }
    };
    for (const decision of list(scene.decisions)) add(list(decision.options));
    for (const line of list(kamige.talks?.[scene.id])) add([line]);
    const hearing = hearingIn(kamige, scene);
    if (hearing) add(hearingWays(hearing));
    const question = questionIn(kamige, scene);
    if (question) {
        const always = list(question.rewards);
        add([{ effects: [...effectsOf(question), ...always] }, { effects: always }]);
    }
    return { meters, people };
}

function sceneProblems(kamige, sealed, scene, known) {
    const { decisions: asks, scene: caps } = KAMIGE_TABLES;
    const found = notLists(scene, ['present', 'checked', 'required', 'decisions']);
    if (kamige.talks?.[scene.id] !== undefined && !Array.isArray(kamige.talks[scene.id])) found.push('lines-not-a-list');
    if (!ID.test(String(scene.id ?? ''))) found.push('id');
    if (!KAMIGE_TABLES.sceneKinds.includes(scene.kind)) found.push('kind');
    if (!Number.isInteger(scene.act) || scene.act < 1 || scene.act > KAMIGE_TABLES.chapters) found.push('chapter');
    if (!isText(scene.title, caps.title)) found.push('title');
    if (!isText(scene.goal, caps.goal)) found.push('goal');
    if (!isCommon(scene) && !known.routes.has(scene.route)) found.push(`route-unknown:${scene.route}`);
    const place = list(sealed.locations).find(location => location.id === scene.place);
    if (!place) found.push(`place-unknown:${scene.place}`);
    const present = list(scene.present);
    if (present.length > caps.present) found.push('present');
    for (const npc of present) if (!known.people.has(npc)) found.push(`person-unknown:${npc}`);
    const checked = list(scene.checked);
    if (checked.length > caps.checked) found.push('checked');
    for (const id of checked) if (!list(place?.affordances).some(entry => entry.id === id)) found.push(`action-unknown:${id}`);
    if (scene.when) found.push(...conditionProblems(scene.when, known));

    const lines = list(kamige.talks?.[scene.id]);
    for (const id of list(scene.required)) if (!lines.some(line => line.id === id)) found.push(`line-missing:${id}`);
    for (const line of lines) {
        const where = `line.${line.id}`;
        if (!ID.test(String(line.id ?? ''))) found.push(`${where}:id`);
        if (!['ask', 'tell', 'banter'].includes(line.kind)) found.push(`${where}:kind`);
        if (!isText(line.label, asks.labelMax)) found.push(`${where}:label`);
        if (!isText(line.gist, GIST_MAX)) found.push(`${where}:gist`);
        if (!present.includes(line.npc)) found.push(`${where}:speaker-absent:${line.npc}`);
        // Nobody can start a talk with someone hostile, so their lines would never be heard.
        if (list(sealed.cast).find(person => person.id === line.npc)?.disposition === 'hostile') found.push(`${where}:speaker-will-not-talk:${line.npc}`);
        found.push(...[...notLists(line, ['effects', 'keys']), ...checkProblems(line.check)].map(error => `${where}:${error}`));
        if (line.when) found.push(...conditionProblems(line.when, known).map(error => `${where}:${error}`));
        found.push(...effectsOf(line).flatMap(effect => effectProblems(effect, known)).map(error => `${where}:${error}`));
    }

    const decisions = list(scene.decisions);
    if (decisions.length > asks.perScene) found.push('decisions');
    if (decisions.some((decision, index) => (decision.first !== undefined && decision.first !== true)
        || (decision.first && index > 0 && !decisions[index - 1].first))) found.push('decision-first-order');
    for (const decision of decisions) {
        const where = `decision.${decision.id}`;
        const options = list(decision.options);
        found.push(...notLists(decision, ['options']).map(error => `${where}:${error}`));
        if (!ID.test(String(decision.id ?? ''))) found.push(`${where}:id`);
        if (!isText(decision.prompt, asks.prompt)) found.push(`${where}:prompt`);
        if (options.length < asks.minOptions || options.length > asks.maxOptions) found.push(`${where}:answers`);
        for (const id of duplicates(options.map(option => option.id))) found.push(`${where}:repeated:${id}`);
        for (const option of options) {
            const at = `${where}.${option.id}`;
            if (!ID.test(String(option.id ?? ''))) found.push(`${at}:id`);
            if (!isText(option.label, asks.labelMax, asks.labelMin)) found.push(`${at}:label`);
            found.push(...notLists(option, ['effects']).map(error => `${at}:${error}`));
            if (option.npc !== undefined && (scene.kind !== 'free-time' || !present.includes(option.npc) || !list(kamige.bonded).includes(option.npc))) found.push(`${at}:person`);
            if (option.when) found.push(...conditionProblems(option.when, known).map(error => `${at}:${error}`));
            found.push(...effectsOf(option).flatMap(effect => effectProblems(effect, known)).map(error => `${at}:${error}`));
        }
    }
    const hearing = hearingIn(kamige, scene);
    const question = questionIn(kamige, scene);
    if (scene.testimony !== undefined && !hearing) found.push(`testimony-unknown:${scene.testimony}`);
    if (scene.deduction !== undefined && !question) found.push(`deduction-unknown:${scene.deduction}`);
    if (scene.kind === 'testimony' && scene.testimony === undefined) found.push('testimony-missing');
    if (hearing) found.push(...hearingProblems(hearing, sealed, scene, known));
    if (question) found.push(...questionProblems(question, scene, known));

    if (scene.kind === 'finale' && (decisions.length || list(scene.required).length)) found.push('finale-asks');

    const offers = sceneOffers(kamige, scene);
    for (const [key, { up, down }] of offers.meters) {
        const [npc, meter] = key.split(':');
        const cap = npc ? KAMIGE_TABLES.meters.perPersonPerScene : KAMIGE_TABLES.meters.storyPerScene;
        if (up > cap || -down > cap) found.push(`points:${npc ? `${npc}:` : ''}${meter}`);
    }
    for (const [npc, points] of offers.people) if (points > KAMIGE_TABLES.offers.story.total) found.push(`points:${npc}`);
    return found.map(error => `scene.${scene.id}:${error}`);
}

function meterProblems(kamige) {
    const caps = KAMIGE_TABLES.meters;
    const meters = list(kamige.meters);
    const errors = duplicates(meters.map(meter => meter.id)).map(id => `meter.${id}:repeated`);
    if (meters.length > caps.max) errors.push('meters:count');
    const moved = new Set([...list(kamige.chart?.scenes).flatMap(scene => list(scene.decisions).flatMap(decision => list(decision.options))),
        ...Object.values(kamige.talks ?? {}).flat(), ...list(kamige.testimonies).flatMap(hearingWays)].flatMap(effectsOf).filter(effect => effect?.type === 'meter.add').map(effect => effect.meter));
    for (const role of ['closeness', 'safety']) if (meters.filter(meter => meter.role === role).length > caps.perRole) errors.push(`meters:${role}`);
    for (const meter of meters) {
        if (!ID.test(String(meter.id ?? ''))) errors.push(`meter.${meter.id}:id`);
        if (!isText(meter.name, caps.name)) errors.push(`meter.${meter.id}:name`);
        if (meter.role !== undefined && !['closeness', 'safety'].includes(meter.role)) errors.push(`meter.${meter.id}:role`);
        if (!moved.has(meter.id)) errors.push(`meter.${meter.id}:never-moves`);
    }
    return errors;
}

/** What a set of effects adds to one person's meter. */
const worth = (effects, npc, meter) => effects.reduce((sum, effect) => sum
    + (effect?.type === 'meter.add' && effect.npc === npc && effect.meter === meter ? effect.amount : 0), 0);

/** A heart event is worth at least any hour that can open it, so a route found without one still stands with it. */
function heartProblems(kamige, npc, known) {
    const events = kamige.people[npc]?.events;
    if (events === undefined) return [];
    if (!Array.isArray(events) || !events.length || events.length > HEARTS_PER_PERSON) return [`people.${npc}:events`];
    const errors = [];
    if (!list(kamige.bonded).includes(npc)) errors.push(`people.${npc}:events-not-bonded`);
    const { scene: caps, offers } = KAMIGE_TABLES;
    const hours = list(kamige.chart?.scenes).flatMap(scene => list(scene.decisions)).flatMap(decision => list(decision.options)).filter(option => option?.npc === npc);
    if (!hours.length) errors.push(`people.${npc}:events-never-open`);
    for (const [index, entry] of events.entries()) {
        const at = `people.${npc}:event.${entry?.id}`;
        if (!ID.test(String(entry?.id ?? ''))) errors.push(`${at}:id`);
        if (!isText(entry?.title, caps.title)) errors.push(`${at}:title`);
        if (!isText(entry?.goal, caps.goal)) errors.push(`${at}:goal`);
        if (!RANK.has(entry?.atStage) || (index > 0 && RANK.get(entry.atStage) <= RANK.get(events[index - 1]?.atStage))) errors.push(`${at}:stage`);
        const effects = list(entry?.effects);
        const { likes, dislikes } = kamige.people[npc];
        const reveals = effect => effect?.type === 'bond.reveal' && effect.npc === npc && (list(likes).includes(effect.like) || list(dislikes).includes(effect.dislike));
        const moves = effects.filter(effect => !reveals(effect));
        if (!moves.length || moves.some(effect => effect?.type !== 'meter.add' || effect.npc !== npc || !known.meters.get(effect.meter)?.role
            || !Number.isInteger(effect.amount) || effect.amount < 1)) {
            errors.push(`${at}:effects`);
            continue;
        }
        for (const meter of list(kamige.meters).filter(each => each.role)) {
            const gain = worth(effects, npc, meter.id);
            if (gain > offers.heart[meter.role]) errors.push(`${at}:points:${meter.id}`);
            if (hours.some(option => worth(effectsOf(option), npc, meter.id) > gain)) errors.push(`${at}:worth-less-than-the-hour`);
        }
    }
    return errors;
}

function peopleProblems(kamige, known) {
    const errors = [];
    const { bonded: caps, tagsPerPerson } = KAMIGE_TABLES;
    const bonded = list(kamige.bonded);
    const least = list(kamige.routes?.routes).filter(route => route.npc !== SOLO).length > 1 ? caps.min : caps.soloRoute;
    if (bonded.length > caps.max || (kamige.routes && bonded.length < least)) errors.push('bonded:count');
    for (const id of duplicates(bonded)) errors.push(`bonded.${id}:repeated`);
    for (const id of duplicates(Object.values(kamige.people ?? {}).flatMap(person => list(person?.events)).map(entry => entry?.id))) errors.push(`event.${id}:repeated`);
    for (const npc of bonded) if (!known.people.has(npc)) errors.push(`bonded.${npc}:person-unknown`);
    for (const [npc, person] of Object.entries(kamige.people ?? {})) {
        if (!known.people.has(npc)) errors.push(`people.${npc}:person-unknown`);
        errors.push(...notLists(person, ['likes', 'dislikes']).map(error => `people.${npc}:${error}`));
        for (const side of ['likes', 'dislikes']) {
            const tags = list(person?.[side]);
            if (tags.length > tagsPerPerson[side]) errors.push(`people.${npc}:${side}`);
            for (const tag of tags) if (!KAMIGE_TABLES.tags.includes(tag)) errors.push(`people.${npc}:tag-unknown:${tag}`);
        }
        for (const tag of list(person?.likes)) if (list(person?.dislikes).includes(tag)) errors.push(`people.${npc}:tag-both:${tag}`);
        for (const [id, value] of Object.entries(person?.start ?? {})) {
            const meter = known.meters.get(id);
            const [min, max] = meterRange(meter);
            if (!meter?.role || !Number.isInteger(value) || value < min || value > max) errors.push(`people.${npc}:start:${id}`);
        }
        for (const [stage, clue] of Object.entries(person?.clues ?? {})) {
            if (!RANK.has(stage) || !isText(clue, PERSON_TEXT_MAX)) errors.push(`people.${npc}:clue:${stage}`);
        }
        for (const [word, text] of Object.entries(person?.words ?? {})) {
            if (!PERSON_WORDS.includes(word) || !isText(text, PERSON_TEXT_MAX)) errors.push(`people.${npc}:words:${word}`);
        }
        errors.push(...heartProblems(kamige, npc, known));
        if (person?.routeType !== undefined && !isText(person.routeType, BOND_ROUTE_TYPE_MAX)) errors.push(`people.${npc}:route-type`);
    }
    return errors;
}

/** Every answer and line with an approach, where it stands and who sees it. */
function approaches(kamige, visit) {
    const scenes = list(kamige.chart?.scenes).map(scene => (Array.isArray(scene?.decisions) ? {
        ...scene,
        decisions: scene.decisions.map(decision => (Array.isArray(decision?.options) ? {
            ...decision,
            options: decision.options.map(option => visit(option, list(scene.present), `scene.${scene.id}:decision.${decision.id}.${option?.id}`)),
        } : decision)),
    } : scene));
    const talks = Object.fromEntries(Object.entries(kamige.talks ?? {}).map(([scene, lines]) => [scene, Array.isArray(lines)
        ? lines.map(line => visit(line, [line?.npc], `scene.${scene}:line.${line?.id}`)) : lines]));
    return { ...kamige, chart: { ...kamige.chart, scenes }, ...(kamige.talks ? { talks } : {}) };
}

function approachProblems(kamige) {
    const errors = [];
    approaches(kamige, (entry, seenBy, where) => {
        if (entry?.tags === undefined) return entry;
        if (!Array.isArray(entry.tags) || entry.tags.length > APPROACHES_MAX || duplicates(entry.tags).length) errors.push(`${where}:tags`);
        for (const tag of list(entry.tags)) if (!KAMIGE_TABLES.tags.includes(tag)) errors.push(`${where}:tag-unknown:${tag}`);
        return entry;
    });
    return errors;
}

/** The world with each approach written out as the points it gives, so that every sum and every path counts them. */
function withApproaches(sealed) {
    const world = { sealed };
    const kamige = approaches(sealed.kamige, (entry, seenBy) => (list(entry?.tags).length && (entry.effects === undefined || Array.isArray(entry.effects))
        ? { ...entry, effects: [...effectsOf(entry), ...approachEffects({ kamige: sealed.kamige }, world, entry.tags, seenBy)] }
        : entry));
    return { ...sealed, kamige };
}

/** The scenes a player on one route can be shown, in order. */
const pathOf = (kamige, routeId) => list(kamige.chart?.scenes).filter(scene => isCommon(scene) || scene.route === routeId);

function chartProblems(kamige, lengthId, known) {
    const errors = [];
    const scenes = list(kamige.chart?.scenes);
    const routes = list(kamige.routes?.routes);
    for (const id of duplicates(scenes.map(scene => scene.id))) errors.push(`scene.${id}:repeated`);
    for (const id of duplicates(scenes.flatMap(scene => list(scene.decisions).map(decision => decision.id)))) errors.push(`decision.${id}:repeated`);
    for (const id of Object.keys(kamige.talks ?? {})) if (!known.scenes.has(id)) errors.push(`talks.${id}:scene-unknown`);
    // A line said once counts as heard everywhere, so its id may stand in one scene only.
    const lines = Object.entries(kamige.talks ?? {}).flatMap(([scene, entries]) => list(entries).map(line => ({ scene, id: line.id })));
    for (const id of duplicates(lines.map(line => line.id))) errors.push(`scene.${lines.filter(line => line.id === id).at(-1).scene}:line-repeated:${id}`);
    scenes.forEach((scene, index) => {
        if (index && scene.act < scenes[index - 1].act) errors.push(`scene.${scene.id}:order`);
    });

    for (const id of routes.length ? routes.map(route => route.id) : [COMMON]) {
        const path = pathOf(kamige, id);
        const finales = path.filter(scene => scene.kind === 'finale');
        if (finales.length !== 1 || path.at(-1) !== finales[0] || finales[0].act !== KAMIGE_TABLES.chapters || finales[0].when) errors.push(`route.${id}:finale`);
        for (let act = 1; act <= KAMIGE_TABLES.chapters; act++) {
            const free = path.filter(scene => scene.act === act && scene.kind === 'free-time').length;
            if (free > KAMIGE_TABLES.freeTimePerChapter[lengthId]) errors.push(`route.${id}:chapter-${act}:free-time`);
        }
    }
    return errors;
}

/** The question that settles the route must say so, and a chosen lock must ask about every route. */
function lockQuestionProblems(kamige, scene) {
    const { lock, routes } = kamige.routes;
    const { prompt, labelMin, labelMax, perScene } = KAMIGE_TABLES.decisions;
    const asked = decisionsOf(kamige, scene);
    // A chosen lock asks for the route itself, so the warning belongs on that question and no other.
    const settling = lock.mode === 'chosen' ? asked.slice(0, 1) : asked;
    const errors = settling.some(decision => String(decision.prompt ?? '').includes(ROUTE_WARNING)) ? [] : ['lock-says-nothing'];
    if (list(scene.decisions).some(decision => decision.id === ROUTE_DECISION)) errors.push('decision-id-taken');
    if (lock.mode !== 'chosen') return lock.ask === undefined ? errors : [...errors, 'lock-asks-twice'];
    const options = list(lock.ask?.options);
    if (asked.length > perScene) errors.push('decisions');
    if (!isText(lock.ask?.prompt, prompt)) errors.push('lock-question');
    if (options.some(option => !isText(option?.label, labelMax, labelMin))) errors.push('lock-label');
    if (options.length !== list(routes).length || list(routes).some(route => options.filter(option => option?.route === route.id).length !== 1)) errors.push('lock-options');
    // The words move as the scene closes, after the question, so a word would open a route nobody was offered.
    if (list(routes).some(route => leaves(route.when).some(leaf => leaf.stage === true))) errors.push('lock-asks-a-word');
    return errors;
}

function routeProblems(kamige, sealed, lengthId, known) {
    if (!kamige.routes) return [];
    const errors = [];
    const scenes = list(kamige.chart?.scenes);
    const { lock, routes } = kamige.routes;
    const locks = scenes.filter(scene => scene.kind === 'route-lock');
    const at = scenes.findIndex(scene => scene.id === lock?.scene);
    if (locks.length !== 1 || at < 0 || locks[0] !== scenes[at]) errors.push('lock:scene');
    else {
        const scene = scenes[at];
        if (!isCommon(scene) || scene.when) errors.push(`scene.${scene.id}:lock-skipped`);
        if (scene.act > KAMIGE_TABLES.routeLock.chapter) errors.push(`scene.${scene.id}:lock-late`);
        const before = scenes[at - KAMIGE_TABLES.routeLock.announcedScenesBefore];
        if (before?.announces !== true || before.when) errors.push(`scene.${scene.id}:lock-not-announced`);
        errors.push(...lockQuestionProblems(kamige, scene).map(error => `scene.${scene.id}:${error}`));
        for (const early of scenes.slice(0, at + 1)) if (!isCommon(early)) errors.push(`scene.${early.id}:route-before-lock`);
    }
    if (!['earned', 'chosen'].includes(lock?.mode)) errors.push('lock:mode');
    if (lock?.stage !== undefined && !RANK.has(lock.stage)) errors.push('lock:stage');
    if (lock?.mode === 'earned' && ![...known.meters.values()].some(meter => meter.role)) errors.push('lock:earned-without-meter');

    for (const id of duplicates(list(routes).map(route => route.id))) errors.push(`route.${id}:repeated`);
    const led = list(routes).filter(route => route.npc !== SOLO);
    if (led.length > KAMIGE_TABLES.routesWithPerson[lengthId]) errors.push('routes:too-many');
    // Whatever happens, somebody's story must be open, so the player's own never waits for anything.
    const solo = list(routes).filter(route => route.npc === SOLO);
    if (solo.length !== 1) errors.push('routes:solo');
    for (const route of solo) if (route.when !== undefined || route.opensAfter !== undefined) errors.push(`route.${route.id}:solo-not-always-open`);
    const highest = KAMIGE_TABLES.goodEndingStage[lengthId];
    for (const route of list(routes)) {
        const where = `route.${route.id}`;
        if (!ID.test(String(route.id ?? '')) || route.id === COMMON) errors.push(`${where}:id`);
        if (route.title !== undefined && !isText(route.title, 60)) errors.push(`${where}:title`);
        if (route.npc !== SOLO && !known.bonded.has(route.npc)) errors.push(`${where}:person-not-bonded:${route.npc}`);
        if (route.when) errors.push(...conditionProblems(route.when, known).map(error => `${where}:${error}`));
        if (route.opensAfter) {
            const named = list(route.opensAfter.routes);
            if (!named.length) errors.push(`${where}:opens-after`);
            for (const id of named) if (!known.routes.has(id) || id === route.id) errors.push(`${where}:opens-after:${id}`);
        }
        for (const ending of list(sealed.endings).filter(entry => endingRoute(entry) === route.id && isGood(entry))) {
            const asked = askedStage(ending, route.npc);
            if (asked && RANK.get(asked) > RANK.get(highest)) errors.push(`ending.${ending.id}:stage-too-high:${asked}`);
        }
    }
    return errors;
}

/** Every ending's conditions, and the one route each belongs to. */
const RESULTS = Object.freeze(['criticalSuccess', 'success', 'partial', 'failure', 'criticalFailure']);
const EARLY_STOPS = Object.freeze(['health', 'resolve', 'doom', 'forfeit']);
const sameKeys = (value, keys) => value && typeof value === 'object' && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

/**
 * The words of what is rolled and of an early stop. A story may leave them out,
 * unless it is written ahead: then nobody else is there to say them.
 */
function outcomeProblems(kamige, sealed) {
    const ahead = kamige.script === 'ahead';
    const { earlyEndings: early } = kamige;
    const used = new Set(list(kamige.chart.scenes).flatMap(scene => list(scene.checked)));
    const rolled = [
        ...list(sealed.finale).map(action => [`finale.${action.id}`, action, true]),
        ...list(sealed.locations).flatMap(place => list(place.affordances)).map(action => [`action.${action.id}`, action, used.has(action.id)]),
        ...list(kamige.testimonies).filter(hearing => hearing?.routes?.skill).map(hearing => [`testimony.${hearing.id}`, hearing.routes.skill, true]),
    ];
    return [
        ...rolled.filter(([, { results }, needed]) => (results === undefined ? ahead && needed : !sameKeys(results, RESULTS) || !RESULTS.every(key => isText(results[key], REVEAL_MAX))))
            .map(([where]) => `${where}:results`),
        ...(early === undefined ? (ahead ? ['early-endings:missing'] : []) : !sameKeys(early, EARLY_STOPS) ? ['early-endings:keys'] : EARLY_STOPS
            .filter(how => !isText(early[how].title, 60) || !list(early[how].lines).length || !early[how].lines.every(line => isText(line, 200))
                || (early[how].cause !== undefined && !isText(early[how].cause, 200)))
            .map(how => `early-endings.${how}:words`)),
    ];
}

function endingProblems(kamige, sealed, known) {
    return list(sealed.endings).flatMap(ending => {
        const named = leaves(ending.when).filter(leaf => typeof leaf.route === 'string');
        const owned = !kamige.routes || (named.length === 1 && endingRoute(ending) === named[0].route);
        return [
            ...(owned ? [] : ['not-one-route']),
            // The game names its early stops so, and shows such an ending as one.
            ...(String(ending.id).startsWith('early-') ? ['reserved-id'] : []),
            ...(list(ending.learned).every(id => list(sealed.facts).some(fact => fact.id === id)) ? [] : ['unknown-fact']),
            ...(ending.when === undefined ? [] : conditionProblems(ending.when, known)),
        ].map(error => `ending.${ending.id}:${error}`);
    });
}

// ---------------------------------------------------------------------------
// The comfort rule
// ---------------------------------------------------------------------------

const NO_GAINS = Object.freeze({ scenes: 0, points: 0, safety: 0 });
const least = (a, b) => ({ scenes: Math.min(a.scenes, b.scenes), points: Math.min(a.points, b.points), safety: Math.min(a.safety, b.safety) });

/** What one scene offers someone on this path; free time counts at its lowest value. */
function gainsIn(kamige, scene, npc, state) {
    const own = new Set(list(scene.decisions).map(decision => decision.id));
    // An answer that depends on this very scene can still come up in it.
    const onOffer = entry => applies(entry, state) || leaves(entry.when).some(leaf => own.has(String(leaf.chose).split(':')[0]));
    const shown = { ...scene, decisions: list(scene.decisions).map(decision => ({ ...decision, options: list(decision.options).filter(onOffer) })) };
    const offers = sceneOffers({ ...kamige, talks: { [scene.id]: list(kamige.talks?.[scene.id]).filter(onOffer) } }, shown);
    const best = offers.people.get(npc) ?? 0;
    if (!best) return NO_GAINS;
    const safety = list(kamige.meters).find(meter => meter.role === 'safety')?.id;
    return {
        scenes: 1,
        points: scene.kind === 'free-time' ? KAMIGE_TABLES.offers.freeTime.closeness : best,
        safety: offers.meters.get(`${npc}:${safety}`)?.up ?? 0,
    };
}

const plus = (a, b) => ({ scenes: a.scenes + b.scenes, points: a.points + b.points, safety: a.safety + b.safety });

/** What a stage asks in points: a single bond meter counts double, so it asks half. */
function pointsFor(kamige, stage) {
    const both = ['closeness', 'safety'].every(role => list(kamige.meters).some(meter => meter.role === role));
    return both ? stage.from : Math.ceil(stage.from / 2);
}

/** Room to reach the lock's stage, on the path that offers this person least. */
function comfortBeforeLock(kamige, route, gains) {
    const { spareScenes, points: margin } = KAMIGE_TABLES.comfort;
    const stage = stageOf(kamige.routes.lock.stage ?? KAMIGE_TABLES.routeLock.stage);
    return [
        ...(gains.scenes < RANK.get(stage.id) + spareScenes ? ['scenes'] : []),
        ...(gains.points < pointsFor(kamige, stage) * margin ? ['points'] : []),
    ].map(what => `route.${route.id}:comfort-before-lock:${what}`);
}

/** Room to reach the stage the route's good ending asks for, on the path that offers least. */
function comfortBeforeFinale(kamige, sealed, route, gains, whole) {
    const { spareScenes, points: margin } = KAMIGE_TABLES.comfort;
    const asked = list(sealed.endings).filter(entry => endingRoute(entry) === route.id && isGood(entry))
        .map(entry => askedStage(entry, route.npc)).filter(Boolean).sort((a, b) => RANK.get(a) - RANK.get(b))[0];
    if (!asked) return [];
    const [start, good] = [stageOf(kamige.routes.lock.stage ?? KAMIGE_TABLES.routeLock.stage), stageOf(asked)];
    const both = ['closeness', 'safety'].every(role => list(kamige.meters).some(meter => meter.role === role));
    const rungs = Math.max(0, RANK.get(good.id) - RANK.get(start.id));
    const points = Math.max(0, pointsFor(kamige, good) - pointsFor(kamige, start));
    return [
        ...(rungs && gains.scenes < rungs + spareScenes ? ['scenes'] : []),
        ...(gains.points < points * margin ? ['points'] : []),
        ...(both && good.safety && whole.safety < good.safety * margin ? ['safety'] : []),
    ].map(what => `route.${route.id}:comfort-before-finale:${what}`);
}

const firstHalf = (kamige, lengthId) => list(kamige.chart?.scenes).filter(isCommon)
    .slice(0, Math.floor(KAMIGE_TABLES.scenes[lengthId] * KAMIGE_TABLES.chapters / 2));

/** Nobody may reach the last stage before the story is half told, however well it goes. */
function earlyTopStage(kamige, lengthId, offersOf = scene => sceneOffers(kamige, scene)) {
    const early = firstHalf(kamige, lengthId);
    const top = KAMIGE_TABLES.stages.at(-1);
    const roles = Object.fromEntries(list(kamige.meters).filter(meter => meter.role).map(meter => [meter.role, meter.id]));
    const both = roles.closeness && roles.safety;
    return list(kamige.bonded).filter(npc => {
        const start = role => kamige.people?.[npc]?.start?.[roles[role]] ?? 0;
        const gained = role => early.reduce((sum, scene) => sum + (offersOf(scene).meters.get(`${npc}:${roles[role]}`)?.up ?? 0), start(role));
        const [closeness, safety] = ['closeness', 'safety'].map(role => Math.min(KAMIGE_TABLES.meters.range[1], roles[role] ? gained(role) : 0));
        const total = early.reduce((sum, scene) => sum + (offersOf(scene).people.get(npc) ?? 0), start('closeness') + start('safety'));
        return both ? closeness >= top.closeness && safety >= top.safety && total >= top.from : (closeness + safety) * 2 >= top.from;
    }).map(npc => `bonded.${npc}:top-stage-too-early`);
}

/**
 * The first person the story pays more than it may, and the scenes that do it; null when nobody is.
 * `fine` collects the scenes that keep within their limits, so asking again passes over them.
 */
export function crowdedPoints(kamige, lengthId, offersOf = scene => sceneOffers(kamige, scene), fine = new Set()) {
    for (const scene of list(kamige.chart?.scenes)) {
        if (fine.has(scene)) continue;
        const offers = offersOf(scene);
        for (const [key, { up }] of offers.meters) {
            const [npc, meter] = key.split(':');
            if (npc && up > KAMIGE_TABLES.meters.perPersonPerScene) return { npc, meter, scenes: [scene] };
        }
        for (const [npc, points] of offers.people) if (points > KAMIGE_TABLES.offers.story.total) return { npc, scenes: [scene] };
        fine.add(scene);
    }
    const [early] = earlyTopStage(kamige, lengthId, offersOf);
    return early ? { npc: early.split(/[.:]/)[1], scenes: firstHalf(kamige, lengthId) } : null;
}

// ---------------------------------------------------------------------------
// Playing the chart
// ---------------------------------------------------------------------------

/** All a stage is read from: the figures, and the word that follows them a rung a scene. */
const bondNames = (roles, npc) => [...roles.map(meter => `meter:${meter}:${npc}`), `word:${npc}`];

/** What a condition looks at, as names the search can keep or forget. */
function lookedAt(condition, roles) {
    return leaves(condition).flatMap(leaf => {
        if (typeof leaf.flag === 'string') return [`flag:${leaf.flag}`];
        if (typeof leaf.chose === 'string') return [`chose:${leaf.chose.split(':')[0]}`];
        if (typeof leaf.meter === 'string') return [`meter:${leaf.meter}:${leaf.npc ?? ''}`];
        if (leaf.stage === true) return bondNames(roles, leaf.npc);
        if (typeof leaf.scene === 'string') return [`scene:${leaf.scene}`];
        if (typeof leaf.item === 'string') return [`item:${leaf.item}`];
        if (typeof leaf.fact === 'string') return [`fact:${leaf.fact}`];
        if (typeof (leaf.testimony ?? leaf.deduction) === 'string') return [`solved:${leaf.testimony ?? leaf.deduction}`];
        return [];
    });
}

/** What the player must hold for a scene's hearing and question, as the names conditions use. */
function evidenceNames(kamige, scene, sealed) {
    const person = questionIn(kamige, scene)?.answer?.npc;
    const naming = person ? findable(kamige, scene, person, sealed).facts.map(id => `fact:${id}`) : [];
    const hearing = hearingIn(kamige, scene);
    // Any held clue can be the wrong evidence in a final hearing.
    const clues = hearing?.decisive && answersStand(kamige)
        ? [...list(sealed.facts).map(fact => `fact:${fact.id}`), ...[...offeredItems(kamige)].map(id => `item:${id}`)]
        : [];
    return [...naming, ...clues, ...[...list(hearing?.contradictions).map(entry => entry.evidence), questionIn(kamige, scene)?.answer]
        .flatMap(evidence => ['item', 'fact'].filter(kind => evidence?.[kind]).map(kind => `${kind}:${evidence[kind]}`))];
}

/** How a player can have found somebody by a scene: met on the way there for certain, or named by a fact. */
function findable(kamige, scene, npc, sealed) {
    const scenes = list(kamige.chart.scenes);
    const person = list(sealed.cast).find(entry => entry.id === npc);
    return {
        met: scenes.slice(0, scenes.indexOf(scene) + 1)
            .some(entry => (entry === scene || (!entry.when && (isCommon(entry) || entry.route === scene.route))) && list(entry.present).includes(npc)),
        facts: person ? list(sealed.facts).filter(fact => namesPerson(fact, person)).map(fact => fact.id) : [],
    };
}

function copyState(state) {
    const { kamige } = state;
    return {
        shown: state.shown,
        before: state.before,
        after: state.after,
        flags: { ...state.flags },
        revealedFacts: [...state.revealedFacts],
        sheet: { inventory: [...state.sheet.inventory] },
        kamige: {
            ...kamige,
            story: { ...kamige.story },
            chose: { ...kamige.chose },
            solved: { ...kamige.solved },
            past: [...kamige.past],
            bonds: Object.fromEntries(Object.entries(kamige.bonds).map(([npc, bond]) => [npc, { values: { ...bond.values }, stage: bond.stage, condition: null, known: { likes: [], dislikes: [] } }])),
        },
    };
}

const emptyBond = () => ({ values: {}, condition: null, known: { likes: [], dislikes: [] } });

function freshState(kamige, carried) {
    const bonds = Object.fromEntries(list(kamige.bonded).map(npc => {
        const values = { ...kamige.people?.[npc]?.start };
        return [npc, { ...emptyBond(), values, stage: bondStage(values, kamige.meters) }];
    }));
    return { shown: 0, before: NO_GAINS, after: NO_GAINS, flags: {}, revealedFacts: [], sheet: { inventory: [] }, kamige: { meters: kamige.meters, story: {}, bonds, chose: {}, solved: {}, past: [], route: null, carried } };
}

/** Closes a scene as the game does: each bond's word moves one rung at most. */
function closeScene(state, scene) {
    state.kamige.past.push(scene.id);
    state.kamige.moved = {};
    if (scene.kind === 'finale') return;
    for (const [npc, bond] of Object.entries(state.kamige.bonds)) bond.stage = stageStep(state.kamige, npc)?.to ?? bond.stage;
}

function applyEffects(state, effects, facts) {
    for (const effect of effects) {
        if (effect.type === 'fact.reveal') {
            facts?.add(effect.id);
            if (!state.revealedFacts.includes(effect.id)) state.revealedFacts.push(effect.id);
        } else if (effect.type === 'flag.set') state.flags[effect.id] = true;
        else if (effect.type === 'item.add') state.sheet.inventory.push({ key: effect.item.key });
        else applyKamigeEffect(state, effect);
    }
    return state;
}

/** Forgets everything no later condition looks at, so paths that cannot differ any more become one. */
function keepOnly(state, live) {
    const out = freshState(state.kamige, state.kamige.carried);
    out.shown = state.shown;
    out.before = state.before;
    out.after = state.after;
    out.kamige.route = state.kamige.route;
    const key = [state.shown];
    for (const name of live) {
        const [kind, id, npc] = name.split(':');
        let value;
        if (kind === 'flag') {
            value = state.flags[id] === true;
            if (value) out.flags[id] = true;
        } else if (kind === 'chose') {
            value = state.kamige.chose[id];
            if (value !== undefined) out.kamige.chose[id] = value;
        } else if (kind === 'meter') {
            value = (npc ? state.kamige.bonds[npc]?.values : state.kamige.story)?.[id] ?? 0;
            if (npc) (out.kamige.bonds[npc] ??= emptyBond()).values[id] = value;
            else out.kamige.story[id] = value;
        } else if (kind === 'word') {
            value = state.kamige.bonds[id]?.stage;
            if (value) (out.kamige.bonds[id] ??= emptyBond()).stage = value;
        } else if (kind === 'scene') {
            value = state.kamige.past.includes(id);
            if (value) out.kamige.past.push(id);
        } else if (kind === 'solved') {
            value = state.kamige.solved[id];
            if (value !== undefined) out.kamige.solved[id] = value;
        } else if (kind === 'item') {
            value = state.sheet.inventory.some(item => item.key === id);
            if (value) out.sheet.inventory.push({ key: id });
        } else {
            value = state.revealedFacts.includes(id);
            if (value) out.revealedFacts.push(id);
        }
        key.push(value ?? '');
    }
    return { key: key.join('|'), state: out };
}

function merged(states, live) {
    const out = new Map();
    for (const state of states) {
        const kept = keepOnly(state, live);
        const same = out.get(kept.key);
        // Of paths that are one from here on, the comfort rule keeps the poorest.
        if (same) {
            same.before = least(same.before, kept.state.before);
            same.after = least(same.after, kept.state.after);
        } else out.set(kept.key, kept.state);
        if (out.size > PATHS_MAX) throw new RangeError('paths');
    }
    return [...out.values()];
}

/** A line that asks about a decision of its own scene can only come after it. */
function linePass(line, decisions) {
    const asked = leaves(line.when).filter(leaf => typeof leaf.chose === 'string').map(leaf => leaf.chose.split(':')[0]);
    return Math.max(0, ...decisions.map((decision, index) => (asked.includes(decision.id) ? index + 1 : 0)));
}

const isSummary = effect => KAMIGE_TABLES.summaryEffects.includes(effect.type);

function canShow(state, evidence) {
    return state.sheet.inventory.some(item => item.key === evidence.item)
        || state.revealedFacts.includes(evidence.fact);
}

/** Presses all there is to press, and breaks what the evidence in hand can break. */
function argue(state, hearing, breaking) {
    const now = copyState(state);
    const shown = new Set(hearing.statements.filter(statement => !statement.later).map(statement => statement.id));
    const open = new Set(hearing.contradictions);
    for (let size = -1; size !== shown.size - open.size;) {
        size = shown.size - open.size;
        for (const { press } of hearing.statements.filter(statement => shown.has(statement.id))) {
            if (press.reveals) applyEffects(now, [{ type: 'fact.reveal', id: press.reveals }]);
            if (press.adds) shown.add(press.adds);
        }
        for (const entry of breaking ? [...open] : []) {
            if (!shown.has(entry.statement) || !canShow(now, entry.evidence)) continue;
            open.delete(entry);
            applyEffects(now, effectsOf(entry));
            if (entry.next !== 'solved') shown.add(entry.next);
        }
    }
    return { state: now, won: open.size === 0 };
}

/** Evidence can run out of patience between any two presses or contradictions. */
function lostHearings(hearing, state) {
    const losses = [];
    const search = (now, shown, pressed, open) => {
        const evidence = [
            ...now.revealedFacts.map(fact => ({ fact })),
            ...now.sheet.inventory.map(({ key: item }) => ({ item })),
        ];
        const wrong = hearing.statements.some(({ id }) => {
            if (!shown.has(id)) return false;
            const contradiction = hearing.contradictions.find(entry => entry.statement === id);
            if (!contradiction) return evidence.length > 0;
            if (!open.includes(contradiction)) return false;
            return evidence.some(clue => Object.entries(clue).some(([kind, value]) => contradiction.evidence[kind] !== value));
        });
        if (wrong) {
            const lost = copyState(now);
            lost.kamige.solved[hearing.id] = 'failed';
            losses.push({ state: lost, lost: true });
        }
        for (const { id, press } of hearing.statements) {
            if (!shown.has(id) || pressed.has(id) || (!press.reveals && !press.adds)) continue;
            const next = press.reveals ? applyEffects(copyState(now), [{ type: 'fact.reveal', id: press.reveals }]) : now;
            search(next, press.adds ? new Set([...shown, press.adds]) : shown, new Set([...pressed, id]), open);
        }
        if (open.length <= 1) return;
        for (const entry of open) {
            if (!shown.has(entry.statement) || !canShow(now, entry.evidence)) continue;
            const nextShown = entry.next === 'solved' ? shown : new Set([...shown, entry.next]);
            search(applyEffects(copyState(now), effectsOf(entry)), nextShown, pressed, open.filter(other => other !== entry));
        }
    };
    search(state, new Set(hearing.statements.filter(statement => !statement.later).map(statement => statement.id)), new Set(), hearing.contradictions);
    return losses;
}

/** Every way a scene's hearing can go, with the points it gives and what it leaves. */
function hearingEnds(hearing, state, { kamige }) {
    const [won, costly] = hearingWays(hearing).map(way => way.effects.filter(effect => !COSTS.has(effect.type)));
    const argued = argue(state, hearing, true);
    const end = (from, result, effects) => {
        const next = applyEffects(copyState(from), effects);
        if (result) next.kamige.solved[hearing.id] = result;
        return { state: next, effects };
    };
    return [
        ...(argued.won ? [{ ...end(argued.state, 'solved', list(hearing.rewards)), effects: won, shown: true }] : []),
        // Pressing hard only shows the weak statement, so without the evidence the costly way is the one left.
        ...[state, argue(state, hearing, false).state].map(from => end(from, 'forced', costly)),
        // Nobody left to hear: the scene goes on with what it cannot do without.
        end(state, null, list(hearing.rewards).filter(isSummary)),
        ...(hearing.decisive && answersStand(kamige) ? lostHearings(hearing, state) : []),
    ];
}

function questionEnds(question, state, { kamige, scene, sealed }) {
    const { npc } = question.answer;
    const found = npc ? findable(kamige, scene, npc, sealed) : null;
    const can = found ? found.met || found.facts.some(id => state.revealedFacts.includes(id)) : canShow(state, question.answer);
    const end = (result, effects) => {
        const all = [...effects, ...list(question.rewards)];
        const next = applyEffects(copyState(state), all);
        next.kamige.solved[question.id] = result;
        return { state: next, effects: all, shown: result === 'solved' };
    };
    return [...(can ? [end('solved', effectsOf(question))] : []), end('failed', [])];
}

/** The scene's hearing and question, each with the ways it can end from a state. */
const settlings = (kamige, scene, sealed) => [[hearingIn(kamige, scene), hearingEnds], [questionIn(kamige, scene), questionEnds]]
    .filter(([entry]) => entry).map(([entry, ends]) => ({ id: entry.id, ends: state => ends(entry, state, { kamige, scene, sealed }) }));

const asksSettled = (line, kamige, scene) => leaves(line.when).some(leaf => settlings(kamige, scene).some(({ id }) => id === (leaf.testimony ?? leaf.deduction)));

/** Every way through one scene. */
function playScene(kamige, sealed, scene, states, live, seen, left, finished) {
    const decisions = list(scene.decisions);
    const lines = list(kamige.talks?.[scene.id]);
    const place = list(sealed.locations).find(location => location.id === scene.place);
    let now = states;
    const step = branch => {
        now = merged(now.flatMap(branch), live);
        now.forEach(left);
    };
    const after = (state, effects) => applyEffects(copyState(state), effects, seen.facts);
    for (const id of list(scene.checked)) {
        const action = list(place?.affordances).find(entry => entry.id === id);
        for (const flag of [action?.flagOnSuccess, action?.flagOnFailure].filter(Boolean)) step(state => [state, after(state, [{ type: 'flag.set', id: flag }])]);
    }
    // The needed lines come first, then the decisions marked first, the hearing, the question and the other decisions.
    const settled = settlings(kamige, scene, sealed);
    const split = settled.length ? decisions.filter(decision => decision.first).length : 0;
    const steps = Array.from({ length: decisions.length + 1 }, (_, pass) => ({ pass, late: false }));
    if (settled.length) steps.splice(split + 1, 0, ...settled, { pass: split, late: true });
    const passOf = line => (asksSettled(line, kamige, scene) ? Math.max(split, linePass(line, decisions)) : linePass(line, decisions));
    for (const { pass, late, id, ends } of steps) {
        if (ends) {
            step(state => ends(state).flatMap(end => {
                if (end.shown) seen.solved.add(id);
                end.state.revealedFacts.forEach(fact => seen.facts.add(fact));
                if (!end.lost) return [end.state];
                finished(end.state);
                return [];
            }));
            continue;
        }
        for (const line of lines.filter(entry => passOf(entry) === pass && (!settled.length || pass !== split || asksSettled(entry, kamige, scene) === late))) {
            const required = list(scene.required).includes(line.id);
            // The scene closes with its last decision, so only a needed line can follow it.
            if (!required && pass === decisions.length && pass > split) continue;
            step(state => {
                if (!applies(line, state)) return [state];
                seen.lines.add(line.id);
                // A needed line may be cut short, and then hands over only what the story cannot do without.
                const heard = after(state, effectsOf(line));
                return required ? [heard, after(state, effectsOf(line).filter(isSummary)), ...(line.check ? [state] : [])] : [state, heard];
            });
        }
        const decision = decisions[pass];
        if (!decision || (settled.length && pass === split && !late)) continue;
        step(state => {
            const open = list(decision.options).filter(option => applies(option, state));
            if (!open.length) return [state];
            return open.map(option => {
                seen.options.add(`${decision.id}:${option.id}`);
                const next = after(state, effectsOf(option));
                next.kamige.chose[decision.id] = option.id;
                return next;
            });
        });
    }
    return now;
}

/** Plays up to an earned lock for one person's sake, to show the route really is followed. */
function leadsTo(kamige, sealed, route, carried) {
    const roles = new Set(kamige.meters.filter(meter => meter.role).map(meter => meter.id));
    const worth = (entry, jealous) => effectsOf(entry).reduce((sum, effect) => {
        if (effect.type !== 'meter.add' || !roles.has(effect.meter)) return sum;
        return sum + effect.amount * (effect.npc === route.npc ? 2 : -jealous);
    }, 0);
    const scenes = list(kamige.chart.scenes);
    const before = scenes.slice(0, scenes.findIndex(scene => scene.id === kamige.routes.lock.scene) + 1);
    return [1, 0, 3].some(jealous => {
        let state = freshState(kamige, carried);
        for (const scene of before) {
            if (!applies(scene, state)) continue;
            const decisions = list(scene.decisions);
            const lines = list(kamige.talks?.[scene.id]);
            for (let pass = 0; pass <= decisions.length; pass++) {
                for (const line of lines.filter(entry => linePass(entry, decisions) === pass && applies(entry, state))) {
                    if (list(scene.required).includes(line.id) || worth(line, jealous) > 0) applyEffects(state, effectsOf(line));
                }
                for (const { ends } of pass === 0 ? settlings(kamige, scene, sealed) : []) {
                    state = ends(state).reduce((a, b) => (worth(b, jealous) > worth(a, jealous) ? b : a)).state;
                }
                const open = list(decisions[pass]?.options).filter(option => applies(option, state));
                if (!open.length) continue;
                const best = open.reduce((a, b) => (worth(b, jealous) > worth(a, jealous) ? b : a));
                applyEffects(state, effectsOf(best));
                state.kamige.chose[decisions[pass].id] = best.id;
            }
            closeScene(state, scene);
        }
        return earnedRoute(kamige, state)?.id === route.id;
    });
}

/** What a condition asks of earlier tellings, as names. */
function remembered(condition) {
    return leaves(condition).flatMap(leaf => {
        if (leaf.telling === true) return ['telling'];
        if (typeof leaf.carried === 'string') return [`fact:${leaf.carried}`];
        const { ending, route, scene } = leaf.seen ?? {};
        if (typeof ending === 'string') return [`ending:${ending}`];
        if (typeof route === 'string') return [`route:${route}`];
        return typeof scene === 'string' ? [`scene:${scene}`] : [];
    });
}

/**
 * Lines that remember an earlier telling and change nothing any condition asks
 * about. They cannot open or close a way, so they call for no replays of their own.
 */
function recallLines(kamige, sealed) {
    const lines = Object.values(kamige.talks ?? {}).flatMap(list);
    const entries = [...list(kamige.chart.scenes).flatMap(scene => [scene, ...list(scene.decisions).flatMap(decision => list(decision.options))]), ...lines, ...list(kamige.routes?.routes), ...list(sealed.endings)];
    const asked = new Set([...entries.flatMap(entry => [...lookedAt(entry.when, []), ...remembered(entry.when)]), ...list(kamige.chart.scenes).flatMap(scene => evidenceNames(kamige, scene, sealed))]);
    const matters = effect => effect.type === 'meter.add'
        || (effect.type === 'fact.reveal' && asked.has(`fact:${effect.id}`))
        || (effect.type === 'flag.set' && asked.has(`flag:${effect.id}`))
        || (effect.type === 'item.add' && asked.has(`item:${effect.item.key}`));
    return new Set(lines.filter(line => remembered(line.when).length && !effectsOf(line).some(matters)));
}

/** Every condition that can matter while one route is played. */
function conditionsOn(kamige, sealed, route, recall) {
    const id = route?.id ?? null;
    // An earned lock weighs everybody's route, so all of them matter to it.
    const weighed = !route ? [] : kamige.routes.lock.mode === 'earned' ? kamige.routes.routes : [route];
    return [
        ...pathOf(kamige, id).flatMap(scene => [scene, ...list(kamige.talks?.[scene.id]).filter(line => !recall.has(line)), ...list(scene.decisions).flatMap(decision => list(decision.options))]),
        ...weighed.flatMap(entry => [entry, ...list(entry.opensAfter?.routes).map(name => ({ when: { seen: { route: name } } }))]),
        ...list(sealed.endings).filter(ending => endingRoute(ending) === id),
    ].map(entry => entry.when).filter(Boolean);
}

/** The earlier tellings as the game's conditions read them. */
function carriedFrom(names, telling) {
    const of = kind => names.filter(name => name.startsWith(`${kind}:`)).map(name => name.slice(kind.length + 1));
    return { telling, endings: of('ending'), routes: of('route'), scenes: of('scene'), facts: of('fact') };
}

/**
 * Plays one route in one telling, every way at once. `memory` names what a
 * later telling could ask about; `finished` and `stopped` say which of it this
 * telling can leave behind, played to the end or broken off by the standard ending.
 */
function playRoute(kamige, sealed, route, carried, memory, lengthId) {
    const scenes = list(kamige.chart.scenes);
    const lock = kamige.routes?.lock;
    const lockAt = lock ? scenes.findIndex(scene => scene.id === lock.scene) : -1;
    const earned = lock?.mode === 'earned';
    const led = Boolean(route) && route.npc !== SOLO;
    const roles = kamige.meters.filter(meter => meter.role).map(meter => meter.id);
    const id = route?.id ?? null;
    const endings = list(sealed.endings).filter(ending => endingRoute(ending) === id);
    const seen = { scenes: new Set(), options: new Set(), lines: new Set(), facts: new Set(), solved: new Set() };
    const reached = { open: !route, endings: new Set(), counts: {}, seen, problems: new Set(), finished: new Map(), stopped: new Map([['', []]]) };
    const kept = memory.filter(name => /^(fact|scene):/.test(name));
    const leave = (into, names) => into.set(names.join('|'), names);
    const learned = state => kept.filter(name => (name.startsWith('fact:') ? state.revealedFacts.includes(name.slice(5)) : state.kamige.past.includes(name.slice(6))));

    // Read from the end, so every scene knows what still matters from it on.
    const live = [];
    let names = new Set([...kept, ...endings.flatMap(ending => lookedAt(ending.when, roles))]);
    for (let index = scenes.length - 1; index >= 0; index--) {
        const scene = scenes[index];
        live[index + 1] = [...names].sort();
        if (!isCommon(scene) && scene.route !== id) continue;
        names = new Set(names);
        const add = condition => lookedAt(condition, roles).forEach(name => names.add(name));
        if (index === lockAt) {
            add(route.when);
            if (earned && led) bondNames(roles, route.npc).forEach(name => names.add(name));
        }
        add(scene.when);
        evidenceNames(kamige, scene, sealed).forEach(name => names.add(name));
        for (const line of list(kamige.talks?.[scene.id])) add(line.when);
        for (const option of list(scene.decisions).flatMap(decision => list(decision.options))) add(option.when);
    }
    live[0] = [...names].sort();

    let states = [freshState(kamige, carried)];
    let chapter = 0;
    for (const [index, scene] of scenes.entries()) {
        if (!states.length) break;
        if (!isCommon(scene) && scene.route !== id) continue;
        if (scene.act !== chapter) states.forEach(state => { state.shown = 0; });
        chapter = scene.act;
        const [shown, skipped] = [states.filter(state => applies(scene, state)), states.filter(state => !applies(scene, state))];
        if (index === lockAt && earned && led) {
            const poorest = states.map(state => state.before).reduce(least);
            comfortBeforeLock(kamige, route, poorest).forEach(problem => reached.problems.add(problem));
        }
        if (!shown.length) continue;
        seen.scenes.add(scene.id);
        if (earned && led && scene.kind !== 'finale' && index !== lockAt) {
            const part = index < lockAt ? 'before' : 'after';
            shown.forEach(state => { state[part] = plus(state[part], gainsIn(kamige, scene, route.npc, state)); });
        }
        // What this scene itself still asks about, and what it leaves behind.
        const within = [...new Set([...live[index], ...live[index + 1]])].sort();
        const finish = (state, ending) => {
            if (!ending) {
                reached.problems.add(`scene.${scene.id}:no-ending`);
                return;
            }
            reached.endings.add(ending.id);
            leave(reached.finished, [...learned(state), ...[`ending:${ending.id}`, `route:${id}`, ...list(ending.learned).map(fact => `fact:${fact}`)].filter(name => memory.includes(name))]);
        };
        // The player may break off after any line or answer, with what they know by then.
        const lostHearing = state => finish(state, chartEnding(sealed, state) ?? badEnding(sealed, id));
        let after = playScene(kamige, sealed, scene, shown, within, seen, state => leave(reached.stopped, learned(state)), lostHearing);
        after.forEach(state => {
            state.shown += 1;
            closeScene(state, scene);
            reached.counts[scene.act] = Math.max(reached.counts[scene.act] ?? 0, state.shown);
            leave(reached.stopped, learned(state));
        });
        if (reached.counts[scene.act] > KAMIGE_TABLES.scenes[lengthId]) reached.problems.add(`chapter.${scene.act}:too-many-scenes`);
        if (index === lockAt) {
            const stage = lock.stage ?? KAMIGE_TABLES.routeLock.stage;
            // The player's own route is for when nobody qualifies, as far as this path still knows their meters.
            const rivals = earned && !led ? kamige.routes.routes.filter(entry => entry.npc !== SOLO && bondNames(roles, entry.npc).every(name => within.includes(name))) : [];
            after = after.filter(state => routeOpen(route, state) && (!earned || !led || reaches(route.npc, stage, state))
                && !rivals.some(entry => routeOpen(entry, state) && reaches(entry.npc, stage, state)));
            reached.open = after.length > 0 && (!earned || leadsTo(kamige, sealed, route, carried));
            if (!reached.open) return reached;
            after.forEach(state => { state.kamige.route = id; });
        }
        if (scene.kind === 'finale') {
            // Running out of patience in a final hearing leads straight to the route's bad ending.
            const lost = !answersStand(kamige) && hearingIn(kamige, scene)?.decisive ? badEnding(sealed, id) : null;
            if (lost) reached.endings.add(lost.id);
            after.forEach(state => finish(state, chartEnding(sealed, state)));
            if (earned && led && after.length) {
                const whole = after.map(state => plus(state.before, state.after)).reduce(least);
                comfortBeforeFinale(kamige, sealed, route, after.map(state => state.after).reduce(least), whole).forEach(problem => reached.problems.add(problem));
            }
            after = [];
        }
        states = merged([...skipped, ...after], live[index + 1]);
    }
    if (states.length) reached.problems.add(`route.${id ?? COMMON}:dead-end`);
    return reached;
}

/** How many finished games these remembered endings and routes take: one for each ending, or one for a route alone. */
function tellingsBehind(sealed, names) {
    const byRoute = new Map(names.filter(name => name.startsWith('route:')).map(name => [name.slice(6), 0]));
    for (const ending of list(sealed.endings).filter(entry => names.includes(`ending:${entry.id}`))) {
        byRoute.set(endingRoute(ending), (byRoute.get(endingRoute(ending)) ?? 0) + 1);
    }
    return [...byRoute.values()].reduce((sum, count) => sum + Math.max(1, count), 0);
}

/** Whether earlier games can leave exactly these names, out of all the names asked about: an ending always finishes its route. */
function consistent(sealed, names, asked) {
    return list(sealed.endings).every(ending => {
        const route = `route:${endingRoute(ending)}`;
        return !names.includes(`ending:${ending.id}`) || !asked.includes(route) || names.includes(route);
    });
}

/** Every choice of some of these names, one at a time. */
function* mixes(names, from = 0, some = []) {
    yield some;
    for (let index = from; index < names.length; index++) yield* mixes(names, index + 1, [...some, names[index]]);
}

/** Judges only what a condition remembers: true, false, or null when the rest of it decides. */
function mayHold(condition, state) {
    if (Array.isArray(condition.all)) {
        const parts = condition.all.map(part => mayHold(part, state));
        return parts.includes(false) ? false : (parts.includes(null) ? null : true);
    }
    if (Array.isArray(condition.any)) {
        const parts = condition.any.map(part => mayHold(part, state));
        return parts.includes(true) ? true : (parts.includes(null) ? null : false);
    }
    if (condition.not) {
        const held = mayHold(condition.not, state);
        return held === null ? null : !held;
    }
    return remembered(condition).length ? evaluateCondition(condition, state) : null;
}

/**
 * Plays every telling a player can come to: from nothing seen, through each
 * set of routes, endings, scenes and facts that earlier tellings can leave.
 */
function playTellings(kamige, sealed, routes, lengthId, seen, take) {
    const recall = recallLines(kamige, sealed);
    const asked = new Map(routes.map(route => [route, new Set(conditionsOn(kamige, sealed, route, recall).flatMap(remembered))]));
    const memory = [...new Set([...asked.values()].flatMap(names => [...names]))].filter(name => name !== 'telling').sort();
    const counted = routes.flatMap(route => conditionsOn(kamige, sealed, route, recall)).flatMap(condition => leaves(condition)).filter(leaf => leaf.telling === true).map(leaf => leaf.value);
    // Past the last telling anybody asks about, one more is like the one before.
    const last = counted.length ? Math.max(1, ...counted) + 1 : 1;
    const played = new Map();
    const play = (route, history) => {
        const names = history.names.filter(name => asked.get(route).has(name));
        const telling = asked.get(route).has('telling') ? history.telling : 1;
        const key = [route?.id ?? COMMON, telling, ...names].join('|');
        if (!played.has(key)) {
            if (played.size >= REPLAYS_MAX) throw new RangeError('replays');
            played.set(key, playRoute(kamige, sealed, route, carriedFrom(names, telling), memory, lengthId));
        }
        return played.get(key);
    };
    const known = new Map();
    const start = { telling: 1, names: [], level: 1 };
    const follow = (queue, leftBy, finished) => {
        for (const history of queue) {
            for (const route of routes) {
                const reached = play(route, history);
                take(route, reached, history.level, finished);
                for (const left of leftBy(reached)) {
                    const next = { telling: Math.min(last, history.telling + 1), names: memory.filter(name => history.names.includes(name) || left.includes(name)), level: history.level + 1 };
                    const key = [next.telling, ...next.names].join('|');
                    if (known.has(key)) continue;
                    if (known.size >= HISTORIES_MAX) throw new RangeError('replays');
                    known.set(key, next);
                    queue.push(next);
                }
            }
        }
    };
    known.set('1', start);
    follow([start], reached => reached.finished.values(), true);
    const histories = [...known.values()];
    // A game broken off early may leave its facts too. Nothing counts as within reach through one, but none may strand the player.
    follow([...known.values()], reached => [...reached.finished.values(), ...reached.stopped.values()], false);

    // The lines that only remember are heard with everything carried, or with a mix an earlier telling can really leave.
    const unheard = () => [...recall].filter(line => !seen.lines.has(line.id));
    const hear = (route, names, telling) => playRoute(kamige, sealed, route, carriedFrom(names, telling), [], lengthId).seen.lines.forEach(id => seen.lines.add(id));
    const asks = [...new Set([...recall].flatMap(line => remembered(line.when)))].filter(name => name !== 'telling' && seen.carries(name));
    const counts = [...recall].flatMap(line => leaves(line.when)).filter(leaf => leaf.telling === true).flatMap(leaf => [leaf.value, leaf.value + 1]);
    for (const route of unheard().length ? routes : []) hear(route, asks, Math.max(2, tellingsBehind(sealed, asks) + 1, ...counts));

    const tried = new Set();
    for (const line of unheard()) {
        const scene = list(kamige.chart.scenes).find(entry => list(kamige.talks?.[entry.id]).includes(line));
        const own = [...new Set(remembered(line.when))].filter(name => name !== 'telling' && !memory.includes(name) && seen.carries(name));
        for (const history of histories) {
            for (const some of mixes(own)) {
                if (seen.lines.has(line.id)) break;
                const names = [...history.names, ...some];
                if (!consistent(sealed, names, [...memory, ...own])) continue;
                const least = Math.max(history.level, tellingsBehind(sealed, names) + 1, some.length ? 2 : 1);
                for (const telling of new Set([least, ...counts.filter(count => count > least)])) {
                    if (mayHold(line.when, freshState(kamige, carriedFrom(names, telling))) === false) continue;
                    for (const route of routes.filter(entry => isCommon(scene) || entry?.id === scene.route)) {
                        const key = [route?.id ?? COMMON, telling, ...names].join('|');
                        if (tried.has(key)) continue;
                        if (tried.size >= REPLAYS_MAX) throw new RangeError('replays');
                        tried.add(key);
                        hear(route, names, telling);
                    }
                }
            }
        }
    }
}

function pathProblems(kamige, sealed, lengthId) {
    const errors = new Set();
    const routes = kamige.routes ? list(kamige.routes.routes) : [null];
    const seen = { scenes: new Set(), options: new Set(), lines: new Set(), facts: new Set(), solved: new Set() };
    const found = new Map(routes.map(route => [route?.id ?? COMMON, { opensIn: null, endings: new Set(), counts: {} }]));
    // Whether some telling can leave this behind for the next.
    seen.carries = name => {
        const [kind, id] = [name.slice(0, name.indexOf(':')), name.slice(name.indexOf(':') + 1)];
        if (kind === 'fact' || kind === 'scene') return seen[`${kind}s`].has(id);
        return kind === 'route' ? Boolean(found.get(id)?.endings.size) : [...found.values()].some(entry => entry.endings.has(id));
    };
    playTellings(kamige, sealed, routes, lengthId, seen, (route, reached, telling, finished) => {
        reached.problems.forEach(problem => errors.add(problem));
        if (!finished) return;
        const own = found.get(route?.id ?? COMMON);
        if (reached.open) own.opensIn ??= telling;
        reached.endings.forEach(ending => own.endings.add(ending));
        for (const kind of Object.keys(reached.seen)) reached.seen[kind].forEach(name => seen[kind].add(name));
        for (const [act, count] of Object.entries(reached.counts)) own.counts[act] = Math.max(own.counts[act] ?? 0, count);
    });
    if (![...found.values()].some(entry => entry.opensIn === 1)) errors.add('routes:none-in-first-telling');
    for (const [id, entry] of found) {
        const path = pathOf(kamige, id === COMMON ? null : id);
        // A final hearing stands apart: at most one a route, as each has one finale.
        if (path.filter(scene => scene.testimony && scene.kind !== 'finale').length > KAMIGE_TABLES.testimonies.count[lengthId]) errors.add(`route.${id}:too-many-testimonies`);
        for (let act = 1; act <= KAMIGE_TABLES.chapters; act++) {
            if (path.filter(scene => scene.deduction && scene.act === act).length > KAMIGE_TABLES.deductions.perChapter) errors.add(`route.${id}:chapter-${act}:too-many-deductions`);
        }
        if (entry.opensIn === null) {
            errors.add(`route.${id}:never-opens`);
            continue;
        }
        const own = list(sealed.endings).filter(ending => entry.endings.has(ending.id));
        if (!own.some(isGood)) errors.add(`route.${id}:no-good-ending`);
        if (own.every(isGood)) errors.add(`route.${id}:only-good-endings`);
        for (let act = 1; act <= KAMIGE_TABLES.chapters; act++) {
            if ((entry.counts[act] ?? 0) < KAMIGE_TABLES.scenes[lengthId]) errors.add(`route.${id}:chapter-${act}:too-few-scenes`);
        }
    }
    for (const scene of list(kamige.chart.scenes)) {
        if (!seen.scenes.has(scene.id)) {
            errors.add(`scene.${scene.id}:unreachable`);
            continue;
        }
        for (const { id } of settlings(kamige, scene)) if (!seen.solved.has(id)) errors.add(`scene.${scene.id}:${scene.testimony === id ? 'testimony' : 'deduction'}.${id}:evidence-unreachable`);
        for (const line of list(kamige.talks?.[scene.id])) if (!seen.lines.has(line.id)) errors.add(`scene.${scene.id}:line.${line.id}:unreachable`);
        for (const decision of list(scene.decisions)) {
            for (const option of list(decision.options)) if (!seen.options.has(`${decision.id}:${option.id}`)) errors.add(`scene.${scene.id}:decision.${decision.id}.${option.id}:unreachable`);
        }
    }
    const reached = new Set([...found.values()].flatMap(entry => [...entry.endings]));
    for (const ending of list(sealed.endings)) if (!reached.has(ending.id)) errors.add(`ending.${ending.id}:unreachable`);
    return { errors: [...errors], routes: Object.fromEntries([...found].map(([id, entry]) => [id, { opensIn: entry.opensIn, endings: [...entry.endings].sort() }])) };
}

/**
 * Checks a kamige world. Every error names the part and the scene it is in.
 * @param {object} world a world with `sealed.kamige`
 * @param {{lengthId: string}} options
 * @returns {{ok: boolean, errors: string[], routes: Record<string, {opensIn: number|null, endings: string[]}>}}
 *   `routes` says in which telling each route first opens and which endings it reaches
 */
export function checkKamige(world, { lengthId } = {}) {
    const written = world?.sealed ?? {};
    const refuse = errors => ({ ok: false, errors: [...new Set(errors)], routes: {} });
    const story = written.kamige;
    if (story?.schema !== KAMIGE_SCHEMA || story.chart?.schema !== SCENES_SCHEMA || (story.routes && story.routes.schema !== ROUTES_SCHEMA)) return refuse(['kamige:schema']);
    const sealed = withApproaches(written);
    const { kamige } = sealed;
    if (!Object.hasOwn(KAMIGE_TABLES.scenes, lengthId)) return refuse(['kamige:length']);
    const scenes = list(kamige.chart.scenes);
    const every = scenes.flatMap(scene => list(scene.decisions).flatMap(decision => list(decision.options).map(option => ({ decision, option }))));
    const settled = [...list(kamige.testimonies), ...list(kamige.deductions)];
    const known = {
        people: new Set(list(sealed.cast).map(person => person.id)),
        bonded: new Set(list(kamige.bonded)),
        meters: new Map(list(kamige.meters).map(meter => [meter.id, meter])),
        facts: new Set(list(sealed.facts).map(fact => fact.id)),
        flags: new Set(list(sealed.flags).map(flag => flag.id)),
        items: offeredItems(kamige),
        options: new Set(every.map(({ decision, option }) => `${decision.id}:${option.id}`)),
        scenes: new Set(scenes.map(scene => scene.id)),
        routes: new Set(list(kamige.routes?.routes).map(route => route.id)),
        endings: new Set(list(sealed.endings).map(ending => ending.id)),
        testimonies: new Set(list(kamige.testimonies).map(entry => entry?.id)),
        deductions: new Set(list(kamige.deductions).map(entry => entry?.id)),
    };
    const shape = [
        ...notLists(kamige, ['testimonies', 'deductions']).map(error => `kamige:${error}`),
        ...(Object.hasOwn(kamige, 'lostHearing') && !answersStand(kamige) ? ['lost-hearing:unknown'] : []),
        ...(answersStand(kamige) && !scenes.some(scene => scene.kind === 'finale' && hearingIn(kamige, scene)?.decisive) ? ['lost-hearing:no-final-hearing'] : []),
        ...settled.filter(entry => !ID.test(String(entry?.id ?? ''))).map(entry => `testimony.${entry?.id}:id`),
        ...duplicates(settled.map(entry => entry?.id)).map(id => `testimony.${id}:repeated`),
        ...settled.filter(entry => scenes.filter(scene => scene.testimony === entry?.id || scene.deduction === entry?.id).length !== 1).map(entry => `testimony.${entry?.id}:needs-one-scene`),
        ...meterProblems(kamige),
        ...peopleProblems(kamige, known),
        ...approachProblems(story),
        ...chartProblems(kamige, lengthId, known),
        ...scenes.flatMap(scene => sceneProblems(kamige, sealed, scene, known)),
        ...routeProblems(kamige, sealed, lengthId, known),
        ...endingProblems(kamige, sealed, known),
        ...outcomeProblems(kamige, sealed),
        ...scriptProblems(sealed, when => conditionProblems(when, known)),
    ];
    // Too many routes is a sum gone wrong, not a broken part, so the comfort rule still has its say.
    const broken = shape.filter(error => error !== 'routes:too-many');
    if (broken.length) return refuse(shape);
    const sums = [...shape, ...earlyTopStage(kamige, lengthId)];
    try {
        const paths = pathProblems(kamige, sealed, lengthId);
        const errors = [...new Set([...sums, ...paths.errors])];
        return { ok: errors.length === 0, errors, routes: paths.routes };
    } catch (error) {
        if (error instanceof RangeError && ['paths', 'replays'].includes(error.message)) return refuse([...sums, `chart:too-many-${error.message}`]);
        throw error;
    }
}

// ---------------------------------------------------------------------------
// Stock pieces
// ---------------------------------------------------------------------------

const STOCK_METERS = Object.freeze([
    Object.freeze({ id: 'heart', name: 'Heart', icon: 'heart', role: 'closeness' }),
    Object.freeze({ id: 'trust', name: 'Trust', icon: 'shield', role: 'safety' }),
]);

/** The least a scene must offer someone for the comfort rule to hold over these scenes. */
function stockGain(scenes, free, needed) {
    const least = Math.ceil((needed * KAMIGE_TABLES.comfort.points - free) / Math.max(1, scenes));
    return Math.min(KAMIGE_TABLES.offers.story.total, Math.max(1, least));
}

/** What an answer is worth, on the story's own meters. Where only one follows people it takes everything a scene may give. */
function stockPoints(npc, gain, turn, meters) {
    const point = (meter, amount) => ({ type: 'meter.add', meter, npc, amount });
    const [closeness, safety] = ['closeness', 'safety'].map(role => meters.find(meter => meter.role === role)?.id);
    if (!closeness || !safety) return closeness || safety ? [point(closeness ?? safety, Math.min(2, gain))] : [];
    if (gain === 1) return [point(turn % 2 ? safety : closeness, 1)];
    return [point(closeness, gain - 1), point(safety, 1)];
}

/**
 * A plain story of the right size for a length: one route for each person and
 * one of the player's own. It stands in for the parts nobody has written.
 * Without a meter that follows people nobody can come close, so the player names the route aloud.
 * @param {{lengthId: string, people: {id: string, name: string}[], places: string[], meters?: object[]}} parts
 */
export function kamigeSkeleton({ lengthId, people, places, meters = STOCK_METERS }) {
    const closer = meters.some(meter => ['closeness', 'safety'].includes(meter.role));
    // A single bond meter counts double, so its stages ask for half the points.
    const both = ['closeness', 'safety'].every(role => meters.some(meter => meter.role === role));
    const asks = stage => (both ? stage.from : Math.ceil(stage.from / 2));
    const perChapter = KAMIGE_TABLES.scenes[lengthId];
    const free = KAMIGE_TABLES.freeTimePerChapter[lengthId];
    const scenes = [];
    const together = people.length > 2 ? Math.min(3, people.length) : people.length;
    const place = index => places[index % places.length];
    const isFree = position => Array.from({ length: free }, (_, index) => perChapter - 2 - index * 2).includes(position);
    // Nobody may reach the last stage before the story is half told, and on a single meter one point an hour gets there.
    // Two points stay free for what a person adds by hand.
    const half = Math.floor(perChapter * KAMIGE_TABLES.chapters / 2);
    const most = both ? Infinity : asks(KAMIGE_TABLES.stages.at(-1)) - 3;
    const given = new Map();
    const offer = (npc, gain, turn) => {
        const effects = stockPoints(npc, gain, turn, meters);
        if (scenes.length >= half) return effects;
        const total = (given.get(npc) ?? 0) + effects.reduce((sum, effect) => sum + effect.amount, 0);
        if (total > most) return [];
        given.set(npc, total);
        return effects;
    };
    const spend = (id, who) => ({
        id: `${id}-spend`,
        prompt: 'Who do you spend the time with?',
        options: [
            ...who.slice(0, KAMIGE_TABLES.decisions.maxOptions - 1).map(person => ({ id: person.id, label: `Spend it with ${person.name}`, effects: offer(person.id, 1, 0) })),
            { id: 'alone', label: 'Keep the time to yourself', effects: [] },
        ],
    });
    const lockFigure = asks(stageOf(KAMIGE_TABLES.routeLock.stage));
    const shared = [1, 2].flatMap(act => Array.from({ length: perChapter }, (_, index) => ({ act, position: index + 1 })));
    const stories = shared.filter(({ act, position }) => !isFree(position) && !(act === 2 && position === perChapter)).length;
    const gain = stockGain(Math.floor(stories * together / Math.max(1, people.length)), free * 2, lockFigure);
    let told = 0;
    for (const { act, position } of shared) {
        const id = `c${act}s${position}`;
        const base = { id, act, place: place(scenes.length), route: COMMON };
        if (act === 2 && position === perChapter) {
            scenes.push({ ...base, title: 'The Parting of the Ways', kind: 'route-lock', goal: 'Find out whose story this becomes.', present: [], decisions: !closer ? [] : [{
                ...spend(id, people),
                prompt: `Whoever is closest to you stays. ${ROUTE_WARNING}. Who do you ask?`,
            }] });
            continue;
        }
        const announces = act === 2 && position === perChapter - 1 ? { announces: true } : {};
        if (isFree(position)) {
            // Four answers at most: with five people, a different one stays away each time.
            const away = scenes.length % Math.max(1, people.length);
            const who = people.length < KAMIGE_TABLES.decisions.maxOptions ? people : [...people.slice(away), ...people.slice(0, away)];
            scenes.push({ ...base, ...announces, title: `Time to Spare ${act}.${position}`, kind: 'free-time', goal: 'Spend an hour as you please.', present: [], decisions: [spend(id, who)] });
            continue;
        }
        const who = Array.from({ length: together }, (_, index) => people[(told * together + index) % people.length]);
        told += 1;
        scenes.push({
            ...base, ...announces, title: `A Common Matter ${act}.${position}`, kind: 'story', goal: 'Learn what is wanted here, and by whom.', present: who.map(person => person.id),
            decisions: [{ id: `${id}-side`, prompt: 'Whose side do you take?', options: [
                ...who.map(person => ({ id: person.id, label: `Stand with ${person.name}`, effects: offer(person.id, gain, told) })),
                { id: 'nobody', label: 'Take nobody\'s side', effects: [] },
            ] }],
        });
    }
    const routes = [...people.map(person => ({ id: person.id, npc: person.id, name: person.name })), { id: 'own-way', npc: SOLO, name: null }];
    const goodStage = stageOf('close');
    const ownStories = perChapter - 1 - free;
    const later = stockGain(ownStories, free, asks(goodStage) - lockFigure);
    const endings = [];
    routes.forEach((route, turn) => {
        for (let position = 1; position <= perChapter; position++) {
            const id = `r${turn + 1}s${position}`;
            const base = { id, act: 3, place: place(turn + position), route: route.id, present: route.name ? [route.npc] : [] };
            const person = route.name ? [{ id: route.npc, name: route.name }] : [];
            if (position === perChapter) scenes.push({ ...base, title: 'How It Ends', kind: 'finale', goal: 'See it through to the end.', decisions: [] });
            else if (isFree(position)) {
                const options = person.length ? spend(id, person).options : [
                    { id: 'walk', label: 'Go for a long walk', effects: [] },
                    { id: 'rest', label: 'Stay in and rest', effects: [] },
                ];
                scenes.push({ ...base, title: `An Hour Together ${position}`, kind: 'free-time', goal: 'Spend an hour as you please.', decisions: [{ id: `${id}-spend`, prompt: 'How do you spend the time?', options }] });
            } else {
                scenes.push({ ...base, title: `What Matters Now ${position}`, kind: 'story', goal: 'Decide what matters most.', decisions: [{ id: `${id}-keep`, prompt: 'What do you do?', options: [
                    { id: 'stay', label: 'Stay and see it through', effects: route.name ? stockPoints(route.npc, later, position, meters) : [] },
                    { id: 'go', label: 'Leave it for another day', effects: [] },
                ] }] });
            }
        }
        const firstStory = scenes.find(scene => scene.route === route.id && scene.kind === 'story').decisions[0].id;
        const earned = route.name && closer ? { stage: true, npc: route.npc, op: '>=', value: goodStage.id } : { chose: `${firstStory}:stay` };
        endings.push(
            { id: `end-${route.id}-good`, class: 'victory', priority: 20, title: route.name ? `With ${route.name}`.slice(0, 60) : 'On Your Own Terms', when: { all: [{ route: route.id }, earned] }, epilogueFacts: ['It ends well, and you know why.'] },
            { id: `end-${route.id}-other`, class: 'defeat', priority: 10, title: route.name ? `Without ${route.name}`.slice(0, 60) : 'Where You Began', when: { route: route.id }, epilogueFacts: ['It ends, and something was left unsaid.'] },
        );
    });
    return {
        focus: 'romance',
        script: 'live',
        meters: meters.map(meter => ({ ...meter })),
        bonded: people.map(person => person.id),
        chart: { schema: SCENES_SCHEMA, scenes },
        talks: {},
        routes: { schema: ROUTES_SCHEMA, lock: closer ? { scene: `c2s${perChapter}`, mode: 'earned', stage: KAMIGE_TABLES.routeLock.stage } : { scene: `c2s${perChapter}`, mode: 'chosen', ask: {
            prompt: `${ROUTE_WARNING}. Who do you ask?`,
            options: routes.map(route => ({ route: route.id, label: route.name ? `Ask ${route.name} to stay` : 'Go your own way' })),
        } }, routes: routes.map(({ id, npc }) => ({ id, npc })) },
        endings,
    };
}

// What an action risks and wins when its words name only a skill. No stake here needs a person.
const ACTION_TERMS = Object.freeze({
    notice: ['time', 'info'],
    lore: ['time', 'info'],
    tinker: ['time', 'progress'],
    survival: ['resource', 'progress'],
    persuade: ['nerve', 'progress'],
    intimidate: ['nerve', 'info'],
    deceive: ['exposure', 'info'],
    stealth: ['exposure', 'position'],
    athletics: ['harm', 'progress'],
    melee: ['harm', 'progress'],
    ranged: ['harm', 'progress'],
    defence: ['harm', 'position'],
});

const namesSkill = action => action !== null && typeof action === 'object';

/** The places in a story's words whose action does not name the skill it rolls. */
export function actionsWithoutSkill(words) {
    const missing = (actions, where) => list(actions).flatMap((action, index) => (
        namesSkill(action) && Object.hasOwn(ACTION_TERMS, action.skill) ? [] : [`${where}.${index}:skill`]));
    return [
        ...list(words?.places?.places).flatMap((place, index) => missing(place?.actions, `places.${index}`)),
        ...missing(words?.finale?.actions, 'finale'),
    ];
}

function plainActions(words) {
    const plain = part => ({ ...part, actions: list(part?.actions).map(action => (namesSkill(action) ? action.text : action)) });
    return {
        ...words,
        ...(words?.places ? { places: { ...words.places, places: list(words.places.places).map(plain) } } : {}),
        ...(words?.finale ? { finale: plain(words.finale) } : {}),
    };
}

/**
 * Gives each action the skill its words name. The stock line it replaced had
 * its own skill, stakes, person and flag, and none of those fit the new words.
 */
function nameSkills(sealed, words) {
    const used = new Set();
    const terms = action => {
        const [stake, reward] = ACTION_TERMS[action.skill];
        return { skill: action.skill, stakes: action.stakes ?? [stake], reward: action.reward ?? [reward], ...(action.results ? { results: action.results } : {}) };
    };
    const rename = (id, skill) => {
        const base = `${id.slice(0, 12).replace(/-+$/, '')}-${skill}`;
        let next = base;
        for (let copy = 2; used.has(next); copy++) next = `${base}-${copy}`;
        used.add(next);
        return next;
    };
    sealed.locations.forEach((location, index) => {
        const given = list(words?.places?.places?.[index]?.actions);
        location.affordances = location.affordances.map((entry, at) => {
            if (!namesSkill(given[at])) {
                used.add(entry.id);
                return entry;
            }
            const own = { ...entry, ...terms(given[at]), id: rename(location.id, given[at].skill) };
            for (const key of ['npc', 'flagOnSuccess', 'flagOnFailure']) delete own[key];
            return own;
        });
    });
    sealed.finale = sealed.finale.map((entry, at) => {
        const action = words?.finale?.actions?.[at];
        return namesSkill(action) ? { ...entry, ...terms(action), reward: entry.reward, skills: [action.skill] } : entry;
    });
}

/**
 * Gives each written or followed person their own starting attitude. The stock
 * person they replaced may have been the villain, whom nobody can talk to.
 */
function nameAttitudes(sealed, words, written) {
    sealed.cast.forEach((person, index) => {
        const named = Boolean(words?.cast?.people?.[index]);
        if (named) delete person.recruitable;
        if (named || list(written?.bonded).includes(person.id)) person.disposition = written?.people?.[person.id]?.attitude ?? 'neutral';
    });
}

/**
 * Lays a written kamige over an authored world and checks the whole. The chart,
 * its routes, meters, lines and endings belong together: with no chart, the
 * stock ones stand in for all of them.
 * @param {object} input worldgenInput() fields, as authoredWorld takes them
 * @param {object} words the world's words; a part left out keeps its stock words
 * @param {object|null} written {focus, script, meters, bonded, people, systems, facts, flags, chart, talks, routes, endings}
 * @param {{lengthId: string, source?: string, madeBy?: object}} options
 * @returns {{ok: boolean, errors: string[], world: object|null, routes: object}}
 */
export function authoredKamige(input, words, written, { lengthId, source = 'bundled', madeBy = { kind: source }, workroom = false } = {}) {
    const refuse = errors => ({ ok: false, errors, world: null, routes: {} });
    if (!Object.hasOwn(KAMIGE_TABLES.scenes, lengthId)) return refuse(['kamige:length']);
    const unnamed = actionsWithoutSkill(words).filter(where => {
        const [part, place, at] = where.split(/[.:]/);
        return namesSkill(part === 'finale' ? words.finale.actions[place] : words.places.places[place].actions[at]);
    });
    if (unnamed.length) return refuse(unnamed);
    const built = authoredWorld(input, plainActions(words), { source, madeBy, kamige: true });
    if (!built.ok) return refuse(built.errors);
    const world = structuredClone(built.world);
    const { sealed } = world;
    if (workroom) sealed.storyGenders = workroomStoryGenders();
    nameSkills(sealed, words);
    nameAttitudes(sealed, words, written);
    const given = written ?? {};
    const own = sealed.cast.length;
    // A card may have a longer name than a story can show; its owner comes along under the start of it.
    const shortName = name => name.trim().slice(0, 60).replace(/[\uD800-\uDBFF]$/, '').trim();
    for (const person of list(given.cast)) {
        if (!isText(person?.id, 64) || !ID.test(person.id) || !isText(person.name, 100) || sealed.cast.some(entry => entry.id === person.id)) continue;
        sealed.cast.push({ id: person.id, name: shortName(person.name), role: person.role === 'starter' ? 'starter' : 'guest', disposition: 'neutral', health: 20, location: sealed.locations[0].id });
    }
    const gm = list(given.bonded).includes(GM_AVATAR_ID) && isText(given.gm?.id, 80) && isText(given.gm?.name, 100) ? { id: given.gm.id, name: shortName(given.gm.name) } : null;
    if (gm && !sealed.cast.some(person => person.id === GM_AVATAR_ID)) sealed.cast.push({ id: GM_AVATAR_ID, name: gm.name, role: 'Game Master', disposition: 'neutral', health: 20, location: sealed.locations[0].id });
    let story = given;
    if (!given.chart) {
        const named = id => sealed.cast.find(person => person.id === id);
        const people = (list(given.bonded).length ? given.bonded.map(named).filter(Boolean) : sealed.cast.slice(0, KAMIGE_TABLES.bonded.min)).map(({ id, name }) => ({ id, name }));
        story = { ...given, ...kamigeSkeleton({ lengthId, people, places: sealed.locations.map(location => location.id) }) };
    }
    const linked = new Map(houseFaces(world).filter(person => list(story.bonded).includes(person.id))
        .map(person => [person.id, houseBond(person.houseFace, { meters: list(story.meters), npcId: person.id })]));
    sealed.kamige = {
        schema: KAMIGE_SCHEMA,
        focus: given.focus ?? story.focus ?? 'both',
        script: story.script ?? 'live',
        meters: list(story.meters),
        bonded: list(story.bonded),
        people: linked.size
            ? { ...given.people, ...Object.fromEntries([...linked].map(([id, sheet]) => [id, sheet.person])) }
            : given.people ?? {},
        ...(gm ? { gm } : {}),
        systems: { fights: false, trading: false, calamities: false, levels: false, ...given.systems },
        chart: story.chart,
        talks: story.talks ?? {},
        ...(story.routes ? { routes: story.routes } : {}),
        ...(story.scripts ? { scripts: story.scripts } : {}),
        ...(story.testimonies ? { testimonies: story.testimonies } : {}),
        ...(Object.hasOwn(given, 'lostHearing') ? { lostHearing: given.lostHearing } : {}),
        ...(story.deductions ? { deductions: story.deductions } : {}),
        ...(story.earlyEndings ? { earlyEndings: story.earlyEndings } : {}),
    };
    if (linked.size && sealed.kamige.routes) {
        sealed.kamige.routes = {
            ...sealed.kamige.routes,
            routes: list(sealed.kamige.routes.routes).map(route => linked.has(route.npc)
                ? { ...route, when: linked.get(route.npc).route.when }
                : route),
        };
    }
    sealed.facts = [...list(sealed.facts), ...list(given.facts)];
    sealed.flags = [...list(sealed.flags), ...list(given.flags)];
    sealed.endings = list(story.endings);
    const base = checkWorld(world, { brought: sealed.cast.length - own });
    const errors = [...base.errors, ...base.dropped.map(id => `ending.${id}:dropped`)];
    const verdict = checkKamige(world, { lengthId });
    errors.push(...verdict.errors);
    if (errors.length) return refuse([...new Set(errors)]);
    return { ok: true, errors: [], world: deepFreeze(base.world), routes: verdict.routes };
}
