// Boxes & Kitties routes. Every request body has a closed shape: unknown fields
// are refused, and there is no route that edits, deletes, rewinds or regenerates
// a turn. The play service does the work; these handlers only check and reply.

import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import archiver from 'archiver';
import express from 'express';
import { observeResponseDisconnect } from '../resumable-generations.js';

import * as bk from '../boxes-and-kitties/service.js';
import { BUILD_BODY_LIMIT, router as buildsRouter } from './boxes-and-kitties-builds.js';
import * as generations from '../boxes-and-kitties/generation-jobs.js';
import { HOUSE_GM_IDS } from '../boxes-and-kitties/content/gm-packs.js';
import { STORY_GENDERS, WORKROOM_PEOPLE } from '../boxes-and-kitties/rules/story-gender.js';
import { ARCHETYPES, LENGTHS, TIERS } from '../boxes-and-kitties/rules/tables/v1.js';
import { ART_INSTRUCTIONS_MAX_CHARS, CUSTOM_PROMPT_MAX_CHARS, FREE_ACTION_MAX_CHARS, TRACKER_VIEWS, WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS } from '../boxes-and-kitties/rules/constants.js';
import { decisionSettingProblem } from '../boxes-and-kitties/decision.js';
import { MAX_ATTACHED_BOOKS } from '../boxes-and-kitties/budget.js';
import { failureDetail, redactSecrets } from '../boxes-and-kitties/llm-dispatch.js';
import { SETUP_FIELD_KEYS } from '../boxes-and-kitties/modules/setup-field.js';
import { isAudioSettingsPatch } from '../boxes-and-kitties/audio/settings.js';
import { isSurpriseProfile } from '../boxes-and-kitties/surprise.js';
import * as spotify from '../boxes-and-kitties/audio/spotify.js';
import { AUDIO_NAME_MAX } from '../boxes-and-kitties/audio/validate.js';
import { DESCRIPTION_MAX } from '../boxes-and-kitties/audio/providers.js';
import { VOICE_MODES, VOICE_PROVIDER_IDS, VOICE_TEXT_MAX } from '../boxes-and-kitties/audio/voice.js';
import { AUDIO_LIBRARY_ID, isAssignmentsPatch } from '../boxes-and-kitties/audio/assign.js';
import {
    DIRECTOR_STYLES,
    GROUNDED_MODES,
    POLISH_MODES,
    PROSE_LIMITS,
    STORY_LANGUAGE_MODES,
    STYLE_BUDGETS,
} from '../boxes-and-kitties/prompts/banned-names.js';
import {
    isStoryPatchValid,
    isToneDefaultsPatchValid,
} from '../boxes-and-kitties/prompts/story-controls.js';
import { PERSONA_MODES } from '../boxes-and-kitties/narrative-policy.js';
import {
    TROPE_GUARD_LIMITS,
    TROPE_GUARD_MODES,
} from '../boxes-and-kitties/prompts/trope-guard.js';
import {
    PROFILE_ID_PATTERN,
    STORY_CALL_MODES,
    validateBuilderSettings,
    validateDecisionFallbacks,
    validateEditorRole,
    validateFallbackList,
} from '../boxes-and-kitties/model-routing.js';
import { ID_PATTERN } from '../boxes-and-kitties/store/paths.js';
import { ROOM_LIMITS, isRoomStyle } from '../boxes-and-kitties/modules/chatroom.js';
import { isRoomCard } from '../boxes-and-kitties/store/chatroom.js';
import { isStyleId } from '../boxes-and-kitties/store/chatroom-styles.js';
import { isSlot } from '../boxes-and-kitties/store/save-slots.js';

export const router = express.Router();

/**
 * Mounts the mode's JSON body parsers on the app, before the shared parsers.
 * Picture uploads (campaign art and Workshop faces) take up to 10 MiB of
 * base64 JSON, scenario files 512 KiB, audio uploads 21 MiB of raw bytes and
 * every other route 256 KiB. Each
 * route-specific parser runs first, so the 256 KiB parser skips that body.
 */
export function useBodyParsers(app) {
    const upload = express.json({ limit: '10mb', inflate: false });
    app.use('/api/boxes-and-kitties/campaigns/:id/assets/upload', upload);
    app.use('/api/boxes-and-kitties/workshop/upload', upload);
    app.use('/api/boxes-and-kitties/scenarios/import', express.json({ limit: '512kb' }));
    app.use('/api/boxes-and-kitties/builds', express.json({ limit: BUILD_BODY_LIMIT }));
    // Audio uploads arrive as raw bytes; the route checks size, type and magic bytes again.
    app.use('/api/boxes-and-kitties/audio/library', express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '21mb' }));
    app.use('/api/boxes-and-kitties', express.json({ limit: '256kb' }));
    // A body over its limit never reaches a route, so the reason is given here.
    app.use('/api/boxes-and-kitties', (error, _request, response, next) => {
        if (error?.type !== 'entity.too.large' || response.headersSent) return next(error);
        response.status(413).json({ error: 'too_large', message: 'That is more than the server takes in one request. Send less at once and try again.' });
    });
}

const BUNDLED_ID = /^[a-z0-9-]{3,48}$/;
const ASSET_ID = /^[a-z0-9-]{1,48}$/;
const SERVER_FAULT = 'Something went wrong. Your campaign is safe; try again.';
const HEARTBEAT_MS = 25_000;

class RequestError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = 'RequestError';
        this.status = status;
        this.code = code;
    }
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const isSeq = value => Number.isInteger(value) && value >= 0;
const isString = max => value => typeof value === 'string' && value.length <= max;
const isSpotifyDevice = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const isAssetChoice = value => value === null || (typeof value === 'string' && ASSET_ID.test(value));

// Builds a validator for one closed body shape.
function closed(shape) {
    const validate = (body, where = 'body') => {
        if (!isPlainObject(body)) throw new RequestError(400, 'bad_request', `The ${where} must be an object.`);
        for (const key of Object.keys(body)) {
            if (!Object.hasOwn(shape, key)) throw new RequestError(400, 'unknown_field', `'${key}' is not a field this route accepts.`);
        }
        for (const [key, rule] of Object.entries(shape)) {
            const value = body[key];
            if (value === undefined) {
                if (rule.required) throw new RequestError(400, rule.code ?? 'missing_field', `'${key}' is required.`);
                continue;
            }
            if (!rule.check(value, key)) throw new RequestError(400, rule.code ?? 'bad_field', `'${key}' is not valid.`);
        }
        return body;
    };
    validate.fields = Object.freeze(Object.keys(shape));
    return validate;
}

const SEQ = { required: true, check: isSeq, code: 'bad_seq' };

const characterShape = closed({
    name: { required: true, check: isString(200), code: 'bad_character' },
    archetype: { required: true, check: value => typeof value === 'string' && Object.hasOwn(ARCHETYPES, value), code: 'bad_character' },
    look: { check: isString(2000), code: 'bad_character' },
});

function narratorShape(value) {
    if (!isPlainObject(value)) return false;
    const keys = Object.keys(value).sort().join(',');
    if (keys === 'kind') return value.kind === 'active' || value.kind === 'none';
    return keys === 'kind,profileId' && value.kind === 'profile' && typeof value.profileId === 'string' && /^[\w-]{1,128}$/.test(value.profileId);
}

function isVoiceCustom(value) {
    return isPlainObject(value)
        && Object.keys(value).every(key => ['url', 'model', 'voices'].includes(key))
        && (value.url === undefined || isString(600)(value.url))
        && (value.model === undefined || isString(120)(value.model))
        && (value.voices === undefined || isString(2000)(value.voices) || isStringList(48, 80)(value.voices));
}

function isVoiceEntries(value) {
    return isPlainObject(value) && Object.keys(value).length <= 400 && Object.entries(value).every(([key, entry]) => key.length <= 160
        && (entry === null || (isPlainObject(entry) && Object.keys(entry).every(name => ['provider', 'voiceId', 'name'].includes(name))
            && VOICE_PROVIDER_IDS.includes(entry.provider) && isString(160)(entry.voiceId) && (entry.name === undefined || isString(80)(entry.name)))));
}

function isStringList(maxCount, maxChars) {
    return value => Array.isArray(value)
        && value.length <= maxCount
        && value.every(entry => typeof entry === 'string' && entry.length <= maxChars);
}

const proseShape = closed({
    directorStyle: { check: value => DIRECTOR_STYLES.includes(value), code: 'bad_prose' },
    styleBudget: { check: value => STYLE_BUDGETS.includes(value), code: 'bad_prose' },
    groundedRules: { check: value => GROUNDED_MODES.includes(value), code: 'bad_prose' },
    groundedInline: { check: value => typeof value === 'boolean', code: 'bad_prose' },
    groundedInlineText: { check: isString(4000), code: 'bad_prose' },
    banDefaultNames: { check: value => typeof value === 'boolean', code: 'bad_prose' },
    banExtendedNames: { check: value => typeof value === 'boolean', code: 'bad_prose' },
    extraBannedNames: { check: isStringList(PROSE_LIMITS.extraBannedNames, PROSE_LIMITS.extraBannedNameChars), code: 'bad_prose' },
    allowNames: { check: isStringList(PROSE_LIMITS.allowNames, PROSE_LIMITS.allowNameChars), code: 'bad_prose' },
    extraBannedPhrases: { check: isStringList(PROSE_LIMITS.extraBannedPhrases, PROSE_LIMITS.extraBannedPhraseChars), code: 'bad_prose' },
    polishMode: { check: value => POLISH_MODES.includes(value), code: 'bad_prose' },
});

const tropeGuardShape = closed({
    enabled: { check: value => typeof value === 'boolean', code: 'bad_trope_guard' },
    tropes: { check: isStringList(TROPE_GUARD_LIMITS.maxTropes, TROPE_GUARD_LIMITS.maxTagChars), code: 'bad_trope_guard' },
    mode: { check: value => TROPE_GUARD_MODES.includes(value), code: 'bad_trope_guard' },
    autoRewrite: { check: value => typeof value === 'boolean', code: 'bad_trope_guard' },
    showCard: { check: value => typeof value === 'boolean', code: 'bad_trope_guard' },
});

const settingsPatch = closed({
    defaultTier: { check: value => typeof value === 'string' && Object.hasOwn(TIERS, value), code: 'bad_tier' },
    defaultLength: { check: value => typeof value === 'string' && Object.hasOwn(LENGTHS, value), code: 'bad_length' },
    showOdds: { check: value => typeof value === 'boolean' },
    narrator: { check: value => value === null || narratorShape(value), code: 'bad_narrator' },
    narratorFallbacks: { check: value => validateFallbackList(value).ok, code: 'bad_narrator_fallbacks' },
    proofreader: { check: value => validateEditorRole(value).ok, code: 'bad_proofreader' },
    humaniser: { check: value => validateEditorRole(value).ok, code: 'bad_humaniser' },
    adjudicator: { check: value => validateEditorRole(value).ok, code: 'bad_adjudicator' },
    turnChecks: { check: value => validateEditorRole(value).ok, code: 'bad_turn_checks' },
    preparation: { check: value => validateEditorRole(value).ok, code: 'bad_preparation' },
    tropeGuardRoute: { check: value => validateEditorRole(value).ok, code: 'bad_trope_guard_route' },
    summary: { check: value => validateEditorRole(value).ok, code: 'bad_summary_route' },
    picturePrompts: { check: value => validateEditorRole(value).ok, code: 'bad_picture_prompts_route' },
    chatroom: { check: value => validateEditorRole(value).ok, code: 'bad_chatroom_route' },
    storyLanguage: {
        check: value => isPlainObject(value)
            && STORY_LANGUAGE_MODES.includes(value.mode)
            && (value.mode !== 'custom' || (typeof value.custom === 'string' && value.custom.trim().length > 0 && value.custom.trim().length <= 80)),
        code: 'bad_story_language',
    },
    globalAllowNames: { check: isStringList(90, 40), code: 'bad_prose' },
    orchestration: { check: value => bk.ORCHESTRATION_MODES.includes(value), code: 'bad_orchestration' },
    concurrency: { check: value => bk.CONCURRENCY_PROFILES.includes(value), code: 'bad_concurrency' },
    spokenLinesWakeLore: { check: value => typeof value === 'boolean' },
    webSearch: { check: value => bk.WEB_SEARCH_MODES.includes(value), code: 'bad_web_search' },
    chatroomEnabled: { check: value => typeof value === 'boolean', code: 'bad_chatroom_enabled' },
    chatroomStyle: { check: isStyleId, code: 'bad_chatroom_style' },
    // The Decision role: { source, presetId, endpoint, model, threshold, profileId }, closed.
    decision: { check: value => decisionSettingProblem(value) === null, code: 'bad_decision' },
    decisionFallbacks: { check: value => validateDecisionFallbacks(value).ok, code: 'bad_decision_fallbacks' },
    customPrompt: { check: isString(CUSTOM_PROMPT_MAX_CHARS), code: 'bad_custom_prompt' },
    artInstructions: { check: isString(ART_INSTRUCTIONS_MAX_CHARS), code: 'bad_art_instructions' },
    workshopGlobalArtCues: { check: isString(WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS), code: 'bad_workshop_global_art_cues' },
    workshopPromptMode: { check: value => bk.WORKSHOP_PROMPT_MODES.includes(value), code: 'bad_workshop_prompt_mode' },
    // No longer a setting: an older open page may still send it, and it is ignored.
    workshopShareAppearance: { check: () => true, code: 'bad_workshop_share_appearance' },
    writeForPlayer: { check: value => typeof value === 'boolean', code: 'bad_write_for_player' },
    personaMode: { check: value => PERSONA_MODES.includes(value), code: 'bad_persona_mode' },
    prose: { check: (value, key) => { proseShape(value, key); return true; }, code: 'bad_prose' },
    toneInstructionDefaults: { check: value => isToneDefaultsPatchValid(value), code: 'bad_tone_defaults' },
    tropeGuard: { check: (value, key) => { tropeGuardShape(value, key); return true; }, code: 'bad_trope_guard' },
    useArtPacks: { check: value => typeof value === 'boolean', code: 'bad_use_art_packs' },
    matchGmOutfitToGenre: { check: value => typeof value === 'boolean', code: 'bad_match_gm_outfit' },
    openingArt: { check: value => typeof value === 'boolean', code: 'bad_opening_art' },
    autoArt: { check: value => isPlainObject(value) && (value.backgrounds === undefined || typeof value.backgrounds === 'boolean') && (value.sprites === undefined || typeof value.sprites === 'boolean') && (value.limit === undefined || (Number.isInteger(value.limit) && value.limit >= 1 && value.limit <= 4)), code: 'bad_auto_art' },
    streamStory: { check: value => typeof value === 'boolean', code: 'bad_stream_story' },
    storyCalls: { check: value => STORY_CALL_MODES.includes(value), code: 'bad_story_calls' },
    audio: { check: value => isAudioSettingsPatch(value), code: 'bad_audio_settings' },
    surpriseProfile: { check: value => isSurpriseProfile(value), code: 'bad_surprise_profile' },
    builder: { check: value => validateBuilderSettings(value).ok, code: 'bad_builder' },
});

function nested(validator) {
    return (value, key) => {
        validator(value, key);
        return true;
    };
}

const isSmallInt = value => Number.isInteger(value) && value >= 0 && value <= 20;
const word = isString(40);

const riderShape = closed({
    status: { required: true, check: word, code: 'bad_powers' },
    rounds: { check: isSmallInt, code: 'bad_powers' },
});

const drawbackShape = closed({
    kind: { required: true, check: word, code: 'bad_powers' },
    note: { check: isString(160), code: 'bad_powers' },
});

