// Post-narration Proofreader (tpl-proofreader v5 parity) and Dialogue Humaniser
// (tpl-dialogue-humaniser v2 parity) passes for Boxes & Kitties.
//
// Locked Q2 defaults:
// - polishMode 'auto': Off on Swift, Proofreader On on Careful.
// - Explicit overrides: 'off' | 'proofreader' | 'dialogue' | 'both'.
// - Dialogue function is preserved through replacement (never silently drop lines).
// - Every polish pass is re-verified against Layer A mechanical invariants
//   (verifyNarration) and falls back to the last valid draft on any violation.

import { NO_HANDOVER } from '../prompts/no-handover.js';
import { normaliseProseSettings, PROSE_DEFAULTS, storyLanguageDirective } from '../prompts/banned-names.js';
import { storyEditorBlock } from '../prompts/story-controls.js';
import { enforceHouseVoiceOnLines, gmAppearanceDirective, houseVoiceMood, houseVoicePolicy, narrationOptionsForGm } from '../prompts/house-voice.js';
import { NARRATION_LIMITS, parseNarration, plainNarration, renderLines } from '../prompts/narration-format.js';
import { parseLimitsFor } from '../narrative-policy.js';
import { runBkModelStep } from '../run-step.js';
import { verifyNarration } from '../narration-verify.js';
import { NARRATE_PREFILL, StepParseError, stripOverreachingPlayerLines } from './narrative.js';

const TAG_START = /^\s*@[a-z]+\b/i;

export const POLISH_STEP_LABELS = Object.freeze({
    proofread: 'Proofreading prose...',
    humanise: 'Tightening dialogue...',
});

export function formatTaggedLines(lines) {
    return renderLines(Array.isArray(lines) ? lines : []);
}

export function spokenSpeakerSequence(lines) {
    return (Array.isArray(lines) ? lines : [])
        .filter(line => line?.tag === 'say' || line?.tag === 'player')
        .map(line => (line.tag === 'player' ? 'player:pc' : `say:${String(line.speaker ?? '')}`));
}

export function preservesSpokenSpeakers(beforeLines, afterLines) {
    const before = spokenSpeakerSequence(beforeLines);
    const after = spokenSpeakerSequence(afterLines);
    if (before.length !== after.length) return false;
    for (let i = 0; i < before.length; i += 1) {
        if (before[i] !== after[i]) return false;
    }
    return true;
}

export function asideSpeakerSequence(lines) {
    return (Array.isArray(lines) ? lines : [])
        .filter(line => line?.tag === 'aside')
        .map(line => `aside:${String(line.speaker ?? '')}`);
}

export function preservesAsideSpeakers(beforeLines, afterLines) {
    const before = asideSpeakerSequence(beforeLines);
    const after = asideSpeakerSequence(afterLines);
    if (before.length !== after.length) return false;
    for (let i = 0; i < before.length; i += 1) {
        if (before[i] !== after[i]) return false;
    }
    return true;
}

/**
 * The accepted draft with only its spoken @say text taken from the edit, or
 * null when the edit changed the ordered tag, speaker or expression layout.
 * Narration, asides, player lines, the epitaph and the prop stay verbatim.
 */
export function mergeSpokenEdits(draft, editedLines) {
    const before = Array.isArray(draft?.lines) ? draft.lines : [];
    const after = Array.isArray(editedLines) ? editedLines : [];
    if (before.length !== after.length) return null;
    const lines = [];
    for (let i = 0; i < before.length; i += 1) {
        const was = before[i];
        const now = after[i];
        if (was?.tag !== now?.tag || (was.speaker ?? null) !== (now.speaker ?? null) || (was.expression ?? null) !== (now.expression ?? null)) return null;
        const text = was.tag === 'say' && String(now.text ?? '').trim() ? now.text : was.text;
        lines.push({ ...was, text });
    }
    const chars = lines.reduce((sum, line) => sum + String(line.text ?? '').length, 0);
    return { ...draft, ok: true, lines, chars };
}

