// 'Polish the script after writing' (plan 2.2): the existing Proofreader and
// Dialogue Humaniser over a kamige's drafted words. They work on the same word
// slots as a revision, so ids, points, conditions and speakers cannot change.

import { dataBlock } from '../prompts/sanitise.js';
import { kamigeModule, kamigeProse, kamigeSpec, kamigeWords, slotsFor } from './build-kamige.js';
import { kamigeReviseModule, reviseMessages } from './build-revise.js';
import { HUMANISER_RULES, PROOFREADER_RULES } from './prose-polish.js';

/** The parts that are polished, and by whom, in order. */
export const POLISH_PASSES = Object.freeze({
    scenes: Object.freeze(['proofread']),
    testimonies: Object.freeze(['proofread', 'humanise']),
    script: Object.freeze(['proofread', 'humanise']),
});

const EDITORS = Object.freeze({
    proofread: {
        job: 'You are a prose editor. Go over the wording below once and mend only what breaks a rule.',
        rules: PROOFREADER_RULES,
    },
    humanise: {
        job: 'You are a dialogue editor. Go over only the words people say aloud and mend only what breaks a rule. Leave narration and everything else as it is.',
        rules: HUMANISER_RULES,
    },
});

const sameLine = (a, b) => a?.tag === b?.tag && (a?.speaker ?? null) === (b?.speaker ?? null) && (a?.expression ?? null) === (b?.expression ?? null);

function task(ctx, pass, part, step) {
    const editor = EDITORS[pass];
    return [
        `${editor.job} It is one part of a Boxes & Kitties kamige build: ${part}.`,
        'Code owns every mechanic; you change words only, in the slots listed. Keep what every slot means, every name, every fact, and what each answer or statement gives away. Never make a false statement true, or a true one false.',
        kamigeSpec(part, step).slots(ctx),
        `# The wording as it stands\n${dataBlock('current', JSON.stringify(kamigeWords(part, ctx, step)), { part })}`,
        editor.rules,
        'A list of lines comes back whole: the same number of lines in the same order, each with the same "tag", "speaker" and "expression". Only "text" may differ.',
        'Reply with one JSON object and nothing else. Give only the slots you changed; when nothing needs mending, "value" is {}.',
        '{ "value": { "<slot>": "<new wording>" } }',
    ].join('\n\n');
}

export function kamigePolishModule(pass, part, step) {
    const revise = kamigeReviseModule(part, step);
    const drafted = kamigeModule(part, step);
    return Object.freeze({
        ...revise,
        ...(typeof drafted.combineSoft === 'function' ? { combineSoft: drafted.combineSoft } : {}),
        id: pass,
        sourceTemplateId: `bk-build-${pass}`,
        buildMessages: ctx => reviseMessages(ctx, task({ ...ctx, again: true }, pass, part, step), kamigeProse(part)),
        validate(parsed, ctx) {
            const raw = parsed?.value;
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                return { ok: false, value: null, errors: ['value:missing'], advisories: [] };
            }
            const value = { ...raw };
            const kept = [];
            for (const slot of slotsFor(part, { ...ctx, again: true }, step)) {
                const lines = value[slot.key];
                if (lines === undefined) continue;
                if (!slot.speakers) {
                    if (pass === 'humanise' && !slot.spoken) {
                        delete value[slot.key];
                        kept.push(`kept-draft:${slot.key}`);
                    }
                    continue;
                }
                if (!Array.isArray(lines) || lines.length !== slot.now?.length || !lines.every((line, at) => sameLine(line, slot.now[at]))) {
                    delete value[slot.key];
                    kept.push(`kept-draft:${slot.key}`);
                } else {
                    value[slot.key] = lines.map((line, at) => ({ ...slot.now[at], text: pass === 'humanise' && line.tag !== 'say' ? slot.now[at].text : line.text }));
                }
            }
            const checked = revise.validate({ value, coverage: 'polished', questions: [], characterChecks: [] }, ctx);
            if (!checked.ok && checked.errors.every(error => error === 'value:unchanged')) {
                const empty = part === 'script' ? { scenes: {}, earlyEndings: {}, hearts: {} } : part === 'talks' ? {} : ctx.build.parts[part].value;
                return { ok: true, value: { value: empty, coverage: '', questions: [], characterChecks: [] }, advisories: kept };
            }
            return checked.ok ? { ...checked, advisories: [...(checked.advisories ?? []), ...kept] } : checked;
        },
    });
}
