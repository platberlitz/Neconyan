// Careful profile only: plans the beats of a turn before the narration call.
// A missing or broken plan is harmless; the narration simply runs without it.
// When the turn goes on to new choices, the plan also reports where the scene
// will stand as soft-state lines (bk.soft/1), which code bounds like any other.

import { compilePrompt } from '../prompts/compiler.js';
import { sanitiseText } from '../prompts/sanitise.js';
import { exitsLine, isSoftKeyLine, parseSoftLines, softFormatLines, validateSoftDiff } from '../soft-state.js';
import { StepParseError } from './narrative.js';

const MAX_BEATS = 5;
const BEAT_CHARS = 160;
const BEAT_LINE = /^\s*(?:[-*\u2022]|\d+[.)])\s+(.+)$/;
const SOFTENING = /\b(?:escape[sd]? unharmed|manage[sd]? after all|survive[sd]?|rescue[sd]?|saved)\b/i;

const TASK = [
    'Plan this turn before it is written. List three to five beats in order, one per line, each starting with "- ".',
    'Each beat is one short sentence: what happens, never how the dice fell.',
    'The beats must arrive at exactly the result the RULING states.',
].join('\n');

function task(ctx) {
    const bounds = ctx.bounds;
    if (!bounds?.state) return TASK;
    return [
        TASK,
        'After the beats, add one `key: value` line (no dash) for each of these keys that applies where the scene ends:',
        ...softFormatLines(),
        exitsLine(bounds.state, bounds.world),
    ].join('\n');
}

export default Object.freeze({
    id: 'scene-plan',
    sourceTemplateId: 'bk-scene-plan',
    sourceTemplateVersion: 1,
    role: 'architect',
    maxTokens: 280,
    buildMessages(ctx) {
        return compilePrompt({
            moduleId: 'scene-plan',
            campaign: ctx.campaign,
            world: ctx.world,
            history: ctx.history,
            persona: ctx.persona,
            guests: ctx.guests ?? null,
            evidence: ctx.evidence ?? null,
            ruling: ctx.ruling,
            spoken: ctx.spoken ?? '',
            lastWords: Boolean(ctx.lastWords),
            story: ctx.story ?? null,
            dead: Boolean(ctx.death || ctx.dead || ctx.ruling?.dead),
            task: task(ctx),
            prefill: '-',
            budget: ctx.budget,
        });
    },
    parse(text) {
        const raw = String(text ?? '');
        const full = /^\s*(?:[-*\u2022]|\d+[.)])\s/.test(raw) ? raw : `- ${raw.replace(/^\s*/, '')}`;
        const lines = full.split('\n');
        const softLines = lines.filter(isSoftKeyLine);
        const beats = lines.filter(line => !isSoftKeyLine(line))
            .map(line => line.match(BEAT_LINE)?.[1] ?? '')
            .map(beat => sanitiseText(beat, { max: BEAT_CHARS, stripInstructions: true }))
            .filter(Boolean)
            .slice(0, MAX_BEATS);
        if (beats.length < 2) throw new StepParseError(['too-few-beats']);
        const soft = softLines.length ? parseSoftLines(softLines.join('\n')) : null;
        return soft?.found ? { beats, softRaw: soft.raw } : { beats };
    },
    validate(parsed, ctx = {}) {
        const errors = [];
        if ((ctx.bad || ctx.death) && parsed.beats.some(beat => SOFTENING.test(beat))) errors.push('softened');
        const value = { beats: parsed.beats };
        const advisories = [];
        // Soft lines never fail a plan: fields outside their bounds are simply dropped.
        if (parsed.softRaw && ctx.bounds?.state) {
            const checked = validateSoftDiff(parsed.softRaw, ctx.bounds);
            if (checked.fields) value.soft = checked.value;
            advisories.push(...checked.dropped.map(key => `dropped:${key}`));
        }
        return { ok: errors.length === 0, value, errors, advisories };
    },
    repairHint(errors) {
        return [
            'Write the plan again as three to five lines, each starting with "- ".',
            errors.includes('softened') ? 'The RULING is a failure; the beats must end in that failure, with no escape.' : '',
        ].filter(Boolean).join('\n');
    },
    fallback() {
        return { beats: [] };
    },
    toDiff(value) {
        return { beats: value.beats ?? [], soft: value.soft ?? null };
    },
});