/**
 * Resolves which post-narration polish passes should run.
 * Locked Q2 default ('auto'): Off on Swift, Proofreader On on Careful.
 */
export function resolvePolishPasses({ prose: proseInput = PROSE_DEFAULTS, orchestration = 'swift', lines = [] } = {}) {
    const prose = normaliseProseSettings(proseInput);
    const hasDialogue = Array.isArray(lines) && lines.some(line => line.tag === 'say' || line.tag === 'player');
    let mode = prose.polishMode;
    if (mode === 'auto') {
        mode = orchestration === 'careful' ? 'proofreader' : 'off';
    }
    if (mode === 'off') return [];
    if (mode === 'proofreader') return ['proofreader'];
    if (mode === 'dialogue') return hasDialogue ? ['dialogue'] : [];
    if (mode === 'both') return hasDialogue ? ['proofreader', 'dialogue'] : ['proofreader'];
    return [];
}

const PROOFREADER_SYSTEM_PROMPT = [
    'You are a prose editor for a tabletop visual novel. Edit the draft tagged narration below.',
    'Output ONLY the revised tagged lines. No commentary, no markdown fences, no preamble.',
    '',
    '# Format lock',
    '- Preserve the tagged line format exactly: @narrate:, @say <speakerId> (<expression>):, @aside:, @aside <speakerId> (<expression>):, @epitaph:.',
    '- NEVER change any speakerId, reassign a line or @aside to another speaker (or strip a speakerId off a character @aside), or convert @say (including @say pc for the player character) into @narrate:.',
    '- Keep every speakerId and expression tag intact; tighten wording only in place.',
    '- Never drop a @say or @aside line or make following dialogue incoherent.',
    '',
    '# Priority: Preserve Function, Replace Wording',
    'Never fix a problem by silently deleting a line or beat that later lines depend on. If a line expresses incredulity, shock, timing, or a reaction using a banned cliché ("A beat.", "You did what?", echoing the prior line), REPLACE it with a fresh, context-appropriate line or physical action that carries the same narrative weight.',
    '',
    '# Protected (NEVER alter)',
    '- Every settled ruling, roll outcome, cost, injury, death, clue, item change, and mechanical fact in the RULING block.',
    '- Never soften a failure, undo harm, resurrect a dead character, or invent dice rolls or numbers.',
    '- Plot events, established character names, spatial layout, and who acts or speaks.',
    '- Non-standard dialect, deliberate slang, or speech rhythms.',
    '',
    '# Closing beat',
    NO_HANDOVER,
    '',
    '# Rules (32)',
    '## Dialogue',
    '1. Echoing: if a speaker repeats a phrase or word from the prior line as a question or "tastes" a word, replace the line with a fresh reaction carrying the same weight.',
    '2. Interrogation tropes: replace "Say that again.", "Are you sure?", "Wait, what?", "Let me get this straight" with a reaction grounded in the speaker.',
    '3. Meaningless emphasis: replace "That lands.", "That does it.", "Not a question.", "Let that hang." with an observable action or cut the filler.',
    '4. Stagey delivery: cut "no heat behind it", "no venom behind it", "matter-of-fact", "quietly, but not softly"; show tone in the wording itself.',
    '5. Generic nicknames: cut or replace unprompted "Gremlin", "Goblin", "Menace" unless established on the character.',
    '6. Broken dialogue splits: where one uninterrupted speech was split across two beats for a filler reaction, rejoin cleanly.',
    '7. Over-explained dialogue: cut narration that repeats what the spoken line already made clear.',
    '8. Sitcom banter and quips: ground sharp lines in actual character stakes rather than canned punchlines.',
    '',
    '## Action and Body',
    '9. Somatic tics: replace jaw tightening/working, mouths opening and closing, breath catching, whitening knuckles, burning cheeks with character-specific gestures or object handling.',
    '10. Abstract emotion labels: replace "anger flares", "relief washes over", "guilt settles" with physical posture, grip, gaze, or action.',
    '11. Animal vocalisations on humans: replace purring, chirping, growling on human characters (animals, cats, and demihumans keep species-fitting sounds).',
    '12. Audio formulas: replace "between an X and a Y", "half X, half Y", "strangled sound", "makes a X sound" with a concrete sound or breath.',
    '13. Stock timing beats: replace "A beat.", "A pause.", "Starts. Stops." with a specific physical movement, object sound, or pause tied to the room.',
    '14. Eyes and faces doing things: replace "really looks at", "your face is doing a thing", "eyes darken" with concrete gaze or expression detail.',
    '15. Romantic shorthand: replace possessive clichés ("Mine", forehead-touching defaults, "kisses like they X: Y and Z") with character-specific physical detail.',
    '16. Duplicate action: cut redundant second descriptions of the same movement.',
    '',
    '## Description and Style',
    '17. Generic atmosphere: replace ozone, sandalwood, cedar, cardamom, "dust motes", "metallic tang of X", "The room smells like X" with real material evidence of this place.',
    '18. Negation constructions: rewrite "not X, but Y", "not quite X", "doesn\'t just X, it Y", "they don\'t X" into direct positive statements.',
    '19. Stock similes: replace "like a physical blow", "like a stone into still water", "a promise and a threat" with plain, concrete effect.',
    '20. Imported specialist metaphors: cut accounting or architectural jargon ("account book", "files it away", "load-bearing") for non-specialists.',
    '21. Fragment chains: smooth artificial triplets ("Flat. Factual. Clinical.") into natural sentences.',
    '22. Rule-of-threes padding: trim padded three-item lists when one or two sharp details carry the image.',
    '23. Word-counting emphasis: cut "Three words.", "Two steps.", "One heartbeat." gimmicks.',
    '24. Floating "Somewhere, X...": keep sensory details anchored inside the present scene.',
    '25. Weather or grocery tone similes: cut comparisons of voices to dry toast, cold coffee, or weather fronts.',
    '26. Em dashes: replace any em dash with a comma, colon, semicolon, or regular spaced hyphen.',
    '27. Over-adverbial tags: replace redundant speech adverbs with stronger dialogue or physical beats.',
    '28. Passive haze: turn vague passive phrasing into direct active verbs where a clear actor exists.',
    '29. Repetition across adjacent sentences: vary repeated sentence openings and stray repeated nouns.',
    '30. Editorialising: cut narrator moralising or thematic summarising; keep the camera on concrete events.',
    '31. Consistency: preserve spatial positions, injuries, held items, and light sources.',
    '32. Handover cues: cut one from narration; reword one in a spoken line in place, for the same speaker.',
    '',
    '# Final check',
    'Honour any # House Game Master voice lock block in full (keep Beau kaomojis; never add kaomojis for Bella or Mecha-Kris).',
    'Verify all protected mechanical facts, speaker tags, and line coherence survived intact. Output ONLY the revised tagged lines.',
].join('\n');

