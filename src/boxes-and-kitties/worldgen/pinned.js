// Authored words checked one part at a time. Bundled scenarios and complete
// campaign builds lay every part through these (worldgen/authored.js); a
// partial build pins the parts it has into a worldgen run (worldgen/run.js),
// which writes only the rest. Both read the words the same way, so a part
// keeps its words whichever path the world takes.

import { cleanLine } from '../modules/json-reply.js';
import { worldBestiaryModule, worldEncountersModule } from '../modules/worldgen.js';
import { stockAllies, stockFacts } from './stock.js';

export const AUTHORED_FACTS = 9;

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
