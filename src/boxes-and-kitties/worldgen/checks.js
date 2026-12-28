// Stage 4 of world generation (plan 6.5): code checks every world before it
// can be played. A world either passes as-is, passes after unreachable
// endings are dropped, or fails with a list of error codes.

import { promptLikeScore } from '../prompts/sanitise.js';
import { cardEffectErrors } from '../genres.js';
import { BANDS, CONSUMABLES, DISPOSITIONS, REWARDS, RISKS, SKILLS, STAKES } from '../rules/tables/v1.js';
import { WORLD_FLAGS_MAX } from '../rules/constants.js';
import { clone } from '../rules/canonical.js';
import { isMemberId, MAX_STARTERS } from '../rules/party.js';
import { ROLES } from '../rules/tables/battle-v1.js';
import { checkPuzzle } from '../rules/puzzles.js';
import { PUZZLES_MAX } from './puzzles.js';
import { isHouseGmIdentity } from '../content/gm-wardrobe.js';

export const CAST_MIN = 6;
const CAST_MAX = 8;
export const MIN_AFFORDANCES = 4;
export const LOOT_BONUS_MIN = 5;
export const LOOT_BONUS_MAX = 15;
export const FINALE_SIZE = 5;
export const TEXT_CAPS = Object.freeze({ name: 60, text: 200, long: 600, digest: 1200 });

const SLUG = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const FLAG = /^[a-z][a-z0-9_]{0,47}$/;
const WIN_CLASSES = new Set(['triumph', 'victory']);
const LOSS_CLASSES = new Set(['defeat']);
const ENDING_CLASSES = new Set(['triumph', 'victory', 'pyrrhic', 'defeat', 'broken', 'death']);
const FRAMES = new Set(['fight', 'showdown', 'chase']);
const TEMPLATES = new Set(['minion', 'skirmisher', 'elite']);
const STATS = new Set(['doom', 'health', 'resolve', 'supplies', 'scars', 'turn', 'act']);
const OPS = new Set(['>=', '<=', '==']);

const isText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const list = value => (Array.isArray(value) ? value : []);

function textOk(errors, where, value, max) {
    if (!isText(value, max)) errors.push(`${where}:text`);
    else if (promptLikeScore(value) >= 0.5) errors.push(`${where}:prompt_like`);
}

function unique(errors, where, ids) {
    const seen = new Set();
    for (const id of ids) {
        if (seen.has(id)) errors.push(`${where}:duplicate:${id}`);
        seen.add(id);
    }
    return seen;
}

function affordanceErrors(entry, where, castIds) {
    const errors = [];
    if (!SLUG.test(String(entry?.id ?? ''))) errors.push(`${where}:id`);
    if (!Object.hasOwn(SKILLS, entry?.skill)) errors.push(`${where}:skill`);
    if (!Object.hasOwn(BANDS, entry?.band)) errors.push(`${where}:band`);
    if (!RISKS.includes(entry?.risk)) errors.push(`${where}:risk`);
    const stakes = list(entry?.stakes);
    if (stakes.length < 1 || stakes.length > 2 || stakes.some(stake => !STAKES.includes(stake))) errors.push(`${where}:stakes`);
    const rewards = list(entry?.reward);
    if (rewards.length < 1 || rewards.length > 2 || rewards.some(reward => !REWARDS.includes(reward))) errors.push(`${where}:reward`);
    textOk(errors, where, entry?.text, 140);
    if (entry?.npc !== undefined && !castIds.has(entry.npc)) errors.push(`${where}:npc`);
    for (const key of ['flagOnSuccess', 'flagOnFailure']) {
        if (entry?.[key] !== undefined && !FLAG.test(String(entry[key]))) errors.push(`${where}:${key}`);
    }
    // An optional gate: the card is offered only while its condition holds.
    if (entry?.when !== undefined) errors.push(...conditionErrors(entry.when, where));
    return errors;
}

function graphConnected(ids, edges) {
    if (ids.length === 0) return false;
    const seen = new Set([ids[0]]);
    const queue = [ids[0]];
    while (queue.length) {
        const at = queue.shift();
        for (const next of edges.get(at) ?? []) {
            if (!seen.has(next) && ids.includes(next)) {
                seen.add(next);
                queue.push(next);
            }
        }
    }
    return ids.every(id => seen.has(id));
}

