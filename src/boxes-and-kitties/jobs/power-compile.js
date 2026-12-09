// boxes-and-kitties.power-compile (spec 14.10.3): gathers the four sources,
// asks the power-draft module for a draft (or reads the text by code when no
// model is set up), then clamps the draft into a legal Power Sheet. Every
// path ends in a sheet that fits the budget.

import { powerDigest } from '../lore.js';
import powerDraftModule from '../modules/power-draft.js';
import { sanitiseText } from '../prompts/sanitise.js';
import { POWER_TEXT_MAX, readPowerText } from '../rules/power-reader.js';
import { DOMAINS, budgetFor, clampPowerSheet, domainsFor, isPromptLike, mapDomain } from '../rules/powers.js';
import { createStepContext, runBkModelStep } from '../run-step.js';

export const POWER_COMPILE_LIMIT = 8;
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
 * Runs the compile pipeline once.
 * @returns {Promise<{result: {cards, notes, points, budget}, source: 'model'|'code'|'fit', sources: object}>}
 */
export async function compilePowerSheet({
    typed = '',
    fit = false,
    persona = null,
    scenario = null,
    genreId = 'cosmic-horror',
    tierId = 'alley-cat',
    seed = '',
    loreEntries = [],
    narrator = null,
    namespace = 'bk-power-draft',
    countTokens = null,
}) {
    const budget = budgetFor(tierId);
    const text = fit ? '' : cleanTyped(typed).slice(0, POWER_TEXT_MAX);
    const personaWords = personaText(persona);
    const hints = [text, personaWords].filter(Boolean).join('\n');
    const sources = { typed: Boolean(text), persona: Boolean(persona), lore: [], scenario: genreId };

    if (!text) {
        const allowed = allowedDomainsFor(scenario, genreId);
        const result = clampPowerSheet({ mode: 'fit' }, budget, { genreId, allowedDomains: allowed, seed, hints });
        return { result, source: 'fit', sources };
    }

    // Instructions hidden in the description never reach a model.
    if (isPromptLike({ text })) {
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
        })
        : { text: '', kept: [], domains: [], tokens: 0, source: 'none' };
    sources.lore = lore.kept.map(entry => ({ book: entry.book, uid: entry.uid }));
    const allowed = allowedDomainsFor(scenario, genreId, lore.domains);
    const ctx = {
        typed: text,
        persona,
        genreId,
        powerBudget: budget,
        allowedDomains: allowed,
        powerNote: scenario?.powerRules?.powerNote ?? '',
        lore: { text: lore.text },
        seed,
        hints,
    };
    const step = await runBkModelStep(createStepContext({ directories: narrator?.directories ?? null }), {
        module: powerDraftModule,
        ctx,
        binding: narrator?.binding ?? null,
        generate: narrator?.generate ?? null,
        namespace,
    });
    const result = clampPowerSheet(step.value, budget, { genreId, allowedDomains: allowed, seed, hints });
    return { result, source: step.source === 'fallback' ? 'code' : 'model', sources };
}
