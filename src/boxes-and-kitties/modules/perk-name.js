// perk-name (plan 9.5): one small call that names a perk the character has
// just earned and gives it one sentence. Code has already chosen the perk's
// effect; the model only words it. The same checks as the sheet's own words
// apply (at most 32 and 160 characters, no numbers), and the stock words of
// the earn condition stand whenever the call fails or its reply does not pass.

import { compilePrompt } from '../prompts/compiler.js';
import { rulesPromptTerms } from '../prompts/rules-core.js';
import { dataBlock, sanitiseText } from '../prompts/sanitise.js';
import { cleanSheetText, ruleText } from '../rules/persona-sheet.js';
import { SHEET_TEXT } from '../rules/tables/sheet-v1.js';
import { PERK_STOCK_TEXT } from '../rules/tables/levels-v1.js';
import { firstJson } from '../soft-state.js';
import { StepParseError } from './narrative.js';

const EARNED_WORDS = {
    'group-uses': 'long practice with one kind of skill',
    'showdown-won': 'winning a hard fight against someone important',
    'mystery-solved': 'solving a mystery',
    devoted: 'winning someone\'s devotion',
};

function task(ctx) {
    const perk = ctx.perk ?? {};
    return [
        'Name a perk the player character has just earned, and say in one sentence how it shows in them.',
        ctx.name ? `The character: ${sanitiseText(ctx.name, { max: 80 })}.` : '',
        ctx.genreLabel ? `Genre: ${sanitiseText(ctx.genreLabel, { max: 80 })}.` : '',
        ctx.reason ? `What happened: ${dataBlock('reason', sanitiseText(ctx.reason, { max: 200 }))}` : '',
        `Earned by ${EARNED_WORDS[perk.earnedBy] ?? 'what they have done'}. Its rule, which is already fixed: ${ruleText(perk.effectId, perk.param, 1, ctx.skillLabels ?? {})}.`,
        `The name is at most ${SHEET_TEXT.name} characters, the sentence at most ${SHEET_TEXT.sentence}. Use no numbers and do not restate the rule.`,
        'Reply with one JSON object only: {"name": "...", "sentence": "..."}',
    ].filter(Boolean).join('\n');
}

/** The checked words of a reply, or null when they do not pass. */
export function perkWords(parsed) {
    const name = cleanSheetText(parsed?.name, SHEET_TEXT.name);
    const sentence = cleanSheetText(parsed?.sentence, SHEET_TEXT.sentence);
    if (!name || !sentence || /[0-9]/.test(`${parsed?.name ?? ''}${parsed?.sentence ?? ''}`)) return null;
    return { name, sentence };
}

export default Object.freeze({
    id: 'perk-name',
    sourceTemplateId: 'bk-perk-name',
    sourceTemplateVersion: 1,
    role: 'architect',
    maxTokens: 200,
    buildMessages(ctx) {
        return compilePrompt({
            moduleId: 'perk-name',
            campaign: { frozen: rulesPromptTerms() },
            prose: ctx.prose ?? null,
            allowNames: ctx.name ? [ctx.name] : [],
            limits: ctx.limits ?? null,
            task: task(ctx),
            prefill: '{',
            budget: ctx.budget,
        });
    },
    parse(text) {
        const raw = String(text ?? '').trim();
        const parsed = firstJson(raw.startsWith('{') ? raw : `{${raw}`, '{');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new StepParseError(['expected_json_object']);
        return parsed;
    },
    validate(parsed) {
        const words = perkWords(parsed);
        return words ? { ok: true, value: words, errors: [] } : { ok: false, errors: ['perk_words'] };
    },
    repairHint() {
        return 'Reply again with one JSON object only, {"name": "...", "sentence": "..."}, with no numbers, the name at most 32 characters and the sentence at most 160.';
    },
    fallback(ctx) {
        return { ...(PERK_STOCK_TEXT[ctx.perk?.earnedBy] ?? PERK_STOCK_TEXT['group-uses']) };
    },
});
