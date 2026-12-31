// Optional Trope Guard post-narration Verdict check and opt-in 1-pass auto-rewrite.
// Always re-runs Layer A mechanical verification and dialogue preservation after
// any rewrite so a trope fix can never soften a failed roll or break an invariant.

import {
    TROPE_GUARD_NOTE_INSTRUCTION,
    normalizeTropeGuardRewriteOutput,
    parseTropeGuardTags,
    parseTropeGuardVerdict,
} from '../../../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import { NO_HANDOVER } from '../prompts/no-handover.js';
import { parseNarration, renderLines } from '../prompts/narration-format.js';
import { parseLimitsFor } from '../narrative-policy.js';
import { stripOverreachingPlayerLines } from './narrative.js';
import { verifyNarration } from '../narration-verify.js';
import { storyEditorBlock } from '../prompts/story-controls.js';
import { normaliseTropeGuardSettings, resolveTropeTags } from '../prompts/trope-guard.js';
import { preservesAsideSpeakers, preservesSpokenSpeakers, spokenSpeakerSequence } from './prose-polish.js';
import { runBkModelStep } from '../run-step.js';

const SECTION_RE = /^[ \t]*(?:#{1,6}[ \t]+)?(?:[-*+][ \t]+)?(?:\*\*|__)?[ \t]*(verdict|caught|at risk|fresh pivots)[ \t]*(?::[ \t]*(?:\*\*|__)|(?:\*\*|__)[ \t]*:|:)[ \t]*(.*)$/i;
const EMPTY_LIST_RE = /^(?:none|nothing|n\/a|na|no|-+|clear|none caught|no tropes?)\.?$/i;

function cleanSectionItems(lines) {
    const items = [];
    const seen = new Set();
    for (const raw of lines) {
        const cleaned = String(raw ?? '')
            .replaceAll(/[*_`]/g, '')
            .replace(/^\s*(?:[-*+\u2022]|\d{1,3}[.)])\s+/, '')
            .replace(/\s+/g, ' ')
            .trim();
        if (!cleaned || EMPTY_LIST_RE.test(cleaned)) continue;
        const key = cleaned.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(cleaned);
    }
    return items;
}

export function parseTropeGuardReport(text = '') {
    const raw = String(text ?? '').replaceAll(/\r\n?/g, '\n').trim();
    const { verdict, caught } = parseTropeGuardVerdict(raw);
    const atRiskLines = [];
    const pivotLines = [];
    let section = '';
    for (const line of raw.split('\n')) {
        const match = line.match(SECTION_RE);
        if (match) {
            section = match[1].toLowerCase();
            const rest = match[2].trim();
            if (section === 'at risk' && rest) atRiskLines.push(...parseTropeGuardTags(rest));
            else if (section === 'fresh pivots' && rest) pivotLines.push(rest);
            continue;
        }
        if (!line.trim()) continue;
        if (section === 'at risk') atRiskLines.push(...parseTropeGuardTags(line));
        else if (section === 'fresh pivots') pivotLines.push(line);
    }
    const finalVerdict = verdict || (caught.length ? 'slipped' : 'clear');
    return {
        verdict: finalVerdict,
        caught: caught.slice(0, 8),
        atRisk: cleanSectionItems(atRiskLines).slice(0, 6),
        pivots: cleanSectionItems(pivotLines).slice(0, 4),
    };
}

export function sanitiseTropeGuardResult(value) {
    if (!value || typeof value !== 'object') return null;
    const verdict = ['slipped', 'close', 'clear'].includes(value.verdict) ? value.verdict : '';
    if (!verdict) return null;
    const listOf = (arr, limit) => (Array.isArray(arr) ? arr : [])
        .map(item => String(item ?? '').trim().slice(0, 240))
        .filter(Boolean)
        .slice(0, limit);
    return {
        verdict,
        caught: listOf(value.caught, 8),
        atRisk: listOf(value.atRisk, 6),
        pivots: listOf(value.pivots, 4),
        rewritten: value.rewritten === true,
        rewriteFailed: value.rewriteFailed === true,
    };
}

const TROPE_CHECK_SYSTEM = [
    'You are Trope Guard for a tabletop Visual Novel scene.',
    'Review the latest narrated scene against the player\'s listed tropes to avoid.',
    'Judge strictly on what is actually written in the scene: do not invent tropes that are not on the list, and do not mark a trope Slipped unless the scene genuinely used it.',
    '',
    TROPE_GUARD_NOTE_INSTRUCTION,
    'Keep each field concise and direct. Do not add code fences or extra headings.',
].join('\n');

export const tropeCheckModule = {
    id: 'trope-check',
    maxTokens: 420,
    temperature: 0.15,
    buildMessages({ draftText, tropes, pcName }) {
        const list = tropes.map(tag => `- ${tag}`).join('\n');
        return {
            messages: [
                { role: 'system', content: TROPE_CHECK_SYSTEM },
                {
                    role: 'user',
                    content: [
                        pcName ? `Player character: ${pcName}` : '',
                        `[Trope Guard List]\n${list}`,
                        `Latest scene:\n<scene>\n${draftText}\n</scene>`,
                    ].filter(Boolean).join('\n\n'),
                },
            ],
            prefill: '',
        };
    },
    parse(text) {
        const parsed = parseTropeGuardReport(text);
        if (!parsed.verdict) throw new Error('Could not read a Trope Guard verdict.');
        return parsed;
    },
    validate(value) {
        return value && ['slipped', 'close', 'clear'].includes(value.verdict)
            ? { ok: true, errors: [], advisories: [] }
            : { ok: false, errors: [{ code: 'bad-verdict', detail: 'Invalid Trope Guard verdict.' }], advisories: [] };
    },
    fallback() {
        return null;
    },
};

function checkPreservedDialogue(beforeLines, afterLines) {
    const beforeSpoken = spokenSpeakerSequence(beforeLines);
    const afterSpoken = spokenSpeakerSequence(afterLines);
    if (beforeSpoken.length > 0 && afterSpoken.length < beforeSpoken.length) {
        return { ok: false, code: 'dialogue-dropped', detail: 'Trope rewrite dropped spoken dialogue lines.' };
    }
    if (!preservesSpokenSpeakers(beforeLines, afterLines)) {
        return { ok: false, code: 'polish-reassigned-speaker', detail: 'Trope rewrite changed a speaker id or reassigned spoken dialogue.' };
    }
    if (!preservesAsideSpeakers(beforeLines, afterLines)) {
        return { ok: false, code: 'polish-reassigned-aside', detail: 'Trope rewrite changed a speaker id or reassigned an aside.' };
    }
    return { ok: true };
}

export const tropeRewriteModule = {
    id: 'trope-rewrite',
    maxTokens: 900,
    temperature: 0.35,
    buildMessages({ draftText, caught, tropes, report, ctx }) {
        const targets = caught.length ? caught : tropes;
        const rulingLines = [];
        if (ctx?.ruling?.outcome) rulingLines.push(`Settled outcome: ${ctx.ruling.outcome}`);
        if (ctx?.ruling?.mustShow?.length) rulingLines.push(`Must depict: ${ctx.ruling.mustShow.join('; ')}`);
        const system = [
            'You revise one Boxes & Kitties Visual Novel scene so it stays free of the tropes the player asked to avoid.',
            `[Tropes to remove from this scene]\n${targets.map(tag => `- ${tag}`).join('\n')}`,
            `[Full trope list to keep out]\n${tropes.map(tag => `- ${tag}`).join('\n')}`,
            'Rules:',
            '- Rewrite only the moments that use the slipped tropes, replacing each with a fresh, specific, grounded alternative that fits these characters.',
            '- Preserve the exact tagged line format (@narrate:, @say speakerId (expression):, @aside:, @aside speakerId (expression):, @epitaph:) and keep every speakerId intact (including @say pc for the player character and character @aside speakerIds). NEVER change speaker IDs or move spoken lines into @narrate:.',
            '- Preserve all settled mechanical outcomes, injuries, costs, failures, deaths, facts, point of view, and tense. Never soften a failure or invent a roll.',
            '- Preserve dialogue function through replacement: never drop @say lines.',
            `- ${NO_HANDOVER}`,
            '- Output only the complete rewritten tagged scene, with no commentary, headings, or code fences.',
        ].join('\n\n');
        const storyGuide = storyEditorBlock(ctx?.story, {
            dead: Boolean(ctx?.death || ctx?.dead || ctx?.ruling?.dead),
            editor: 'trope-rewrite',
        });
        const user = [
            storyGuide,
            rulingLines.length ? `Settled mechanical truth:\n${rulingLines.join('\n')}` : '',
            report?.pivots?.length ? `Suggested fresh pivots:\n${report.pivots.map(p => `- ${p}`).join('\n')}` : '',
            `Scene to rewrite:\n<scene>\n${draftText}\n</scene>`,
        ].filter(Boolean).join('\n\n');
        return {
            messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
            ],
            prefill: '',
        };
    },
    parse(text, { ctx }) {
        const cleaned = normalizeTropeGuardRewriteOutput(text);
        if (!cleaned) throw new Error('Empty trope rewrite reply.');
        const parsed = parseNarration(cleaned, {
            speakers: ctx?.speakers ?? {},
            names: ctx?.names ?? {},
            aliases: ctx?.speakerAliases ?? {},
            silenced: ctx?.silenced ?? [],
            newSpeakers: ctx?.newSpeakers === true,
            establishedNames: ctx?.establishedNames,
            writeForPlayer: Boolean(ctx?.writeForPlayer),
            spoken: ctx?.spoken ?? '',
            ...parseLimitsFor(ctx),
        });
        if (!parsed.lines.length) throw new Error('Trope rewrite produced no tagged lines.');
        const stripped = !ctx?.writeForPlayer ? stripOverreachingPlayerLines(parsed, ctx) : null;
        return stripped ?? parsed;
    },
    validate(parsed, { ctx, originalLines }) {
        const guarded = (!ctx?.writeForPlayer ? stripOverreachingPlayerLines(parsed, ctx) : null) ?? parsed;
        const check = verifyNarration(guarded, ctx);
        if (!check.ok) return check;
        const dialogueCheck = checkPreservedDialogue(originalLines, guarded.lines);
        if (!dialogueCheck.ok) {
            return {
                ok: false,
                errors: [{ code: dialogueCheck.code, detail: dialogueCheck.detail }],
                advisories: check.advisories,
            };
        }
        return check;
    },
    fallback({ originalValue }) {
        return originalValue;
    },
};

/**
 * Runs optional post-narration Trope Guard verdict check (and at most 1 opt-in
 * auto-rewrite pass when verdict is Slipped, guarded by Layer A verification).
 */
export async function applyTropeGuard(jobContext, { artifact, ctx, binding, generate, namespace }) {
    const value = artifact?.value;
    if (!artifact || artifact.source === 'fallback' || !value) return artifact;
    const settings = normaliseTropeGuardSettings(ctx?.tropeGuard);
    if (!settings.enabled || settings.mode !== 'prevent-and-check') return artifact;
    const pcName = ctx?.persona?.name || ctx?.state?.sheet?.name || '';
    const tropes = resolveTropeTags(settings.tropes, pcName);
    if (!tropes.length) return artifact;

    const lines = Array.isArray(value.lines) && value.lines.length
        ? value.lines
        : (value.plain ? [{ tag: 'narrate', text: String(value.plain) }] : []);
    const draftText = renderLines(lines);
    if (!draftText) return artifact;

    jobContext.onStep?.({
        step: 'trope-check',
        phase: 'polishing',
        label: 'Checking story craft...',
    });

    let checkRes;
    try {
        checkRes = await runBkModelStep(jobContext, {
            module: tropeCheckModule,
            ctx: { draftText, tropes, pcName },
            binding,
            namespace,
            generate,
            allowRetry: false,
            countFallback: false,
        });
    } catch (error) {
        if (jobContext?.signal?.aborted || error?.code === 'CAMPAIGN_FENCED') throw error;
        const reason = error?.name === 'AbortError' ? 'timeout' : (error?.message || 'error');
        return {
            ...artifact,
            advisories: [...(artifact.advisories ?? []), `Optional trope guard check skipped (${reason}); kept primary narration.`],
        };
    }

    if (checkRes.source === 'fallback' || !checkRes.value) {
        return artifact;
    }

    const report = sanitiseTropeGuardResult({
        ...checkRes.value,
        rewritten: false,
        rewriteFailed: false,
    });
    if (!report) return artifact;

    if (report.verdict !== 'slipped' || !settings.autoRewrite) {
        return { ...artifact, tropeGuard: report };
    }

    jobContext.onStep?.({
        step: 'trope-rewrite',
        phase: 'polishing',
        label: 'Steering past a trope...',
    });

    let rewriteRes;
    try {
        rewriteRes = await runBkModelStep(jobContext, {
            module: tropeRewriteModule,
            ctx: {
                draftText,
                caught: report.caught,
                tropes,
                report,
                ctx,
                originalLines: lines,
                originalValue: value,
            },
            binding,
            namespace,
            generate,
            allowRetry: false,
            countFallback: false,
        });
    } catch (error) {
        if (jobContext?.signal?.aborted || error?.code === 'CAMPAIGN_FENCED') throw error;
        const reason = error?.name === 'AbortError' ? 'timeout' : (error?.message || 'error');
        return {
            ...artifact,
            advisories: [...(artifact.advisories ?? []), `Optional trope guard rewrite skipped (${reason}); kept primary narration.`],
            tropeGuard: { ...report, rewritten: false, rewriteFailed: true },
        };
    }

    if (rewriteRes.source === 'fallback' || !rewriteRes.value?.lines?.length) {
        return {
            ...artifact,
            tropeGuard: { ...report, rewritten: false, rewriteFailed: true },
        };
    }

    try {
        const guarded = (!ctx?.writeForPlayer ? stripOverreachingPlayerLines(rewriteRes.value, ctx) : null) ?? rewriteRes.value;
        const check = verifyNarration(guarded, ctx);
        if (!check.ok || !checkPreservedDialogue(lines, guarded.lines).ok) {
            return {
                ...artifact,
                tropeGuard: { ...report, rewritten: false, rewriteFailed: true },
            };
        }

        const plain = guarded.plain || guarded.lines.map(line => line.text).join('\n\n');
        return {
            ...artifact,
            value: {
                ...value,
                plain,
                lines: guarded.lines,
                epitaph: guarded.epitaph ?? value.epitaph ?? null,
            },
            tropeGuard: { ...report, rewritten: true, rewriteFailed: false },
        };
    } catch (error) {
        if (jobContext?.signal?.aborted || error?.code === 'CAMPAIGN_FENCED') throw error;
        const reason = error?.message || 'error';
        return {
            ...artifact,
            advisories: [...(artifact.advisories ?? []), `Optional trope guard rewrite skipped (${reason}); kept primary narration.`],
            tropeGuard: { ...report, rewritten: false, rewriteFailed: true },
        };
    }
}
