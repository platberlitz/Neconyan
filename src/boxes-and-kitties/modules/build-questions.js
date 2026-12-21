// build-questions (plan 1.5, 3.10, 3.13): decides what to ask the player
// before a campaign build is written, in plain words, with up to four
// suggested answers each, and raises a character check wherever the brief
// would need a defining trait of an invited character or the persona to
// change. It knows nothing about the Game Master; the Game Master's wording
// is a separate step. A sealed build's planner sees the brief, the answers
// and the public fields only.

import { compilePrompt } from '../prompts/compiler.js';
import { rulesPromptTerms } from '../prompts/rules-core.js';
import { dataBlock, sanitiseText } from '../prompts/sanitise.js';
import { MAX_QUESTIONS, MAX_SUGGESTIONS, briefBlocks, canonLines, cardsText, loreEvidence, readCharacterChecks, readQuestions } from './build-shared.js';
import { firstObject } from './json-reply.js';

function publicPremise(premise) {
    const fields = [
        ['Title', premise?.title],
        ['Pitch', premise?.pitch],
        ['Genre', premise?.genre],
        ['Length', premise?.length],
    ].filter(([, value]) => typeof value === 'string' && value.trim());
    if (!fields.length) return '';
    return `# What the build already says\n${dataBlock('premise', fields.map(([label, value]) => `${label}: ${sanitiseText(value, { max: 400 })}`).join('\n'))}`;
}

function task(ctx) {
    return [
        'You are preparing a Boxes & Kitties campaign with the player before any of it is written. Decide what to ask them so the campaign fits what they want.',
        `Ask at most ${MAX_QUESTIONS} short questions in plain words about what the brief leaves open and what would change the campaign: the setting, who they play, the tone, how dark or light it runs, what they hope happens, who they want to meet. Leave out anything the brief or the earlier answers already settle and anything the player skipped.`,
        `Each question may carry up to ${MAX_SUGGESTIONS} short suggested answers in plain words. When nothing is left worth asking, return an empty list.`,
        ...canonLines(ctx.material),
        briefBlocks(ctx.material),
        publicPremise(ctx.premise),
        'Reply with one JSON object and nothing else:',
        '{ "questions": [{ "plain": "the question", "suggestions": ["a short answer", "another"] }], "characterChecks": [] }',
    ].filter(Boolean).join('\n\n');
}

export const buildQuestionsModule = Object.freeze({
    id: 'build-questions',
    sourceTemplateId: 'bk-build-questions',
    sourceTemplateVersion: 1,
    role: 'architect',
    maxTokens: 3000,
    buildMessages(ctx) {
        return compilePrompt({
            moduleId: 'build',
            campaign: { frozen: rulesPromptTerms() },
            persona: ctx.material?.persona ?? null,
            guests: cardsText(ctx.material),
            evidence: loreEvidence(ctx.material),
            prose: ctx.prose ?? null,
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
        if (!Array.isArray(parsed.questions)) errors.push('questions:type');
        const questions = readQuestions(parsed.questions, errors);
        const characterChecks = readCharacterChecks(parsed.characterChecks, ctx.material, advisories);
        if (errors.length) return { ok: false, errors };
        return { ok: true, value: { questions, characterChecks }, advisories };
    },
    repairHint(errors) {
        return [
            'Reply again with one JSON object only, starting with "{" and ending with "}".',
            `"questions" is a list of at most ${MAX_QUESTIONS} objects { "plain", "suggestions" }, each question under 400 characters, each suggestion under 120.`,
            errors.length ? `Problems: ${errors.slice(0, 6).join(', ')}.` : '',
        ].filter(Boolean).join('\n');
    },
    fallback() {
        return null;
    },
    toDiff(value) {
        return value;
    },
});