// A drafted power is a wish, not a rule: the clamp rebuilds every card, so
// this only keeps the shape small and closed.
const powerCardShape = closed({
    name: { check: isString(200), code: 'bad_powers' },
    description: { check: isString(1000), code: 'bad_powers' },
    domain: { check: word, code: 'bad_powers' },
    kind: { check: word, code: 'bad_powers' },
    skill: { check: word, code: 'bad_powers' },
    band: { check: word, code: 'bad_powers' },
    target: { check: word, code: 'bad_powers' },
    range: { check: word, code: 'bad_powers' },
    cost: { check: isSmallInt, code: 'bad_powers' },
    cooldown: { check: isSmallInt, code: 'bad_powers' },
    rider: { check: value => value === null || nested(riderShape)(value), code: 'bad_powers' },
    drawback: { check: value => value === null || word(value) || nested(drawbackShape)(value), code: 'bad_powers' },
});

const powersShape = closed({
    mode: { check: value => value === 'fit' || value === 'custom', code: 'bad_powers' },
    text: { check: isString(2000), code: 'bad_powers' },
    cards: { check: value => Array.isArray(value) && value.length <= 8 && value.every(card => nested(powerCardShape)(card)), code: 'bad_powers' },
});

const stancesShape = value => isPlainObject(value)
    && Object.keys(value).length <= 3
    && Object.entries(value).every(([key, stance]) => /^[a-z][a-z0-9-]{0,23}$/.test(key) && word(stance));

const GENRE_ID = value => typeof value === 'string' && /^[a-z][a-z0-9-]{1,39}$/.test(value);
const SETTINGS_REVISION = { required: true, check: value => Number.isInteger(value) && value >= 0, code: 'bad_revision' };
const DRAFT_ID = /^[a-z2-7]{20}$/;
const REVISION = { required: true, check: value => Number.isInteger(value) && value >= 1, code: 'bad_revision' };

const premiseShape = closed({
    setting: { check: isString(300), code: 'bad_premise' },
    playerRole: { check: isString(200), code: 'bad_premise' },
    objective: { check: isString(200), code: 'bad_premise' },
    threat: { check: isString(200), code: 'bad_premise' },
});

// A Roleplay persona to play as, read-only: its id is the avatar file name.
const PERSONA_ID = value => typeof value === 'string' && /^[^/\\]{1,255}\.(png|jpe?g|webp)$/i.test(value) && !value.startsWith('.');
const NOTE_ID = value => typeof value === 'string' && value.length >= 1 && value.length <= 120;
// No count limit on equipped notes; the bound only refuses junk payloads.
const NOTE_IDS_MAX = 500;
// Campaign notes are sent whole; this bound sits under the 256 kB body limit and only refuses junk.
const CAMPAIGN_NOTES_MAX = 200_000;
const NOTE_IDS = value => Array.isArray(value) && value.length <= NOTE_IDS_MAX && value.every(NOTE_ID);
// Which Persona sprite set the stage uses: the first selected note with a set, Default, or one named note.
const SPRITE_CHOICE = value => isPlainObject(value)
    && Object.keys(value).every(key => key === 'mode' || key === 'noteId')
    && (value.mode === 'auto' || value.mode === 'default' ? value.noteId === undefined : value.mode === 'note' && NOTE_ID(value.noteId));

const personaChoiceShape = closed({
    id: { required: true, check: PERSONA_ID, code: 'bad_persona' },
    noteIds: { check: NOTE_IDS, code: 'too_many_notes' },
    campaignNotes: { check: isString(CAMPAIGN_NOTES_MAX), code: 'bad_persona' },
    spriteChoice: { check: SPRITE_CHOICE, code: 'bad_sprite_set' },
});

// Tracker views kept at setup: each one on or off, nothing else.
const viewsShape = closed(Object.fromEntries(TRACKER_VIEWS.map(id => [id, { check: value => typeof value === 'boolean', code: 'bad_views' }])));

const loreShape = closed({
    books: {
        required: true,
        check: value => Array.isArray(value) && value.length <= MAX_ATTACHED_BOOKS && value.every(name => typeof name === 'string' && name.trim().length > 0 && name.length <= 160),
        code: 'bad_lore',
    },
    pathfinder: { check: value => typeof value === 'boolean', code: 'bad_lore' },
});

const autoArtShape = closed({
    backgrounds: { check: value => typeof value === 'boolean', code: 'bad_auto_art' },
    sprites: { check: value => typeof value === 'boolean', code: 'bad_auto_art' },
    limit: { check: value => Number.isInteger(value) && value >= 1 && value <= 4, code: 'bad_auto_art' },
});

const openingArtShape = closed({
    background: { check: value => typeof value === 'boolean', code: 'bad_opening_art' },
    gm: { check: value => typeof value === 'boolean', code: 'bad_opening_art' },
});

// Setup's Levelling choice (plan 9.8): on or off and a pace; a build may add its starting level.
const levelsShape = closed({
    enabled: { check: value => typeof value === 'boolean', code: 'bad_levels' },
    pace: { check: value => value === 'slow' || value === 'standard' || value === 'fast', code: 'bad_levels' },
    startLevel: { check: value => Number.isInteger(value) && value >= 1 && value <= 3, code: 'bad_levels' },
});

const storyGendersShape = closed(Object.fromEntries(WORKROOM_PEOPLE.map(id => [
    id, { check: value => STORY_GENDERS.includes(value), code: 'bad_story_gender' },
])));

const BEGIN_FIELDS = {
    tier: { check: value => typeof value === 'string' && Object.hasOwn(TIERS, value), code: 'bad_tier' },
    length: { check: value => typeof value === 'string' && Object.hasOwn(LENGTHS, value), code: 'bad_length' },
    character: { required: true, check: nested(characterShape), code: 'bad_character' },
    accept: { required: true, check: value => value === true, code: 'not_accepted' },
    companion: { check: value => value === null || HOUSE_GM_IDS.includes(value), code: 'bad_companion' },
    gmInStory: { check: value => typeof value === 'boolean', code: 'bad_gm_in_story' },
    gm: { check: value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value), code: 'unknown_gm' },
    powers: { check: value => value === null || nested(powersShape)(value), code: 'bad_powers' },
    intensity: { check: value => value === 'mild' || value === 'dark' || value === 'grim', code: 'bad_intensity' },
    persona: { check: value => nested(personaChoiceShape)(value), code: 'bad_persona' },
    powersDraftId: { check: value => typeof value === 'string' && DRAFT_ID.test(value), code: 'unknown_draft' },
    powersRevision: { check: isSeq, code: 'bad_revision' },
    sheetDraftId: { check: value => typeof value === 'string' && DRAFT_ID.test(value), code: 'unknown_draft' },
    sheetRevision: { check: isSeq, code: 'bad_revision' },
    levels: { check: nested(levelsShape), code: 'bad_levels' },
    chatroom: { check: value => typeof value === 'boolean', code: 'bad_chatroom' },
    lore: { check: value => value === null || nested(loreShape)(value), code: 'bad_lore' },
    webSearch: { check: value => bk.WEB_SEARCH_MODES.includes(value), code: 'bad_web_search' },
    views: { check: value => nested(viewsShape)(value), code: 'bad_views' },
    customPrompt: { check: isString(CUSTOM_PROMPT_MAX_CHARS), code: 'bad_custom_prompt' },
    writeForPlayer: { check: value => typeof value === 'boolean', code: 'bad_write_for_player' },
    personaMode: { check: value => PERSONA_MODES.includes(value), code: 'bad_persona_mode' },
    prose: { check: nested(proseShape), code: 'bad_prose' },
    story: { check: value => isStoryPatchValid(value), code: 'bad_story' },
    storyGenders: { check: nested(storyGendersShape), code: 'bad_story_gender' },
    tropeGuard: { check: nested(tropeGuardShape), code: 'bad_trope_guard' },
    useArtPacks: { check: value => typeof value === 'boolean', code: 'bad_use_art_packs' },
    matchGmOutfitToGenre: { check: value => typeof value === 'boolean', code: 'bad_match_gm_outfit' },
    autoArt: { check: nested(autoArtShape), code: 'bad_auto_art' },
    openingArt: { check: nested(openingArtShape), code: 'bad_opening_art' },
    castSelection: { check: value => value === null || nested(castSelectionRefShape)(value), code: 'bad_cast_selection' },
};

const POWERS_TIER = { check: value => typeof value === 'string' && Object.hasOwn(TIERS, value), code: 'bad_tier' };

const castSelectionRefShape = closed({
    id: { required: true, check: isString(40), code: 'bad_cast_selection' },
    revision: { check: isSeq, code: 'bad_revision' },
    manifestHash: { check: isString(128), code: 'bad_cast_selection' },
});

function castSelectionItemCheck(value) {
    if (typeof value === 'string') return value.length > 0 && value.length <= 240;
    if (!isPlainObject(value)) return false;
    const keys = Object.keys(value);
    const allowed = new Set(['key', 'avatar', 'name', 'role']);
    if (!keys.every(k => allowed.has(k))) return false;
    const idOk = (typeof value.avatar === 'string' && value.avatar.length > 0 && value.avatar.length <= 240)
        || (typeof value.key === 'string' && value.key.length > 0 && value.key.length <= 240);
    if (!idOk) return false;
    if (value.name !== undefined && (typeof value.name !== 'string' || value.name.length > 200)) return false;
    if (value.role !== undefined && value.role !== 'guest' && value.role !== 'starter') return false;
    return true;
}

const CAST_GUEST_ID = /^c-[a-f0-9]{20}$/;
const powerSwapShape = closed({
    out: { required: true, check: isString(80), code: 'unknown_power' },
    in: { required: true, check: isString(80), code: 'unknown_power' },
});

// The scenario body itself is checked field by field in the service (strict
// schema, unknown fields dropped, text capped); here it only has to be an object.
const scenarioBody = { required: true, check: isPlainObject, code: 'bad_scenario' };

// Surprise Me options: which genres to draw from, and whether the draw may
// also pick the Game Master and the difficulty (Ironcat only when ticked).
const isBoolean = value => typeof value === 'boolean';
const SURPRISE_FIELDS = {
    genres: { check: value => Array.isArray(value) && value.length <= 16 && value.every(GENRE_ID), code: 'unknown_genre' },
    gm: { check: isBoolean, code: 'bad_surprise' },
    tier: { check: isBoolean, code: 'bad_surprise' },
    ironcat: { check: isBoolean, code: 'bad_surprise' },
    // A custom surprise: the player's own world brief, with the lorebooks and
    // main characters already chosen in setup. random draws a bundled genre
    // instead of letting the brief decide; stock asks for the offline sample.
    instructions: { check: isString(2000), code: 'bad_surprise' },
    random: { check: isBoolean, code: 'bad_surprise' },
    stock: { check: isBoolean, code: 'bad_surprise' },
    // Surprise Me's own saved connection profile; null goes back to the
    // account's Preparation connection.
    profileId: { check: value => value === null || (typeof value === 'string' && PROFILE_ID_PATTERN.test(value)), code: 'bad_profile_id' },
    setup: {
        check: nested(closed({
            gmInStory: { check: isBoolean, code: 'bad_surprise' },
            castSelection: { check: nested(castSelectionRefShape), code: 'bad_cast_selection' },
            lore: { check: nested(loreShape), code: 'bad_lore' },
            persona: { check: value => nested(personaChoiceShape)(value), code: 'bad_persona' },
        })),
        code: 'bad_surprise',
    },
};
const surpriseShape = closed(SURPRISE_FIELDS);

const gmOutfitChoiceShape = closed({
    source: { required: true, check: value => value === 'pack' || value === 'saved' || value === 'manual' || value === 'base', code: 'bad_gm_outfit_choice' },
    groupId: { check: value => value === null || (typeof value === 'string' && /^[a-z0-9-]{1,48}$/.test(value)), code: 'bad_gm_outfit_choice' },
});

const ROOM_REVISION = { required: true, check: isSeq, code: 'bad_revision' };
// Room for over-long text to reach the style library, which says how long it may be.
const STYLE_TEXT_MAX = 16 * 1024;

