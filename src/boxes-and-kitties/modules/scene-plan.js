// Careful profile only: plans the beats of a turn before the narration call.
// A missing or broken plan is harmless; the narration simply runs without it.

import { compilePrompt } from '../prompts/compiler.js';
import { sanitiseText } from '../prompts/sanitise.js';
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

export default Object.freeze({
    id: 'scene-plan',
    sourceTemplateId: 'bk-scene-plan',
    sourceTemplateVersion: 1,
    role: 'architect',
    maxTokens: 200,
    buildMessages(ctx) {
        return compilePrompt({
            moduleId: 'scene-plan',
            campaign: ctx.campaign,
            world: ctx.world,
            history: ctx.history,
            persona: ctx.persona,
            evidence: ctx.evidence ?? null,
            ruling: ctx.ruling,
            spoken: ctx.spoken ?? '',
            lastWords: Boolean(ctx.lastWords),
            task: TASK,
            prefill: '-',
            budget: ctx.budget,
        });
    },
    parse(text) {
        const raw = String(text ?? '');
        const full = /^\s*(?:[-*\u2022]|\d+[.)])\s/.test(raw) ? raw : `- ${raw.replace(/^\s*/, '')}`;
        const beats = full.split('\n')
            .map(line => line.match(BEAT_LINE)?.[1] ?? '')
            .map(beat => sanitiseText(beat, { max: BEAT_CHARS, stripInstructions: true }))
            .filter(Boolean)
            .slice(0, MAX_BEATS);
        if (beats.length < 2) throw new StepParseError(['too-few-beats']);
        return { beats };
    },
    validate(parsed, ctx = {}) {
        const errors = [];
        if ((ctx.bad || ctx.death) && parsed.beats.some(beat => SOFTENING.test(beat))) errors.push('softened');
        return { ok: errors.length === 0, value: parsed, errors };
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
        return { beats: value.beats ?? [] };
    },
});
