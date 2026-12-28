// Worldgen: Architect calls that write the words of a world. Code builds the
// skeleton (locations, links, skills, bands, stakes, flags, effects); each
// module only names and describes what the skeleton already holds, so a reply
// can never change a mechanic. A failed part falls back to the stock words.

import { compilePrompt } from '../prompts/compiler.js';
import { findBannedNameHits } from '../prompts/banned-names.js';
import { rulesPromptTerms } from '../prompts/rules-core.js';
import { DOMAINS } from '../rules/powers.js';
import { SKILLS } from '../rules/tables/v1.js';
import { cleanLine, cleanLines, firstObject } from './json-reply.js';
import { StepParseError } from './narrative.js';

const STOCK = Object.freeze({ stock: true });

function promptWorld(ctx) {
    return {
        public: ctx.skeleton.public,
        cast: ctx.skeleton.cast.map(person => ({ name: person.name, role: person.role })),
        places: ctx.skeleton.locations.map(place => place.name),
    };
}

function buildMessages(ctx, task) {
    return compilePrompt({
        moduleId: 'worldgen',
        campaign: { frozen: rulesPromptTerms() },
        world: promptWorld(ctx),
        evidence: ctx.evidence ?? null,
        prose: ctx.prose ?? null,
        allowNames: ctx.allowNames ?? [],
        limits: ctx.limits ?? null,
        task: [
            `You are building a ${ctx.skeleton.genreLabel} adventure. ${ctx.skeleton.tone}`,
            task,
            'Reply with one JSON object and nothing else. Keep every value short and concrete.',
        ].join('\n'),
        prefill: '{',
        budget: ctx.budget,
    });
}

function part(id, { maxTokens = 400, task, check, repair }) {
    return Object.freeze({
        id: `worldgen-${id}`,
        part: id,
        sourceTemplateId: `bk-worldgen-${id}`,
        sourceTemplateVersion: 1,
        role: 'architect',
        maxTokens,
        buildMessages(ctx) {
            return buildMessages(ctx, task(ctx));
        },
        parse(text) {
            return firstObject(text);
        },
        validate(parsed, ctx) {
            const errors = [];
            const value = check(parsed, ctx, errors);
            return errors.length || !value ? { ok: false, errors: errors.length ? errors : ['invalid'] } : { ok: true, value };
        },
        repairHint(errors) {
            return [
                'Reply again with one JSON object only, starting with "{" and ending with "}".',
                repair,
                errors.length ? `Problems: ${errors.slice(0, 6).join(', ')}.` : '',
            ].filter(Boolean).join('\n');
        },
        fallback() {
            return STOCK;
        },
        toDiff(value) {
            return value;
        },
    });
}

export const worldCoreModule = part('core', {
    task: ctx => [
        'Write the world core: a digest of the hidden truth, six place names and three acts.',
        `The six places, in order, are: ${ctx.skeleton.locations.map((place, index) => `${index + 1}. ${place.name} (${place.tags.join(', ')})`).join('; ')}.`,
        'Keys: "digest" (two or three sentences, under 600 characters, the truth behind the threat),',
        '"places" (exactly six place names, each under 48 characters, same order),',
        '"acts" (exactly three objects { "title", "goal", "beats": [three short lines] }; act 1 arrives, act 2 digs deeper, act 3 confronts the threat).',
    ].join('\n'),
    repair: 'Give exactly six places and exactly three acts, each with exactly three beats.',
    check(parsed, ctx, errors) {
        // A campaign build's truth may run longer (worldgen/authored.js passes digestMax).
        const digest = cleanLine(parsed.digest, Number.isInteger(ctx.digestMax) ? ctx.digestMax : 600);
        if (!digest) errors.push('digest');
        const places = cleanLines(parsed.places, ctx.skeleton.locations.length, 48, errors, 'places');
        if (places && new Set(places.map(name => name.toLowerCase())).size !== places.length) errors.push('places:duplicate');
        if (places) {
            places.forEach((place, index) => {
                const hits = findBannedNameHits(place, { prose: ctx.prose, allowNames: ctx.allowNames, globalAllowNames: ctx.globalAllowNames ?? ctx.prose?.globalAllowNames ?? [], mode: 'entity' });
                if (hits.length) errors.push(`place.${index + 1}:banned-name(${hits.map(h => h.name).join('/')})`);
            });
        }
        if (!Array.isArray(parsed.acts) || parsed.acts.length !== 3) {
            errors.push('acts:count');
            return null;
        }
        const acts = parsed.acts.map((act, index) => {
            const title = cleanLine(act?.title, 60);
            const goal = cleanLine(act?.goal, 200);
            if (!title || !goal) errors.push(`act.${index + 1}:text`);
            const beats = cleanLines(act?.beats, 3, 160, errors, `act.${index + 1}:beats`);
            return { title, goal, beats };
        });
        return errors.length ? null : { digest, places, acts };
    },
});