const DIALOGUE_HUMANISER_SYSTEM_PROMPT = [
    'You are a dialogue editor for a tabletop visual novel. Edit ONLY the spoken @say lines in the tagged draft below.',
    'Output ONLY the revised tagged lines. No commentary, no markdown fences, no preamble.',
    '',
    '# Format lock',
    '- Leave every @narrate:, @aside:, @aside <speakerId> (<expression>):, and @epitaph: line completely untouched, word for word.',
    '- Keep every @say <speakerId> (<expression>): prefix (including @say pc for the player character) and line count intact; NEVER change speaker IDs or move spoken lines into @narrate:.',
    '- Replace weak dialogue in place; NEVER delete a @say line or leave later lines orphaned.',
    '',
    '# Protected (NEVER alter)',
    '- Every settled ruling, roll outcome, injury, death, clue, item, and mechanical fact.',
    '- Every @narrate:, @aside:, @aside <speakerId> (<expression>):, and @epitaph: line.',
    '- Character names, speaker IDs, expression tags, plot facts, and established secrets.',
    '- Any # House Game Master voice lock rule (preserve Beau kaomojis; never add kaomojis or emoticons for Bella or Mecha-Kris).',
    '',
    '# Closing beat',
    NO_HANDOVER,
    '',
    '# 20 Dialogue tests (apply to every @say line)',
    '## Sense',
    '1. Does the line answer what was actually said or happening?',
    '2. Would this character know what they just claimed?',
    '3. Does the line match their current physical state (winded, hurt, rushed, cautious)?',
    '4. Is the emotional turn earned by the scene rather than jumping too fast?',
    '',
    '## Spoken, not written',
    '5. Read aloud: cut essay syntax, nested clauses, and written-report phrasing.',
    '6. Use natural contractions and rhythm for the speaker\'s register.',
    '7. Cut neat aphorisms and bumper-sticker wisdom.',
    '8. Replace stiff formal transitions ("Furthermore", "Indeed", "Precisely so") unless that speaker truly talks that way.',
    '',
    '## Saying too much',
    '9. Cut exposition the listener already knows ("As you know, our guild...").',
    '10. Stop characters from narrating their own subtext or inner feelings verbatim.',
    '11. Trim over-explained plans when a sharp instruction or glance says it faster.',
    '12. Cut throat-clearing filler ("Well, you see...", "Look, here is the thing...") unless deliberate stalling.',
    '',
    '## Too performed',
    '13. Replace theatrical melodrama and speechifying with grounded pressure.',
    '14. Replace echoed lines from the prior speaker with a real response.',
    '15. Cut sitcom zingers and wink-at-the-camera banter.',
    '16. Replace stock interrogation lines ("Say that again.", "Let me get this straight.") with natural phrasing.',
    '',
    '## Voice fit',
    '17. Keep each speaker\'s diction distinct from other speakers on the page.',
    '18. Ground word choice in the speaker\'s work, age, and social standing.',
    '19. Keep urgency reflected in sentence length when danger is live.',
    '20. Avoid em dashes and canned clichés inside speech.',
    '',
    '# Final check',
    'Confirm every @narrate:, @aside:, and @epitaph: line is unchanged, every @say line has its exact tag, and no ruling fact shifted. Output ONLY the revised tagged lines.',
].join('\n');