export const SCHEMAS = Object.freeze({
    draft: closed({
        scenarioId: { check: value => typeof value === 'string' && BUNDLED_ID.test(value), code: 'unknown_scenario' },
        // 'Play' on a campaign build: the setup starts from that build alone.
        buildId: { check: value => typeof value === 'string' && ID_PATTERN.test(value), code: 'unknown_build' },
        // The characters invited in Setup so far, who come along into the build's setup.
        castSelectionId: { check: value => typeof value === 'string' && ID_PATTERN.test(value), code: 'bad_cast_selection' },
        genre: { check: GENRE_ID, code: 'unknown_genre' },
        secondaryGenre: { check: value => value === null || GENRE_ID(value), code: 'unknown_genre' },
        intensity: { check: value => value === 'mild' || value === 'dark' || value === 'grim', code: 'bad_intensity' },
        premise: { check: nested(premiseShape), code: 'bad_premise' },
        title: { check: isString(80), code: 'bad_title' },
        pitch: { check: isString(300), code: 'bad_pitch' },
        surprise: { check: nested(surpriseShape), code: 'bad_surprise' },
    }),
    surprise: closed({ revision: REVISION, ...SURPRISE_FIELDS }),
    putDraft: closed({
        revision: REVISION,
        genre: { check: GENRE_ID, code: 'unknown_genre' },
        secondaryGenre: { check: value => value === null || GENRE_ID(value), code: 'unknown_genre' },
        intensity: { check: value => value === 'mild' || value === 'dark' || value === 'grim', code: 'bad_intensity' },
        premise: { check: nested(premiseShape), code: 'bad_premise' },
    }),
    draftWorld: closed({ revision: REVISION }),
    powersCompile: closed({
        revision: SETTINGS_REVISION,
        typed: { check: isString(4000), code: 'power_text_too_long' },
        fit: { check: value => value === true, code: 'bad_request' },
        tier: POWERS_TIER,
        persona: { check: value => nested(personaChoiceShape)(value), code: 'bad_persona' },
        lore: { check: value => value === null || nested(loreShape)(value), code: 'bad_lore' },
    }),
    powersPut: closed({
        revision: SETTINGS_REVISION,
        swap: { check: value => nested(powerSwapShape)(value), code: 'unknown_power' },
        tier: POWERS_TIER,
    }),
    // The character sheet step (plan 8.4); the sheet itself is checked again by its rules module.
    sheetDraft: closed({
        revision: SETTINGS_REVISION,
        persona: { required: true, check: value => nested(personaChoiceShape)(value), code: 'bad_persona' },
        tier: POWERS_TIER,
        section: { check: value => value === null || bk.SHEET_SECTIONS.includes(value), code: 'bad_section' },
        powers: { check: value => Array.isArray(value) && value.length <= 8 && value.every(isString(80)), code: 'bad_powers' },
    }),
    sheetPut: closed({
        revision: SETTINGS_REVISION,
        tier: POWERS_TIER,
        sheet: { check: value => isPlainObject(value) && JSON.stringify(value).length <= 32768, code: 'bad_sheet' },
    }),
    scenario: closed({ scenario: scenarioBody }),
    putScenario: closed({ revision: REVISION, scenario: scenarioBody }),
    beginDraft: closed({ revision: REVISION, ...BEGIN_FIELDS }),
    begin: closed({
        scenarioId: { required: true, check: value => typeof value === 'string' && BUNDLED_ID.test(value), code: 'unknown_scenario' },
        ...BEGIN_FIELDS,
    }),
    choose: (() => {
        const base = closed({
            seq: SEQ,
            choiceId: { check: isString(40), code: 'unknown_choice' },
            freeAction: { check: isString(FREE_ACTION_MAX_CHARS), code: 'bad_free_action' },
            say: { check: value => value === null || typeof value === 'string', code: 'bad_say' },
            stances: { check: stancesShape, code: 'bad_stance' },
        });
        const validate = body => {
            const parsed = base(body);
            const hasChoice = typeof parsed.choiceId === 'string' && parsed.choiceId.trim().length > 0;
            const hasFree = typeof parsed.freeAction === 'string' && parsed.freeAction.trim().length > 0;
            const hasSay = typeof parsed.say === 'string' && parsed.say.trim().length > 0;
            if ((hasChoice && hasFree) || (!hasChoice && !hasFree && !hasSay)) {
                throw new RequestError(400, 'bad_choose_payload', 'Send either choiceId or freeAction, or say something while talking.');
            }
            return parsed;
        };
        validate.fields = base.fields;
        return validate;
    })(),
    sayCheck: closed({
        seq: SEQ,
        say: { required: true, check: value => value === null || typeof value === 'string', code: 'bad_say' },
        // The card the player has highlighted, so J13 can read the line beside it.
        choiceId: { check: isString(40), code: 'unknown_choice' },
    }),
    reroll: closed({ seq: SEQ }),
    advance: closed({
        seq: SEQ,
        advanceId: { required: true, check: isString(40), code: 'unknown_offer' },
        rest: { check: value => Number.isInteger(value) && value >= 0 && value <= 10, code: 'bad_rest' },
    }),
    forfeit: closed({
        seq: SEQ,
        confirm: { required: true, check: value => value === 'forfeit', code: 'bad_confirm' },
    }),
    resume: closed({ seq: SEQ }),
    party: closed({
        seq: SEQ,
        active: { required: true, check: value => Array.isArray(value) && value.length <= 6 && value.every(isString(24)), code: 'bad_party' },
    }),
    partyChat: closed({
        seq: SEQ,
        visit: { required: true, check: isString(120), code: 'bad_visit' },
        person: { required: true, check: isString(100), code: 'no_target' },
        requestId: { required: true, check: value => isString(120)(value) && value.trim() !== '', code: 'bad_request_id' },
        prompt: { check: isString(20), code: 'bad_prompt' },
        text: { check: isString(FREE_ACTION_MAX_CHARS), code: 'bad_party_chat_line' },
    }),
    partyChatDecision: closed({
        seq: SEQ,
        visit: { required: true, check: isString(120), code: 'bad_visit' },
        person: { required: true, check: isString(100), code: 'no_target' },
        requestId: { required: true, check: value => isString(120)(value) && value.trim() !== '', code: 'bad_request_id' },
        number: { required: true, check: value => Number.isSafeInteger(value) && value > 0, code: 'bad_exchange' },
        action: { required: true, check: value => value === 'retry' || value === 'keep', code: 'bad_action' },
    }),
    adventure: closed({
        seq: SEQ,
        requestId: { required: true, check: isString(120), code: 'bad_request_id' },
    }),
    optIn: closed({
        seq: SEQ,
        requestId: { required: true, check: isString(120), code: 'bad_request_id' },
        kind: { required: true, check: value => value === 'sheet' || value === 'levels', code: 'bad_opt_in' },
    }),
    // The Chatroom beside the story: its own revision, never the campaign's.
    chatroom: closed({
        revision: ROOM_REVISION,
        enabled: { check: value => typeof value === 'boolean' },
        style: { check: isStyleId, code: 'bad_chatroom_style' },
        extraCards: { check: value => Array.isArray(value) && value.length <= ROOM_LIMITS.extraCards && value.every(isRoomCard), code: 'bad_extra_cards' },
    }),
    chatroomReply: closed({
        revision: ROOM_REVISION,
        text: { required: true, check: value => isString(ROOM_LIMITS.viewerPost)(value) && value.trim() !== '', code: 'bad_reply' },
    }),
    chatroomRetry: closed({ revision: ROOM_REVISION }),
    // The account's own Chatroom styles, under the library's own revision.
    chatroomStyle: closed({
        revision: ROOM_REVISION,
        name: { required: true, check: isString(STYLE_TEXT_MAX), code: 'bad_style_name' },
        prompt: { required: true, check: isString(STYLE_TEXT_MAX), code: 'bad_style_prompt' },
        look: { check: isRoomStyle, code: 'bad_style_look' },
    }),
    chatroomStyleUpdate: closed({
        revision: ROOM_REVISION,
        name: { check: isString(STYLE_TEXT_MAX), code: 'bad_style_name' },
        prompt: { check: isString(STYLE_TEXT_MAX), code: 'bad_style_prompt' },
        look: { check: isRoomStyle, code: 'bad_style_look' },
    }),
    chatroomStyleRemove: closed({ revision: ROOM_REVISION }),
    chatroomPlatform: closed({
        revision: ROOM_REVISION,
        platform: { required: true, check: isRoomStyle, code: 'bad_chatroom_platform' },
        prompt: { required: true, check: isString(STYLE_TEXT_MAX), code: 'bad_style_prompt' },
    }),
    // One platform back to stock, or every one for null.
    chatroomPlatformReset: closed({
        revision: ROOM_REVISION,
        platform: { required: true, check: value => value === null || isRoomStyle(value), code: 'bad_chatroom_platform' },
    }),
    powerUpgrade: closed({
        seq: SEQ,
        cardId: { required: true, check: isString(80), code: 'bad_upgrade' },
        option: { required: true, check: value => ['band', 'cost', 'cooldown', 'rider'].includes(value), code: 'bad_upgrade' },
    }),
    item: closed({
        seq: SEQ,
        requestId: { required: true, check: isString(120), code: 'bad_request_id' },
        verb: { required: true, check: value => ['use', 'combine', 'show', 'give', 'use-on'].includes(value), code: 'bad_verb' },
        itemKey: { required: true, check: isString(80), code: 'no_item' },
        withKey: { check: isString(80), code: 'no_item' },
        npc: { check: isString(80), code: 'no_target' },
        object: { check: isString(80), code: 'no_target' },
    }),
    trade: closed({
        seq: SEQ,
        requestId: { required: true, check: isString(120), code: 'bad_request_id' },
        action: { required: true, check: value => ['buy', 'sell', 'drop', 'ask', 'take', 'leave'].includes(value), code: 'bad_action' },
        shop: { check: isString(120), code: 'no_shop' },
        stockId: { check: isString(80), code: 'not_stocked' },
        itemKey: { check: isString(80), code: 'no_item' },
        npc: { check: isString(80), code: 'no_target' },
    }),
    hint: closed({
        seq: SEQ,
        requestId: { required: true, check: isString(120), code: 'bad_request_id' },
        puzzleId: { required: true, check: isString(48), code: 'no_lead' },
    }),
    skip: closed({ seq: SEQ }),
    forget: closed({ confirm: { required: true, check: value => value === true, code: 'confirm_required' } }),
    present: closed({
        seq: SEQ,
        requestId: { required: true, check: isString(120), code: 'bad_request_id' },
        statement: { check: isString(80), code: 'statement_unknown' },
        evidence: {
            required: true,
            check: value => isPlainObject(value) && Object.keys(value).length === 1
                && ['item', 'fact', 'npc'].includes(Object.keys(value)[0]) && isString(80)(Object.values(value)[0]),
            code: 'evidence_unknown',
        },
    }),
    table: closed({
        seq: SEQ,
        voice: { check: isAssetChoice },
        art: { check: isAssetChoice },
        customPrompt: { check: value => value === null || isString(CUSTOM_PROMPT_MAX_CHARS)(value), code: 'bad_custom_prompt' },
        writeForPlayer: { check: value => typeof value === 'boolean', code: 'bad_write_for_player' },
        personaMode: { check: value => PERSONA_MODES.includes(value), code: 'bad_persona_mode' },
        prose: { check: nested(proseShape), code: 'bad_prose' },
        story: { check: value => isStoryPatchValid(value), code: 'bad_story' },
        tropeGuard: { check: nested(tropeGuardShape), code: 'bad_trope_guard' },
        useArtPacks: { check: value => typeof value === 'boolean', code: 'bad_use_art_packs' },
        moments: { check: value => typeof value === 'boolean', code: 'bad_moments' },
        exactMeters: { check: value => typeof value === 'boolean', code: 'bad_exact_meters' },
        matchGmOutfitToGenre: { check: value => typeof value === 'boolean', code: 'bad_match_gm_outfit' },
        ownLook: { check: value => typeof value === 'boolean', code: 'bad_own_look' },
        gmOutfitChoice: { check: value => value === null || nested(gmOutfitChoiceShape)(value), code: 'bad_gm_outfit_choice' },
        autoArt: { check: nested(autoArtShape), code: 'bad_auto_art' },
        length: { check: value => typeof value === 'string' && Object.hasOwn(LENGTHS, value), code: 'bad_length' },
    }),
    settings: closed({
        revision: SETTINGS_REVISION,
        patch: { required: true, check: nested(settingsPatch) },
    }),
    ui: closed({
        revision: SETTINGS_REVISION,
        ui: { required: true, check: isPlainObject, code: 'bad_ui_value' },
    }),
    uiReset: closed({
        revision: SETTINGS_REVISION,
        group: { check: value => value === null || (typeof value === 'string' && value.length <= 20), code: 'bad_ui_value' },
    }),
    uiProfile: closed({
        name: { required: true, check: isString(200), code: 'bad_ui_profile' },
        ui: { required: true, check: isPlainObject, code: 'bad_ui_value' },
    }),
    uiProfileUpdate: closed({
        name: { check: isString(200), code: 'bad_ui_profile' },
        ui: { check: isPlainObject, code: 'bad_ui_value' },
    }),
    uiProfileCopy: closed({
        name: { check: isString(200), code: 'bad_ui_profile' },
    }),
    campaignLook: closed({
        ui: { required: true, check: value => value === null || isPlainObject(value), code: 'bad_ui_value' },
    }),
    acceptStorySummary: closed({
        text: { required: true, check: isString(CAMPAIGN_NOTES_MAX), code: 'bad_summary' },
        throughTurn: { required: true, check: value => Number.isInteger(value) && value >= 0, code: 'bad_turn' },
        fingerprint: { check: isString(120), code: 'bad_fingerprint' },
    }),
    remove: closed({
        confirm: { required: true, check: isString(400), code: 'confirm_mismatch' },
        status: { check: value => value === 'active' || value === 'ending' || value === 'archived', code: 'bad_status' },
        seq: { check: value => Number.isInteger(value) && value >= 0, code: 'bad_seq' },
        revision: { check: isSeq, code: 'bad_revision' },
        liveId: { check: value => value === null || isString(40)(value), code: 'bad_id' },
        liveSeq: { check: value => value === null || isSeq(value), code: 'bad_seq' },
    }),
    adaptGm: closed({
        avatar: { required: true, check: value => typeof value === 'string' && /^[^/\\]{1,200}\.png$/i.test(value) && !value.startsWith('.'), code: 'bad_avatar' },
    }),
    suggest: closed({
        personaId: { required: true, check: PERSONA_ID, code: 'bad_persona' },
        noteIds: { check: NOTE_IDS, code: 'too_many_notes' },
    }),
    generateField: closed({
        field: { required: true, check: value => SETUP_FIELD_KEYS.includes(value), code: 'bad_field' },
        active: { required: true, check: nested(closed({
            account: { required: true, check: value => typeof value === 'string' && value.length > 0 && value.length <= 256 },
            settingsRevision: { required: true, check: value => Number.isSafeInteger(value) && value >= 0 },
        })), code: 'invalid_acknowledgement' },
        values: { required: true, check: nested(closed(Object.fromEntries(SETUP_FIELD_KEYS.map(key => [key, { check: isString(2000) }])))), code: 'bad_values' },
        options: { check: isStringList(40, 40), code: 'bad_options' },
    }),
    note: closed({
        name: { required: true, check: isString(60), code: 'bad_note' },
        text: { required: true, check: isString(CAMPAIGN_NOTES_MAX), code: 'bad_note' },
        personaId: { check: value => value === null || PERSONA_ID(value), code: 'bad_note' },
        scenarioId: { check: value => value === null || (typeof value === 'string' && value.length <= 48), code: 'bad_note' },
    }),
    artDownload: closed({}),
    downloadAll: closed({
        packs: { check: value => Array.isArray(value) && value.length <= 64 && value.every(id => typeof id === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(id)), code: 'bad_packs' },
    }),
    artGenerate: closed({
        kind: { check: value => value === 'background' || value === 'sprite', code: 'bad_asset_kind' },
        purpose: { check: value => value === 'slot' || value === 'gm-outfit', code: 'bad_request' },
        genre: { check: value => value === null || GENRE_ID(value), code: 'unknown_genre' },
        outfitGroupId: { check: value => value === null || (typeof value === 'string' && /^[a-z0-9-]{1,48}$/.test(value)), code: 'bad_request' },
        wearing: { check: isString(320), code: 'bad_asset_subject' },
        applyOutfit: { check: isBoolean, code: 'bad_request' },
        slot: { check: isString(64), code: 'bad_asset_slot' },
        label: { check: isString(80), code: 'bad_asset_label' },
        subject: { check: isString(400), code: 'bad_asset_subject' },
        styleNote: { check: isString(240), code: 'bad_asset_style' },
        locationName: { check: isString(120), code: 'bad_asset_label' },
        sceneSummary: { check: isString(600), code: 'bad_asset_subject' },
        actorName: { check: isString(120), code: 'bad_asset_label' },
        actorRole: { check: isString(160), code: 'bad_asset_label' },
        expression: { check: value => typeof value === 'string' && /^[a-z][a-z-]{0,23}$/.test(value), code: 'bad_asset_expression' },
        chromaKey: { check: value => value === 'magenta' || value === 'green', code: 'bad_chroma_key' },
        cutout: { check: isBoolean, code: 'bad_cutout' },
        useReference: { check: isBoolean, code: 'bad_request' },
        referenceSource: { check: value => value === null || ['persona', 'asset', 'gm', 'cast'].includes(value), code: 'bad_reference' },
        referenceAssetId: { check: value => value === null || (typeof value === 'string' && /^[a-z0-9-]{1,40}$/.test(value)), code: 'bad_asset_id' },
        expressions: {
            check: value => Array.isArray(value)
                && value.length >= 1
                && value.length <= 14
                && value.every(item => typeof item === 'string' && /^[a-z][a-z-]{0,23}$/.test(item)),
            code: 'invalid_expression_pack',
        },
        backgroundJob: { check: isBoolean, code: 'bad_request' },
        autoAssign: { check: isBoolean, code: 'bad_request' },
        auto: { check: isBoolean, code: 'bad_request' },
        focal: {
            check: value => isPlainObject(value)
                && (value.x === undefined || (typeof value.x === 'number' && Number.isFinite(value.x)))
                && (value.y === undefined || (typeof value.y === 'number' && Number.isFinite(value.y))),
            code: 'bad_focal',
        },
    }),
    artUpload: closed({
        kind: { check: value => value === 'background' || value === 'sprite', code: 'bad_asset_kind' },
        slot: { check: value => value === null || (typeof value === 'string' && value.length <= 64), code: 'bad_slot' },
        data: { required: true, check: value => typeof value === 'string' && value.length > 0, code: 'missing_image' },
        mime: { check: value => value === null || (typeof value === 'string' && value.length <= 64), code: 'bad_image_type' },
        label: { check: value => typeof value === 'string' && value.length <= 120, code: 'bad_label' },
        cutout: { check: value => typeof value === 'boolean', code: 'bad_cutout' },
        focal: {
            check: value => value === null || (isPlainObject(value)
                && (value.x === undefined || (typeof value.x === 'number' && Number.isFinite(value.x)))
                && (value.y === undefined || (typeof value.y === 'number' && Number.isFinite(value.y)))),
            code: 'bad_focal',
        },
        focalX: { check: value => typeof value === 'number' && Number.isFinite(value), code: 'bad_focal' },
        focalY: { check: value => typeof value === 'number' && Number.isFinite(value), code: 'bad_focal' },
    }),
    workshop: closed({
        campaignId: { check: value => value === null || (typeof value === 'string' && value.length <= 40), code: 'bad_campaign' },
        target: { check: isPlainObject, code: 'bad_target' },
        expressions: { check: value => Array.isArray(value) && value.length <= 14 && value.every(item => typeof item === 'string' && item.length <= 24), code: 'bad_faces' },
        expression: { check: isString(24), code: 'bad_faces' },
        details: { check: isString(400), code: 'bad_asset_subject' },
        chromaKey: { check: value => value === 'magenta' || value === 'green', code: 'bad_chroma_key' },
        cutout: { check: isBoolean, code: 'bad_cutout' },
        usePixaiRef: { check: isBoolean, code: 'bad_use_pixai_ref' },
        data: { check: value => typeof value === 'string' && value.length > 0, code: 'missing_image' },
        groupId: { check: isString(64), code: 'bad_request' },
        person: { check: isString(80), code: 'bad_target' },
        action: { check: isString(16), code: 'bad_action' },
        spriteChoice: { check: SPRITE_CHOICE, code: 'bad_sprite_set' },
        requestId: { check: isString(80), code: 'bad_request_id' },
        mode: { check: value => value === 'direct' || value === 'draft', code: 'bad_prompt_mode' },
        context: { check: isBoolean, code: 'bad_prompt_mode' },
        prompts: {
            check: value => isPlainObject(value) && Object.keys(value).length <= 14 && Object.values(value).every(entry => isPlainObject(entry)
                && typeof entry.prompt === 'string' && entry.prompt.length <= 20000
                && (entry.negative === undefined || (typeof entry.negative === 'string' && entry.negative.length <= 8000))),
            code: 'bad_prompts',
        },
    }),
    artAssign: closed({
        slot: { required: true, check: value => typeof value === 'string' && value.length > 0 && value.length <= 64, code: 'bad_slot' },
        assetId: { check: value => value === null || (typeof value === 'string' && value.length <= 64), code: 'bad_asset_id' },
        focal: {
            check: value => value === null || (isPlainObject(value)
                && (value.x === undefined || (typeof value.x === 'number' && Number.isFinite(value.x)))
                && (value.y === undefined || (typeof value.y === 'number' && Number.isFinite(value.y)))
                && (value.headTop === undefined || (typeof value.headTop === 'number' && Number.isFinite(value.headTop)))
                && (value.headH === undefined || (typeof value.headH === 'number' && Number.isFinite(value.headH)))),
            code: 'bad_focal',
        },
        focalX: { check: value => typeof value === 'number' && Number.isFinite(value), code: 'bad_focal' },
        focalY: { check: value => typeof value === 'number' && Number.isFinite(value), code: 'bad_focal' },
    }),
    save: closed({
        seq: SEQ,
        revision: { check: isSeq, code: 'bad_revision' },
        requestId: { required: true, check: isString(120), code: 'bad_request_id' },
        confirm: { required: true, check: value => value === true, code: 'confirm_required' },
        slot: { check: isSlot, code: 'slot_unknown' },
        replace: { check: value => typeof value === 'boolean', code: 'bad_request' },
    }),
    load: closed({
        slot: { check: isSlot, code: 'slot_unknown' },
        revision: { check: isSeq, code: 'bad_revision' },
        currentId: { check: value => value === null || isString(40)(value), code: 'bad_id' },
        currentSeq: { check: value => value === null || isSeq(value), code: 'bad_seq' },
        requestId: { required: true, check: isString(120), code: 'bad_request_id' },
        confirm: { required: true, check: value => value === true, code: 'confirm_required' },
        park: { check: value => value === null || isString(40)(value), code: 'bad_id' },
    }),
    restart: closed({
        from: { required: true, check: value => value === 'beginning' || value === 'save', code: 'bad_restart_point' },
        requestId: { required: true, check: isString(120), code: 'bad_request_id' },
        confirm: { required: true, check: value => value === true, code: 'confirm_required' },
        park: { check: value => value === null || isString(40)(value), code: 'bad_id' },
    }),
    activate: closed({
        seq: { check: isSeq, code: 'bad_seq' },
        revision: { check: isSeq, code: 'bad_revision' },
        requestId: { check: isString(120), code: 'bad_request_id' },
        park: { check: value => value === null || isString(40)(value), code: 'bad_id' },
    }),
    castSelectionCreate: closed({
        items: { check: value => Array.isArray(value) && value.length <= 100 && value.every(castSelectionItemCheck), code: 'bad_cast_item' },
    }),
    castSelectionUpdate: closed({
        op: { required: true, check: value => ['add', 'remove', 'roles', 'all', 'clear', 'undo'].includes(value), code: 'bad_op' },
        revision: { check: isSeq, code: 'bad_revision' },
        items: { check: value => Array.isArray(value) && value.length <= 100 && value.every(castSelectionItemCheck), code: 'bad_cast_item' },
        keys: { check: value => Array.isArray(value) && value.length <= 100 && value.every(isString(240)), code: 'bad_cast_item' },
        roles: {
            check: value => isPlainObject(value)
                && Object.keys(value).length <= 100
                && Object.entries(value).every(([k, r]) => typeof k === 'string' && k.length > 0 && k.length <= 240 && (r === 'guest' || r === 'starter')),
            code: 'bad_cast_role',
        },
        role: { check: value => value === 'guest' || value === 'starter', code: 'bad_cast_role' },
        q: { check: isString(200), code: 'bad_query' },
        tag: { check: isString(80), code: 'bad_tag' },
    }),
    castSelectionFreeze: closed({
        revision: { check: value => Number.isInteger(value) && value >= 0, code: 'bad_revision' },
    }),
    castPriority: closed({
        seq: SEQ,
        requestId: { check: isString(120), code: 'bad_request_id' },
        guestId: { required: true, check: value => value === null || (typeof value === 'string' && CAST_GUEST_ID.test(value)), code: 'bad_guest_id' },
    }),
    campaignColours: closed({
        revision: { check: value => value === undefined || isSeq(value), code: 'bad_revision' },
        changes: { check: value => value === undefined || (Array.isArray(value) && value.length <= 64), code: 'bad_colour_value' },
        resetAll: { check: value => value === undefined || typeof value === 'boolean', code: 'bad_colour_value' },
        preserveLocked: { check: value => value === undefined || typeof value === 'boolean', code: 'bad_colour_value' },
    }),
    audioRename: closed({
        name: { required: true, check: value => typeof value === 'string' && value.trim().length > 0 && value.length <= AUDIO_NAME_MAX * 2, code: 'bad_name' },
    }),
    audioAssignments: closed({
        revision: { required: true, check: isSeq, code: 'bad_revision' },
        music: { check: value => isAssignmentsPatch({ music: value }), code: 'bad_audio_slot' },
        sfx: { check: value => isAssignmentsPatch({ sfx: value }), code: 'bad_audio_slot' },
    }),
    campaignAudio: closed({
        revision: { required: true, check: isSeq, code: 'bad_revision' },
        music: { check: value => isAssignmentsPatch({ music: value }), code: 'bad_audio_slot' },
        sfx: { check: value => isAssignmentsPatch({ sfx: value }), code: 'bad_audio_slot' },
        resetAll: { check: value => typeof value === 'boolean', code: 'bad_audio_slot' },
    }),
    audioProviderKey: closed({
        key: { check: isString(400), code: 'bad_key' },
        url: { check: isString(600), code: 'bad_url' },
    }),
    audioGenerate: closed({
        provider: { required: true, check: value => typeof value === 'string' && /^[a-z][a-z0-9-]{1,40}$/.test(value), code: 'bad_provider' },
        kind: { required: true, check: value => value === 'music' || value === 'sfx', code: 'bad_kind' },
        description: { required: true, check: value => typeof value === 'string' && value.trim().length > 0 && value.length <= DESCRIPTION_MAX, code: 'bad_description' },
        seconds: { check: value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 600, code: 'bad_seconds' },
        loop: { check: value => typeof value === 'boolean', code: 'bad_loop' },
    }),
    voices: closed({
        revision: { check: isSeq, code: 'bad_revision' },
        mode: { check: value => VOICE_MODES.includes(value), code: 'bad_voice_mode' },
        provider: { check: value => value === '' || VOICE_PROVIDER_IDS.includes(value), code: 'bad_provider' },
        custom: { check: isVoiceCustom, code: 'bad_url' },
        entries: { check: isVoiceEntries, code: 'bad_voice' },
        resetAll: { check: value => typeof value === 'boolean', code: 'bad_voice' },
        key: { check: isString(400), code: 'bad_key' },
        keyFor: { check: value => ['elevenlabs', 'openai', 'custom'].includes(value), code: 'bad_provider' },
    }),
    campaignVoices: closed({
        revision: { required: true, check: isSeq, code: 'bad_revision' },
        entries: { check: isVoiceEntries, code: 'bad_voice' },
        resetAll: { check: value => typeof value === 'boolean', code: 'bad_voice' },
    }),
    voiceSpeak: closed({
        campaignId: { check: value => typeof value === 'string' && value.length <= 128, code: 'bad_campaign' },
        speakerKey: { check: isString(160), code: 'bad_voice' },
        narrator: { check: value => typeof value === 'boolean', code: 'bad_voice' },
        text: { required: true, check: value => typeof value === 'string' && value.length <= VOICE_TEXT_MAX * 2, code: 'bad_text' },
        provider: { check: value => ['elevenlabs', 'openai', 'custom'].includes(value), code: 'bad_provider' },
        voiceId: { check: isString(160), code: 'bad_voice' },
        lineKey: { check: isString(200), code: 'bad_voice' },
    }),
    audioKeep: closed({
        name: { check: value => typeof value === 'string' && value.length <= AUDIO_NAME_MAX * 2, code: 'bad_name' },
    }),
    retryBattle: closed({
        round: { check: value => value === undefined || (Number.isInteger(value) && value >= 1 && value <= 999), code: 'bad_round' },
        seq: { check: value => value === undefined || (Number.isInteger(value) && value >= 0), code: 'bad_seq' },
    }),
    empty: closed({}),
    spotifyStart: closed({
        origin: { required: true, check: isString(200), code: 'bad_origin' },
    }),
    spotifyFinish: closed({
        address: { required: true, check: isString(2000), code: 'bad_return_address' },
    }),
    spotifyPlay: closed({
        uri: { required: true, check: isString(300), code: 'bad_spotify_link' },
        deviceId: { check: isSpotifyDevice, code: 'bad_device' },
    }),
    spotifyDevice: closed({
        deviceId: { check: isSpotifyDevice, code: 'bad_device' },
    }),
    spotifyVolume: closed({
        percent: { required: true, check: value => Number.isInteger(value) && value >= 0 && value <= 100, code: 'bad_volume' },
        deviceId: { check: isSpotifyDevice, code: 'bad_device' },
    }),
});

