// build-<part> (plan 3.2, 3.10): one module factory for every part of a
// campaign build. The system side gives the job, the JSON contract and the
// slot list for the part, from the same skeleton compiling uses, so a reply
// can only fill named slots. A reply is checked by the build model's own
// cleaning and then by the worldgen part validators and the world checks,
// through the same compile Begin runs; nothing reaches the build unchecked.

import { compileBuild, compileScenario, missingParts } from '../builder/compile.js';
import { BIBLE_KINDS, BUILD_COUNTS, OPEN_TABLE_GENRE, PART_IDS, isEmptyPartValue, sanitisePartValue } from '../builder/model.js';
import { PART_DEPENDENCIES } from '../builder/plan.js';
import { compilePrompt } from '../prompts/compiler.js';
import { rulesPromptTerms } from '../prompts/rules-core.js';
import { dataBlock } from '../prompts/sanitise.js';
import { LENGTHS, TIERS } from '../rules/tables/v1.js';
import { PUZZLES_MAX } from '../worldgen/puzzles.js';
import { briefBlocks, canonLines, guestsOf, loreEvidence, readCharacterChecks, readQuestions } from './build-shared.js';
import { FOE_NAME_RULE, FOE_TAGS, foeNameHint } from './worldgen.js';
import { firstObject } from './json-reply.js';

/** Parts whose words go into the world, checked by the worldgen validators and checkWorld. */
export const WORLD_PARTS = Object.freeze(['core', 'cast', 'places', 'loot', 'calamities', 'finale', 'endings', 'facts', 'ally', 'encounters', 'bestiary', 'puzzles']);
/** Parts the player reads in play as prose: they carry the prose-craft and grounded-prose rules. */
export const PROSE_PARTS = Object.freeze(['endings']);

const list = (items, render) => items.map((item, index) => `${index + 1}. ${render(item, index)}`).join('\n');