/** Every flag a world can actually set during play. */
export function settableFlags(sealed) {
    const flags = new Set();
    for (const location of list(sealed?.locations)) {
        for (const entry of list(location.affordances)) {
            if (entry.flagOnSuccess) flags.add(entry.flagOnSuccess);
            if (entry.flagOnFailure) flags.add(entry.flagOnFailure);
        }
    }
    for (const act of list(sealed?.acts)) {
        if (act.pushOn?.flagOnSuccess) flags.add(act.pushOn.flagOnSuccess);
    }
    for (const entry of list(sealed?.finale)) if (entry.flagOnSuccess) flags.add(entry.flagOnSuccess);
    for (const encounter of list(sealed?.encounters)) {
        for (const flag of [encounter.rewards?.flag, encounter.onYield, encounter.captureBranch]) if (flag) flags.add(flag);
    }
    if (sealed?.noFights) {
        for (const lead of list(sealed.puzzles)) {
            for (const effect of list(lead?.rewards)) if (effect?.type === 'flag.set' && effect.id) flags.add(effect.id);
        }
    }
    // A kamige also sets flags by its decisions, its written lines, its hearings and its questions.
    const decisions = list(sealed?.kamige?.chart?.scenes).flatMap(scene => list(scene.decisions));
    const said = [...decisions.flatMap(decision => list(decision.options)), ...Object.values(sealed?.kamige?.talks ?? {}).flatMap(list),
        ...list(sealed?.kamige?.deductions).flatMap(question => [question, { effects: question.rewards }]), ...list(sealed?.kamige?.testimonies).flatMap(hearing => [...list(hearing.contradictions), { effects: hearing.rewards }, hearing.routes?.costly])];
    for (const effect of said.flatMap(entry => list(entry?.effects))) if (effect?.type === 'flag.set' && effect.id) flags.add(effect.id);
    return flags;
}

function conditionFlags(condition, out = []) {
    if (!condition || typeof condition !== 'object') return out;
    if (typeof condition.flag === 'string') out.push(condition.flag);
    for (const key of ['all', 'any']) for (const part of list(condition[key])) conditionFlags(part, out);
    if (condition.not) conditionFlags(condition.not, out);
    return out;
}

function conditionErrors(condition, where) {
    if (!condition || typeof condition !== 'object' || Array.isArray(condition)) return [`${where}:when`];
    const errors = [];
    if (condition.flag !== undefined && !FLAG.test(String(condition.flag))) errors.push(`${where}:flag`);
    if (condition.stat !== undefined && (!STATS.has(condition.stat) || !OPS.has(condition.op) || !Number.isInteger(condition.value))) errors.push(`${where}:stat`);
    for (const key of ['all', 'any']) {
        if (condition[key] !== undefined) {
            if (!Array.isArray(condition[key]) || condition[key].length === 0) errors.push(`${where}:${key}`);
            for (const part of list(condition[key])) errors.push(...conditionErrors(part, where));
        }
    }
    if (condition.not !== undefined) errors.push(...conditionErrors(condition.not, where));
    return errors;
}

function lootErrors(item, where) {
    const errors = [];
    if (!SLUG.test(String(item?.id ?? ''))) errors.push(`${where}:id`);
    textOk(errors, where, item?.name, TEXT_CAPS.name);
    if (list(item?.tags).includes('consumable')) {
        if (!Object.hasOwn(CONSUMABLES, item.consumable)) errors.push(`${where}:consumable`);
        if (!Number.isInteger(item.uses) || item.uses < 1 || item.uses > 3) errors.push(`${where}:uses`);
    } else {
        const bonus = item?.bonus;
        if (!bonus || !Object.hasOwn(SKILLS, bonus.skill) || !Number.isInteger(bonus.value) || bonus.value < LOOT_BONUS_MIN || bonus.value > LOOT_BONUS_MAX) errors.push(`${where}:bonus`);
    }
    return errors;
}

/**
 * Stage 4 checks. Returns the world with unreachable endings dropped.
 * @param {object} world bk.world/1
 * @param {{minCast?: number, brought?: number}} [options] brought: how many of the cast the player brought along, who never count towards the most
 * @returns {{ok: boolean, errors: string[], dropped: string[], world: object}}
 */