const GM_ID = /^[a-z][a-z0-9-]{0,63}$/;
const GM_FILE = /^[a-z][a-z0-9-]{0,40}\.(png|webp|jpe?g|gif)$/;
const AVATAR_FILE = /^[^/\\]{1,200}\.png$/i;
const ART_CHAPTER = /^[a-z][a-z0-9-]{0,63}$/;
const AUDIO_CHAPTER = /^audio-[a-z0-9][a-z0-9-]{0,56}$/;
const AUDIO_KIND = /^(?:music|sfx)$/;
const AUDIO_FILE = /^[a-z0-9][a-z0-9-]{0,80}\.mp3$/;
const ART_ASSET_ID = /^[a-z0-9][a-z0-9-]{0,80}$/;

const QUERIES = Object.freeze({
    none: [],
    turns: ['before', 'limit'],
    archive: ['cursor', 'limit', 'kind'],
    kind: ['kind'],
    export: ['format'],
    thumbnail: ['preset'],
    portrait: ['v'],
    sheet: ['catalogue'],
    artAsset: ['variant', 'v'],
    stream: ['after'],
    castLibrary: ['q', 'tag', 'cursor', 'limit'],
    workshop: ['campaign', 'q'],
    workshopExport: ['campaign', 'person', 'faces', 'asset', 'part', 'check'],
    castList: ['cursor', 'limit'],
    audioUpload: ['kind', 'name'],
    audioAssignments: ['campaign'],
    voices: ['campaign'],
    generations: ['campaignId', 'draftId', 'buildId', 'live'],
});

function checkQuery(request, allowed) {
    for (const key of Object.keys(request.query ?? {})) {
        if (!allowed.includes(key)) throw new RequestError(400, 'unknown_field', `'${key}' is not a query this route accepts.`);
    }
}

/** Which Hall is asking: 'kamige', or nothing for campaigns. */
function storyKind(request) {
    const { kind } = request.query;
    if (kind === undefined) return null;
    if (kind !== 'kamige') throw new RequestError(400, 'bad_kind', 'kind must be kamige when it is given.');
    return kind;
}

function intQuery(value, { min, max, fallback, code }) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d{1,7}$/.test(value)) throw new RequestError(400, code, 'That number is not valid.');
    const number = Number(value);
    if (number < min || number > max) throw new RequestError(400, code, 'That number is out of range.');
    return number;
}

function accountRoot(request) {
    const root = request.user?.directories?.root;
    if (typeof root !== 'string' || !root) throw new RequestError(401, 'no_account', 'Sign in to play Boxes & Kitties.');
    bk.rememberDirectories(root, request.user.directories);
    return root;
}

function sendError(response, error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    // A full disk is the reader's to fix, so it keeps its own message and the space figures.
    const expected = status === 507 && error?.code === 'not_enough_space';
    if (status >= 500 && !expected) {
        console.error('[boxes-and-kitties]', error);
        // A model or image provider that failed upstream keeps its own words, sanitised.
        const upstream = status >= 502 && status <= 504 && error?.name === 'StoreError' ? failureDetail(error.message) : '';
        if (!response.headersSent) response.status(status).json({ error: error?.code ?? 'server_error', message: upstream ? `The provider returned an error: ${upstream}` : SERVER_FAULT });
        return;
    }
    const body = { error: error.code ?? 'bad_request', message: redactSecrets(error.message) };
    if (error.state !== undefined) body.state = error.state;
    if (error.settings !== undefined) body.settings = error.settings;
    if (typeof error.reason === 'string') body.reason = error.reason;
    if (Array.isArray(error.problems)) body.problems = error.problems;
    // Play can offer to write the rest itself.
    if (error.unfinished) body.unfinished = true;
    if (Array.isArray(error.active)) body.active = error.active;
    if (error.save !== undefined) body.save = error.save;
    if (error.job !== undefined) body.job = error.job;
    if (error.chatroom !== undefined) body.chatroom = error.chatroom;
    if (error.chatroomStyles !== undefined) body.chatroomStyles = error.chatroomStyles;
    if (error.disk !== undefined) body.disk = error.disk;
    if (error.generation !== undefined) body.generation = error.generation;
    if (!response.headersSent) response.status(status).json(body);
}

// Wraps a handler: checks the query allow-list and maps errors to the shared shape.
function route(query, handler) {
    return async (request, response) => {
        try {
            checkQuery(request, query);
            await handler(request, response);
        } catch (error) {
            sendError(response, error);
        }
    };
}

function sendResult(response, { status, body }) {
    response.status(status).json(body);
}

function playRoute(schema, command) {
    return route(QUERIES.none, async (request, response) => {
        const body = schema(request.body);
        sendResult(response, await command(accountRoot(request), request.params.id, body));
    });
}

const TARGET_ID = /^[A-Za-z0-9_-]{1,96}$/;

function generationContext(request) {
    const root = accountRoot(request);
    return { root, directories: request.user.directories, owner: generations.generationOwner(root, request.user.profile?.handle) };
}