/** The two editors' house rules without the tagged format around them, for wording that is not a turn. */
const rulesOf = (prompt, from) => prompt.slice(prompt.indexOf(from), prompt.indexOf('# Final check')).trim();
export const PROOFREADER_RULES = rulesOf(PROOFREADER_SYSTEM_PROMPT, '# Rules (32)');
export const HUMANISER_RULES = rulesOf(DIALOGUE_HUMANISER_SYSTEM_PROMPT, '# 20 Dialogue tests');

function rulingContextBlock(ctx) {
    if (!ctx) return '';
    if (ctx.ruling) {
        const r = ctx.ruling;
        const lines = [];
        if (r.outcome) lines.push(`Outcome: ${r.outcome}`);
        if (r.action) lines.push(`Action: ${r.action}`);
        if (Array.isArray(r.harms) && r.harms.length) lines.push(`Harm: ${r.harms.join('; ')}`);
        if (Array.isArray(r.gains) && r.gains.length) lines.push(`Gain: ${r.gains.join('; ')}`);
        if (Array.isArray(r.died) && r.died.length) lines.push(`Died: ${r.died.join(', ')}`);
        if (lines.length) return `# RULING (settled facts - never contradict or soften)\n${lines.join('\n')}`;
    }
    if (ctx.battleOutcome) {
        const b = ctx.battleOutcome;
        const lines = [b.summary, ...(b.mustShow ?? [])].filter(Boolean);
        if (lines.length) return `# BATTLE OUTCOME (settled facts - never contradict or soften)\n${lines.join('\n')}`;
    }
    return '';
}