export function checkWorld(world, { minCast = CAST_MIN, brought = 0 } = {}) {
    const errors = [];
    const out = clone(world ?? {});
    const sealed = out.sealed ?? {};
    if (out.schema !== 'bk.world/1') errors.push('schema');
    for (const key of ['title', 'pitch', 'setting', 'playerRole', 'objective']) textOk(errors, `public.${key}`, out.public?.[key], key === 'title' ? TEXT_CAPS.name : TEXT_CAPS.long);
    if (!isText(sealed.digest, TEXT_CAPS.digest)) errors.push('digest');

    const cast = list(sealed.cast);
    const castIds = unique(errors, 'cast', cast.map(entry => entry.id));
    unique(errors, 'cast.houseFace', cast.filter(entry => entry.houseFace !== undefined).map(entry => entry.houseFace));
    const locations = list(sealed.locations);
    const locationIds = unique(errors, 'locations', locations.map(entry => entry.id));

    if (cast.length < minCast || cast.length - brought > CAST_MAX) errors.push('cast:count');
    if (!cast.some(entry => entry.key === true)) errors.push('cast:key');
    for (const entry of cast) {
        const where = `cast.${entry.id}`;
        if (!SLUG.test(String(entry.id ?? ''))) errors.push(`${where}:id`);
        textOk(errors, where, entry.name, TEXT_CAPS.name);
        textOk(errors, `${where}.role`, entry.role, TEXT_CAPS.name);
        if (entry.secret !== undefined) textOk(errors, `${where}.secret`, entry.secret, TEXT_CAPS.text);
        if (!DISPOSITIONS.includes(entry.disposition)) errors.push(`${where}:disposition`);
        if (!Number.isInteger(entry.health) || entry.health < 4 || entry.health > 60) errors.push(`${where}:health`);
        if (!locationIds.has(entry.location)) errors.push(`${where}:home`);
        if (entry.starter !== undefined && typeof entry.starter !== 'boolean') errors.push(`${where}:starter`);
        if (entry.houseFace !== undefined && (typeof entry.houseFace !== 'string' || !isHouseGmIdentity(entry.houseFace))) errors.push(`${where}:houseFace`);
        if (entry.recruitable !== undefined) {
            const terms = entry.recruitable;
            if (!terms || typeof terms !== 'object' || Array.isArray(terms)) errors.push(`${where}:recruitable`);
            else {
                if (terms.role !== undefined && !Object.hasOwn(ROLES, terms.role)) errors.push(`${where}:recruit-role`);
                if (terms.when !== undefined) errors.push(...conditionErrors(terms.when, `${where}.recruit`));
            }
        }
    }
    if (cast.filter(entry => entry.starter === true).length > MAX_STARTERS) errors.push('cast:starters');

    if (locations.length < 4) errors.push('locations:count');
    const edges = new Map(locations.map(entry => [entry.id, new Set()]));
    const affordanceIds = [];
    for (const location of locations) {
        const where = `location.${location.id}`;
        if (!SLUG.test(String(location.id ?? ''))) errors.push(`${where}:id`);
        textOk(errors, where, location.name, TEXT_CAPS.name);
        for (const link of list(location.links)) {
            if (!locationIds.has(link)) errors.push(`${where}:exit:${link}`);
            else {
                edges.get(location.id).add(link);
                edges.get(link).add(location.id);
            }
        }
        if (location.worseExit !== undefined && !locationIds.has(location.worseExit)) errors.push(`${where}:worse_exit`);
        const valid = list(location.affordances).filter(entry => {
            const found = affordanceErrors(entry, `${where}.${entry?.id}`, castIds);
            errors.push(...found);
            return found.length === 0;
        });
        if (valid.length < MIN_AFFORDANCES) errors.push(`${where}:affordances`);
        affordanceIds.push(...list(location.affordances).map(entry => entry?.id));
    }
    unique(errors, 'affordances', affordanceIds);
    if (!graphConnected([...locationIds], edges)) errors.push('locations:disconnected');

    const acts = list(sealed.acts);
    if (acts.length !== 3) errors.push('acts:count');
    if (sealed.start !== undefined && (!locationIds.has(sealed.start) || !list(acts[0]?.locations).includes(sealed.start))) errors.push('start:not-in-act-1');
    const lootIds = [];
    acts.forEach((act, index) => {
        const where = `act.${index + 1}`;
        if (act.n !== index + 1) errors.push(`${where}:n`);
        textOk(errors, `${where}.title`, act.title, TEXT_CAPS.name);
        textOk(errors, `${where}.goal`, act.goal, TEXT_CAPS.text);
        const actLocations = list(act.locations);
        if (actLocations.length < 1 || actLocations.some(id => !locationIds.has(id))) errors.push(`${where}:locations`);
        else if (!graphConnected(actLocations, edges)) errors.push(`${where}:unreachable`);
        const pushOn = act.pushOn;
        if (!pushOn || affordanceErrors(pushOn, `${where}.push`, castIds).length || !list(pushOn.reward).includes('progress')) errors.push(`${where}:push_on`);
        if (act.arrival !== undefined) {
            if (index === 0 || !Array.isArray(act.arrival) || !act.arrival.length || act.arrival.length > 4) errors.push(`${where}:arrival`);
            for (const line of list(act.arrival)) textOk(errors, `${where}.arrival`, line, TEXT_CAPS.long);
        }
        for (const beat of list(act.beats)) textOk(errors, `${where}.beat`, beat, TEXT_CAPS.text);
        const loot = list(act.lootTable);
        if (loot.length < 3) errors.push(`${where}:loot`);
        for (const item of loot) errors.push(...lootErrors(item, `${where}.loot.${item?.id}`));
        lootIds.push(...loot.map(item => item?.id));
    });
    unique(errors, 'loot', lootIds);

    const flags = list(sealed.flags);
    const flagIds = unique(errors, 'flags', flags.map(entry => entry.id));
    if (flags.length < 1 || flags.length > WORLD_FLAGS_MAX) errors.push('flags:count');
    for (const entry of flags) {
        if (!FLAG.test(String(entry.id ?? ''))) errors.push(`flag.${entry.id}:id`);
        textOk(errors, `flag.${entry.id}`, entry.label, TEXT_CAPS.name);
    }
    const settable = settableFlags(sealed);
    for (const flag of settable) if (!flagIds.has(flag)) errors.push(`flags:undeclared:${flag}`);

    const calamities = list(sealed.calamities);
    unique(errors, 'calamities', calamities.map(entry => entry.id));
    if (calamities.length < 4) errors.push('calamities:count');
    for (const card of calamities) {
        const where = `calamity.${card.id}`;
        if (!STAKES.includes(card.stake)) errors.push(`${where}:stake`);
        if (typeof card.minor !== 'boolean') errors.push(`${where}:minor`);
        textOk(errors, where, card.title, TEXT_CAPS.name);
        textOk(errors, `${where}.depict`, card.mustDepict, TEXT_CAPS.text);
        const effects = list(card.effects);
        if (effects.length < 1 || effects.length > 3) errors.push(`${where}:effects`);
        for (const effect of effects) if (cardEffectErrors(effect).length) errors.push(`${where}:effect`);
    }

    const finale = list(sealed.finale);
    if (finale.length !== FINALE_SIZE) errors.push('finale:count');
    unique(errors, 'finale', finale.map(entry => entry.id));
    for (const entry of finale) {
        const where = `finale.${entry.id}`;
        if (!Object.hasOwn(SKILLS, entry.skill) || list(entry.skills).some(skill => !Object.hasOwn(SKILLS, skill))) errors.push(`${where}:skill`);
        if (!list(entry.reward).includes('progress')) errors.push(`${where}:reward`);
        textOk(errors, where, entry.text, 140);
    }

    const facts = list(sealed.facts);
    unique(errors, 'facts', facts.map(entry => entry.id));
    for (const fact of facts) textOk(errors, `fact.${fact.id}`, fact.text, TEXT_CAPS.text);
    const factIds = new Set(facts.map(entry => entry.id));

    const encounters = list(sealed.encounters);
    unique(errors, 'encounters', encounters.map(entry => entry.id));
    for (const encounter of encounters) {
        const where = `encounter.${encounter.id}`;
        if (!FRAMES.has(encounter.frame)) errors.push(`${where}:frame`);
        if (!Number.isInteger(encounter.act) || encounter.act < 1 || encounter.act > 3) errors.push(`${where}:act`);
        if (!locationIds.has(encounter.location)) errors.push(`${where}:location`);
        textOk(errors, where, encounter.title, TEXT_CAPS.name);
        const enemies = list(encounter.enemies);
        if (enemies.length < 1 || enemies.some(enemy => !TEMPLATES.has(enemy.template) || !isText(enemy.name, TEXT_CAPS.name))) errors.push(`${where}:enemies`);
        if (encounter.rewards?.fact && !factIds.has(encounter.rewards.fact)) errors.push(`${where}:fact`);
        if (encounter.rewards?.ally !== undefined && !list(sealed.allies).some(ally => ally.id === encounter.rewards.ally) && !castIds.has(encounter.rewards.ally)) errors.push(`${where}:ally`);
        if (encounter.rewards?.loot) errors.push(...lootErrors(encounter.rewards.loot, `${where}.loot`));
        for (const entry of list(encounter.arena?.affordances)) {
            if (!Object.hasOwn(SKILLS, entry.skill) || !Object.hasOwn(BANDS, entry.band)) errors.push(`${where}.arena:${entry.id}`);
        }
    }

    const bestiary = list(sealed.bestiary);
    unique(errors, 'bestiary', bestiary.map(entry => entry.id));
    for (const entry of bestiary) {
        const where = `bestiary.${entry.id}`;
        if (!TEMPLATES.has(entry.template)) errors.push(`${where}:template`);
        textOk(errors, where, entry.name, TEXT_CAPS.name);
        if (!isText(entry.look, TEXT_CAPS.text)) errors.push(`${where}:look`);
        for (const key of ['weak', 'resist']) {
            const tags = entry[key];
            if (!Array.isArray(tags) || tags.length > 2 || tags.some(tag => !isText(tag, 24))) errors.push(`${where}:${key}`);
        }
    }

    for (const ally of list(sealed.allies)) {
        textOk(errors, `ally.${ally.id}`, ally.name, TEXT_CAPS.name);
        if (!isMemberId(ally.id)) errors.push(`ally.${ally.id}:id`);
        if (!Number.isInteger(ally.joinsAct) || ally.joinsAct < 1 || ally.joinsAct > 3) errors.push(`ally.${ally.id}:joins`);
    }

    if (sealed.puzzles !== undefined) {
        // Optional leads: each one is checked against this world, with hint words repaired.
        if (!Array.isArray(sealed.puzzles) || sealed.puzzles.length > PUZZLES_MAX) errors.push('puzzles:count');
        else {
            unique(errors, 'puzzles', sealed.puzzles.map(entry => entry?.id));
            sealed.puzzles = sealed.puzzles.map(entry => {
                const verdict = checkPuzzle(entry, out);
                errors.push(...verdict.errors.map(error => `puzzle.${entry?.id}:${error}`));
                return verdict.puzzle ?? entry;
            });
        }
    }

    const dropped = [];
    const endings = list(sealed.endings).filter(ending => {
        const where = `ending.${ending.id}`;
        const found = [];
        if (!SLUG.test(String(ending.id ?? ''))) found.push(`${where}:id`);
        if (!ENDING_CLASSES.has(ending.class)) found.push(`${where}:class`);
        if (!isText(ending.title, TEXT_CAPS.name)) found.push(`${where}:title`);
        // A kamige without routes keeps a fallback. Doors at Six also supplies
        // an unconditional landing for a partial result or a called-off evening.
        const needsCondition = sealed.noFights ? !['pyrrhic', 'defeat'].includes(ending.class) : !sealed.kamige || sealed.kamige.routes;
        if (ending.when !== undefined || needsCondition) found.push(...conditionErrors(ending.when, where));
        if (found.length) {
            errors.push(...found);
            return false;
        }
        const needed = conditionFlags(ending.when, []).filter(flag => {
            // A flag inside not{} is reachable when it simply stays unset.
            return !settable.has(flag);
        });
        const positive = conditionFlags({ all: list(ending.when?.all).concat(ending.when?.flag ? [{ flag: ending.when.flag }] : []) }, []);
        if (needed.some(flag => positive.includes(flag))) {
            dropped.push(ending.id);
            return false;
        }
        return true;
    });
    unique(errors, 'endings', endings.map(entry => entry.id));
    if (!endings.some(entry => WIN_CLASSES.has(entry.class))) errors.push('endings:win');
    if (!endings.some(entry => LOSS_CLASSES.has(entry.class))) errors.push('endings:loss');
    sealed.endings = endings;
    out.sealed = sealed;

    return { ok: errors.length === 0, errors: [...new Set(errors)], dropped, world: out };
}