function targetId(value) {
    return typeof value === 'string' && TARGET_ID.test(value) ? value : null;
}

// Long commands get a durable ticket. A repeated X-BK-Submission returns the
// first ticket instead of running the work twice, and the answer carries the
// ticket so a tab that loses this response can still follow the work.
async function sendGeneration(request, response, { kind, body = null, target = {}, keepResult = false }, run) {
    const context = generationContext(request);
    const outcome = await generations.runGeneration({
        ...context,
        kind,
        target,
        keepResult,
        submission: request.get('X-BK-Submission') ?? null,
        request: { kind, id: request.params?.id ?? null, body },
    }, () => run(context.root));
    if (outcome.replay) {
        response.status(202).json({ replay: true, generation: outcome.ticket });
        return;
    }
    const { status, body: result } = outcome.result;
    const plain = result && typeof result === 'object' && !Array.isArray(result);
    response.status(status).json(plain ? { ...result, generation: outcome.ticket } : result);
}

function generationRoute(kind, schema, command, { target = 'campaignId' } = {}) {
    return route(QUERIES.none, async (request, response) => {
        const body = schema(request.body);
        const id = request.params.id;
        await sendGeneration(request, response, { kind, body, target: target ? { [target]: targetId(id) } : {} },
            root => command(root, id, body));
    });
}

// A short model call (a suggestion, one field) runs as its own job. With
// X-BK-Async the request returns its ticket at once and the answer waits on it.
function auxRoute(kind, schema, call) {
    return route(QUERIES.none, async (request, response) => {
        const body = schema(request.body);
        const detached = request.get('X-BK-Async') === '1';
        await sendGeneration(request, response, { kind: 'aux', body: { kind, body }, keepResult: true }, async root => {
            const run = signal => call(request, root, body, signal);
            if (detached) {
                bk.startAuxGeneration(root, run);
                return { status: 202, body: {} };
            }
            return { status: 200, body: await bk.runAuxGeneration(root, run) };
        });
    });
}

router.get('/generations', route(QUERIES.generations, async (request, response) => {
    const { campaignId, draftId, buildId, live } = request.query;
    if (live !== undefined && live !== '1' && live !== '0') throw new RequestError(400, 'bad_live', 'Use live=1 or live=0.');
    response.json({
        generations: generations.listGenerations({
            ...generationContext(request),
            campaignId: campaignId === undefined ? null : targetId(campaignId) ?? '-',
            draftId: draftId === undefined ? null : targetId(draftId) ?? '-',
            buildId: buildId === undefined ? null : targetId(buildId) ?? '-',
            live: live === '1',
        }),
    });
}));

router.get('/generations/:id', route(QUERIES.none, async (request, response) => {
    response.json({ generation: generations.readGeneration({ ...generationContext(request), id: request.params.id }) });
}));

router.post('/generations/stop-by-submission', route(QUERIES.none, async (request, response) => {
    const schema = closed({
        submission: { required: true, check: value => typeof value === 'string' && /^[A-Za-z0-9._:-]{8,200}$/.test(value), code: 'bad_submission' },
    });
    const body = schema(request.body);
    response.json({ generation: await generations.stopGenerationBySubmission({ ...generationContext(request), submission: body.submission }) });
}));

router.post('/generations/:id/stop', route(QUERIES.none, async (request, response) => {
    SCHEMAS.empty(request.body);
    response.json({ generation: await generations.stopGeneration({ ...generationContext(request), id: request.params.id }) });
}));

router.post('/generations/:id/retry', route(QUERIES.none, async (request, response) => {
    SCHEMAS.empty(request.body);
    const { ticket, result } = await generations.retryGeneration({ ...generationContext(request), id: request.params.id });
    const status = Number.isInteger(result?.status) ? result.status : 202;
    const body = result?.body && typeof result.body === 'object' && !Array.isArray(result.body) ? result.body : {};
    response.status(status).json({ ...body, generation: ticket });
}));

router.get('/overview', route(QUERIES.kind, async (request, response) => {
    response.json(await bk.overview(accountRoot(request), { kind: storyKind(request) }));
}));

router.get('/rules', route(QUERIES.none, async (request, response) => {
    accountRoot(request);
    response.json(bk.rules());
}));

router.get('/settings', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getSettings(accountRoot(request)));
}));

router.put('/settings', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.settings(request.body);
    response.json(await bk.putSettings(accountRoot(request), body));
}));

// Downloadable art packs stored in shared DATA_ROOT/_cache/boxes-and-kitties/art-packs/.
router.get('/art/packs', route(QUERIES.none, async (request, response) => {
    response.json(await bk.listArtPacks(accountRoot(request)));
}));

router.get('/lorebooks', route(QUERIES.none, async (request, response) => {
    response.json(await bk.listLorebooks(accountRoot(request)));
}));

router.get('/web-search', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getWebSearch(accountRoot(request)));
}));

router.post('/art/packs/:chapter/download', route(QUERIES.none, async (request, response) => {
    SCHEMAS.artDownload(request.body ?? {});
    const { chapter } = request.params;
    if (!ART_CHAPTER.test(chapter)) throw new RequestError(404, 'art_pack_not_found', 'That art pack does not exist.');
    response.json(await bk.downloadArtPack(accountRoot(request), chapter));
}));

router.delete('/art/packs/:chapter', route(QUERIES.none, async (request, response) => {
    const { chapter } = request.params;
    if (!ART_CHAPTER.test(chapter)) throw new RequestError(404, 'art_pack_not_found', 'That art pack does not exist.');
    response.json(await bk.deleteArtPack(accountRoot(request), chapter));
}));

function artVariant(request) {
    const variant = request.query.variant ?? 'full';
    if (variant !== 'full' && variant !== 'phone' && variant !== 'phone-portrait') {
        throw new RequestError(400, 'bad_variant', 'That artwork size is not available.');
    }
    return variant;
}

function sendArt(response, found) {
    response.set('Content-Type', found.contentType);
    response.set('Cache-Control', 'private, no-cache');
    response.set('X-Content-Type-Options', 'nosniff');
    response.set('X-BK-Art-Source', found.source);
    response.sendFile(found.filePath);
}

// A picture the game has not reached and one that does not exist get the same answer.
router.get('/campaigns/:id/story/:picture', route(QUERIES.artAsset, async (request, response) => {
    const variant = artVariant(request);
    const found = await bk.getStoryPicture(accountRoot(request), request.params.id, request.params.picture, { variant });
    if (!found || found.error) throw new RequestError(404, 'not_found', 'No such picture in this story.');
    sendArt(response, found);
}));

router.get('/art/asset/:id', route(QUERIES.artAsset, async (request, response) => {
    const { id } = request.params;
    if (!ART_ASSET_ID.test(id)) throw new RequestError(404, 'unknown_asset', 'No such artwork.');
    const variant = artVariant(request);
    const found = await bk.getArtAsset(accountRoot(request), id, { variant });
    if (found?.error) {
        response.status(404).json({
            error: found.error,
            message: found.error === 'art_not_installed' ? 'Install the matching art pack to view this artwork.' : 'No such artwork.',
            chapter: found.chapter ?? null,
        });
        return;
    }
    sendArt(response, found);
}));

router.get('/art/qig/status', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getQigArtStatus(accountRoot(request)));
}));

// Optional assets: one catalogue for art and audio packs, plus the server-wide Download all job.
router.get('/assets/optional', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getOptionalAssets(accountRoot(request)));
}));

router.get('/assets/download-all', route(QUERIES.none, async (request, response) => {
    response.json({ job: await bk.getDownloadAllJob(accountRoot(request)) });
}));

router.post('/assets/download-all', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.downloadAll(request.body ?? {});
    response.json({ job: await bk.startDownloadAllJob(accountRoot(request), { packs: body.packs ?? null }) });
}));

for (const action of ['pause', 'resume', 'cancel', 'retry-failed', 'dismiss']) {
    router.post(`/assets/download-all/${action}`, route(QUERIES.none, async (request, response) => {
        SCHEMAS.empty(request.body ?? {});
        response.json({ job: await bk.controlDownloadAllJob(accountRoot(request), action) });
    }));
}

// Audio: bundled core sounds from the app folder, optional packs from the shared cache.
router.get('/audio/catalogue', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getAudioCatalogue(accountRoot(request)));
}));

router.get('/audio/credits', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getAudioCredits(accountRoot(request)));
}));

router.post('/audio/packs/:chapter/download', route(QUERIES.none, async (request, response) => {
    SCHEMAS.artDownload(request.body ?? {});
    const { chapter } = request.params;
    if (!AUDIO_CHAPTER.test(chapter)) throw new RequestError(404, 'audio_pack_not_found', 'No such audio pack.');
    response.json(await bk.downloadAudioPack(accountRoot(request), chapter));
}));

router.delete('/audio/packs/:chapter', route(QUERIES.none, async (request, response) => {
    const { chapter } = request.params;
    if (!AUDIO_CHAPTER.test(chapter)) throw new RequestError(404, 'audio_pack_not_found', 'No such audio pack.');
    response.json(await bk.deleteAudioPack(accountRoot(request), chapter));
}));

// Serve from the file's own folder so the dotfile guard checks only the file name,
// not install paths such as ~/.local/share.
function sendAudioBytes(response, filePath) {
    response.sendFile(path.basename(filePath), { root: path.dirname(filePath), acceptRanges: true, cacheControl: false, lastModified: true, dotfiles: 'deny' });
}

function sendAudioFile(response, filePath) {
    if (!filePath) throw new RequestError(404, 'unknown_audio', 'No such sound.');
    response.set('Content-Type', 'audio/mpeg');
    response.set('Accept-Ranges', 'bytes');
    // File names carry their version, so a day of caching never serves stale audio.
    response.set('Cache-Control', 'private, max-age=86400');
    response.set('X-Content-Type-Options', 'nosniff');
    sendAudioBytes(response, filePath);
}

router.get('/audio/core/:kind/:file', route(QUERIES.none, async (request, response) => {
    const { kind, file } = request.params;
    if (!AUDIO_KIND.test(kind) || !AUDIO_FILE.test(file)) throw new RequestError(404, 'unknown_audio', 'No such sound.');
    sendAudioFile(response, await bk.getCoreAudioFile(accountRoot(request), kind, file));
}));

router.get('/audio/pack/:chapter/:kind/:file', route(QUERIES.none, async (request, response) => {
    const { chapter, kind, file } = request.params;
    if (!AUDIO_CHAPTER.test(chapter) || !AUDIO_KIND.test(kind) || !AUDIO_FILE.test(file)) {
        throw new RequestError(404, 'unknown_audio', 'No such sound.');
    }
    sendAudioFile(response, await bk.getPackAudioFile(accountRoot(request), chapter, kind, file));
}));

// Account audio Library: the player's own sounds, referenced by id from slots.
const AUDIO_JOB_ID = /^job-[a-z2-7]{12}$/;
const AUDIO_PROVIDER_ID = /^[a-z][a-z0-9-]{1,40}$/;

function audioIdParam(request, name = 'audioId') {
    const id = request.params[name];
    if (!AUDIO_LIBRARY_ID.test(id)) throw new RequestError(404, 'not_found', 'That sound is not in your Library.');
    return id;
}

function jobIdParam(request) {
    const id = request.params.jobId;
    if (!AUDIO_JOB_ID.test(id)) throw new RequestError(404, 'not_found', 'That sound is no longer waiting.');
    return id;
}

function sendStoredAudio(response, { file, mime }, cacheControl) {
    response.set('Content-Type', mime);
    response.set('Accept-Ranges', 'bytes');
    response.set('Cache-Control', cacheControl);
    response.set('X-Content-Type-Options', 'nosniff');
    response.set('Content-Security-Policy', 'default-src \'none\'; media-src \'self\'; sandbox');
    sendAudioBytes(response, file);
}

router.get('/audio/library', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getAudioLibrary(accountRoot(request)));
}));

router.put('/audio/library', route(QUERIES.audioUpload, async (request, response) => {
    const kind = request.query.kind;
    if (kind !== 'music' && kind !== 'sfx') throw new RequestError(400, 'bad_kind', 'Choose music or a sound effect.');
    const name = typeof request.query.name === 'string' ? request.query.name.slice(0, 400) : '';
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const contentType = String(request.get('content-type') ?? '');
    response.status(201).json(await bk.uploadAudio(accountRoot(request), body, { kind, name, contentType }));
}));

router.get('/audio/library/:audioId', route(QUERIES.none, async (request, response) => {
    const id = audioIdParam(request);
    sendStoredAudio(response, await bk.getAudioLibraryFile(accountRoot(request), id), 'private, max-age=3600');
}));

router.patch('/audio/library/:audioId', route(QUERIES.none, async (request, response) => {
    const id = audioIdParam(request);
    const body = SCHEMAS.audioRename(request.body);
    response.json(await bk.renameAudioItem(accountRoot(request), id, body.name));
}));

router.delete('/audio/library/:audioId', route(QUERIES.none, async (request, response) => {
    const id = audioIdParam(request);
    response.json(await bk.removeAudioItem(accountRoot(request), id));
}));

router.get('/audio/assignments', route(QUERIES.audioAssignments, async (request, response) => {
    const campaign = typeof request.query.campaign === 'string' ? request.query.campaign.slice(0, 128) : '';
    response.json(await bk.getAudioAssignments(accountRoot(request), campaign));
}));

router.put('/audio/assignments', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.audioAssignments(request.body);
    if (!body.music && !body.sfx) throw new RequestError(400, 'bad_audio_slot', 'Choose a slot to change.');
    response.json(await bk.putAudioAssignments(accountRoot(request), body));
}));

// AI audio: keys stay in the account's secrets file and never come back in a reply.
router.get('/audio/providers', route(QUERIES.none, async (request, response) => {
    const root = accountRoot(request);
    response.json(await bk.getAudioProviders(root, request.user.directories));
}));

router.put('/audio/providers/:providerId/key', route(QUERIES.none, async (request, response) => {
    const root = accountRoot(request);
    if (!AUDIO_PROVIDER_ID.test(request.params.providerId)) throw new RequestError(404, 'not_found', 'That audio service is not available.');
    const body = SCHEMAS.audioProviderKey(request.body);
    if (body.key === undefined && body.url === undefined) throw new RequestError(400, 'bad_key', 'Add a key or an address.');
    response.json(await bk.putAudioProviderKey(root, request.user.directories, request.params.providerId, body));
}));

router.post('/audio/generate', route(QUERIES.none, async (request, response) => {
    const root = accountRoot(request);
    const body = SCHEMAS.audioGenerate(request.body);
    const allowPrivate = request.user?.profile?.admin === true;
    response.status(202).json(await bk.generateAudio(root, request.user.directories, body, { allowPrivate }));
}));

// Voices: keys stay in secrets.json; replies carry key presence only.
router.get('/voices', route(QUERIES.voices, async (request, response) => {
    const root = accountRoot(request);
    const campaign = typeof request.query.campaign === 'string' ? request.query.campaign.slice(0, 128) : '';
    response.set('Cache-Control', 'no-store');
    response.json(await bk.getVoices(root, request.user.directories, campaign));
}));

router.put('/voices', route(QUERIES.none, async (request, response) => {
    const root = accountRoot(request);
    const body = SCHEMAS.voices(request.body);
    response.json(await bk.putVoices(root, request.user.directories, body));
}));

router.get('/voices/:providerId/list', route(QUERIES.none, async (request, response) => {
    const root = accountRoot(request);
    const controller = new AbortController();
    response.on('close', () => controller.abort());
    response.json(await bk.listVoiceOptions(root, request.user.directories, request.params.providerId, { signal: controller.signal }));
}));