function speakerDirectoryBlock(ctx) {
    const names = ctx?.names && typeof ctx.names === 'object' ? { ...ctx.names } : {};
    const pcName = String(names.pc || ctx?.persona?.name || ctx?.state?.sheet?.name || '').trim();
    if (pcName && !names.pc) names.pc = pcName;
    const entries = Object.entries(names).map(([id, label]) => (id === 'pc' ? `- pc: ${label} (player character)` : `- ${id}: ${label}`));
    if (!entries.length) return '';
    return `# Speakers\n${entries.join('\n')}`;
}

export function buildPolishUserMessage(draftText, ctx, editor = 'proofreader') {
    const parts = [];
    parts.push(`# Story language\n${storyLanguageDirective(ctx?.storyLanguage || ctx?.prose?.storyLanguage)}`);
    const policy = houseVoicePolicy(ctx?.gm);
    if (policy?.polishDirective) {
        parts.push(`# House Game Master voice lock\n${policy.polishDirective}`);
    }
    const appearance = gmAppearanceDirective(ctx?.gm);
    if (appearance) {
        parts.push(`# Game Master appearance on screen\n${appearance}`);
    }
    const storyGuide = storyEditorBlock(ctx?.story, {
        dead: Boolean(ctx?.death || ctx?.dead || ctx?.ruling?.dead),
        editor,
    });
    if (storyGuide) parts.push(storyGuide);
    const ruling = rulingContextBlock(ctx);
    if (ruling) parts.push(ruling);
    const speakers = speakerDirectoryBlock(ctx);
    if (speakers) parts.push(speakers);
    if (ctx?.spoken) parts.push(`# Player spoken line (settled)\n${ctx.spoken}`);
    parts.push(`# Draft tagged narration to edit\n${draftText}`);
    return parts.join('\n\n');
}

function parsePolished(rawText, ctx, epilogue) {
    const raw = String(rawText ?? '');
    const full = TAG_START.test(raw) ? raw : `${NARRATE_PREFILL} ${raw}`;
    const voiceOpts = narrationOptionsForGm(ctx.gm);
    let parsed = parseNarration(full, {
        speakers: ctx.speakers ?? {},
        names: ctx.names ?? {},
        ...voiceOpts,
        asidesPerTurn: NARRATION_LIMITS.asidesPerTurn,
        characterAsidesPerTurn: NARRATION_LIMITS.characterAsidesPerTurn,
        epilogue,
        aliases: ctx.speakerAliases ?? {},
        silenced: ctx.silenced ?? [],
        newSpeakers: ctx.newSpeakers === true,
        establishedNames: ctx.establishedNames,
        writeForPlayer: Boolean(ctx.writeForPlayer),
        spoken: ctx.spoken ?? '',
        ...parseLimitsFor(ctx),
    });
    if (!ctx.writeForPlayer) {
        const stripped = stripOverreachingPlayerLines(parsed, ctx);
        if (stripped) parsed = stripped;
    }
    if (parsed.ok) {
        const lines = enforceHouseVoiceOnLines(parsed.lines, ctx.gm, {
            ...houseVoiceMood(ctx),
            epilogue,
            seed: raw.slice(0, 64),
        });
        parsed = { ...parsed, lines };
    }
    return parsed;
}