const SPECS = {
    premise: {
        job: 'Write the premise of the campaign: its title, its pitch and the facts the whole story stands on.',
        slots: ctx => [
            'Keys of "value":',
            '- "title" (under 80 characters), "pitch" (two short sentences to the player, a hook, under 300)',
            `- "genre": one of ${ctx.genres.join(', ')}`,
            ctx.secondaryGenres.length ? `- "secondaryGenre": null or one of ${ctx.secondaryGenres.join(', ')}` : '- "secondaryGenre": null',
            `- "length": null or one of ${Object.keys(LENGTHS).join(', ')}; "recommendedTier": null or one of ${Object.keys(TIERS).join(', ')}; "intensity": null or one of mild, dark, grim`,
            '- "setting" (under 300), "playerRole" (who the player is, under 200), "objective" (what winning means, under 200), "threat" (under 200)',
            '- "notes": author notes for the Game Master, tone, secrets and twists (under 2000)',
        ].join('\n'),
        example: '{ "title": "", "pitch": "", "genre": "", "secondaryGenre": null, "length": null, "recommendedTier": null, "intensity": null, "setting": "", "playerRole": "", "objective": "", "threat": "", "notes": "" }',
    },
    core: {
        job: 'Write the truth of the world, its six places and its three chapters. The truth is what is really going on behind the threat; only the Game Master sees it.',
        slots: ctx => [
            'The six places, in order, by what each is for (rename every one to fit this campaign):',
            list(ctx.skeleton.places, place => `${place.name}: ${place.actions.map(action => action.skill).join(', ')}`),
            'Keys of "value": "digest" (the truth, two to six sentences, under 1200 characters), "places" (exactly six names, each under 48 characters, same order),',
            '"acts" (exactly three objects { "title" under 60, "goal" under 200, "beats": exactly three lines under 160 }; act 1 arrives, act 2 digs deeper, act 3 confronts the threat).',
        ].join('\n'),
        example: '{ "digest": "", "places": ["", "", "", "", "", ""], "acts": [{ "title": "", "goal": "", "beats": ["", "", ""] }] }',
    },
    cast: {
        job: 'Name and describe the people of this world. Their parts in the story are fixed by the rules.',
        slots: ctx => [
            `Exactly ${ctx.skeleton.cast.length} people, in this order:`,
            list(ctx.skeleton.cast, person => `${person.slot} (${person.role}, ${person.disposition})`),
            'Each is { "name" under 48 characters, "role" a few words under 60, "secret" one sentence under 200 }. Every name is new and different from the others.',
        ].join('\n'),
        example: '[{ "name": "", "role": "", "secret": "" }]',
    },
    places: {
        job: 'Describe each place and write what the player can try there. Every action is one line in the imperative, under 120 characters, matching its skill.',
        slots: ctx => [
            'Exactly six places, in this order, with exactly this many actions each:',
            list(ctx.skeleton.places, place => `${place.name}: ${place.actions.map(action => `[${action.skill}] ${action.text}`).join(' | ')}`),
            'Each is { "about": what the place looks and feels like, under 600 characters, "actions": one line per bracketed action, same order }.',
        ].join('\n'),
        example: '[{ "about": "", "actions": [""] }]',
    },
    loot: {
        job: 'Name the things the player can find. Each name is under 40 characters and fits its use.',
        slots: ctx => `Exactly ${ctx.skeleton.loot.length} names, in this order:\n${list(ctx.skeleton.loot, item => (item.consumable ? `consumable (${item.consumable})` : `tool for ${item.tool}`))}`,
        example: '[""]',
    },
    calamities: {
        job: 'Bind each complication card to this world: a title and what the story must show when it strikes. The effects are fixed by the rules.',
        slots: ctx => `Exactly ${ctx.skeleton.calamities.length} cards, in this order:\n${list(ctx.skeleton.calamities, card => `${card.minor ? 'minor' : 'major'} ${card.stake}`)}\nEach is { "title" under 60, "mustDepict" one sentence under 200 }.`,
        example: '[{ "title": "", "mustDepict": "" }]',
    },
    finale: {
        job: 'Write the five ways the player can face the threat in the last scene. Each is one action under 140 characters matching its skills.',
        slots: ctx => `Exactly five lines, in this order:\n${list(ctx.skeleton.finale, skills => `[${skills.join(' or ')}]`)}`,
        example: '["", "", "", "", ""]',
    },
    endings: {
        job: 'Write how each ending reads. What triggers each ending is fixed by the rules; the epilogue is read by the player at the end.',
        slots: ctx => `Exactly ${ctx.skeleton.endings.length} endings, in this order:\n${list(ctx.skeleton.endings, kind => kind)}\nEach is { "title" under 60, "epilogue" one or two sentences under 200 }.`,
        example: '[{ "title": "", "epilogue": "" }]',
    },
    facts: {
        job: 'Write the things the party can learn in this campaign: clues, rumours and truths, each one sentence.',
        slots: () => 'Exactly nine lines, each under 200 characters.',
        example: '["", "", "", "", "", "", "", "", ""]',
    },
    ally: {
        job: 'Write the starting ally who travels with the player from the start.',
        slots: () => 'Keys of "value": "name" (under 48 characters, new and different from the people), "about" (one or two sentences under 200).',
        example: '{ "name": "", "about": "" }',
    },
    encounters: {
        job: 'Name and set each battle of this world. Who fights, where and how are fixed by the rules; write the words only.',
        slots: ctx => `Exactly ${ctx.skeleton.encounters.length} battles, in this order:\n${list(ctx.skeleton.encounters, encounter => `${encounter.frame}, act ${encounter.act}, foes: ${encounter.foes.join(', ')}`)}\nEach is { "title" under 60, "prompt" one sentence under 200, "foes": one name per listed foe, each under 48 }. ${FOE_NAME_RULE}`,
        example: '[{ "title": "", "prompt": "", "foes": [""] }]',
    },
    bestiary: {
        job: 'Describe each kind of foe: how it looks, and what it is weak to or shrugs off.',
        slots: ctx => `Exactly ${ctx.skeleton.bestiary.length} kinds of foe, in this order:\n${list(ctx.skeleton.bestiary, template => template)}\nEach is { "look" one sentence under 160, "weak": at most two tags, "resist": at most two tags }. Tags come from: ${FOE_TAGS.join(', ')}.`,
        example: '[{ "look": "", "weak": [""], "resist": [""] }]',
    },
    puzzles: {
        job: 'Write the side leads of this campaign: small puzzles the player may solve. Their steps are built by the rules from the places and people; write the words.',
        slots: ctx => `Two to ${PUZZLES_MAX} leads. Each is { "title" under 60, "goal" under 200, "holder": null or the name of one of the people (${ctx.people.join(', ')}), "skill": a line under 140 saying how a skill could get round it, "costly": a line under 140 saying what brute force costs }.`,
        example: '[{ "title": "", "goal": "", "holder": null, "skill": "", "costly": "" }]',
    },
    bible: {
        job: 'Write the campaign bible: free-form entries the Game Master looks up during play, such as factions, history and customs. They carry no rules.',
        slots: () => `Three to eight entries, at most ${BUILD_COUNTS.bibleEntries}. Each is { "title" under 80, "kind": one of ${BIBLE_KINDS.join(', ')}, "keys": up to six words that bring it up in play, "text" under ${BUILD_COUNTS.bibleText} characters }.`,
        example: '[{ "title": "", "kind": "faction", "keys": [""], "text": "" }]',
    },
    opening: {
        job: 'Write the direction for the opening scene: where it starts, who is there, the first hook and the mood. This is guidance for the Game Master, not the scene itself.',
        slots: () => 'Keys of "value": "direction" (under 2000 characters).',
        example: '{ "direction": "" }',
    },
    keepsakes: {
        job: 'Write the keepsakes: named starting items with a short description, carried for the story only. They give no bonus and change no roll.',
        slots: ctx => [
            `Up to ${BUILD_COUNTS.keepsakesPerOwner} for "player" and up to ${BUILD_COUNTS.keepsakesPerOwner} for "ally".`,
            ctx.cards.length ? `An invited character may have one only when their card already says they carry it: owner is then their card key (${ctx.cards.map(card => card.key).join(', ')}).` : '',
            'Each is { "owner", "name" under 60, "about" under 200 }. No bonus, effect or uses.',
        ].filter(Boolean).join('\n'),
        example: '[{ "owner": "player", "name": "", "about": "" }]',
    },
};

