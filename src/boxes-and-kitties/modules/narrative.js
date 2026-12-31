// Shared shape of the three story-telling modules (narration, opening,
// epilogue). Each one follows the module contract in plan 5.5: build the
// messages through the compiler, parse the line format, check it against the
// ruling, and fall back to the deterministic template when the model fails.

import { compilePrompt } from '../prompts/compiler.js';
import { enforceHouseVoiceOnLines, houseVoiceMood, narrationOptionsForGm } from '../prompts/house-voice.js';
import { NARRATION_LIMITS, parseNarration, plainNarration } from '../prompts/narration-format.js';
import { findPersonaOverreachLines } from '../narration-verify.js';
import { narrativePolicy, policyInstruction, shortfallErrors, shortfallOf } from '../narrative-policy.js';
import { castShown, missingMains } from '../scene-cast.js';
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

const POLICY_KINDS = Object.freeze({ narration: 'turn', opening: 'opening', 'battle-narration': 'battle', epilogue: 'epilogue' });

/** The narrative policy for one call of a narrator module. */
export function policyForCall(promptModuleId, ctx = {}) {
    return narrativePolicy({
        kind: POLICY_KINDS[promptModuleId] ?? 'turn',
        story: ctx.story ?? null,
        personaMode: ctx.personaMode ?? (ctx.writeForPlayer ? 'brief' : 'off'),
        piece: ctx.storyPiece ?? null,
    });
}

// A missing main is a soft miss judged by castMissing, never a hard failure.
function softenCast(result) {
    if (result.ok || !result.errors.includes('missing-main-character')) return result;
    const errors = result.errors.filter(error => error !== 'missing-main-character');
    return { ...result, ok: errors.length === 0, errors };
}

function castMissing(lines, ctx, kind) {
    const aliases = ctx.speakerAliases ?? {};
    if (kind === 'opening') {
        const cast = ctx.openingCast ?? [];
        const { seen } = castShown(lines, cast, { aliases });
        return cast.filter(member => !seen.includes(member.id));
    }
    return kind === 'turn' ? missingMains(lines, ctx.sceneCast, { kind, aliases }) : [];
}

function planNote(plan) {
    const beats = Array.isArray(plan?.beats) ? plan.beats : [];
    if (!beats.length) return '';
    return ['Follow this scene plan for order and focus:', ...beats.map((beat, index) => `${index + 1}. ${beat}`)].join('\n');
}

// Steps that read the <character_sheet> block (plan 8.8); the opening and the epilogue do not.
const SHEET_PROMPTS = new Set(['narration', 'battle-narration']);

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
        policy(ctx = {}) {
            return policyForCall(promptModuleId, ctx);
        },
        buildMessages(ctx) {
            const note = planNote(ctx.plan);
            const policy = policyForCall(promptModuleId, ctx);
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
                personaMode: policy.personaMode,
                style: ctx.style ?? '',
                prose: ctx.prose ?? null,
                story: ctx.story ?? null,
                dead: Boolean(ctx.death || ctx.dead || ctx.ruling?.dead),
                storyPiece: ctx.storyPiece ?? null,
                characterSheet: SHEET_PROMPTS.has(promptModuleId) ? ctx.characterSheet ?? '' : '',
                allowNames: ctx.allowNames ?? [],
                tropeGuardText: ctx.tropeGuardText ?? '',
                limits: ctx.limits ?? null,
                orchestration: ctx.orchestration ?? 'swift',
                task: [typeof task === 'function' ? task(ctx, policy) : task, policyInstruction(policy), note].filter(Boolean).join('\n\n'),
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
            const policy = policyForCall(promptModuleId, ctx);
            const parsed = parseNarration(full, {
                speakers: ctx.speakers ?? {},
                names: ctx.names ?? {},
                ...voiceOpts,
                asidesPerTurn: NARRATION_LIMITS.asidesPerTurn,
                characterAsidesPerTurn: NARRATION_LIMITS.characterAsidesPerTurn,
                epilogue,
                aliases: ctx.speakerAliases ?? {},
                silenced: ctx.silenced ?? [],
                writeForPlayer: Boolean(ctx.writeForPlayer),
                spoken: ctx.spoken ?? '',
                newSpeakers: ctx.newSpeakers === true,
                establishedNames: ctx.establishedNames,
                maxChars: policy.maxChars,
                maxLines: policy.maxLines,
                playerLinesPerTurn: policy.playerLineLimit || NARRATION_LIMITS.playerLinesPerTurn,
                playerLineChars: policy.playerLineChars,
            });
            if (!parsed.ok) throw new StepParseError(['no-narrate']);
            const lines = enforceHouseVoiceOnLines(parsed.lines, ctx.gm, {
                ...houseVoiceMood(ctx),
                epilogue,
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
            const policy = policyForCall(promptModuleId, ctx);
            const checkCtx = { ...ctx, maxChars: policy.maxChars };
            let result = softenCast(verifyNarration(parsed, checkCtx));
            let value = parsed;
            let advisories = result.advisories;
            if (!result.ok && result.errors.length === 1 && result.errors[0] === 'persona-overreach') {
                const stripped = stripOverreachingPlayerLines(parsed, checkCtx);
                const recheck = stripped ? softenCast(verifyNarration(stripped, checkCtx)) : null;
                if (recheck?.ok) {
                    result = recheck;
                    value = stripped;
                    advisories = [...new Set([...recheck.advisories, 'persona-overreach-stripped'])];
                }
            }
            if (!result.ok) return { ok: false, value: parsed, errors: result.errors, advisories: result.advisories };
            // A draft short of the chosen length or dialogue floor, or one that leaves out a
            // main who is due, is still a valid story: it earns one targeted repair, then
            // stands with a visible shortfall note and the miss on record.
            const shortfall = shortfallOf(value.lines, policy);
            const missing = ctx.death ? [] : castMissing(value.lines, ctx, policy.kind);
            if (shortfall || missing.length) {
                return {
                    ok: false,
                    soft: true,
                    value,
                    errors: [...shortfallErrors(shortfall), ...(missing.length ? ['missing-main-character'] : [])],
                    advisories,
                    shortfall,
                    missing: missing.map(member => member.name),
                };
            }
            return { ok: true, value, errors: [], advisories };
        },
        repairHint(errors, verdict = null) {
            const names = verdict?.missing ?? [];
            const hint = repairHintFor(errors);
            return names.length ? `${hint}\nMain characters to bring in by name, each with a spoken line or a clear action: ${names.join(', ')}.` : hint;
        },
        fallback(ctx) {
            const template = ctx.template ?? {};
            const lines = enforceHouseVoiceOnLines(templateLines(template.text), ctx.gm, {
                ...houseVoiceMood(ctx),
                epilogue,
                seed: String(template.text ?? ''),
            });
            return { lines, epitaph: template.epitaph ?? null, flags: [] };
        },
        toDiff(value, ctx = {}) {
            const names = ctx.names ?? {};
            const lines = (value.lines ?? []).map(line => {
                if ((line?.tag === 'say' || line?.tag === 'aside') && line.speaker && !line.speakerName && names[line.speaker]) {
                    return { ...line, speakerName: names[line.speaker] };
                }
                return line;
            });
            const diff = { lines, narration: plainNarration(lines, names) };
            if (!epilogue && value?.prop) diff.prop = value.prop;
            if (epilogue) diff.epitaph = value.epitaph || ctx.template?.epitaph || '';
            return diff;
        },
    });
}