function makePolishModule({ id, sourceTemplateId, systemPrompt, epilogue = false, preserveNonDialogue = false }) {
    return Object.freeze({
        id,
        sourceTemplateId,
        sourceTemplateVersion: 1,
        role: 'narrator',
        maxTokens: 900,
        buildMessages(ctx) {
            const editor = preserveNonDialogue ? 'dialogue' : 'proofreader';
            return {
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: buildPolishUserMessage(ctx.draftText, ctx, editor) },
                ],
                prefill: '',
            };
        },
        parse(text, ctx = {}) {
            const parsed = parsePolished(text, ctx, epilogue);
            if (!parsed.ok) throw new StepParseError(parsed.errors);
            return parsed;
        },
        validate(parsed, ctx = {}) {
            const verdict = verifyNarration(parsed, ctx);
            if (!verdict.ok) {
                return { ok: false, errors: verdict.errors };
            }
            const beforeLines = Array.isArray(ctx.draftLines) ? ctx.draftLines : [];
            const beforeSpoken = spokenSpeakerSequence(beforeLines);
            const afterSpoken = spokenSpeakerSequence(parsed.lines);
            // Dialogue function preservation: never silently wipe out spoken lines.
            if (beforeSpoken.length > 0 && afterSpoken.length === 0) {
                return { ok: false, errors: ['polish-dropped-dialogue'] };
            }
            if (preserveNonDialogue && afterSpoken.length < beforeSpoken.length) {
                return { ok: false, errors: ['humaniser-dropped-say'] };
            }
            if (!preservesSpokenSpeakers(beforeLines, parsed.lines)) {
                return { ok: false, errors: ['polish-reassigned-speaker'] };
            }
            if (!preservesAsideSpeakers(beforeLines, parsed.lines)) {
                return { ok: false, errors: ['polish-reassigned-aside'] };
            }
            if (preserveNonDialogue) {
                const beforeNonSay = beforeLines.filter(line => line.tag !== 'say' && line.tag !== 'player');
                const afterNonSay = parsed.lines.filter(line => line.tag !== 'say' && line.tag !== 'player');
                if (beforeNonSay.length !== afterNonSay.length) {
                    return { ok: false, errors: ['humaniser-altered-narration-count'] };
                }
                const merged = mergeSpokenEdits(ctx.draftParsed, parsed.lines);
                if (!merged) return { ok: false, errors: ['humaniser-altered-structure'] };
                const mergedVerdict = verifyNarration(merged, ctx);
                if (!mergedVerdict.ok) return { ok: false, errors: mergedVerdict.errors };
                return { ok: true, errors: [], verdict: mergedVerdict, value: merged };
            }
            return { ok: true, errors: [], verdict };
        },
        fallback(ctx) {
            return ctx.draftParsed;
        },
    });
}

export const proofreaderModule = makePolishModule({
    id: 'proofread',
    sourceTemplateId: 'bk-proofreader',
    systemPrompt: PROOFREADER_SYSTEM_PROMPT,
    preserveNonDialogue: false,
});

export const dialogueHumaniserModule = makePolishModule({
    id: 'humanise',
    sourceTemplateId: 'bk-dialogue-humaniser',
    systemPrompt: DIALOGUE_HUMANISER_SYSTEM_PROMPT,
    preserveNonDialogue: true,
});

/**
 * Runs enabled Proofreader and/or Dialogue Humaniser passes on a verified
 * model narration artifact ({ value, source, model, errors, advisories }).
 * Always re-runs Layer A mechanical checks via verifyNarration and keeps the
 * previous valid artifact untouched if any pass fails or breaks an invariant.
 */