router.post('/voice/speak', route(QUERIES.none, async (request, response) => {
    const root = accountRoot(request);
    const body = SCHEMAS.voiceSpeak(request.body);
    const controller = new AbortController();
    request.on('aborted', () => controller.abort());
    response.on('close', () => {
        if (!response.writableFinished) controller.abort();
    });
    const allowPrivate = request.user?.profile?.admin === true;
    const result = await bk.speakVoice(root, request.user.directories, body, { allowPrivate, signal: controller.signal });
    response.set('Content-Type', result.mime);
    response.set('Cache-Control', 'private, no-store');
    response.set('X-Content-Type-Options', 'nosniff');
    response.set('X-Bk-Voice-Cache', result.cached ? 'hit' : 'miss');
    response.send(result.audio);
}));

router.delete('/voice/cache', route(QUERIES.none, async (request, response) => {
    response.json(await bk.clearVoiceCacheFor(accountRoot(request)));
}));

// Spotify: PKCE sign-in and Spotify Connect. Tokens stay in secrets.json and memory, never in a reply.
function spotifyAbort(request, response) {
    const controller = new AbortController();
    request.on('aborted', () => controller.abort());
    response.on('close', () => {
        if (!response.writableFinished) controller.abort();
    });
    return controller.signal;
}

async function spotifyContext(request, response) {
    const root = accountRoot(request);
    const { spotifyClientId } = await bk.audioSettingsOf(root);
    response.set('Cache-Control', 'no-store');
    return { root, directories: request.user.directories, clientId: spotifyClientId, signal: spotifyAbort(request, response) };
}

router.get('/spotify/status', route(QUERIES.none, async (request, response) => {
    const { root, directories, clientId, signal } = await spotifyContext(request, response);
    response.json(await spotify.spotifyStatus(root, directories, clientId, { signal }));
}));

router.post('/spotify/auth/start', route(QUERIES.none, async (request, response) => {
    const { root, clientId } = await spotifyContext(request, response);
    const body = SCHEMAS.spotifyStart(request.body);
    const requestOrigin = request.get('origin') || `${request.protocol}://${request.get('host')}`;
    const origin = spotify.checkOrigin(body.origin, requestOrigin);
    if (!origin) throw new RequestError(400, 'bad_origin', 'Open Neconyan at http://127.0.0.1:8000 instead of localhost to connect Spotify.');
    response.json(spotify.startAuth(root, { clientId, origin }));
}));

router.post('/spotify/auth/finish', route(QUERIES.none, async (request, response) => {
    const { root, directories, signal } = await spotifyContext(request, response);
    const body = SCHEMAS.spotifyFinish(request.body);
    const params = spotify.returnParams(body.address);
    if (!params) throw new RequestError(400, 'bad_return_address', 'Paste the whole address Spotify sent you back to.');
    response.json(await spotify.finishAuth(root, directories, params, { signal }));
}));

const SPOTIFY_PAGE = message => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Spotify</title></head><body><p>${message}</p><p><a href="/">Back to Neconyan</a></p></body></html>`;

// Spotify sends the browser here. Nothing from the query is ever written into the page.
router.get('/spotify/callback', async (request, response) => {
    response.set('Cache-Control', 'no-store');
    response.set('Content-Security-Policy', 'default-src \'none\'');
    response.type('html');
    try {
        const root = accountRoot(request);
        const read = key => (typeof request.query[key] === 'string' ? request.query[key] : '');
        await spotify.finishAuth(root, request.user.directories, { code: read('code'), state: read('state'), error: read('error') });
        response.send(SPOTIFY_PAGE('Spotify is connected. You can go back to Boxes &amp; Kitties.'));
    } catch (error) {
        if (!(error instanceof spotify.SpotifyError)) console.error('[boxes-and-kitties] Spotify sign-in failed', error?.message);
        response.status(400).send(SPOTIFY_PAGE('Spotify could not be connected. Go back to Boxes &amp; Kitties and press Connect Spotify again.'));
    }
});

router.post('/spotify/disconnect', route(QUERIES.none, async (request, response) => {
    const { root, directories } = await spotifyContext(request, response);
    SCHEMAS.empty(request.body ?? {});
    response.json(await spotify.disconnect(root, directories));
}));

router.get('/spotify/devices', route(QUERIES.none, async (request, response) => {
    const { root, directories, clientId, signal } = await spotifyContext(request, response);
    response.json(await spotify.listDevices(root, directories, clientId, { signal }));
}));

router.post('/spotify/play', route(QUERIES.none, async (request, response) => {
    const { root, directories, clientId, signal } = await spotifyContext(request, response);
    response.json(await spotify.play(root, directories, clientId, SCHEMAS.spotifyPlay(request.body), { signal }));
}));

router.post('/spotify/pause', route(QUERIES.none, async (request, response) => {
    const { root, directories, clientId, signal } = await spotifyContext(request, response);
    response.json(await spotify.pause(root, directories, clientId, SCHEMAS.spotifyDevice(request.body ?? {}), { signal }));
}));

router.post('/spotify/volume', route(QUERIES.none, async (request, response) => {
    const { root, directories, clientId, signal } = await spotifyContext(request, response);
    response.json(await spotify.setVolume(root, directories, clientId, SCHEMAS.spotifyVolume(request.body), { signal }));
}));

router.get('/audio/jobs', route(QUERIES.none, async (request, response) => {
    response.set('Cache-Control', 'no-store');
    response.json(await bk.getAudioJobs(accountRoot(request)));
}));

for (const action of ['cancel', 'discard']) {
    router.post(`/audio/jobs/:jobId/${action}`, route(QUERIES.none, async (request, response) => {
        const id = jobIdParam(request);
        SCHEMAS.empty(request.body ?? {});
        response.json(await bk.controlAudioJob(accountRoot(request), id, action));
    }));
}

router.post('/audio/jobs/:jobId/keep', route(QUERIES.none, async (request, response) => {
    const id = jobIdParam(request);
    const body = SCHEMAS.audioKeep(request.body ?? {});
    response.status(201).json(await bk.controlAudioJob(accountRoot(request), id, 'keep', body));
}));

router.get('/audio/jobs/:jobId/preview', route(QUERIES.none, async (request, response) => {
    const id = jobIdParam(request);
    sendStoredAudio(response, await bk.getAudioPreviewFile(accountRoot(request), id), 'private, no-cache');
}));

// Table Studio: the look lives in the feature's own settings file, never in
// the main app settings.
router.put('/ui', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.ui(request.body);
    response.json(await bk.putUi(accountRoot(request), body));
}));

router.post('/ui/reset', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.uiReset(request.body);
    response.json(await bk.resetUi(accountRoot(request), body));
}));

router.get('/ui-profiles', route(QUERIES.none, async (request, response) => {
    response.json(await bk.listUiProfiles(accountRoot(request)));
}));

router.post('/ui-profiles', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.uiProfile(request.body);
    sendResult(response, await bk.createUiProfile(accountRoot(request), body));
}));

router.post('/ui-profiles/import', route(QUERIES.none, async (request, response) => {
    sendResult(response, await bk.importUiProfile(accountRoot(request), request.body));
}));

router.put('/ui-profiles/:id', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.uiProfileUpdate(request.body);
    response.json(await bk.updateUiProfile(accountRoot(request), request.params.id, body));
}));

router.delete('/ui-profiles/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.deleteUiProfile(accountRoot(request), request.params.id));
}));

router.get('/ui-profiles/:id/export', route(QUERIES.none, async (request, response) => {
    const file = await bk.exportUiProfile(accountRoot(request), request.params.id);
    const name = file.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'look';
    response.setHeader('Content-Disposition', `attachment; filename="${name}.bk-look.json"`);
    response.json(file);
}));

router.post('/ui-profiles/:id/copy', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.uiProfileCopy(request.body ?? {});
    sendResult(response, await bk.duplicateUiProfile(accountRoot(request), request.params.id, body));
}));

router.get('/gms', route(QUERIES.none, async (request, response) => {
    response.json(await bk.listGms(accountRoot(request)));
}));

router.post('/gms', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.adaptGm(request.body);
    await sendGeneration(request, response, { kind: 'gm', body }, root => bk.adaptGm(root, body, request.user.directories));
}));

router.get('/gms/:gmId', route(QUERIES.none, async (request, response) => {
    if (!GM_ID.test(request.params.gmId)) throw new RequestError(404, 'unknown_gm', 'No Game Master has that id.');
    response.json(await bk.getGm(accountRoot(request), request.params.gmId));
}));

router.get('/gms/:gmId/:file', route(QUERIES.none, async (request, response) => {
    const { gmId, file } = request.params;
    if (!GM_ID.test(gmId) || !GM_FILE.test(file)) throw new RequestError(404, 'not_found', 'No such picture.');
    const found = await bk.gmFile(accountRoot(request), gmId, file);
    if (!found) throw new RequestError(404, 'not_found', 'No such picture.');
    response.set('Cache-Control', 'private, max-age=86400');
    response.set('X-Content-Type-Options', 'nosniff');
    response.sendFile(found);
}));

// The picker shows character avatars through the host's own thumbnail route.
router.get('/avatar-thumbnail/:avatar', route(QUERIES.thumbnail, async (request, response) => {
    const { avatar } = request.params;
    if (!AVATAR_FILE.test(avatar) || avatar.startsWith('.')) throw new RequestError(404, 'not_found', 'No such picture.');
    const preset = request.query.preset;
    if (preset !== undefined && preset !== 'mobile') throw new RequestError(400, 'bad_preset', 'That thumbnail size is not available.');
    const query = new URLSearchParams({ type: 'avatar', file: avatar });
    if (preset) query.set('preset', preset);
    response.set('Cache-Control', 'private, max-age=300');
    response.redirect(302, `/thumbnail?${query}`);
}));

// Roleplay personas, read only. Nothing here writes the account settings.
router.get('/personas', route(QUERIES.none, async (request, response) => {
    response.json(await bk.listPersonasFor(accountRoot(request), request.user.directories));
}));

router.post('/personas/suggest', auxRoute('suggest', SCHEMAS.suggest,
    (request, root, body, signal) => bk.suggestCharacter(root, request.user.directories, body, { signal })));

// Mine Generate: drafts one field with the current connection; nothing is saved.
// A closed tab no longer cancels it: the answer waits on its ticket instead.
router.post('/setup/generate-field', auxRoute('field', SCHEMAS.generateField,
    (request, root, body, signal) => bk.generateSetupField(root, request.user.directories, body, request.user.profile?.handle, { signal })));

router.get('/personas/:persona', route(QUERIES.none, async (request, response) => {
    const { persona } = request.params;
    if (!PERSONA_ID(persona)) throw new RequestError(404, 'unknown_persona', 'No persona has that id.');
    response.json(await bk.getPersona(accountRoot(request), request.user.directories, persona));
}));

// Persona pictures go through the host's own thumbnail route, like character avatars.
router.get('/persona-thumbnail/:persona', route(QUERIES.thumbnail, async (request, response) => {
    const { persona } = request.params;
    if (!PERSONA_ID(persona)) throw new RequestError(404, 'not_found', 'No such picture.');
    const preset = request.query.preset;
    if (preset !== undefined && preset !== 'mobile') throw new RequestError(400, 'bad_preset', 'That thumbnail size is not available.');
    accountRoot(request);
    const query = new URLSearchParams({ type: 'persona', file: persona });
    if (preset) query.set('preset', preset);
    response.set('Cache-Control', 'private, max-age=300');
    response.redirect(302, `/thumbnail?${query}`);
}));

function sendPicture(response, picture) {
    response.set('Content-Type', picture.mime);
    response.set('Cache-Control', 'private, max-age=300');
    response.set('X-Content-Type-Options', 'nosniff');
    response.status(200).send(picture.bytes);
}

router.get('/persona-note-portrait/:persona/:note', route(QUERIES.none, async (request, response) => {
    const { persona, note } = request.params;
    if (!PERSONA_ID(persona) || !NOTE_ID(note)) throw new RequestError(404, 'not_found', 'No such picture.');
    sendPicture(response, await bk.personaNotePortrait(accountRoot(request), request.user.directories, persona, note));
}));

// Campaign notes the player keeps to reuse.
router.get('/notes', route(QUERIES.none, async (request, response) => {
    response.json(await bk.listNotes(accountRoot(request)));
}));

router.post('/notes', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.note(request.body);
    sendResult(response, await bk.createNote(accountRoot(request), body));
}));

router.delete('/notes/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.deleteNote(accountRoot(request), request.params.id));
}));

router.post('/begin', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.begin(request.body);
    await sendGeneration(request, response, { kind: 'begin', body }, root => bk.beginCampaign(root, body));
}));

router.get('/scenarios', route(QUERIES.kind, async (request, response) => {
    response.json(await bk.listScenarios(accountRoot(request), { kind: storyKind(request) }));
}));

router.post('/scenarios', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.scenario(request.body);
    sendResult(response, await bk.createScenario(accountRoot(request), body));
}));

router.post('/scenarios/import', route(QUERIES.none, async (request, response) => {
    if (!isPlainObject(request.body)) throw new RequestError(400, 'bad_scenario', 'That file is not a scenario.');
    sendResult(response, await bk.importScenario(accountRoot(request), request.body));
}));

router.get('/scenarios/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getScenario(accountRoot(request), request.params.id));
}));

router.put('/scenarios/:id', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.putScenario(request.body);
    response.json(await bk.putScenario(accountRoot(request), request.params.id, body));
}));

router.delete('/scenarios/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.deleteScenario(accountRoot(request), request.params.id));
}));

router.post('/scenarios/:id/copy', route(QUERIES.none, async (request, response) => {
    sendResult(response, await bk.copyScenario(accountRoot(request), request.params.id));
}));

router.get('/scenarios/:id/export', route(QUERIES.none, async (request, response) => {
    const file = await bk.exportScenario(accountRoot(request), request.params.id);
    const name = String(file.title || 'scenario').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'scenario';
    response.setHeader('Content-Disposition', `attachment; filename="${name}.bk-scenario.json"`);
    response.json(file);
}));

// Campaign builds live in their own router (plan 3.6).
router.use('/builds', buildsRouter);

router.get('/genres', route(QUERIES.none, async (request, response) => {
    accountRoot(request);
    response.json(bk.listGenres());
}));

// Setup drafts: the choices before Begin and the world built for them.
router.post('/drafts', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.draft(request.body);
    const starts = ['scenarioId', 'genre', 'surprise', 'buildId'].filter(key => body[key] !== undefined);
    if (starts.length !== 1) {
        throw new RequestError(400, 'bad_request', 'Start from a scenario, a genre, a surprise or a campaign build, and only one of them.');
    }
    if (body.castSelectionId !== undefined && body.buildId === undefined) {
        throw new RequestError(400, 'bad_request', 'An invited cast selection must go with a build draft.');
    }
    const extra = Object.keys(body).filter(key => key !== starts[0] && key !== 'castSelectionId');
    if (starts[0] !== 'genre' && extra.length) {
        throw new RequestError(400, 'bad_request', 'A scenario, surprise or build draft starts from that alone.');
    }
    await sendGeneration(request, response, { kind: 'world', body }, root => bk.createDraft(root, body));
}));

router.get('/drafts/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getDraft(accountRoot(request), request.params.id));
}));

router.put('/drafts/:id', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.putDraft(request.body);
    response.json(await bk.putDraft(accountRoot(request), request.params.id, body));
}));

router.delete('/drafts/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.deleteDraft(accountRoot(request), request.params.id));
}));

router.post('/drafts/:id/world', generationRoute('world', SCHEMAS.draftWorld, bk.requestWorld, { target: 'draftId' }));

router.post('/drafts/:id/begin', generationRoute('begin', SCHEMAS.beginDraft, bk.beginDraft, { target: null }));

router.post('/drafts/:id/surprise', generationRoute('surprise', SCHEMAS.surprise, bk.rerollSurprise, { target: 'draftId' }));
router.post('/drafts/:id/powers/compile', generationRoute('powers', SCHEMAS.powersCompile, bk.compilePowers, { target: 'draftId' }));
router.get('/drafts/:id/powers', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getPowers(accountRoot(request), request.params.id));
}));
router.put('/drafts/:id/powers', playRoute(SCHEMAS.powersPut, bk.putPowers));
router.post('/drafts/:id/sheet/draft', playRoute(SCHEMAS.sheetDraft, bk.draftSheet));
router.get('/drafts/:id/sheet', route(QUERIES.sheet, async (request, response) => {
    response.json(await bk.getSheet(accountRoot(request), request.params.id, request.query));
}));
router.put('/drafts/:id/sheet', playRoute(SCHEMAS.sheetPut, bk.putSheet));

router.get('/campaigns/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getCampaign(accountRoot(request), request.params.id));
}));

// The player portrait frozen into the campaign at Begin.
router.get('/campaigns/:id/portrait', route(QUERIES.portrait, async (request, response) => {
    sendPicture(response, await bk.campaignPortrait(accountRoot(request), request.params.id));
}));

router.get('/campaigns/:id/turns', route(QUERIES.turns, async (request, response) => {
    const before = intQuery(request.query.before, { min: 1, max: 999_999, fallback: null, code: 'bad_cursor' });
    const limit = intQuery(request.query.limit, { min: 1, max: 100, fallback: 20, code: 'bad_limit' });
    response.json(await bk.campaignTurns(accountRoot(request), request.params.id, { before, limit }));
}));

// Live updates for one campaign. Subscribes before reading state so no event
// between the snapshot and live streaming is lost, and supports cursor replay
// via Last-Event-ID or ?after=<cursor>.
router.get('/campaigns/:id/stream', route(QUERIES.stream, async (request, response) => {
    const root = accountRoot(request);
    const { id } = request.params;
    const queryAfter = intQuery(request.query.after, { min: 0, max: 9_999_999, fallback: null, code: 'bad_cursor' });
    const headerRaw = typeof request.header === 'function' ? request.header('Last-Event-ID') : request.headers?.['last-event-id'];
    const headerAfter = typeof headerRaw === 'string' && /^\d{1,9}$/.test(headerRaw.trim()) ? Number(headerRaw.trim()) : null;
    const afterCursor = queryAfter ?? headerAfter;

    const pendingFrames = [];
    let liveReady = false;
    let closedStream = false;
    let lastSentCursor = 0;
    let heartbeat = null;
    let unsubscribe = () => {};

    let stopObserving = () => {};
    const detach = () => {
        closedStream = true;
        clearInterval(heartbeat);
        unsubscribe();
        stopObserving();
    };
    const close = () => {
        if (closedStream) return;
        detach();
        if (!response.writableEnded) response.end();
    };
    // Registered before the first await, so a disconnect during setup is seen.
    stopObserving = observeResponseDisconnect(request, response, close);
    const LIVE_STORY_EVENTS = new Set([
        'story-start', 'beat-start', 'story-chunk', 'beat-delta',
        'beat-replace', 'beat-end', 'story-prop',
    ]);
    const send = (event, data, cursor = null) => {
        if (closedStream || response.writableEnded) return;
        const idLine = Number.isInteger(cursor) && cursor > 0 ? `id: ${cursor}\n` : '';
        if (Number.isInteger(cursor) && cursor > lastSentCursor) lastSentCursor = cursor;
        let frame = `${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        // Pad small live story frames past WebKit's ~1 KB SSE read buffer so
        // mobile and Linux WebKit deliver early beats immediately instead of holding ~500 ms.
        if (LIVE_STORY_EVENTS.has(event) && frame.length < 1024) {
            const padLen = 1024 - frame.length;
            frame += `: ${' '.repeat(padLen)}\n\n`;
        }
        response.write(frame);
        response.flush?.();
    };
    const isTerminal = frame => frame.event === 'sealed' || frame.event === 'removed';
    const deliverFrame = frame => {
        if (!frame || closedStream) return;
        // A terminal frame always lands, even when its cursor restarted.
        if (!isTerminal(frame) && Number.isInteger(frame.id) && frame.id <= lastSentCursor) return;
        send(frame.event || frame.data?.type || 'message', frame.data, isTerminal(frame) && frame.id <= lastSentCursor ? null : frame.id);
        if (isTerminal(frame)) close();
    };

    unsubscribe = bk.subscribeCampaignStream(root, id, frame => {
        if (!liveReady) {
            pendingFrames.push(frame);
            return;
        }
        deliverFrame(frame);
    });

    let view;
    try {
        view = await bk.getCampaign(root, id);
    } catch (error) {
        const gone = closedStream;
        detach();
        if (gone || response.writableEnded) return;
        throw error;
    }
    if (closedStream) return;

    const snapshot = bk.getCampaignStreamSnapshot(root, id);
    const replay = afterCursor !== null ? bk.replayCampaignStream(root, id, afterCursor) : null;

    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders?.();

    if (replay && !replay.truncated && !replay.boundary && replay.frames.length > 0) {
        send('state', { type: 'state', view }, null);
        for (const frame of replay.frames) {
            if (frame.event === 'state') continue;
            send(frame.event || frame.data?.type || 'message', frame.data, frame.id);
        }
        if (snapshot.cursor > lastSentCursor) lastSentCursor = snapshot.cursor;
    } else {
        send('state', { type: 'state', view }, snapshot.cursor > 0 ? snapshot.cursor : null);
        if (snapshot.liveStory) {
            send('story-snapshot', { type: 'story-snapshot', ...snapshot.liveStory }, null);
        }
    }

    liveReady = true;
    for (const frame of pendingFrames.splice(0)) {
        deliverFrame(frame);
    }
    if (closedStream) return;

    heartbeat = setInterval(() => {
        if (!closedStream && !response.writableEnded) {
            response.write(': heartbeat\n\n');
            response.flush?.();
        }
    }, HEARTBEAT_MS);
    heartbeat.unref?.();
}));

