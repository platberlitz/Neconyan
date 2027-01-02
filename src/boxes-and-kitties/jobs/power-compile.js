// boxes-and-kitties.power-compile (spec 14.10.3): gathers the four sources,
// asks the power-draft module for a draft (or reads the text by code when no
// model is set up), then clamps the draft into a legal Power Sheet. Every
// path ends in a sheet that fits the budget.

import { powerDigest } from '../lore.js';
import powerDraftModule from '../modules/power-draft.js';
import { sanitiseText } from '../prompts/sanitise.js';
import { POWER_TEXT_MAX, readPowerText } from '../rules/power-reader.js';
import {
    DOMAINS,
    budgetFor,
    clampPowerSheet,
    domainsFor,
    isPromptLike,
    mapDomain,
    powerLine,
    sheetPoints,
    stockOptions,
    swapPower,
} from '../rules/powers.js';
import { groundPowers } from '../decision-sites.js';
import { createStepContext, fallbackReason, runBkModelStep } from '../run-step.js';

export const POWER_COMPILE_LIMIT = 8;

/** Whether the house rules stood in because the model failed, not because the player chose no model. */
export function powerModelFailed(reason) {
    return Boolean(reason) && reason !== 'offline_mode';
}

/**
 * How many of the setup's compiles are used. Older drafts have no `attempts` and also counted
 * failed requests, so one still showing a failure starts again instead of staying locked.
 */
export function powerCompilesUsed(powers) {
    if (powers && powers.attempts === undefined && powerModelFailed(powers.reason)) return 0;
    return powers?.compiles ?? 0;
}
export { POWER_TEXT_MAX };

/** The player's typed description, cleaned the way the prompt sees it. */
export function cleanTyped(value) {
    return sanitiseText(String(value ?? '').normalize('NFC'), { max: POWER_TEXT_MAX * 2 })
        .replace(/\s+/g, ' ')
        .trim();
}

/** Plain words from the Persona card and its notes, used as hints only. */
export function personaText(persona) {
    if (!persona) return '';
    const notes = (persona.notes ?? []).map(note => note.description).filter(Boolean);
    return [persona.name, persona.title, persona.description, ...notes].filter(Boolean).join('\n');
}

/**
 * Allowed domains: the genre list minus the scenario's banned domains, plus
 * domains named by kept lore entries that map onto the genre's own list.
 */
export function allowedDomainsFor(scenario, genreId, loreDomains = []) {
    const rules = scenario?.powerRules ?? {};
    const banned = new Set((rules.bannedDomains ?? []).map(mapDomain).filter(Boolean));
    const base = Array.isArray(rules.allowedDomains) && rules.allowedDomains.length
        ? rules.allowedDomains.map(mapDomain).filter(Boolean)
        : domainsFor(genreId);
    const allowed = base.filter(domain => DOMAINS.includes(domain) && !banned.has(domain));
    for (const domain of loreDomains) {
        if (DOMAINS.includes(domain) && !banned.has(domain) && domainsFor(genreId).includes(domain) && !allowed.includes(domain)) {
            allowed.push(domain);
        }
    }
    return allowed.length ? allowed : domainsFor(genreId);
}

/**
 * Runs the compile pipeline once. With a Decision role, J14 checks the
 * clamped cards and `fits` lists the ids that earned 'Fits the setting'.
 * Whenever a model is connected it drafts the cards, including a 'fit the
 * setting' sheet; only without one, or for a description that looks like
 * instructions, do the keyword reader and the stock powers stand in.
 * @returns {Promise<{result: {cards, notes, points, budget}, source: 'model'|'code'|'fit', sources: object, reason?: string, detail?: string, fits?: string[]}>}
 */