export const worldCastModule = part('cast', {
    task: ctx => [
        'Name and describe the six people of this world. Their parts in the story are fixed:',
        ...ctx.skeleton.cast.map((person, index) => `${index + 1}. ${person.slot} (${person.role}), found at ${ctx.skeleton.locations.find(place => place.id === person.location)?.name ?? 'somewhere nearby'}`),
        'Keys: "people" (exactly six objects { "name", "role", "secret" } in the same order; name under 48 characters, role a few words, secret one sentence under 200 characters).',
    ].join('\n'),
    repair: 'Give exactly six people, each with a name, a role and a one-sentence secret.',
    check(parsed, ctx, errors) {
        const count = ctx.skeleton.cast.length;
        if (!Array.isArray(parsed.people) || parsed.people.length !== count) {
            errors.push('people:count');
            return null;
        }
        const people = parsed.people.map((person, index) => {
            const entry = { name: cleanLine(person?.name, 48), role: cleanLine(person?.role, 60), secret: cleanLine(person?.secret, 200) };
            if (!entry.name || !entry.role || !entry.secret) errors.push(`person.${index + 1}:text`);
            if (entry.name) {
                const hits = findBannedNameHits(ctx.nameForCheck?.(entry.name) ?? entry.name, { prose: ctx.prose, allowNames: ctx.allowNames, globalAllowNames: ctx.globalAllowNames ?? ctx.prose?.globalAllowNames ?? [], mode: 'entity' });
                if (hits.length) errors.push(`person.${index + 1}:banned-name(${hits.map(h => h.name).join('/')})`);
            }
            return entry;
        });
        // A kept world may give two people one name, as its stock words did (worldgen/authored.js keptWorld).
        if (!ctx.allowDuplicates && new Set(people.map(person => person.name.toLowerCase())).size !== people.length) errors.push('people:duplicate');
        return errors.length ? null : { people };
    },
});

export const worldPlacesModule = part('places', {
    maxTokens: 700,
    task: ctx => [
        'Write what the player can try at each place. Every line is one action under 120 characters, in the imperative, matching its skill.',
        ...ctx.skeleton.locations.map((place, index) => `${index + 1}. ${place.name}: ${place.affordances.map(entry => `[${entry.skill}${entry.npc ? ` with ${ctx.skeleton.cast.find(person => person.id === entry.npc)?.name ?? 'someone'}` : ''}] ${entry.text}`).join(' | ')}`),
        'Keys: "places" (exactly six objects { "actions": [one line per bracketed action, same order] }).',
    ].join('\n'),
    repair: 'Give exactly six places with the same number of actions as listed, in the same order.',
    check(parsed, ctx, errors) {
        const locations = ctx.skeleton.locations;
        if (!Array.isArray(parsed.places) || parsed.places.length !== locations.length) {
            errors.push('places:count');
            return null;
        }
        // A campaign build's actions may run to the stock length (worldgen/pinned.js passes actionMax).
        const max = Number.isInteger(ctx.actionMax) ? ctx.actionMax : 120;
        const places = parsed.places.map((place, index) => cleanLines(place?.actions, locations[index].affordances.length, max, errors, `place.${index + 1}`));
        return errors.length ? null : { places };
    },
});

export const worldLootModule = part('loot', {
    task: ctx => [
        'Name the things the player can find. Keep each name under 40 characters and fit its use.',
        ...ctx.skeleton.loot.map((item, index) => `${index + 1}. ${item.consumable ? `consumable (${item.consumable})` : `tool for ${item.bonus.skill}`}: ${item.name}`),
        `Keys: "items" (exactly ${ctx.skeleton.loot.length} names, same order).`,
    ].join('\n'),
    repair: 'Give one name per listed item, in the same order.',
    check(parsed, ctx, errors) {
        const items = cleanLines(parsed.items, ctx.skeleton.loot.length, 40, errors, 'items');
        return items ? { items } : null;
    },
});

