// Swift profile: reads the narration just written and reports where the scene
// now stands as a soft-state diff (bk.soft/1, plan 5.7). Code bounds every
// field; a missing or broken report changes nothing. There is no prefill: a
// reply has to name its keys, so prose that ignores the format fails the
// parse instead of turning into a scene title.

import { compilePrompt } from '../prompts/compiler.js';
import { exitsLine, parseSoftLines, SOFT_SCHEMA, softFormatLines, softScenePatch, validateSoftDiff } from '../soft-state.js';
import { parseRegisterLines, REGISTER_TAIL_LINES } from '../rules/register.js';
import { StepParseError } from './narrative.js';

function task(ctx) {
    const bounds = ctx.bounds ?? {};
    return [
        'Read the narration just written (the last entry under Recent turns) and report where the scene now stands.',
        'Write one `key: value` line for each of these keys that applies, and nothing else:',
        ...softFormatLines().map(line => `- ${line}`),
        ...(ctx.newSpeakers ? [
            'For the Campaign Register, also write any of these lines the narration shows:',
            'Use only the character’s name in name fields. Never add role prefixes such as Npc-, Character- or Cast-.',
            ...REGISTER_TAIL_LINES.map(line => `- ${line}`),
        ] : []),
        'Leave out a key when nothing about it changed. Describe only what the narration shows.',
        exitsLine(bounds.state, bounds.world),
    ].join('\n');
}

export default Object.freeze({
    id: 'scene-extract',
    sourceTemplateId: 'bk-scene-extract',
    sourceTemplateVersion: 1,
    role: 'trackers',
    maxTokens: 150,
    buildMessages(ctx) {
        const narration = String(ctx.narration ?? '').trim();
        return compilePrompt({
            moduleId: 'scene-extract',
            campaign: ctx.campaign,
            history: {
                recent: narration ? [`This turn, just written: ${narration}`] : [],
                scene: ctx.history?.scene ?? '',
            },
            ruling: ctx.ruling,
            task: task(ctx),
            budget: ctx.budget,
        });
    },
    parse(text, ctx = {}) {
        const parsed = parseSoftLines(text);
        const register = parseRegisterLines(text, ctx.bounds?.state?.register);
        if (!parsed.found && !register.length) throw new StepParseError(['no-soft-keys']);
        return { ...parsed, register };
    },
    validate(parsed, ctx = {}) {
        if (!ctx.bounds?.state) return { ok: false, value: null, errors: ['no-bounds'] };
        const checked = validateSoftDiff(parsed.raw, ctx.bounds);
        const register = ctx.newSpeakers ? parsed.register ?? [] : [];
        const advisories = [...checked.dropped.map(key => `dropped:${key}`), ...(parsed.unknown ?? []).map(key => `unknown:${key}`)];
        if (!checked.fields && !register.length) return { ok: false, value: null, errors: ['soft-empty', ...advisories] };
        return { ok: true, value: register.length ? { ...checked.value, register } : checked.value, errors: [], advisories };
    },
    repairHint() {
        return [
            'Write the scene report again as `key: value` lines, one per line, using only these keys:',
            ...softFormatLines().map(line => `- ${line}`),
        ].join('\n');
    },
    fallback() {
        return { schema: SOFT_SCHEMA };
    },
    toDiff(value, ctx = {}) {
        const { state, world } = ctx.bounds ?? {};
        return {
            soft: value,
            scene: softScenePatch(value, state, world),
            journal: value?.journal ? [value.journal] : [],
        };
    },
});