router.delete('/campaigns/:id', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.remove(request.body);
    response.json(await bk.removeCampaign(accountRoot(request), request.params.id, body));
}));

router.post('/campaigns/:id/remove', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.remove(request.body);
    response.json(await bk.removeCampaign(accountRoot(request), request.params.id, body));
}));

router.post('/campaigns/:id/choose', generationRoute('turn', SCHEMAS.choose, bk.choose));
router.post('/campaigns/:id/party-chat', playRoute(SCHEMAS.partyChat, bk.sendPartyChat));
router.post('/campaigns/:id/party-chat/answer', playRoute(SCHEMAS.partyChatDecision, bk.decidePartyChat));

router.get('/campaigns/:id/battle', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getBattle(accountRoot(request), request.params.id));
}));

router.post('/campaigns/:id/party', playRoute(SCHEMAS.party, bk.setParty));
router.post('/campaigns/:id/adventure', playRoute(SCHEMAS.adventure, bk.enableAdventure));
router.post('/campaigns/:id/item', playRoute(SCHEMAS.item, bk.useItem));
router.post('/campaigns/:id/hint', playRoute(SCHEMAS.hint, bk.buyHint));
router.post('/campaigns/:id/present', playRoute(SCHEMAS.present, bk.presentEvidence));
router.post('/campaigns/:id/skip', playRoute(SCHEMAS.skip, bk.skipScene));
router.post('/campaigns/:id/trading', playRoute(SCHEMAS.adventure, bk.enableTrade));
router.post('/campaigns/:id/trade', playRoute(SCHEMAS.trade, bk.tradeItem));
router.post('/campaigns/:id/power-upgrade', playRoute(SCHEMAS.powerUpgrade, bk.upgradePower));
router.post('/campaigns/:id/opt-in', playRoute(SCHEMAS.optIn, bk.optIn));

// The optional Chatroom: talk about the story, never part of it.
router.get('/campaigns/:id/chatroom', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getChatroom(accountRoot(request), request.params.id));
}));
router.put('/campaigns/:id/chatroom', playRoute(SCHEMAS.chatroom, bk.putChatroom));
router.post('/campaigns/:id/chatroom/reply', playRoute(SCHEMAS.chatroomReply, bk.replyInChatroom));
router.post('/campaigns/:id/chatroom/retry', playRoute(SCHEMAS.chatroomRetry, bk.retryChatroom));

// The account's Chatroom styles. The list holds no prompts; the library, and each change to it, is the style editor's.
router.get('/chatroom-styles', route(QUERIES.none, async (request, response) => {
    response.json(await bk.chatroomStyles.list(accountRoot(request)));
}));
router.get('/chatroom-styles/library', route(QUERIES.none, async (request, response) => {
    response.json(await bk.chatroomStyles.library(accountRoot(request)));
}));
router.post('/chatroom-styles', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.chatroomStyle(request.body);
    sendResult(response, await bk.chatroomStyles.add(accountRoot(request), body));
}));
router.put('/chatroom-styles/platforms', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.chatroomPlatform(request.body);
    response.json(await bk.chatroomStyles.setPlatform(accountRoot(request), body));
}));
router.post('/chatroom-styles/platforms/reset', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.chatroomPlatformReset(request.body);
    response.json(await bk.chatroomStyles.resetPlatform(accountRoot(request), body));
}));
router.put('/chatroom-styles/:styleId', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.chatroomStyleUpdate(request.body);
    response.json(await bk.chatroomStyles.update(accountRoot(request), request.params.styleId, body));
}));
router.delete('/chatroom-styles/:styleId', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.chatroomStyleRemove(request.body);
    response.json(await bk.chatroomStyles.remove(accountRoot(request), request.params.styleId, body));
}));

router.post('/campaigns/:id/say-check', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.sayCheck(request.body);
    const id = request.params.id;
    await sendGeneration(request, response, { kind: 'check', body, target: { campaignId: targetId(id) }, keepResult: true },
        root => bk.sayCheck(root, id, body));
}));

router.post('/campaigns/:id/reroll', generationRoute('turn', SCHEMAS.reroll, bk.reroll));
router.post('/campaigns/:id/advance', generationRoute('turn', SCHEMAS.advance, bk.advance));
router.post('/campaigns/:id/forfeit', generationRoute('turn', SCHEMAS.forfeit, bk.forfeit));
router.post('/campaigns/:id/resume', generationRoute('turn', SCHEMAS.resume, bk.resume));
router.post('/campaigns/:id/retry-opening', generationRoute('opening', SCHEMAS.empty, bk.retryOpening));
router.post('/campaigns/:id/retry-choices', playRoute(SCHEMAS.empty, bk.retryChoices));
router.post('/campaigns/:id/battle/retry-narration', playRoute(SCHEMAS.retryBattle, bk.retryBattleNarration));
router.post('/campaigns/:id/skip-narration', playRoute(SCHEMAS.empty, bk.skipNarration));
router.post('/campaigns/:id/story-summary/draft', auxRoute('story-summary', SCHEMAS.empty,
    (request, root, _body, signal) => bk.draftStorySummary(root, request.params.id, { signal })));
router.post('/campaigns/:id/story-summary', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.acceptStorySummary(request.body);
    response.json(await bk.acceptStorySummary(accountRoot(request), request.params.id, body));
}));
router.put('/campaigns/:id/table', playRoute(SCHEMAS.table, bk.setTable));

router.get('/campaigns/:id/assets', route(QUERIES.none, async (request, response) => {
    response.json(await bk.listCampaignArtAssets(accountRoot(request), request.params.id));
}));

router.get('/campaigns/:id/assets/jobs', route(QUERIES.none, async (request, response) => {
    response.json(await bk.listCampaignArtJobs(accountRoot(request), request.params.id));
}));

router.post('/campaigns/:id/assets/jobs/:jobId/cancel', route(QUERIES.none, async (request, response) => {
    SCHEMAS.empty(request.body ?? {});
    response.json(await bk.cancelCampaignArtJob(accountRoot(request), request.params.id, request.params.jobId));
}));

router.get('/campaigns/:id/assets/:assetId', route(QUERIES.portrait, async (request, response) => {
    const picture = await bk.readCampaignArtAsset(accountRoot(request), request.params.id, request.params.assetId);
    if (!picture) throw new RequestError(404, 'not_found', 'No such campaign artwork.');
    response.setHeader('Content-Type', picture.mime);
    response.setHeader('Cache-Control', 'private, no-cache');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.status(200).send(picture.bytes);
}));

router.post('/campaigns/:id/assets/generate', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.artGenerate(request.body);
    if (body.backgroundJob || Array.isArray(body.expressions)) {
        const result = await bk.generateCampaignArtAsset(accountRoot(request), request.params.id, body);
        response.status(202).json(result);
        return;
    }
    const controller = new AbortController();
    response.on('close', () => {
        if (!response.writableEnded) controller.abort();
    });
    const result = await bk.generateCampaignArtAsset(accountRoot(request), request.params.id, body, {
        signal: controller.signal,
    });
    response.status(201).json(result);
}));

router.post('/campaigns/:id/assets/upload', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.artUpload(request.body);
    const result = await bk.uploadCampaignArtAsset(accountRoot(request), request.params.id, body);
    response.status(201).json(result);
}));

router.post('/campaigns/:id/assets/:assetId/cutout', route(QUERIES.none, async (request, response) => {
    SCHEMAS.empty(request.body ?? {});
    const result = await bk.cutoutCampaignArtAsset(accountRoot(request), request.params.id, request.params.assetId);
    response.json(result);
}));

router.patch('/campaigns/:id/assets/assign', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.artAssign(request.body);
    const result = await bk.assignCampaignArtSlot(accountRoot(request), request.params.id, body);
    response.json(result);
}));

router.delete('/campaigns/:id/assets/:assetId', route(QUERIES.none, async (request, response) => {
    const result = await bk.deleteCampaignArtAsset(accountRoot(request), request.params.id, request.params.assetId);
    response.json(result);
}));

const workshopQuery = request => ({
    campaignId: typeof request.query.campaign === 'string' ? request.query.campaign.slice(0, 40) : '',
    q: typeof request.query.q === 'string' ? request.query.q.slice(0, 120) : '',
});

router.get('/workshop', route(QUERIES.workshop, async (request, response) => {
    response.json(await bk.workshopRoster(accountRoot(request), workshopQuery(request)));
}));

router.get('/workshop/jobs', route(QUERIES.workshop, async (request, response) => {
    response.json(await bk.workshopJobs(accountRoot(request), workshopQuery(request)));
}));

// Read-only: one picture comes back as its original file, more as a stored (uncompressed) ZIP.
router.get('/workshop/export', route(QUERIES.workshopExport, async (request, response) => {
    const text = (key, max) => (typeof request.query[key] === 'string' ? request.query[key].slice(0, max) : '');
    const plan = await bk.workshopExport(accountRoot(request), {
        campaignId: text('campaign', 40),
        person: text('person', 80),
        faces: text('faces', 400),
        asset: text('asset', 40),
        part: text('part', 20),
    });
    if (request.query.check === '1') {
        response.json({ name: plan.name, count: plan.count, bytes: plan.bytes });
        return;
    }
    response.setHeader('Cache-Control', 'private, no-cache');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.attachment(plan.name);
    if (plan.single) {
        response.setHeader('Content-Type', 'image/webp');
        await pipeline(fs.createReadStream(plan.entries[0].file), response);
        return;
    }
    const archive = archiver('zip', { store: true });
    archive.on('error', error => response.destroy(error));
    response.on('close', () => archive.abort());
    archive.pipe(response);
    for (const entry of plan.entries) archive.file(entry.file, { name: entry.name });
    await archive.finalize();
}));