export const worldCalamitiesModule = part('calamities', {
    task: ctx => [
        'Bind each complication card to this world: a title and what the narration must show when it strikes. The effects are fixed.',
        ...ctx.skeleton.calamities.map((card, index) => `${index + 1}. ${card.minor ? 'minor' : 'major'} ${card.stake}: ${card.title}. ${card.mustDepict}`),
        `Keys: "cards" (exactly ${ctx.skeleton.calamities.length} objects { "title" under 60 characters, "mustDepict" one sentence under 200 characters }, same order).`,
    ].join('\n'),
    repair: 'Give one title and one mustDepict sentence per card, in the same order.',
    check(parsed, ctx, errors) {
        const count = ctx.skeleton.calamities.length;
        if (!Array.isArray(parsed.cards) || parsed.cards.length !== count) {
            errors.push('cards:count');
            return null;
        }
        const cards = parsed.cards.map((card, index) => {
            const entry = { title: cleanLine(card?.title, 60), mustDepict: cleanLine(card?.mustDepict, 200) };
            if (!entry.title || !entry.mustDepict) errors.push(`card.${index + 1}:text`);
            return entry;
        });
        return errors.length ? null : { cards };
    },
});

export const worldFinaleModule = part('finale', {
    task: ctx => [
        'Write the five ways the player can face the threat in the last scene. Each is one action under 140 characters matching its skills.',
        ...ctx.skeleton.finale.map((entry, index) => `${index + 1}. [${entry.skills.join(' or ')}] ${entry.text}`),
        'Keys: "actions" (exactly five lines, same order).',
    ].join('\n'),
    repair: 'Give exactly five action lines, in the same order.',
    check(parsed, ctx, errors) {
        const actions = cleanLines(parsed.actions, ctx.skeleton.finale.length, 140, errors, 'actions');
        return actions ? { actions } : null;
    },
});

export const worldEndingsModule = part('endings', {
    task: ctx => [
        'Write how each ending reads. Its trigger is fixed.',
        ...ctx.skeleton.endings.map((ending, index) => `${index + 1}. ${ending.class}: ${ending.title}`),
        `Keys: "endings" (exactly ${ctx.skeleton.endings.length} objects { "title" under 60 characters, "epilogue" one or two sentences under 200 characters }, same order).`,
    ].join('\n'),
    repair: 'Give one title and one epilogue per ending, in the same order.',
    check(parsed, ctx, errors) {
        const count = ctx.skeleton.endings.length;
        if (!Array.isArray(parsed.endings) || parsed.endings.length !== count) {
            errors.push('endings:count');
            return null;
        }
        const endings = parsed.endings.map((ending, index) => {
            const entry = { title: cleanLine(ending?.title, 60), epilogue: cleanLine(ending?.epilogue, 200) };
            if (!entry.title || !entry.epilogue) errors.push(`ending.${index + 1}:text`);
            return entry;
        });
        return errors.length ? null : { endings };
    },
});

// ---------------------------------------------------------------- compact lines

const KEY_ALIASES = Object.freeze({
    title: 'title', name: 'title', called: 'title',
    prompt: 'prompt', hook: 'prompt', text: 'prompt', scene: 'prompt',
    foes: 'foes', foe: 'foes', enemies: 'foes', enemy: 'foes',
    look: 'look', looks: 'look', appearance: 'look', description: 'look',
    weak: 'weak', weakness: 'weak', weaknesses: 'weak', 'weak to': 'weak',
    resist: 'resist', resists: 'resist', resistance: 'resist', resistant: 'resist',
});

/**
 * Reads the compact line format (plan 6.10): `1 | key=value | key=value`.
 * Stray markdown and spaces are tolerated, keys go through the alias table and
 * a line that is not one is dropped without losing the others.
 * @returns {Map<number, object>} named fields by 1-based index
 */
