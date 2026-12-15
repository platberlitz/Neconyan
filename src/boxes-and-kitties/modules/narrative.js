// Shared shape of the three story-telling modules (narration, opening,
// epilogue). Each one follows the module contract in plan 5.5: build the
// messages through the compiler, parse the line format, check it against the
// ruling, and fall back to the deterministic template when the model fails.

import { compilePrompt } from '../prompts/compiler.js';
import { enforceHouseVoiceOnLines, narrationOptionsForGm } from '../prompts/house-voice.js';
import { NARRATION_LIMITS, parseNarration, plainNarration } from '../prompts/narration-format.js';
import { findPersonaOverreachLines } from '../narration-verify.js';
import { extractStagePropFromNarration } from '../stage-prop-html.js';
import { repairHintFor, verifyNarration } from '../verify.js';

export function stripOverreachingPlayerLines(parsed, ctx = {}) {
    const offending = new Set(findPersonaOverreachLines(parsed, ctx));
    if (!offending.size) return null;
    const lines = (parsed?.lines ?? []).filter(line => !offending.has(line));
    const chars = lines.reduce((sum, line) => sum + String(line.text ?? '').length, 0);
    return {
        ...parsed,
        lines,
        chars,
        ok: lines.some(line => line.tag === 'narrate'),
    };
}

export const NARRATE_PREFILL = '@narrate:';
const TAG_START = /^\s*@[a-z]+\b/i;

export class StepParseError extends Error {
    constructor(errors) {
        super(`Malformed step output: ${errors.join(', ')}`);
        this.errors = errors;
    }
}

/** Splits template prose into narrate lines, one per paragraph. */
export function templateLines(text) {
    return String(text ?? '')
        .split(/\n\s*\n/)
        .map(part => part.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .map(part => ({ tag: 'narrate', text: part }));
}

function planNote(plan) {
    const beats = Array.isArray(plan?.beats) ? plan.beats : [];
    if (!beats.length) return '';
    return ['Follow this scene plan for order and focus:', ...beats.map((beat, index) => `${index + 1}. ${beat}`)].join('\n');
}

/**
 * @param {{id: string, promptModuleId?: string, maxTokens: number, task: string|((ctx: object) => string), epilogue?: boolean}} options
 */
export function narrativeModule({ id, promptModuleId = id, maxTokens, task, epilogue = false }) {
    return Object.freeze({
        id,
        sourceTemplateId: `bk-${id}`,
        sourceTemplateVersion: 1,
        role: 'narrator',
        maxTokens,
        buildMessages(ctx) {
            const note = planNote(ctx.plan);
            return compilePrompt({
                moduleId: promptModuleId,
                campaign: ctx.campaign,
                world: ctx.world,
                history: ctx.history,
                persona: ctx.persona,
                gm: ctx.gm,
                guests: ctx.guests ?? null,
                evidence: ctx.evidence ?? null,
                ruling: ctx.ruling,
                spoken: ctx.spoken ?? '',
                freeAction: ctx.freeAction ?? null,
                callout: ctx.callout ?? null,
                lastWords: Boolean(ctx.lastWords),
                writeForPlayer: Boolean(ctx.writeForPlayer),
                style: ctx.style ?? '',
                prose: ctx.prose ?? null,
                story: ctx.story ?? null,
                dead: Boolean(ctx.death || ctx.dead || ctx.ruling?.dead),
                storyPiece: ctx.storyPiece ?? null,
                allowNames: ctx.allowNames ?? [],
                tropeGuardText: ctx.tropeGuardText ?? '',
                limits: ctx.limits ?? null,
                orchestration: ctx.orchestration ?? 'swift',
                task: [typeof task === 'function' ? task(ctx) : task, note].filter(Boolean).join('\n\n'),
                prefill: NARRATE_PREFILL,
                budget: ctx.budget,
                prefixMode: ctx.prefixMode,
            });
        },
        parse(text, ctx = {}) {
            const raw = String(text ?? '');
            const extracted = epilogue
                ? { text: raw, prop: null }
                : extractStagePropFromNarration(raw, { idPrefix: id });
            const proseRaw = extracted.text;
            const full = TAG_START.test(proseRaw) ? proseRaw : `${NARRATE_PREFILL} ${proseRaw}`;
            const voiceOpts = narrationOptionsForGm(ctx.gm);
            const parsed = parseNarration(full, {
                speakers: ctx.speakers ?? {},
                names: ctx.names ?? {},
                ...voiceOpts,
                asidesPerTurn: Math.min(NARRATION_LIMITS.asidesPerTurn, ctx.gm?.voiceSheet?.asides?.maxPerTurn ?? 1),
                characterAsidesPerTurn: NARRATION_LIMITS.characterAsidesPerTurn,
                epilogue,
                aliases: ctx.speakerAliases ?? {},
                silenced: ctx.silenced ?? [],
                writeForPlayer: Boolean(ctx.writeForPlayer),
                spoken: ctx.spoken ?? '',
            });
            if (!parsed.ok) throw new StepParseError(['no-narrate']);
            const lines = enforceHouseVoiceOnLines(parsed.lines, ctx.gm, {
                mood: ctx.ruling?.outcome ?? (ctx.dead ? 'death' : 'neutral'),
                epilogue,
                dead: Boolean(ctx.dead || ctx.ruling?.dead),
                seed: proseRaw.slice(0, 64),
            });
            return {
                ...parsed,
                lines,
                raw: proseRaw,
                ...(extracted.prop ? { prop: extracted.prop } : {}),
            };
        },
        validate(parsed, ctx = {}) {
            const result = verifyNarration(parsed, ctx);
            if (!result.ok && result.errors.length === 1 && result.errors[0] === 'persona-overreach') {
                const stripped = stripOverreachingPlayerLines(parsed, ctx);
                if (stripped) {
                    const recheck = verifyNarration(stripped, ctx);
                    if (recheck.ok) {
                        return {
                            ok: true,
                            value: stripped,
                            errors: [],
                            advisories: [...new Set([...recheck.advisories, 'persona-overreach-stripped'])],
                        };
                    }
                }
            }
            return { ok: result.ok, value: parsed, errors: result.errors, advisories: result.advisories };
        },
        repairHint(errors) {
            return repairHintFor(errors);
        },
        fallback(ctx) {
            const template = ctx.template ?? {};
            const lines = enforceHouseVoiceOnLines(templateLines(template.text), ctx.gm, {
                mood: ctx.ruling?.outcome ?? (ctx.dead ? 'death' : 'neutral'),
                epilogue,
                dead: Boolean(ctx.dead || ctx.ruling?.dead),
                seed: String(template.text ?? ''),
            });
            return { lines, epitaph: template.epitaph ?? null, flags: [] };
        },
        toDiff(value, ctx = {}) {
            const lines = value.lines ?? [];
            const diff = { lines, narration: plainNarration(lines, ctx.names ?? {}) };
            if (!epilogue && value?.prop) diff.prop = value.prop;
            if (epilogue) diff.epitaph = value.epitaph || ctx.template?.epitaph || '';
            return diff;
        },
    });
}