for (const [action, run, status] of [
    ['generate', bk.workshopGenerate, 202],
    ['preview', bk.workshopPreview, 200],
    ['upload', bk.workshopUpload, 201],
    ['clear', bk.workshopClear, 200],
    ['jobs/control', bk.workshopControl, 200],
    ['library', bk.workshopLibrary, 200],
]) {
    router.post(`/workshop/${action}`, route(QUERIES.none, async (request, response) => {
        const body = SCHEMAS.workshop(request.body ?? {});
        response.status(status).json(await run(accountRoot(request), body));
    }));
}

router.get('/library/assets/:assetId', route(QUERIES.portrait, async (request, response) => {
    const picture = await bk.readLibraryAsset(accountRoot(request), request.params.assetId);
    response.setHeader('Content-Type', picture.mime);
    response.setHeader('Cache-Control', 'private, no-cache');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.status(200).send(picture.bytes);
}));

router.get('/archive', route(QUERIES.archive, async (request, response) => {
    const cursor = intQuery(request.query.cursor, { min: 0, max: 999_999, fallback: 0, code: 'bad_cursor' });
    const limit = intQuery(request.query.limit, { min: 1, max: 100, fallback: 20, code: 'bad_limit' });
    response.json(await bk.listArchive(accountRoot(request), { cursor, limit, kind: storyKind(request) }));
}));

router.get('/archive/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getArchive(accountRoot(request), request.params.id));
}));

router.get('/archive/:id/export', route(QUERIES.export, async (request, response) => {
    const format = request.query.format ?? 'json';
    if (format !== 'json' && format !== 'text') throw new RequestError(400, 'bad_format', 'Export as json or text.');
    const file = await bk.exportArchive(accountRoot(request), request.params.id, format);
    response.setHeader('Content-Type', file.type);
    response.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    response.status(200).send(file.body);
}));

router.post('/archive/:id/remove', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.remove(request.body);
    response.json(await bk.removeArchive(accountRoot(request), request.params.id, body));
}));

router.post('/archive/:id/restart', playRoute(SCHEMAS.restart, bk.restartArchivedCampaign));

// Part A: One-time Save, Unlimited Loads (live or archived), and Parked Activation.
router.get('/campaigns/:id/save', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getCampaignSave(accountRoot(request), request.params.id));
}));

// What every telling of a kamige left: the Album, forgetting it, and its pictures.
router.get('/kamige/album', route(QUERIES.none, async (request, response) => {
    response.json(await bk.kamigeAlbum(accountRoot(request)));
}));
router.get('/kamige/:id/album/:picture', route(QUERIES.artAsset, async (request, response) => {
    const variant = artVariant(request);
    sendPicture(response, await bk.albumPicture(accountRoot(request), request.params.id, request.params.picture, { variant }));
}));
router.post('/kamige/:id/forget', playRoute(SCHEMAS.forget, bk.forgetKamige));
router.post('/kamige/:id/rebuild', playRoute(SCHEMAS.forget, bk.rebuildKamige));

// A kamige's twenty slots and its automatic saves.
router.get('/campaigns/:id/saves', route(QUERIES.none, async (request, response) => {
    response.json(await bk.listKamigeSaves(accountRoot(request), request.params.id));
}));
router.delete('/campaigns/:id/saves/:slot', route(QUERIES.none, async (request, response) => {
    if (!isSlot(request.params.slot)) throw new RequestError(400, 'slot_unknown', 'That save slot does not exist. Open the save list again.');
    response.json(await bk.removeKamigeSave(accountRoot(request), request.params.id, request.params.slot));
}));

router.post('/campaigns/:id/save', playRoute(SCHEMAS.save, bk.saveCampaignOnce));
router.post('/campaigns/:id/load', playRoute(SCHEMAS.load, bk.loadCampaignFromSave));
router.post('/campaigns/:id/activate', playRoute(SCHEMAS.activate, bk.activateCampaign));

// Part B: Unlimited Library Character Cards (read-only against the RP library).
router.get('/cast-library', route(QUERIES.castLibrary, async (request, response) => {
    const q = typeof request.query.q === 'string' ? request.query.q.slice(0, 200) : '';
    const tag = typeof request.query.tag === 'string' ? request.query.tag.slice(0, 80) : '';
    const cursor = typeof request.query.cursor === 'string' ? request.query.cursor.slice(0, 128) : '';
    const limit = intQuery(request.query.limit, { min: 1, max: 100, fallback: 48, code: 'bad_limit' });
    response.json(await bk.browseCastLibrary(accountRoot(request), { q, tag, cursor, limit }));
}));

router.post('/cast-selections', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.castSelectionCreate(request.body ?? {});
    sendResult(response, await bk.createDraftCastSelection(accountRoot(request), body));
}));

router.get('/cast-selections/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.readDraftCastSelection(accountRoot(request), request.params.id));
}));

router.put('/cast-selections/:id', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.castSelectionUpdate(request.body);
    response.json(await bk.editDraftCastSelection(accountRoot(request), request.params.id, body));
}));

router.delete('/cast-selections/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.removeDraftCastSelection(accountRoot(request), request.params.id));
}));

router.post('/cast-selections/:id/freeze', route(QUERIES.none, async (request, response) => {
    SCHEMAS.castSelectionFreeze(request.body ?? {});
    sendResult(response, await bk.freezeDraftCastSelection(accountRoot(request), request.params.id));
}));

router.get('/campaigns/:id/cast', route(QUERIES.castList, async (request, response) => {
    const cursor = typeof request.query.cursor === 'string' ? request.query.cursor.slice(0, 128) : '';
    const limit = intQuery(request.query.limit, { min: 1, max: 100, fallback: 48, code: 'bad_limit' });
    response.json(await bk.listCampaignCast(accountRoot(request), request.params.id, { cursor, limit }));
}));

router.put('/campaigns/:id/cast/priority', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.castPriority(request.body);
    response.json(await bk.setCampaignCastPriority(accountRoot(request), request.params.id, body));
}));

router.get('/campaigns/:id/cast/:guestId/portrait', route(QUERIES.portrait, async (request, response) => {
    if (!CAST_GUEST_ID.test(request.params.guestId)) throw new RequestError(400, 'bad_guest_id', 'That character id is not valid.');
    sendPicture(response, await bk.getCampaignCastPortrait(accountRoot(request), request.params.id, request.params.guestId));
}));

// Campaign look override (scope precedence: campaign -> device -> account -> preset).
router.get('/campaigns/:id/look', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getCampaignLook(accountRoot(request), request.params.id));
}));

router.put('/campaigns/:id/look', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.campaignLook(request.body);
    response.json(await bk.putCampaignLook(accountRoot(request), request.params.id, body));
}));

// Campaign dialogue colours (per-account, per-campaign family, never touches global RP settings).
router.get('/campaigns/:id/colours', route(QUERIES.castList, async (request, response) => {
    const cursor = typeof request.query.cursor === 'string' ? request.query.cursor.slice(0, 128) : '';
    const limit = intQuery(request.query.limit, { min: 1, max: 128, fallback: 64, code: 'bad_limit' });
    response.json(await bk.getCampaignColours(accountRoot(request), request.params.id, { cursor, limit }));
}));

router.put('/campaigns/:id/colours', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.campaignColours(request.body);
    response.json(await bk.putCampaignColours(accountRoot(request), request.params.id, body));
}));

// Campaign voice choices, revision-guarded like colours.
router.get('/campaigns/:id/voices', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getCampaignVoices(accountRoot(request), request.params.id));
}));

router.put('/campaigns/:id/voices', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.campaignVoices(request.body);
    response.json(await bk.putCampaignVoices(accountRoot(request), request.params.id, body));
}));

// Campaign audio overrides: Library ids only, revision-guarded like colours.
router.get('/campaigns/:id/audio', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getCampaignAudio(accountRoot(request), request.params.id));
}));

router.put('/campaigns/:id/audio', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.campaignAudio(request.body);
    response.json(await bk.putCampaignAudio(accountRoot(request), request.params.id, body));
}));

// Every route a body can reach. The API test compares this with the router itself.
export const ROUTE_TABLE = Object.freeze([
    'GET /overview',
    'GET /generations',
    'GET /generations/:id',
    'POST /generations/stop-by-submission',
    'POST /generations/:id/stop',
    'POST /generations/:id/retry',
    'GET /rules',
    'GET /settings',
    'PUT /settings',
    'GET /art/packs',
    'POST /art/packs/:chapter/download',
    'DELETE /art/packs/:chapter',
    'GET /art/asset/:id',
    'GET /assets/optional',
    'GET /assets/download-all',
    'POST /assets/download-all',
    'POST /assets/download-all/pause',
    'POST /assets/download-all/resume',
    'POST /assets/download-all/cancel',
    'POST /assets/download-all/retry-failed',
    'POST /assets/download-all/dismiss',
    'GET /audio/catalogue',
    'GET /audio/credits',
    'POST /audio/packs/:chapter/download',
    'DELETE /audio/packs/:chapter',
    'GET /audio/core/:kind/:file',
    'GET /audio/pack/:chapter/:kind/:file',
    'GET /audio/library',
    'PUT /audio/library',
    'GET /audio/library/:audioId',
    'PATCH /audio/library/:audioId',
    'DELETE /audio/library/:audioId',
    'GET /audio/assignments',
    'PUT /audio/assignments',
    'GET /audio/providers',
    'PUT /audio/providers/:providerId/key',
    'POST /audio/generate',
    'GET /voices',
    'PUT /voices',
    'GET /voices/:providerId/list',
    'POST /voice/speak',
    'DELETE /voice/cache',
    'GET /spotify/status',
    'POST /spotify/auth/start',
    'POST /spotify/auth/finish',
    'GET /spotify/callback',
    'POST /spotify/disconnect',
    'GET /spotify/devices',
    'POST /spotify/play',
    'POST /spotify/pause',
    'POST /spotify/volume',
    'GET /audio/jobs',
    'POST /audio/jobs/:jobId/cancel',
    'POST /audio/jobs/:jobId/discard',
    'POST /audio/jobs/:jobId/keep',
    'GET /audio/jobs/:jobId/preview',
    'GET /art/qig/status',
    'GET /lorebooks',
    'GET /web-search',
    'PUT /ui',
    'POST /ui/reset',
    'GET /ui-profiles',
    'POST /ui-profiles',
    'POST /ui-profiles/import',
    'PUT /ui-profiles/:id',
    'DELETE /ui-profiles/:id',
    'GET /ui-profiles/:id/export',
    'POST /ui-profiles/:id/copy',
    'GET /gms',
    'POST /gms',
    'GET /gms/:gmId',
    'GET /gms/:gmId/:file',
    'GET /avatar-thumbnail/:avatar',
    'GET /personas',
    'POST /personas/suggest',
    'POST /setup/generate-field',
    'GET /personas/:persona',
    'GET /persona-thumbnail/:persona',
    'GET /persona-note-portrait/:persona/:note',
    'GET /notes',
    'POST /notes',
    'DELETE /notes/:id',
    'POST /begin',
    'GET /scenarios',
    'POST /scenarios',
    'POST /scenarios/import',
    'GET /scenarios/:id',
    'PUT /scenarios/:id',
    'DELETE /scenarios/:id',
    'POST /scenarios/:id/copy',
    'GET /scenarios/:id/export',
    'GET /genres',
    'POST /drafts',
    'GET /drafts/:id',
    'PUT /drafts/:id',
    'DELETE /drafts/:id',
    'POST /drafts/:id/world',
    'POST /drafts/:id/begin',
    'POST /drafts/:id/surprise',
    'POST /drafts/:id/powers/compile',
    'GET /drafts/:id/powers',
    'PUT /drafts/:id/powers',
    'POST /drafts/:id/sheet/draft',
    'GET /drafts/:id/sheet',
    'PUT /drafts/:id/sheet',
    'GET /campaigns/:id',
    'GET /campaigns/:id/portrait',
    'GET /campaigns/:id/turns',
    'GET /campaigns/:id/stream',
    'DELETE /campaigns/:id',
    'POST /campaigns/:id/remove',
    'POST /campaigns/:id/choose',
    'POST /campaigns/:id/party-chat',
    'POST /campaigns/:id/party-chat/answer',
    'GET /campaigns/:id/battle',
    'POST /campaigns/:id/party',
    'POST /campaigns/:id/adventure',
    'POST /campaigns/:id/item',
    'POST /campaigns/:id/hint',
    'POST /campaigns/:id/present',
    'POST /campaigns/:id/skip',
    'POST /campaigns/:id/say-check',
    'POST /campaigns/:id/reroll',
    'POST /campaigns/:id/advance',
    'POST /campaigns/:id/forfeit',
    'POST /campaigns/:id/resume',
    'POST /campaigns/:id/battle/retry-narration',
    'POST /campaigns/:id/retry-opening',
    'POST /campaigns/:id/retry-choices',
    'POST /campaigns/:id/skip-narration',
    'POST /campaigns/:id/story-summary/draft',
    'POST /campaigns/:id/story-summary',
    'POST /campaigns/:id/trading',
    'POST /campaigns/:id/trade',
    'POST /campaigns/:id/power-upgrade',
    'POST /campaigns/:id/opt-in',
    'GET /campaigns/:id/chatroom',
    'PUT /campaigns/:id/chatroom',
    'POST /campaigns/:id/chatroom/reply',
    'POST /campaigns/:id/chatroom/retry',
    'GET /chatroom-styles',
    'GET /chatroom-styles/library',
    'POST /chatroom-styles',
    'PUT /chatroom-styles/platforms',
    'POST /chatroom-styles/platforms/reset',
    'PUT /chatroom-styles/:styleId',
    'DELETE /chatroom-styles/:styleId',
    'PUT /campaigns/:id/table',
    'GET /campaigns/:id/assets',
    'GET /campaigns/:id/story/:picture',
    'GET /campaigns/:id/assets/jobs',
    'POST /campaigns/:id/assets/jobs/:jobId/cancel',
    'GET /campaigns/:id/assets/:assetId',
    'POST /campaigns/:id/assets/generate',
    'POST /campaigns/:id/assets/upload',
    'POST /campaigns/:id/assets/:assetId/cutout',
    'PATCH /campaigns/:id/assets/assign',
    'DELETE /campaigns/:id/assets/:assetId',
    'GET /archive',
    'GET /archive/:id',
    'GET /archive/:id/export',
    'POST /archive/:id/remove',
    'POST /archive/:id/restart',
    'GET /kamige/album',
    'GET /kamige/:id/album/:picture',
    'POST /kamige/:id/forget',
    'POST /kamige/:id/rebuild',
    'GET /campaigns/:id/saves',
    'DELETE /campaigns/:id/saves/:slot',
    'GET /campaigns/:id/save',
    'POST /campaigns/:id/save',
    'POST /campaigns/:id/load',
    'POST /campaigns/:id/activate',
    'GET /cast-library',
    'GET /workshop',
    'GET /workshop/export',
    'GET /workshop/jobs',
    'POST /workshop/generate',
    'POST /workshop/preview',
    'POST /workshop/upload',
    'POST /workshop/clear',
    'POST /workshop/jobs/control',
    'POST /workshop/library',
    'GET /library/assets/:assetId',
    'POST /cast-selections',
    'GET /cast-selections/:id',
    'PUT /cast-selections/:id',
    'DELETE /cast-selections/:id',
    'POST /cast-selections/:id/freeze',
    'GET /campaigns/:id/cast',
    'PUT /campaigns/:id/cast/priority',
    'GET /campaigns/:id/cast/:guestId/portrait',
    'GET /campaigns/:id/look',
    'PUT /campaigns/:id/look',
    'GET /campaigns/:id/colours',
    'PUT /campaigns/:id/colours',
    'GET /campaigns/:id/voices',
    'PUT /campaigns/:id/voices',
    'GET /campaigns/:id/audio',
    'PUT /campaigns/:id/audio',
]);