/** Each part's job, slot list and reply example; build-revise words its prompt from the same list. */
export const PART_SPECS = SPECS;

/** The parts written before this one, as labelled data: the model builds on them and never rewrites them. */
function upstreamBlocks({ build }, deps) {
    const parts = deps.filter(dep => build.parts[dep]?.status !== 'empty');
    if (!parts.length) return '';
    return `# Parts already written (keep to them)\n${parts.map(dep => dataBlock('part', JSON.stringify(build.parts[dep].value), { part: dep })).join('\n')}`;
}

/** What a step asks for: its job, its slots, what is settled already and the shape of the reply. */
export function partTask(ctx, spec, { what = 'campaign build', name = ctx.part, deps = PART_DEPENDENCIES[ctx.part] } = {}) {
    return [
        `You are writing one part of a Boxes & Kitties ${what}: ${name}. ${spec.job}`,
        'Code owns every mechanic; you write words only, in the slots listed.',
        spec.slots(ctx),
        ...canonLines(ctx.material),
        briefBlocks(ctx.material),
        upstreamBlocks(ctx, deps),
        'Reply with one JSON object and nothing else:',
        `{ "value": ${spec.example}, "coverage": "one or two sentences on what you wrote and what you invented", "questions": [], "characterChecks": [] }`,
        '"questions" holds at most eight plain questions you were unsure about, each { "plain", "suggestions" }; leave it empty when nothing is unclear.',
    ].filter(Boolean).join('\n\n');
}

function candidate(build, part, value) {
    return { ...build, parts: { ...build.parts, [part]: { ...build.parts[part], value, status: 'drafted' } } };
}

const codes = result => new Set(result.errors.map(error => error.code));

/**
 * The errors a value for one part brings to the build: the world checks run
 * with and without it, so a fault the player left elsewhere is never blamed
 * on this part.
 */
export function partErrors(build, part, value, { genres = null, secondaryGenres = null } = {}) {
    const next = candidate(build, part, value);
    if (part === 'premise') {
        const errors = compileScenario(next).errors;
        if (genres && !genres.includes(value.genre)) errors.push('premise.genre:not_allowed');
        if (value.secondaryGenre && secondaryGenres && !secondaryGenres.includes(value.secondaryGenre)) errors.push('premise.secondaryGenre:not_allowed');
        return errors;
    }
    if (part === 'keepsakes') return [];
    if (!WORLD_PARTS.includes(part)) return [];
    if (part === 'puzzles' && missingParts(next).length) return ['puzzles:needs_world'];
    const before = codes(compileBuild(build));
    return compileBuild(next).errors.filter(error => !before.has(error.code)).map(error => error.code);
}

/** The reply's value in the part's own shape, with what code owns filled in by code. */
function shaped(ctx, raw) {
    if (ctx.part === 'cast' && Array.isArray(raw)) {
        return raw.map((person, index) => ({ ...person, disposition: ctx.skeleton?.cast?.[index]?.disposition ?? null }));
    }
    if (ctx.part === 'keepsakes' && Array.isArray(raw)) {
        // An invited character carries a keepsake only when their card already says so.
        return raw.filter(item => {
            const card = ctx.cards.find(entry => entry.key === item?.owner);
            if (!card) return item?.owner === 'player' || (item?.owner === 'ally' && ctx.allyAllowed);
            return typeof item?.name === 'string' && item.name.trim() && card.text.toLowerCase().includes(item.name.trim().toLowerCase());
        });
    }
    if (ctx.part === 'opening' && raw && typeof raw === 'object' && !Array.isArray(raw)) {
        return { ...raw, pinned: ctx.build?.parts?.opening?.value?.pinned ?? null };
    }
    return raw;
}