export async function compilePowerSheet({
    typed = '',
    fit = false,
    persona = null,
    scenario = null,
    genreId = 'cosmic-horror',
    tierId = 'alley-cat',
    member = false,
    seed = '',
    loreEntries = [],
    narrator = null,
    narratorReason = null,
    narratorDetail = null,
    namespace = 'bk-power-draft',
    countTokens = null,
    decision = null,
    prose = null,
    stepContext = null,
}) {
    const budget = budgetFor(tierId, { member });
    const text = fit ? '' : cleanTyped(typed).slice(0, POWER_TEXT_MAX);
    const personaWords = personaText(persona);
    const hints = [text, personaWords].filter(Boolean).join('\n');
    const sources = { typed: Boolean(text), persona: Boolean(persona), lore: [], scenario: genreId };
    const canAsk = Boolean(narrator && typeof narrator.generate === 'function' && (narrator.binding || narrator.routes));

    if (!text && !canAsk) {
        const allowed = allowedDomainsFor(scenario, genreId);
        const result = clampPowerSheet({ mode: 'fit' }, budget, { genreId, allowedDomains: allowed, seed, hints });
        // A connection that could not be used says why; plain stock work carries no reason.
        const why = narratorReason && narratorReason !== 'offline_mode' ? { reason: narratorReason, ...(narratorDetail ? { detail: narratorDetail } : {}) } : {};
        return { result, source: 'fit', sources, ...why };
    }

    // Instructions hidden in the description never reach a model, connected or not.
    if (text && isPromptLike({ text })) {
        const allowed = allowedDomainsFor(scenario, genreId);
        const draft = readPowerText(text, { genreId, seed, hints });
        const result = clampPowerSheet(draft, budget, { genreId, allowedDomains: allowed, seed, hints });
        return { result, source: 'fit', sources };
    }
    const lore = loreEntries.length
        ? await powerDigest({
            entries: loreEntries,
            pieces: [text, personaWords, domainsFor(genreId).join(' ')],
            personaDescription: personaWords,
            countTokens,
            limits: narrator?.limits ?? null,
        })
        : { text: '', kept: [], domains: [], tokens: 0, source: 'none' };
    sources.lore = lore.kept.map(entry => ({ book: entry.book, uid: entry.uid }));
    const allowed = allowedDomainsFor(scenario, genreId, lore.domains);
    const ctx = {
        typed: text,
        persona,
        member,
        genreId,
        powerBudget: budget,
        allowedDomains: allowed,
        powerNote: scenario?.powerRules?.powerNote ?? '',
        lore: { text: lore.text },
        seed,
        hints,
        prose,
        allowNames: persona?.name ? [persona.name] : [],
        limits: narrator?.limits ?? null,
    };
    const jobContext = stepContext ?? createStepContext({
        directories: narrator?.directories ?? null,
        limits: narrator?.limits ?? null,
        routes: narrator?.routes ?? null,
        concurrency: narrator?.concurrency,
    });
    const step = await runBkModelStep(jobContext, {
        module: powerDraftModule,
        ctx,
        binding: narrator?.binding ?? null,
        generate: narrator?.generate ?? null,
        namespace,
    });
    const clampOptions = { genreId, allowedDomains: allowed, seed, hints };
    const result = clampPowerSheet(step.value, budget, clampOptions);
    const source = step.source === 'fallback' ? 'code' : 'model';
    // Why the model's draft was not used: a reason code and the provider's own sanitised words.
    const detail = step.source === 'fallback' ? (narratorDetail || step.detail || '') : '';
    const reason = step.source === 'fallback' ? { reason: narratorReason || fallbackReason(step.errors), ...(detail ? { detail } : {}) } : {};
    if (!decision) return { result, source, sources, ...reason };
    const grounded = await groundSheet({ decision, result, ctx, scenario, narrator, jobContext, namespace, budget, clampOptions, genreId });
    return { result: grounded.result, source, sources, ...reason, ...(grounded.fits ? { fits: grounded.fits } : {}) };
}

export const GROUNDING_NOTES = Object.freeze({
    overclaim: 'Description rewritten to match what the card does',
    taboo: 'Swapped for a power of this setting: the drafted one broke its limits',
});

function settingText(scenario) {
    return [scenario?.title, scenario?.pitch, scenario?.premise?.setting].filter(Boolean).join(' ');
}

/**
 * J14 power_grounding, after the clamp (spec 14.10.3 stage P4). A card that
 * breaks a stated limit is redrafted once, then swapped for a stock power;
 * a description that promises more than its card is rewritten from the card's
 * fields; a grounded card earns the 'Fits the setting' mark. The clamp has
 * already settled every number, and the sheet stays inside the budget.
 * Without an answer the clamped sheet stays exactly as it was.
 */
async function groundSheet({ decision, result, ctx, scenario, narrator, jobContext, namespace, budget, clampOptions, genreId }) {
    const ask = cards => groundPowers(decision, {
        cards,
        loreText: ctx.lore.text,
        allowedDomains: ctx.allowedDomains,
        setting: settingText(scenario),
        powerNote: ctx.powerNote,
        persona: ctx.persona ?? null,
        signal: jobContext.signal,
    });
    let sheet = result;
    let verdict = await ask(sheet.cards);
    if (!verdict.ok) return { result, fits: null };
    if (verdict.taboo.size && narrator?.binding && typeof narrator.generate === 'function') {
        const names = sheet.cards.filter(card => verdict.taboo.has(card.id)).map(card => card.name);
        const note = `These powers break the limits of this setting; draft replacements that keep to the lore: ${names.join(', ')}.`;
        const step = await runBkModelStep(jobContext, {
            module: powerDraftModule,
            ctx: { ...ctx, powerNote: [ctx.powerNote, note].filter(Boolean).join('\n') },
            binding: narrator.binding,
            generate: narrator.generate,
            namespace: `${namespace}:j14`,
        });
        if (step.source !== 'fallback') {
            const redrafted = clampPowerSheet(step.value, budget, clampOptions);
            const again = await ask(redrafted.cards);
            if (again.ok) {
                sheet = redrafted;
                verdict = again;
            }
        }
    }
    let cards = sheet.cards.map(card => {
        if (!verdict.overclaim.has(card.id)) return card;
        const notes = card.clampNotes.includes(GROUNDING_NOTES.overclaim) ? card.clampNotes : [...card.clampNotes, GROUNDING_NOTES.overclaim];
        return { ...card, description: powerLine(card), clampNotes: notes };
    });
    const groundedNames = new Set(cards.filter(card => verdict.grounded.has(card.id)).map(card => card.name));
    for (const id of verdict.taboo) {
        const out = cards.find(card => card.id === id);
        if (!out) continue;
        let swapped = null;
        for (const option of stockOptions(genreId)) {
            const attempt = swapPower(cards, { out: out.id, in: option.name }, budget, genreId);
            if (attempt.ok) {
                swapped = { cards: attempt.cards, name: option.name };
                break;
            }
        }
        if (swapped) {
            cards = swapped.cards.map(card => (card.name === swapped.name ? { ...card, clampNotes: [GROUNDING_NOTES.taboo] } : card));
        } else {
            cards = cards.filter(card => card.id !== out.id);
        }
    }
    const fits = cards.filter(card => card.source !== 'stock' && groundedNames.has(card.name)).map(card => card.id);
    return { result: { ...sheet, cards, points: sheetPoints(cards) }, fits };
}