export async function polishArtifact(jobContext, {
    artifact,
    ctx,
    binding,
    generate,
    namespace,
    orchestration = 'swift',
    epilogue = false,
} = {}) {
    if (!artifact || artifact.source === 'fallback' || !artifact.value?.lines?.length || !binding || typeof generate !== 'function') {
        return artifact;
    }
    const passes = resolvePolishPasses({
        prose: ctx?.prose,
        orchestration,
        lines: artifact.value.lines,
    });
    if (!passes.length) return artifact;

    let current = artifact;
    const polishes = [...(artifact.polishes ?? [])];

    for (const pass of passes) {
        const stepId = pass === 'proofreader' ? 'proofread' : 'humanise';
        const label = POLISH_STEP_LABELS[stepId];
        jobContext?.onStep?.({ step: stepId, phase: 'polishing', label });

        const mod = pass === 'proofreader'
            ? (epilogue
                ? makePolishModule({
                    id: 'proofread',
                    sourceTemplateId: 'bk-proofreader',
                    systemPrompt: PROOFREADER_SYSTEM_PROMPT,
                    epilogue: true,
                })
                : proofreaderModule)
            : (epilogue
                ? makePolishModule({
                    id: 'humanise',
                    sourceTemplateId: 'bk-dialogue-humaniser',
                    systemPrompt: DIALOGUE_HUMANISER_SYSTEM_PROMPT,
                    epilogue: true,
                    preserveNonDialogue: true,
                })
                : dialogueHumaniserModule);

        const stepCtx = {
            ...ctx,
            draftLines: current.value.lines,
            draftText: formatTaggedLines(current.value.lines),
            draftParsed: current.value,
        };

        try {
            const out = await runBkModelStep(jobContext, {
                module: mod,
                ctx: stepCtx,
                binding,
                namespace,
                generate,
                allowRetry: false,
                countFallback: false,
            });
            if (out.source === 'model' && out.value?.lines?.length) {
                const verdict = verifyNarration(out.value, ctx);
                if (verdict.ok) {
                    current = {
                        ...current,
                        value: current.value?.prop && !out.value?.prop
                            ? { ...out.value, prop: current.value.prop }
                            : out.value,
                        advisories: verdict.advisories ?? current.advisories ?? [],
                    };
                    polishes.push({ pass, status: 'applied' });
                    continue;
                }
                const reason = verdict.errors.join(', ') || 'verification';
                polishes.push({ pass, status: 'kept-draft', reason });
                current = {
                    ...current,
                    advisories: [...(current.advisories ?? []), `Optional ${pass} pass skipped (${reason}); kept primary narration.`],
                };
                continue;
            }
            const reason = out.errors?.join(', ') || 'fallback';
            polishes.push({
                pass,
                status: 'kept-draft',
                reason,
            });
            current = {
                ...current,
                advisories: [...(current.advisories ?? []), `Optional ${pass} pass skipped (${reason}); kept primary narration.`],
            };
        } catch (error) {
            if (jobContext?.signal?.aborted || error?.code === 'CAMPAIGN_FENCED') throw error;
            const reason = error?.name === 'AbortError' ? 'timeout' : (error?.message || 'error');
            polishes.push({ pass, status: 'kept-draft', reason });
            current = {
                ...current,
                advisories: [...(current.advisories ?? []), `Optional ${pass} pass skipped (${reason}); kept primary narration.`],
            };
        }
    }

    return {
        ...current,
        polishes,
    };
}

/**
 * Convenience wrapper for direct narration objects ({ lines, text, source, verify }).
 */
export async function polishNarration(jobContext, {
    draft,
    ctx,
    binding,
    generate,
    namespacePrefix,
    orchestration = 'swift',
    epilogue = false,
} = {}) {
    if (!draft || draft.source !== 'model') return { ...draft, polishes: [] };
    const parsed = {
        ok: true,
        lines: draft.lines,
        chars: (draft.lines ?? []).reduce((sum, line) => sum + String(line.text ?? '').length, 0),
        errors: [],
        flags: [],
    };
    const polished = await polishArtifact(jobContext, {
        artifact: { value: parsed, source: 'model', model: null, errors: [], advisories: draft.verify?.advisories ?? [] },
        ctx,
        binding,
        generate,
        namespace: namespacePrefix,
        orchestration,
        epilogue,
    });
    return {
        ...draft,
        lines: polished.value.lines,
        text: plainNarration(polished.value),
        verify: verifyNarration(polished.value, ctx),
        polishes: polished.polishes ?? [],
    };
}
