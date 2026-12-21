// Authored words checked one part at a time. Bundled scenarios and complete
// campaign builds lay every part through these (worldgen/authored.js); a
// partial build pins the parts it has into a worldgen run (worldgen/run.js),
// which writes only the rest. Both read the words the same way, so a part
// keeps its words whichever path the world takes.

import { cleanLine } from '../modules/json-reply.js';
import { worldBestiaryModule, worldEncountersModule } from '../modules/worldgen.js';
import { TEXT_CAPS } from './checks.js';
import { stockAllies, stockFacts } from './stock.js';

export const AUTHORED_FACTS = 9;

// A campaign build may use the whole length a world allows: the truth up to
// the world's own cap, and each place's actions up to the length stock
// actions run to, so a kept world keeps them whole. Words a model is asked
// for, and bundled words, keep the shorter caps.
export const BUILD_PART_LIMITS = Object.freeze({
    core: Object.freeze({ digestMax: TEXT_CAPS.digest }),
    places: Object.freeze({ actionMax: 140 }),
});

export function checked(module, value, skeleton, errors, extra = {}) {
    const verdict = module.validate(value ?? {}, { skeleton, ...extra });
    if (!verdict.ok) {
        errors.push(...verdict.errors.map(error => `${module.part}.${error}`));
        return null;
    }
    return verdict.value;
}

/** Battle words as the numbered rows the worldgen line modules check. */
export function checkedRows(module, list, count, row, skeleton, errors) {
    if (!Array.isArray(list) || list.length !== count) {
        errors.push(`${module.part}:count`);
        return null;
    }
    return checked(module, new Map(list.map((entry, index) => [index + 1, row(entry, index)])), skeleton, errors);
}

export function foeLine(entry, index, errors) {
    const foes = Array.isArray(entry?.foes) ? entry.foes : [];
    if (foes.some(name => typeof name !== 'string' || name.includes(','))) errors.push(`encounters.${index}:foes`);
    return { title: entry?.title, prompt: entry?.prompt, foes: foes.join(', ') };
}

export function tagLine(tags) {
    return Array.isArray(tags) ? tags.filter(tag => typeof tag === 'string').join(', ') : '';
}

export function authoredFacts(ctx, cast, lines, errors) {
    const stock = stockFacts(ctx, cast);
    if (!Array.isArray(lines) || lines.length !== AUTHORED_FACTS) {
        errors.push('facts:count');
        return stock;
    }
    return stock.map((fact, index) => {
        const text = cleanLine(lines[index], 200);
        if (!text) errors.push(`facts.${index}:text`);
        return { ...fact, text: text || fact.text };
    });
}

/** One fact written for the player's own world: the line from its setting, which is all such a world keeps. */
export function isSettingFact(lines) {
    return Array.isArray(lines) && lines.length === 1;
}

/** The player's own world's one fact: the stock line from its setting, or the words written for it. */
export function settingFact(ctx, cast, lines, errors) {
    const [stock] = stockFacts(ctx, cast);
    if (!isSettingFact(lines)) return [stock];
    const text = cleanLine(lines[0], 200);
    if (!text) errors.push('facts.0:text');
    return [{ ...stock, text: text || stock.text }];
}

export function authoredAllies(ctx, ally, errors) {
    const [stock] = stockAllies(ctx);
    const about = cleanLine(ally?.about, 200);
    if (!about) errors.push('ally:about');
    return [{ ...stock, about: about || stock.about }];
}

/**
 * One worldgen part from authored words, checked by the part's own module
 * against the skeleton it will be laid over. Encounters and the bestiary are
 * read as the numbered rows their modules check.
 * @returns {{value: object|null, errors: string[]}}
 */
export function authoredPart(module, words, skeleton, extra = {}) {
    const errors = [];
    let value;
    if (module === worldEncountersModule) {
        value = checkedRows(module, words, skeleton.encounters.length, (entry, index) => foeLine(entry, index, errors), skeleton, errors);
    } else if (module === worldBestiaryModule) {
        value = checkedRows(module, words, skeleton.bestiary.length, entry => ({ look: entry?.look, weak: tagLine(entry?.weak), resist: tagLine(entry?.resist) }), skeleton, errors);
    } else {
        value = checked(module, words, skeleton, errors, extra);
    }
    return { value: errors.length ? null : value, errors };
}