export function readCompactLines(text) {
    const rows = new Map();
    for (const raw of String(text ?? '').split(/\r?\n/)) {
        const line = raw.replace(/[`*_]+/g, '').replace(/^\s*[-•>]\s*/, '').trim();
        const match = /^(\d{1,2})\s*[.):]?\s*\|(.*)$/.exec(line);
        if (!match) continue;
        const index = Number(match[1]);
        if (rows.has(index)) continue;
        const fields = {};
        for (const part of match[2].split('|')) {
            const pair = /^\s*([a-z][a-z ]{0,14}?)\s*[=:]\s*(.*)$/i.exec(part);
            const key = pair ? KEY_ALIASES[pair[1].trim().toLowerCase()] : null;
            if (key && !(key in fields)) fields[key] = pair[2].trim();
        }
        if (Object.keys(fields).length) rows.set(index, fields);
    }
    return rows;
}

function linePart(id, { maxTokens = 400, task, check, repair }) {
    return Object.freeze({
        ...part(id, { maxTokens, task, check, repair }),
        lines: true,
        buildMessages(ctx) {
            return compilePrompt({
                moduleId: 'worldgen',
                campaign: { frozen: rulesPromptTerms() },
                world: promptWorld(ctx),
                evidence: ctx.evidence ?? null,
                prose: ctx.prose ?? null,
                allowNames: ctx.allowNames ?? [],
                limits: ctx.limits ?? null,
                task: [
                    `You are building a ${ctx.skeleton.genreLabel} adventure. ${ctx.skeleton.tone}`,
                    task(ctx),
                    'Reply with the numbered lines only, one per line, each starting with its number and a "|".',
                ].join('\n'),
                prefill: '1 |',
                budget: ctx.budget,
            });
        },
        parse(text) {
            const raw = String(text ?? '');
            const rows = readCompactLines(/^\s*\d+\s*\|/.test(raw) ? raw : `1 |${raw}`);
            if (!rows.size) throw new StepParseError(['no-lines']);
            return rows;
        },
        repairHint(errors) {
            return [
                'Reply again with the numbered lines only, one per line, each starting with its number and a "|".',
                repair,
                errors.length ? `Problems: ${errors.slice(0, 6).join(', ')}.` : '',
            ].filter(Boolean).join('\n');
        },
    });
}

/** Weak and resist tags a foe may carry: the skills and the power domains. */
export const FOE_TAGS = Object.freeze([...Object.keys(SKILLS), ...DOMAINS]);

const DOMAIN_WORDS = Object.freeze({
    martial: ['martial', 'blade', 'sword', 'fist', 'weapon', 'steel', 'combat'],
    arcane: ['arcane', 'magic', 'spell', 'sorcery', 'wizard', 'witch', 'rune', 'qi', 'occult'],
    shadow: ['shadow', 'dark', 'night', 'stealth', 'thief', 'smoke'],
    gadget: ['gadget', 'machine', 'clockwork', 'engine', 'device', 'tech', 'gear', 'steam'],
    nature: ['nature', 'beast', 'forest', 'wild', 'storm', 'sea', 'tide', 'root', 'animal'],
    social: ['social', 'word', 'charm', 'court', 'rumour', 'debt', 'favour', 'talk'],
    divine: ['divine', 'holy', 'god', 'saint', 'prayer', 'temple', 'faith', 'blessing'],
});

/**
 * J16 lore_weakness: a skill tag is always grounded; a domain tag is kept only
 * when its word or a synonym appears in the world's own text. At most two of each.
 */
export function groundedTags(list, loreText, { max = 2, exclude = [] } = {}) {
    const lore = String(loreText ?? '').toLowerCase();
    const kept = [];
    for (const raw of list) {
        const tag = String(raw ?? '').trim().toLowerCase();
        if (!FOE_TAGS.includes(tag) || kept.includes(tag) || exclude.includes(tag)) continue;
        if (DOMAINS.includes(tag) && !DOMAIN_WORDS[tag].some(word => new RegExp(`\\b${word}`).test(lore))) continue;
        kept.push(tag);
        if (kept.length === max) break;
    }
    return kept;
}

function tagList(text) {
    return String(text ?? '').split(/[,;/]|\band\b/).map(entry => entry.trim().toLowerCase()).filter(entry => entry && entry !== 'none' && entry !== '-');
}

/** Tags a foe may carry, before any grounding: known, unique, at most four for J16 to judge. */
export function candidateTags(list, { max = 4, exclude = [] } = {}) {
    const kept = [];
    for (const raw of list) {
        const tag = String(raw ?? '').trim().toLowerCase();
        if (!FOE_TAGS.includes(tag) || kept.includes(tag) || exclude.includes(tag)) continue;
        kept.push(tag);
        if (kept.length === max) break;
    }
    return kept;
}

/** The world's own words a weakness may be grounded in (the J16 lore snapshot). */
export function worldLoreText(skeleton) {
    return loreTextOf(skeleton);
}

function loreTextOf(skeleton) {
    const pub = skeleton.public ?? {};
    return [skeleton.genreLabel, skeleton.tone, pub.setting, pub.pitch, pub.objective, skeleton.ctx?.premise?.threat, skeleton.digest].filter(Boolean).join(' ');
}

/** The game splits a battle's foes at commas, so a name with one in it would count as two. */
export const FOE_NAME_RULE = 'A foe\'s name never holds a comma. Join a title to it without one: "Captain NAME", never "NAME, Captain".';

/** What a refused battle is told about its names. */
export const foeNameHint = errors => (errors.some(error => /\.\d+:foes$/.test(error)) ? `Give one name per listed foe. ${FOE_NAME_RULE}` : '');

export const worldEncountersModule = linePart('encounters', {
    maxTokens: 360,
    task: ctx => [
        'Name and set each battle of this world. Who fights, where and how are fixed; write the words only.',
        ...ctx.skeleton.encounters.map((encounter, index) => `${index + 1}. ${encounter.frame} at ${ctx.skeleton.locations.find(place => place.id === encounter.location)?.name ?? 'somewhere'}, act ${encounter.act}: ${encounter.enemies.map(enemy => `${enemy.count} ${enemy.template} (${enemy.name})`).join(', ')}`),
        'Write one line per battle, in the same order:',
        'index | title=... | prompt=... | foes=one name per listed group, comma separated',
        'Example: 1 | title=Knives at the Quay | prompt=The wreckers close in along the wet stones. | foes=Wrecker Captain, Wrecker',
        'title under 60 characters, prompt one sentence under 200 characters, each foe name under 48 characters.',
        `Under foes= a comma only stands between two names. ${FOE_NAME_RULE}`,
    ].join('\n'),
    repair: `Give one line per battle with title=, prompt= and foes= (one name per listed group, comma separated). ${FOE_NAME_RULE}`,
    check(rows, ctx, errors) {
        const list = ctx.skeleton.encounters;
        const encounters = list.map((encounter, index) => {
            const row = rows.get?.(index + 1);
            if (!row) {
                errors.push(`encounter.${index + 1}:missing`);
                return null;
            }
            const title = cleanLine(row.title, 60);
            const prompt = cleanLine(row.prompt, 200);
            const foes = String(row.foes ?? '').split(',').map(name => cleanLine(name, 48));
            if (!title || !prompt) errors.push(`encounter.${index + 1}:text`);
            if (foes.length !== encounter.enemies.length || foes.some(name => !name)) errors.push(`encounter.${index + 1}:foes`);
            return { title, prompt, foes };
        });
        return errors.length ? null : { encounters };
    },
});

export const worldBestiaryModule = linePart('bestiary', {
    maxTokens: 320,
    task: ctx => [
        'Describe each kind of foe in this world: how it looks, and what it is weak to or shrugs off.',
        ...ctx.skeleton.bestiary.map((entry, index) => `${index + 1}. ${entry.name} (${entry.template})`),
        `weak and resist use at most two words each from: ${FOE_TAGS.join(', ')}. A tag must fit what the world says about this foe.`,
        'Write one line per foe, in the same order:',
        'index | look=... | weak=tag, tag | resist=tag',
        'Example: 1 | look=Salt-stiff coats and hooked poles, lanterns shuttered. | weak=ranged | resist=intimidate',
        'look is one sentence under 160 characters.',
    ].join('\n'),
    repair: `Give one line per foe with look=, weak= and resist=, using only: ${FOE_TAGS.join(', ')}.`,
    check(rows, ctx, errors) {
        const lore = loreTextOf(ctx.skeleton);
        const bestiary = ctx.skeleton.bestiary.map((entry, index) => {
            const row = rows.get?.(index + 1);
            if (!row) {
                errors.push(`foe.${index + 1}:missing`);
                return null;
            }
            const look = cleanLine(row.look, 160);
            if (!look) errors.push(`foe.${index + 1}:look`);
            const weak = groundedTags(tagList(row.weak), lore);
            const resist = groundedTags(tagList(row.resist), lore, { exclude: weak });
            // The keyword-grounded tags stand unless J16 judges the proposed ones.
            const proposed = { weak: candidateTags(tagList(row.weak)), resist: candidateTags(tagList(row.resist)) };
            return { look, weak, resist, proposed };
        });
        return errors.length ? null : { bestiary };
    },
});

/** Fan-out modules run together once the core and the cast are settled. */
export const WORD_MODULES = Object.freeze([
    worldPlacesModule,
    worldLootModule,
    worldCalamitiesModule,
    worldFinaleModule,
    worldEndingsModule,
]);

/** The battle parts of worldgen (plan 14.14.1): two extra calls in the fan-out. */
export const BATTLE_MODULES = Object.freeze([worldEncountersModule, worldBestiaryModule]);

export const FAN_OUT_MODULES = Object.freeze([...WORD_MODULES, ...BATTLE_MODULES]);

export function isStockValue(value) {
    return !value || value.stock === true;
}