/**
 * The frame every writing step shares: how the prompt is put together, how a reply is read
 * and what a refused one is told. `task(ctx)` words the request; `read(raw, ctx, clean)`
 * turns the reply's value into the part's own shape and notes its faults in `clean`.
 */
export function partStep({ id, part, maxTokens, prose = false, task, read, combineSoft = null, hint = () => '' }) {
    const layer = prose ? 'build-prose' : 'build';
    return Object.freeze({
        id,
        part,
        sourceTemplateId: `bk-${id}`,
        sourceTemplateVersion: 1,
        role: 'architect',
        maxTokens,
        layer,
        buildMessages(ctx) {
            return compilePrompt({
                moduleId: layer,
                campaign: { frozen: rulesPromptTerms() },
                persona: ctx.material?.persona ?? null,
                guests: guestsOf(ctx.material),
                evidence: loreEvidence(ctx.material),
                prose: ctx.prose ?? null,
                allowNames: ctx.allowNames ?? [],
                limits: ctx.limits ?? null,
                task: task(ctx),
                prefill: '{',
                budget: ctx.budget,
            });
        },
        parse(text) {
            return firstObject(text);
        },
        validate(parsed, ctx) {
            const errors = [];
            const advisories = [];
            if (parsed.value === undefined) return { ok: false, errors: ['value:missing'] };
            const clean = { advisories: [], errors: [], soft: false, missing: [] };
            const value = read(parsed.value, ctx, clean);
            errors.push(...clean.errors);
            advisories.push(...clean.advisories);
            const questions = readQuestions(parsed.questions, errors);
            const characterChecks = readCharacterChecks(parsed.characterChecks, ctx.material, advisories);
            const coverage = typeof parsed.coverage === 'string' ? parsed.coverage.replace(/\s+/g, ' ').trim().slice(0, 2000) : '';
            if (errors.length) {
                if (clean.soft && errors.length === clean.errors.length) {
                    return { ok: false, soft: true, value: { value, coverage, questions, characterChecks }, advisories, errors: [...new Set(errors)], missing: clean.missing };
                }
                return { ok: false, errors: [...new Set(errors)] };
            }
            return { ok: true, value: { value, coverage, questions, characterChecks }, advisories };
        },
        repairHint(errors, _soft = null, text = '') {
            return [
                'Reply again with one JSON object only, starting with "{" and ending with "}", with the part under "value".',
                'Fill every listed slot, in the same order and with exactly the counts given.',
                errors.length ? `Problems: ${errors.slice(0, 8).join(', ')}.` : '',
                hint(errors, text),
            ].filter(Boolean).join('\n');
        },
        fallback() {
            return null;
        },
        toDiff(value) {
            return value;
        },
        ...(typeof combineSoft === 'function' ? { combineSoft } : {}),
    });
}

/** One module per part: 'build-<part>'. */
export function buildPartModule(part) {
    if (!PART_IDS.includes(part)) throw new RangeError(`Unknown build part: ${part}`);
    return partStep({
        id: `build-${part}`,
        part,
        maxTokens: part === 'bible' ? 8000 : part === 'core' || part === 'places' ? 4000 : 2500,
        prose: PROSE_PARTS.includes(part),
        task: ctx => partTask({ ...ctx, part }, SPECS[part]),
        hint: foeNameHint,
        read(raw, ctx, clean) {
            const value = sanitisePartValue(part, shaped({ ...ctx, part }, raw), clean, 'value');
            if (isEmptyPartValue(part, value)) clean.errors.push('value:empty');
            if (!clean.errors.length) clean.errors.push(...partErrors(ctx.build, part, value, ctx));
            return value;
        },
    });
}

export const BUILD_PART_MODULES = Object.freeze(Object.fromEntries(PART_IDS.map(part => [part, buildPartModule(part)])));

/** The style packs a premise may name, from the brief: the player's own world unless packs are ticked. */
export function allowedGenres(brief, known) {
    const ticked = (brief?.genres ?? []).filter(id => known.includes(id));
    if (brief?.mode === 'own') return [OPEN_TABLE_GENRE];
    if (ticked.length) return ticked;
    if (brief?.mode === 'pack') return known.filter(id => id !== OPEN_TABLE_GENRE);
    return [OPEN_TABLE_GENRE];
}
