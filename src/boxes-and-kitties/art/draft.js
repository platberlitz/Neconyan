import { StoreError } from '../store/paths.js';
import { DRAFT_NEGATIVE_MAX_CHARS, DRAFT_POSITIVE_MAX_CHARS } from './prompt-fit.js';

// Reasoning models spend part of their reply thinking, so a draft never asks for less.
export const DRAFT_MIN_OUTPUT_TOKENS = 16384;

/** Drafting uses only Quick Image Gen's own separate image Text AI profile, never the chat connection. */
export function draftProfileOf(settings) {
    const profileId = settings?.llmOverrideEnabled === true && typeof settings.llmOverrideProfileId === 'string'
        ? settings.llmOverrideProfileId.trim()
        : '';
    return profileId ? { profileId, preset: String(settings.llmOverridePreset || '') } : null;
}

export function draftOutputTokens(settings) {
    const saved = Math.floor(Number(settings?.llmOverrideMaxTokens)) || 32000;
    return Math.max(DRAFT_MIN_OUTPUT_TOKENS, Math.min(saved, 64000));
}

const SYSTEM = [
    'You write art direction for an image model that draws one full-figure character sprite on a flat chroma-key backdrop.',
    'Turn the player\'s cues into concrete visual wording: garments, colours, materials, lighting and linework. Keep the meaning of every cue.',
    'When the cues ask for safe-for-work or fully clothed art, name the exact garments that cover the chest, torso, hips and legs.',
    'Describe the art direction only. The app adds the character\'s identity, expression, framing and backdrop itself.',
    `Reply with one JSON object and nothing else: {"positive": "art direction, under ${DRAFT_POSITIVE_MAX_CHARS} characters", "negative": "comma-separated things to avoid, under ${DRAFT_NEGATIVE_MAX_CHARS} characters"}.`,
].join(' ');

/** Only the cues, the role word, the faces and the provider reach the Text AI: no names, notes or appearance. */
export function draftMessages({ cues = '', role = '', faces = [], provider = '', promptLimit = null } = {}) {
    const lines = [
        `Player's cues: ${cues || '(none)'}`,
        role ? `Character role: ${role}` : '',
        faces.length ? `Expressions in this batch: ${faces.join(', ')}` : '',
        provider ? `Image provider: ${provider}${promptLimit ? `, prompt limit ${promptLimit} characters shared with the app's own lines` : ''}` : '',
    ];
    return [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: lines.filter(Boolean).join('\n') },
    ];
}

export function parseDraft(text) {
    const raw = String(text ?? '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    let parsed = null;
    try {
        parsed = start >= 0 && end > start ? JSON.parse(raw.slice(start, end + 1)) : null;
    } catch {
        parsed = null;
    }
    const clean = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
    const positive = clean(parsed?.positive, DRAFT_POSITIVE_MAX_CHARS);
    if (!positive) {
        throw new StoreError(502, 'draft_unreadable', 'The Text AI draft came back unreadable, so nothing was drawn. Try again, or switch to Direct.');
    }
    return { positive, negative: clean(parsed?.negative, DRAFT_NEGATIVE_MAX_CHARS) };
}

/** One Text AI request for a whole batch. A failure stops here: no picture is requested. */
export async function draftArtDirection({ modules, directories, settings, input, signal = null, labelOf = () => '' }) {
    const choice = draftProfileOf(settings);
    if (!choice) {
        throw new StoreError(409, 'draft_unavailable', 'Drafts use the separate image Text AI profile in Quick Image Gen. Choose one there first, or use Direct.');
    }
    let binding;
    try {
        binding = modules.profiles.captureGenerationBinding(directories, { kind: 'profile', profileId: choice.profileId });
        if (choice.preset) binding = modules.profiles.captureProfilePresetBinding(directories, binding, choice.preset);
    } catch (error) {
        throw new StoreError(409, 'draft_unavailable', `The image Text AI profile is not ready: ${String(error?.message || 'unknown problem').slice(0, 160)}`);
    }
    const maxTokens = draftOutputTokens(settings);
    let result;
    try {
        result = await modules.service.runChatProfile({
            context: { directories },
            binding,
            messages: draftMessages(input),
            maxTokens,
            signal,
            generationType: 'quiet',
            stepNamespace: 'bk-workshop-draft',
        });
    } catch (error) {
        throw new StoreError(502, 'draft_failed', `The Text AI draft failed, so nothing was drawn: ${String(error?.message || 'unknown error').slice(0, 160)}`);
    }
    return { ...parseDraft(result?.text), label: labelOf(binding) || choice.profileId, maxTokens, requests: 1 };
}
