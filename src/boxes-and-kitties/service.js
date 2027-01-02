// Server-side play service for Boxes & Kitties. Express-free, so the routes stay
// thin and the tests can drive the same code paths.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { readAssistantGender } from '../docs-reader.js';
import { genreFor } from './content/genres.js';
import { genreSummaries, hasCampaignGenre, hasGenre, isCustomWorld, knownGenre, lookKeyFor, ownLook } from './genres.js';
import { OPEN_TABLE_ID } from './rules/open-table.js';
import { emptyCampaignRegister } from './rules/register.js';
import { layOutWorkroomWorld, workroomStoryGenders, WORKROOM_PEOPLE } from './rules/story-gender.js';
import { DEFAULT_GM_ID, HOUSE_GMS, housePackFor, packHash, publicPack, resolveWardrobeGenre } from './content/gm-packs.js';
import {
    campaignArt,
    downloadChapter as downloadArtChapter,
    endingPlateArt,
    hallArt,
    houseGmArtSprites,
    houseGmGenrePreviews,
    installedChaptersSet,
    isChapterInstalled,
    listArtPacks as listArtPackCatalogue,
    listSavedGmOutfits,
    removeChapter as removeArtChapter,
    resolveArtAsset,
    resolveArtDataRoot,
    scenarioArt,
} from './art/packs.js';
import {
    audioCatalogue,
    audioCredits,
    downloadAudioChapter,
    removeAudioChapter,
    resolveCoreAudioFile,
    resolvePackAudioFile,
} from './audio/packs.js';
import { optionalAssetsCatalogue } from './assets/optional.js';
import {
    cancelDownloadAll,
    dismissDownloadAll,
    getDownloadAll,
    pauseDownloadAll,
    resumeDownloadAll,
    retryFailedDownloads,
    startDownloadAll,
} from './assets/download-all.js';
import {
    applyCampaignAssetOverrides,
    campaignAssetUrl,
    isBundledGm,
    assertWritableCampaign,
    listCampaignAssets,
    rebaseAssetSlots,
    readAssetManifest,
    readCampaignAssetById,
    resolveCampaignOrArchiveDir,
    validateSlot,
} from './art/store.js';
import {
    BK_AUTO_ART_MAX,
    commitCampaignQigAsset,
    getQigStatus,
    normaliseAutoArtSettings,
    prepareCampaignQigRequest,
    runCampaignQigProvider,
} from './art/qig.js';
import { createCampaignArtQueue, hasMatchedBackdrop } from './art/queue.js';
import { MOMENT_ART_MAX, detectMoment, drawnSince, hearingMoment, momentLimit, momentPeople, momentsSince } from './art/moments.js';
import { cleanSpriteChoice, createWorkshop } from './workshop.js';
import { createPromptAsker } from './art/prompt-asker.js';
import { applyWrittenPrompt } from './art/prompt-writer.js';
import { libraryKey, personaNoteOutfit, readLibrary } from './art/library.js';
import { formatStagePropText } from './stage-prop-html.js';
import {
    assignCampaignSlot,
    cutoutCampaignAsset,
    removeCampaignAsset,
    uploadCampaignAsset,
} from './art/uploads.js';
import {
    MAX_ATTACHED_BOOKS,
    hasPathfinderSupport,
    listAvailableLorebooks,
    loadLorebookEntries,
    normalizeLoreConfig,
} from './lore.js';
import {
    WEB_SEARCH_MODES,
    getWebSearchStatus,
    normalizeWebSearchMode,
} from './web-search.js';
import { createJobRunner } from './jobs.js';
import { resolveAsker } from './builder/ask.js';
import { chatroomTerms, namesList, openingLeavesOut, playCast, playChatroom, playPlan, playPlanFor, recordPlay } from './builder/begin.js';
import { assertBeginCast, followBeginCast, lostCastError, unreadableCastError } from './builder/kamige-cast.js';
import { sampleSource, writeSampleOpening } from './builder/sample.js';
import { assertModelWork, deleteBuild, keepCampaign, keepSurprise, looseSurprises } from './builder/commands.js';
import { isLooseSurprise } from './builder/model.js';
import { kamigeOutline } from './builder/kamige-compile.js';
import { campaignBible, campaignKeepsakes, campaignOpeningDirection } from './builder/notes.js';
import { createBuildJobs } from './builder/jobs.js';
import { createSheetJobs, personaFingerprint } from './sheet-jobs.js';
import { readDraftSheet, writeDraftSheet } from './store/sheet-drafts.js';
import { trainingPointsFor } from './rules/persona-sheet.js';
import {
    configureGenerationJobs,
    fenceAccount,
    interruptAccountGenerations,
    isAccountFenced,
    observeRunnerJob,
    setGenerationOutcome,
    testing as generationTesting,
} from './generation-jobs.js';
import {
    checkpointInputHash,
    clearCheckpoint,
    patchCheckpoint,
    readCheckpoint,
    reconcileCheckpoint,
    writeCheckpoint,
} from './store/checkpoints.js';
import { collectFamilyRunIds, executeDeleteRollForward, writeDeleteIntent } from './store/delete.js';
import { rulesPromptTerms } from './prompts/rules-core.js';
import { normaliseCustomPrompt, sanitiseText } from './prompts/sanitise.js';
import { beginEvents, battleSummaryLine } from './rules/battle-flow.js';
import { createAvatar, hostMissing } from './rules/gm-avatar.js';
import { canonicalJson, clone, sha256Hex } from './rules/canonical.js';
import { newSeedHex } from './rules/dice.js';
import { buildCharacter, CharacterError } from './rules/character.js';
import { ART_INSTRUCTIONS_MAX_CHARS, CUSTOM_PROMPT_MAX_CHARS, FREE_ACTION_MAX_CHARS, HARD_RULES_SUMMARY, JOB_ATTEMPTS, MAX_ACTIVE_CAMPAIGNS, SPEECH_MAX_CHARS, TRACKER_VIEWS, WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS } from './rules/constants.js';
import { guardFreeActionDeterministic } from './rules/free-action-guard.js';
import { adjudicateFreeActionDeterministic, combineGuardAndAdjudication } from './rules/free-action-adjudicator.js';
import { actOnItem, resealOffered, settleEvents } from './rules/items.js';
import { currentScene, kamigeBeginEvents, kamigeOf, publicKamigeEffects, skippableLines, systemOn } from './rules/kamige.js';
import { readMarks, sceneRead } from './rules/reading.js';
import { tradeAct, tradeSetup } from './rules/trade.js';
import { hintLead, puzzleAuthorEvents } from './rules/puzzles.js';
import { hintHearing, knownPeople, openHints, reactionContext, reactionLands } from './rules/testimony.js';
import { talkSecrets, typedTopics } from './rules/dialogue.js';
import { partyChatEvent, partyChatLog, partyChatTarget, partyChatUpdate, preparePartyChat } from './rules/party-chat.js';
import { memberDisposition } from './rules/talk-targets.js';
import freeActionAdjudicateModule, { freeActionScene } from './modules/free-action-adjudicate.js';
import { DIALOGUE_REPLY_TIMEOUT_MS, dialogueReplyModule } from './modules/dialogue-reply.js';
import { partyReplyModule } from './modules/party-reply.js';
import { planPlayPuzzle, playLeads, playPuzzleEvent, PUZZLE_DRAFT_TIMEOUT_MS, puzzleDraftModule, stockPlayPuzzle } from './modules/puzzle-draft.js';
import { PUZZLES_ADDED_PER_ACT } from './rules/tables/adventure-v1.js';
import { openingContext, personaFor, proseFor, sheetSummary, storySummaryInput, wholeStoryText } from './prompts/context.js';
import { characterSheetText } from './prompts/character-sheet.js';
import { bondBrief } from './prompts/kamige-bonds.js';
import { GM_MEMBER_IDS, partyChangeError } from './rules/party.js';
import { PlayError } from './rules/play-error.js';
import { budgetFor, clampPowerSheet, freezePowers, powersHash, sheetFits, sheetPoints, stockOptions, swapPower } from './rules/powers.js';
import { POWER_COMPILE_LIMIT, POWER_TEXT_MAX, cleanTyped, compilePowerSheet, powerCompilesUsed, powerModelFailed } from './jobs/power-compile.js';
import { checkSay } from './rules/speech.js';
import { ARCHETYPES, DISPOSITIONS, DISPOSITION_MIN, LENGTHS, RULES_TABLES, TIERS } from './rules/tables/v1.js';
import { canChangeCampaignLength, effectiveLengthId, finaleDue, objectiveMaxFor } from './rules/arc.js';
import * as tm from './rules/turn-machine.js';
import { adventureTerms, battleTerms, rulesTerms, sheetTerms, tradeTerms } from './rules/version.js';
import { levelsEnabledData, withLevelEvents } from './rules/levels-flow.js';
import { normaliseLevelChoices } from './rules/levels.js';
import { powerUpgradeEvent } from './rules/power-upgrades.js';
import { optInEvent, optInRefusal } from './rules/opt-ins.js';
import {
    campaignInMemory,
    commitEvents as commitToLog,
    createCampaign,
    loadCampaign,
    readCampaignAsset,
    readCampaignMeta,
    readPersona,
    readWorld,
    saveVolatileState,
    writePersona,
} from './store/campaign-store.js';
import { SimulatedCrash, crashPoint } from './store/crash-points.js';
import {
    DRAFT_IDLE_MS,
    MAX_DRAFTS,
    dropDraftWorld,
    dropPlayCast,
    isDisposableDraft,
    listDraftIds,
    readDraft,
    readDraftPowers,
    readDraftWorld,
    removeDraft,
    requireDraft,
    writeDraft,
    writeDraftPowers,
    writeDraftWorld,
} from './store/drafts.js';
import { readJson, writeJsonAtomic } from './store/files.js';
import {
    pageCampaignColours,
    readCampaignAudio,
    readCampaignColours,
    readCampaignLook,
    updateCampaignAudio,
    updateCampaignColours,
    writeCampaignLook,
} from './store/appearance.js';
import { checkColourChangeList } from './colour-changes.js';
import { listBuilds, readBuild, requireBuild } from './store/builds.js';
import { accountLockKey, campaignLockKey, withLock } from './store/lock.js';
import {
    StoreError,
    archiveDir,
    assertCampaignId,
    audioLibraryDir,
    campaignAsset,
    campaignDir,
    carryPath,
    featureRoot,
    isCampaignId,
    kamigeLoadDir,
    loadIntentPath,
    newId,
    readRecordPath,
    settingsPath,
    uiProfilePath,
    uiProfilesDir,
} from './store/paths.js';
import {
    createOneTimeSave,
    familyIdFor,
    familyScope,
    readFamily,
    readFamilyDraws,
    recordFamilyDraws,
    summarizeSave,
} from './store/saves.js';
import {
    activateParkedCampaign,
    loadFromOneTimeSave,
    resolveFamilyId,
} from './store/continuations.js';
import {
    canSaveKamige, deleteSlot, keepAutomaticSave, loadFromSlot, publicSlots, saveToSlot, slotDirOf, slotsNotice, summarizeSlots, tellingOf,
} from './store/save-slots.js';
import { addReading, kamigeKeyOf, readReading } from './store/reading.js';
import { carriedInto, forgetTellings, rebuildCarry, keepEndedStoryMoments, keepMoments, keepStoryMoments, markTold, readAlbumPicture, albumStoryPicture, syncCarry } from './store/carry.js';
import { albumEntries, endingNote, finishedBefore, hallRows } from './album.js';
import { readBeginning, restartArchivedCampaign as restartFromArchive } from './store/restart.js';
import {
    listCastLibrary,
    readSafeCastCard,
} from './cast-library.js';
import {
    buildFrozenCast,
    createCastSelection,
    deleteCastSelection,
    getCastSelection,
    guestSheet,
    pageCampaignCast,
    readCampaignCast,
    updateCastSelection,
} from './store/cast.js';
import { tidyCastSelections } from './store/cast-sweep.js';
import { evidenceResolverFor, gmVoiceWithWardrobeFor, narrationInputFor } from './opening-input.js';
import {
    UI_GROUPS,
    UI_PROFILE_LIMIT,
    UI_PROFILE_NAME_MAX,
    UI_PROFILE_SCHEMA,
    UiSchemaError,
    checkProfileName,
    checkUi,
    resetGroup,
    safeUi,
} from '../../public/scripts/boxes-and-kitties/shared/ui-schema.js';
import { UI_PROFILE_IMPORT_MAX_BYTES, checkUiProfileFile } from './ui-profile-file.js';
import { publicCampaign, publicTurn } from './store/public.js';
import { ensureRecovered, resetRecoveryMemo } from './store/recover.js';
import { reduce } from './store/reducer.js';
import { countActive, emptyRegister, readRegister } from './store/register.js';
import { SETTINGS_SCHEMA } from './store/schemas.js';
import { readArchive, sealCampaign, verifyArchive } from './store/seal.js';
import { campaignSeed } from './store/secret.js';
import { describeChangesSince } from './store/events.js';
import { createInitialState, eventsPath, loadState } from './store/state.js';
import { personaModeOf } from './narrative-policy.js';
import { ALL_BANNED_NAMES, DEFAULT_STORY_LANGUAGE, normaliseProseSettings, normaliseStoryLanguage, PROSE_DEFAULTS, STORY_LANGUAGE_CUSTOM_MAX, STORY_LANGUAGE_MODES } from './prompts/banned-names.js';
import { DEFAULT_GROUNDED_INLINE_TEXT, GROUNDED_INLINE_TEXT_MAX } from './prompts/prose-craft.js';
import { AUDIO_SETTINGS_DEFAULTS, isAudioSettingsPatch, normaliseAudioSettings } from './audio/settings.js';
import {
    addAudioToLibrary,
    audioFileFor,
    checkPatchTargets,
    listAudioLibrary,
    readAccountAssignments,
    readAudioLibrary,
    removeAudio,
    renameAudio,
    resolvedAssignments,
    updateAccountAssignments,
} from './audio/library.js';
import { AUDIO_PROVIDERS, audioProvider, checkCustomUrl } from './audio/providers.js';
import {
    VOICE_SAMPLE,
    listVoices,
    readCampaignVoices,
    readVoices,
    speakLine,
    updateCampaignVoices,
    updateVoices,
    voiceProviders,
    voiceSecretKey,
} from './audio/voice.js';
import { clearVoiceCache } from './audio/voice-cache.js';
import {
    audioPreviewFile,
    cancelAccountAudioJobs,
    cancelAudioJob,
    discardAudioJob,
    keepAudioJob,
    listAudioJobs,
    startAudioJob,
} from './audio/jobs.js';
import { invalidateAccountRevisions } from './art/revisions.js';
import {
    isStoryPatchValid,
    isToneDefaultsPatchValid,
    normaliseStorySettings,
    normaliseToneInstructionDefaults,
    publicStoryCatalog,
    STORY_DEFAULTS,
    storyReplacementPatch,
} from './prompts/story-controls.js';
import { normaliseTropeGuardSettings, TROPE_GUARD_DEFAULTS } from './prompts/trope-guard.js';
import {
    CUSTOM_GM_COPY,
    CUSTOM_GM_PATTERN,
    cardEvidence,
    gmFilePath,
    importCardGm,
    listCharacterSprites,
    listCustomGms,
    readGmPack,
    readGmSource,
    writeGmPack,
} from './gms.js';
import { gmIsStoryFace, houseFaces, homeHouseFace, sameHouseFace, storyHouseFaces } from './rules/house-face.js';
import gmVoiceModule from './modules/gm-voice.js';
import surpriseModule from './modules/surprise.js';
import pcCardModule from './modules/pc-card.js';
import pcSuggestModule from './modules/pc-suggest.js';
import setupFieldModule from './modules/setup-field.js';
import storySummaryModule, { parseStorySummary } from './modules/story-summary.js';
import artPickModule from './modules/art-pick.js';
import { contextBudgetFor } from './prompts/compiler.js';
import { openStoryPicture, storyEndingArt, storyMoments, storyMomentView, storyPictureList } from './art/story-view.js';
import { CHAPTER_MAP } from './art/manifest.js';
import { storyChapterId } from './art/story-art.js';
import { ART_PICK_BATCH, artPickCatalogue, installedPacksKey, readArtPicks, saveArtPicks, undecidedArtTargets } from './art/art-picks.js';
import { MAX_NOTES, PERSONA_CAPS, listPersonas, notePortrait, personaDetail, snapshotPersona } from './personas.js';
import {
    MAX_NOTE_PRESETS,
    listNotePresets,
    readRecentPersona,
    removeNotePreset,
    writeNotePreset,
    writeRecentPersona,
} from './store/note-presets.js';
import { publicDraftView } from './draft-view.js';
import {
    CONCURRENCY_PROFILES,
    DEFAULT_CONCURRENCY_PROFILE,
    normaliseConcurrency,
    runParallelSteps,
} from './concurrency.js';
import { createStepContext, fallbackReason, runBkModelStep } from './run-step.js';
import { isCurrentLiveOffer, LiveChoiceError, menukey, needsLiveChoices, offerDataFromState, transformOfferData } from './live-offer.js';
import { failureDetail } from './llm-dispatch.js';
import {
    DECISION_DEFAULTS,
    DECISION_SOURCES,
    decisionPresetOptions,
    decisionSettingProblem,
    inspectDecisionOptions,
    normaliseDecisionSetting,
    resolveDecision,
    resolveDecisionChain,
} from './decision.js';
import {
    DEFAULT_BUILDER,
    DEFAULT_EDITOR_ROLE,
    DEFAULT_STORY_CALLS,
    PROFILE_ID_PATTERN,
    SINGLE_USER_MESSAGE,
    SPECIALIST_ROLE_IDS,
    STORY_CALL_MODES,
    dropPrimaryFallbacks,
    expandRoleChoices,
    mergeBuilderSettings,
    normaliseBuilderSettings,
    normaliseDecisionFallbacks,
    normaliseEditorRole,
    normaliseFallbackList,
    promptProcessingOf,
    resolveRoleCandidates,
    validateBuilderSettings,
    validateDecisionFallbacks,
    validateEditorRole,
    validateFallbackList,
    withRoleConnection,
} from './model-routing.js';
import { askTactics, calloutLineFor, checkVoiceSheet, guardFreeAction, guardSpeech, selectSceneBackground, selectSpriteVisual, speechNudge } from './decision-sites.js';
import {
    IMPORT_MAX_BYTES,
    MAX_USER_SCENARIOS,
    bundledEntry,
    bundledKamige,
    bundledScenarios,
    bundledWorldInput,
    exportScenario as exportedScenario,
    fitIntensity,
    sanitiseScenario,
    scenarioCard,
    worldShape,
} from './scenarios.js';
import { drawSurprise, isSurpriseProfile, normaliseSurpriseProfile, surpriseOptions, surpriseScenario, templateSurprise } from './surprise.js';
import { listUserScenarios, readUserScenario, removeUserScenario, requireUserScenario, writeUserScenario } from './store/user-scenarios.js';
import { ORCHESTRATION_MODES, gmVoiceFor, narrateJobEvents } from './turn-job.js';
import { createCampaignStreamHub } from './story-stream.js';
import { bundledStoryBook } from './story-lore.js';
import { createChatroom } from './chatroom.js';
import { DEFAULT_ROOM_STYLE } from './modules/chatroom.js';
import { readStyles, resolveStyle, styleChoices } from './store/chatroom-styles.js';
import { WORLDGEN_TOTAL, runWorldgen, worldgenInput } from './worldgen/run.js';
import { stockWorld } from './worldgen/stock.js';

const JOB_PHASES = new Set(['narrating', 'rerolling']);
const streamHub = createCampaignStreamHub({ maxReplay: 128 });

const jobFaults = new Map();
const processedReports = new WeakSet();
const accountDirectories = new Map();
const NARRATION_PASSES = 3;
const ACCOUNT_DRAIN_MS = 5000;
// J15 answers asked while the player thinks, one battle round per campaign.
const tacticJobs = new Map();
const NO_OVERRIDE = Symbol('no-override');
let narratorOverride = null;
let generationOverride = null;
let decisionOverride = NO_OVERRIDE;
let spriteListerOverride = null;

const runner = createJobRunner({ execute: executeJob, onFailure: handleJobFailure, observe: observeRunnerJob });

const promptAsker = createPromptAsker({
    resolveNarrator: (...args) => resolveNarrator(...args),
    directStepContext: (...args) => directStepContext(...args),
    stepFailure: step => stepFailure(step),
    runner,
    isSingleSlot: root => isSingleSlot(root),
    isFenced: (root, id) => isCampaignFenced(root, id),
    campaignJobKey: (root, id) => campaignJobKey(root, id),
});

const artQueue = createCampaignArtQueue({
    askPrompt: promptAsker.ask,
    withCampaignLock: (root, id, fn) => withLock(campaignLockKey(root, id), fn),
    isFenced: (root, id) => isCampaignFenced(root, id),
    onProgress: (root, id, progress) => {
        publish(root, id, { type: 'art-progress', ...progress });
        // A moment picture changes the table view, not a slot, so send it fresh.
        if (progress.moment && ['queued', 'done'].includes(progress.status)) publishFresh(root, id);
        if (progress.moment && progress.status === 'done') noteAlbum(() => keepMoments(root, id));
    },
    onStateChanged: (root, id) => {
        publishFresh(root, id);
    },
    // Failures here reach the queue, which reports the job as not finished instead of done.
    onCommitted: async (root, id, { prepared, committed, applyOutfit, library, expression, encoded, since }) => {
        await workshop.autoSave(root, { library, expression, encoded, since, looks: prepared?.looks });
        const groupId = committed?.asset?.outfitGroup?.groupId;
        if (!applyOutfit || !groupId) return;
        await withLock(campaignLockKey(root, id), () => {
            if (isCampaignFenced(root, id)) return;
            applyGeneratedOutfit(root, id, loadCampaign(root, id), groupId);
        });
        publishFresh(root, id);
    },
    getQigRunner: () => qigOverride?.runner ?? null,
    getQigSettingsOverride: () => qigOverride?.settings ?? null,
    getArtInstructions: root => readSettings(root).values?.artInstructions ?? '',
    getGlobalArtCues: root => readSettings(root).values?.workshopGlobalArtCues ?? '',
});

const workshop = createWorkshop({
    ready: accountRoot => ready(accountRoot),
    listGms: accountRoot => listGms(accountRoot),
    artQueue,
    generateCampaignArtAsset: (...args) => generateCampaignArtAsset(...args),
    publishFresh: (root, id) => publishFresh(root, id),
    isFenced: (root, id) => isCampaignFenced(root, id),
    withCampaignLock: (root, id, fn) => withLock(campaignLockKey(root, id), fn),
    directoriesOf: root => accountDirectories.get(root) ?? null,
    qigOverride: () => qigOverride,
    artInstructions: root => readSettings(root).values?.artInstructions ?? '',
    globalArtCues: root => readSettings(root).values?.workshopGlobalArtCues ?? '',
    askPrompt: promptAsker.ask,
});

function scheduleAutoArtCheck(root, id) {
    if (isCampaignFenced(root, id)) return;
    queueMicrotask(() => {
        if (isCampaignFenced(root, id)) return;
        const directories = accountDirectories.get(root) ?? null;
        const dataRoot = resolveArtDataRoot(root);
        void artQueue.maybeQueueMissingAutoArt({
            root,
            directories,
            dataRoot,
            campaignId: id,
        }).catch(() => { /* Auto art is best-effort and never blocks play. */ });
        void queueMomentArt(root, id, directories, dataRoot).catch(() => { /* Moments are best-effort too. */ });
        void pickDownloadedArt(root, id);
    });
}

// One round of picture picking per campaign at a time; a turn that lands
// meanwhile asks for one more round afterwards.
const artPickWork = new Map();
const artPickRetryAt = new Map();
const ART_PICK_RETRY_TURNS = 3;

function pickDownloadedArt(root, id, { retry = false } = {}) {
    const key = campaignJobKey(root, id);
    if (retry) artPickRetryAt.delete(key);
    const running = artPickWork.get(key);
    if (running) {
        running.again = true;
        return running.promise;
    }
    const work = { again: false, promise: null };
    artPickWork.set(key, work);
    work.promise = (async () => {
        try {
            do {
                work.again = false;
                while (await pickArtBatch(root, id, key)) { /* A long guest list takes several requests. */ }
            } while (work.again && !isCampaignFenced(root, id));
        } catch {
            // Best-effort: keyword matching keeps choosing meanwhile.
        } finally {
            artPickWork.delete(key);
        }
    })();
    return work.promise;
}

/** Asks the story model about the next undecided pictures. True when there may be more to ask. */
async function pickArtBatch(root, id, key) {
    if (isCampaignFenced(root, id)) return false;
    const undecided = () => {
        const loaded = loadCampaign(root, id);
        if (loaded.state?.status !== 'active') return null;
        const installedChapters = installedChaptersSet(resolveArtDataRoot(root));
        const targets = installedChapters.size === 0 ? [] : undecidedArtTargets({
            campaign: loaded.campaign,
            state: loaded.state,
            world: readWorld(loaded.dir),
            installedChapters,
            assetsManifest: readAssetManifest(loaded.dir),
            picks: readArtPicks(loaded.dir),
        });
        return { loaded, installedChapters, targets };
    };
    const now = undecided();
    if (!now?.targets.length) return false;
    const turns = now.loaded.state.turns?.length ?? 0;
    if (turns < (artPickRetryAt.get(key) ?? 0)) return false;

    const { narrator } = await resolveNarrator(root, 'turnChecks');
    if (!narrator) return false;
    const frozen = now.loaded.campaign?.frozen ?? {};
    const genres = [frozen.genre, frozen.secondaryGenre].filter(Boolean);
    const targets = now.targets.slice(0, ART_PICK_BATCH);
    const limits = narrator.limits ?? null;
    const budget = contextBudgetFor(limits);
    const catalogue = artPickCatalogue({ targets, installedChapters: now.installedChapters, genres, inputBudget: budget });
    const controller = new AbortController();
    const unregister = runner.registerAbortable(key, controller);
    let picks = null;
    try {
        const step = await runBkModelStep(
            await directStepContext(root, narrator, { signal: controller.signal, checkFence: () => isCampaignFenced(root, id) }),
            {
                module: artPickModule,
                ctx: { targets, catalogue, genre: genres.join(', '), limits, budget },
                binding: narrator.binding ?? null,
                generate: narrator.generate ?? null,
                namespace: `bk-art-pick:${id}:${newId()}`,
            },
        );
        if (step.source !== 'fallback') picks = step.value;
    } catch {
        picks = null;
    } finally {
        unregister();
    }
    if (controller.signal.aborted || isCampaignFenced(root, id)) return false;
    if (!picks) {
        artPickRetryAt.set(key, turns + ART_PICK_RETRY_TURNS);
        return false;
    }
    artPickRetryAt.delete(key);
    const packs = installedPacksKey(now.installedChapters);
    const saved = await withLock(campaignLockKey(root, id), () => {
        if (isCampaignFenced(root, id)) return false;
        const { dir } = loadCampaign(root, id);
        saveArtPicks(dir, Object.fromEntries(targets.map(target => [target.key, { id: picks[target.key], who: target.who, packs }])));
        return true;
    });
    if (saved) publishFresh(root, id);
    return saved && now.targets.length > targets.length;
}

function latestMoment(loaded, world, cast = null) {
    if (loaded.state?.table?.moments !== true) return null;
    const people = momentPeople({
        state: loaded.state,
        world,
        gm: loaded.campaign?.frozen?.gm ?? null,
        persona: readPersona(loaded.dir),
        cast,
    });
    return hearingMoment(loaded.state, world, people) ?? detectMoment((loaded.state?.turns ?? []).at(-1), people);
}

// Draws the latest turn's special moment when the player opted in. Runs after
// the turn is saved, so play never waits for it, and the queue keeps one
// picture per moment and momentLimit pictures per game.
async function queueMomentArt(root, id, directories, dataRoot) {
    const loaded = loadCampaign(root, id);
    if (loaded.state?.table?.moments !== true || loaded.state?.status !== 'active') return null;
    if (!getQigStatus({ directories, settingsOverride: qigOverride?.settings ?? null }).available) return null;
    const moment = latestMoment(loaded, readWorld(loaded.dir), readCampaignCast(loaded.dir));
    if (!moment) return null;
    return artQueue.enqueue({
        root,
        directories,
        dataRoot,
        campaignId: id,
        momentLimit: momentLimit(loaded.state),
        momentsSince: loaded.state.kamige ? momentsSince(loaded.campaign) : '',
        payload: { kind: 'background', autoAssign: false, label: moment.caption, moment },
    });
}

// The player's own picture of a moment comes before the one the story brings.
function momentView(id, loaded, world, cast, assetsManifest, jobs, dataRoot) {
    const drawn = drawnMomentView(id, loaded, world, cast, assetsManifest, jobs);
    if (drawn?.status === 'ready') return drawn;
    return storyMomentView(id, loaded.campaign, loaded.state, dataRoot) ?? drawn;
}

function drawnMomentView(id, loaded, world, cast, assetsManifest, jobs) {
    const moment = latestMoment(loaded, world, cast);
    if (!moment) return null;
    const since = loaded.state.kamige ? momentsSince(loaded.campaign) : '';
    const saved = Object.values(assetsManifest?.items ?? {}).find(item => item?.moment?.key === moment.key && drawnSince(item, since));
    const drawing = (jobs ?? []).some(job => job.moment === moment.key && ['queued', 'running', 'saving'].includes(job.status));
    if (!saved && !drawing) return null;
    return {
        key: moment.key,
        kind: moment.kind,
        turn: moment.turn,
        caption: moment.caption,
        status: saved ? 'ready' : 'drawing',
        url: saved ? campaignAssetUrl(id, saved.id) : null,
    };
}

export function openingArtJobs(openingArt, loaded, { backdropCovered = false } = {}) {
    const jobs = [];
    const locId = loaded?.state?.scene?.location;
    if (openingArt?.background && !backdropCovered) {
        jobs.push({ kind: 'background', slot: locId ? `location:${locId}` : 'scene', autoAssign: true });
    }
    if (openingArt?.gm && !isBundledGm(loaded?.campaign?.frozen?.gm)) {
        jobs.push({ kind: 'sprite', slot: 'gm:neutral', cutout: true, autoAssign: true });
    }
    return jobs;
}

function scheduleOpeningArt(root, id, openingArt = null, autoArt = null) {
    if (isCampaignFenced(root, id)) return;
    const wantBg = Boolean(openingArt?.background);
    const wantGm = Boolean(openingArt?.gm);
    const hasAuto = Boolean(autoArt?.backgrounds || autoArt?.sprites);
    if (!wantBg && !wantGm && !hasAuto) return;
    queueMicrotask(() => {
        if (isCampaignFenced(root, id)) return;
        const directories = accountDirectories.get(root) ?? null;
        const dataRoot = resolveArtDataRoot(root);
        const cap = normaliseAutoArtSettings(autoArt).limit;
        (async () => {
            try {
                const status = getQigStatus({ directories, settingsOverride: qigOverride?.settings ?? null });
                if (!status.available) return;
                let campaign = null;
                let world = null;
                try {
                    campaign = loadCampaign(root, id);
                    try { world = readWorld(campaign.dir); } catch { /* fall back */ }
                } catch { /* fall back to scene */ }
                const backdropCovered = campaign
                    ? hasMatchedBackdrop(root, id, world, campaign.state, campaign.campaign, { dataRoot })
                    : false;
                for (const payload of openingArtJobs(openingArt, campaign, { backdropCovered })) {
                    await artQueue.enqueue({ root, directories, dataRoot, campaignId: id, auto: true, autoLimit: cap, payload });
                }
                if (hasAuto) {
                    await artQueue.maybeQueueMissingAutoArt({
                        root,
                        directories,
                        dataRoot,
                        campaignId: id,
                    });
                }
            } catch {
                // Opening and auto art are strictly non-blocking.
            }
        })();
    });
}

function now() {
    return new Date().toISOString();
}

function streamKey(root, id) {
    return `${root}:${id}`;
}

function campaignJobKey(root, id) {
    return `${root}:${id}`;
}

function isCampaignFenced(root, id) {
    return isAccountFenced(root) || (id ? runner.isCampaignFenced(campaignJobKey(root, id)) : false);
}

/**
 * Cancels and joins all live jobs and registered background work for one
 * campaign without affecting any unrelated campaign. When `fence` is true,
 * no new job or late commit can land for that campaign until unfenced.
 */
export async function cancelCampaignWork(accountRoot, id, {
    reason = 'cancelled',
    fence = false,
    join = true,
    clearPendingCheckpoint = false,
    timeoutMs = 15_000,
} = {}) {
    assertCampaignId(id);
    const root = rootFor(accountRoot);
    const key = streamKey(root, id);
    tacticJobs.delete(key);
    const result = await runner.cancelCampaign(campaignJobKey(root, id), { reason, fence, join, timeoutMs });
    const artResult = await artQueue.cancelCampaignJobs(root, id, { waitMs: Math.min(timeoutMs, 5000) });
    clearProgress(root, id);
    if (fence) {
        streamHub.clearStory(root, id);
    } else if (streamHub.getSnapshot(root, id).liveStory) {
        streamHub.publish(root, id, { type: 'story-reset', reason });
    }
    if (clearPendingCheckpoint) {
        clearCheckpoint(root, id);
    }
    return { ...result, cancelledArtJobs: artResult.cancelled };
}

export function fenceCampaignWork(accountRoot, id, reason = 'fenced') {
    assertCampaignId(id);
    runner.fenceCampaign(campaignJobKey(rootFor(accountRoot), id), reason);
}

export function unfenceCampaignWork(accountRoot, id) {
    assertCampaignId(id);
    runner.unfenceCampaign(campaignJobKey(rootFor(accountRoot), id));
}

function rootFor(accountRoot) {
    return featureRoot(accountRoot);
}

function publish(root, id, payload) {
    return streamHub.publish(root, id, payload);
}

// A sealed or removed run never streams again: deliver, then drop its replay.
function publishTerminal(root, id, payload) {
    const frame = streamHub.publish(root, id, payload);
    streamHub.clearCampaign(root, id);
    return frame;
}

export function subscribe(accountRoot, id, listener) {
    return streamHub.subscribe(rootFor(accountRoot), assertCampaignId(id), frame => listener(frame.data));
}

export function subscribeCampaignStream(accountRoot, id, listener) {
    return streamHub.subscribe(rootFor(accountRoot), assertCampaignId(id), listener);
}

export function replayCampaignStream(accountRoot, id, afterCursor) {
    return streamHub.replaySince(rootFor(accountRoot), assertCampaignId(id), afterCursor);
}

export function getCampaignStreamSnapshot(accountRoot, id) {
    return streamHub.getSnapshot(rootFor(accountRoot), assertCampaignId(id));
}

function signatureIdFor(campaign) {
    return campaign.frozen?.signature ?? knownGenre(campaign.frozen?.genre)?.mechanics?.signatureRule ?? 'none';
}

function gameFor(loaded, world, at = now(), root = null) {
    const { campaign, dir } = loaded;
    const committedDraws = root ? readFamilyDraws(root, familyIdFor(campaign)) : null;
    return {
        campaignId: campaign.id,
        // A campaign begun in memory only carries its seed; a saved one keeps it in its secret file.
        seed: loaded.seed ?? campaignSeed(dir),
        tierId: campaign.frozen.tier,
        lengthId: effectiveLengthId(loaded.state, campaign),
        signatureId: signatureIdFor(campaign),
        genreId: campaign.frozen.genre,
        world,
        ...(houseFaces(world).length ? { gm: campaign.frozen.gm } : {}),
        at,
        ...(committedDraws ? { committedDraws } : {}),
    };
}

function housePackView(pack, dataRoot) {
    const view = publicPack(pack);
    const coreSprites = { ...(view.sprites ?? {}) };
    const upgraded = houseGmArtSprites(pack.id, { dataRoot, useArtPacks: true });
    const genrePreviews = houseGmGenrePreviews(pack.id, {
        installedChapters: installedChaptersSet(dataRoot),
        useArtPacks: true,
    });
    if (upgraded) {
        return { ...view, coreSprites, sprites: upgraded, packSprites: upgraded, genrePreviews };
    }
    return { ...view, coreSprites, genrePreviews };
}

function gmVoiceWithWardrobe(root, loaded) {
    return gmVoiceWithWardrobeFor(loaded, { dataRoot: resolveArtDataRoot(root) });
}

const storySummaryDrafts = new Set();

function storySummaryAvailability(root) {
    if (narratorOverride) return { available: true, reason: null, modelLabel: null };
    const setting = narratorSetting(root);
    if (setting.kind === 'none') return { available: false, reason: 'offline_mode', modelLabel: null };
    const directories = accountDirectories.get(root);
    if (!directories) return { available: false, reason: 'no_connection', modelLabel: null };
    const settings = accountSettings(directories);
    const saved = {
        narrator: narratorChoice(setting),
        narratorFallbacks: setting.narratorFallbacks,
        ...specialistRolesOf(setting),
    };
    const modules = generationOverride || cachedGenerationModules;
    const first = expandRoleChoices('summary', saved).choices.find(choice => {
        if (!connectionConfigured(settings, choice)) return false;
        if (!modules) return true;
        try {
            captureNarrator(modules, directories, choice, settings);
            return true;
        } catch {
            return false;
        }
    });
    if (!first) return { available: false, reason: 'no_connection', modelLabel: null, dedicated: saved.summary?.primary?.kind !== 'story' };
    return {
        available: true,
        reason: null,
        modelLabel: labelForChoice(settings, first) || null,
        dedicated: saved.summary?.primary?.kind !== 'story',
    };
}

function storySummaryFingerprint(state) {
    const turns = Array.isArray(state?.turns) ? state.turns : [];
    const lastTurn = turns.length ? Number(turns[turns.length - 1]?.n) || 0 : 0;
    const summary = state?.summary ?? {};
    const hasOpening = Boolean(state?.opening?.text || state?.opening?.lines?.length);
    return [
        Number(state?.turn) || 0,
        turns.length,
        lastTurn,
        Number(summary.throughTurn) || 0,
        summary.source === 'model' ? 'model' : 'code',
        String(summary.text ?? '').length,
        Array.isArray(state?.journal) ? state.journal.length : 0,
        Array.isArray(state?.revealedFacts) ? state.revealedFacts.length : 0,
        hasOpening ? 1 : 0,
    ].join(':');
}

function viewOf(root, id, stored, world = readWorld(stored.dir), cast = readCampaignCast(stored.dir)) {
    const assets = rebaseAssetSlots(stored.state?.assets, id);
    const loaded = assets === stored.state?.assets ? stored : { ...stored, state: { ...stored.state, assets } };
    const dataRoot = resolveArtDataRoot(root);
    const useArtPacks = loaded.state?.table?.useArtPacks !== false;
    const assetsManifest = loaded.dir ? readAssetManifest(loaded.dir) : null;
    const artPicks = loaded.dir ? readArtPicks(loaded.dir) : null;
    const art = campaignArt(loaded.campaign, loaded.state, { dataRoot, useArtPacks, world, assetsManifest, artPicks });
    const campaignForView = { ...loaded.campaign, art };
    const gmAppearance = art?.gmAppearance ?? null;
    const baseGmSprites = gmAppearance?.normalSprites
        ? { ...gmAppearance.normalSprites }
        : { ...(campaignForView.frozen?.gm?.sprites ?? {}) };
    if (campaignForView.frozen?.gm) {
        campaignForView.frozen = { ...campaignForView.frozen, gm: { ...campaignForView.frozen.gm, sprites: baseGmSprites } };
    }
    const overridden = applyCampaignAssetOverrides({
        state: loaded.state,
        art,
        gmSprites: baseGmSprites,
        gmAppearance,
        gm: loaded.campaign?.frozen?.gm ?? null,
        assetsManifest,
    });
    campaignForView.art = overridden.art;
    if (campaignForView.frozen?.gm) {
        campaignForView.frozen = {
            ...campaignForView.frozen,
            gm: { ...campaignForView.frozen.gm, sprites: overridden.gmSprites },
        };
    }
    const view = publicCampaign(
        campaignForView,
        world,
        loaded.state,
        readPersona(loaded.dir),
        { public: { slots: loaded.state?.assets ?? {}, sprites: overridden.gmSprites } },
        cast,
        { partyWriting: entry => partyReplyIsLive(root, id, entry) },
    );
    // A campaign build's keepsakes, shown on the character sheet as story notes (builder/notes.js).
    if (loaded.campaign?.keepsakes?.length) view.keepsakes = clone(loaded.campaign.keepsakes);
    const readOnly = loaded.state?.status !== 'active';
    if (!readOnly && view.frozen) view.frozen.webSearch = normalizeWebSearchMode(readSettings(root).values?.webSearch);
    if (loaded.dir) Object.assign(view, chatroom.summary(root, loaded.dir, { readOnly }));
    const liveJob = runner.liveFor(streamKey(root, id));
    const job = liveJob && needsJob(loaded.state) ? liveJob : null;
    if (job) view.state.pending = { jobId: job.id, kind: job.kind };
    if (view.state.adventure && talkWriting(root, id, loaded.state)) view.state.adventure.writing = true;
    const openingPending = isOpeningPending(root, id, loaded.state);
    if (job || openingPending) view.state.canEditLength = false;
    const progress = progressFor(root, id);
    const notice = storytellerNotice(root, id, loaded.state, openingPending);
    view.storyteller = { notice, openingPending, progress };
    const offline = isExplicitOffline(root);
    const failedChoice = offline ? null : failedLiveChoices.get(streamKey(root, id));
    if (!offline && loaded.state?.status === 'active' && loaded.state.phase === 'awaiting-choice') {
        const offerData = offerDataFromState(loaded.state);
        const key = menukey(loaded.state, offerData);
        const choicesFailed = (failedChoice && failedChoice.key === key) || (notice?.step === 'choices' && notice?.retry);
        if (choicesFailed && needsLiveChoices(loaded.state, world, offerData) && !isCurrentLiveOffer(loaded.state, id, key)) {
            view.storyteller.choicesRetry = true;
            if (Array.isArray(view.state?.choices?.offered)) {
                view.state.choices.offered = view.state.choices.offered.filter(card => card?.kind === 'leave');
            }
        }
    }
    const summaryState = loaded.state?.summary;
    const summarySource = summaryState?.source === 'model' ? 'model' : 'code';
    const summaryThrough = Number(summaryState?.throughTurn) || 0;
    const summaryReady = storySummaryAvailability(root);
    view.storySummary = {
        source: summarySource,
        throughTurn: summaryThrough,
        text: summarySource === 'model' ? String(summaryState?.text ?? '') : '',
        writing: storySummaryDrafts.has(streamKey(root, id)),
        ...summaryReady,
    };
    const autoLimit = normaliseAutoArtSettings(loaded.state?.table?.autoArt).limit;
    const jobsSnap = artQueue.listJobs(root, id, autoLimit);
    view.artJobs = {
        pendingCount: jobsSnap.pendingCount,
        activeCount: jobsSnap.activeCount,
        queuedCount: jobsSnap.queuedCount,
        autoUsed: jobsSnap.autoUsed,
        autoLimit: jobsSnap.autoLimit,
        autoRemaining: jobsSnap.autoRemaining,
    };
    view.moment = momentView(id, loaded, world, cast, assetsManifest, jobsSnap.jobs, dataRoot);
    view.save = saveSummary(root, {
        campaignId: id,
        campaign: loaded.campaign,
        state: loaded.state,
        busy: Boolean(job || openingPending),
    });
    if (loaded.state?.kamige) view.reading = readingView(root, loaded, world, view.state);
    if (cast?.members?.length) {
        const paged = pageCampaignCast(id, cast, loaded.state, { limit: 48 });
        view.invitedCast = {
            count: cast.members.length,
            starters: cast.members.filter(m => m.role === 'starter').length,
            guests: cast.members.filter(m => m.role !== 'starter').length,
            priorityId: typeof loaded.state?.castPriority === 'string'
                ? loaded.state.castPriority
                : (loaded.state?.castPriority?.guestId ?? null),
            members: paged.items,
            next: paged.next,
        };
    } else {
        view.invitedCast = { count: 0, starters: 0, guests: 0, priorityId: null, members: [], next: null };
    }
    return view;
}

/** Whether the reader has met the lines on the page, and the open scene, before. The record itself stays here. */
function readingView(root, { state, campaign }, world, shown) {
    const none = { lines: [], scene: false };
    if (state.status !== 'active') return none;
    let known;
    try {
        known = readReading(root, kamigeKeyOf(campaign));
    } catch (error) {
        console.warn('Boxes & Kitties: a reading record could not be read.', error?.message || error);
        return none;
    }
    const open = state.kamige.scene?.id;
    const { lines = [] } = state.turns?.at(-1) ?? state.opening ?? {};
    const pages = (shown.turns?.at(-1) ?? shown.opening)?.lines ?? [];
    return {
        lines: lines?.length && lines.length === pages.length ? readMarks(known, world, [open, ...state.kamige.past.slice(-2)].filter(Boolean), lines) : [],
        scene: Boolean(open) && skippableLines(state, world).length > 0 && sceneRead(known, state, world, open),
    };
}

function registerRow(root, id) {
    return readRegister(root)?.campaigns?.[id] ?? null;
}

// Opens a live campaign or explains why it cannot be played. A write also
// refuses a run that is being removed, under the caller's campaign lock.
function openLive(root, id, { write = false } = {}) {
    if (write) assertNotFenced(root, [id]);
    if (registerRow(root, id)?.status === 'removed') {
        throw new StoreError(410, 'campaign_removed', 'That campaign was removed from this device.');
    }
    if (!fs.existsSync(campaignDir(root, id))) {
        if (fs.existsSync(archiveDir(root, id))) {
            throw new StoreError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
        }
        throw new StoreError(404, 'not_found', 'No campaign has that id.');
    }
    return loadCampaign(root, id);
}

async function ready(accountRoot) {
    const root = rootFor(accountRoot);
    const report = await ensureRecovered(root, { isJobLive: jobId => runner.isLive(jobId) });
    if (report && !processedReports.has(report)) {
        processedReports.add(report);
        for (const need of report.needsJob ?? []) {
            await withLock(campaignLockKey(root, need.id), () => {
                try {
                    const loaded = loadCampaign(root, need.id);
                    if (need.kind === 'begin') {
                        if (completeBegunRun(root, need.id)) ensureOpeningJob(root, need.id);
                        return;
                    }
                    if (need.kind === 'opening') {
                        if (isInitialTemplateOpening(loaded.state)) ensureOpeningJob(root, need.id);
                        return;
                    }
                    ensureJob(root, need.id, loaded.state);
                } catch {
                    // A campaign that cannot load is left for the register to report.
                }
            });
        }
    }
    return root;
}

function needsJob(state) {
    if (state.status === 'ending') return true;
    return state.status === 'active' && JOB_PHASES.has(state.phase);
}

// Accepts the job a campaign is waiting for, unless one is already running.
function ensureJob(root, id, state) {
    if (!needsJob(state)) return null;
    if (isCampaignFenced(root, id)) return null;
    const key = streamKey(root, id);
    const live = runner.liveFor(key);
    if (live) return live.id;
    const kind = state.status === 'ending' ? 'epilogue' : (state.pending?.kind ?? (state.phase === 'rerolling' ? 'reroll' : 'turn'));
    crashPoint('job:before-accept');
    const job = runner.accept({
        key,
        kind,
        root,
        id,
        campaignKey: campaignJobKey(root, id),
        attempt: state.pending?.attempt ?? 1,
    });
    if (!job) return null;
    chatroom.beforeTurn(root, id);
    promptAsker.beforeTurn(root);
    if (state.pending) {
        state.pending.jobId = job.id;
        saveVolatileState(root, id, state);
    }
    crashPoint('job:after-accept');
    return job.id;
}

function jobEvents(state, game) {
    if (state.status === 'ending') return tm.epilogueJob(state, game).events;
    if (state.status !== 'active') return null;
    if (state.phase === 'narrating') return tm.turnJob(state, game).events;
    if (state.phase === 'rerolling') return tm.rerollJob(state, game).events;
    return null;
}

/** The feature root once recovery has run, for routes kept in their own modules (campaign builds). */
export async function readyRoot(accountRoot) {
    return ready(accountRoot);
}

/** Remembers an account's folders so background jobs can reach its saved connection profiles. */
export function rememberDirectories(accountRoot, directories) {
    if (typeof accountRoot !== 'string' || !directories || typeof directories !== 'object') return;
    accountDirectories.set(rootFor(accountRoot), directories);
}

const NARRATOR_PROFILE_ID = /^[\w-]{1,128}$/;
// The latest step that fell back to template words, per campaign: { step, reason }.
const storytellerNotices = new Map();
const battleRetries = new Set();

function isTemplateBattleRound(state) {
    return Boolean(
        state?.status === 'active'
        && state.mode === 'battle'
        && state.battle
        && !state.battle.result
        && state.battle.lastReport
        && state.battle.lastNarrationSource === 'template',
    );
}
// Why stock words stand in outside narration (a world part at Begin, or the
// last free action's ruling) after a failed model call: { step, reason, detail? }.
const sideNotices = new Map();
// Live progress of an active narration job, per campaign: { kind, step, phase, label, attempt, startedAt, updatedAt }.
const jobProgress = new Map();
// The last opening job's ruling per campaign, without story text:
// { operationId, attempt, stages, seqBefore, seqAfter, types, reason, at }.
const openingDecisions = new Map();
const MAX_OPENING_DECISIONS = 200;
const OPENING_REASONS = new Map([
    ['timeout', 'provider_timeout'],
    ['context_too_small', 'context_too_small'],
    ['no_connection', 'offline'],
    ['offline_mode', 'offline'],
]);

// How each opening ruling reads on its generation ticket.
const OPENING_OUTCOMES = Object.freeze({
    committed: { state: 'completed', reason: 'committed', retryable: false },
    stale_input: { state: 'conflict', reason: 'stale_input', retryable: true },
    superseded: { state: 'cancelled', reason: 'superseded', retryable: false },
});

function noteOpeningStage(job, stage) {
    job.openingStages = [...(job.openingStages ?? []), stage].slice(-12);
}

function noteOpeningDecision(root, id, job, { reason, seqBefore = null, seqAfter = null, types = [] }) {
    const key = streamKey(root, id);
    openingDecisions.delete(key);
    openingDecisions.set(key, {
        operationId: job.id,
        attempt: job.attempt ?? 1,
        stages: [...(job.openingStages ?? [])],
        seqBefore,
        seqAfter,
        types: [...types],
        reason,
        at: now(),
    });
    setGenerationOutcome(job, OPENING_OUTCOMES[reason] ?? { state: 'failed', reason, retryable: true });
    while (openingDecisions.size > MAX_OPENING_DECISIONS) openingDecisions.delete(openingDecisions.keys().next().value);
}

const INITIAL_PROGRESS_LABELS = Object.freeze({
    opening: 'Writing the opening scene',
    turn: 'Writing what happens',
    reroll: 'Weighing your next moves',
    epilogue: 'Writing the ending',
});

const STEP_LABELS = Object.freeze({
    opening: 'Writing the opening scene',
    'opening-arrival': 'Setting the opening',
    'opening-scene': 'Opening the first scene',
    narration: 'Writing what happens',
    'narration-reaction': 'Writing the immediate reaction',
    'narration-continuation': 'Continuing the scene',
    'battle-narration': 'Describing the battle round',
    'battle-impact': 'Describing the clash',
    'battle-aftermath': 'Describing the aftermath',
    epilogue: 'Writing the ending',
    choices: 'Weighing your next moves',
    'scene-plan': 'Planning the scene',
    'scene-extract': 'Updating the scene notes',
    'pc-card': 'Reading your character sheet',
    proofread: 'Proofreading prose...',
    humanise: 'Tightening dialogue...',
    'trope-check': 'Checking story craft...',
    'trope-rewrite': 'Steering past a trope...',
});

function progressFor(root, id) {
    const entry = jobProgress.get(streamKey(root, id));
    return entry ? { ...entry } : null;
}

function reportProgress(root, id, patch = {}) {
    const key = streamKey(root, id);
    const prev = jobProgress.get(key) ?? null;
    const nowMs = Date.now();
    const step = String(patch.step || prev?.step || 'working');
    const isRewrite = step.endsWith(':rewrite');
    const baseStep = step.replace(/:rewrite$/, '');
    const phase = String(patch.phase || prev?.phase || 'working');
    const attempt = Number.isInteger(patch.attempt) && patch.attempt > 0 ? patch.attempt : (prev?.attempt ?? 1);
    const label = patch.label
        || ((isRewrite || phase === 'revising')
            ? 'Refining the draft'
            : (STEP_LABELS[baseStep]
                || (phase === 'retrying'
                    ? 'Taking a second pass'
                    : (prev?.label || 'The Game Master is writing'))));
    const next = {
        kind: String(patch.kind || prev?.kind || 'turn'),
        step,
        phase,
        label,
        attempt,
        startedAt: Number.isFinite(patch.startedAt) ? patch.startedAt : (prev?.startedAt ?? nowMs),
        updatedAt: nowMs,
    };
    jobProgress.set(key, next);
    publish(root, id, { type: 'progress', progress: { ...next } });
}

function clearProgress(root, id) {
    jobProgress.delete(streamKey(root, id));
}

function reportRouteNotice(root, id, notice) {
    if (!notice || !id) return;
    const key = streamKey(root, id);
    const current = jobProgress.get(key) ?? {};
    const next = { ...current, routeNotice: notice };
    jobProgress.set(key, next);
    publish(root, id, { type: 'route-notice', notice });
}

/**
 * The saved Storyteller model choice. A missing or unreadable choice (older
 * saves stored null) means the account's current chat connection.
 */
export function narratorChoice(value) {
    if (value?.kind === 'none') return { kind: 'none' };
    if (value?.kind === 'profile' && typeof value.profileId === 'string' && NARRATOR_PROFILE_ID.test(value.profileId)) {
        return { kind: 'profile', profileId: value.profileId };
    }
    return { kind: 'active' };
}

function activeSelectedProfileId(settings) {
    const selected = settings?.extension_settings?.connectionManager?.selectedProfile;
    return typeof selected === 'string' && NARRATOR_PROFILE_ID.test(selected) ? selected : null;
}

function specialistRolesOf(values = {}) {
    const roles = {};
    for (const role of SPECIALIST_ROLE_IDS) {
        roles[role] = normaliseEditorRole(values[role]);
    }
    return roles;
}

function narratorSetting(root) {
    return narratorSettingOf(readSettings(root).values ?? {});
}

function narratorSettingOf(values) {
    return {
        ...narratorChoice(values.narrator),
        narratorFallbacks: normaliseFallbackList(values.narratorFallbacks),
        ...specialistRolesOf(values),
        orchestration: values.orchestration ?? 'auto',
        concurrency: normaliseConcurrency(values.concurrency),
        streamStory: values.streamStory !== false,
        storyCalls: STORY_CALL_MODES.includes(values.storyCalls) ? values.storyCalls : DEFAULT_STORY_CALLS,
    };
}

// Loaded only when a connection is configured: the generation layer pulls in
// the secrets store and server config.
let cachedGenerationModules = null;
function generationModules() {
    if (generationOverride) return Promise.resolve(generationOverride);
    if (cachedGenerationModules) return Promise.resolve(cachedGenerationModules);
    return Promise.all([
        import('../generation/profiles.js'),
        import('../generation/service.js'),
        import('../settings-version.js'),
    ]).then(([profiles, service, version]) => {
        cachedGenerationModules = { profiles, service, version };
        return cachedGenerationModules;
    });
}

// The account's main settings, read-only.
function accountSettings(directories) {
    try {
        const settings = JSON.parse(fs.readFileSync(path.join(directories.root, 'settings.json'), 'utf8'));
        return settings && typeof settings === 'object' ? settings : {};
    } catch {
        return {};
    }
}

function savedProfiles(settings) {
    const saved = settings.extension_settings?.connectionManager?.profiles;
    return (Array.isArray(saved) ? saved : [])
        .filter(profile => typeof profile?.id === 'string' && NARRATOR_PROFILE_ID.test(profile.id));
}

// Whether the account has anything to connect to, checked before loading the generation layer.
function connectionConfigured(settings, choice) {
    if (choice.kind === 'profile') return savedProfiles(settings).some(profile => profile.id === choice.profileId);
    const selected = settings.active_generation;
    return Boolean(selected && typeof selected === 'object' && selected.api && selected.api === settings.main_api);
}

function positiveNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : null;
}

// The connection's own output limit and context window. Read-only: the
// roleplay chat's settings are never written.
const LEGACY_REPLY_BACKENDS = new Set(['kobold', 'novel', 'horde']);

function connectionLimits(profiles, directories, binding, settings = {}) {
    try {
        const material = profiles.resolveGenerationProfile(directories, binding);
        // Text and the older backends keep their reply length at the settings root.
        const configured = material.backend === 'text'
            ? positiveNumber(material.preset?.genamt) ?? positiveNumber(settings?.amount_gen) ?? material.active?.amount_gen
            : LEGACY_REPLY_BACKENDS.has(material.backend)
                ? settings?.amount_gen
                : material.preset?.openai_max_tokens ?? material.active?.openai_max_tokens;
        return {
            configured: positiveNumber(configured),
            context: positiveNumber(profiles.getChatProfileContextLimit(directories, binding)),
        };
    } catch {
        return null;
    }
}

// Reads the chosen connection without changing it. API keys stay in the
// generation layer; only the binding reference reaches Boxes & Kitties.
function captureNarrator(modules, directories, choice, settings) {
    const { profiles, version } = modules;
    if (choice.kind === 'profile') {
        return profiles.captureGenerationBinding(directories, { kind: 'profile', profileId: choice.profileId });
    }
    return profiles.captureGenerationBinding(directories, { kind: 'active' }, { settingsRevision: version.getSettingsRevision(settings) });
}

function labelForChoice(settings, choice) {
    if (choice.kind === 'profile') {
        const found = savedProfiles(settings).find(profile => profile.id === choice.profileId);
        return sanitiseText(String(found?.name || choice.profileId)).slice(0, 80);
    }
    return 'Current chat connection';
}

/**
 * The model connection and per-role fallback routes a job narrates with, and
 * why there is none. Explicit offline mode (`narrator.kind === 'none'`)
 * suppresses all text calls even when fallbacks or editor roles are saved.
 * @returns {Promise<{narrator: object|null, reason: 'offline_mode'|'no_connection'|null}>}
 */
async function resolveNarrator(root, role = 'story', { profileId = null, values = null } = {}) {
    // A Campaign Builder job routes from the settings it took when it was accepted.
    const setting = values ? narratorSettingOf(values) : narratorSetting(root);
    if (narratorOverride) {
        return {
            narrator: {
                ...narratorOverride,
                concurrency: normaliseConcurrency(narratorOverride.concurrency ?? setting.concurrency),
                routes: narratorOverride.routes ?? null,
                streamStory: narratorOverride.streamStory ?? setting.streamStory,
                storyCalls: STORY_CALL_MODES.includes(narratorOverride.storyCalls) ? narratorOverride.storyCalls : setting.storyCalls,
            },
            reason: null,
        };
    }
    if (setting.kind === 'none') return { narrator: null, reason: 'offline_mode' };
    const directories = accountDirectories.get(root);
    if (!directories) return { narrator: null, reason: 'no_connection' };
    const settings = accountSettings(directories);
    const saved = {
        narrator: narratorChoice(setting),
        narratorFallbacks: setting.narratorFallbacks,
        ...specialistRolesOf(setting),
    };
    // A job's own profile (Surprise Me) leads this role; the saved chain stays behind it.
    const routingValues = typeof profileId === 'string' && PROFILE_ID_PATTERN.test(profileId)
        ? withRoleConnection(role, saved, { kind: 'profile', profileId })
        : saved;
    // Each role stands on its own chain: a specialist with a working connection
    // serves its own tasks even when the Storyteller has none.
    const configured = expandRoleChoices(role, routingValues).choices.some(choice => connectionConfigured(settings, choice));
    if (!configured) return { narrator: null, reason: 'no_connection' };
    try {
        const modules = await generationModules();
        const routeOpts = {
            values: routingValues,
            accountSettings: settings,
            isConfigured: choice => connectionConfigured(settings, choice),
            capture: choice => captureNarrator(modules, directories, choice, settings),
            limitsOf: binding => connectionLimits(modules.profiles, directories, binding, settings),
            labelOf: choice => labelForChoice(settings, choice),
        };
        const routes = {
            story: resolveRoleCandidates('story', routeOpts),
        };
        for (const role of SPECIALIST_ROLE_IDS) {
            routes[role] = resolveRoleCandidates(role, routeOpts);
        }
        const chain = routes[role] ?? routes.story;
        const firstReady = chain.candidates.find(candidate => Boolean(candidate.binding));
        if (!firstReady) {
            const detail = failureDetail(chain.candidates.find(candidate => candidate.unavailableDetail)?.unavailableDetail);
            return { narrator: null, reason: 'no_connection', ...(detail ? { detail } : {}) };
        }
        return {
            narrator: {
                binding: firstReady.binding,
                generate: modules.service.runChatProfile,
                directories,
                orchestration: setting.orchestration,
                concurrency: setting.concurrency,
                limits: firstReady.limits,
                routes,
                streamStory: setting.streamStory,
                storyCalls: setting.storyCalls,
            },
            reason: null,
        };
    } catch (error) {
        const detail = failureDetail(error);
        return { narrator: null, reason: 'no_connection', ...(detail ? { detail } : {}) };
    }
}

const NOTICE_STEPS = Object.freeze({
    'opening.narrated': 'opening',
    'turn.narrated': 'turn',
    'battle.narrated': 'battle',
    'epilogue.narrated': 'ending',
});

/**
 * The step that fell back to template words in a narrated batch, or null.
 * A wholly template step wins; otherwise the first step whose two-piece story
 * kept one model piece and told the other from the template (`partial`).
 */
export function templateNotice(events) {
    let partial = null;
    for (const event of events ?? []) {
        const step = NOTICE_STEPS[event?.type];
        if (!step) continue;
        const verify = event.data?.verify;
        if (event.data?.source === 'template') {
            const detail = failureDetail(verify?.detail);
            return { step, reason: fallbackReason(verify?.errors), ...(detail ? { detail } : {}) };
        }
        if (!partial && verify?.partial) {
            const detail = failureDetail(verify.partial.detail);
            partial = { step, reason: fallbackReason(verify.partial.errors), partial: String(verify.partial.stage ?? '').slice(0, 64), ...(detail ? { detail } : {}) };
        }
    }
    return partial;
}

// What the prompt compiler left out to fit the real context window, in words.
// Style guidance it shortened is not listed: only story, lore and cast.
const FITTED_WORDS = Object.freeze({
    summary: count => `the ${count === 1 ? 'oldest Story so far entry' : `${count} oldest Story so far entries`}`,
    'recent-turn': count => (count === 1 ? 'the oldest recent turn' : `the ${count} oldest recent turns`),
    lore: count => (count === 1 ? 'the lowest-ranked lorebook entry' : `the ${count} lowest-ranked lorebook entries`),
    web: count => (count === 1 ? 'one web result' : `${count} web results`),
    guests: count => (count === 1 ? 'the sheet of the lowest-ranked invited guest' : `the ${count} lowest-ranked invited guests' sheets`),
});

/**
 * The first narrated step whose prompt left story, lore or cast out to fit
 * the model's context window, as a notice, or null. Never holds a turn back.
 */
export function fittedNotice(events) {
    for (const event of events ?? []) {
        const step = NOTICE_STEPS[event?.type];
        const trimmed = event?.data?.verify?.trimmed;
        if (!step || !trimmed || typeof trimmed !== 'object') continue;
        const parts = Object.entries(FITTED_WORDS)
            .filter(([id]) => Number(trimmed[id]) > 0)
            .map(([id, words]) => words(Number(trimmed[id])));
        if (parts.length) return { step, reason: 'context_trimmed', detail: parts.join(', ') };
    }
    return null;
}

// The final job's notice travels with the epilogue into the Chronicle, so
// the ending page can say why stock words stand in. Offline play stays quiet.
function withEndingNotice(events, notice) {
    if (!notice || notice.reason === 'offline_mode') return events;
    return events.map(event => (event?.type === 'epilogue.narrated'
        ? { ...event, data: { ...event.data, notice: { step: notice.step, reason: notice.reason, ...(notice.detail ? { detail: notice.detail } : {}) } } }
        : event));
}

function openingJobKey(root, id) {
    return `${streamKey(root, id)}:opening`;
}

function isInitialTemplateOpening(state) {
    return Boolean(
        state
        && state.status === 'active'
        && state.phase === 'awaiting-choice'
        && !(state.turns?.length)
        && state.opening?.source === 'template',
    );
}

function isOpeningPending(root, id, state) {
    if (!isInitialTemplateOpening(state)) return false;
    const job = runner.liveFor(openingJobKey(root, id));
    return Boolean(job && !job.openingDone);
}

const KNOWN_STORYTELLER_REASONS = new Set([
    'no_connection',
    'model_error',
    'provider_error',
    'empty_reply',
    'offline_mode',
    'opening_fallback',
    'opening_conflict',
    'timeout',
    'skipped',
    'stopped',
    'checks_failed',
    'context_too_small',
    'context_trimmed',
]);

function openingFailureNotice(error) {
    const hint = String(error?.reason || error?.code || '').trim();
    let reason = 'model_error';
    if (KNOWN_STORYTELLER_REASONS.has(hint)) reason = hint;
    else if (hint === 'no-model') reason = 'no_connection';
    else if (hint === 'provider') reason = 'provider_error';
    const detail = failureDetail(error);
    return detail ? { step: 'opening', reason, detail } : { step: 'opening', reason };
}

function noteStoryteller(root, id, notice) {
    const key = streamKey(root, id);
    if (notice) storytellerNotices.set(key, notice);
    else storytellerNotices.delete(key);
}

// Records or clears a non-blocking side-step notice (talk reply, play lead)
// without overriding a retryable turn hold.
function noteSideNotice(root, id, notice, clearStep = null) {
    const key = streamKey(root, id);
    if (notice) {
        sideNotices.set(key, notice);
        const existing = storytellerNotices.get(key);
        if (!existing?.retry || (existing.step === 'choices' && (notice.step === 'lead' || notice.step === 'talk'))) {
            storytellerNotices.delete(key);
        }
        return;
    }
    if (!clearStep || sideNotices.get(key)?.step === clearStep) sideNotices.delete(key);
}

// Why the storyteller did not tell a step, for the table, or null.
function storytellerNotice(root, id, state = null, openingPending = false) {
    if (openingPending) return null;
    // Words written ahead need no Storyteller, so nothing went wrong with them.
    const sKey = streamKey(root, id);
    const offline = isExplicitOffline(root);
    const asWritten = (state?.turns?.at(-1)?.narrationSource ?? state?.opening?.source) === 'script';
    const notice = storytellerNotices.get(sKey);
    if (notice && !(offline && notice.step === 'choices') && !(asWritten && ['opening', 'turn'].includes(notice.step))) return { ...notice };
    const side = sideNotices.get(sKey);
    if (side) return { ...side };
    if (!offline && state?.status === 'active' && state.phase === 'awaiting-choice') {
        const fc = failedLiveChoices.get(sKey);
        if (fc) {
            const offerData = offerDataFromState(state);
            const curKey = menukey(state, offerData);
            if (fc.key === curKey && !isCurrentLiveOffer(state, id, curKey)) {
                return { step: 'choices', reason: fc.reason, retry: true, key: fc.key, ...(fc.detail ? { detail: fc.detail } : {}) };
            }
        }
    }
    if (isInitialTemplateOpening(state)) {
        if (!narratorOverride) {
            const setting = narratorSetting(root);
            if (setting.kind === 'none') return { step: 'opening', reason: 'offline_mode' };
            if (!accountDirectories.has(root)) return { step: 'opening', reason: 'no_connection' };
        }
        return { step: 'opening', reason: 'opening_fallback' };
    }
    if (isTemplateBattleRound(state)) {
        if (!narratorOverride) {
            const setting = narratorSetting(root);
            if (setting.kind === 'none') return { step: 'battle', reason: 'offline_mode' };
            if (!accountDirectories.has(root)) return { step: 'battle', reason: 'no_connection' };
        }
        return { step: 'battle', reason: 'invalid_narration' };
    }
    if (!asWritten && !narratorOverride && narratorSetting(root).kind === 'none') return { step: 'turn', reason: 'offline_mode' };
    return null;
}

/**
 * The Decision role connection for a job or a check, or null when it is off,
 * unconfigured or unreadable. Keys are read now and never saved in a job.
 */
async function decisionFor(root, { onRouteNotice = null } = {}) {
    // Offline play never calls a model; the saved Decisions choice waits for it to end.
    if (!narratorOverride && narratorSetting(root).kind === 'none') return null;
    if (decisionOverride !== NO_OVERRIDE) return decisionOverride;
    const values = readSettings(root).values ?? {};
    const setting = values.decision;
    if (normaliseDecisionSetting(setting).source === 'off') return null;
    const fallbacks = normaliseDecisionFallbacks(values.decisionFallbacks, setting);
    const { decision } = fallbacks.length
        ? await resolveDecisionChain(accountDirectories.get(root), setting, fallbacks, { onRouteNotice })
        : await resolveDecision(accountDirectories.get(root), setting, { onRouteNotice });
    return decision;
}

/** Whether the player's connection takes one request at a time. */
function isSingleSlot(root) {
    return (narratorOverride?.concurrency ?? narratorSetting(root).concurrency) === 'single-slot';
}

async function stepContext(root, narrator, { signal = null, onStep = null, onRouteNotice = null, onArtifact = null, attemptTimeoutMs = null, deadlineAt = null, checkFence = null, durableJob = null } = {}) {
    return createStepContext({
        directories: narrator?.directories ?? null,
        signal,
        onStep,
        onRouteNotice,
        onArtifact,
        decision: await decisionFor(root, { onRouteNotice }),
        limits: narrator?.limits ?? null,
        routes: narrator?.routes ?? null,
        concurrency: normaliseConcurrency(narrator?.concurrency ?? readSettings(root).values?.concurrency),
        attemptTimeoutMs,
        deadlineAt,
        checkFence,
        durableJob,
    });
}

/**
 * A context for model work that runs outside the job runner (free-action
 * judgement, character suggestion), with the same per-attempt and total
 * limits a job gets, so a silent connection gives way to the next route or
 * the stock result.
 */
function directStepContext(root, narrator, { signal = null, checkFence = null } = {}) {
    const total = runner.getStallTimeoutMs();
    return stepContext(root, narrator, {
        signal,
        checkFence,
        attemptTimeoutMs: Math.min(runner.getAttemptTimeoutMs(), total),
        deadlineAt: Date.now() + total,
    });
}

/**
 * Why a model step gave its stock result: { reason, detail? }, with the
 * provider's own sanitised words when they exist. Deliberate offline play
 * keeps its own reason.
 */
function sanitiseNoticeRoute(route) {
    if (!route || typeof route !== 'object') return null;
    const attempts = Array.isArray(route.attempts)
        ? route.attempts.slice(0, 12).map(entry => ({
            ...(Number.isInteger(entry?.attempt) ? { attempt: entry.attempt } : {}),
            ...(entry?.label ? { label: String(entry.label).slice(0, 80) } : {}),
            ...(entry?.profileId ? { profileId: String(entry.profileId).slice(0, 80) } : {}),
            ...(typeof entry?.ok === 'boolean' ? { ok: entry.ok } : {}),
            ...(entry?.stage ? { stage: String(entry.stage).slice(0, 24) } : {}),
            ...(entry?.reason ? { reason: String(entry.reason).slice(0, 80) } : {}),
        }))
        : [];
    return attempts.length ? { attempts } : null;
}

function stepFailure(step, narratorReason = null, narratorDetail = '') {
    const reason = narratorReason || fallbackReason(step?.errors);
    const detail = failureDetail(narratorDetail || step?.detail);
    const route = reason !== 'offline_mode' ? sanitiseNoticeRoute(step?.route) : null;
    return {
        reason,
        ...(detail && reason !== 'offline_mode' ? { detail } : {}),
        ...(route ? { route } : {}),
    };
}

// Commits events, and in a kamige keeps the automatic saves and what was read.
function commitEvents(root, id, state, events, options = {}) {
    const next = commitToLog(root, id, state, events, options);
    if (next?.kamige && events.length) {
        try {
            keepKamige(root, id, state, next, options);
        } catch (error) {
            // The turn itself is safe: neither may stop the story.
            if (error instanceof SimulatedCrash) throw error;
            console.warn('[Boxes & Kitties] An automatic save or the reading record could not be written.', error.message);
        }
    }
    return next;
}

/** Brings the Album up to date. A failure here is made good the next time it is opened. */
function noteAlbum(work) {
    try {
        work();
    } catch (error) {
        if (error instanceof SimulatedCrash) throw error;
        console.warn('[Boxes & Kitties] The Album could not be brought up to date.', error.message);
    }
}

function keepKamige(root, id, before, state, { at = now(), campaign } = {}) {
    const dir = campaignDir(root, id);
    const { scene } = state.kamige;
    if (state.status === 'active' && scene && !scene.closed && !scene.done?.length) {
        keepAutomaticSave(root, { dir, campaign: campaign ?? readCampaignMeta(dir), world: readWorld(dir), state }, { at });
    }
    const left = before?.kamige?.past?.length !== state.kamige.past?.length;
    if (left || (state.status !== 'active' && before?.status === 'active')) addReading(root, id, dir);
    noteAlbum(() => keepStoryMoments(root, id, storyMoments(campaign ?? readCampaignMeta(dir), state, resolveArtDataRoot(root))));
}

/** The save as the browser sees it: a campaign's one save, or a kamige's slots. */
function saveSummary(root, args) {
    const save = summarizeSave(root, args);
    const kamige = args.state ? args.state.kamige : args.registerRow?.kind === 'kamige';
    return kamige ? summarizeSlots(root, save, args.state ?? null, args) : save;
}

function finishJob(root, id, loaded, world, events, at) {
    if (isCampaignFenced(root, id)) return;
    let state = loaded.state;
    if (events.length) {
        crashPoint('job:before-commit');
        if (isCampaignFenced(root, id)) return;
        state = commitEvents(root, id, state, events, { at, campaign: loaded.campaign });
        clearCheckpoint(root, id);
        if (state.status === 'active' && artQueue.flushDeferredAssignmentsSync(root, id) > 0) {
            state = loadCampaign(root, id).state;
        }
        crashPoint('job:after-commit');
        publish(root, id, { type: 'state', view: viewOf(root, id, { ...loaded, state }, world) });
        if (state.status === 'active') {
            scheduleAutoArtCheck(root, id);
            chatroom.afterCommit(root, id, loaded.dir, state, events);
        }
    } else {
        clearCheckpoint(root, id);
    }
    if (state.status === 'ending') {
        void artQueue.cancelCampaignJobs(root, id, { waitMs: 500 });
        sealCampaign(root, id, { at });
        clearCheckpoint(root, id);
        if (state.kamige) noteAlbum(() => keepEndedStories(root));
        publishTerminal(root, id, { type: 'sealed', id });
    }
}

const RETRY_STEPS = new Set(['turn', 'choices']);

// A turn or round the model could not tell waits for Retry: the roll stays
// sealed and built-in words never stand in for the storyteller's.
function holdForRetry(root, id, loaded, world, game, notice) {
    if (!notice || notice.partial || !RETRY_STEPS.has(notice.step) || loaded.state.status !== 'active' || !needsJob(loaded.state) || loaded.state.current?.battleClose) return false;
    if (isCampaignFenced(root, id)) return true;
    const events = tm.storytellerFailed(loaded.state, game, notice.reason).events;
    const state = commitEvents(root, id, loaded.state, events, { at: game.at, campaign: loaded.campaign });
    clearCheckpoint(root, id);
    noteStoryteller(root, id, { ...notice, retry: true });
    setGenerationOutcome(runner.liveFor(streamKey(root, id)), { state: notice.reason === 'stopped' ? 'cancelled' : 'failed', reason: notice.reason, retryable: true });
    publish(root, id, { type: 'state', view: viewOf(root, id, { ...loaded, state }, world) });
    return true;
}

// A saved campaign, or one begun in memory only (opening-input.js).
function narrationInput(root, loaded, world) {
    return narrationInputFor(loaded, world, { accountSettings: readSettings(root).values ?? {}, directories: accountDirectories.get(root) });
}

function resolveEvidenceFor(root, loaded, world) {
    return evidenceResolverFor(loaded, world, {
        directories: accountDirectories.get(root) ?? null,
        webSearchMode: normalizeWebSearchMode(readSettings(root).values?.webSearch),
    });
}

// Whether an in-flight narration or opening job may still commit its finished
// events onto the fresh state. Table preferences and purely visual artwork
// assignments are admitted; anything else, or a replaced history, is not.
function storyCommitDecision(loaded, fresh) {
    if (!loaded?.state || !fresh?.state) return { ok: false, reason: 'stale_input', types: [] };
    if (fresh.campaign?.id !== loaded.campaign?.id) return { ok: false, reason: 'stale_input', types: [] };
    if (fresh.state.seq < loaded.state.seq) return { ok: false, reason: 'stale_input', types: [] };
    if (fresh.state.seq === loaded.state.seq) {
        const same = (fresh.state.headHash ?? null) === (loaded.state.headHash ?? null);
        return same ? { ok: true, reason: null, types: [] } : { ok: false, reason: 'stale_input', types: [] };
    }
    const moved = fresh.state.status !== loaded.state.status
        || fresh.state.phase !== loaded.state.phase
        || fresh.state.turn !== loaded.state.turn
        || (fresh.state.turns?.length ?? 0) !== (loaded.state.turns?.length ?? 0)
        || (fresh.state.pending?.jobId ?? null) !== (loaded.state.pending?.jobId ?? null);
    const since = describeChangesSince(eventsPath(fresh.dir), fresh.campaign.id, {
        fromSeq: loaded.state.seq,
        fromHash: loaded.state.headHash ?? null,
        toSeq: fresh.state.seq,
    });
    if (since.reason === 'stale_input') return { ok: false, reason: 'stale_input', types: since.types };
    if (moved || !since.compatible) return { ok: false, reason: 'superseded', types: since.types };
    return { ok: true, reason: null, types: since.types };
}

function canCommitAfterMidTurnTableChanges(loaded, fresh) {
    return storyCommitDecision(loaded, fresh).ok;
}

// The checkpoint keeps the sequence its input hash was made from. A resumed
// operation keeps both; anything else starts again from the current state.
function checkpointBase(rec, operation, currentSeq, hashFor) {
    const resumable = rec.action === 'resumable' && rec.checkpoint.operation === operation;
    if (resumable) {
        const inputHash = hashFor(rec.checkpoint.baseSeq);
        if (rec.checkpoint.inputHash === inputHash) return { baseSeq: rec.checkpoint.baseSeq, inputHash, isResumable: true };
    }
    return { baseSeq: currentSeq, inputHash: hashFor(currentSeq), isResumable: false };
}

// Changes or removes a checkpoint only while this job still owns it.
function clearOwnedCheckpoint(root, id, jobId) {
    if (readCheckpoint(root, id)?.jobId === jobId) clearCheckpoint(root, id);
}

function patchOwnedCheckpoint(root, id, jobId, patch) {
    if (readCheckpoint(root, id)?.jobId === jobId) patchCheckpoint(root, id, patch);
}

// Rulings are sealed under the lock; the model narrates outside it, and the
// narrated events commit only when nothing moved the campaign meanwhile
// (preference-only table.changed saves are preserved and never abort the job).
async function executeJob(job) {
    if (job.kind === 'opening') return executeOpening(job);
    if (job.kind === 'pc-card') return executePlayerCard(job);
    if (job.kind === 'aux') {
        job.generationResult = await job.run(job.signal);
        return;
    }
    if (job.kind === 'gm-adapt') return executeGmAdapt(job);
    if (job.kind === 'worldgen') return executeWorldgen(job);
    if (job.kind === 'scenario-surprise') return executeSurprise(job);
    if (job.kind === 'power-compile') return executePowerCompile(job);
    if (job.kind === 'sheet-draft') return sheetJobs.execute(job);
    if (job.kind === 'build') return buildJobs.execute(job);
    if (job.kind === 'chatroom' || job.kind === 'chatroom-reply') return chatroom.execute(job);
    const { root, campaignId: id } = job;
    if (job.abandoned || isCampaignFenced(root, id)) return;
    const { narrator, reason, detail: narratorDetail } = await resolveNarrator(root, job.kind === 'reroll' ? 'turnChecks' : 'story');
    if (job.abandoned || isCampaignFenced(root, id)) return;
    const onStep = patch => {
        if (job.abandoned || isCampaignFenced(root, id)) return;
        runner.touch(job.id);
        reportProgress(root, id, { ...patch, kind: job.kind, startedAt: job.startedAt });
        patchOwnedCheckpoint(root, id, job.id, {
            progress: {
                step: patch?.step ?? job.kind,
                phase: patch?.phase ?? 'calling',
                label: patch?.label ?? '',
            },
        });
    };
    const onRouteNotice = notice => {
        if (job.abandoned || isCampaignFenced(root, id)) return;
        runner.touch(job.id);
        reportRouteNotice(root, id, notice);
        const existing = readCheckpoint(root, id);
        if (existing && existing.jobId === job.id) {
            patchCheckpoint(root, id, { routeNotice: notice });
        }
    };
    const onArtifact = (stepKey, artifact) => {
        if (job.abandoned || isCampaignFenced(root, id)) return;
        if (!stepKey || !artifact || artifact.source === 'fallback') return;
        const existing = readCheckpoint(root, id);
        if (!existing || existing.jobId !== job.id) return;
        const acceptedParts = { ...(existing.acceptedParts ?? {}), [stepKey]: artifact };
        patchCheckpoint(root, id, {
            stepKeys: Object.keys(acceptedParts),
            acceptedParts,
        });
    };
    const onStoryEvent = event => {
        if (!event || job.abandoned || isCampaignFenced(root, id)) return;
        runner.touch(job.id);
        publish(root, id, event);
    };
    const durableJob = job.durableJob ?? null;
    const jobContext = await stepContext(root, narrator, {
        signal: job.signal,
        onStep,
        onRouteNotice,
        onArtifact,
        attemptTimeoutMs: job.attemptTimeoutMs,
        deadlineAt: job.deadlineAt,
        checkFence: () => job.abandoned || isCampaignFenced(root, id),
        durableJob,
    });
    reportProgress(root, id, {
        kind: job.kind,
        step: job.kind,
        phase: 'starting',
        label: INITIAL_PROGRESS_LABELS[job.kind] || 'The Game Master is writing',
        startedAt: job.startedAt,
    });
    try {
        for (let pass = 0; pass < NARRATION_PASSES; pass += 1) {
            const prepared = await withLock(campaignLockKey(root, id), () => {
                if (job.abandoned || isCampaignFenced(root, id)) return null;
                if (pass === 0) crashPoint('job:start');
                if (!fs.existsSync(campaignDir(root, id))) return null;
                const loaded = loadCampaign(root, id);
                const world = readWorld(loaded.dir);
                const game = gameFor(loaded, world);
                const events = jobEvents(loaded.state, game);
                if (events === null) return null;
                const fault = jobFaults.get(job.kind);
                if (fault && fault.remaining > 0 && loaded.state.status === 'active') {
                    fault.remaining -= 1;
                    throw new Error(fault.code);
                }
                if (!narrator || !events.length || pass === NARRATION_PASSES - 1) {
                    clearProgress(root, id);
                    const step = templateNotice(events);
                    const notice = step ? { step: step.step, reason: reason ?? 'model_error', ...(narratorDetail ? { detail: narratorDetail } : {}) } : null;
                    if (notice) noteStoryteller(root, id, notice);
                    finishJob(root, id, loaded, world, withEndingNotice(events, notice), game.at);
                    return null;
                }
                return { loaded, world, game, events };
            });
            if (!prepared) return;
            const { loaded, world, game } = prepared;
            const existingRec = reconcileCheckpoint(root, id, loaded.state);
            const { baseSeq: effectiveBaseSeq, inputHash, isResumable } = checkpointBase(existingRec, job.kind, loaded.state.seq, baseSeq => checkpointInputHash({
                operation: job.kind,
                baseSeq,
                turn: loaded.state.turn,
                phase: loaded.state.phase,
                storyCalls: narrator.storyCalls ?? DEFAULT_STORY_CALLS,
                eventTypes: prepared.events.map(event => event.type),
            }));
            const resumedParts = (isResumable
                && existingRec.checkpoint.acceptedParts
                && typeof existingRec.checkpoint.acceptedParts === 'object')
                ? existingRec.checkpoint.acceptedParts
                : {};
            for (const [stepKey, artifact] of Object.entries(resumedParts)) {
                if (!jobContext.artifacts.has(stepKey)) {
                    jobContext.artifacts.set(stepKey, artifact);
                }
            }
            if (!job.abandoned && !isCampaignFenced(root, id)) {
                writeCheckpoint(root, id, {
                    operation: job.kind,
                    baseSeq: effectiveBaseSeq,
                    inputHash,
                    jobId: job.id,
                    phase: loaded.state.phase,
                    stepKeys: Object.keys(resumedParts),
                    acceptedParts: resumedParts,
                    progress: {
                        step: job.kind,
                        phase: 'starting',
                        label: INITIAL_PROGRESS_LABELS[job.kind] || 'The Game Master is writing',
                    },
                    routeNotices: jobContext.routeHistory,
                    createdAt: isResumable ? existingRec.checkpoint.createdAt : now(),
                });
            }
            let narrated;
            try {
                narrated = await narrateJobEvents({
                    loaded: await narrationInput(root, loaded, world),
                    events: prepared.events,
                    gm: gmVoiceWithWardrobe(root, loaded),
                    binding: narrator.binding,
                    generate: narrator.generate,
                    orchestration: narrator.orchestration,
                    jobContext,
                    at: game.at,
                    game,
                    resolveEvidence: resolveEvidenceFor(root, loaded, world),
                    streamStory: narrator.streamStory !== false,
                    storyCalls: narrator.storyCalls ?? DEFAULT_STORY_CALLS,
                    onStoryEvent,
                    jobId: job.id,
                });
            } catch (error) {
                if (job.abandoned && !job.timedOut) return;
                if (isCampaignFenced(root, id)) return;
                if (error instanceof LiveChoiceError) {
                    await withLock(campaignLockKey(root, id), () => {
                        if (job.abandoned || isCampaignFenced(root, id) || !fs.existsSync(campaignDir(root, id))) return;
                        const fresh = loadCampaign(root, id);
                        if (!canCommitAfterMidTurnTableChanges(loaded, fresh)) return;
                        clearProgress(root, id);
                        const notice = { step: 'choices', reason: error.reason, ...(error.detail ? { detail: error.detail } : {}) };
                        if (holdForRetry(root, id, fresh, world, game, notice)) return;
                        noteStoryteller(root, id, { ...notice, retry: true });
                        publish(root, id, { type: 'state', view: viewOf(root, id, fresh, world) });
                    });
                    return;
                }
                if (job.timedOut || error?.name === 'AbortError') {
                    await withLock(campaignLockKey(root, id), () => {
                        if (job.abandoned || isCampaignFenced(root, id) || !fs.existsSync(campaignDir(root, id))) return;
                        const fresh = loadCampaign(root, id);
                        if (!canCommitAfterMidTurnTableChanges(loaded, fresh)) return;
                        clearProgress(root, id);
                        const step = templateNotice(prepared.events);
                        const notice = { step: step?.step || (job.kind === 'epilogue' ? 'ending' : job.kind === 'reroll' ? 'choices' : 'turn'), reason: 'timeout' };
                        if (holdForRetry(root, id, fresh, world, game, notice)) return;
                        noteStoryteller(root, id, notice);
                        finishJob(root, id, fresh, world, withEndingNotice(prepared.events, notice), game.at);
                    });
                    return;
                }
                throw error;
            }
            if (!job.abandoned && !isCampaignFenced(root, id) && jobContext.artifacts.size > 0) {
                const acceptedParts = {};
                for (const [stepKey, artifact] of jobContext.artifacts.entries()) {
                    if (artifact && artifact.source && artifact.source !== 'fallback') {
                        acceptedParts[stepKey] = artifact;
                    }
                }
                if (Object.keys(acceptedParts).length > 0) {
                    patchCheckpoint(root, id, {
                        stepKeys: Object.keys(acceptedParts),
                        acceptedParts,
                        routeNotices: jobContext.routeHistory,
                    });
                }
            }
            const done = await withLock(campaignLockKey(root, id), () => {
                if (job.abandoned || isCampaignFenced(root, id) || !fs.existsSync(campaignDir(root, id))) return true;
                const fresh = loadCampaign(root, id);
                if (!canCommitAfterMidTurnTableChanges(loaded, fresh)) return false;
                clearProgress(root, id);
                const notice = templateNotice(narrated.events);
                if (holdForRetry(root, id, fresh, world, game, notice)) return true;
                if (narrated.events.some(event => NOTICE_STEPS[event.type])) noteStoryteller(root, id, notice ?? fittedNotice(narrated.events));
                finishJob(root, id, fresh, world, withEndingNotice(narrated.events, notice), game.at);
                return true;
            });
            if (done) return;
        }
    } finally {
        if (!job.abandoned || job.timedOut) clearProgress(root, id);
    }
}

function ensureOpeningJob(root, id) {
    if (isCampaignFenced(root, id)) return;
    if (!narratorOverride) {
        const setting = narratorSetting(root);
        if (setting.kind === 'none' || !accountDirectories.has(root)) {
            noteStoryteller(root, id, { step: 'opening', reason: setting.kind === 'none' ? 'offline_mode' : 'no_connection' });
            return;
        }
    }
    const key = openingJobKey(root, id);
    if (runner.liveFor(key)) return;
    runner.accept({ key, kind: 'opening', root, id, campaignKey: campaignJobKey(root, id), attempt: 1 });
}

// Swaps the template opening for the GM's, unless play has already moved on.
async function executeOpening(job) {
    const { root, campaignId: id } = job;
    if (job.abandoned || isCampaignFenced(root, id)) return;
    const fault = jobFaults.get('opening');
    if (fault && fault.remaining > 0) {
        fault.remaining -= 1;
        const err = new Error(fault.message || fault.code);
        err.code = fault.code;
        throw err;
    }
    const { narrator, reason, detail: narratorDetail } = await resolveNarrator(root);
    if (job.abandoned || isCampaignFenced(root, id)) return;
    if (!narrator) {
        job.openingDone = true;
        noteStoryteller(root, id, { step: 'opening', reason, ...(narratorDetail ? { detail: narratorDetail } : {}) });
        publishFresh(root, id);
        return;
    }
    const prepared = await withLock(campaignLockKey(root, id), () => {
        if (job.abandoned || isCampaignFenced(root, id) || !fs.existsSync(campaignDir(root, id))) return null;
        const loaded = loadCampaign(root, id);
        const { state } = loaded;
        if (state.status !== 'active' || state.turns?.length || state.opening?.source !== 'template') return null;
        const world = readWorld(loaded.dir);
        const events = [{ type: 'opening.narrated', turn: state.turn, data: { narration: state.opening.text, source: 'template' } }];
        return { loaded, world, game: gameFor(loaded, world), events };
    });
    if (!prepared) {
        job.openingDone = true;
        return;
    }
    const { loaded, world, game } = prepared;
    const onStep = patch => {
        if (job.abandoned || isCampaignFenced(root, id)) return;
        runner.touch(job.id);
        reportProgress(root, id, { ...patch, kind: 'opening', startedAt: job.startedAt });
        patchOwnedCheckpoint(root, id, job.id, {
            progress: {
                step: patch?.step ?? 'opening',
                phase: patch?.phase ?? 'calling',
                label: patch?.label ?? '',
            },
        });
    };
    const onRouteNotice = notice => {
        if (job.abandoned || isCampaignFenced(root, id)) return;
        runner.touch(job.id);
        reportRouteNotice(root, id, notice);
        const existing = readCheckpoint(root, id);
        if (existing && existing.jobId === job.id) {
            patchCheckpoint(root, id, { routeNotice: notice });
        }
    };
    const onArtifact = (stepKey, artifact) => {
        if (job.abandoned || isCampaignFenced(root, id)) return;
        if (!stepKey || !artifact || artifact.source === 'fallback') return;
        const existing = readCheckpoint(root, id);
        if (!existing || existing.jobId !== job.id) return;
        const acceptedParts = { ...(existing.acceptedParts ?? {}), [stepKey]: artifact };
        patchCheckpoint(root, id, {
            stepKeys: Object.keys(acceptedParts),
            acceptedParts,
        });
    };
    const onStoryEvent = event => {
        if (!event || job.abandoned || isCampaignFenced(root, id)) return;
        runner.touch(job.id);
        publish(root, id, event);
    };
    const durableJob = job.durableJob ?? null;
    const jobContext = await stepContext(root, narrator, {
        signal: job.signal,
        onStep,
        onRouteNotice,
        onArtifact,
        attemptTimeoutMs: job.attemptTimeoutMs,
        deadlineAt: job.deadlineAt,
        checkFence: () => job.abandoned || isCampaignFenced(root, id),
        durableJob,
    });
    const openingRec = reconcileCheckpoint(root, id, loaded.state);
    const {
        baseSeq: openingBaseSeq,
        inputHash: openingInputHash,
        isResumable: openingResumable,
    } = checkpointBase(openingRec, 'opening', loaded.state.seq, baseSeq => checkpointInputHash({
        operation: 'opening',
        baseSeq,
        turn: loaded.state.turn,
        phase: loaded.state.phase,
        storyCalls: narrator.storyCalls ?? DEFAULT_STORY_CALLS,
    }));
    const openingParts = (openingResumable
        && openingRec.checkpoint.acceptedParts
        && typeof openingRec.checkpoint.acceptedParts === 'object')
        ? openingRec.checkpoint.acceptedParts
        : {};
    for (const [stepKey, artifact] of Object.entries(openingParts)) {
        if (!jobContext.artifacts.has(stepKey)) {
            jobContext.artifacts.set(stepKey, artifact);
        }
    }
    if (!job.abandoned && !isCampaignFenced(root, id)) {
        writeCheckpoint(root, id, {
            operation: 'opening',
            baseSeq: openingBaseSeq,
            inputHash: openingInputHash,
            jobId: job.id,
            phase: loaded.state.phase,
            stepKeys: Object.keys(openingParts),
            acceptedParts: openingParts,
            progress: {
                step: 'opening',
                phase: 'starting',
                label: INITIAL_PROGRESS_LABELS.opening,
            },
            routeNotices: jobContext.routeHistory,
            createdAt: openingResumable ? openingRec.checkpoint.createdAt : now(),
        });
    }
    reportProgress(root, id, {
        kind: 'opening',
        step: 'opening',
        phase: 'starting',
        label: INITIAL_PROGRESS_LABELS.opening,
        startedAt: job.startedAt,
    });
    noteOpeningStage(job, 'prepare');
    let committed = false;
    try {
        const openingBatch = await runParallelSteps(jobContext, [
            {
                key: 'opening',
                stepNamespace: `bk:${loaded.campaign.id}:opening`,
                run: async stepCtx => narrateJobEvents({
                    loaded: await narrationInput(root, loaded, world),
                    events: prepared.events,
                    gm: gmVoiceWithWardrobe(root, loaded),
                    binding: narrator.binding,
                    generate: narrator.generate,
                    orchestration: narrator.orchestration,
                    jobContext: stepCtx,
                    at: game.at,
                    game,
                    resolveEvidence: resolveEvidenceFor(root, loaded, world),
                    streamStory: narrator.streamStory !== false,
                    storyCalls: narrator.storyCalls ?? DEFAULT_STORY_CALLS,
                    onStoryEvent,
                    jobId: job.id,
                }),
            },
        ], { scope: 'turn' });
        noteOpeningStage(job, 'provider');
        if ((job.abandoned && !job.timedOut) || isCampaignFenced(root, id)) return;
        const openingStep = openingBatch.byKey.opening;
        const narrated = openingStep?.ok
            ? openingStep.value
            : { events: prepared.events, usage: jobContext.usage };
        const notice = openingStep?.ok
            ? templateNotice(narrated.events)
            : (job.timedOut ? { step: 'opening', reason: 'timeout' } : openingFailureNotice(openingStep?.error));
        noteOpeningStage(job, 'validate');
        // A partly template opening still replaces the stock one; it keeps its notice.
        if (notice && !notice.partial) {
            noteStoryteller(root, id, notice);
            clearProgress(root, id);
            clearOwnedCheckpoint(root, id, job.id);
            job.openingDone = true;
            noteOpeningDecision(root, id, job, {
                reason: OPENING_REASONS.get(notice.reason) ?? 'invalid_narration',
                seqBefore: loaded.state.seq,
            });
            publishFresh(root, id);
            return;
        }
        let liveChoiceEvent = null;
        let choiceFailure = null;
        const liveState = tm.applyPreview(loaded.state, narrated.events, game.at);
        const liveData = offerDataFromState(liveState);
        if (needsLiveChoices(liveState, world, liveData)) {
            const choiceNarrator = (await resolveNarrator(root, 'choices')).narrator;
            if (choiceNarrator) {
                const key = menukey(liveState, liveData);
                try {
                    const callStep = (module, ctx, namespace) => runBkModelStep(jobContext, {
                        module,
                        ctx,
                        binding: choiceNarrator.binding,
                        generate: choiceNarrator.generate,
                        namespace,
                    });
                    const extras = liveExtras(root, loaded, world, liveState);
                    const transformed = await transformOfferData({
                        loaded,
                        world,
                        state: liveState,
                        game,
                        gm: extras.gm,
                        extras,
                        data: liveData,
                        key,
                        callStep,
                    });
                    liveChoiceEvent = { type: 'choices.offered', turn: liveState.turn, data: transformed };
                } catch (error) {
                    const reason = error instanceof LiveChoiceError ? error.reason : openingFailureNotice(error).reason;
                    const detail = error instanceof LiveChoiceError ? error.detail : '';
                    choiceFailure = { step: 'choices', reason, retry: true, key, ...(detail ? { detail } : {}) };
                }
            }
        }
        await withLock(campaignLockKey(root, id), () => {
            clearProgress(root, id);
            job.openingDone = true;
            if (job.abandoned || isCampaignFenced(root, id) || !fs.existsSync(campaignDir(root, id))) return;
            const fresh = loadCampaign(root, id);
            const decision = storyCommitDecision(loaded, fresh);
            if (decision.ok && (fresh.state.turns?.length || fresh.state.opening?.source !== 'template')) {
                decision.ok = false;
                decision.reason = 'superseded';
            }
            if (!decision.ok) {
                clearOwnedCheckpoint(root, id, job.id);
                // A replaced history keeps the stock opening with Retry; play that moved on needs no notice.
                noteStoryteller(root, id, decision.reason === 'stale_input' ? { step: 'opening', reason: 'opening_conflict' } : null);
                noteOpeningDecision(root, id, job, { reason: decision.reason, seqBefore: loaded.state.seq, seqAfter: fresh.state.seq, types: decision.types });
                publish(root, id, { type: 'state', view: viewOf(root, id, fresh, world) });
                return;
            }
            noteStoryteller(root, id, choiceFailure ?? notice ?? fittedNotice(narrated.events));
            const commitList = liveChoiceEvent ? [...narrated.events, liveChoiceEvent] : narrated.events;
            let state = commitEvents(root, id, fresh.state, commitList, { at: game.at, campaign: fresh.campaign });
            committed = true;
            job.openingCommitted = true;
            noteOpeningStage(job, 'commit');
            clearCheckpoint(root, id);
            if (state.status === 'active' && artQueue.flushDeferredAssignmentsSync(root, id) > 0) {
                state = loadCampaign(root, id).state;
            }
            noteOpeningStage(job, 'publish');
            noteOpeningDecision(root, id, job, { reason: 'committed', seqBefore: loaded.state.seq, seqAfter: state.seq, types: decision.types });
            publish(root, id, { type: 'state', view: viewOf(root, id, { ...fresh, state }, world) });
            if (state.status === 'active') scheduleAutoArtCheck(root, id);
        });
    } finally {
        if (!job.abandoned || job.timedOut) clearProgress(root, id);
    }
    if (!committed || job.abandoned || isCampaignFenced(root, id)) return;
    // The card is a separate, optional refinement: it never holds the opening back.
    const cardKey = `${streamKey(root, id)}:pc-card`;
    if (!runner.liveFor(cardKey)) runner.accept({ key: cardKey, kind: 'pc-card', root, id, campaignKey: campaignJobKey(root, id), attempt: 1 });
}

// Refines the code-made player card after the opening is saved, on its own budget.
async function executePlayerCard(job) {
    const { root, campaignId: id } = job;
    if (job.abandoned || isCampaignFenced(root, id)) return;
    const { narrator } = await resolveNarrator(root);
    if (!narrator || job.abandoned || isCampaignFenced(root, id)) return;
    const cardContext = await stepContext(root, narrator, {
        signal: job.signal,
        attemptTimeoutMs: job.attemptTimeoutMs,
        deadlineAt: job.deadlineAt,
        checkFence: () => job.abandoned || isCampaignFenced(root, id),
    });
    await refinePlayerCard(job, narrator, cardContext);
}

// The player card starts as a code-made summary at Begin; with a model, the
// opening job distils a better one. Only the card changes after Begin (D-16).
async function refinePlayerCard(job, narrator, jobContext) {
    const { root, campaignId: id } = job;
    const persona = readPersona(campaignDir(root, id));
    if (!jobContext || !persona || persona.card?.madeBy !== 'code') return;
    const step = await runBkModelStep(jobContext, {
        module: pcCardModule,
        ctx: { persona },
        binding: narrator.binding,
        generate: narrator.generate,
        namespace: `bk-pc-card:${id}`,
    });
    if (step.source === 'fallback' || !step.value?.card) return;
    await withLock(campaignLockKey(root, id), () => {
        if (job.abandoned || !fs.existsSync(campaignDir(root, id))) return;
        const dir = campaignDir(root, id);
        const fresh = readPersona(dir);
        if (!fresh || fresh.card?.madeBy !== 'code') return;
        writePersona(dir, { ...fresh, card: { text: step.value.card, madeBy: 'model', chars: step.value.card.length } });
    });
}

// Sends the current view after a notice changes without a new event.
function publishFresh(root, id) {
    try {
        if (!fs.existsSync(campaignDir(root, id))) return;
        const loaded = loadCampaign(root, id);
        publish(root, id, { type: 'state', view: viewOf(root, id, loaded) });
    } catch {
        // The next state change carries the notice instead.
    }
}

function gmLockKey(root) {
    return `${root}:bk-gms`;
}

// Reads the copied card fields as data and replaces the fallback Voice Sheet.
// Without a model, or when both attempts fail, the fallback sheet stays. With
// a Decision role, J9 sends a sheet that talks rules or overrides back to the
// fallback; string checks alone decide when it cannot answer.
async function executeGmAdapt(job) {
    const { root, gmId } = job;
    const pack = readGmPack(root, gmId);
    if (!pack || pack.status !== 'adapting') return;
    const source = readGmSource(root, gmId);
    const { narrator, reason, detail } = await resolveNarrator(root, 'preparation');
    let result = { voiceSource: 'fallback', voiceReason: source ? reason : null, ...(source && detail ? { voiceDetail: detail } : {}) };
    if (source && narrator) {
        const jobContext = await stepContext(root, narrator, {
            signal: job.signal,
            attemptTimeoutMs: job.attemptTimeoutMs,
            deadlineAt: job.deadlineAt,
        });
        const artifact = await runBkModelStep(jobContext, {
            module: gmVoiceModule,
            ctx: { card: cardEvidence(source.fields ?? {}), fallback: pack.voiceSheet, name: pack.displayName },
            binding: narrator.binding,
            generate: narrator.generate,
            namespace: `bk-gm:${gmId}`,
        });
        const voiceSheet = gmVoiceModule.toDiff(artifact.value).voiceSheet;
        const safety = artifact.source === 'fallback' ? null : await checkVoiceSheet(jobContext.decision, voiceSheet);
        const failed = artifact.source === 'fallback' ? stepFailure(artifact) : null;
        result = safety?.ok && safety.unsafe
            ? { voiceSource: 'fallback', voiceReason: null }
            : { voiceSheet, voiceSource: artifact.source, voiceReason: failed?.reason ?? null, ...(failed?.detail ? { voiceDetail: failed.detail } : {}) };
    }
    await settleGm(root, gmId, result);
}

function settleGm(root, gmId, result) {
    return withLock(gmLockKey(root), () => {
        const pack = readGmPack(root, gmId);
        if (!pack || pack.status !== 'adapting') return;
        const next = { ...pack, ...result, status: 'ready' };
        if (!result.voiceDetail) delete next.voiceDetail;
        writeGmPack(root, next);
    });
}

function draftLockKey(root) {
    return `${root}:bk-drafts`;
}

function draftJobKey(root, draftId) {
    return `${root}:bk-draft:${draftId}`;
}

// Powers compile beside the world, so the two jobs never cancel each other.
function powersJobKey(root, draftId) {
    return `${draftJobKey(root, draftId)}:powers`;
}

function draftWorldInput(draft) {
    // A setup from a campaign build keeps the input its words were compiled over.
    if (draft.build) return draft.build.input;
    const scenario = draft.scenario;
    return worldgenInput({
        genreId: scenario.genre,
        secondaryId: scenario.secondaryGenre ?? null,
        premise: scenario.premise,
        title: scenario.title,
        pitch: scenario.pitch,
        seed: draft.seed,
        intensity: scenario.content?.intensity ?? null,
        cover: scenario.cover ?? null,
        seeds: scenario.seeds ? {
            locations: scenario.seeds.locations ?? [],
            cast: (scenario.seeds.cast ?? []).map(entry => (typeof entry === 'string' ? entry : entry?.name)).filter(Boolean),
        } : null,
    });
}

// Builds the world for a draft in stages; any part the model cannot write
// comes from the genre's stock parts, so a draft always ends with a world.
async function executeWorldgen(job) {
    if (job.abandoned) return;
    const fault = jobFaults.get(job.kind);
    if (fault && fault.remaining > 0) {
        fault.remaining -= 1;
        throw new Error(fault.code);
    }
    const { narrator, reason, detail } = await resolveNarrator(job.root, 'preparation');
    const prose = proseFor(null, readSettings(job.root).values ?? {});
    const result = await runWorldgen(await stepContext(job.root, narrator, {
        signal: job.signal,
        attemptTimeoutMs: job.attemptTimeoutMs,
        deadlineAt: job.deadlineAt,
    }), {
        input: job.input,
        binding: narrator?.binding ?? null,
        generate: narrator?.generate ?? null,
        namespace: `bk-world:${job.draftId}`,
        prose,
        pinned: job.pinned ?? null,
        progress: progress => {
            job.progress = progress;
        },
    });
    await settleWorld(job, job.input, result.world, result.stockUsed, builtNotice(result, reason, detail));
}

// A world the model could not finish: the stock notice for a pack world, the
// honest failure for the player's own world (which has no world to show).
function builtNotice(result, reason, detail) {
    return result.world ? worldNotice(result, reason, detail) : stepFailure(result.failure, reason, detail);
}

// Why stock parts stand in a written world: { reason, detail? }, or null when
// the model wrote every part or no model was asked to.
function worldNotice(result, narratorReason = null, narratorDetail = '') {
    if (!result?.stockUsed?.length) return null;
    if (result.failure) return stepFailure(result.failure);
    if (narratorReason && narratorReason !== 'offline_mode') return stepFailure(null, narratorReason, narratorDetail);
    return null;
}

function settleWorld(job, input, world, stockUsed, notice = null) {
    return withLock(draftLockKey(job.root), () => {
        const draft = readDraft(job.root, job.draftId);
        if (!draft || draftWorldInput(draft).hash !== input.hash) return;
        // A setup Play refreshed since this job began holds other words under the same input.
        if (draft.build && draft.worldJobId !== job.id) return;
        if (!world) {
            const failed = { ...draft, worldReady: false, worldInputHash: null, stockUsed: [], worldFailed: notice ?? { reason: 'model_error' }, updatedAt: now() };
            delete failed.worldNotice;
            writeDraft(job.root, failed);
            job.progress = { stage: 'failed', completed: 0, total: WORLDGEN_TOTAL };
            return;
        }
        writeDraftWorld(job.root, draft.id, world);
        const next = { ...draft, worldReady: true, worldInputHash: input.hash, stockUsed: [...stockUsed], updatedAt: now() };
        delete next.worldFailed;
        if (notice) next.worldNotice = notice;
        else delete next.worldNotice;
        writeDraft(job.root, next);
        job.progress = { stage: 'done', completed: WORLDGEN_TOTAL, total: WORLDGEN_TOTAL };
    });
}

// Game Masters a surprise may pick: the house GMs and every ready custom one.
function surpriseGmIds(root) {
    const custom = listCustomGms(root).filter(pack => pack.status === 'ready').map(pack => pack.id);
    return [...Object.keys(HOUSE_GMS), ...custom];
}

// A fresh draw on the same draft: new ingredients, template words until the
// Architect call settles, and no world until the new premise is written.
function drawnDraft(draft, roll, options, gmIds) {
    const draws = drawSurprise({ seed: draft.seed, draftId: draft.id, roll, options, gmIds });
    const kept = { ...draft };
    delete kept.worldNotice;
    return {
        ...kept,
        scenarioId: null,
        scenario: surpriseScenario(draws, templateSurprise(draws)),
        surprise: { roll, options, draws, ready: false, source: 'template' },
        prebuilt: false,
        worldReady: false,
        worldInputHash: null,
        stockUsed: [],
    };
}

function startSurpriseJob(root, draft) {
    const key = draftJobKey(root, draft.id);
    const live = runner.liveFor(key);
    if (live) live.abandoned = true;
    return runner.accept({
        key,
        kind: 'scenario-surprise',
        root,
        draftId: draft.id,
        roll: draft.surprise.roll,
        draws: draft.surprise.draws,
        options: draft.surprise.options,
        input: null,
        progress: { stage: 'surprise', completed: 0, total: WORLDGEN_TOTAL },
    });
}

// Writes the words for one draw, unless the player has drawn again since.
// Returns the world input for the settled premise, or null when stale.
function settleSurprise(job, words, source, notice = null, draws = null, connection = null) {
    return withLock(draftLockKey(job.root), () => {
        const draft = readDraft(job.root, job.draftId);
        if (!draft?.surprise || draft.surprise.roll !== job.roll) return null;
        const surprise = { ...draft.surprise, ready: true, source, draws: draws ?? draft.surprise.draws };
        delete surprise.failed;
        if (notice) surprise.notice = notice;
        else delete surprise.notice;
        if (connection) surprise.connection = connection;
        else delete surprise.connection;
        const next = writeDraft(job.root, {
            ...draft,
            scenario: surpriseScenario(surprise.draws, words),
            surprise,
            updatedAt: now(),
        });
        return draftWorldInput(next);
    });
}

// A directed surprise that could not be written: the draft keeps its brief and
// says why, so the player can retry or ask for an offline adventure instead.
function failSurprise(job, failed) {
    return withLock(draftLockKey(job.root), () => {
        const draft = readDraft(job.root, job.draftId);
        if (!draft?.surprise || draft.surprise.roll !== job.roll) return;
        writeDraft(job.root, { ...draft, surprise: { ...draft.surprise, ready: false, failed }, updatedAt: now() });
        job.progress = { stage: 'failed', completed: 0, total: WORLDGEN_TOTAL };
    });
}

// The reference data a typed brief brings along: the chosen main characters
// and an excerpt of the attached lorebooks.
async function surpriseBrief(job, directories) {
    const options = job.options;
    const brief = { instructions: options.instructions };
    // Style packs join only by name: with none named the world is the player's own.
    if (!options.random && options.genres?.length) brief.genres = options.genres;
    const castId = options.setup?.castSelection?.id;
    if (castId && directories) {
        try {
            const { manifest } = await buildFrozenCast(getCastSelection(job.root, castId), directories, { at: now() });
            brief.leads = manifest.members.filter(member => member.role === 'starter').map(member => ({
                name: member.name,
                about: sanitiseText(member.description ?? '', { max: Infinity, stripInstructions: true }),
            }));
        } catch {
            brief.leads = [];
        }
    }
    const books = options.setup?.lore?.books ?? [];
    if (books.length && directories) {
        // Every entry goes as lore evidence; when the context window is too
        // small the compiler drops the last ones first and says so.
        const { entries } = await loadLorebookEntries(directories, books);
        const lore = entries.map(entry => sanitiseText(entry.content ?? '', { max: Infinity, stripInstructions: true })).filter(Boolean);
        if (lore.length) brief.lore = lore.map((text, index) => ({ text, score: lore.length - index }));
    }
    const persona = options.setup?.persona;
    if (persona?.id && directories?.root) {
        try {
            const { persona: snapshot } = await snapshotPersona(directories, { personaId: persona.id, noteIds: persona.noteIds ?? [], campaignNotes: persona.campaignNotes ?? '' }, now());
            brief.notes = snapshot.notes.map(note => ({ name: note.name, text: note.description })).filter(note => note.text);
            brief.persona = {
                name: snapshot.name,
                pronouns: snapshot.pronouns,
                description: [snapshot.description, snapshot.campaignNotes].filter(Boolean).join('\n'),
                notes: brief.notes,
            };
        } catch {
            brief.notes = [];
        }
    }
    return brief;
}

// The connection a surprise runs on. An id sent by an older tab still leads;
// otherwise the account's saved choice, read once here and never written. A
// saved profile that has since been deleted runs the usual chain and says so.
function surpriseConnection(job) {
    const asked = job.options?.profileId;
    if (typeof asked === 'string') return { profileId: asked, connection: null };
    const saved = normaliseSurpriseProfile(readSettings(job.root).values?.surpriseProfile);
    if (saved?.kind !== 'profile') return { profileId: null, connection: null };
    const directories = accountDirectories.get(job.root);
    if (directories && !savedProfiles(accountSettings(directories)).some(profile => profile.id === saved.profileId)) {
        return { profileId: null, connection: 'missing' };
    }
    return { profileId: saved.profileId, connection: null };
}

// One Architect call names the surprise; the world is then written in the
// same job, so the sealed premise never has to wait on a second request.
async function executeSurprise(job) {
    if (job.abandoned) return;
    const fault = jobFaults.get(job.kind);
    if (fault && fault.remaining > 0) {
        fault.remaining -= 1;
        throw new Error(fault.code);
    }
    const directed = Boolean(job.options?.instructions);
    if (directed && job.options.stock) {
        // The player asked for the built-in sample: no model call at all.
        const input = await settleSurprise(job, templateSurprise(job.draws), 'template');
        if (!input || job.abandoned) return;
        job.input = input;
        await settleWorld(job, input, stockWorld(input), ['all']);
        return;
    }
    const { profileId, connection } = surpriseConnection(job);
    const { narrator, reason, detail } = await resolveNarrator(job.root, 'preparation', { profileId });
    const prose = proseFor(null, readSettings(job.root).values ?? {});
    const jobContext = await stepContext(job.root, narrator, {
        signal: job.signal,
        attemptTimeoutMs: job.attemptTimeoutMs,
        deadlineAt: job.deadlineAt,
    });
    const brief = directed ? await surpriseBrief(job, narrator?.directories ?? accountDirectories.get(job.root) ?? null) : null;
    const step = await runBkModelStep(jobContext, {
        module: surpriseModule,
        ctx: { draws: job.draws, prose, limits: narrator?.limits ?? null, ...(brief ? { brief } : {}) },
        binding: narrator?.binding ?? null,
        generate: narrator?.generate ?? null,
        namespace: `bk-surprise:${job.draftId}:${job.roll}`,
    });
    if (directed && (step.source === 'fallback' || !step.value)) {
        await failSurprise(job, stepFailure(step, reason, detail));
        return;
    }
    const failed = step.source === 'fallback' && reason !== 'offline_mode' ? stepFailure(step, reason, detail) : null;
    const draws = step.value?.genre ? { ...job.draws, genre: step.value.genre, secondaryGenre: null } : null;
    const input = await settleSurprise(job, step.value, step.source === 'fallback' ? 'template' : 'model', failed, draws, connection);
    if (!input || job.abandoned) return;
    job.input = input;
    job.progress = { stage: 'core', completed: 0, total: WORLDGEN_TOTAL };
    const result = await runWorldgen(jobContext, {
        input,
        binding: narrator?.binding ?? null,
        generate: narrator?.generate ?? null,
        namespace: `bk-world:${job.draftId}:${job.roll}`,
        prose,
        progress: progress => {
            job.progress = progress;
        },
    });
    await settleWorld(job, input, result.world, result.stockUsed, builtNotice(result, reason, detail));
}

async function executePowerCompile(job) {
    if (job.abandoned) return;
    const fault = jobFaults.get(job.kind);
    if (fault && fault.remaining > 0) {
        fault.remaining -= 1;
        throw new Error(fault.code);
    }
    const draft = readDraft(job.root, job.draftId);
    if (!draft?.scenario) return;
    const { narrator, reason, detail: narratorDetail } = await resolveNarrator(job.root, 'preparation');
    const attachedBooks = job.lore?.books ?? draft.lore?.books ?? [];
    const directories = accountDirectories.get(job.root) ?? null;
    const loadedLore = attachedBooks.length && directories
        ? (await loadLorebookEntries(directories, attachedBooks)).entries
        : [];
    if (job.abandoned || readDraftPowers(job.root, job.draftId)?.jobId !== job.id) return;
    const loreEntries = [...(draft.lore?.entries ?? []), ...loadedLore];
    const prose = proseFor(null, readSettings(job.root).values ?? {});
    const jobContext = narrator ? await stepContext(job.root, narrator, {
        signal: job.signal,
        attemptTimeoutMs: job.attemptTimeoutMs,
        deadlineAt: job.deadlineAt,
    }) : null;
    const drafted = readDraftPowers(job.root, job.draftId)?.members;
    // The party members' powers are drafted once per setup, beside the player's sheet.
    const members = drafted && typeof drafted === 'object' ? Promise.resolve(drafted) : draftMemberPowers({
        world: draftWorld(job.root, draft),
        scenario: draft.scenario,
        tierId: job.tierId,
        narrator,
        stepContext: jobContext,
        prose,
        seed: `${draft.seed}:${job.compile}`,
    });
    const out = await compilePowerSheet({
        typed: job.typed,
        fit: job.fit,
        persona: job.persona,
        scenario: draft.scenario,
        genreId: draft.scenario.genre,
        tierId: job.tierId,
        seed: `${draft.seed}:${job.compile}`,
        loreEntries,
        narrator,
        narratorReason: reason,
        narratorDetail,
        namespace: `bk-powers:${job.draftId}:${job.compile}`,
        decision: await decisionFor(job.root),
        prose,
        stepContext: jobContext,
    });
    await settlePowers(job, { ...out, members: await members.catch(() => ({})) });
}

async function settlePowers(job, out) {
    if (job.abandoned) return;
    await withLock(draftLockKey(job.root), () => {
        const draft = readDraft(job.root, job.draftId);
        const powers = draft ? readDraftPowers(job.root, job.draftId) : null;
        if (!powers || powers.jobId !== job.id) return;
        const kept = { ...powers };
        delete kept.fits;
        delete kept.reason;
        delete kept.reasonDetail;
        writeDraftPowers(job.root, job.draftId, {
            ...kept,
            status: 'ready',
            jobId: null,
            // A request the model failed does not use up one of the setup's compiles.
            compiles: Math.max(0, powerCompilesUsed(powers) - (powerModelFailed(out.reason) ? 1 : 0)),
            cards: out.result.cards,
            notes: out.result.notes,
            points: out.result.points,
            budget: out.result.budget,
            source: out.source,
            sources: out.sources,
            // J14's 'Fits the setting' marks, only when the decision model answered.
            ...(out.fits ? { fits: [...out.fits] } : {}),
            ...(out.reason ? { reason: out.reason } : {}),
            ...(out.reason && out.detail ? { reasonDetail: out.detail } : {}),
            ...(out.members && Object.keys(out.members).length ? { members: out.members } : {}),
            updatedAt: now(),
        });
    });
}

function crashNotice(error) {
    const detail = failureDetail(error);
    return { reason: 'model_error', ...(detail ? { detail } : {}) };
}

async function handleJobFailure(job, error) {
    // The code-made card stays when its optional refinement fails.
    // A build keeps every part it finished; its ticket names the step that failed.
    if (job.kind === 'pc-card' || job.kind === 'aux' || job.kind === 'build') return;
    // A failed sheet draft leaves the archetype route for Begin and says why.
    if (job.kind === 'sheet-draft') return sheetJobs.fail(job, error);
    if (job.kind === 'chatroom' || job.kind === 'chatroom-reply') return chatroom.fail(job, error);
    if (job.kind === 'opening') {
        // The opening is saved; only the optional card refinement failed.
        if (job.openingCommitted) return;
        job.openingDone = true;
        noteOpeningDecision(job.root, job.campaignId, job, { reason: job.timedOut ? 'provider_timeout' : 'invalid_narration' });
        noteStoryteller(job.root, job.campaignId, openingFailureNotice(error));
        clearOwnedCheckpoint(job.root, job.campaignId, job.id);
        publishFresh(job.root, job.campaignId);
        return;
    }
    if (job.kind === 'gm-adapt') {
        const detail = failureDetail(error);
        await settleGm(job.root, job.gmId, { voiceSource: 'fallback', voiceReason: 'model_error', ...(detail ? { voiceDetail: detail } : {}) });
        return;
    }
    if (job.kind === 'worldgen') {
        // A crashed pipeline still leaves a playable world: the genre's stock
        // one. The player's own world says what failed instead.
        // A campaign build never stands stock in for its own words either.
        const own = job.input?.genreId === OPEN_TABLE_ID || Boolean(job.pinned);
        await settleWorld(job, job.input, own ? null : stockWorld(job.input), own ? [] : ['all'], crashNotice(error));
        return;
    }
    if (job.kind === 'scenario-surprise') {
        if (job.input?.genreId === OPEN_TABLE_ID) {
            await settleWorld(job, job.input, null, [], crashNotice(error));
            return;
        }
        if (job.options?.instructions && !job.input) {
            await failSurprise(job, crashNotice(error));
            return;
        }
        // Template words and the stock world: the surprise still arrives.
        const input = job.input ?? await settleSurprise(job, templateSurprise(job.draws), 'template', crashNotice(error));
        if (input) await settleWorld(job, input, stockWorld(input), ['all'], crashNotice(error));
        return;
    }
    if (job.kind === 'power-compile') {
        // A failed compile still leaves a legal sheet: the setting's own powers.
        const draft = readDraft(job.root, job.draftId);
        if (!draft?.scenario) return;
        const out = await compilePowerSheet({
            fit: true,
            persona: job.persona,
            scenario: draft.scenario,
            genreId: draft.scenario.genre,
            tierId: job.tierId,
            seed: `${draft.seed}:${job.compile}`,
        });
        const detail = failureDetail(error);
        await settlePowers(job, { ...out, source: 'code', reason: 'model_error', ...(detail ? { detail } : {}) });
        return;
    }
    const { root, campaignId: id } = job;
    await withLock(campaignLockKey(root, id), () => {
        if (!fs.existsSync(campaignDir(root, id))) return;
        const loaded = loadCampaign(root, id);
        const { state } = loaded;
        if (!needsJob(state)) return;
        if (state.status === 'active') {
            const world = readWorld(loaded.dir);
            const game = gameFor(loaded, world);
            const code = typeof error?.message === 'string' && /^[a-z_]{1,40}$/.test(error.message) ? error.message : 'job_failed';
            const events = tm.jobFailed(state, game, job.kind, code).events;
            const next = commitEvents(root, id, state, events, { at: game.at, campaign: loaded.campaign });
            publish(root, id, { type: 'state', view: viewOf(root, id, { ...loaded, state: next }, world) });
            if (next.phase === 'paused-error') return;
            ensureJob(root, id, next);
            return;
        }
        ensureJob(root, id, state);
    });
}

function staleState(error, root, id, loaded) {
    if (error instanceof PlayError && error.code === 'stale_seq') {
        error.state = viewOf(root, id, loaded).state;
    }
    return error;
}

// Runs one direct live-choice model step outside the job runner. Online failures
// are thrown as visible refusals; offline/no narrator never reaches here.
async function liveCallStep(root, id, narrator) {
    const jobContext = await directStepContext(root, narrator, { checkFence: () => isCampaignFenced(root, id) });
    return (module, ctx, namespace) => runBkModelStep(jobContext, {
        module,
        ctx,
        binding: narrator.binding,
        generate: narrator.generate,
        namespace,
        allowRetry: true,
    });
}

// Upgrades an awaiting-choice menu to live LLM choices outside the campaign
// lock, deduplicated per campaign+menukey so reloads and paging back never
// send duplicate requests.
function liveExtras(root, loaded, world, state = loaded?.state) {
    return {
        persona: personaFor(state, world, readPersona(loaded.dir), loaded.campaign?.keepsakes),
        gm: loaded.campaign?.frozen?.gm ?? null,
        cast: readCampaignCast(loaded.dir),
        accountSettings: readSettings(root).values,
    };
}

async function upgradeLiveOffer(root, id, loaded, world, { forceRetry = false } = {}) {
    const { state } = loaded;
    if (state?.status !== 'active' || state.phase !== 'awaiting-choice') return loaded;
    if ((!forceRetry && !state.adventure?.talk && isInitialTemplateOpening(state)) || isOpeningPending(root, id, state) || runner.liveFor(streamKey(root, id)) || talkWriting(root, id, state)) return loaded;
    const data = offerDataFromState(state);
    if (!needsLiveChoices(state, world, data)) return loaded;
    const key = menukey(state, data);
    if (isCurrentLiveOffer(state, id, key)) return loaded;
    const sKey = streamKey(root, id);
    if (isExplicitOffline(root)) {
        failedLiveChoices.delete(sKey);
        if (storytellerNotices.get(sKey)?.step === 'choices') noteStoryteller(root, id, null);
        return loaded;
    }
    const existingNotice = storytellerNotices.get(sKey);
    if (!forceRetry && existingNotice?.reason === 'skipped') return loaded;
    if (!forceRetry && ((existingNotice?.step === 'choices' && existingNotice?.retry && existingNotice?.key === key) || failedLiveChoices.get(sKey)?.key === key)) {
        return loaded;
    }
    const dedupeKey = `${sKey}:${key}`;
    if (liveOfferUpgrades.has(dedupeKey)) {
        await liveOfferUpgrades.get(dedupeKey);
        return withLock(campaignLockKey(root, id), () => openLive(root, id));
    }
    const work = (async () => {
        const { narrator } = await resolveNarrator(root, 'choices');
        if (!narrator) return loaded;
        const game = gameFor(loaded, world, now(), root);
        try {
            const extras = liveExtras(root, loaded, world, state);
            const callStep = await liveCallStep(root, id, narrator);
            const transformed = await transformOfferData({
                loaded,
                world,
                state,
                game,
                gm: extras.gm,
                extras,
                data,
                key,
                callStep,
            });
            return await withLock(campaignLockKey(root, id), () => {
                if (isCampaignFenced(root, id) || !fs.existsSync(campaignDir(root, id))) return loaded;
                const fresh = openLive(root, id, { write: true });
                if (fresh.state?.status !== 'active' || fresh.state.phase !== 'awaiting-choice') return fresh;
                const freshData = offerDataFromState(fresh.state);
                if (!needsLiveChoices(fresh.state, world, freshData) || menukey(fresh.state, freshData) !== key || isCurrentLiveOffer(fresh.state, id, key)) return fresh;
                const event = { type: 'choices.offered', turn: fresh.state.turn, data: transformed };
                const next = commitEvents(root, id, fresh.state, [event], { at: game.at, campaign: fresh.campaign });
                failedLiveChoices.delete(sKey);
                if (storytellerNotices.get(sKey)?.step === 'choices') noteStoryteller(root, id, null);
                const updated = { ...fresh, state: next };
                publish(root, id, { type: 'state', view: viewOf(root, id, updated, world) });
                return updated;
            });
        } catch (error) {
            if (error instanceof LiveChoiceError) {
                return await withLock(campaignLockKey(root, id), () => {
                    if (isCampaignFenced(root, id) || !fs.existsSync(campaignDir(root, id))) return loaded;
                    const fresh = openLive(root, id);
                    const freshData = offerDataFromState(fresh.state);
                    const stillSame = fresh.state?.status === 'active'
                        && fresh.state.phase === 'awaiting-choice'
                        && needsLiveChoices(fresh.state, world, freshData)
                        && menukey(fresh.state, freshData) === key
                        && !isCurrentLiveOffer(fresh.state, id, key);
                    if (stillSame) {
                        failedLiveChoices.set(sKey, {
                            key,
                            reason: error.reason,
                            ...(error.detail ? { detail: error.detail } : {}),
                        });
                        const prior = storytellerNotices.get(sKey);
                        const side = sideNotices.get(sKey);
                        const keepSide = !forceRetry && side && (side.step === 'lead' || side.step === 'talk');
                        if (!keepSide && (forceRetry || !prior || prior.step === 'choices')) {
                            noteStoryteller(root, id, {
                                step: 'choices',
                                reason: error.reason,
                                retry: true,
                                key,
                                ...(error.detail ? { detail: error.detail } : {}),
                            });
                        }
                        publish(root, id, { type: 'state', view: viewOf(root, id, fresh, world) });
                    }
                    return fresh;
                });
            }
            throw error;
        }
    })().finally(() => liveOfferUpgrades.delete(dedupeKey));
    liveOfferUpgrades.set(dedupeKey, work);
    return work;
}

// Runs one play command under the campaign lock: check, commit, then accept the job.
// Live choice generation for synchronous transitions (such as entering Talk or
// leaving Talk) runs immediately after releasing the lock so LLM latency never
// stalls campaign locks and online choice errors recover cleanly with Retry.
async function play(accountRoot, id, command, body, options = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const step = await withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id, { write: true });
        if (loaded.state?.parked === true) {
            throw new StoreError(409, 'campaign_parked', 'That adventure is waiting in the Hall. Resume it before taking a turn.');
        }
        const world = readWorld(loaded.dir);
        const game = gameFor(loaded, world, now(), root);
        if (loaded.state.adventure && (body?.choiceId || body?.verb || loaded.state.mode === 'dialogue')) {
            game.cast = readCampaignCast(loaded.dir);
            game.gm = loaded.campaign.frozen.gm;
        }
        let result;
        try {
            result = command(loaded.state, game, body, loaded, root);
        } catch (error) {
            throw staleState(error, root, id, loaded);
        }
        let state = loaded.state;
        if (result.events?.length) {
            state = commitEvents(root, id, state, result.events, { at: game.at, campaign: loaded.campaign });
            recordFamilyDraws(root, familyIdFor(loaded.campaign), id, result.events);
        }
        const jobId = ensureJob(root, id, state) ?? runner.liveFor(streamKey(root, id))?.id ?? null;
        const deferTalk = typeof options.deferTalk === 'function'
            ? Boolean(options.deferTalk(result, state))
            : Boolean(options.deferTalk);
        const offered = result.events?.some(event => event.type === 'choices.offered') ?? false;
        const offerData = offered ? offerDataFromState(state) : null;
        const shouldUpgrade = offered
            && !jobId
            && !deferTalk
            && state.status === 'active'
            && state.phase === 'awaiting-choice'
            && needsLiveChoices(state, world, offerData)
            && !isCurrentLiveOffer(state, id, menukey(state, offerData));
        const nextLoaded = { ...loaded, state };
        const view = viewOf(root, id, nextLoaded, world);
        if (result.events?.length && !shouldUpgrade) publish(root, id, { type: 'state', view });
        prefetchTactics(root, id, state, game.tierId);
        return { result, loaded: nextLoaded, world, view, jobId, shouldUpgrade };
    });

    if (!step.shouldUpgrade) {
        return { result: step.result, view: step.view, jobId: step.jobId };
    }

    let finalLoaded = step.loaded;
    try {
        finalLoaded = await upgradeLiveOffer(root, id, step.loaded, step.world);
    } catch (error) {
        if (!(error instanceof LiveChoiceError)) throw error;
        finalLoaded = openLive(root, id, { write: false });
    }
    const finalView = viewOf(root, id, finalLoaded, step.world);
    publish(root, id, { type: 'state', view: finalView });
    return { result: step.result, view: finalView, jobId: step.jobId };
}

/**
 * J15 while the player thinks: once a battle round is waiting, the decision
 * model is asked about each member's top three moves for that round. The
 * answer waits here, capped at its 2 s limit, and counts only for that round.
 */
function prefetchTactics(root, id, state, tierId) {
    const key = streamKey(root, id);
    if (isCampaignFenced(root, id)) {
        tacticJobs.delete(key);
        return;
    }
    const battle = state.mode === 'battle' && state.status === 'active' ? state.battle : null;
    if (!battle || battle.result) {
        tacticJobs.delete(key);
        return;
    }
    const current = tacticJobs.get(key);
    if (current && current.encounterId === battle.encounterId && current.round === battle.round) return;
    const snapshot = clone(battle);
    const controller = new AbortController();
    const entry = { encounterId: battle.encounterId, round: battle.round, controller, promise: null };
    entry.promise = decisionFor(root)
        .then(decision => (decision && !controller.signal.aborted ? askTactics(decision, snapshot, { tierId, signal: controller.signal }) : null))
        .catch(() => null);
    runner.registerAbortable(campaignJobKey(root, id), controller, entry.promise);
    tacticJobs.set(key, entry);
}

async function waitForTactics(root, id) {
    const entry = tacticJobs.get(streamKey(root, id));
    return entry ? entry.promise : null;
}

// The spoken line's choice text, scene title and full Persona for J13, read without a lock.
function speechContext(root, id, choiceId) {
    try {
        const loaded = loadCampaign(root, id);
        const state = loaded.state;
        const world = readWorld(loaded.dir);
        const choice = (state.choices?.offered ?? []).find(entry => entry.id === choiceId)
            ?? (state.choices?.encounter?.id === choiceId ? state.choices.encounter : null);
        return {
            choiceText: choice?.text ?? '',
            sceneTitle: state.scene?.title ?? '',
            campaign: loaded.campaign,
            persona: personaFor(state, world, readPersona(loaded.dir), loaded.campaign?.keepsakes),
        };
    } catch {
        return null;
    }
}

function guardedLine(say) {
    try {
        return checkSay(say).spoken;
    } catch {
        // The command refuses a bad line itself, under the lock.
        return null;
    }
}

export async function getCampaign(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const snap = await withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id);
        return { loaded, world: readWorld(loaded.dir) };
    });
    await upgradeLiveOffer(root, id, snap.loaded, snap.world);
    return withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id);
        ensureJob(root, id, loaded.state);
        prefetchTactics(root, id, loaded.state, loaded.campaign.frozen?.tier);
        return viewOf(root, id, loaded);
    });
}

/**
 * Locks a choice. With a Decision role, two answers are gathered first, outside
 * the lock: J13 for the spoken line (the say-check answer when cached, else a
 * 2.5 s call) and the J15 tactics prefetched for this battle round. Neither can
 * refuse the choice, and neither reaches a roll, a target or an effect: J13
 * only labels the line, and J15 only reorders the code's own top three moves.
 */
// The campaign as the free action will see it, or null when it can no longer
// take one (gone, moved on, already locked in): the locked commit then answers.
function freeActionSnapshot(root, id, body) {
    let loaded;
    try {
        loaded = loadCampaign(root, id);
    } catch (error) {
        if (error instanceof StoreError || error?.code === 'ENOENT') return null;
        throw error;
    }
    const { state } = loaded;
    if (state.status !== 'active' || state.phase !== 'awaiting-choice' || body?.seq !== state.seq) return null;
    if (state.current && state.current.turn === state.turn && state.current.choiceId) return null;
    const world = readWorld(loaded.dir);
    return {
        campaign: loaded.campaign,
        world,
        persona: personaFor(state, world, readPersona(loaded.dir), loaded.campaign?.keepsakes),
        state,
    };
}

async function adjudicateFreeActionForChoose(root, id, body, decision, concurrency) {
    const rawText = String(body?.freeAction ?? '').trim();
    if (!rawText) return { adjudication: null, voiceSheet: null };
    const snap = freeActionSnapshot(root, id, body);
    if (!snap) return { adjudication: null, voiceSheet: null };
    const { campaign, world, persona, state } = snap;
    // In a hearing the rules match typed words to a statement, and nothing else can come of them.
    if (state.kamige?.testimony) return { adjudication: null, voiceSheet: null };
    const voiceSheet = gmVoiceFor(campaign).voiceSheet;
    const battle = state.mode === 'battle' && state.battle && !state.battle.result ? state.battle : null;
    const deterministicGuard = guardFreeActionDeterministic(rawText, { state, world, battle });

    // Tier 1 blatant catches skip model latency and route straight to call-out.
    if (deterministicGuard.verdict === 'blatant') {
        return {
            voiceSheet,
            adjudication: combineGuardAndAdjudication({
                rawText,
                deterministicGuard,
                state,
                world,
                battle,
            }),
        };
    }

    const scene = freeActionScene(state, world);
    const names = list => list.map(entry => entry.name);
    const runJ13 = () => (decision
        ? guardFreeAction(decision, {
            freeAction: rawText,
            sceneTitle: state.scene?.title ?? '',
            mode: battle ? `battle (${battle.frame})` : 'exploration',
            inventory: names(scene.items),
            powers: names(scene.powers),
            npcs: names(scene.npcs),
            foes: names(scene.foes),
            persona,
            limit: 'choose',
        })
        : Promise.resolve(null));

    let failure = null;
    const houseRuling = () => adjudicateFreeActionDeterministic(rawText, { state, world, battle });
    const runLlmAdjudicate = async () => {
        if (isCampaignFenced(root, id)) return houseRuling();
        const { narrator } = await resolveNarrator(root, 'adjudicator');
        if (!narrator || isCampaignFenced(root, id)) return houseRuling();
        const controller = new AbortController();
        const unregister = runner.registerAbortable(campaignJobKey(root, id), controller);
        try {
            const jobContext = await directStepContext(root, narrator, {
                signal: controller.signal,
                checkFence: () => isCampaignFenced(root, id),
            });
            const step = await runBkModelStep(jobContext, {
                module: freeActionAdjudicateModule,
                ctx: {
                    campaign,
                    world,
                    persona,
                    state,
                    rawText,
                    guardVerdict: deterministicGuard,
                    sheetText: sheetSummary(state),
                    history: { scene: state.scene?.summary ?? state.scene?.title ?? '' },
                    limits: narrator.limits ?? null,
                },
                binding: narrator.binding,
                generate: narrator.generate,
                namespace: `bk-free-action:${id}:${state.seq}`,
            });
            if (step.source === 'fallback') failure = stepFailure(step);
            return step.value ?? houseRuling();
        } catch (error) {
            const detail = failureDetail(error);
            if (!controller.signal.aborted && !isCampaignFenced(root, id)) failure = { reason: 'model_error', ...(detail ? { detail } : {}) };
            return houseRuling();
        } finally {
            controller.abort();
            unregister();
        }
    };

    let j13Verdict = null;
    let llmDraft = null;
    if (concurrency === 'single-slot') {
        j13Verdict = await runJ13();
        llmDraft = await runLlmAdjudicate();
    } else {
        [j13Verdict, llmDraft] = await Promise.all([runJ13(), runLlmAdjudicate()]);
    }

    return {
        voiceSheet,
        failure,
        adjudication: combineGuardAndAdjudication({
            rawText,
            deterministicGuard,
            j13Verdict,
            llmDraft,
            state,
            world,
            battle,
        }),
    };
}

// ------------------------------------------------------------ conversations

// Written replies drafted after their exchange is on the record, one per
// campaign (the newest exchange's), keyed by the campaign stream; every
// draft still running, stale ones included, is in talkReplyWork.
const talkReplies = new Map();
const talkReplyWork = new Set();
const partyReplies = new Map();
const PARTY_CHAT_EVENTS = ['party-chat.sent', 'party-chat.updated'];

const partyReplyKey = (root, id, entry) => `${streamKey(root, id)}:${entry.visit}:${entry.person}:${entry.number}`;
const partyReplyIsLive = (root, id, entry) => partyReplies.get(partyReplyKey(root, id, entry)) === entry.attempt;

/** True while a late written reply still belongs where it would land: the same exchange of the talk, or the talk it just ended. */
function replyLands(state, job) {
    if (!job || job.abandoned || state?.status !== 'active' || state.turn !== job.turn) return false;
    const talk = state.adventure?.talk;
    const last = state.adventure?.lastTalk;
    const open = Boolean(talk) && talk.npc === job.npc && talk.exchange === job.exchange;
    const ended = !talk && last?.npc === job.npc && last.exchanges === job.exchange && state.phase === 'narrating';
    return (open || ended) && (talk ?? last).log?.at(-1)?.topic === job.topic;
}

function talkWriting(root, id, state) {
    return replyLands(state, talkReplies.get(streamKey(root, id)));
}

/**
 * A request sent before a late reply landed still names the same exchange:
 * when only written replies came after its seq, it is read at the current one.
 */
function talkSeq(loaded, body) {
    const seq = loaded.state.seq;
    if (!Number.isInteger(body?.seq) || body.seq >= seq || loaded.state.mode !== 'dialogue') return body;
    const allowed = body?.choiceId ? ['dialogue.replied'] : ['dialogue.replied', 'choices.offered'];
    const since = describeChangesSince(eventsPath(loaded.dir), loaded.campaign.id, { fromSeq: body.seq, toSeq: seq, allowed });
    return since.compatible && since.types.length ? { ...body, seq } : body;
}

// The campaign as a conversation line will see it, or null when it is not
// talking (or has moved on): the locked command then answers.
function talkSnapshot(root, id, body) {
    let loaded;
    try {
        loaded = loadCampaign(root, id);
    } catch (error) {
        if (error instanceof StoreError || error?.code === 'ENOENT') return null;
        throw error;
    }
    const { state } = loaded;
    if (state.status !== 'active' || state.mode !== 'dialogue' || !state.adventure?.talk) return null;
    if (state.phase !== 'awaiting-choice' || talkSeq(loaded, body).seq !== state.seq) return null;
    const world = readWorld(loaded.dir);
    return { loaded, state, world, game: gameFor(loaded, world, now(), root) };
}

// Model work for a conversation runs outside the lock, cancelled with the campaign.
async function talkModelStep(root, id, role, run, { attemptTimeoutMs = null, deadlineAt = null, throwOnFailure = false } = {}) {
    if (isCampaignFenced(root, id)) return null;
    const { narrator } = await resolveNarrator(root, role);
    if (!narrator || isCampaignFenced(root, id)) return null;
    const controller = new AbortController();
    const unregister = runner.registerAbortable(campaignJobKey(root, id), controller);
    try {
        const jobContext = attemptTimeoutMs
            ? await stepContext(root, narrator, { signal: controller.signal, checkFence: () => isCampaignFenced(root, id), attemptTimeoutMs, deadlineAt })
            : await directStepContext(root, narrator, { signal: controller.signal, checkFence: () => isCampaignFenced(root, id) });
        return await run(jobContext, narrator);
    } catch (error) {
        if (throwOnFailure) throw error;
        return null;
    } finally {
        controller.abort();
        unregister();
    }
}

/** Read only public story context and the one frozen speaker; keep hidden terms for validation alone. */
function partyReplyContext(root, loaded, world, target, entry) {
    const { state, campaign } = loaded;
    const { card, member } = target.person;
    const persona = personaFor(state, world, readPersona(loaded.dir), campaign.keepsakes);
    const known = new Set([...knownPeople(state, world).map(person => person.id), ...(target.scene.present ?? []), card.id]);
    const facts = new Set(state.revealedFacts);
    const hidden = [
        ...talkSecrets(state),
        ...(world.sealed.cast ?? []).filter(person => !known.has(person.id)).map(person => person.name),
        ...(world.sealed.facts ?? []).filter(fact => !facts.has(fact.id)).map(fact => fact.text),
    ];
    const alreadySaid = entry.player.toLowerCase();
    const bond = bondBrief(state, world, card.id);
    const disposition = state.npcs?.[card.id]?.disposition ?? memberDisposition(member);
    return {
        card,
        persona,
        player: entry.player,
        place: [target.scene.title, target.scene.place].filter(Boolean).join(', '),
        relationship: bond?.label || DISPOSITIONS[disposition - DISPOSITION_MIN],
        ...(bond?.label ? { bond: { ...bond, moved: [], meters: state.kamige.meters.map(meter => meter.name) } } : {}),
        writeForPlayer: Boolean(entry.prompt && personaModeOf(state.table) !== 'off'),
        storyLanguage: proseFor(state, readSettings(root).values).storyLanguage,
        history: target.exchanges.filter(line => line.number < entry.number).slice(-2),
        secrets: hidden.filter(text => typeof text === 'string' && !alreadySaid.includes(text.toLowerCase())),
    };
}

function landPartyReply(root, id, job, outcome) {
    const { entry, key } = job;
    return withLock(campaignLockKey(root, id), () => {
        if (!partyReplyIsLive(root, id, entry)) return;
        partyReplies.delete(key);
        if (isCampaignFenced(root, id)) return;
        let loaded;
        try {
            loaded = openLive(root, id, { write: true });
        } catch {
            return;
        }
        const { state, campaign } = loaded;
        const saved = partyChatLog(state).find(line => line.requestId === entry.requestId);
        if (!saved || saved.telling !== id || saved.attempt !== entry.attempt || saved.status !== 'pending') return;
        const world = readWorld(loaded.dir);
        const cast = readCampaignCast(loaded.dir);
        const game = { world, cast };
        const changes = describeChangesSince(eventsPath(loaded.dir), id, { fromSeq: entry.seq, toSeq: state.seq, allowed: PARTY_CHAT_EVENTS });
        let available = changes.compatible && state.turn === entry.turn;
        if (available) {
            try {
                partyChatTarget(state, game, entry);
            } catch (error) {
                if (!(error instanceof PlayError)) throw error;
                available = false;
            }
        }
        const next = available
            ? commitEvents(root, id, state, [partyChatUpdate(state, entry, outcome)], { at: now(), campaign })
            : state;
        publish(root, id, { type: 'state', view: viewOf(root, id, { ...loaded, state: next }, world, cast) });
    });
}

function writePartyReply(root, id, job) {
    const { entry, ctx } = job;
    const failed = { status: 'failed', reason: 'model_error' };
    // No automatic repair. A routed backup or an explicit retry is a separate attempt.
    const work = talkModelStep(root, id, 'story', async (jobContext, narrator) => {
        const step = await runBkModelStep(jobContext, {
            module: partyReplyModule,
            ctx: { ...ctx, limits: narrator.limits },
            binding: narrator.binding,
            generate: narrator.generate,
            namespace: `bk-party:${id}:${entry.seq}`,
            allowRetry: false,
        });
        if (step.source === 'model') {
            const { text, expression, playerLine } = step.value;
            return { status: 'written', reply: text, expression, spoken: playerLine ?? null, reason: null };
        }
        const reason = fallbackReason(step.errors);
        return { status: ['context_too_small', 'no_connection'].includes(reason) ? 'quick' : 'failed', reason };
    }, { attemptTimeoutMs: DIALOGUE_REPLY_TIMEOUT_MS, deadlineAt: Date.now() + DIALOGUE_REPLY_TIMEOUT_MS, throwOnFailure: true })
        .then(outcome => landPartyReply(root, id, job, outcome ?? { status: 'quick', reason: 'no_connection' }),
            () => landPartyReply(root, id, job, failed))
        .catch(() => undefined)
        .finally(() => talkReplyWork.delete(work));
    talkReplyWork.add(work);
}

/** Side conversation writes deliberately bypass every turn, ordinary Talk, and family hook. */
async function changePartyChat(accountRoot, id, input, action) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id, { write: true });
        const { campaign, state } = loaded;
        const world = readWorld(loaded.dir);
        const cast = readCampaignCast(loaded.dir);
        const game = { campaignId: id, world, cast };
        const result = (next, entry, duplicate = false) => {
            const view = viewOf(root, id, { ...loaded, state: next }, world, cast);
            if (!duplicate) publish(root, id, { type: 'state', view });
            const exchange = view.state.kamige.myParty.log.find(line =>
                line.visit === entry.visit && line.person === entry.person && line.number === entry.number);
            return { status: 200, body: { state: view.state, exchange, duplicate } };
        };
        try {
            const quick = normaliseStorySettings(state.table?.story).dialogueReplies === 'quick';
            let entry, target, change;
            if (action === 'send') {
                const prepared = preparePartyChat(state, game, input);
                if (prepared.duplicate) return result(state, prepared.duplicate, true);
                entry = { ...prepared.entry, status: quick ? 'quick' : 'pending', attempt: 1 };
                target = prepared;
                change = partyChatEvent(state, entry, { status: entry.status, reason: quick ? 'quick' : null });
            } else {
                const saved = partyChatLog(state).find(line => line.telling === id
                    && line.visit === input.visit && line.person === input.person && line.number === input.number);
                if (saved?.decisionId === input.requestId && saved.decisionAction === action) return result(state, saved, true);
                if (state.seq !== input.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
                target = partyChatTarget(state, game, input);
                if (!saved || saved.turn !== state.turn || saved !== target.exchanges.at(-1)
                    || !['failed', 'pending'].includes(saved.status) || partyReplyIsLive(root, id, saved)) {
                    throw new PlayError(409, 'party_chat_answered', 'There is no unanswered reply to change.');
                }
                const patch = {
                    seq: input.seq,
                    attempt: saved.attempt + 1,
                    decisionId: input.requestId,
                    decisionAction: action,
                    reason: action === 'retry' && quick ? 'quick' : null,
                    status: action === 'keep' ? 'kept' : quick ? 'quick' : 'pending',
                };
                entry = { ...saved, ...patch };
                change = partyChatUpdate(state, entry, patch);
            }
            const job = entry.status === 'pending'
                ? { entry, key: partyReplyKey(root, id, entry), ctx: partyReplyContext(root, loaded, world, target, entry) }
                : null;
            const next = commitEvents(root, id, state, [change], { at: now(), campaign });
            if (job) {
                partyReplies.set(job.key, entry.attempt);
                writePartyReply(root, id, job);
            }
            return result(next, entry);
        } catch (error) {
            if (error instanceof PlayError && error.status === 409) error.state = viewOf(root, id, loaded, world, cast).state;
            throw error;
        }
    });
}

export const sendPartyChat = (accountRoot, id, input) => changePartyChat(accountRoot, id, input, 'send');
export const decidePartyChat = (accountRoot, id, input) => changePartyChat(accountRoot, id, input, input.action);

/**
 * A typed line inside a conversation: the Adjudicator may name one of the
 * line ids available; with no model (or no match) the code's keyword match
 * on the lines' keys decides under the lock.
 */
async function talkAdjudication(root, id, snap, rawText) {
    const topics = typedTopics(snap.state, snap.world).map(topic => ({ id: topic.id, label: topic.label }));
    return talkModelStep(root, id, 'adjudicator', async (jobContext, narrator) => {
        const step = await runBkModelStep(jobContext, {
            module: freeActionAdjudicateModule,
            ctx: {
                campaign: snap.loaded.campaign,
                world: snap.world,
                persona: personaFor(snap.state, snap.world, readPersona(snap.loaded.dir), snap.loaded.campaign?.keepsakes),
                state: snap.state,
                rawText,
                topics,
                sheetText: sheetSummary(snap.state),
                history: { scene: snap.state.scene?.summary ?? snap.state.scene?.title ?? '' },
                limits: narrator.limits ?? null,
            },
            binding: narrator.binding,
            generate: narrator.generate,
            namespace: `bk-talk-typed:${id}:${snap.state.seq}`,
        });
        return { topic: step.value?.topic ?? null };
    });
}

/** How close a bonded person is to the hero, for the model that writes their words. */
function talkBond(state, world, npc) {
    const bond = bondBrief(state, world, npc);
    return bond?.label ? { bond: { ...bond, meters: state.kamige.meters.map(meter => meter.name) } } : {};
}

/**
 * The written reply job an exchange earns, or null: Quick replies, a
 * repeated request, Leave and lines with no authored reply never ask a model.
 */
function talkReplyJob(state, result, accountSettings = null, options = null) {
    const world = options?.world ?? null;
    const dialogue = result?.dialogue;
    if (result?.duplicate || !dialogue?.replyCtx || dialogue.reply?.source !== 'gist') return null;
    if (normaliseStorySettings(state.table?.story).dialogueReplies === 'quick') return null;
    const after = result.after ?? state;
    const talk = after.adventure?.talk ?? after.adventure?.lastTalk;
    const exchange = after.adventure?.talk ? talk.exchange : talk?.exchanges;
    if (!talk || !Number.isInteger(exchange)) return null;
    // A thing the player named in their own typed line is no secret to them.
    const known = `${dialogue.replyCtx.gist ?? ''}\n${dialogue.kind === 'free' ? dialogue.replyCtx.line : ''}`.toLowerCase();
    const secrets = talkSecrets(after).filter(name => !known.includes(name.toLowerCase()));
    const effectiveProse = proseFor(after, accountSettings);
    const personaMode = personaModeOf(after.table);
    const writeForPlayer = personaMode !== 'off';
    const verbatimSpeech = Boolean(options?.verbatimSpeech);
    const ctx = {
        ...dialogue.replyCtx,
        kind: dialogue.kind,
        writeForPlayer,
        personaMode,
        verbatimSpeech,
        secrets,
        groundedInline: effectiveProse.groundedInline === true,
        groundedInlineText: effectiveProse.groundedInlineText || '',
        storyLanguage: effectiveProse.storyLanguage ?? null,
        ...(characterSheetText(after) ? { characterSheet: characterSheetText(after) } : {}),
        ...talkBond(after, world, talk.npc),
    };
    const job = { npc: talk.npc, turn: after.turn, exchange, topic: dialogue.topic, seq: state.seq, ctx, abandoned: false, promise: null };
    // A line that ended the campaign has nowhere left to land a reply.
    return replyLands(after, job) ? job : null;
}

/**
 * The job that writes how the person in a hearing reacts to a press or to what
 * was shown, or null. The game has already decided the outcome; a story written
 * ahead, Quick replies and a hearing that just closed on the player ask no model.
 */
function hearingReplyJob(state, result, world, accountSettings) {
    const after = result?.after;
    if (result?.duplicate || !after?.kamige || after.kamige.script === 'ahead') return null;
    if (!result.events.some(item => ['testimony.pressed', 'testimony.presented'].includes(item.type))) return null;
    if (normaliseStorySettings(state.table?.story).dialogueReplies === 'quick') return null;
    const reaction = reactionContext(after, world);
    if (!reaction || !reactionLands(after, reaction.key)) return null;
    const prose = proseFor(after, accountSettings);
    const known = reaction.ctx.gist.toLowerCase();
    const ctx = {
        ...reaction.ctx,
        ...talkBond(after, world, reaction.ctx.npc),
        writeForPlayer: false,
        personaMode: personaModeOf(after.table),
        verbatimSpeech: false,
        secrets: talkSecrets(after).filter(name => !known.includes(name.toLowerCase())),
        groundedInline: prose.groundedInline === true,
        groundedInlineText: prose.groundedInlineText || '',
        storyLanguage: prose.storyLanguage ?? null,
    };
    return { npc: reaction.ctx.npc, hearing: reaction.key, seq: state.seq, ctx, abandoned: false, promise: null };
}

/** Starts the reaction once the press or present is on record, when a story model can write it. */
async function startHearingReply(root, id, job) {
    if (!job || !(await resolveNarrator(root, 'story')).narrator) return;
    talkReplies.set(streamKey(root, id), job);
    writeTalkReply(root, id, job);
}

/**
 * Lands a written reply under the lock when its exchange is still the one on
 * the table, then tells open tables. A stale, slow or failed reply leaves the
 * authored gist (which was already committed with the exchange) and surfaces a
 * non-blocking notice when the model could not write it (for example when the
 * context window could not hold the Persona).
 */
async function landTalkReply(root, id, job, outcome) {
    const key = streamKey(root, id);
    let followUp = null;
    await withLock(campaignLockKey(root, id), () => {
        if (job.abandoned || isCampaignFenced(root, id)) {
            if (talkReplies.get(key) === job) talkReplies.delete(key);
            return;
        }
        let loaded;
        try {
            loaded = openLive(root, id, { write: true });
        } catch {
            if (talkReplies.get(key) === job) talkReplies.delete(key);
            return;
        }
        if (!(job.hearing ? reactionLands(loaded.state, job.hearing) : replyLands(loaded.state, job))) {
            if (talkReplies.get(key) === job) talkReplies.delete(key);
            return;
        }
        const world = readWorld(loaded.dir);
        let state = loaded.state;
        const reply = outcome && typeof outcome === 'object' && ('reply' in outcome || 'failure' in outcome) ? outcome.reply : outcome;
        const failure = outcome && typeof outcome === 'object' && 'failure' in outcome ? outcome.failure : null;
        const replyText = typeof reply === 'string' ? reply : reply?.text;
        const replyExpression = typeof reply === 'object' && reply?.expression ? String(reply.expression) : null;
        const replySpoken = typeof reply === 'object' && typeof reply?.playerLine === 'string' && reply.playerLine.trim()
            ? reply.playerLine.trim()
            : null;
        if (typeof replyText === 'string' && replyText) {
            const data = job.hearing ? {
                ...job.hearing,
                text: replyText,
                ...(replyExpression ? { expression: replyExpression } : {}),
            } : {
                topic: job.topic,
                text: replyText,
                source: 'model',
                exchange: job.exchange,
                npc: job.npc,
                ...(replyExpression ? { expression: replyExpression } : {}),
                ...(replySpoken ? { spoken: replySpoken } : {}),
            };
            state = commitEvents(root, id, state, [{ type: job.hearing ? 'testimony.replied' : 'dialogue.replied', turn: state.turn, data }], { at: now(), campaign: loaded.campaign });
            noteSideNotice(root, id, null, 'talk');
            if (replyExpression && state.status === 'active') scheduleAutoArtCheck(root, id);
        } else if (failure && failure.reason !== 'offline_mode') {
            noteSideNotice(root, id, { step: 'talk', ...failure });
        }
        const offerData = offerDataFromState(state);
        const menuKey = menukey(state, offerData);
        const needsFollowUp = !job.hearing
            && state.status === 'active'
            && state.phase === 'awaiting-choice'
            && Boolean(state.adventure?.talk)
            && offerData.source === 'dialogue'
            && needsLiveChoices(state, world, offerData)
            && !isCurrentLiveOffer(state, id, menuKey);
        if (needsFollowUp) {
            followUp = { loaded: { ...loaded, state }, world, offerData, menuKey };
            // Keep talkReplies active until follow-up choices land so the table
            // never flashes raw stock topics before the LLM replies.
            return;
        }
        if (talkReplies.get(key) === job) talkReplies.delete(key);
        publish(root, id, { type: 'state', view: viewOf(root, id, { ...loaded, state }, world) });
    });

    if (!followUp) return;

    let transformed = null;
    let choiceError = null;
    try {
        const { narrator } = await resolveNarrator(root, 'choices');
        if (narrator && !job.abandoned && !isCampaignFenced(root, id)) {
            const game = gameFor(followUp.loaded, followUp.world, now(), root);
            const extras = liveExtras(root, followUp.loaded, followUp.world, followUp.loaded.state);
            const callStep = await liveCallStep(root, id, narrator);
            transformed = await transformOfferData({
                loaded: followUp.loaded,
                world: followUp.world,
                state: followUp.loaded.state,
                game,
                gm: extras.gm,
                extras,
                data: followUp.offerData,
                key: followUp.menuKey,
                callStep,
            });
        }
    } catch (error) {
        choiceError = error instanceof LiveChoiceError
            ? error
            : new LiveChoiceError('model_error', error?.message ?? 'Could not write follow-up choices.');
    }

    try {
        await withLock(campaignLockKey(root, id), () => {
            if (talkReplies.get(key) === job) talkReplies.delete(key);
            if (job.abandoned || isCampaignFenced(root, id) || !fs.existsSync(campaignDir(root, id))) return;
            let fresh;
            try {
                fresh = openLive(root, id, { write: true });
            } catch {
                return;
            }
            const freshData = offerDataFromState(fresh.state);
            const stillSame = fresh.state.status === 'active'
                && fresh.state.phase === 'awaiting-choice'
                && needsLiveChoices(fresh.state, followUp.world, freshData)
                && menukey(fresh.state, freshData) === followUp.menuKey
                && !isCurrentLiveOffer(fresh.state, id, followUp.menuKey);
            let state = fresh.state;
            if (stillSame && transformed) {
                state = commitEvents(root, id, state, [{ type: 'choices.offered', turn: state.turn, data: transformed }], { at: now(), campaign: fresh.campaign });
                failedLiveChoices.delete(key);
                if (storytellerNotices.get(key)?.step === 'choices') noteStoryteller(root, id, null);
            } else if (stillSame && choiceError) {
                failedLiveChoices.set(key, {
                    key: followUp.menuKey,
                    reason: choiceError.reason,
                    ...(choiceError.detail ? { detail: choiceError.detail } : {}),
                });
                const talkNotice = sideNotices.get(key);
                if (talkNotice?.step !== 'talk') {
                    noteStoryteller(root, id, {
                        step: 'choices',
                        reason: choiceError.reason,
                        retry: true,
                        key: followUp.menuKey,
                        ...(choiceError.detail ? { detail: choiceError.detail } : {}),
                    });
                }
            }
            publish(root, id, { type: 'state', view: viewOf(root, id, { ...fresh, state }, followUp.world) });
        });
    } finally {
        if (talkReplies.get(key) === job) talkReplies.delete(key);
    }
}

/**
 * Asks for the written reply after the exchange committed (at most
 * DIALOGUE_REPLY_TIMEOUT_MS), so a line never waits on the model.
 */
function writeTalkReply(root, id, job) {
    job.promise = talkModelStep(root, id, 'story', async (jobContext, narrator) => {
        const step = await runBkModelStep(jobContext, {
            module: dialogueReplyModule,
            ctx: job.ctx,
            binding: narrator.binding,
            generate: narrator.generate,
            namespace: `bk-talk:${id}:${job.seq}`,
            allowRetry: false,
        });
        if (step.source !== 'model') return { reply: null, failure: stepFailure(step) };
        if (typeof step.value === 'string') return { reply: { text: step.value, expression: null }, failure: null };
        if (step.value && typeof step.value === 'object' && typeof step.value.text === 'string') return { reply: step.value, failure: null };
        return { reply: null, failure: stepFailure(step) };
    }, { attemptTimeoutMs: DIALOGUE_REPLY_TIMEOUT_MS, deadlineAt: Date.now() + DIALOGUE_REPLY_TIMEOUT_MS })
        .then(outcome => landTalkReply(root, id, job, outcome))
        .catch(() => landTalkReply(root, id, job, null))
        .catch(() => undefined)
        .finally(() => talkReplyWork.delete(job.promise));
    talkReplyWork.add(job.promise);
    return job.promise;
}

/** What the browser hears about one exchange; the reply context and its key stay here. */
function publicExchange(dialogue, writing = false) {
    if (!dialogue || typeof dialogue !== 'object') return null;
    return {
        npc: String(dialogue.npc ?? ''),
        topic: typeof dialogue.topic === 'string' ? dialogue.topic : null,
        kind: typeof dialogue.kind === 'string' ? dialogue.kind : null,
        ...(Number.isInteger(dialogue.cost) ? { cost: dialogue.cost } : {}),
        outcome: dialogue.outcome ?? null,
        // While a Written reply is on its way the browser shows the person thinking.
        reply: dialogue.reply && !writing ? { text: String(dialogue.reply.text ?? ''), source: ['model', 'script'].includes(dialogue.reply.source) ? dialogue.reply.source : 'gist' } : null,
        ...(writing ? { writing: true } : {}),
        ended: dialogue.ended ?? null,
        ...(dialogue.started ? { started: true, patience: dialogue.patience } : {}),
        ...(dialogue.item ? { item: { result: String(dialogue.item.result ?? ''), line: dialogue.item.line ?? null } } : {}),
        // Typed words that only a press may carry out: what to press, in plain words.
        ...(dialogue.pointed ? { pointed: { ...dialogue.pointed } } : {}),
    };
}

async function chooseInTalk(accountRoot, root, id, body, snap, isFreeAction) {
    const rawFree = isFreeAction ? body.freeAction.trim() : '';
    const rawSay = typeof body.say === 'string' ? body.say.trim() : '';
    const combinedText = rawFree && rawSay ? `${rawFree} "${rawSay}"` : (rawFree || (body.choiceId ? '' : rawSay));
    const adjudication = combinedText ? await talkAdjudication(root, id, snap, combinedText) : null;
    const key = streamKey(root, id);
    // With no storyteller to write it, the authored gist is the reply and nobody is shown thinking.
    const canWrite = normaliseStorySettings(snap.state.table?.story).dialogueReplies !== 'quick'
        && Boolean((await resolveNarrator(root, 'story')).narrator);
    let job = null;
    // The exchange commits with its authored gist and answers at once; a
    // Written reply follows as a dialogue.replied pushed to open tables.
    const accountSettings = readSettings(root).values ?? {};
    const command = (state, game, input, loaded) => {
        const result = tm.choose(state, { ...game, freeActionAdjudication: adjudication }, talkSeq(loaded, input));
        job = canWrite ? talkReplyJob(state, result, accountSettings, { verbatimSpeech: Boolean(rawSay), world: game.world }) : null;
        // The person answers the hero the player made: the whole persona and its notes go along.
        if (job) job.ctx.persona = personaFor(state, null, readPersona(loaded.dir), loaded.campaign?.keepsakes);
        if (job) talkReplies.set(key, job);
        return result;
    };
    let played;
    try {
        played = await play(accountRoot, id, command, body, { deferTalk: () => Boolean(job) });
    } catch (error) {
        if (job && talkReplies.get(key) === job) talkReplies.delete(key);
        throw error;
    }
    const { result, view, jobId } = played;
    if (job) writeTalkReply(root, id, job);
    const dialogue = publicExchange(result.dialogue, Boolean(job));
    return {
        status: 202,
        body: { seq: view.state.seq, ruling: publicRuling(result.ruling, view.state), duplicate: Boolean(result.duplicate), ...(dialogue ? { dialogue } : {}), state: view.state, jobId },
    };
}

export async function choose(accountRoot, id, body) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const isTyped = typeof body.freeAction === 'string' && body.freeAction.trim().length > 0 && body.freeAction.length <= FREE_ACTION_MAX_CHARS;
    const talking = talkSnapshot(root, id, body);
    if (talking) return chooseInTalk(accountRoot, root, id, body, talking, isTyped);
    if (isTyped) {
        let loaded = null;
        try { loaded = loadCampaign(root, id); } catch (error) { if (!(error instanceof StoreError) && error?.code !== 'ENOENT') throw error; }
        const st = loaded?.state;
        if (st && st.status === 'active' && st.phase === 'awaiting-choice' && st.mode !== 'battle'
            && (st.choices?.finale || finaleDue(st, effectiveLengthId(st, loaded.campaign)).forced)) {
            throw new PlayError(409, 'finale_required', 'Choose one of the finale choices to end the story.');
        }
    }
    const decision = await decisionFor(root);
    const concurrency = normaliseConcurrency(readSettings(root).values?.concurrency);
    const isFreeAction = typeof body.freeAction === 'string' && body.freeAction.trim().length > 0 && body.freeAction.length <= FREE_ACTION_MAX_CHARS;
    let speechVerdict = null;
    let tactics = null;
    let speechVoice = null;
    let freeActionAdjudication = null;
    let calloutVoice = null;
    let judgeFailure = null;

    if (isFreeAction) {
        const spoken = guardedLine(body.say);
        const runSpeech = () => {
            if (!decision || !spoken) return Promise.resolve(null);
            const context = speechContext(root, id, body.choiceId);
            speechVoice = context ? gmVoiceFor(context.campaign).voiceSheet : null;
            return context
                ? guardSpeech(decision, { spoken, choiceText: body.freeAction.trim(), sceneTitle: context.sceneTitle, persona: context.persona, limit: 'choose' })
                : Promise.resolve(null);
        };
        if (concurrency === 'single-slot') {
            const adj = await adjudicateFreeActionForChoose(root, id, body, decision, concurrency);
            freeActionAdjudication = adj.adjudication;
            calloutVoice = adj.voiceSheet;
            judgeFailure = adj.failure ?? null;
            speechVerdict = await runSpeech();
            tactics = decision ? await waitForTactics(root, id) : null;
        } else {
            const [adj, speechRes, tacticsRes] = await Promise.all([
                adjudicateFreeActionForChoose(root, id, body, decision, concurrency),
                runSpeech(),
                decision ? waitForTactics(root, id) : Promise.resolve(null),
            ]);
            freeActionAdjudication = adj.adjudication;
            calloutVoice = adj.voiceSheet;
            judgeFailure = adj.failure ?? null;
            speechVerdict = speechRes;
            tactics = tacticsRes;
        }
    } else if (decision) {
        const spoken = guardedLine(body.say);
        const context = spoken ? speechContext(root, id, body.choiceId) : null;
        speechVoice = context ? gmVoiceFor(context.campaign).voiceSheet : null;
        if (concurrency === 'single-slot') {
            speechVerdict = context
                ? await guardSpeech(decision, { spoken, choiceText: context.choiceText, sceneTitle: context.sceneTitle, persona: context.persona, limit: 'choose' })
                : null;
            tactics = await waitForTactics(root, id);
        } else {
            [speechVerdict, tactics] = await Promise.all([
                context ? guardSpeech(decision, { spoken, choiceText: context.choiceText, sceneTitle: context.sceneTitle, persona: context.persona, limit: 'choose' }) : null,
                waitForTactics(root, id),
            ]);
        }
    }
    let reaction = null;
    const command = (state, game, input) => {
        const chosen = tm.choose(state, { ...game, speechVerdict, tactics, freeActionAdjudication }, input);
        reaction = hearingReplyJob(state, chosen, game.world, readSettings(root).values ?? {});
        return chosen;
    };
    const { result, view, jobId } = await play(accountRoot, id, command, body);
    await startHearingReply(root, id, reaction);
    const extra = result.battle ? { battle: result.battle } : {};
    if (!result.duplicate && speechVerdict?.status === 'flagged') {
        extra.speechWarning = { code: 'say_flagged', flags: [...speechVerdict.flags], nudge: speechNudge(speechVoice, speechVerdict.spoken) };
    }
    if (!result.duplicate && result.ruling?.callout) {
        const gmLine = calloutLineFor(calloutVoice, body.freeAction);
        extra.callout = { ...result.ruling.callout, ...(gmLine ? { gmLine } : {}) };
    }
    if (!result.duplicate) {
        // A free action the house rules judged after a failed model call says why on the table.
        if (judgeFailure) noteSideNotice(root, id, { step: 'action', seq: view.state.seq, ...judgeFailure });
        else sideNotices.delete(streamKey(root, id));
        if (judgeFailure) extra.judgement = { source: 'code', ...judgeFailure };
    }
    const dialogue = publicExchange(result.dialogue);
    if (dialogue) extra.dialogue = dialogue;
    return { status: 202, body: { seq: view.state.seq, ruling: publicRuling(result.ruling, view.state), duplicate: Boolean(result.duplicate), ...extra, state: view.state, jobId } };
}

function partyCommand(state, game, body) {
    if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
    if (body.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
    if (state.mode === 'battle' || state.phase !== 'awaiting-advance') {
        throw new PlayError(409, 'wrong_phase', 'The party can only change at an act break.');
    }
    const problem = partyChangeError(state.party, body.active);
    if (problem) throw new PlayError(problem.status, problem.code, problem.message);
    const same = canonicalJson(body.active) === canonicalJson(state.party.active);
    return { events: same ? [] : [{ type: 'party.changed', turn: state.turn, data: { active: [...body.active] } }] };
}

export async function setParty(accountRoot, id, body) {
    const { view } = await play(accountRoot, id, partyCommand, body);
    return { status: 200, body: { seq: view.state.seq, state: view.state } };
}

// One way only: a campaign that has the adventure rules keeps them.
export async function enableAdventure(accountRoot, id, body) {
    const command = (state, game, input, loaded, root) => {
        if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
        if (state.adventure) return { duplicate: true, events: [] };
        if (input.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
        const settled = ['awaiting-choice', 'awaiting-advance'].includes(state.phase) && !state.pending
            && !runner.liveFor(streamKey(root, id)) && !isOpeningPending(root, id, state);
        if (!settled) throw new PlayError(409, 'not_settled', 'Wait for the table to settle, then turn the adventure rules on.');
        const enabled = [{ type: 'adventure.enabled', turn: state.turn, data: { ...adventureTerms(), source: 'opt-in', requestId: input.requestId } }];
        // Leads are planted for this act and the acts still ahead.
        return { events: [...enabled, ...puzzleAuthorEvents(tm.applyPreview(state, enabled, game.at), game)] };
    };
    const { result, view } = await play(accountRoot, id, command, body);
    return { status: 200, body: { seq: view.state.seq, enabled: true, duplicate: Boolean(result.duplicate), state: view.state } };
}

/**
 * The events of an item use or a hint between turns, then what they settle:
 * an ending or a completed act closes at once, as a turn would close it;
 * otherwise the offered cards are sealed again when their odds moved.
 */
function settledItemEvents(state, game, events) {
    const after = tm.applyPreview(state, events, game.at);
    const tail = settleEvents(after, game);
    if (tail.length) return [...events, ...tail];
    const resealed = resealOffered(after, game);
    return resealed ? [...events, resealed] : events;
}

// A quick item action between turns: free of a turn, rolls nothing, and
// seals the offered cards again when their odds moved.
export async function useItem(accountRoot, id, body) {
    const command = (state, game, input, loaded, root) => {
        if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
        if (!state.adventure) throw new PlayError(409, 'adventure_off', 'This campaign plays without the adventure rules.');
        if ((state.adventure.requests || []).includes(input.requestId)) return { duplicate: true, events: [] };
        if (talkSeq(loaded, input).seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
        if (runner.liveFor(streamKey(root, id)) || isOpeningPending(root, id, state)) {
            throw new PlayError(409, 'not_settled', 'Wait for the table to settle first.');
        }
        const acted = actOnItem(state, game, input);
        return { events: settledItemEvents(state, game, acted.events), outcome: acted.outcome };
    };
    const { result, view } = await play(accountRoot, id, command, body);
    return {
        status: 200,
        body: { seq: view.state.seq, result: publicOutcome(result.outcome, view.state), duplicate: Boolean(result.duplicate), state: view.state },
    };
}

// An older campaign's one-way upgrade (plan 8.9 and 9.9): traits, perks and
// weaknesses, or levelling. Refused with a plain reason where it is not safe.
export async function optIn(accountRoot, id, body) {
    const command = (state, game, input, loaded, root) => {
        const refusal = optInRefusal(state, input.kind, { tierId: game.tierId });
        if (refusal?.code === 'already_on') return { duplicate: true, events: [] };
        if (refusal) throw new PlayError(409, refusal.code, refusal.message);
        if (input.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
        const settled = ['awaiting-choice', 'awaiting-advance'].includes(state.phase) && !state.pending
            && !runner.liveFor(streamKey(root, id)) && !isOpeningPending(root, id, state);
        if (!settled) throw new PlayError(409, 'not_settled', 'Wait for the table to settle, then try again.');
        return { events: [optInEvent(state, input.kind)] };
    };
    const { result, view } = await play(accountRoot, id, command, body);
    return { status: 200, body: { seq: view.state.seq, duplicate: Boolean(result.duplicate), state: view.state } };
}

// A power upgrade a level left waiting (plan 9.5): taken any time outside a
// battle, never during a turn, checked again here against the raised budget.
export async function upgradePower(accountRoot, id, body) {
    const command = (state, game, input, loaded, root) => {
        if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
        if (input.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
        if (!state.levels?.pendingPowerUpgrades) throw new PlayError(409, 'no_upgrade', 'No power upgrade is waiting.');
        if (state.mode === 'battle') throw new PlayError(409, 'in_battle', 'Upgrade a power once the fight is over.');
        const settled = ['awaiting-choice', 'awaiting-advance'].includes(state.phase) && !state.pending
            && !runner.liveFor(streamKey(root, id)) && !isOpeningPending(root, id, state);
        if (!settled) throw new PlayError(409, 'not_settled', 'Wait for the table to settle, then upgrade the power.');
        const data = powerUpgradeEvent(state, input.cardId, input.option, { tierId: game.tierId });
        if (!data) throw new PlayError(409, 'bad_upgrade', 'That upgrade is not on offer for this power.');
        return { events: [{ type: 'power.upgraded', turn: state.turn, data }] };
    };
    const { view } = await play(accountRoot, id, command, body);
    return { status: 200, body: { seq: view.state.seq, state: view.state } };
}

// One way only, like the adventure rules: coins and shops for a campaign
// begun before trading. It packs no starting kit, so nothing is handed out twice.
export async function enableTrade(accountRoot, id, body) {
    const command = (state, game, input, loaded, root) => {
        if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
        if (!state.adventure) throw new PlayError(409, 'adventure_off', 'Turn the adventure rules on first.');
        if (state.trade) return { duplicate: true, events: [] };
        if (!systemOn(state, 'trading')) throw new PlayError(409, 'kamige_system_off', 'The author turned off trading for this kamige.');
        if (input.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
        const settled = ['awaiting-choice', 'awaiting-advance'].includes(state.phase) && !state.pending
            && !runner.liveFor(streamKey(root, id)) && !isOpeningPending(root, id, state);
        if (!settled) throw new PlayError(409, 'not_settled', 'Wait for the table to settle, then turn trading on.');
        return { events: [{ type: 'trade.enabled', turn: state.turn, data: { ...tradeSetup(state, game, tradeTerms(), 'opt-in'), requestId: input.requestId } }] };
    };
    const { result, view } = await play(accountRoot, id, command, body);
    return { status: 200, body: { seq: view.state.seq, enabled: true, duplicate: Boolean(result.duplicate), state: view.state } };
}

// Buying, selling, giving, asking and sorting a full bag: free of a turn and
// never applied twice for one requestId.
export async function tradeItem(accountRoot, id, body) {
    const command = (state, game, input, loaded, root) => {
        if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
        if (!state.trade) throw new PlayError(409, 'trade_off', 'This campaign plays without trading.');
        if (typeof input.requestId === 'string' && state.trade.requests.includes(input.requestId)) return { duplicate: true, events: [] };
        if (talkSeq(loaded, input).seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
        if (runner.liveFor(streamKey(root, id)) || isOpeningPending(root, id, state)) {
            throw new PlayError(409, 'not_settled', 'Wait for the table to settle first.');
        }
        const events = tradeAct(state, game, input);
        return { events: settledItemEvents(state, game, events), outcome: { action: events[0].data.action, name: events[0].data.name ?? null, price: events[0].data.price ?? null } };
    };
    const { result, view } = await play(accountRoot, id, command, body);
    return {
        status: 200,
        body: { seq: view.state.seq, result: publicOutcome(result.outcome, view.state), duplicate: Boolean(result.duplicate), state: view.state },
    };
}

// Buys the next hint for a lead: free of a turn, priced by tier, and never
// sold twice for one requestId.
export async function buyHint(accountRoot, id, body) {
    const command = (state, game, input, loaded, root) => {
        if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
        if (!state.adventure) throw new PlayError(409, 'adventure_off', 'This campaign plays without the adventure rules.');
        if ((state.adventure.requests || []).includes(input.requestId)) return { duplicate: true, events: [] };
        if (input.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
        if (runner.liveFor(streamKey(root, id)) || isOpeningPending(root, id, state)) {
            throw new PlayError(409, 'not_settled', 'Wait for the table to settle first.');
        }
        const scene = state.kamige ? currentScene(state, game.world) : null;
        const hearing = scene && openHints(state, game.world, scene, game.tierId)?.id === input.puzzleId;
        const bought = hearing ? hintHearing(state, game, scene, input) : hintLead(state, game, input);
        return { events: settledItemEvents(state, game, bought.events), outcome: bought.outcome };
    };
    const { result, view } = await play(accountRoot, id, command, body);
    return {
        status: 200,
        body: { seq: view.state.seq, result: publicOutcome(result.outcome, view.state), duplicate: Boolean(result.duplicate), state: view.state },
    };
}

/** Shows an item or a fact against a statement, or answers a deduction. Costs no turn; a model may only word the reaction. */
export async function presentEvidence(accountRoot, id, body) {
    let reaction = null;
    const home = await ready(accountRoot);
    const command = (state, game, input, loaded, root) => {
        if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That kamige has ended and is sealed.');
        if (!state.kamige) throw new PlayError(409, 'not_a_kamige', 'Only a kamige has testimony. Open one from Kamige Maker.');
        if ((state.adventure?.requests || []).includes(input.requestId)) return { duplicate: true, events: [] };
        if (input.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
        if (runner.liveFor(streamKey(root, id)) || isOpeningPending(root, id, state)) {
            throw new PlayError(409, 'not_settled', 'Wait for the table to settle first.');
        }
        const shown = tm.present(state, game, input);
        reaction = hearingReplyJob(state, shown, game.world, readSettings(root).values ?? {});
        return shown;
    };
    const { result, view } = await play(accountRoot, id, command, body);
    await startHearingReply(home, id, reaction);
    if (!result.duplicate && view.state.status === 'active') scheduleAutoArtCheck(home, id);
    return {
        status: 200,
        body: { seq: view.state.seq, result: result.outcome ?? null, duplicate: Boolean(result.duplicate), state: view.state },
    };
}

/** Skip, for a scene written as you play that was read before: no model is asked. */
export async function skipScene(accountRoot, id, body) {
    const command = (state, game, input, loaded, root) => {
        if (!state.kamige) throw new PlayError(409, 'not_a_kamige', 'Only a kamige can skip. Open one from Kamige Maker.');
        if (runner.liveFor(streamKey(root, id)) || isOpeningPending(root, id, state)) {
            throw new PlayError(409, 'not_settled', 'Wait for the table to settle first.');
        }
        const known = readReading(root, kamigeKeyOf(loaded.campaign));
        if (input.seq === state.seq && !sceneRead(known, state, game.world, state.kamige.scene?.id)) {
            throw new PlayError(409, 'nothing_to_skip', 'There is nothing here that you have read before. Read on.');
        }
        return tm.skip(state, game, input);
    };
    const { view } = await play(accountRoot, id, command, body);
    return { status: 200, body: { seq: view.state.seq, state: view.state } };
}

export async function getBattle(accountRoot, id) {
    const view = await getCampaign(accountRoot, id);
    if (view.state.mode !== 'battle' || !view.state.battle) {
        throw new PlayError(409, 'not_in_battle', 'There is no battle under way.');
    }
    return { seq: view.state.seq, battle: view.state.battle, choices: view.state.choices };
}

export async function reroll(accountRoot, id, body) {
    const { result, view, jobId } = await play(accountRoot, id, tm.reroll, body);
    return { status: 202, body: { seq: view.state.seq, duplicate: Boolean(result.duplicate), state: view.state, jobId } };
}

export async function advance(accountRoot, id, body) {
    const { view, jobId } = await play(accountRoot, id, tm.advance, body);
    // The new act may add one lead written in play; it lands later and never holds the table.
    if (view.state.adventure) draftPlayPuzzle(rootFor(accountRoot), id);
    return { status: 200, body: { seq: view.state.seq, state: view.state, jobId } };
}

// Leads being drafted for a new act, one per campaign.
const puzzleDrafts = new Map();
// In-flight live-choice upgrades keyed by "<streamKey>:<menukey>" so concurrent
// reads or paging back never send duplicate LLM requests.
const liveOfferUpgrades = new Map();
// Most recent failed live-choice menu key per campaign streamKey so subsequent
// reads do not repeat failed LLM calls, un-upgraded stock cards stay hidden,
// and Retry stays available even while an informative lead/talk notice is shown.
const failedLiveChoices = new Map();

function isExplicitOffline(root) {
    return !narratorOverride && narratorSetting(root).kind === 'none';
}

function clearAccountFailedLiveChoices(root) {
    const prefix = `${root}:`;
    for (const key of [...failedLiveChoices.keys()]) {
        if (key.startsWith(prefix)) failedLiveChoices.delete(key);
    }
    for (const [key, notice] of [...storytellerNotices.entries()]) {
        if (key.startsWith(prefix) && notice?.step === 'choices') storytellerNotices.delete(key);
    }
}

/**
 * Plants the lead a new act may add (plan 5.4): code plans it by a recorded
 * draw, one model call (at most PUZZLE_DRAFT_TIMEOUT_MS) writes its words,
 * and with no model, a slow one or a draft that fails its checks, the same
 * lead is written with stock words. It lands once, while the act is the one
 * it was planned for.
 */
function draftPlayPuzzle(root, id) {
    const key = streamKey(root, id);
    if (puzzleDrafts.has(key) || isCampaignFenced(root, id)) return puzzleDrafts.get(key) ?? null;
    let loaded;
    try {
        loaded = loadCampaign(root, id);
    } catch {
        return null;
    }
    const world = readWorld(loaded.dir);
    const game = gameFor(loaded, world, now(), root);
    const plan = planPlayPuzzle(loaded.state, game);
    if (!plan) return null;
    const promise = talkModelStep(root, id, 'turnChecks', async (jobContext, narrator) => {
        const step = await runBkModelStep(jobContext, {
            module: puzzleDraftModule,
            ctx: { plan, world, title: loaded.campaign.title ?? '', summary: wholeStoryText(loaded.state), persona: personaFor(loaded.state, world, readPersona(loaded.dir), loaded.campaign?.keepsakes), storyLanguage: readSettings(root).values?.storyLanguage ?? null },
            binding: narrator.binding,
            generate: narrator.generate,
            namespace: `bk-puzzle-draft:${id}:${plan.id}`,
            allowRetry: false,
        });
        if (step.source === 'model' && step.value?.def) return { def: step.value.def, failure: null };
        return { def: null, failure: stepFailure(step) };
    }, { attemptTimeoutMs: PUZZLE_DRAFT_TIMEOUT_MS, deadlineAt: Date.now() + PUZZLE_DRAFT_TIMEOUT_MS })
        .then(outcome => withLock(campaignLockKey(root, id), () => {
            const written = outcome?.def ?? null;
            const failure = outcome?.failure ?? null;
            const def = written ?? stockPlayPuzzle(plan, world);
            if (!def || isCampaignFenced(root, id)) return;
            const fresh = openLive(root, id, { write: true });
            const { state } = fresh;
            if (state.status !== 'active' || state.act !== plan.act || state.adventure?.puzzles?.[plan.id]) return;
            if (playLeads(state, plan.act).length >= PUZZLES_ADDED_PER_ACT) return;
            const next = commitEvents(root, id, state, [playPuzzleEvent(plan, def, written ? 'model' : 'stock')], { at: now(), campaign: fresh.campaign });
            if (written) noteSideNotice(root, id, null, 'lead');
            else if (failure && failure.reason !== 'offline_mode') noteSideNotice(root, id, { step: 'lead', ...failure });
            publish(root, id, { type: 'state', view: viewOf(root, id, { ...fresh, state: next }, world) });
        }))
        .catch(() => undefined)
        .finally(() => puzzleDrafts.delete(key));
    puzzleDrafts.set(key, promise);
    return promise;
}

export async function forfeit(accountRoot, id, body) {
    const { view, jobId } = await play(accountRoot, id, tm.forfeit, body);
    return { status: 202, body: { seq: view.state.seq, state: view.state, jobId } };
}

export async function resume(accountRoot, id, body) {
    const { view, jobId } = await play(accountRoot, id, tm.resume, body);
    const root = await ready(accountRoot);
    if (storytellerNotices.get(streamKey(root, id))?.retry) noteStoryteller(root, id, null);
    return { status: 202, body: { seq: view.state.seq, state: view.state, jobId } };
}

export async function retryOpening(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id, { write: true });
        const { state } = loaded;
        if (state.status !== 'active') {
            throw new StoreError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
        }
        if (!isInitialTemplateOpening(state)) {
            throw new StoreError(409, 'opening_already_narrated', 'This campaign already has its opening.');
        }
        if (isOpeningPending(root, id, state)) {
            throw new StoreError(409, 'opening_pending', 'The opening is already being written.');
        }
        noteStoryteller(root, id, null);
        ensureOpeningJob(root, id);
        const world = readWorld(loaded.dir);
        const view = viewOf(root, id, loaded, world);
        publish(root, id, { type: 'state', view });
        return { status: 202, body: { campaign: view, state: view.state, storyteller: view.storyteller } };
    });
}

export async function retryChoices(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const snap = await withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id, { write: true });
        if (loaded.state.status !== 'active') {
            throw new StoreError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
        }
        if (loaded.state.phase !== 'awaiting-choice') {
            throw new StoreError(409, 'choices_not_waiting', 'No choice menu is waiting right now.');
        }
        if (storytellerNotices.get(streamKey(root, id))?.step === 'choices') noteStoryteller(root, id, null);
        return { loaded, world: readWorld(loaded.dir) };
    });
    await upgradeLiveOffer(root, id, snap.loaded, snap.world, { forceRetry: true });
    const view = await withLock(campaignLockKey(root, id), () => viewOf(root, id, openLive(root, id), snap.world));
    return { status: 200, body: { campaign: view, state: view.state, storyteller: view.storyteller } };
}

/**
 * Re-narrates the current resolved battle round from its saved report using the
 * currently chosen Storyteller model. Never rolls, spends resources, applies
 * damage, awards loot or advances the round.
 */
export async function retryBattleNarration(accountRoot, id, body = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const key = streamKey(root, id);
    if (battleRetries.has(key)) {
        throw new StoreError(409, 'battle_retry_pending', 'This round is already being rewritten.');
    }
    let acquired = false;
    let unregister = null;
    try {
        const prepared = await withLock(campaignLockKey(root, id), () => {
            const loaded = openLive(root, id, { write: true });
            const { state } = loaded;
            if (state.status !== 'active') {
                throw new StoreError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
            }
            if (state.mode !== 'battle' || !state.battle || state.battle.result || !state.battle.lastReport) {
                throw new StoreError(409, 'no_battle_round', 'There is no active battle round to rewrite.');
            }
            if (state.battle.lastNarrationSource !== 'template') {
                throw new StoreError(409, 'battle_already_narrated', 'This battle round already has Storyteller narration.');
            }
            const expectedRound = Math.max(1, (state.battle.round ?? 2) - 1);
            if (Number.isInteger(body?.round) && body.round !== expectedRound) {
                throw new StoreError(409, 'battle_round_changed', 'That battle round has already moved on.');
            }
            if (Number.isInteger(body?.seq) && body.seq !== state.seq) {
                throw new StoreError(409, 'battle_round_changed', 'That battle round has already moved on.');
            }
            if (battleRetries.has(key)) {
                throw new StoreError(409, 'battle_retry_pending', 'This round is already being rewritten.');
            }
            const world = readWorld(loaded.dir);
            const events = [{
                type: 'battle.narrated',
                turn: state.turn,
                data: {
                    round: expectedRound,
                    narration: state.battle.lastNarration ?? '',
                    source: 'template',
                },
            }];
            const game = gameFor(loaded, world);
            battleRetries.add(key);
            acquired = true;
            return { loaded, world, game, events, expectedRound, expectedSeq: state.seq };
        });

        const controller = new AbortController();
        unregister = runner.registerAbortable(campaignJobKey(root, id), controller);
        const { narrator, reason, detail: narratorDetail } = await resolveNarrator(root);
        if (controller.signal.aborted || isCampaignFenced(root, id)) {
            throw new StoreError(409, 'battle_retry_cancelled', 'Battle narration retry was cancelled.');
        }
        if (!narrator) {
            const notice = { step: 'battle', reason, ...(narratorDetail ? { detail: narratorDetail } : {}) };
            noteStoryteller(root, id, notice);
            const fresh = await withLock(campaignLockKey(root, id), () => {
                if (!fs.existsSync(campaignDir(root, id))) return null;
                const loaded = loadCampaign(root, id);
                return viewOf(root, id, loaded, readWorld(loaded.dir));
            });
            if (fresh) publish(root, id, { type: 'state', view: fresh });
            return { status: 200, body: { ok: false, campaign: fresh, state: fresh?.state ?? null, storyteller: fresh?.storyteller ?? null } };
        }
        const jobContext = await stepContext(root, narrator, {
            signal: controller.signal,
            onRouteNotice: notice => reportRouteNotice(root, id, notice),
            checkFence: () => controller.signal.aborted || isCampaignFenced(root, id),
        });
        let narrated;
        let runError = null;
        try {
            narrated = await narrateJobEvents({
                loaded: await narrationInput(root, prepared.loaded, prepared.world),
                events: prepared.events,
                gm: gmVoiceWithWardrobe(root, prepared.loaded),
                binding: narrator.binding,
                generate: narrator.generate,
                orchestration: narrator.orchestration,
                jobContext,
                at: prepared.game.at,
                game: prepared.game,
                resolveEvidence: resolveEvidenceFor(root, prepared.loaded, prepared.world),
                streamStory: false,
                storyCalls: narrator.storyCalls ?? DEFAULT_STORY_CALLS,
                jobId: `battle-retry-${id}-${prepared.expectedRound}-${Date.now()}`,
            });
        } catch (error) {
            runError = error;
        }
        if (controller.signal.aborted || isCampaignFenced(root, id)) {
            throw new StoreError(409, 'battle_retry_cancelled', 'Battle narration retry was cancelled.');
        }
        const nextEvent = narrated?.events?.find(item => item?.type === 'battle.narrated');
        const notice = runError
            ? openingFailureNotice(runError)
            : templateNotice(narrated?.events);
        const succeeded = !runError && nextEvent?.data?.source === 'model';
        const outcome = await withLock(campaignLockKey(root, id), () => {
            if (controller.signal.aborted || isCampaignFenced(root, id) || !fs.existsSync(campaignDir(root, id))) {
                return { stale: true, view: null };
            }
            const fresh = loadCampaign(root, id);
            const { state } = fresh;
            const currentRound = Math.max(1, (state.battle?.round ?? 2) - 1);
            if (
                state.status !== 'active'
                || state.mode !== 'battle'
                || !state.battle
                || state.battle.result
                || state.battle.lastNarrationSource !== 'template'
                || currentRound !== prepared.expectedRound
                || state.seq !== prepared.expectedSeq
            ) {
                return { stale: true, view: viewOf(root, id, fresh, readWorld(fresh.dir)) };
            }
            if (!succeeded) {
                const battleNotice = notice
                    ? { ...notice, step: 'battle' }
                    : { step: 'battle', reason: 'invalid_narration' };
                noteStoryteller(root, id, battleNotice);
                const view = viewOf(root, id, fresh, readWorld(fresh.dir));
                publish(root, id, { type: 'state', view });
                return { ok: false, view };
            }
            const world = readWorld(fresh.dir);
            const replaced = commitEvents(root, id, state, [nextEvent], { at: prepared.game.at, campaign: fresh.campaign });
            noteStoryteller(root, id, null);
            const view = viewOf(root, id, { ...fresh, state: replaced }, world);
            publish(root, id, { type: 'state', view });
            return { ok: true, view };
        });
        if (outcome.stale) {
            throw new StoreError(409, 'battle_round_changed', 'That battle round has already moved on.');
        }
        return {
            status: 200,
            body: {
                ok: outcome.ok,
                campaign: outcome.view,
                state: outcome.view?.state ?? null,
                storyteller: outcome.view?.storyteller ?? null,
            },
        };
    } finally {
        unregister?.();
        if (acquired) battleRetries.delete(key);
    }
}

export async function skipNarration(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        let loaded = openLive(root, id, { write: true });
        if (loaded.state.status !== 'active' && loaded.state.status !== 'ending') {
            throw new StoreError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
        }
        const world = readWorld(loaded.dir);
        // A turn held for Retry can still settle as the plain report of its roll.
        if (loaded.state.phase === 'paused-error' && storytellerNotices.get(streamKey(root, id))?.retry) {
            const game = gameFor(loaded, world);
            const events = tm.resume(loaded.state, game, { seq: loaded.state.seq }).events;
            loaded = { ...loaded, state: commitEvents(root, id, loaded.state, events, { at: game.at, campaign: loaded.campaign }) };
        }
        const { state } = loaded;
        if (isOpeningPending(root, id, state)) {
            const aborted = runner.abort(openingJobKey(root, id), 'skipped');
            if (aborted) {
                aborted.openingDone = true;
                noteOpeningDecision(root, id, aborted, { reason: 'superseded', seqBefore: state.seq, seqAfter: state.seq });
            }
            clearCheckpoint(root, id);
            clearProgress(root, id);
            noteStoryteller(root, id, { step: 'opening', reason: 'skipped' });
            const view = viewOf(root, id, loaded, world);
            publish(root, id, { type: 'state', view });
            return { status: 200, body: { campaign: view, state: view.state, storyteller: view.storyteller } };
        }
        if (needsJob(state)) {
            runner.abort(streamKey(root, id), 'skipped');
            clearCheckpoint(root, id);
            clearProgress(root, id);
            const game = gameFor(loaded, world);
            const events = jobEvents(state, game) ?? [];
            if (state.phase !== 'rerolling') {
                const noticeStep = templateNotice(events)?.step || (state.status === 'ending' ? 'ending' : 'turn');
                noteStoryteller(root, id, { step: noticeStep, reason: 'skipped' });
            }
            finishJob(root, id, loaded, world, events, game.at);
            if (!fs.existsSync(campaignDir(root, id))) {
                return { status: 200, body: { sealed: true, id, storyteller: { notice: null, openingPending: false, progress: null } } };
            }
            const fresh = loadCampaign(root, id);
            const view = viewOf(root, id, fresh, world);
            return { status: 200, body: { campaign: view, state: view.state, storyteller: view.storyteller } };
        }
        const view = viewOf(root, id, loaded, world);
        return { status: 200, body: { campaign: view, state: view.state, storyteller: view.storyteller } };
    });
}

// Stop from a durable ticket. The opening keeps its template with Retry and
// Skip; a turn whose ruling is already sealed waits for Retry instead of
// replaying a paid call by itself; other work simply stops.
async function stopGenerationWork(accountRoot, ticket) {
    const id = ticket.campaignId;
    if (ticket.buildId) return buildJobs.stopForTicket(ticket);
    if (!id) {
        const job = ticket.jobId ? runner.get(ticket.jobId) : null;
        if (job && runner.isLive(job.id)) runner.abort(job.key, 'stopped');
        return null;
    }
    const root = await ready(accountRoot);
    const stopped = { state: 'cancelled', reason: 'stopped', retryable: true };
    const held = await withLock(campaignLockKey(root, id), () => {
        if (!fs.existsSync(campaignDir(root, id))) return { state: 'cancelled', reason: 'stopped', retryable: false };
        const loaded = loadCampaign(root, id);
        const { state } = loaded;
        const world = readWorld(loaded.dir);
        if (isOpeningPending(root, id, state)) {
            const job = runner.liveFor(openingJobKey(root, id));
            if (job) {
                job.openingDone = true;
                noteOpeningDecision(root, id, job, { reason: 'superseded', seqBefore: state.seq, seqAfter: state.seq });
                setGenerationOutcome(job, stopped);
                runner.abort(job.key, 'stopped');
            }
            clearCheckpoint(root, id);
            clearProgress(root, id);
            noteStoryteller(root, id, { step: 'opening', reason: 'stopped' });
            publish(root, id, { type: 'state', view: viewOf(root, id, loaded, world) });
            return stopped;
        }
        if (state.status === 'active' && needsJob(state) && state.phase !== 'rerolling' && !state.current?.battleClose) {
            const job = runner.liveFor(streamKey(root, id));
            setGenerationOutcome(job, stopped);
            if (job) runner.abort(job.key, 'stopped');
            clearProgress(root, id);
            const game = gameFor(loaded, world);
            const events = tm.storytellerFailed(state, game, 'stopped').events;
            const next = commitEvents(root, id, state, events, { at: game.at, campaign: loaded.campaign });
            clearCheckpoint(root, id);
            noteStoryteller(root, id, { step: 'turn', reason: 'stopped', retry: true });
            publish(root, id, { type: 'state', view: viewOf(root, id, { ...loaded, state: next }, world) });
            return stopped;
        }
        return needsJob(state) ? 'skip' : null;
    });
    if (held !== 'skip') return held;
    // An ending or a battle's close has no paused state to wait in: it
    // settles with its plain written words.
    await skipNarration(accountRoot, id);
    return { state: 'cancelled', reason: 'skipped', retryable: false };
}

async function mayRetryGeneration(accountRoot, ticket, directories) {
    // The Jobs panel may be the first to ask for this account since the server started.
    rememberDirectories(accountRoot, directories);
    if (ticket.kind !== 'build' || !ticket.run?.finish || !ticket.buildId) return;
    const root = await ready(accountRoot);
    await assertModelWork(root, ticket.buildId, ticket.run, {
        directories,
        writing: Boolean(buildJobs.liveJob(root, ticket.buildId)),
    });
}

async function retryGenerationWork(accountRoot, ticket) {
    if (ticket.kind === 'build') return buildJobs.retry(accountRoot, ticket);
    const id = ticket.campaignId;
    if ((ticket.kind === 'opening' || ticket.kind === 'begin') && id) {
        const root = await ready(accountRoot);
        if (fs.existsSync(campaignDir(root, id)) && isInitialTemplateOpening(loadCampaign(root, id).state)) {
            return retryOpening(accountRoot, id);
        }
    }
    if (id) {
        const root = await ready(accountRoot);
        const { state } = loadCampaign(root, id);
        if (state.phase === 'paused-error') return resume(accountRoot, id, { seq: state.seq });
    }
    throw new StoreError(409, 'not_retryable', 'There is nothing left to try again here.');
}

function findLiveGenerationJob(accountRoot, { kind, campaignId, draftId, buildId }) {
    const root = rootFor(accountRoot);
    if (buildId) return buildJobs.liveJob(root, buildId);
    if (campaignId) return runner.liveFor(streamKey(root, campaignId)) ?? runner.liveFor(openingJobKey(root, campaignId));
    if (draftId) {
        const keys = kind === 'powers'
            ? [powersJobKey(root, draftId), draftJobKey(root, draftId)]
            : [draftJobKey(root, draftId), powersJobKey(root, draftId)];
        for (const key of keys) {
            const job = runner.liveFor(key);
            if (job) return job;
        }
    }
    return null;
}

function abortAccountWork(root, reason) {
    const settled = [];
    runner.abortRoot(root, reason);
    for (const key of [...tacticJobs.keys()]) {
        if (key.startsWith(`${root}:`)) tacticJobs.delete(key);
    }
    invalidateAccountRevisions(root);
    settled.push(...(workshop.cancelAccount(root).settled ?? []));
    settled.push(...(artQueue.cancelAccountJobs(root).settled ?? []));
    settled.push(...(cancelAccountAudioJobs(root).settled ?? []));
    return settled;
}

const buildJobs = createBuildJobs({
    runner,
    ready,
    readValues: root => readSettings(root).values ?? {},
    directoriesOf: root => accountDirectories.get(root) ?? null,
    resolveNarrator,
    stepContext,
    sampleOpening: (root, build, options) => writeSampleOpening(build, { ...options, begin: (body, at) => sampleCampaign(root, sampleSource(build), body, at), notice: templateNotice }),
});

// Setup's 'Character sheet' step (sheet-jobs.js): drafted beside the powers, checked again at Begin.
const sheetJobs = createSheetJobs({
    runner,
    ready,
    withLock,
    draftLockKey,
    requireDraft,
    readDraft,
    draftJobKey,
    personaSnapshotFor: (root, choice) => personaSnapshotFor(root, choice),
    resolveNarrator,
    stepContext,
    genreLabel: id => (id && hasGenre(id) ? genreFor(id).label : ''),
    now,
});

function activeCampaignIds(root) {
    return Object.entries(readRegister(root)?.campaigns ?? {})
        .filter(([, row]) => !row.removedFromDevice && row.status === 'active')
        .map(([id]) => id);
}

function globalChatroomSettings(root) {
    const values = readSettings(root).values ?? {};
    return {
        enabled: values.chatroomEnabled === true,
        style: typeof values.chatroomStyle === 'string' && values.chatroomStyle.trim()
            ? values.chatroomStyle.trim()
            : DEFAULT_ROOM_STYLE,
    };
}

function broadcastActiveViews(root, skipId = null) {
    for (const id of activeCampaignIds(root)) {
        if (id === skipId) continue;
        try {
            const loaded = loadCampaign(root, id);
            if (loaded?.state?.status === 'active') {
                publish(root, id, { type: 'state', view: viewOf(root, id, loaded) });
            }
        } catch {
            // Skip missing or unreadable campaign folders during a global broadcast.
        }
    }
}

async function updateGlobalChatroomSettings(root, patch, { skipBroadcastId = null } = {}) {
    let change = null;
    await withLock(accountLockKey(root), () => {
        const settings = readSettings(root);
        const prev = globalChatroomSettings(root);
        if (patch.chatroomStyle !== undefined && resolveStyle(readStyles(root), patch.chatroomStyle).missing) {
            throw new StoreError(409, 'chatroom_style_missing', 'That Chatroom style no longer exists. Pick another.');
        }
        const nextValues = {
            ...SETTINGS_DEFAULTS,
            ...settings.values,
            ...(patch.chatroomEnabled !== undefined ? { chatroomEnabled: patch.chatroomEnabled === true } : {}),
            ...(patch.chatroomStyle !== undefined ? { chatroomStyle: patch.chatroomStyle } : {}),
        };
        const next = { ...settings, schema: SETTINGS_SCHEMA, revision: settings.revision + 1, values: nextValues };
        writeJsonAtomic(settingsPath(root), next);
        change = {
            enabled: nextValues.chatroomEnabled === true,
            style: nextValues.chatroomStyle,
            turnedOff: prev.enabled && nextValues.chatroomEnabled !== true,
            changed: prev.enabled !== (nextValues.chatroomEnabled === true) || prev.style !== nextValues.chatroomStyle,
        };
    });
    if (change?.changed) {
        chatroom.onGlobalSettingsChange(root, {
            enabled: change.enabled,
            style: change.style,
            turnedOff: change.turnedOff,
            skipBroadcastId,
        });
    }
}

// The optional Chatroom (chatroom.js): one background call after a narrated turn, never part of it.
const chatroom = createChatroom({
    runner,
    ready,
    withLock,
    campaignLockKey,
    campaignJobKey,
    openLive,
    readCampaign: loadCampaign,
    publicView: (root, loaded) => publicCampaign(loaded.campaign, readWorld(loaded.dir), loaded.state, readPersona(loaded.dir), null, readCampaignCast(loaded.dir)),
    readCast: readCampaignCast,
    readCard: readSafeCastCard,
    cardText: guestSheet,
    directoriesOf: root => accountDirectories.get(root) ?? null,
    resolveNarrator,
    stepContext,
    isFenced: isCampaignFenced,
    isSingleSlot,
    globalSettings: globalChatroomSettings,
    updateGlobalSettings: updateGlobalChatroomSettings,
    listActiveIds: activeCampaignIds,
    publish,
    now,
});

export const getChatroom = (accountRoot, id) => chatroom.get(accountRoot, id);
export const putChatroom = (accountRoot, id, body) => chatroom.put(accountRoot, id, body);
export const replyInChatroom = (accountRoot, id, body) => chatroom.reply(accountRoot, id, body);
export const retryChatroom = (accountRoot, id, body) => chatroom.retry(accountRoot, id, body);
export const chatroomStyles = chatroom.styles;

export function draftSheet(accountRoot, id, body) {
    return sheetJobs.start(accountRoot, id, body);
}

export function getSheet(accountRoot, id, query = {}) {
    return sheetJobs.get(accountRoot, id, { catalogue: query.catalogue === '1' });
}

export function putSheet(accountRoot, id, body) {
    return sheetJobs.put(accountRoot, id, body);
}

// 'Write a sample opening' (builder/sample.js): the build begun in memory with
// Begin's own steps, and what the opening step reads of it. No campaign
// folder, Campaign Register row or cast list is written or used up.
async function sampleCampaign(root, build, body, at) {
    const plan = playPlan(build, { gm: resolveAsker(root, build)?.gm ?? null });
    // As at Play, a build whose cast list has gone is played without it.
    if (body.castSelection) {
        try {
            getCastSelection(root, body.castSelection.id);
        } catch {
            delete body.castSelection;
        }
    }
    const entry = { scenario: plan.scenario, world: plan.world };
    const inputs = await beginInputs(root, body, entry);
    const { world, frozen, initialState } = campaignTerms(root, body, entry, inputs);
    const persona = inputs.snapshot?.persona ?? null;
    const cast = inputs.frozenCast.manifest;
    const created = campaignInMemory({
        title: inputs.title, frozen, world, initialState, at,
        seed: sha256Hex(`${build.seed}:sample-opening`),
        ...campaignNotes(plan.play, plan.input, world, inputs),
        firstEvents: staged => firstPlayableEvents(staged, world, { frozenPowers: inputs.powers, companion: inputs.companion, persona, cast, sheetFields: inputs.sheetFields, levels: inputs.levels, at }),
    });
    const loaded = { campaign: created.campaign, state: created.state, seed: created.seed, persona, cast };
    return {
        loaded,
        world,
        game: gameFor(loaded, world, at),
        input: await narrationInput(root, loaded, world),
        gm: gmVoiceWithWardrobe(root, loaded),
        resolveEvidence: resolveEvidenceFor(root, loaded, world),
    };
}

// 'Keep this surprise' (builder/commands.js): the draw, its world and the input it was laid out over.
async function keepSurpriseBuild(accountRoot, draftId) {
    const root = await ready(accountRoot);
    const draft = requireDraft(root, draftId);
    if (!draft.surprise) throw new StoreError(409, 'not_a_surprise', 'This setup is not a surprise.');
    if (!draft.surprise.ready) throw new StoreError(409, 'surprise_not_ready', 'The surprise is still being drawn. Keep it once its card shows.');
    return keepSurprise(root, { draft, world: draftWorld(root, draft), input: draftWorldInput(draft) });
}

// 'Keep as a build' (builder/commands.js): the campaign's beginning, read under its lock and never written.
async function keepCampaignBuild(accountRoot, campaignId) {
    const root = await ready(accountRoot);
    assertCampaignId(campaignId);
    return keepCampaign(root, { ...await withCampaignLocks(root, [campaignId], () => readBeginning(root, campaignId)), campaignId });
}

/** Campaign build jobs (builder/jobs.js): estimate, start or join, follow, stop; and keeping a start as a build. */
export const builds = Object.freeze({
    estimate: buildJobs.estimate,
    start: buildJobs.start,
    view: buildJobs.view,
    stop: async (accountRoot, id, reason) => buildJobs.stop(await ready(accountRoot), id, reason),
    keepSurprise: keepSurpriseBuild,
    keepCampaign: keepCampaignBuild,
    dropSurprise: dropSurpriseBuild,
});

configureGenerationJobs({
    findLiveJob: findLiveGenerationJob,
    stop: stopGenerationWork,
    mayRetry: mayRetryGeneration,
    retry: retryGenerationWork,
    abortAccount: (accountRoot, reason) => abortAccountWork(rootFor(accountRoot), reason),
});

let auxSequence = 0;

/**
 * Runs a short model call (a suggestion, a field, a check) as a runner job so
 * it finishes, and its ticket keeps the answer, even when the tab goes away.
 */
export function startAuxGeneration(accountRoot, run) {
    const root = rootFor(accountRoot);
    auxSequence += 1;
    const job = runner.accept({ key: `${root}:aux:${auxSequence}`, kind: 'aux', root, run });
    if (!job) throw new StoreError(409, 'account_busy', 'This account is busy. Try again in a moment.');
    return job;
}

export async function runAuxGeneration(accountRoot, run) {
    const job = startAuxGeneration(accountRoot, run);
    await job._settled;
    if (job.status === 'done') return job.generationResult;
    if (job.status === 'failed' && job.error) throw job.error;
    throw new StoreError(409, 'generation_stopped', 'That request was stopped.');
}

// Wears a freshly generated GM genre outfit at the table. Callers hold the
// campaign lock; both the direct and the queued generation paths use it.
function applyGeneratedOutfit(root, id, fresh, groupId) {
    if (!groupId || fresh.state?.status !== 'active') return fresh;
    const nextTable = {
        ...(fresh.state.table ?? {}),
        matchGmOutfitToGenre: true,
        gmOutfitChoice: { source: 'saved', groupId },
    };
    const nextState = commitEvents(root, id, fresh.state, [{
        type: 'table.changed',
        turn: fresh.state.turn,
        data: { table: nextTable },
    }], { at: now(), campaign: fresh.campaign });
    return { ...fresh, state: nextState };
}

function savedGmOutfitsFor(manifest, campaign, table = null) {
    return listSavedGmOutfits({
        assetsManifest: manifest,
        gmIdentity: campaign?.frozen?.gm?.id ?? null,
        genreKey: lookKeyFor(campaign?.frozen, table),
        campaignId: campaign?.id ?? null,
    });
}

function normaliseGmOutfitChoice(raw, loaded) {
    if (raw === null) return null;
    if (!raw || typeof raw !== 'object') return null;
    const source = raw.source;
    if (!['pack', 'saved', 'manual', 'base'].includes(source)) {
        throw new PlayError(400, 'bad_gm_outfit_choice', 'Choose a valid GM outfit source.');
    }
    if (source === 'saved') {
        const groupId = typeof raw.groupId === 'string' ? raw.groupId.trim() : '';
        if (!groupId) {
            throw new PlayError(400, 'unknown_gm_outfit', 'Choose a saved GM outfit to apply.');
        }
        if (loaded?.dir) {
            const saved = savedGmOutfitsFor(readAssetManifest(loaded.dir), loaded.campaign, loaded.state?.table);
            if (!saved.some(entry => entry.groupId === groupId)) {
                throw new PlayError(400, 'unknown_gm_outfit', 'That saved GM outfit is no longer available for this Game Master and genre.');
            }
        }
        return { source: 'saved', groupId };
    }
    return { source };
}

function tableCommand(state, game, body, loaded = null, root = null) {
    if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
    if (body.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
    const events = [];
    if (body.length !== undefined) {
        if (typeof body.length !== 'string' || !Object.hasOwn(LENGTHS, body.length)) {
            throw new PlayError(400, 'bad_length', 'Choose a valid campaign length.');
        }
        const currentLength = effectiveLengthId(state, loaded?.campaign);
        if (body.length !== currentLength) {
            const busy = Boolean(state.pending)
                || Boolean(root && loaded?.campaign?.id && (runner.liveFor(streamKey(root, loaded.campaign.id)) || isOpeningPending(root, loaded.campaign.id, state)));
            const gate = canChangeCampaignLength(state, { busy });
            if (!gate.ok) {
                const reasonText = {
                    kamige_length: 'This kamige ends with its scenes, without a turn cap.',
                    in_battle: 'Finish the battle before changing campaign length.',
                    in_dialogue: 'Finish the conversation before changing campaign length.',
                    busy: 'Wait until the current turn finishes before changing campaign length.',
                    before_opening: 'Wait for the opening scene to settle before changing campaign length.',
                }[gate.reason] ?? 'Campaign length can only be changed between turns.';
                throw new PlayError(409, gate.reason === 'campaign_sealed' ? 'campaign_sealed' : 'length_locked', reasonText);
            }
            const nextSpec = LENGTHS[body.length];
            const doomNow = Number.isInteger(state.clocks?.doom?.now) ? state.clocks.doom.now : 0;
            const doomMax = Math.max(nextSpec.doomMax, doomNow + 1);
            const objNow = Number.isInteger(state.clocks?.objective?.now) ? state.clocks.objective.now : 0;
            const targetObjMax = objectiveMaxFor(game.world, state.act, body.length);
            const objectiveMax = state.phase === 'awaiting-advance'
                ? (Number.isInteger(state.clocks?.objective?.max) ? state.clocks.objective.max : Math.max(targetObjMax, objNow))
                : Math.max(targetObjMax, objNow + 1);
            events.push({
                type: 'campaign.length-changed',
                turn: state.turn,
                data: { from: currentLength, to: body.length, doomMax, objectiveMax },
            });
        }
    }
    const table = { ...(state.table ?? {}) };
    for (const field of ['voice', 'art']) {
        if (body[field] !== undefined) table[field] = body[field];
    }
    if (body.customPrompt !== undefined) {
        table.customPrompt = body.customPrompt === null ? '' : normaliseCustomPrompt(body.customPrompt, CUSTOM_PROMPT_MAX_CHARS);
    }
    if (body.personaMode !== undefined || body.writeForPlayer !== undefined) {
        // writeForPlayer is the older on/off switch: on means Brief reactions.
        table.personaMode = personaModeOf(body.personaMode !== undefined ? body : { writeForPlayer: body.writeForPlayer });
        table.writeForPlayer = table.personaMode !== 'off';
    }
    if (body.prose !== undefined) {
        if (typeof body.prose?.groundedInlineText === 'string' && body.prose.groundedInlineText.length > GROUNDED_INLINE_TEXT_MAX) {
            throw new PlayError(400, 'bad_prose', `Grounded Prose instructions must be ${GROUNDED_INLINE_TEXT_MAX} characters or fewer.`);
        }
        table.prose = normaliseProseSettings(body.prose, table.prose);
    }
    if (body.story !== undefined) {
        if (!isStoryPatchValid(body.story)) {
            throw new PlayError(400, 'bad_story', 'That story direction setting is not valid.');
        }
        table.story = normaliseStorySettings(body.story, table.story);
    }
    if (body.tropeGuard !== undefined) {
        table.tropeGuard = normaliseTropeGuardSettings(body.tropeGuard, table.tropeGuard);
    }
    if (typeof body.useArtPacks === 'boolean') {
        table.useArtPacks = body.useArtPacks;
        table.artOverrides = { ...(table.artOverrides ?? {}), useArtPacks: true };
    }
    if (typeof body.matchGmOutfitToGenre === 'boolean') {
        table.matchGmOutfitToGenre = body.matchGmOutfitToGenre;
    }
    if (body.ownLook !== undefined) {
        table.ownLook = Boolean(body.ownLook);
        if (table.ownLook) table.gmOutfitChoice = null;
    }
    if (body.gmOutfitChoice !== undefined) {
        table.gmOutfitChoice = normaliseGmOutfitChoice(body.gmOutfitChoice, loaded);
    }
    if (body.autoArt && typeof body.autoArt === 'object' && !Array.isArray(body.autoArt)) {
        table.autoArt = normaliseAutoArtSettings(body.autoArt, table.autoArt);
        table.artOverrides = { ...(table.artOverrides ?? {}), autoArt: true };
    }
    if (body.moments !== undefined) {
        table.moments = body.moments === true;
    }
    if (body.exactMeters !== undefined) {
        table.exactMeters = body.exactMeters === true;
    }
    const changed = canonicalJson(table) !== canonicalJson(state.table ?? {});
    // The reducer merges a story patch into the old one, so a tone reset is
    // logged as an explicit null for it to survive replay.
    if (changed && body.story !== undefined) table.story = storyReplacementPatch(table.story);
    if (changed) events.push({ type: 'table.changed', turn: state.turn, data: { table } });
    return { events };
}

export async function setTable(accountRoot, id, body) {
    const { view } = await play(accountRoot, id, tableCommand, body);
    const root = rootFor(accountRoot);
    const proseMirror = {};
    if (body?.prose && Object.prototype.hasOwnProperty.call(body.prose, 'polishMode') && view?.state?.table?.prose?.polishMode) {
        proseMirror.polishMode = view.state.table.prose.polishMode;
    }
    if (body?.prose && Object.prototype.hasOwnProperty.call(body.prose, 'groundedInline') && typeof view?.state?.table?.prose?.groundedInline === 'boolean') {
        proseMirror.groundedInline = view.state.table.prose.groundedInline;
    }
    if (Object.keys(proseMirror).length) {
        await withLock(accountLockKey(root), () => {
            const settings = readSettings(root);
            const currentProse = normaliseProseSettings(settings.values?.prose);
            const changed = Object.entries(proseMirror).some(([k, v]) => currentProse[k] !== v);
            if (changed) {
                const next = {
                    ...settings,
                    schema: SETTINGS_SCHEMA,
                    revision: settings.revision + 1,
                    values: {
                        ...settings.values,
                        prose: { ...currentProse, ...proseMirror },
                    },
                };
                writeJsonAtomic(settingsPath(root), next);
            }
        });
    }
    if (Object.prototype.hasOwnProperty.call(body ?? {}, 'useArtPacks') && view?.state?.table?.useArtPacks !== false) {
        // Sent with autoArt, this is the switch from automatic drawing to downloaded art.
        artQueue.cancelCoveredAutoJobs(root, id, { dataRoot: resolveArtDataRoot(root), stopTurnedOff: Boolean(body?.autoArt) });
    }
    const autoArt = view?.state?.table?.autoArt;
    if (body?.autoArt && (autoArt?.backgrounds || autoArt?.sprites)) {
        scheduleAutoArtCheck(root, id);
    }
    if (body?.autoArt || Object.prototype.hasOwnProperty.call(body ?? {}, 'useArtPacks')) {
        void pickDownloadedArt(root, id, { retry: true });
    }
    return { status: 200, body: { seq: view.state.seq, state: view.state, campaign: view } };
}

// Checks a spoken line before the player taps a card. Writes nothing and locks
// nothing. With a Decision role, J13 (3 s limit) may flag the line: the reply
// then carries a warning and the GM's nudge, and the line can still be sent.
export async function sayCheck(accountRoot, id, body) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const checked = await withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id);
        const state = loaded.state;
        try {
            if (state.status !== 'active') throw new PlayError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
            if (body.seq !== state.seq) throw new PlayError(409, 'stale_seq', 'The table moved on. Here is the latest state.');
            if (state.phase !== 'awaiting-choice') throw new PlayError(409, 'wrong_phase', 'A spoken line goes with a choice.');
        } catch (error) {
            throw staleState(error, root, id, loaded);
        }
        const choice = body.choiceId ? (state.choices?.offered ?? []).find(entry => entry.id === body.choiceId)
            ?? (state.choices?.encounter?.id === body.choiceId ? state.choices.encounter : null) : null;
        return {
            ...checkSay(body.say),
            choiceText: choice?.text ?? '',
            sceneTitle: state.scene?.title ?? '',
            campaign: loaded.campaign,
            persona: personaFor(state, readWorld(loaded.dir), readPersona(loaded.dir), loaded.campaign?.keepsakes),
        };
    });
    const { spoken } = checked;
    let speechGuard = checked.speechGuard;
    let nudge = null;
    if (spoken) {
        const verdict = await guardSpeech(await decisionFor(root), { spoken, choiceText: checked.choiceText, sceneTitle: checked.sceneTitle, persona: checked.persona, limit: 'sayCheck' });
        speechGuard = { status: verdict.status, flags: verdict.flags };
        if (verdict.status === 'flagged') nudge = speechNudge(gmVoiceFor(checked.campaign).voiceSheet, spoken);
    }
    const warning = speechGuard?.status === 'flagged' ? 'say_flagged' : null;
    return {
        status: 200,
        body: { ok: true, flags: speechGuard?.flags ?? [], nudge, warning, spoken, speechGuard, maxChars: SPEECH_MAX_CHARS },
    };
}

export async function campaignTurns(accountRoot, id, { before = null, limit = 20 } = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id);
        const turns = [];
        let state = null;
        for (const record of loaded.log.events) {
            state = reduce(state, record);
            if (record.type === 'campaign.begun' && Array.isArray(record.data?.prefixTurns)) {
                for (const prefixTurn of record.data.prefixTurns) {
                    turns.push(publicTurn(prefixTurn, state));
                }
            }
            if (record.type === 'turn.narrated' && state.turns?.length) turns.push(publicTurn(state.turns[state.turns.length - 1], state));
        }
        const eligible = before === null ? turns : turns.filter(turn => turn.n < before);
        const page = eligible.slice(-limit);
        return { turns: page, more: eligible.length > page.length };
    });
}

function scenarioHash(scenario) {
    return sha256Hex(canonicalJson(scenario));
}

function campaignBudget(tier, lengthId) {
    const budget = tier.rerollsPerCampaign;
    if (budget === null || budget === undefined) return null;
    if (typeof budget === 'number') return budget;
    return budget[lengthId] ?? 0;
}

// Resolves a GM id to its pack: a house GM or an adapted character card.
async function gmPackFor(root, id) {
    const pack = housePackFor(id) ?? (CUSTOM_GM_PATTERN.test(id) ? readGmPack(root, id) : null);
    if (pack) return pack;
    throw new StoreError(400, 'unknown_gm', 'Choose a Game Master from the list.');
}

function gmJobKey(root, gmId) {
    return `${root}:bk-gm:${gmId}`;
}

function ensureGmJob(root, pack) {
    if (pack.status !== 'adapting') return null;
    const key = gmJobKey(root, pack.id);
    const live = runner.liveFor(key);
    if (live) return live.id;
    return runner.accept({ key, kind: 'gm-adapt', root, gmId: pack.id, attempt: 1 }).id;
}

// Restarts an interrupted adaptation whenever the pack is listed.
function gmView(root, pack) {
    return { ...publicPack(pack), jobId: ensureGmJob(root, pack) };
}

// Copies a character card into a custom GM and starts adapting its voice.
// The card is read once, server-side; only a short list of fields is kept.
export async function adaptGm(accountRoot, body, directories) {
    const root = await ready(accountRoot);
    if (!directories?.root) throw new StoreError(400, 'no_characters', 'This account has no characters to read.');
    rememberDirectories(accountRoot, directories);
    return withLock(gmLockKey(root), async () => {
        const { pack, created } = await importCardGm(root, directories, body.avatar, {
            at: now(),
            listSprites: spriteListerOverride ?? listCharacterSprites,
        });
        const jobId = ensureGmJob(root, pack);
        return { status: created ? 202 : 200, body: { gm: { ...publicPack(pack), jobId }, copy: CUSTOM_GM_COPY } };
    });
}

export async function listGms(accountRoot) {
    const root = await ready(accountRoot);
    const dataRoot = resolveArtDataRoot(root);
    return {
        house: Object.values(HOUSE_GMS).map(pack => housePackView(pack, dataRoot)),
        custom: listCustomGms(root).map(pack => gmView(root, pack)),
        defaultId: DEFAULT_GM_ID,
        copy: CUSTOM_GM_COPY,
    };
}

export async function getGm(accountRoot, gmId) {
    const root = await ready(accountRoot);
    const dataRoot = resolveArtDataRoot(root);
    const pack = await gmPackFor(root, gmId);
    return { gm: pack.kind === 'custom' ? gmView(root, pack) : housePackView(pack, dataRoot) };
}

// Absolute path of a copied portrait or sprite, or null.
export async function gmFile(accountRoot, gmId, file) {
    const root = await ready(accountRoot);
    if (!CUSTOM_GM_PATTERN.test(gmId)) return null;
    return gmFilePath(root, gmId, file);
}

// The GM frozen into the campaign at Begin (INV-14): later edits to a pack
// never reach a running campaign, except Mecha-Kris's voice (gmVoiceFor).
function gmSnapshot(pack, extra) {
    return {
        id: pack.id,
        kind: pack.kind,
        hash: packHash(pack),
        displayName: pack.displayName,
        pronouns: pack.pronouns,
        tagline: pack.tagline,
        voiceSheet: clone(pack.voiceSheet),
        avatarNpc: clone(pack.avatarNpc),
        sprites: clone(pack.sprites),
        frame: pack.frame ?? 'sprite',
        ...extra,
    };
}

// Persona reads are read-only (P0-14): they never write the Roleplay
// settings, the active persona or its Scenario Note selection.
function personaDirectories(root) {
    const directories = accountDirectories.get(root);
    if (!directories?.root) {
        throw new StoreError(409, 'persona_unavailable', 'Personas cannot be read right now. Reload the page and try again.');
    }
    return directories;
}

async function personaSnapshotFor(root, choice) {
    const snapshot = await snapshotPersona(personaDirectories(root), {
        personaId: choice.id,
        noteIds: choice.noteIds ?? [],
        campaignNotes: choice.campaignNotes ?? '',
    }, now());
    const spriteChoice = cleanSpriteChoice(choice.spriteChoice);
    if (spriteChoice.mode === 'note' && !snapshot.persona.notes.some(note => note.id === spriteChoice.noteId)) {
        throw new StoreError(400, 'bad_sprite_set', 'Pick a sprite set from a Scenario Note you selected.');
    }
    snapshot.persona.spriteChoice = spriteChoice;
    return snapshot;
}

/** Per-note sprite counts from the account Library, so Setup can say which set the stage will use. */
function personaSpriteCounts(root, personas) {
    let sets = {};
    try {
        sets = readLibrary(root).sets;
    } catch {
        return personas;
    }
    const count = set => Object.values(set?.faces ?? {}).filter(face => face?.assetId).length;
    return personas.map(persona => ({
        ...persona,
        spriteCount: count(sets[libraryKey('persona', persona.id)]),
        notes: (persona.notes ?? []).map(note => ({
            ...note,
            spriteCount: count(sets[libraryKey('persona', persona.id, personaNoteOutfit(persona.id, note.id))]),
        })),
    }));
}

function personaTerms(persona) {
    return {
        personaId: persona.personaId,
        name: persona.name,
        noteIds: persona.notes.map(note => note.id),
        portraitFrom: clone(persona.portraitFrom),
    };
}

function rememberPersona(root, personaId) {
    try {
        writeRecentPersona(root, personaId);
    } catch {
        // Only a convenience for the picker; Begin has already succeeded.
    }
}

export async function listPersonasFor(accountRoot, directories) {
    const root = await ready(accountRoot);
    const personas = directories?.root ? personaSpriteCounts(root, listPersonas(directories)) : [];
    const recent = readRecentPersona(root);
    return {
        personas,
        recentId: personas.some(persona => persona.id === recent) ? recent : null,
        caps: Object.fromEntries(Object.entries(PERSONA_CAPS).map(([key, value]) => [key, Number.isFinite(value) ? value : null])),
        maxNotes: MAX_NOTES,
    };
}

export async function getPersona(accountRoot, directories, id) {
    await ready(accountRoot);
    if (!directories?.root) throw new StoreError(404, 'unknown_persona', 'That persona no longer exists.');
    return { persona: personaDetail(directories, id) };
}

export async function personaNotePortrait(accountRoot, directories, id, noteId) {
    await ready(accountRoot);
    if (!directories?.root) throw new StoreError(404, 'unknown_note', 'That Scenario Note has no portrait.');
    return notePortrait(directories, id, noteId);
}

export async function suggestCharacter(accountRoot, directories, body, { signal = null } = {}) {
    const root = await ready(accountRoot);
    if (!directories?.root) throw new StoreError(404, 'unknown_persona', 'That persona no longer exists.');
    const detail = personaDetail(directories, body.personaId);
    const wanted = new Set(body.noteIds ?? []);
    const notes = detail.notes.filter(note => wanted.has(note.id));
    if (notes.length !== wanted.size) throw new StoreError(409, 'note_missing', 'One of those Scenario Notes no longer exists.');
    const persona = {
        name: detail.name,
        title: detail.title,
        pronouns: '',
        description: sanitiseText(detail.description, { max: PERSONA_CAPS.description, stripInstructions: true }),
        notes: notes.map(note => ({ id: note.id, name: note.name, description: sanitiseText(note.description, { max: Infinity, stripInstructions: true }) })),
    };
    const { narrator, reason: narratorReason, detail: narratorDetail } = await resolveNarrator(root, 'preparation');
    const prose = proseFor(null, readSettings(root).values ?? {});
    const step = await runBkModelStep(await directStepContext(root, narrator, { signal }), {
        module: pcSuggestModule,
        ctx: { persona, prose, allowNames: persona?.name ? [persona.name] : [], limits: narrator?.limits ?? null },
        binding: narrator?.binding ?? null,
        generate: narrator?.generate ?? null,
        namespace: `bk-pc-suggest:${createHash('sha256').update(canonicalJson(persona)).digest('hex').slice(0, 16)}`,
    });
    const value = step.value;
    const archetype = ARCHETYPES[value?.archetype] ? value.archetype : pcSuggestModule.fallback({ persona }).archetype;
    return {
        archetype,
        label: ARCHETYPES[archetype].label,
        reasons: Array.isArray(value?.reasons) ? value.reasons.slice(0, 3) : [],
        source: step.source === 'fallback' ? 'code' : 'model',
        ...(step.source === 'fallback' ? stepFailure(step, narratorReason, narratorDetail) : {}),
    };
}

// Mine Generate: the browser's current connection only, proven by the
// account and settings revision it acknowledged before sending.
async function activeNarrator(directories, active, handle) {
    if (active.account !== handle) throw new StoreError(409, 'account_changed', 'You signed in to another account. Reload Boxes & Kitties and try again.');
    if (narratorOverride) return { ...narratorOverride, routes: null };
    const settings = accountSettings(directories);
    if (!connectionConfigured(settings, { kind: 'active' })) throw new StoreError(409, 'no_connection', 'Connect a model first: Generate uses your current connection.');
    const modules = await generationModules();
    if (modules.version.getSettingsRevision(settings) !== active.settingsRevision) {
        throw new StoreError(409, 'active_settings_ack_stale', 'Your connection settings changed on another device. Try again.');
    }
    try {
        const binding = captureNarrator(modules, directories, { kind: 'active' }, settings);
        return { binding, generate: modules.service.runChatProfile, directories, limits: connectionLimits(modules.profiles, directories, binding, settings), routes: null };
    } catch (error) {
        throw new StoreError(502, 'no_connection', failureDetail(error) || 'The current connection is not ready.');
    }
}

export async function generateSetupField(accountRoot, directories, body, handle, { signal = null } = {}) {
    const root = await ready(accountRoot);
    if (!directories?.root) throw new StoreError(409, 'no_connection', 'Connect a model first: Generate uses your current connection.');
    const narrator = await activeNarrator(directories, body.active, handle);
    const ctx = {
        field: body.field,
        values: body.values ?? {},
        options: body.options ?? [],
        prose: proseFor(null, readSettings(root).values ?? {}),
        limits: narrator.limits ?? null,
    };
    const step = await runBkModelStep(await directStepContext(root, narrator, { signal }), {
        module: setupFieldModule,
        ctx,
        binding: narrator.binding ?? null,
        generate: narrator.generate ?? null,
        namespace: `bk-setup-field:${createHash('sha256').update(canonicalJson({ ...ctx, nonce: newId() })).digest('hex').slice(0, 16)}`,
    });
    if (step.source !== 'model' || typeof step.value !== 'string') {
        const detail = step.detail || failureDetail(step.errors?.join(', ')) || 'the model did not reply';
        throw new StoreError(/no reply within/.test(detail) ? 504 : 502, 'generate_failed', detail);
    }
    return { field: body.field, value: step.value, source: 'model' };
}

/**
 * Player-requested AI Story so far draft. Reads only played turns, the
 * opening, journal notes and revealed facts, never the sealed world plan,
 * and writes nothing until the player explicitly accepts the draft.
 */
export async function draftStorySummary(accountRoot, id, { signal = null } = {}) {
    const root = await ready(accountRoot);
    const key = streamKey(root, id);
    if (storySummaryDrafts.has(key)) {
        throw new StoreError(409, 'summary_busy', 'A Story so far is already being written.');
    }
    const loaded = openLive(root, id);
    if (loaded.state.status !== 'active') {
        throw new StoreError(409, 'campaign_ended', 'That adventure has already ended.');
    }
    if ((runner.liveFor(key) && needsJob(loaded.state)) || isOpeningPending(root, id, loaded.state)) {
        throw new StoreError(409, 'campaign_busy', 'Wait for the current turn to finish before writing a Story so far with AI.');
    }
    const world = readWorld(loaded.dir);
    const input = storySummaryInput(loaded.state, world);
    if (!input.story) {
        throw new StoreError(409, 'summary_empty', 'Play the opening first: there is no story to summarise yet.');
    }
    const baseFingerprint = storySummaryFingerprint(loaded.state);
    const { narrator, reason: narratorReason, detail: narratorDetail } = await resolveNarrator(root, 'summary');
    if (!narrator) {
        if (narratorReason === 'offline_mode') {
            throw new StoreError(409, 'offline_mode', 'Offline preview is on. Turn it off in Storyteller settings to write a Story so far with AI.');
        }
        const why = failureDetail(narratorDetail);
        throw new StoreError(409, 'no_connection', why
            ? `Write with AI needs a Storyteller model (${why}). Pick one in Connections.`
            : 'Write with AI needs a Storyteller model. Pick one in Connections.');
    }

    storySummaryDrafts.add(key);
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', onAbort, { once: true });
    }
    const unregister = runner.registerAbortable(campaignJobKey(root, id), controller);
    try {
        const persona = personaFor(loaded.state, world, readPersona(loaded.dir), loaded.campaign?.keepsakes);
        const ctx = {
            campaign: loaded.campaign,
            persona,
            story: input.story,
            journal: input.journal,
            facts: input.facts,
            prose: proseFor(loaded.state, readSettings(root).values ?? {}),
            storyLanguage: readSettings(root).values?.storyLanguage ?? null,
            limits: narrator.limits ?? null,
        };
        let step;
        try {
            step = await runBkModelStep(
                await directStepContext(root, narrator, {
                    signal: controller.signal,
                    checkFence: () => isCampaignFenced(root, id),
                }),
                {
                    module: storySummaryModule,
                    ctx,
                    binding: narrator.binding ?? null,
                    generate: narrator.generate ?? null,
                    namespace: `bk-summary:${id}:${loaded.state.seq}:${newId()}`,
                },
            );
        } catch (error) {
            if (signal?.aborted || controller.signal.aborted || isCampaignFenced(root, id) || error?.name === 'AbortError') {
                throw new StoreError(409, 'generation_stopped', 'Stopped. Your Story so far is unchanged.');
            }
            throw error;
        }
        if (signal?.aborted || controller.signal.aborted || isCampaignFenced(root, id)) {
            throw new StoreError(409, 'generation_stopped', 'Stopped. Your Story so far is unchanged.');
        }
        if (step.source === 'fallback' || typeof step.value !== 'string' || !step.value.trim()) {
            const why = step.detail || failureDetail(step.errors?.join(', ')) || 'the model did not reply';
            throw new StoreError(
                /no reply within/.test(why) ? 504 : 502,
                'summary_failed',
                `The Storyteller could not write a Story so far (${why}). Your Story so far is unchanged.`,
            );
        }
        const latest = openLive(root, id);
        if (latest.state.status !== 'active') {
            throw new StoreError(409, 'campaign_ended', 'That adventure has already ended. Your Story so far is unchanged.');
        }
        if (storySummaryFingerprint(latest.state) !== baseFingerprint) {
            throw new StoreError(409, 'summary_stale', 'The story moved on while that summary was written. Your Story so far is unchanged; write it again to include the latest turns.');
        }
        const modelLabel = step.route?.label
            || (narrator.routes?.summary || narrator.routes?.story)?.candidates?.find(candidate => candidate.binding)?.label
            || null;
        return {
            draft: {
                text: step.value,
                throughTurn: input.throughTurn,
                fingerprint: baseFingerprint,
            },
            model: modelLabel,
        };
    } finally {
        if (signal) signal.removeEventListener('abort', onAbort);
        controller.abort();
        unregister();
        storySummaryDrafts.delete(key);
    }
}

/**
 * Commit a player-accepted AI Story so far. Refuses stale drafts so an older
 * summary never overwrites newer turns or changes outcomes.
 */
export async function acceptStorySummary(accountRoot, id, body) {
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id, { write: true });
        if (loaded.state.status !== 'active') {
            throw new StoreError(409, 'campaign_ended', 'That adventure has already ended.');
        }
        const key = streamKey(root, id);
        if ((runner.liveFor(key) && needsJob(loaded.state)) || isOpeningPending(root, id, loaded.state)) {
            throw new StoreError(409, 'campaign_busy', 'Wait for the current turn to finish before updating Story so far.');
        }
        const world = readWorld(loaded.dir);
        const currentInput = storySummaryInput(loaded.state, world);
        const currentFingerprint = storySummaryFingerprint(loaded.state);
        if (body.throughTurn !== currentInput.throughTurn || (body.fingerprint && body.fingerprint !== currentFingerprint)) {
            throw new StoreError(409, 'summary_stale', 'The story moved on while that summary was written. Your Story so far is unchanged; write it again to include the latest turns.');
        }
        const text = parseStorySummary(body.text);
        if (!text) {
            throw new StoreError(400, 'bad_summary', 'Write a non-empty summary before saving.');
        }
        const state = commitEvents(
            root,
            id,
            loaded.state,
            [{ type: 'summary.updated', turn: loaded.state.turn, data: { text, throughTurn: currentInput.throughTurn, source: 'model' } }],
            { at: now(), campaign: loaded.campaign },
        );
        const view = viewOf(root, id, { ...loaded, state }, world);
        publish(root, id, { type: 'state', view });
        return view;
    });
}

export async function listNotes(accountRoot) {
    const root = await ready(accountRoot);
    return { notes: listNotePresets(root), limits: { maxNotes: MAX_NOTE_PRESETS, text: Number.isFinite(PERSONA_CAPS.campaignNotes) ? PERSONA_CAPS.campaignNotes : null } };
}

export async function createNote(accountRoot, body) {
    const root = await ready(accountRoot);
    const name = sanitiseText(body.name, { max: 60 }).trim();
    const text = sanitiseText(body.text, { max: PERSONA_CAPS.campaignNotes }).trim();
    if (!name) throw new StoreError(400, 'bad_note', 'Give the note a name.');
    if (!text) throw new StoreError(400, 'bad_note', 'Write something in the note.');
    return withLock(`${root}:bk-notes`, () => {
        if (listNotePresets(root).length >= MAX_NOTE_PRESETS) {
            throw new StoreError(409, 'too_many_notes', `You can keep up to ${MAX_NOTE_PRESETS} saved notes. Delete one first.`);
        }
        const note = {
            id: newId(),
            name,
            text,
            personaId: typeof body.personaId === 'string' ? body.personaId : null,
            scenarioId: typeof body.scenarioId === 'string' ? body.scenarioId : null,
            createdAt: now(),
        };
        writeNotePreset(root, note);
        return { status: 201, body: { note } };
    });
}

export async function deleteNote(accountRoot, id) {
    const root = await ready(accountRoot);
    return withLock(`${root}:bk-notes`, () => {
        removeNotePreset(root, id);
        return { removed: true, id };
    });
}

export async function campaignPortrait(accountRoot, id) {
    const root = await ready(accountRoot);
    assertCampaignId(id);
    const dir = campaignDir(root, id);
    const persona = readPersona(dir);
    const name = persona?.portrait;
    const bytes = name ? readCampaignAsset(dir, name) : null;
    if (!bytes) throw new StoreError(404, 'no_portrait', 'This campaign has no player portrait.');
    const extension = name.split('.').pop();
    return { bytes, mime: extension === 'webp' ? 'image/webp' : extension === 'png' ? 'image/png' : 'image/jpeg' };
}

// A kamige's ruling leaves without what its answers are worth.
export function publicRuling(ruling, view) {
    return ruling && view.kamige ? { ...ruling, effects: publicKamigeEffects(ruling.effects) } : ruling ?? null;
}

// What using or buying an item did, with the same care.
export function publicOutcome(outcome, view) {
    return outcome?.effects && view.kamige ? { ...outcome, effects: publicKamigeEffects(outcome.effects) } : outcome ?? null;
}

// The events that make a just-begun run playable: party, frozen powers, the
// house GM in the story and the template opening.
function firstPlayableEvents(created, world, { frozenPowers, companion = null, persona = null, cast = null, sheetFields = null, levels = null, carried = null, at }) {
    const loaded = { dir: created.dir, campaign: created.campaign, state: created.state, seed: created.seed };
    const game = { ...gameFor(loaded, world, at), persona, carried, guest: cast?.members?.[0]?.name };
    const leads = (cast?.members ?? []).filter(member => member.role === 'starter');
    // The persona sheet's words (plan 8.4); its numbers are already in the first sheet.
    const sheet = sheetFields && !created.state.sheetPack ? [{ type: 'sheet.enabled', turn: 0, data: { ...sheetTerms(), source: 'begin', kind: sheetFields.kind, sheet: sheetFields } }] : [];
    const enabled = created.state.adventure ? [] : [{ type: 'adventure.enabled', turn: 0, data: { ...adventureTerms(), source: 'begin' } }];
    enabled.push(...kamigeBeginEvents(created.state, game));
    const runs = name => !kamigeOf(world) || kamigeOf(world).systems?.[name] === true;
    if (!created.state.trade && runs('trading')) enabled.push({ type: 'trade.enabled', turn: 0, data: tradeSetup(created.state, game, tradeTerms(), 'begin') });
    enabled.push(...sheet);
    // Levelling (plan 9.8): on unless Setup turned it off, at the chosen pace.
    if (levels?.enabled && runs('levels') && !created.state.levels) {
        const levelling = { type: 'levels.enabled', turn: 0, data: levelsEnabledData({ pace: levels.pace, startLevel: levels.startLevel, source: 'begin' }) };
        enabled.push(...withLevelEvents(tm.applyPreview(created.state, enabled, at), [levelling], { tierId: game.tierId, draw: () => 1, at }).events);
    }
    const joined = [
        ...enabled,
        ...puzzleAuthorEvents(tm.applyPreview(created.state, enabled, at), game),
        ...beginEvents(created.state, game, { frozenPowers, companion, leads }),
    ];
    const gm = created.campaign.frozen?.gm;
    if (gm?.asNpc || (gm && kamigeOf(world)?.gm)) {
        joined.push({ type: 'avatar.joined', turn: 0, data: { avatar: createAvatar(gm, { tierId: game.tierId, genreId: genreFor(game.genreId).id }) } });
    }
    return [...joined, ...tm.openingEvents(tm.applyPreview(created.state, joined, at), game)];
}

// A run published by an older build with only its first batch gets the rest now.
function completeBegunRun(root, id) {
    const loaded = loadCampaign(root, id);
    const { state, campaign, dir } = loaded;
    if (state.seq !== 1 || state.status !== 'active' || state.opening) return false;
    const saved = readJson(path.join(dir, 'powers.json'), null, { optional: true });
    if (!Array.isArray(saved?.cards)) return false;
    const frozenPowers = { cards: saved.cards, hash: saved.hash, budget: saved.budget, notes: saved.clampNotes ?? [] };
    const at = now();
    const events = firstPlayableEvents(loaded, readWorld(dir), { frozenPowers, companion: campaign.frozen?.gm?.companion ?? null, persona: readPersona(dir), cast: readCampaignCast(dir), at });
    commitEvents(root, id, state, events, { at, campaign });
    return true;
}

export async function beginCampaign(accountRoot, body) {
    const root = await ready(accountRoot);
    const entry = scenarioEntry(root, body.scenarioId);
    if (!entry) throw new StoreError(404, 'unknown_scenario', 'No scenario has that id.');
    if (!entry.world) throw new StoreError(409, 'world_not_ready', 'This scenario needs its world built first.');
    const powersDraftId = body.powersDraftId ?? null;
    // The setup that holds the powers or the character sheet is used up by Begin.
    const claimed = [...new Set([powersDraftId, body.sheetDraftId].filter(Boolean))];
    const claim = claimed.length
        ? await withLock(draftLockKey(root), () => claimBeginDrafts(root, claimed.map(id => requireDraft(root, id))))
        : null;
    try {
        const result = await beginWith(root, body, withMemberPowers(root, powersDraftId, entry), {
            powersDraftId,
            worldInput: prebuiltInput(root, body.scenarioId),
            assertSetup: claim ? () => assertBeginClaim(root, claim, powersDraftId, { scenarioId: body.scenarioId, powersRevision: body.powersRevision }) : null,
        });
        if (claim) await consumeBeginClaim(root, claim);
        return result;
    } finally {
        releaseBeginClaim(claim);
    }
}

// One Begin at a time owns a draft: a second Begin for the same draft is
// refused, and the draft is consumed only at the revision Begin published.
// A claim also covers the builds its drafts play, lent drafts too, until the game is noted.
const beginClaims = new Set();

function claimBeginDrafts(root, drafts) {
    const keys = drafts.map(draft => `${root}:${draft.id}`);
    if ([...beginClaims].some(claim => claim.keys.some(key => keys.includes(key)))) {
        throw new StoreError(409, 'begin_in_progress', 'This adventure is already starting.');
    }
    const claim = { keys, builds: drafts.flatMap(draft => draft.build?.id ? [`${root}:${draft.build.id}`] : []), revisions: Object.fromEntries(drafts.map(draft => [draft.id, draft.revision])) };
    beginClaims.add(claim);
    return claim;
}

function releaseBeginClaim(claim) {
    beginClaims.delete(claim);
}

// Runs inside the publication lock, just before the campaign is created.
function assertBeginClaim(root, claim, powersDraftId, { scenarioId = null, powersRevision = null } = {}) {
    for (const [draftId, revision] of Object.entries(claim.revisions)) {
        if (readDraft(root, draftId)?.revision !== revision) {
            throw new StoreError(409, 'stale_revision', 'This setup changed while the adventure was starting. Review it and try again.');
        }
    }
    const powers = powersDraftId ? readDraftPowers(root, powersDraftId) : null;
    if (powers?.status === 'compiling') {
        throw new StoreError(409, 'powers_compiling', 'Your powers are still being written. Try again when they are ready.');
    }
    // The sheet shown at Begin must be this scenario's, at the revision the player accepted.
    if (powersDraftId && ((scenarioId && readDraft(root, powersDraftId)?.scenarioId !== scenarioId)
        || (Number.isInteger(powersRevision) && powers?.revision !== powersRevision))) {
        throw new StoreError(409, 'powers_changed', 'Your powers changed or belong to another scenario. Review them and try again.');
    }
}

function consumeBeginClaim(root, claim) {
    return withLock(draftLockKey(root), () => {
        for (const [draftId, revision] of Object.entries(claim.revisions)) {
            for (const key of [powersJobKey(root, draftId), sheetJobs.jobKey(root, draftId)]) {
                const job = runner.liveFor(key);
                if (job) job.abandoned = true;
            }
            if (readDraft(root, draftId)?.revision === revision) removeDraft(root, draftId);
        }
    });
}

// What Begin reads before it takes the account lock: the difficulty, the
// character, the Game Master, the powers and the invited cast. Nothing is written.
async function beginInputs(root, body, entry, powersDraftId = null, { fromBuild = false, people = null, copyId = null } = {}) {
    const tierId = body.tier ?? entry.scenario.recommendedTier;
    const lengthId = body.length ?? entry.scenario.length;
    const tier = TIERS[tierId];
    const length = LENGTHS[lengthId];
    if (!tier) throw new StoreError(400, 'bad_tier', 'Choose a difficulty from the list.');
    if (!length) throw new StoreError(400, 'bad_length', 'Choose a length from the list.');
    const snapshot = body.persona ? await personaSnapshotFor(root, body.persona) : null;
    let sheet;
    // A ready persona sheet, checked again here, or the archetype route (plan 8.4).
    const { checked, fields: sheetFields } = sheetJobs.forBegin(root, body, tierId);
    try {
        const named = snapshot ? { ...body.character, name: snapshot.persona.name.slice(0, 200) } : body.character;
        if (checked.kind === 'persona') {
            sheet = buildCharacter({ name: named?.name, look: named?.look, attributes: checked.attributes, training: checked.training }, tierId, { trainingPoints: trainingPointsFor(checked) });
        } else {
            sheet = buildCharacter(named, tierId);
        }
    } catch (error) {
        if (error instanceof CharacterError) throw new StoreError(400, error.code, error.message);
        throw error;
    }
    const genre = genreFor(entry.scenario.genre);
    const signatureId = genre.mechanics?.signatureRule ?? 'none';
    const intensity = body.intensity ?? entry.scenario.content?.intensity ?? genre.content.defaultIntensity;
    checkIntensity(genre.id, intensity);
    const title = entry.world.public?.title || entry.scenario.title;
    let companion = body.companion ?? null;
    if (companion !== null && !GM_MEMBER_IDS.includes(companion)) {
        throw new StoreError(400, 'bad_companion', 'Choose Beau or Bella to join you, or no one.');
    }
    const { frozen: powers, saved: savedPowers } = powersForBegin(root, powersDraftId, tierId, entry.scenario.genre, body.powers);
    const gmPack = await gmPackFor(root, body.gm ?? DEFAULT_GM_ID);
    const faces = houseFaces(entry.world);
    const occupied = gmIsStoryFace(entry.world, gmPack);
    const inStory = body.gmInStory === true && !occupied;
    if (faces.some(person => person.houseFace === companion)) companion = null;
    // A house GM in the story also fights beside you; its fall in battle is its death in the story.
    if (inStory && companion === null && GM_MEMBER_IDS.includes(gmPack.id)) companion = gmPack.id;
    const castSelectionRef = body.castSelection && typeof body.castSelection === 'object'
        ? body.castSelection
        : (typeof body.castSelectionId === 'string' && body.castSelectionId ? { id: body.castSelectionId } : null);
    let frozenCast = { manifest: null, assets: [] };
    let castSelection = null;
    if (castSelectionRef?.id) {
        let selection;
        try {
            selection = getCastSelection(root, castSelectionRef.id);
        } catch (error) {
            if (people && error?.code === 'unknown_cast_selection') throw lostCastError();
            throw error;
        }
        castSelection = selection;
        if (castSelectionRef.revision !== undefined && Number(castSelectionRef.revision) !== selection.revision) {
            throw new StoreError(409, 'stale_cast_selection', 'Your invited character selection changed. Review it and try again.');
        }
        if (castSelectionRef.manifestHash && castSelectionRef.manifestHash !== selection.manifestHash) {
            throw new StoreError(409, 'stale_cast_selection', 'Your invited character selection changed. Review it and try again.');
        }
        const directories = directoriesFor(root);
        if (selection.items.length > 0 && directories) {
            try {
                frozenCast = await buildFrozenCast(selection, directories, {
                    at: now(),
                    checkIdentity: faces.length ? (card, name) => {
                        const person = faces.find(face => sameHouseFace(face, { id: homeHouseFace(card), name }, { byName: true }));
                        if (person) throw new StoreError(409, 'duplicate_house_face', `${person.name} is already in this story.`);
                    } : undefined,
                });
            } catch (error) {
                if (!people || !(error instanceof StoreError) || error.code === 'duplicate_house_face') throw error;
                throw await unreadableCastError(people, selection.items, directories, entry.scenario.spoilerSealed === true);
            }
        }
    }
    // A kamige begins with everybody its story needs, each on their own card, or not at all.
    if (people) assertBeginCast(people, { selection: castSelection, manifest: frozenCast.manifest, copyId, sealed: entry.scenario.spoilerSealed === true });
    // Setup's levelling choices (plan 9.8): Simple Mode and Surprise Me send none and take the
    // defaults. A campaign from Setup always starts at level 1; only a build may start higher.
    const chosen = normaliseLevelChoices(body.levels, lengthId);
    const levels = fromBuild ? chosen : { ...chosen, startLevel: 1 };
    const gmSource = inStory && gmPack.kind === 'custom' ? readGmSource(root, gmPack.id) : null;
    return { tierId, lengthId, tier, length, snapshot, sheet, sheetFields, levels, signatureId, intensity, title, companion, powers, savedPowers, gmPack, gmSource, inStory, frozenCast, castSelection, people };
}

// A campaign's frozen terms and first state, from Begin's inputs and the account's settings. Nothing is written.
function campaignTerms(root, body, entry, inputs) {
    const { tierId, lengthId, tier, length, snapshot, sheet, signatureId, intensity, title, companion, powers, gmPack, inStory, frozenCast } = inputs;
    const world = fitIntensity(clone(entry.world), entry.scenario, intensity);
    if (inputs.people) followBeginCast(world, inputs.people, frozenCast.manifest);
    const voices = entry.workroomVoices;
    const storyGenders = voices ? workroomStoryGenders(homeStoryGenders(root), body.storyGenders) : null;
    if (storyGenders) layOutWorkroomWorld(world, storyGenders, voices);
    const accountSettingsValues = readSettings(root).values ?? {};
    const accountCustomPrompt = accountSettingsValues.customPrompt ?? '';
    const customPrompt = normaliseCustomPrompt(
        body.customPrompt !== undefined ? body.customPrompt : accountCustomPrompt,
        CUSTOM_PROMPT_MAX_CHARS,
    );
    const personaMode = body.personaMode !== undefined || body.writeForPlayer !== undefined
        ? personaModeOf(body.personaMode !== undefined ? body : { writeForPlayer: body.writeForPlayer })
        : personaModeOf(accountSettingsValues);
    const writeForPlayer = personaMode !== 'off';
    const prose = (() => {
        if (typeof body.prose?.groundedInlineText === 'string' && body.prose.groundedInlineText.length > GROUNDED_INLINE_TEXT_MAX) {
            throw new StoreError(400, 'bad_prose', `Grounded Prose instructions must be ${GROUNDED_INLINE_TEXT_MAX} characters or fewer.`);
        }
        return normaliseProseSettings(body.prose, accountSettingsValues.prose);
    })();
    const savedToneDefaults = normaliseToneInstructionDefaults(accountSettingsValues.toneInstructionDefaults);
    const storyBase = body.story?.toneInstructions !== undefined
        ? STORY_DEFAULTS
        : { ...STORY_DEFAULTS, toneInstructions: savedToneDefaults };
    const story = normaliseStorySettings(body.story, storyBase);
    const tropeGuard = normaliseTropeGuardSettings(body.tropeGuard, accountSettingsValues.tropeGuard);
    const useArtPacksExplicit = typeof body.useArtPacks === 'boolean';
    const autoArtExplicit = Boolean(body.autoArt && typeof body.autoArt === 'object' && !Array.isArray(body.autoArt));
    const useArtPacks = useArtPacksExplicit
        ? body.useArtPacks
        : accountSettingsValues.useArtPacks !== false;
    const matchGmOutfitToGenre = typeof body.matchGmOutfitToGenre === 'boolean'
        ? body.matchGmOutfitToGenre
        : accountSettingsValues.matchGmOutfitToGenre !== false;
    const autoArt = autoArtExplicit
        ? normaliseAutoArtSettings(body.autoArt)
        : normaliseAutoArtSettings(accountSettingsValues.autoArt);
    // A world of the player's own uses the open table rules, no style pack, and the classic Game Master look.
    const custom = entry.scenario.genre === OPEN_TABLE_ID;
    const wardrobeGenre = custom ? null : resolveWardrobeGenre({
        genre: entry.scenario.genre,
        secondaryGenre: entry.scenario.secondaryGenre ?? null,
        locked: entry.scenario.source !== 'custom',
        title: entry.scenario.title ?? title,
        pitch: entry.scenario.pitch ?? world?.public?.pitch ?? '',
    });
    const host = hostMissing(world, gmPack.id);
    if (host) {
        throw new StoreError(409, 'kamige_game_master', `${host} is one of the people in this story. Choose ${host} as your Game Master to begin.`);
    }
    const frozen = {
        ...rulesTerms(),
        ...rulesPromptTerms(),
        schema: 2,
        worldMode: custom ? 'custom' : 'pack',
        rulesKit: entry.scenario.genre,
        stylePack: custom ? null : entry.scenario.genre,
        tier: tierId,
        length: lengthId,
        genre: entry.scenario.genre,
        secondaryGenre: custom ? null : (entry.scenario.secondaryGenre ?? null),
        wardrobeGenre,
        signature: signatureId,
        content: { intensity },
        scenario: {
            id: entry.scenario.id, source: entry.scenario.source, hash: scenarioHash(entry.scenario),
            ...(entry.scenario.source === 'build' && bundledStoryBook(entry.scenario.basedOn) ? { basedOn: entry.scenario.basedOn } : {}),
        },
        ...(storyGenders ? { storyGenders } : {}),
        gm: gmSnapshot(gmPack, { asNpc: inStory, companion }),
        battleRules: battleTerms(),
        powersHash: powers.hash,
        persona: snapshot ? personaTerms(snapshot.persona) : null,
        ...(frozenCast.manifest ? {
            cast: {
                count: frozenCast.manifest.members.length,
                starters: frozenCast.manifest.members.filter(m => m.role === 'starter').map(m => m.id),
                manifestHash: frozenCast.manifest.manifestHash,
            },
        } : {}),
        lore: normalizeLoreConfig(body.lore),
        webSearch: normalizeWebSearchMode(readSettings(root).values?.webSearch),
        views: Object.fromEntries(TRACKER_VIEWS.map(id => [id, body.views?.[id] !== false])),
        limits: {
            rerollsPerTurn: tier.rerollsPerTurn,
            rerollsPerCampaign: campaignBudget(tier, lengthId),
            secondWinds: tier.secondWinds,
            turnCap: length.turnCap,
            speech: { maxChars: SPEECH_MAX_CHARS },
            customPromptMaxChars: CUSTOM_PROMPT_MAX_CHARS,
            hardRulesLocked: true,
        },
    };
    const initialState = createInitialState({
        sheet,
        world,
        tierId,
        lengthId,
        customPrompt,
        writeForPlayer,
        personaMode,
        prose,
        story,
        tropeGuard,
        useArtPacks,
        matchGmOutfitToGenre,
        autoArt,
    });
    if (useArtPacksExplicit || autoArtExplicit) {
        initialState.table.artOverrides = {
            ...(useArtPacksExplicit ? { useArtPacks: true } : {}),
            ...(autoArtExplicit ? { autoArt: true } : {}),
        };
    }
    if (custom) {
        initialState.register = emptyCampaignRegister();
        for (const member of frozenCast.manifest?.members ?? []) {
            if (!member?.id || !member.name) continue;
            initialState.register.people[member.id] = { id: member.id, name: String(member.name).slice(0, 60), role: '', look: '', manner: '', where: null, main: true };
        }
    }
    return { world, frozen, initialState, autoArt };
}

// What a campaign record keeps beside its terms: the build it came from, the
// input its world was laid out over, and the build's Bible, keepsakes and opening direction.
function campaignNotes(build, worldInput, world, { sheet, frozenCast, gmSource = null }) {
    return {
        builtFrom: build ? { buildId: build.id, version: build.version } : null,
        worldInput,
        bible: campaignBible(build?.bible),
        openingDirection: campaignOpeningDirection(build?.direction),
        keepsakes: campaignKeepsakes(build?.keepsakes, {
            player: sheet.name,
            ally: (world.sealed?.allies ?? []).find(ally => Number(ally.joinsAct) === 1)?.name ?? null,
            members: frozenCast.manifest?.members,
            linkedPeople: houseFaces(world),
            gm: world.sealed?.kamige?.gm ?? null,
            gmSource,
        }),
    };
}

async function beginWith(root, body, entry, { powersDraftId = null, assertSetup = null, build = null, worldInput = null } = {}) {
    const inputs = await beginInputs(root, body, entry, powersDraftId, { fromBuild: Boolean(build), people: build?.people ?? null, copyId: build?.cast?.id ?? null });
    const { tierId, snapshot, title, companion, powers, savedPowers, frozenCast, castSelection } = inputs;
    const at = now();
    return withLock(accountLockKey(root), async () => {
        const register = readRegister(root) ?? emptyRegister();
        if (countActive(register) >= MAX_ACTIVE_CAMPAIGNS) {
            throw new StoreError(409, 'too_many_active', `Finish or forfeit a campaign first: ${MAX_ACTIVE_CAMPAIGNS} can be open at once.`);
        }
        assertSetup?.();
        if (castSelection) {
            // The invited cast was frozen before the awaits above; it must still be that selection.
            let current = null;
            try {
                current = getCastSelection(root, castSelection.id);
            } catch {
                current = null;
            }
            if (current?.revision !== castSelection.revision || current?.manifestHash !== castSelection.manifestHash) {
                throw new StoreError(409, 'stale_cast_selection', 'Your invited character selection changed. Review it and try again.');
            }
        }
        const { world, frozen, initialState, autoArt } = campaignTerms(root, body, entry, inputs);
        // A kamige build chooses how its meters start out; the Bonds page can change it.
        if (build?.exactMeters) initialState.table.exactMeters = true;
        const created = createCampaign(root, {
            title, frozen, world, initialState, at,
            ...campaignNotes(build, worldInput, world, inputs),
            persona: snapshot?.persona ?? null,
            cast: frozenCast.manifest,
            assets: [...(snapshot?.assets ?? []), ...(frozenCast.assets ?? [])],
            powers: {
                tier: tierId,
                genreId: entry.scenario.genre,
                budget: powers.budget,
                cards: powers.cards,
                hash: powers.hash,
                clampNotes: powers.notes,
                typed: savedPowers?.typed ?? '',
                compiles: powerCompilesUsed(savedPowers),
                source: savedPowers?.source ?? (body.powers ? 'custom' : 'fit'),
                sources: savedPowers?.sources ?? null,
                frozenAt: at,
            },
            // The party, powers and opening land before the folder is published,
            // so a new adventure is never visible without its first playable state.
            firstEvents: staged => firstPlayableEvents(staged, world, { frozenPowers: powers, companion, persona: snapshot?.persona ?? null, cast: frozenCast.manifest, sheetFields: inputs.sheetFields, levels: inputs.levels, carried: carriedInto(root, entry.scenario.id, world), at }),
        });
        if (world.sealed?.kamige) markTold(root, entry.scenario.id);
        chatroom.begin(created.dir, body.chatroom, build?.chatroom);
        if (world.sealed?.kamige) await writeCampaignLook(root, created.id, kamigeLook(root));
        if (snapshot) rememberPersona(root, snapshot.persona.personaId);
        if (castSelection) deleteCastSelection(root, castSelection.id);
        const prepared = await withLock(campaignLockKey(root, created.id), () => {
            const loaded = { dir: created.dir, campaign: created.campaign, state: created.state };
            let state = created.state;
            if (workshop.copyOnBegin(root, created.id) > 0) state = loadCampaign(root, created.id).state;
            const kept = build?.opening ? keptOpening(root, created, world, build.opening, at) : null;
            if (kept?.state) state = kept.state;
            else ensureOpeningJob(root, created.id);
            // The player is told why their kept opening was not used.
            if (kept?.missing) sideNotices.set(streamKey(root, created.id), { step: 'opening', reason: 'opening_unkept', detail: kept.missing });
            const savedOpening = settingsView(readSettings(root), root).values.openingArt === true;
            const askedOpening = body.openingArt && typeof body.openingArt === 'object'
                ? body.openingArt
                : (savedOpening ? { background: true, gm: true } : null);
            const openingArt = askedOpening
                ? {
                    background: askedOpening.background === true,
                    gm: askedOpening.gm === true && !isBundledGm(created.campaign?.frozen?.gm),
                }
                : undefined;
            scheduleOpeningArt(root, created.id, openingArt, autoArt);
            return { loaded: { ...loaded, state }, needsUpgrade: Boolean(state.opening && state.opening.source !== 'template') };
        });
        // A built opening is already committed, so its first menu asks the model here, outside the lock.
        if (prepared.needsUpgrade) {
            await upgradeLiveOffer(root, created.id, prepared.loaded, world);
        }
        return withLock(campaignLockKey(root, created.id), () => {
            const fresh = openLive(root, created.id);
            const view = viewOf(root, created.id, fresh, world);
            return { status: 201, body: { campaignId: created.id, state: view.state, campaign: view } };
        });
    });
}

// A kamige opens on the Classic VN look at both sizes (plan 1.2). It is the
// game's own look from then on, so Table Studio changes or clears it as usual.
// The player's own text settings come along.
function kamigeLook(root) {
    const { overrides, phoneOverrides } = safeUi(readSettings(root).ui);
    const reading = ({ type = {} }) => {
        const kept = Object.fromEntries(['font', 'size', 'lineHeight'].filter(key => Object.hasOwn(type, key)).map(key => [key, type[key]]));
        return Object.keys(kept).length ? { type: kept } : {};
    };
    return checkUi({ desktopPreset: 'classic-adv', phonePreset: 'classic-adv', overrides: reading(overrides), phoneOverrides: reading(phoneOverrides) });
}

// A build's kept opening, word for word, in place of the template one, when
// it shows every main character the opening must (the written opening's own
// check): { state }. Otherwise { missing } names who it left out, and the
// opening is written as for any campaign.
function keptOpening(root, created, world, text, at) {
    const loaded = loadCampaign(root, created.id);
    const cast = readCampaignCast(loaded.dir);
    const { openingCast } = openingContext({ ...loaded, world, persona: readPersona(loaded.dir), cast, accountSettings: readSettings(root).values ?? {} }, { text });
    const missing = openingLeavesOut(text, openingCast);
    if (missing.length) return { missing: namesList(missing) };
    const event = { type: 'opening.narrated', turn: loaded.state.turn, data: { narration: text, source: 'build' } };
    return { state: commitEvents(root, created.id, loaded.state, [event], { at, campaign: loaded.campaign }) };
}

const PREMISE_CAPS = Object.freeze({ setting: 300, playerRole: 200, objective: 200, threat: 200 });

/** Rows of one kind: kamige when asked for, otherwise campaigns. */
function ofKind(rows, kind) {
    return rows.filter(row => (row.kind === 'kamige') === (kind === 'kamige'));
}

function homeStoryGenders(root) {
    const account = root ? path.dirname(root) : undefined;
    return Object.fromEntries(WORKROOM_PEOPLE.map(id => [id, readAssistantGender(account, id)]));
}

/** The bundled stories of one kind, as cards. A kamige's genre and warnings travel with its card. */
function bundledCards(kind, dataRoot, root = null) {
    const cardOf = ({ scenario, world, workroomVoices }) => ({
        ...scenarioCard(scenario),
        ...storyHouseFaces(world),
        art: scenarioArt(scenario, { dataRoot }),
        ...(workroomVoices ? { storyGenders: homeStoryGenders(root), storyGenreLabel: 'Slice of life' } : {}),
    });
    if (kind !== 'kamige') return Object.values(bundledScenarios().entries).map(cardOf);
    const finished = root ? finishedBefore(root) : new Set();
    return Object.values(bundledKamige().entries).map(entry => ({
        ...cardOf(entry),
        ...(finished.has(entry.scenario.id) ? { finished: true } : {}),
        kind: 'kamige',
        focus: entry.world.sealed.kamige.focus,
        genreLabel: genreFor(entry.scenario.genre).label,
        levels: genreFor(entry.scenario.genre).content.allowed,
        premise: entry.card.premise,
        description: entry.card.description,
    }));
}

/** A bundled campaign scenario or a bundled kamige. */
function storyEntry(id) {
    const kamige = bundledKamige().entries;
    return bundledEntry(id) ?? (Object.hasOwn(kamige, id) ? kamige[id] : null);
}

// A bundled scenario, or one of the player's own. A copy keeps the bundled
// world it came from for as long as its genre, premise and seeds match.
function scenarioEntry(root, scenarioId) {
    const bundled = storyEntry(scenarioId);
    if (bundled) return bundled;
    const own = readUserScenario(root, scenarioId);
    if (!own) return null;
    const base = own.prebuiltWorld ? bundledEntry(own.prebuiltWorld) : null;
    const world = base && worldShape(base.scenario) === worldShape(own) ? base.world : null;
    return { scenario: own, world };
}

// The input a bundled world was laid out over, for a bundled scenario or a copy that still uses its world.
function prebuiltInput(root, scenarioId) {
    const entry = scenarioEntry(root, scenarioId);
    if (!entry?.world) return null;
    const bundled = storyEntry(scenarioId) ?? bundledEntry(entry.scenario.prebuiltWorld);
    return bundled ? bundledWorldInput(bundled.scenario) : null;
}

// `own` is the genre the story already has: only a kamige has a kamige genre, and it keeps it.
function checkGenres(genreId, secondaryId, own = null) {
    if (!hasCampaignGenre(genreId) && !(genreId === own && hasGenre(genreId))) throw new StoreError(400, 'unknown_genre', 'Choose a genre from the list.');
    if (secondaryId !== null && (!hasCampaignGenre(secondaryId) || secondaryId === genreId)) {
        throw new StoreError(400, 'unknown_genre', 'Choose a different second genre, or none.');
    }
}

function checkIntensity(genreId, intensity) {
    if (!genreFor(genreId).content.allowed.includes(intensity)) {
        throw new StoreError(400, 'bad_intensity', 'That genre does not offer this content level.');
    }
}

function cleanPremise(premise, base = {}) {
    return Object.fromEntries(Object.entries(PREMISE_CAPS).map(([key, max]) => [key, String(premise?.[key] ?? base[key] ?? '').trim().slice(0, max)]));
}

// A scenario made in setup from a genre and four premise lines.
function madeScenario(body) {
    const genreId = body.genre;
    const secondaryId = body.secondaryGenre ?? null;
    checkGenres(genreId, secondaryId);
    const genre = genreFor(genreId);
    const intensity = body.intensity ?? genre.content.defaultIntensity;
    checkIntensity(genreId, intensity);
    return {
        schema: 'bk.scenario/1',
        id: 'draft',
        source: 'draft',
        title: String(body.title ?? '').trim().slice(0, 80) || genre.label,
        cover: null,
        genre: genreId,
        secondaryGenre: secondaryId,
        pitch: String(body.pitch ?? '').trim().slice(0, 300) || genre.pitch,
        length: 'standard',
        recommendedTier: 'alley-cat',
        content: { intensity },
        premise: cleanPremise(body.premise),
        locks: { genre: false, length: false, tier: false },
        seeds: null,
        prebuiltWorld: null,
        spoilerSealed: false,
    };
}

function draftWorld(root, draft) {
    if (!draft.worldReady) return null;
    if (draft.prebuilt) return scenarioEntry(root, draft.scenarioId)?.world ?? null;
    return readDraftWorld(root, draft.id);
}

function draftWorkroomVoices(root, draft) {
    if (draft.prebuilt) return scenarioEntry(root, draft.scenarioId)?.workroomVoices;
    // The kept layout identifies the original story, even in a draft saved before
    // Play offered its Workroom choices. It does not make the copy a bundled game.
    const id = /^bundled\|([a-z0-9-]+)$/.exec(draft.build?.input?.seed ?? '')?.[1];
    return id ? storyEntry(id)?.workroomVoices : undefined;
}

function draftView(root, draft) {
    const job = draft.worldJobId ? runner.get(draft.worldJobId) : null;
    const dataRoot = resolveArtDataRoot(root);
    const useArtPacks = readSettings(root).values?.useArtPacks !== false;
    const publicScenario = draft.surprise && !draft.surprise.ready
        ? { id: draft.scenario?.id, genre: draft.scenario?.genre, secondaryGenre: draft.scenario?.secondaryGenre }
        : {
            id: draft.scenario?.id,
            genre: draft.scenario?.genre,
            secondaryGenre: draft.scenario?.secondaryGenre,
            title: draft.scenario?.title,
            pitch: draft.scenario?.pitch,
        };
    const art = scenarioArt(publicScenario, { dataRoot, useArtPacks });
    const view = publicDraftView(draft, draftWorld(root, draft), job, art, draft.build?.chatroom ? chatroomTerms(root, draft.build.chatroom) : null);
    if (draftWorkroomVoices(root, draft)) view.draft.storyGenders = homeStoryGenders(root);
    return view;
}

function checkRevision(draft, revision) {
    if (revision !== draft.revision) {
        throw new StoreError(409, 'draft_changed', 'This setup changed on another screen. Reload it and try again.');
    }
}

// Keeps at most MAX_DRAFTS. Only untouched quick-start shells idle for
// DRAFT_IDLE_MS make room; user-authored, edited and legacy setups are never
// deleted silently.
function makeRoomForDraft(root, at = Date.now()) {
    tidyCastSelections(root, { now: at });
    const drafts = listDraftIds(root).map(id => readDraft(root, id)).filter(Boolean);
    if (drafts.length < MAX_DRAFTS) return;
    const idle = drafts
        .filter(draft => isDisposableDraft(root, draft))
        .filter(draft => !runner.liveFor(draftJobKey(root, draft.id)) && !runner.liveFor(powersJobKey(root, draft.id)) && !runner.liveFor(sheetJobs.jobKey(root, draft.id)))
        .filter(draft => at - (Date.parse(draft.updatedAt) || 0) >= DRAFT_IDLE_MS)
        .sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)));
    const surplus = drafts.length - MAX_DRAFTS + 1;
    if (idle.length < surplus) {
        throw new StoreError(409, 'too_many_drafts', `You have ${MAX_DRAFTS} setups open. Begin or delete one first; only untouched quick-start shells left idle for six hours are cleared automatically.`);
    }
    for (const draft of idle.slice(0, surplus)) removeDraft(root, draft.id, { keepForSetup: true });
}

// A Surprise Me draft: code draws the ingredients now, and one job names the
// surprise and writes its world. The browser polls the draft for the result.
function createSurpriseDraft(root, body) {
    return withLock(draftLockKey(root), () => {
        makeRoomForDraft(root);
        const gmIds = surpriseGmIds(root);
        const at = now();
        const base = {
            id: newId(),
            revision: 1,
            seed: newSeedHex(),
            worldJobId: null,
            createdAt: at,
            updatedAt: at,
        };
        const draft = drawnDraft(base, 0, surpriseOptions(body.surprise, gmIds), gmIds);
        const job = startSurpriseJob(root, draft);
        const saved = writeDraft(root, { ...draft, worldJobId: job.id });
        return { status: 201, body: { jobId: job.id, ...draftView(root, saved) } };
    });
}

// Surprise me again: the next press on the same seed, with new options if
// the player changed them. Any world for the old draw is thrown away.
export async function rerollSurprise(accountRoot, id, body) {
    const root = await ready(accountRoot);
    return withLock(draftLockKey(root), () => {
        const draft = requireDraft(root, id);
        if (!draft.surprise) throw new StoreError(409, 'not_a_surprise', 'This setup is not a surprise.');
        checkRevision(draft, body.revision);
        const gmIds = surpriseGmIds(root);
        const picked = { ...body };
        delete picked.revision;
        // A brief, its fallback choice and its setup apply to one draw only.
        const kept = { ...draft.surprise.options };
        for (const key of ['instructions', 'random', 'stock', 'setup']) delete kept[key];
        const options = Object.keys(picked).length > 0
            ? surpriseOptions({ ...kept, ...picked }, gmIds)
            : draft.surprise.options;
        dropDraftWorld(root, id);
        const next = drawnDraft({ ...draft, revision: draft.revision + 1, updatedAt: now() }, draft.surprise.roll + 1, options, gmIds);
        const job = startSurpriseJob(root, next);
        const saved = writeDraft(root, { ...next, worldJobId: job.id });
        return { status: 202, body: { jobId: job.id, ...draftView(root, saved) } };
    });
}

export async function createDraft(accountRoot, body) {
    const root = await ready(accountRoot);
    if (body.surprise !== undefined) return createSurpriseDraft(root, body);
    if (body.buildId !== undefined) return createBuildDraft(root, body.buildId, body.castSelectionId);
    let scenario;
    let prebuilt = false;
    if (body.scenarioId !== undefined) {
        const entry = scenarioEntry(root, body.scenarioId);
        if (!entry) throw new StoreError(404, 'unknown_scenario', 'No scenario has that id.');
        scenario = clone(entry.scenario);
        prebuilt = Boolean(entry.world);
    } else {
        scenario = madeScenario(body);
    }
    return withLock(draftLockKey(root), () => {
        makeRoomForDraft(root);
        const at = now();
        const draft = writeDraft(root, {
            id: newId(),
            revision: 1,
            scenarioId: body.scenarioId ?? null,
            scenario,
            seed: newSeedHex(),
            prebuilt,
            worldReady: prebuilt,
            worldInputHash: null,
            worldJobId: null,
            stockUsed: [],
            ...(body.scenarioId !== undefined ? { disposable: true } : {}),
            createdAt: at,
            updatedAt: at,
        });
        return { status: 201, body: draftView(root, draft) };
    });
}

// 'Play' on a campaign build (builder/begin.js): a setup holding its own copy
// of the build's words. A complete build's world is ready at once. Pressing
// Play again refreshes the setup an earlier Play left unbegun, so Play and
// Back never fill the setup limit; any other setup for the build goes.
async function createBuildDraft(root, buildId, invitedId = null) {
    const directories = directoriesFor(root);
    const plan = await playPlanFor(root, buildId, directories);
    const room = await playChatroom(root, directories, plan.room);
    // A sheet kept in the build (plan 8.4) is used only while its persona is unchanged.
    let sheetFits = false;
    if (plan.sheet?.sheet && plan.persona?.id === plan.sheet.personaId) {
        try {
            sheetFits = personaFingerprint((await personaSnapshotFor(root, plan.persona)).persona) === plan.sheet.personaHash;
        } catch {
            sheetFits = false;
        }
    }
    return withLock(draftLockKey(root), () => {
        // A new surprise can have replaced this one while its setup was being prepared.
        requireBuild(root, buildId);
        const drafts = listDraftIds(root).map(id => readDraft(root, id));
        const earlier = drafts.filter(draft => draft?.build?.id === buildId)
            .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
        const [kept, ...extra] = earlier;
        // Read before the earlier setups go: the player's invitations can be in one of them.
        const invited = playCast(root, { ref: plan.castRef, people: plan.people, invitedId, drafts, kept });
        for (const draft of earlier) {
            const job = runner.liveFor(draftJobKey(root, draft.id));
            if (!job) continue;
            job.abandoned = true;
            runner.abort(job.key, 'replaced');
        }
        for (const draft of extra) removeDraft(root, draft.id, { keepForSetup: true });
        if (kept) {
            dropPlayCast(root, kept, true);
            dropDraftWorld(root, kept.id);
        } else {
            makeRoomForDraft(root);
        }
        const at = now();
        const id = kept?.id ?? newId();
        if (plan.world) writeDraftWorld(root, id, plan.world);
        const draft = writeDraft(root, {
            id,
            revision: (kept?.revision ?? 0) + 1,
            scenarioId: null,
            scenario: plan.scenario,
            seed: plan.input.seed,
            prebuilt: false,
            worldReady: Boolean(plan.world),
            worldInputHash: plan.world ? plan.input.hash : null,
            worldJobId: null,
            stockUsed: [],
            build: { ...plan.play, ...invited, chatroom: room, ...(plan.people ? { people: plan.people } : {}) },
            ...(plan.levels ? { buildLevels: clone(plan.levels) } : {}),
            ...(plan.sheet && !sheetFits ? { sheetNotice: 'persona-changed' } : {}),
            disposable: true,
            createdAt: kept?.createdAt ?? at,
            updatedAt: at,
        });
        const earlierSheet = readDraftSheet(root, id);
        if (plan.sheet && !sheetFits && earlierSheet?.sheet) {
            // A sheet left from an earlier Play was made for the persona as it was then.
            writeDraftSheet(root, id, { ...earlierSheet, revision: earlierSheet.revision + 1, status: 'none', sheet: null, notes: [], updatedAt: at });
        }
        if (sheetFits) {
            writeDraftSheet(root, id, {
                revision: (earlierSheet?.revision ?? 0) + 1,
                status: 'ready',
                tier: plan.scenario.recommendedTier ?? 'alley-cat',
                personaId: plan.sheet.personaId,
                personaHash: plan.sheet.personaHash,
                section: null,
                drafts: 0,
                sheet: clone(plan.sheet.sheet),
                notes: [],
                createdAt: at,
                updatedAt: at,
            });
        }
        return { status: 201, body: draftView(root, draft) };
    });
}

export async function getDraft(accountRoot, id) {
    const root = await ready(accountRoot);
    return draftView(root, requireDraft(root, id));
}

// Changes the draft's scenario. Changing the genre or premise drops any
// pre-built world, so the world is built again from the new input.
export async function putDraft(accountRoot, id, body) {
    const root = await ready(accountRoot);
    return withLock(draftLockKey(root), () => {
        const draft = requireDraft(root, id);
        checkRevision(draft, body.revision);
        if (draft.surprise && (body.genre !== undefined || body.secondaryGenre !== undefined || body.premise !== undefined)) {
            throw sealedScenario();
        }
        const scenario = clone(draft.scenario);
        const locks = scenario.locks ?? {};
        let reshaped = false;
        if (body.genre !== undefined || body.secondaryGenre !== undefined) {
            const genreId = body.genre ?? scenario.genre;
            const secondaryId = body.secondaryGenre === undefined ? scenario.secondaryGenre ?? null : body.secondaryGenre;
            if (locks.genre && genreId !== scenario.genre) {
                throw new StoreError(409, 'locked_field', 'This scenario keeps its genre.');
            }
            checkGenres(genreId, secondaryId, scenario.genre);
            reshaped ||= genreId !== scenario.genre || secondaryId !== (scenario.secondaryGenre ?? null);
            if (genreId !== scenario.genre && !genreFor(genreId).content.allowed.includes(scenario.content?.intensity)) {
                scenario.content = { intensity: genreFor(genreId).content.defaultIntensity };
            }
            scenario.genre = genreId;
            scenario.secondaryGenre = secondaryId;
        }
        if (body.premise !== undefined) {
            const premise = cleanPremise(body.premise, scenario.premise);
            reshaped ||= canonicalJson(premise) !== canonicalJson(cleanPremise(scenario.premise));
            scenario.premise = premise;
        }
        if (body.intensity !== undefined) {
            checkIntensity(scenario.genre, body.intensity);
            scenario.content = { intensity: body.intensity };
        }
        const next = { ...draft, scenario, revision: draft.revision + 1, updatedAt: now() };
        delete next.disposable;
        if (reshaped && draft.prebuilt) {
            next.prebuilt = false;
            scenario.prebuiltWorld = null;
        }
        if (!next.prebuilt && draftWorldInput(next).hash !== draft.worldInputHash) {
            next.worldReady = false;
            next.worldInputHash = null;
            next.stockUsed = [];
            delete next.worldNotice;
            dropDraftWorld(root, id);
        }
        writeDraft(root, next);
        return draftView(root, next);
    });
}

export async function deleteDraft(accountRoot, id) {
    const root = await ready(accountRoot);
    return withLock(draftLockKey(root), () => {
        requireDraft(root, id);
        forgetDraft(root, id);
        tidyCastSelections(root);
        return { removed: true, id };
    });
}

function forgetDraft(root, id) {
    for (const key of [draftJobKey(root, id), powersJobKey(root, id), sheetJobs.jobKey(root, id)]) {
        const job = runner.liveFor(key);
        if (job) job.abandoned = true;
    }
    removeDraft(root, id);
}

/**
 * Takes a surprise kamige away that a newer one replaces, together with its setup: a setup left behind could
 * still begin a story whose build is gone. One that is being begun, or was kept or played meanwhile, stays whole:
 * whether it may go is asked again under the build's own lock, where keeping and playing are written.
 */
async function dropSurpriseBuild(accountRoot, id) {
    const root = await ready(accountRoot);
    return withLock(draftLockKey(root), async () => {
        if (!looseSurprises(root).includes(id) || [...beginClaims].some(claim => claim.builds.includes(`${root}:${id}`))) return;
        const { removed } = await deleteBuild(root, id, { only: isLooseSurprise, onRemoved: () => buildJobs.stop(root, id, 'deleted') });
        if (!removed) return;
        for (const draftId of listDraftIds(root)) if (readDraft(root, draftId)?.build?.id === id) forgetDraft(root, draftId);
        tidyCastSelections(root);
    });
}

// Starts (or joins) the worldgen job for a draft; a ready world answers at once.
export async function requestWorld(accountRoot, id, body) {
    const root = await ready(accountRoot);
    return withLock(draftLockKey(root), () => {
        const draft = requireDraft(root, id);
        checkRevision(draft, body.revision);
        if (draft.worldReady) return { status: 200, body: draftView(root, draft) };
        const live = runner.liveFor(draftJobKey(root, id));
        if (draft.surprise && (!draft.surprise.ready || live?.kind === 'scenario-surprise')) {
            // The surprise job writes the world itself once it has named it.
            const job = live ?? startSurpriseJob(root, draft);
            const next = live ? draft : writeDraft(root, { ...draft, worldJobId: job.id });
            return { status: 202, body: { jobId: job.id, ...draftView(root, next) } };
        }
        const input = draftWorldInput(draft);
        const job = live && live.input?.hash === input.hash && !live.abandoned ? live : runner.accept({
            key: draftJobKey(root, id),
            kind: 'worldgen',
            root,
            draftId: id,
            input,
            pinned: draft.build?.pinned ?? null,
            progress: { stage: 'queued', completed: 0, total: WORLDGEN_TOTAL },
        });
        if (live && live !== job) live.abandoned = true;
        const rest = { ...draft, worldJobId: job.id };
        delete rest.worldFailed;
        delete rest.disposable;
        const next = writeDraft(root, rest);
        return { status: 202, body: { jobId: job.id, ...draftView(root, next) } };
    });
}

function powersView(draft, powers) {
    const genreId = draft.scenario?.genre ?? null;
    const tier = powers?.tier ?? draft.scenario?.recommendedTier ?? 'alley-cat';
    const budget = TIERS[tier] ? budgetFor(tier) : null;
    // A code-read or stock sheet that stood in for a failed model request.
    const stockReason = (powers?.source === 'code' || powers?.source === 'fit') && Boolean(powers.reason);
    return {
        draftId: draft.id,
        revision: powers?.revision ?? 0,
        status: powers ? powers.status : 'none',
        tier,
        budget: powers?.budget ?? budget,
        cards: powers?.cards ?? [],
        notes: powers?.notes ?? [],
        points: powers?.points ?? 0,
        compiles: powerCompilesUsed(powers),
        compileLimit: POWER_COMPILE_LIMIT,
        typed: powers?.typed ?? '',
        source: powers?.source ?? null,
        // Why the sheet came from code rather than the model (never a connection detail).
        reason: stockReason ? powers.reason : null,
        reasonDetail: stockReason ? failureDetail(powers.reasonDetail) : '',
        genreId,
        stock: genreId ? stockOptions(genreId) : [],
        ...(Array.isArray(powers?.fits) ? { fits: powers.fits.filter(id => (powers.cards ?? []).some(card => card.id === id)) } : {}),
    };
}

function checkPowersRevision(powers, revision) {
    if (revision !== (powers?.revision ?? 0)) {
        throw new StoreError(409, 'draft_changed', 'Your powers changed on another screen. Reload them and try again.');
    }
}

function powersTier(draft, powers, tier) {
    const tierId = tier ?? powers?.tier ?? draft.scenario?.recommendedTier ?? 'alley-cat';
    if (!TIERS[tierId]) throw new StoreError(400, 'bad_tier', 'Choose a difficulty from the list.');
    return tierId;
}

// Compiles the player's description (or fits the setting) into a Power Sheet.
// The job writes the sheet into the draft; the browser polls GET for it.
export async function compilePowers(accountRoot, id, body) {
    const root = await ready(accountRoot);
    const typed = body.fit === true ? '' : cleanTyped(body.typed ?? '');
    if (typed.length > POWER_TEXT_MAX) {
        throw new StoreError(400, 'power_text_too_long', `Keep your powers to ${POWER_TEXT_MAX} characters.`);
    }
    const snapshot = body.persona ? await personaSnapshotFor(root, body.persona) : null;
    return withLock(draftLockKey(root), () => {
        const draft = requireDraft(root, id);
        if (!draft.scenario?.genre) throw new StoreError(409, 'world_not_ready', 'Pick a setting before your powers.');
        const powers = readDraftPowers(root, id);
        checkPowersRevision(powers, body.revision);
        const compiles = powerCompilesUsed(powers);
        if (compiles >= POWER_COMPILE_LIMIT) {
            throw new StoreError(409, 'too_many_compiles', `Powers can be compiled ${POWER_COMPILE_LIMIT} times per setup. Swap cards instead.`);
        }
        // Counts every request, so each one keeps its own seed and namespace.
        const attempts = (powers?.attempts ?? powers?.compiles ?? 0) + 1;
        const tierId = powersTier(draft, powers, body.tier);
        const live = runner.liveFor(powersJobKey(root, id));
        if (live) live.abandoned = true;
        const job = runner.accept({
            key: powersJobKey(root, id),
            kind: 'power-compile',
            root,
            draftId: id,
            typed,
            fit: body.fit === true || !typed,
            persona: snapshot?.persona ?? null,
            lore: normalizeLoreConfig(body.lore),
            tierId,
            compile: attempts,
        });
        const at = now();
        const next = writeDraftPowers(root, id, {
            revision: (powers?.revision ?? 0) + 1,
            status: 'compiling',
            jobId: job.id,
            tier: tierId,
            genreId: draft.scenario.genre,
            budget: budgetFor(tierId),
            cards: powers?.cards ?? [],
            notes: powers?.notes ?? [],
            points: powers?.points ?? 0,
            compiles: compiles + 1,
            attempts,
            typed,
            fit: body.fit === true || !typed,
            source: powers?.source ?? null,
            sources: powers?.sources ?? null,
            ...(powers?.members ? { members: powers.members } : {}),
            frozenAt: null,
            createdAt: powers?.createdAt ?? at,
            updatedAt: at,
        });
        return { status: 202, body: { jobId: job.id, powers: powersView(draft, next) } };
    });
}

export async function getPowers(accountRoot, id) {
    const root = await ready(accountRoot);
    const draft = requireDraft(root, id);
    return powersView(draft, readDraftPowers(root, id));
}

// Swaps one card for a stock power, or fits the sheet to a new difficulty.
export async function putPowers(accountRoot, id, body) {
    const root = await ready(accountRoot);
    return withLock(draftLockKey(root), () => {
        const draft = requireDraft(root, id);
        const powers = readDraftPowers(root, id);
        checkPowersRevision(powers, body.revision);
        if (!powers || powers.status !== 'ready') {
            throw new StoreError(409, 'draft_changed', 'Your powers are still being compiled.');
        }
        const genreId = draft.scenario.genre;
        const tierId = powersTier(draft, powers, body.tier);
        const budget = budgetFor(tierId);
        let cards = powers.cards;
        let notes = powers.notes ?? [];
        if (tierId !== powers.tier && !sheetFits(cards, budget)) {
            const refit = clampPowerSheet({ mode: 'custom', cards }, budget, { genreId, seed: draft.seed });
            // Notes the player already read stay with the card they belong to.
            const earlier = new Map(cards.map(card => [card.name, card.clampNotes ?? []]));
            cards = refit.cards.map(card => ({
                ...card,
                clampNotes: [...new Set([...(earlier.get(card.name) ?? []), ...(card.clampNotes ?? [])])],
            }));
            notes = [...new Set([...notes, ...refit.notes])];
        }
        if (body.swap) {
            const swapped = swapPower(cards, body.swap, budget, genreId);
            if (!swapped.ok && swapped.code === 'unknown_power') {
                throw new StoreError(400, 'unknown_power', 'Pick a power from the list for this setting.');
            }
            if (!swapped.ok) {
                throw new StoreError(409, 'power_budget', 'That power does not fit the starting budget.');
            }
            cards = swapped.cards;
        }
        const next = writeDraftPowers(root, id, {
            ...powers,
            revision: powers.revision + 1,
            tier: tierId,
            budget,
            cards,
            notes,
            points: sheetPoints(cards),
            updatedAt: now(),
        });
        return { status: 200, body: powersView(draft, next) };
    });
}

// The sheet frozen at Begin: a ready draft sheet that still fits is used as
// it stands, so its hash is the one the player saw; anything else is clamped.
function powersForBegin(root, draftId, tierId, genreId, typedPowers) {
    const budget = budgetFor(tierId);
    const saved = draftId ? readDraftPowers(root, draftId) : null;
    const cards = Array.isArray(saved?.cards) ? saved.cards : [];
    if (cards.length > 0) {
        if (saved.status === 'ready' && saved.tier === tierId && saved.genreId === genreId && sheetFits(cards, budget)) {
            return { frozen: { cards: clone(cards), hash: powersHash(cards), budget, notes: saved.notes ?? [] }, saved };
        }
        return { frozen: freezePowers(clampPowerSheet({ mode: 'custom', cards }, budget, { genreId })), saved };
    }
    return { frozen: freezePowers(clampPowerSheet(typedPowers ?? null, budget, { genreId })), saved: null };
}

const MEMBER_DRAFTS = 3;

// Party members who fight from Begin or can be won over, still without powers of their own.
function membersWithoutPowers(world) {
    const sealed = world?.sealed ?? {};
    return [
        ...(sealed.cast ?? []).filter(entry => (entry.starter === true || entry.recruitable) && !entry.recruitable?.powers && !entry.powers),
        ...(sealed.allies ?? []).filter(entry => !entry.powers),
    ].slice(0, MEMBER_DRAFTS);
}

/**
 * The model drafts powers for the party members the world left without any,
 * beside the player's own sheet. Only drafts the model wrote are kept; the
 * rest stay on the clamp's stock powers at Begin. Returns { [memberId]: cards }.
 */
async function draftMemberPowers({ world, scenario, tierId, narrator, stepContext: jobContext, prose, seed }) {
    const members = membersWithoutPowers(world);
    if (!members.length || !narrator) return {};
    const drafted = await Promise.all(members.map(who => compilePowerSheet({
        fit: true,
        member: true,
        persona: { name: who.name, title: who.role ?? '', description: typeof who.about === 'string' ? who.about : '' },
        scenario,
        genreId: scenario.genre,
        tierId,
        seed: `${seed}:${who.id}`,
        narrator,
        prose,
        stepContext: jobContext,
        namespace: `bk-member-powers:${seed}:${who.id}`,
    }).catch(() => null)));
    return Object.fromEntries(members
        .map((who, index) => [who.id, drafted[index]])
        .filter(([, out]) => out?.source === 'model')
        .map(([id, out]) => [id, out.result.cards]));
}

// The world a campaign begins with: members the model drafted powers for carry them.
function withMemberPowers(root, powersDraftId, entry) {
    const members = powersDraftId ? readDraftPowers(root, powersDraftId)?.members : null;
    if (!members || typeof members !== 'object' || !entry.world) return entry;
    const world = clone(entry.world);
    for (const list of [world.sealed?.cast ?? [], world.sealed?.allies ?? []]) {
        for (const who of list) {
            if (Array.isArray(members[who.id]) && !who.powers && !who.recruitable?.powers) who.powers = { mode: 'custom', cards: members[who.id] };
        }
    }
    return { ...entry, world };
}

export async function beginDraft(accountRoot, id, body) {
    const root = await ready(accountRoot);
    const powersDraftId = body.powersDraftId ?? id;
    const { draft, world, claim } = await withLock(draftLockKey(root), () => {
        const found = requireDraft(root, id);
        checkRevision(found, body.revision);
        const built = draftWorld(root, found);
        if (!built) throw new StoreError(409, 'world_not_ready', 'The world is still being built.');
        const powersDraft = powersDraftId !== id ? readDraft(root, powersDraftId) : null;
        const sheetDraft = body.sheetDraftId && body.sheetDraftId !== id && body.sheetDraftId !== powersDraftId ? readDraft(root, body.sheetDraftId) : null;
        return { draft: found, world: built, claim: claimBeginDrafts(root, [found, ...(powersDraft ? [powersDraft] : []), ...(sheetDraft ? [sheetDraft] : [])]) };
    });
    try {
        // Picks the player handed to the surprise stand, whatever the form says.
        const picks = draft.surprise?.draws ?? {};
        // A build's levelling choices stand when Setup sends none (Simple Mode hides the row).
        const settled = { ...(draft.buildLevels ? { levels: draft.buildLevels } : {}), ...body, ...(picks.tier ? { tier: picks.tier } : {}), ...(picks.gm ? { gm: picks.gm } : {}) };
        const entry = { scenario: draft.scenario, world, workroomVoices: draftWorkroomVoices(root, draft) };
        const result = await beginWith(root, settled, withMemberPowers(root, powersDraftId, entry), {
            powersDraftId,
            build: draft.build ?? null,
            worldInput: draft.prebuilt ? prebuiltInput(root, draft.scenarioId) : draftWorldInput(draft),
            assertSetup: () => assertBeginClaim(root, claim, powersDraftId, {
                scenarioId: powersDraftId !== id ? draft.scenarioId : null,
                powersRevision: body.powersRevision,
            }),
        });
        await consumeBeginClaim(root, claim);
        const campaignId = result?.body?.campaignId;
        if (draft.build) await recordPlay(root, draft.build, campaignId, { at: now() });
        if (campaignId && draft.worldNotice?.reason) sideNotices.set(streamKey(root, campaignId), { step: 'world', ...draft.worldNotice });
        return result;
    } finally {
        releaseBeginClaim(claim);
    }
}

function scenariosLockKey(root) {
    return `${root}:bk-scenarios`;
}

function badScenario(checked) {
    return new StoreError(400, 'bad_scenario', 'That scenario is missing something it needs.', { problems: checked.errors });
}

function sealedScenario() {
    return new StoreError(409, 'sealed_scenario', 'This scenario keeps its secrets until the campaign ends.');
}

function readOnlyScenario() {
    return new StoreError(409, 'bundled_read_only', 'Bundled scenarios stay as they are. Customise one to change it.');
}

function checkScenarioRoom(root) {
    if (listUserScenarios(root).length >= MAX_USER_SCENARIOS) {
        throw new StoreError(409, 'too_many_scenarios', `Remove a scenario first: you can keep ${MAX_USER_SCENARIOS}.`);
    }
}

function scenarioDetail(root, entry) {
    const { scenario } = entry;
    const shown = { ...(scenario.spoilerSealed ? scenarioCard(scenario) : clone(scenario)), ...storyHouseFaces(entry.world) };
    return { scenario: shown, worldReady: Boolean(entry.world), editable: scenario.source === 'user' && !scenario.spoilerSealed };
}

function storeNewScenario(root, scenario, extra) {
    const at = now();
    const record = { ...scenario, ...extra, id: newId(), source: 'user', revision: 1, createdAt: at, updatedAt: at };
    writeUserScenario(root, record);
    return record;
}

function byNewest(a, b) {
    return String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''));
}

export async function listScenarios(accountRoot, { kind = null } = {}) {
    const root = await ready(accountRoot);
    const dataRoot = resolveArtDataRoot(root);
    const attachArt = scenario => ({ ...scenarioCard(scenario), art: scenarioArt(scenario, { dataRoot }) });
    return {
        bundled: bundledCards(kind, dataRoot, root),
        mine: kind === 'kamige' ? [] : listUserScenarios(root).sort(byNewest).map(attachArt),
        limits: { maxScenarios: MAX_USER_SCENARIOS, importBytes: IMPORT_MAX_BYTES },
    };
}

export async function getScenario(accountRoot, id) {
    const root = await ready(accountRoot);
    const entry = scenarioEntry(root, id);
    if (!entry) throw new StoreError(404, 'unknown_scenario', 'No scenario has that id.');
    return scenarioDetail(root, entry);
}

export async function createScenario(accountRoot, body) {
    const root = await ready(accountRoot);
    const checked = sanitiseScenario({ ...body.scenario, schema: 'bk.scenario/1' }, { source: 'user', keepId: false });
    if (!checked.ok) throw badScenario(checked);
    return withLock(scenariosLockKey(root), () => {
        checkScenarioRoom(root);
        const record = storeNewScenario(root, checked.scenario, { prebuiltWorld: null, spoilerSealed: false, basedOn: null });
        return { status: 201, body: { ...scenarioDetail(root, scenarioEntry(root, record.id)), advisories: checked.advisories } };
    });
}

// Saves an edit to one of the player's scenarios. Changing the genre, premise
// or seeds lets go of the bundled world, so a new one is built at setup.
export async function putScenario(accountRoot, id, body) {
    const root = await ready(accountRoot);
    if (storyEntry(id)) throw readOnlyScenario();
    const checked = sanitiseScenario({ ...body.scenario, schema: 'bk.scenario/1' }, { source: 'user', keepId: false });
    if (!checked.ok) throw badScenario(checked);
    return withLock(scenariosLockKey(root), () => {
        const existing = requireUserScenario(root, id);
        if (existing.spoilerSealed) throw sealedScenario();
        if (body.revision !== existing.revision) {
            throw new StoreError(409, 'scenario_changed', 'This scenario changed on another screen. Reload it and try again.');
        }
        const next = {
            ...checked.scenario,
            id,
            source: 'user',
            basedOn: existing.basedOn ?? null,
            spoilerSealed: false,
            revision: existing.revision + 1,
            createdAt: existing.createdAt,
            updatedAt: now(),
        };
        next.prebuiltWorld = existing.prebuiltWorld && worldShape(next) === worldShape(existing) ? existing.prebuiltWorld : null;
        writeUserScenario(root, next);
        return { ...scenarioDetail(root, scenarioEntry(root, id)), advisories: checked.advisories };
    });
}

export async function deleteScenario(accountRoot, id) {
    const root = await ready(accountRoot);
    if (storyEntry(id)) throw readOnlyScenario();
    return withLock(scenariosLockKey(root), () => {
        requireUserScenario(root, id);
        removeUserScenario(root, id);
        return { removed: true, id };
    });
}

const COPY_SUFFIX = ' (copy)';

// Customise: a bundled (or own) scenario becomes a new scenario of the player's.
export async function copyScenario(accountRoot, id) {
    const root = await ready(accountRoot);
    const entry = scenarioEntry(root, id);
    if (!entry) throw new StoreError(404, 'unknown_scenario', 'No scenario has that id.');
    if (entry.scenario.spoilerSealed) throw sealedScenario();
    const source = entry.scenario;
    const title = `${source.title.slice(0, 80 - COPY_SUFFIX.length).trimEnd()}${COPY_SUFFIX}`;
    const checked = sanitiseScenario({ ...clone(source), schema: 'bk.scenario/1', title }, { source: 'user', keepId: false });
    if (!checked.ok) throw badScenario(checked);
    const prebuiltWorld = source.source === 'bundled' ? source.id : entry.world ? source.prebuiltWorld : null;
    return withLock(scenariosLockKey(root), () => {
        checkScenarioRoom(root);
        const record = storeNewScenario(root, checked.scenario, { prebuiltWorld, spoilerSealed: false, basedOn: source.id });
        return { status: 201, body: scenarioDetail(root, scenarioEntry(root, record.id)) };
    });
}

// Import takes an exported file: strict schema, unknown fields dropped, text
// capped, and never a pre-built world.
export async function importScenario(accountRoot, body) {
    const root = await ready(accountRoot);
    if (Buffer.byteLength(JSON.stringify(body ?? null), 'utf8') > IMPORT_MAX_BYTES) {
        throw new StoreError(413, 'too_large', 'That file is too large to be a scenario.');
    }
    const checked = sanitiseScenario(body, { source: 'user', keepId: false });
    if (!checked.ok) throw badScenario(checked);
    const basedOn = checked.scenario.basedOn && bundledEntry(checked.scenario.basedOn) ? checked.scenario.basedOn : null;
    return withLock(scenariosLockKey(root), () => {
        checkScenarioRoom(root);
        const record = storeNewScenario(root, checked.scenario, { prebuiltWorld: null, spoilerSealed: false, basedOn });
        return { status: 201, body: { ...scenarioDetail(root, scenarioEntry(root, record.id)), advisories: checked.advisories } };
    });
}

export async function exportScenario(accountRoot, id) {
    const root = await ready(accountRoot);
    const entry = scenarioEntry(root, id);
    if (!entry) throw new StoreError(404, 'unknown_scenario', 'No scenario has that id.');
    if (entry.scenario.spoilerSealed) throw sealedScenario();
    return exportedScenario(entry.scenario);
}

export function listGenres() {
    return { genres: genreSummaries() };
}

export async function overview(accountRoot, { kind = null } = {}) {
    const root = await ready(accountRoot);
    const dataRoot = resolveArtDataRoot(root);
    const register = readRegister(root) ?? emptyRegister();
    const rows = Object.entries(register.campaigns).map(([id, row]) => ({ id, ...row }));
    const visible = ofKind(rows, kind).filter(row => !row.removedFromDevice);
    const enrichRow = row => {
        const save = saveSummary(root, { campaignId: row.id, registerRow: row });
        const tierDisplayLabel = row.tier === 'ironcat' && row.continuedFromSave
            ? 'Ironcat · Continued from save'
            : null;
        return {
            ...row,
            save,
            ...(tierDisplayLabel ? { tierDisplayLabel } : {}),
        };
    };
    const packs = dataRoot ? listArtPackCatalogue({ dataRoot }) : null;
    // The limit on games in progress counts both kinds, so each Hall is told how many the other holds.
    const playing = row => (row.status === 'active' || row.status === 'ending') && !row.parked && !row.removedFromDevice;
    const othersActive = rows.filter(playing).length - visible.filter(playing).length;
    return {
        ...(othersActive ? { othersActive } : {}),
        active: visible.filter(row => (row.status === 'active' || row.status === 'ending') && !row.parked).map(enrichRow),
        parked: visible.filter(row => (row.status === 'active' || row.status === 'ending') && row.parked === true).map(enrichRow),
        archivedCount: archivedRowsOf(root, kind).length,
        limits: { maxActiveCampaigns: MAX_ACTIVE_CAMPAIGNS },
        scenarios: bundledCards(kind, dataRoot, root),
        art: hallArt({ dataRoot }),
        webSearch: await getWebSearchStatus(accountDirectories.get(root)),
        artPacks: packs
            ? {
                artVersion: packs.artVersion,
                installedCount: packs.installedCount,
                totalChapters: packs.totalChapters,
                installedBytes: packs.installedBytes,
            }
            : null,
        gms: {
            house: Object.values(HOUSE_GMS).map(pack => housePackView(pack, dataRoot)),
            custom: listCustomGms(root).map(pack => gmView(root, pack)),
            defaultId: DEFAULT_GM_ID,
            copy: CUSTOM_GM_COPY,
        },
    };
}

export async function listArtPacks(accountRoot) {
    const root = await ready(accountRoot);
    const dataRoot = resolveArtDataRoot(root);
    if (!dataRoot) throw new StoreError(500, 'no_data_root', 'The data folder is not set.');
    return listArtPackCatalogue({ dataRoot });
}

export async function downloadArtPack(accountRoot, chapter) {
    const root = await ready(accountRoot);
    const dataRoot = resolveArtDataRoot(root);
    if (!dataRoot) throw new StoreError(500, 'no_data_root', 'The data folder is not set.');
    const result = await downloadArtChapter(chapter, { dataRoot });
    return {
        ...result,
        catalogue: listArtPackCatalogue({ dataRoot }),
    };
}

export async function deleteArtPack(accountRoot, chapter) {
    const root = await ready(accountRoot);
    const dataRoot = resolveArtDataRoot(root);
    if (!dataRoot) throw new StoreError(500, 'no_data_root', 'The data folder is not set.');
    const result = await removeArtChapter(chapter, { dataRoot });
    return {
        ...result,
        catalogue: listArtPackCatalogue({ dataRoot }),
    };
}

export async function getArtAsset(accountRoot, assetId, { variant = 'full' } = {}) {
    const root = await ready(accountRoot);
    const dataRoot = resolveArtDataRoot(root);
    return resolveArtAsset(assetId, { variant, dataRoot });
}

async function sharedDataRoot(accountRoot) {
    const root = await ready(accountRoot);
    const dataRoot = resolveArtDataRoot(root);
    if (!dataRoot) throw new StoreError(500, 'no_data_root', 'The data folder is not set.');
    return dataRoot;
}

export async function getOptionalAssets(accountRoot) {
    const dataRoot = await sharedDataRoot(accountRoot);
    return optionalAssetsCatalogue({ dataRoot, job: await getDownloadAll({ dataRoot }) });
}

export async function getDownloadAllJob(accountRoot) {
    return getDownloadAll({ dataRoot: await sharedDataRoot(accountRoot) });
}

export async function startDownloadAllJob(accountRoot, { packs = null } = {}) {
    return startDownloadAll({ dataRoot: await sharedDataRoot(accountRoot), packs });
}

const DOWNLOAD_ALL_ACTIONS = Object.freeze({
    pause: pauseDownloadAll,
    resume: resumeDownloadAll,
    cancel: cancelDownloadAll,
    'retry-failed': retryFailedDownloads,
    dismiss: dismissDownloadAll,
});

export async function controlDownloadAllJob(accountRoot, action) {
    const run = Object.hasOwn(DOWNLOAD_ALL_ACTIONS, action) ? DOWNLOAD_ALL_ACTIONS[action] : null;
    if (!run) throw new StoreError(400, 'bad_action', 'That download action is not available.');
    return run({ dataRoot: await sharedDataRoot(accountRoot) });
}

export async function getAudioCatalogue(accountRoot) {
    return audioCatalogue({ dataRoot: await sharedDataRoot(accountRoot) });
}

export async function getAudioCredits(accountRoot) {
    return audioCredits({ dataRoot: await sharedDataRoot(accountRoot) });
}

export async function downloadAudioPack(accountRoot, chapter) {
    const dataRoot = await sharedDataRoot(accountRoot);
    const result = await downloadAudioChapter(chapter, { dataRoot });
    return { ...result, catalogue: await optionalAssetsCatalogue({ dataRoot, job: await getDownloadAll({ dataRoot }) }) };
}

export async function deleteAudioPack(accountRoot, chapter) {
    const dataRoot = await sharedDataRoot(accountRoot);
    const result = await removeAudioChapter(chapter, { dataRoot });
    return { ...result, catalogue: await optionalAssetsCatalogue({ dataRoot, job: await getDownloadAll({ dataRoot }) }) };
}

export async function getCoreAudioFile(accountRoot, kind, file) {
    await ready(accountRoot);
    return resolveCoreAudioFile(kind, file);
}

export async function getPackAudioFile(accountRoot, chapter, kind, file) {
    return resolvePackAudioFile(chapter, kind, file, { dataRoot: await sharedDataRoot(accountRoot) });
}

// Account audio Library, slot choices and AI audio jobs (Workshop Audio tab).
const AUDIO_PROVIDER_SCHEMA = 'bk-audio-providers/1';

function audioProviderSettingsPath(root) {
    return path.join(audioLibraryDir(root), 'providers.json');
}

function readAudioProviderSettings(root) {
    const data = readJson(audioProviderSettingsPath(root), AUDIO_PROVIDER_SCHEMA, { optional: true });
    return { customUrl: typeof data?.customUrl === 'string' ? data.customUrl : '' };
}

export async function getAudioLibrary(accountRoot) {
    return listAudioLibrary(await ready(accountRoot));
}

export async function uploadAudio(accountRoot, body, { kind, name, contentType } = {}) {
    const root = await ready(accountRoot);
    const item = await addAudioToLibrary(root, body, { kind, name, contentType, source: 'upload' });
    return { item, ...listAudioLibrary(root) };
}

export async function renameAudioItem(accountRoot, id, name) {
    const root = await ready(accountRoot);
    return { item: await renameAudio(root, id, name) };
}

export async function removeAudioItem(accountRoot, id) {
    const root = await ready(accountRoot);
    await removeAudio(root, id);
    return listAudioLibrary(root);
}

export async function getAudioLibraryFile(accountRoot, id) {
    return audioFileFor(await ready(accountRoot), id);
}

function campaignAudioView(id, familyId, stored) {
    return { campaignId: id, familyId, revision: stored.revision, music: stored.music, sfx: stored.sfx, updatedAt: stored.updatedAt };
}

/** Account slots, this campaign's overrides (when given) and the merged result the player uses. */
export async function getAudioAssignments(accountRoot, campaignId = '') {
    const root = await ready(accountRoot);
    const account = readAccountAssignments(root);
    let campaign = null;
    if (campaignId) {
        assertCampaignId(campaignId);
        const meta = inspectRemovableCampaign(root, campaignId);
        campaign = campaignAudioView(campaignId, meta.familyId, readCampaignAudio(root, meta.familyId));
    }
    return { account, campaign, resolved: resolvedAssignments(root, campaign) };
}

export async function putAudioAssignments(accountRoot, body) {
    const root = await ready(accountRoot);
    const patch = { ...(body.music ? { music: body.music } : {}), ...(body.sfx ? { sfx: body.sfx } : {}) };
    const saved = await updateAccountAssignments(root, body.revision, patch);
    if (saved.conflict) {
        throw new StoreError(409, 'audio_conflict', 'Audio choices changed in another window. Refresh and try again.');
    }
    return { account: saved.assignments, resolved: resolvedAssignments(root, null) };
}

export async function getCampaignAudio(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const meta = inspectRemovableCampaign(root, id);
    const campaign = campaignAudioView(id, meta.familyId, readCampaignAudio(root, meta.familyId));
    return { campaign, resolved: resolvedAssignments(root, campaign) };
}

export async function putCampaignAudio(accountRoot, id, body) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    assertNotFenced(root, [id]);
    const meta = inspectRemovableCampaign(root, id);
    const patch = { ...(body.music ? { music: body.music } : {}), ...(body.sfx ? { sfx: body.sfx } : {}) };
    checkPatchTargets(readAudioLibrary(root), patch);
    const saved = await updateCampaignAudio(root, meta.familyId, body.revision, patch, { resetAll: body.resetAll === true });
    if (saved.conflict) {
        throw new StoreError(409, 'audio_conflict', 'Audio choices changed in another window. Refresh and try again.');
    }
    const campaign = campaignAudioView(id, meta.familyId, saved);
    return { campaign, resolved: resolvedAssignments(root, campaign) };
}

/** Services the account can use, with key presence only; never key values. */
export async function getAudioProviders(accountRoot, directories) {
    const root = await ready(accountRoot);
    const state = directories ? (await import('../endpoints/secrets.js')).readSecretState(directories) : {};
    const settings = readAudioProviderSettings(root);
    return {
        providers: AUDIO_PROVIDERS.map(adapter => ({
            id: adapter.id,
            label: adapter.label,
            kinds: [...adapter.kinds],
            limits: { ...adapter.limits },
            hasKey: Boolean(state?.[adapter.secretKey]),
            ...(adapter.needsUrl ? { needsUrl: true, url: settings.customUrl, notice: adapter.notice } : {}),
        })),
    };
}

export async function putAudioProviderKey(accountRoot, directories, providerId, body) {
    const root = await ready(accountRoot);
    const adapter = audioProvider(providerId);
    if (!adapter) throw new StoreError(404, 'not_found', 'That audio service is not available.');
    if (!directories) throw new StoreError(401, 'no_account', 'Sign in to save a key.');
    if (typeof body.url === 'string') {
        if (!adapter.needsUrl) throw new StoreError(400, 'bad_url', 'This service does not take an address.');
        let customUrl = '';
        if (body.url.trim()) {
            try {
                customUrl = checkCustomUrl(body.url);
            } catch (error) {
                throw new StoreError(400, 'bad_url', error.message);
            }
        }
        writeJsonAtomic(audioProviderSettingsPath(root), { schema: AUDIO_PROVIDER_SCHEMA, customUrl });
    }
    if (typeof body.key === 'string') {
        const { deleteSecret, writeSecret } = await import('../endpoints/secrets.js');
        const key = body.key.trim();
        if (key) writeSecret(directories, adapter.secretKey, key);
        else deleteSecret(directories, adapter.secretKey);
    }
    return getAudioProviders(accountRoot, directories);
}

async function secretTools(directories) {
    if (!directories) return { state: {}, read: () => '' };
    const secrets = await import('../endpoints/secrets.js');
    return { state: secrets.readSecretState(directories) ?? {}, read: name => secrets.readSecret(directories, name), secrets };
}

async function campaignVoicesFor(root, id) {
    if (!id) return null;
    assertCampaignId(id);
    return readCampaignVoices(root, inspectRemovableCampaign(root, id).familyId);
}

/** Voice settings, services (key presence only) and the campaign's own choices. */
export async function getVoices(accountRoot, directories, campaignId = '') {
    const root = await ready(accountRoot);
    const account = readVoices(root);
    const { state } = await secretTools(directories);
    const { providers, active } = voiceProviders(account, state);
    return { account, providers, active, sample: VOICE_SAMPLE, campaign: await campaignVoicesFor(root, campaignId) };
}

export async function putVoices(accountRoot, directories, body) {
    const root = await ready(accountRoot);
    const adapterKey = typeof body.key === 'string' ? voiceSecretKey(body.keyFor) : '';
    if (typeof body.key === 'string' && !adapterKey) throw new StoreError(404, 'not_found', 'That voice service is not available.');
    if (adapterKey && !directories) throw new StoreError(401, 'no_account', 'Sign in to save a key.');
    updateVoices(root, body);
    if (adapterKey) {
        const { secrets } = await secretTools(directories);
        const key = body.key.trim();
        if (key) secrets.writeSecret(directories, adapterKey, key);
        else secrets.deleteSecret(directories, adapterKey);
    }
    return getVoices(accountRoot, directories);
}

export async function getCampaignVoices(accountRoot, id) {
    const root = await ready(accountRoot);
    return { campaign: await campaignVoicesFor(root, id) };
}

export async function putCampaignVoices(accountRoot, id, body) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    assertNotFenced(root, [id]);
    const meta = inspectRemovableCampaign(root, id);
    return { campaign: await updateCampaignVoices(root, meta.familyId, body) };
}

export async function listVoiceOptions(accountRoot, directories, providerId, { signal } = {}) {
    const root = await ready(accountRoot);
    const account = readVoices(root);
    const secretKey = voiceSecretKey(providerId);
    if (!secretKey) throw new StoreError(404, 'not_found', 'That voice service is not available.');
    const { read } = await secretTools(directories);
    return { voices: await listVoices(providerId, { custom: account.custom, key: String(read(secretKey) || ''), signal }) };
}

export async function speakVoice(accountRoot, directories, body, { allowPrivate = false, signal } = {}) {
    const root = await ready(accountRoot);
    const { state, read } = await secretTools(directories);
    return speakLine({
        accountRoot,
        account: readVoices(root),
        campaign: body.campaignId ? await campaignVoicesFor(root, body.campaignId) : null,
        secretState: state,
        readKey: read,
        body,
        allowPrivate,
        signal,
    });
}

export async function clearVoiceCacheFor(accountRoot) {
    await ready(accountRoot);
    clearVoiceCache(accountRoot);
    return { cleared: true };
}

export async function generateAudio(accountRoot, directories, body, { allowPrivate = false } = {}) {
    const root = await ready(accountRoot);
    const adapter = audioProvider(body.provider);
    if (!adapter) throw new StoreError(404, 'not_found', 'That audio service is not available.');
    const { readSecret } = await import('../endpoints/secrets.js');
    const key = directories ? String(readSecret(directories, adapter.secretKey) || '') : '';
    const options = adapter.needsUrl ? { url: readAudioProviderSettings(root).customUrl, allowPrivate } : {};
    if (adapter.needsUrl && !options.url) throw new StoreError(400, 'no_url', 'Add the address of your audio service first.');
    const job = startAudioJob(root, {
        provider: adapter.id,
        kind: body.kind,
        description: body.description,
        seconds: body.seconds,
        loop: body.loop === true,
        key,
        options,
    });
    return { job };
}

export async function getAudioJobs(accountRoot) {
    return { jobs: listAudioJobs(await ready(accountRoot)) };
}

export async function controlAudioJob(accountRoot, jobId, action, body = {}) {
    const root = await ready(accountRoot);
    if (action === 'cancel') return { job: cancelAudioJob(root, jobId) };
    if (action === 'discard') return discardAudioJob(root, jobId);
    if (action === 'keep') {
        const item = await keepAudioJob(root, jobId, { name: body.name });
        return { item, ...listAudioLibrary(root) };
    }
    throw new StoreError(400, 'bad_action', 'That audio action is not available.');
}

export async function getAudioPreviewFile(accountRoot, jobId) {
    return audioPreviewFile(await ready(accountRoot), jobId);
}

export async function listLorebooks(accountRoot) {
    const root = await ready(accountRoot);
    const directories = accountDirectories.get(root) ?? null;
    const available = directories ? await listAvailableLorebooks(directories) : { books: [], pathfinderAvailable: false };
    const decision = await decisionFor(root);
    return {
        books: available.books,
        maxAttached: MAX_ATTACHED_BOOKS,
        pathfinderAvailable: available.pathfinderAvailable || await hasPathfinderSupport(directories, decision),
    };
}

export async function getWebSearch(accountRoot) {
    const root = await ready(accountRoot);
    return getWebSearchStatus(accountDirectories.get(root));
}

export function rules() {
    return {
        ...rulesTerms(),
        ...rulesPromptTerms(),
        tiers: RULES_TABLES.TIERS,
        lengths: RULES_TABLES.LENGTHS,
        skills: RULES_TABLES.SKILLS,
        archetypes: Object.fromEntries(Object.entries(ARCHETYPES).map(([id, archetype]) => [id, { label: archetype.label }])),
        bands: RULES_TABLES.BANDS,
        statuses: RULES_TABLES.STATUSES,
        jobAttempts: JOB_ATTEMPTS,
        concurrencyProfiles: [...CONCURRENCY_PROFILES],
        decision: { sources: [...DECISION_SOURCES], presets: decisionPresetOptions() },
        customPromptMaxChars: CUSTOM_PROMPT_MAX_CHARS,
        artInstructionsMaxChars: ART_INSTRUCTIONS_MAX_CHARS,
        workshopGlobalArtCuesMaxChars: WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS,
        story: publicStoryCatalog(),
        hardRules: HARD_RULES_SUMMARY,
    };
}

const WORKSHOP_PROMPT_MODES = Object.freeze(['direct', 'auto', 'review']);

export const SETTINGS_DEFAULTS = Object.freeze({
    defaultTier: 'alley-cat',
    defaultLength: 'standard',
    showOdds: true,
    // The Storyteller model: the account's current chat connection unless the
    // player picks a saved profile or offline preview.
    narrator: Object.freeze({ kind: 'active' }),
    narratorFallbacks: Object.freeze([]),
    proofreader: DEFAULT_EDITOR_ROLE,
    humaniser: DEFAULT_EDITOR_ROLE,
    adjudicator: DEFAULT_EDITOR_ROLE,
    turnChecks: DEFAULT_EDITOR_ROLE,
    preparation: DEFAULT_EDITOR_ROLE,
    tropeGuardRoute: DEFAULT_EDITOR_ROLE,
    summary: DEFAULT_EDITOR_ROLE,
    picturePrompts: DEFAULT_EDITOR_ROLE,
    chatroom: DEFAULT_EDITOR_ROLE,
    orchestration: 'auto',
    concurrency: DEFAULT_CONCURRENCY_PROFILE,
    spokenLinesWakeLore: true,
    webSearch: 'off',
    chatroomEnabled: false,
    chatroomStyle: DEFAULT_ROOM_STYLE,
    decision: DECISION_DEFAULTS,
    decisionFallbacks: Object.freeze([]),
    customPrompt: '',
    artInstructions: '',
    workshopGlobalArtCues: '',
    workshopPromptMode: 'direct',
    storyLanguage: DEFAULT_STORY_LANGUAGE,
    globalAllowNames: Object.freeze([]),
    writeForPlayer: false,
    prose: PROSE_DEFAULTS,
    toneInstructionDefaults: Object.freeze({}),
    tropeGuard: TROPE_GUARD_DEFAULTS,
    useArtPacks: true,
    matchGmOutfitToGenre: true,
    openingArt: false,
    autoArt: Object.freeze({ backgrounds: false, sprites: false, limit: 4 }),
    streamStory: true,
    storyCalls: DEFAULT_STORY_CALLS,
    audio: AUDIO_SETTINGS_DEFAULTS,
    surpriseProfile: null,
    builder: DEFAULT_BUILDER,
});
export { CONCURRENCY_PROFILES, ORCHESTRATION_MODES, STORY_CALL_MODES, WEB_SEARCH_MODES, WORKSHOP_PROMPT_MODES };
export { SHEET_SECTIONS } from './sheet-jobs.js';

function readSettings(root) {
    const saved = readJson(settingsPath(root), SETTINGS_SCHEMA, { optional: true });
    return saved ?? { schema: SETTINGS_SCHEMA, revision: 0, values: { ...SETTINGS_DEFAULTS } };
}

function settingsView(settings, root = null) {
    const values = { ...SETTINGS_DEFAULTS, ...settings.values };
    delete values.workshopShareAppearance;
    const library = root ? readStyles(root) : null;
    const rawRoomStyle = typeof values.chatroomStyle === 'string' && values.chatroomStyle.trim()
        ? values.chatroomStyle.trim()
        : DEFAULT_ROOM_STYLE;
    const chosenRoomStyle = library ? resolveStyle(library, rawRoomStyle) : { id: rawRoomStyle, missing: false };
    return {
        revision: settings.revision,
        values: {
            ...values,
            narrator: narratorChoice(values.narrator),
            narratorFallbacks: normaliseFallbackList(values.narratorFallbacks),
            ...specialistRolesOf(values),
            concurrency: normaliseConcurrency(values.concurrency),
            webSearch: normalizeWebSearchMode(values.webSearch),
            chatroomEnabled: values.chatroomEnabled === true,
            chatroomStyle: chosenRoomStyle.id,
            decision: normaliseDecisionSetting(values.decision),
            storyLanguage: normaliseStoryLanguage(values.storyLanguage),
            globalAllowNames: Array.isArray(values.globalAllowNames) ? values.globalAllowNames.filter(n => typeof n === 'string' && n.trim()).slice(0, 90) : [],
            decisionFallbacks: normaliseDecisionFallbacks(values.decisionFallbacks, values.decision),
            customPrompt: normaliseCustomPrompt(values.customPrompt, CUSTOM_PROMPT_MAX_CHARS),
            artInstructions: normaliseCustomPrompt(values.artInstructions, ART_INSTRUCTIONS_MAX_CHARS),
            workshopGlobalArtCues: normaliseCustomPrompt(values.workshopGlobalArtCues, WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS),
            workshopPromptMode: WORKSHOP_PROMPT_MODES.includes(values.workshopPromptMode) ? values.workshopPromptMode : 'direct',
            writeForPlayer: personaModeOf(values) !== 'off',
            personaMode: personaModeOf(values),
            prose: normaliseProseSettings(values.prose),
            toneInstructionDefaults: normaliseToneInstructionDefaults(values.toneInstructionDefaults),
            tropeGuard: normaliseTropeGuardSettings(values.tropeGuard),
            useArtPacks: values.useArtPacks !== false,
            matchGmOutfitToGenre: values.matchGmOutfitToGenre !== false,
            openingArt: values.openingArt === true,
            autoArt: normaliseAutoArtSettings(values.autoArt),
            streamStory: values.streamStory !== false,
            storyCalls: STORY_CALL_MODES.includes(values.storyCalls) ? values.storyCalls : DEFAULT_STORY_CALLS,
            audio: normaliseAudioSettings(values.audio),
            surpriseProfile: normaliseSurpriseProfile(values.surpriseProfile),
            builder: normaliseBuilderSettings(values.builder),
        },
        ui: safeUi(settings.ui),
        chatroomStyleMissing: chosenRoomStyle.missing,
        ...(library ? { chatroomStyles: styleChoices(library) } : {}),
        proseDefaults: {
            bannedNames: [...ALL_BANNED_NAMES],
            groundedInlineText: DEFAULT_GROUNDED_INLINE_TEXT,
            groundedInlineMax: GROUNDED_INLINE_TEXT_MAX,
        },
    };
}

// Provider and model only, for the Storyteller model picker; never a key or URL.
function connectionLabel(material) {
    const source = material?.profile?.api ?? material?.source ?? material?.backend ?? '';
    const model = material?.profile?.model ?? material?.active?.model ?? '';
    return [source, model].map(part => sanitiseText(String(part ?? '')).slice(0, 80)).filter(Boolean).join(' · ');
}

/**
 * What the Storyteller model picker can offer: the current chat connection's
 * label (or why there is none) and the saved Connection Manager profiles.
 */
async function storytellerOptions(root) {
    const directories = accountDirectories.get(root);
    if (!directories) return { active: null, hint: 'no_connection', profiles: [] };
    const settings = accountSettings(directories);
    const profiles = savedProfiles(settings).slice(0, 100).map(profile => ({
        id: profile.id,
        name: sanitiseText(String(profile.name || profile.id)).slice(0, 80),
        model: sanitiseText(String(profile.model ?? '')).slice(0, 80),
        ...(profile['prompt-post-processing'] === SINGLE_USER_MESSAGE ? { single: true } : {}),
    }));
    if (!connectionConfigured(settings, { kind: 'active' })) return { active: null, hint: 'no_connection', profiles };
    try {
        const modules = await generationModules();
        const binding = captureNarrator(modules, directories, { kind: 'active' }, settings);
        const label = connectionLabel(modules.profiles.resolveGenerationProfile(directories, binding));
        const single = promptProcessingOf(settings, binding) === SINGLE_USER_MESSAGE;
        return { active: { label, ...(single ? { single: true } : {}) }, hint: null, profiles };
    } catch {
        return { active: null, hint: 'no_connection', profiles };
    }
}

async function withStoryteller(root, view) {
    const directories = accountDirectories.get(root);
    const [storyteller, decisionStatus] = await Promise.all([
        storytellerOptions(root),
        inspectDecisionOptions(directories, view?.values?.decision),
    ]);
    return { ...view, storyteller, decisionStatus };
}

export async function getSettings(accountRoot) {
    const root = await ready(accountRoot);
    return withStoryteller(root, settingsView(readSettings(root), root));
}

/** Just the sound settings, for the Spotify routes. */
export async function audioSettingsOf(accountRoot) {
    const root = await ready(accountRoot);
    return normaliseAudioSettings(readSettings(root).values?.audio);
}

// Every write to settings.json goes through here: one lock, one revision check.
async function writeSettings(accountRoot, revision, change) {
    const root = await ready(accountRoot);
    const view = await withLock(accountLockKey(root), () => {
        const settings = readSettings(root);
        if (revision !== settings.revision) {
            throw new StoreError(409, 'settings_conflict', 'Settings changed somewhere else. Here are the latest.', {
                settings: settingsView(settings, root),
            });
        }
        const next = { ...change(settings, root), schema: SETTINGS_SCHEMA, revision: settings.revision + 1 };
        writeJsonAtomic(settingsPath(root), next);
        return settingsView(next, root);
    });
    return withStoryteller(root, view);
}

function downloadedArtKinds({ useArtPacks, autoArt }) {
    return {
        backgrounds: useArtPacks && autoArt.backgrounds !== true,
        sprites: useArtPacks && autoArt.sprites !== true,
    };
}

function downloadedArtNewlyEligible(prevUseArtPacks, prevAutoArt, nextUseArtPacks, nextAutoArt) {
    const before = downloadedArtKinds({ useArtPacks: prevUseArtPacks, autoArt: prevAutoArt });
    const after = downloadedArtKinds({ useArtPacks: nextUseArtPacks, autoArt: nextAutoArt });
    return (after.backgrounds && !before.backgrounds) || (after.sprites && !before.sprites);
}

// A global switch can only open downloaded pictures when packs are turned on
// or a kind leaves automatic drawing. Stories with overrides are checked one
// by one below, since they may inherit just one of those global switches.
function downloadedArtMayOpen(prevUseArtPacks, prevAutoArt, nextUseArtPacks, nextAutoArt) {
    return (nextUseArtPacks && !prevUseArtPacks)
        || (prevAutoArt.backgrounds && !nextAutoArt.backgrounds)
        || (prevAutoArt.sprites && !nextAutoArt.sprites);
}

// Campaigns with their own art overrides keep those choices, so only stories
// that actually follow the global switch into downloaded pictures ask again.
function campaignUnlockedDownloadedArt(broadcast, id) {
    let loaded;
    try {
        loaded = loadCampaign(broadcast.root, id);
    } catch {
        return false;
    }
    const table = loaded.state?.table ?? {};
    if (loaded.state?.status !== 'active' || ownLook(loaded.campaign?.frozen, table)) return false;
    const overrides = table.artOverrides && typeof table.artOverrides === 'object' ? table.artOverrides : {};
    const nextUseArtPacks = table.useArtPacks !== false;
    const nextAutoArt = normaliseAutoArtSettings(table.autoArt);
    const prevUseArtPacks = overrides.useArtPacks ? nextUseArtPacks : broadcast.prevUseArtPacks;
    const prevAutoArt = overrides.autoArt ? nextAutoArt : broadcast.prevAutoArt;
    return downloadedArtNewlyEligible(prevUseArtPacks, prevAutoArt, nextUseArtPacks, nextAutoArt);
}

export async function putSettings(accountRoot, body) {
    const patch = { ...body.patch };
    if (patch.decision !== undefined) {
        const problem = decisionSettingProblem(patch.decision);
        if (problem) throw new StoreError(400, problem, 'That Decision role setting is not valid.');
        // The whole role is saved at once, every key present.
        patch.decision = normaliseDecisionSetting(patch.decision);
    }
    if (patch.decisionFallbacks !== undefined) {
        const check = validateDecisionFallbacks(patch.decisionFallbacks);
        if (!check.ok) throw new StoreError(400, check.code, check.message);
        patch.decisionFallbacks = check.value;
    }
    if (patch.narrator !== undefined) patch.narrator = narratorChoice(patch.narrator);
    if (patch.narratorFallbacks !== undefined) {
        const check = validateFallbackList(patch.narratorFallbacks);
        if (!check.ok) throw new StoreError(400, check.code, check.message);
        patch.narratorFallbacks = check.value;
    }
    for (const role of SPECIALIST_ROLE_IDS) {
        if (patch[role] !== undefined) {
            const check = validateEditorRole(patch[role], { label: role });
            if (!check.ok) throw new StoreError(400, check.code, check.message);
            patch[role] = check.value;
        }
    }
    if (patch.concurrency !== undefined) {
        if (!CONCURRENCY_PROFILES.includes(patch.concurrency)) {
            throw new StoreError(400, 'bad_concurrency', 'That concurrency setting is not valid.');
        }
        patch.concurrency = normaliseConcurrency(patch.concurrency);
    }
    if (patch.webSearch !== undefined) {
        if (!WEB_SEARCH_MODES.includes(patch.webSearch)) {
            throw new StoreError(400, 'bad_web_search', 'That web search setting is not valid.');
        }
        patch.webSearch = normalizeWebSearchMode(patch.webSearch);
    }
    if (patch.chatroomEnabled !== undefined) {
        if (typeof patch.chatroomEnabled !== 'boolean') {
            throw new StoreError(400, 'bad_chatroom_enabled', 'That Chatroom setting is not valid.');
        }
    }
    if (patch.chatroomStyle !== undefined) {
        if (typeof patch.chatroomStyle !== 'string' || !patch.chatroomStyle.trim()) {
            throw new StoreError(400, 'bad_chatroom_style', 'That Chatroom style is not valid.');
        }
        patch.chatroomStyle = patch.chatroomStyle.trim();
    }
    if (patch.customPrompt !== undefined) {
        patch.customPrompt = normaliseCustomPrompt(patch.customPrompt, CUSTOM_PROMPT_MAX_CHARS);
    }
    if (patch.artInstructions !== undefined) {
        patch.artInstructions = normaliseCustomPrompt(patch.artInstructions, ART_INSTRUCTIONS_MAX_CHARS);
    }
    if (patch.workshopGlobalArtCues !== undefined) {
        if (typeof patch.workshopGlobalArtCues !== 'string' || patch.workshopGlobalArtCues.length > WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS) {
            throw new StoreError(400, 'bad_workshop_global_art_cues', `Global extra art cues must be ${WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS} characters or fewer.`);
        }
        patch.workshopGlobalArtCues = normaliseCustomPrompt(patch.workshopGlobalArtCues, WORKSHOP_GLOBAL_ART_CUES_MAX_CHARS);
    }
    if (patch.workshopPromptMode !== undefined) {
        if (!WORKSHOP_PROMPT_MODES.includes(patch.workshopPromptMode)) {
            throw new StoreError(400, 'bad_workshop_prompt_mode', 'That sprite prompt mode is not valid.');
        }
    }
    if (patch.storyLanguage !== undefined) {
        const rawLang = patch.storyLanguage;
        if (!rawLang || typeof rawLang !== 'object' || !STORY_LANGUAGE_MODES.includes(rawLang.mode)) {
            throw new StoreError(400, 'bad_story_language', 'Choose British English, American English, or Custom.');
        }
        const custom = typeof rawLang.custom === 'string'
            ? sanitiseText(rawLang.custom, { max: STORY_LANGUAGE_CUSTOM_MAX }).replace(/\s+/g, ' ').trim()
            : '';
        if (rawLang.mode === 'custom' && !custom) {
            throw new StoreError(400, 'bad_story_language', 'Enter a language name when Custom is selected.');
        }
        patch.storyLanguage = { mode: rawLang.mode, custom: rawLang.mode === 'custom' ? custom : '' };
    }
    if (patch.globalAllowNames !== undefined) {
        if (!Array.isArray(patch.globalAllowNames)) {
            throw new StoreError(400, 'bad_prose', 'Global allowed names must be a list.');
        }
        patch.globalAllowNames = [...new Set(patch.globalAllowNames.filter(n => typeof n === 'string').map(n => n.trim()).filter(Boolean))].slice(0, 90);
    }
    if (patch.personaMode !== undefined || patch.writeForPlayer !== undefined) {
        patch.personaMode = personaModeOf(patch.personaMode !== undefined ? patch : { writeForPlayer: patch.writeForPlayer });
        patch.writeForPlayer = patch.personaMode !== 'off';
    }
    if (patch.useArtPacks !== undefined && typeof patch.useArtPacks !== 'boolean') {
        throw new StoreError(400, 'bad_use_art_packs', 'That downloaded art setting is not valid.');
    }
    if (patch.matchGmOutfitToGenre !== undefined && typeof patch.matchGmOutfitToGenre !== 'boolean') {
        throw new StoreError(400, 'bad_match_gm_outfit', 'That Game Master outfit setting is not valid.');
    }
    if (patch.openingArt !== undefined && typeof patch.openingArt !== 'boolean') {
        throw new StoreError(400, 'bad_opening_art', 'That opening art setting is not valid.');
    }
    if (patch.autoArt !== undefined) {
        const raw = patch.autoArt;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)
            || (raw.backgrounds !== undefined && typeof raw.backgrounds !== 'boolean')
            || (raw.sprites !== undefined && typeof raw.sprites !== 'boolean')
            || (raw.limit !== undefined && !(Number.isInteger(raw.limit) && raw.limit >= 1 && raw.limit <= 4))) {
            throw new StoreError(400, 'bad_auto_art', 'That automatic art setting is not valid.');
        }
    }
    if (patch.streamStory !== undefined) {
        patch.streamStory = Boolean(patch.streamStory);
    }
    if (patch.storyCalls !== undefined) {
        if (!STORY_CALL_MODES.includes(patch.storyCalls)) {
            throw new StoreError(400, 'bad_story_calls', 'That story call mode is not valid.');
        }
    }
    if (patch.audio !== undefined && !isAudioSettingsPatch(patch.audio)) {
        throw new StoreError(400, 'bad_audio_settings', 'Those sound settings are not valid.');
    }
    if (patch.surpriseProfile !== undefined && !isSurpriseProfile(patch.surpriseProfile)) {
        throw new StoreError(400, 'bad_surprise_profile', 'That Surprise Me connection is not valid.');
    }
    if (patch.builder !== undefined) {
        const check = validateBuilderSettings(patch.builder);
        if (!check.ok) throw new StoreError(400, check.code, check.message);
        patch.builder = check.value;
    }
    let broadcast = null;
    const saved = await writeSettings(accountRoot, body.revision, (settings, root) => {
        if (patch.chatroomStyle !== undefined && resolveStyle(readStyles(root), patch.chatroomStyle).missing) {
            throw new StoreError(409, 'chatroom_style_missing', 'That Chatroom style no longer exists. Pick another.', {
                settings: settingsView(settings, root),
            });
        }
        const prevValues = { ...SETTINGS_DEFAULTS, ...settings.values };
        const nextValues = { ...SETTINGS_DEFAULTS, ...settings.values, ...patch };
        // The old 'Share appearance notes' choice: accepted from an open older page, ignored, and dropped here.
        delete nextValues.workshopShareAppearance;
        if (patch.prose !== undefined) {
            if (typeof patch.prose?.groundedInlineText === 'string' && patch.prose.groundedInlineText.length > GROUNDED_INLINE_TEXT_MAX) {
                throw new StoreError(400, 'bad_prose', `Grounded Prose instructions must be ${GROUNDED_INLINE_TEXT_MAX} characters or fewer.`);
            }
            nextValues.prose = normaliseProseSettings(patch.prose, settings.values?.prose);
        }
        if (patch.toneInstructionDefaults !== undefined) {
            if (!isToneDefaultsPatchValid(patch.toneInstructionDefaults)) {
                throw new StoreError(400, 'bad_tone_defaults', 'That tone default setting is not valid.');
            }
            nextValues.toneInstructionDefaults = normaliseToneInstructionDefaults(
                patch.toneInstructionDefaults,
                settings.values?.toneInstructionDefaults,
            );
        }
        if (patch.tropeGuard !== undefined) {
            nextValues.tropeGuard = normaliseTropeGuardSettings(patch.tropeGuard, settings.values?.tropeGuard);
        }
        if (patch.audio !== undefined) {
            nextValues.audio = normaliseAudioSettings(patch.audio, settings.values?.audio);
        }
        if (patch.surpriseProfile !== undefined) {
            nextValues.surpriseProfile = normaliseSurpriseProfile(patch.surpriseProfile);
        }
        if (patch.builder !== undefined) {
            nextValues.builder = mergeBuilderSettings(settings.values?.builder, patch.builder);
        }
        const directories = accountDirectories.get(root);
        const activeId = directories ? activeSelectedProfileId(accountSettings(directories)) : null;
        if (patch.narrator !== undefined) {
            nextValues.narratorFallbacks = dropPrimaryFallbacks(nextValues.narratorFallbacks, nextValues.narrator, activeId);
        }
        if (patch.narrator !== undefined || patch.narratorFallbacks !== undefined) {
            const check = validateFallbackList(nextValues.narratorFallbacks, { primary: nextValues.narrator, activeSelectedProfileId: activeId });
            if (!check.ok) throw new StoreError(400, check.code, check.message);
            nextValues.narratorFallbacks = check.value;
        }
        for (const role of SPECIALIST_ROLE_IDS) {
            if (patch[role] !== undefined) {
                const check = validateEditorRole(nextValues[role], { activeSelectedProfileId: activeId, label: role });
                if (!check.ok) throw new StoreError(400, check.code, check.message);
                nextValues[role] = check.value;
            }
        }
        if (patch.decision !== undefined || patch.decisionFallbacks !== undefined) {
            const check = validateDecisionFallbacks(nextValues.decisionFallbacks, { primaryDecision: nextValues.decision });
            if (!check.ok) throw new StoreError(400, check.code, check.message);
            nextValues.decisionFallbacks = check.value;
        }
        const prevWebSearch = normalizeWebSearchMode(prevValues.webSearch);
        const nextWebSearch = normalizeWebSearchMode(nextValues.webSearch);
        const prevChatroomEnabled = prevValues.chatroomEnabled === true;
        const nextChatroomEnabled = nextValues.chatroomEnabled === true;
        const prevChatroomStyle = typeof prevValues.chatroomStyle === 'string' && prevValues.chatroomStyle.trim()
            ? prevValues.chatroomStyle.trim()
            : DEFAULT_ROOM_STYLE;
        const nextChatroomStyle = typeof nextValues.chatroomStyle === 'string' && nextValues.chatroomStyle.trim()
            ? nextValues.chatroomStyle.trim()
            : DEFAULT_ROOM_STYLE;
        nextValues.openingArt = nextValues.openingArt === true;
        nextValues.useArtPacks = nextValues.useArtPacks !== false;
        nextValues.autoArt = patch.autoArt !== undefined
            ? normaliseAutoArtSettings({ ...normaliseAutoArtSettings(settings.values?.autoArt), ...patch.autoArt })
            : normaliseAutoArtSettings(settings.values?.autoArt);
        const prevUseArtPacks = prevValues.useArtPacks !== false;
        const nextUseArtPacks = nextValues.useArtPacks !== false;
        const prevAutoArt = normaliseAutoArtSettings(prevValues.autoArt);
        const nextAutoArt = nextValues.autoArt;
        const autoChanged = prevAutoArt.backgrounds !== nextAutoArt.backgrounds
            || prevAutoArt.sprites !== nextAutoArt.sprites
            || prevAutoArt.limit !== nextAutoArt.limit;
        const useArtPacksChanged = prevUseArtPacks !== nextUseArtPacks;
        const artMayOpen = downloadedArtMayOpen(prevUseArtPacks, prevAutoArt, nextUseArtPacks, nextAutoArt);
        const openingArtChanged = (prevValues.openingArt === true) !== nextValues.openingArt;
        broadcast = {
            root,
            webSearchChanged: prevWebSearch !== nextWebSearch,
            chatroomChanged: prevChatroomEnabled !== nextChatroomEnabled || prevChatroomStyle !== nextChatroomStyle,
            enabled: nextChatroomEnabled,
            style: nextChatroomStyle,
            turnedOff: prevChatroomEnabled && !nextChatroomEnabled,
            artChanged: autoChanged || useArtPacksChanged || openingArtChanged,
            autoChanged,
            useArtPacksChanged,
            artMayOpen,
            prevUseArtPacks,
            prevAutoArt,
            autoOn: nextAutoArt.backgrounds || nextAutoArt.sprites,
            useArtPacks: nextUseArtPacks,
        };
        return {
            ...settings,
            values: nextValues,
        };
    });
    if (broadcast?.root && (patch.narrator !== undefined || patch.narratorFallbacks !== undefined || patch.turnChecks !== undefined)) {
        clearAccountFailedLiveChoices(broadcast.root);
    }
    if (broadcast?.chatroomChanged) {
        chatroom.onGlobalSettingsChange(broadcast.root, {
            enabled: broadcast.enabled,
            style: broadcast.style,
            turnedOff: broadcast.turnedOff,
        });
    }
    if (broadcast?.artChanged) {
        if (broadcast.autoChanged || broadcast.useArtPacksChanged) {
            for (const id of activeCampaignIds(broadcast.root)) {
                artQueue.cancelCoveredAutoJobs(broadcast.root, id, {
                    dataRoot: resolveArtDataRoot(broadcast.root),
                    stopTurnedOff: broadcast.autoChanged,
                });
                if (broadcast.artMayOpen && campaignUnlockedDownloadedArt(broadcast, id)) {
                    void pickDownloadedArt(broadcast.root, id, { retry: true });
                }
            }
            broadcastActiveViews(broadcast.root);
        }
    }
    if (broadcast?.webSearchChanged) {
        broadcastActiveViews(broadcast.root);
    }
    return saved;
}

function checkedUi(value) {
    try {
        return checkUi(value);
    } catch (error) {
        if (error instanceof UiSchemaError) throw new StoreError(400, error.code, error.message);
        throw error;
    }
}

export async function putUi(accountRoot, body) {
    const ui = checkedUi(body.ui);
    return writeSettings(accountRoot, body.revision, settings => ({ ...settings, ui }));
}

export async function resetUi(accountRoot, body) {
    const group = body.group ?? null;
    if (group !== null && !UI_GROUPS.includes(group)) throw new StoreError(400, 'bad_ui_value', 'That is not a Table Studio group.');
    return writeSettings(accountRoot, body.revision, settings => ({ ...settings, ui: resetGroup(settings.ui, group) }));
}

function readUiProfile(root, id) {
    const profile = readJson(uiProfilePath(root, id), UI_PROFILE_SCHEMA, { optional: true });
    if (!profile) throw new StoreError(404, 'unknown_ui_profile', 'That saved look no longer exists.');
    return { ...profile, ui: safeUi(profile.ui) };
}

function uiProfileIds(root) {
    let names;
    try {
        names = fs.readdirSync(uiProfilesDir(root));
    } catch (error) {
        if (error?.code === 'ENOENT') return [];
        throw error;
    }
    return names.filter(name => /^[a-z2-7]{20}\.json$/.test(name)).map(name => name.slice(0, -5)).sort();
}

function uiProfileRow(profile) {
    const checked = safeUi(profile.ui);
    return {
        id: profile.id,
        name: typeof profile?.name === 'string' ? profile.name : '',
        preset: checked.preset,
        hasCustomCss: Boolean(checked.style?.css),
        customCssEnabled: Boolean(checked.style?.enabled),
        updatedAt: profile.updatedAt,
    };
}

function uiProfileRows(root) {
    return uiProfileIds(root)
        .map(id => readJson(uiProfilePath(root, id), UI_PROFILE_SCHEMA, { optional: true }))
        .filter(Boolean)
        .map(uiProfileRow)
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.id.localeCompare(b.id));
}

function uniqueProfileName(root, baseName) {
    const safeBase = (typeof baseName === 'string' ? baseName : String(baseName ?? '')).trim() || 'Saved Look';
    const existing = new Set(
        uiProfileRows(root)
            .map(row => (typeof row?.name === 'string' ? row.name.toLowerCase() : ''))
            .filter(Boolean),
    );
    if (!existing.has(safeBase.toLowerCase())) return safeBase;
    for (let n = 2; n <= 99; n += 1) {
        const suffix = ` (${n})`;
        const trimmed = safeBase.slice(0, Math.max(1, UI_PROFILE_NAME_MAX - suffix.length)).trim();
        const candidate = `${trimmed}${suffix}`;
        if (!existing.has(candidate.toLowerCase())) return candidate;
    }
    return safeBase.slice(0, UI_PROFILE_NAME_MAX);
}

function profileName(value) {
    try {
        return checkProfileName(value);
    } catch (error) {
        if (error instanceof UiSchemaError) throw new StoreError(400, error.code, error.message);
        throw error;
    }
}

function writeUiProfile(root, profile) {
    fs.mkdirSync(uiProfilesDir(root), { recursive: true });
    writeJsonAtomic(uiProfilePath(root, profile.id), profile);
    return profile;
}

function addUiProfile(root, name, ui, { disambiguateName = false } = {}) {
    return withLock(`${root}:bk-ui-profiles`, () => {
        if (uiProfileIds(root).length >= UI_PROFILE_LIMIT) {
            throw new StoreError(409, 'too_many_profiles', `You can keep up to ${UI_PROFILE_LIMIT} saved looks. Delete one first.`);
        }
        const finalName = disambiguateName ? uniqueProfileName(root, name) : name;
        const stamp = now();
        const profile = writeUiProfile(root, { schema: UI_PROFILE_SCHEMA, id: newId(), name: finalName, ui: { ...ui, profileId: null }, createdAt: stamp, updatedAt: stamp });
        return { status: 201, body: { profile: uiProfileRow(profile), profiles: uiProfileRows(root) } };
    });
}

export async function listUiProfiles(accountRoot) {
    const root = await ready(accountRoot);
    return { profiles: uiProfileRows(root), limit: UI_PROFILE_LIMIT };
}

export async function createUiProfile(accountRoot, body) {
    const root = await ready(accountRoot);
    return addUiProfile(root, profileName(body.name), checkedUi(body.ui));
}

export async function duplicateUiProfile(accountRoot, id, body = {}) {
    const root = await ready(accountRoot);
    assertCampaignId(id);
    const customName = body?.name === undefined ? null : profileName(body.name);
    return withLock(`${root}:bk-ui-profiles`, () => {
        if (uiProfileIds(root).length >= UI_PROFILE_LIMIT) {
            throw new StoreError(409, 'too_many_profiles', `You can keep up to ${UI_PROFILE_LIMIT} saved looks. Delete one first.`);
        }
        const source = readUiProfile(root, id);
        const sourceName = (typeof source.name === 'string' && source.name.trim()) ? source.name.trim() : 'Saved Look';
        const rawCopyName = customName ?? `${sourceName.slice(0, Math.max(1, UI_PROFILE_NAME_MAX - 7)).trim()} (Copy)`;
        const finalName = uniqueProfileName(root, rawCopyName);
        const stamp = now();
        const profile = writeUiProfile(root, {
            schema: UI_PROFILE_SCHEMA,
            id: newId(),
            name: finalName,
            ui: { ...safeUi(source.ui), profileId: null },
            createdAt: stamp,
            updatedAt: stamp,
        });
        return { status: 201, body: { profile: uiProfileRow(profile), profiles: uiProfileRows(root) } };
    });
}

export async function updateUiProfile(accountRoot, id, body) {
    const root = await ready(accountRoot);
    const name = body.name === undefined ? undefined : profileName(body.name);
    const ui = body.ui === undefined ? undefined : checkedUi(body.ui);
    return withLock(`${root}:bk-ui-profiles`, () => {
        const profile = readUiProfile(root, id);
        const next = writeUiProfile(root, {
            ...profile,
            name: name ?? profile.name,
            ui: ui ? { ...ui, profileId: null } : profile.ui,
            updatedAt: now(),
        });
        return { profile: uiProfileRow(next), profiles: uiProfileRows(root) };
    });
}

export async function deleteUiProfile(accountRoot, id) {
    const root = await ready(accountRoot);
    assertCampaignId(id);
    // The look in use keeps its values: only the link to the saved look goes.
    const settings = readSettings(root);
    if (safeUi(settings.ui).profileId === id) {
        await writeSettings(accountRoot, settings.revision, current => ({ ...current, ui: { ...safeUi(current.ui), profileId: null } }));
    }
    return withLock(`${root}:bk-ui-profiles`, () => {
        readUiProfile(root, id);
        fs.rmSync(uiProfilePath(root, id), { force: true });
        return { removed: true, id, profiles: uiProfileRows(root), settings: settingsView(readSettings(root), root) };
    });
}

export async function exportUiProfile(accountRoot, id) {
    const root = await ready(accountRoot);
    const profile = readUiProfile(root, id);
    const ui = { ...profile.ui, profileId: null };
    return { schema: UI_PROFILE_SCHEMA, name: profile.name, ui, exportedAt: now() };
}

export async function importUiProfile(accountRoot, body) {
    const root = await ready(accountRoot);
    if (Buffer.byteLength(JSON.stringify(body ?? null)) > UI_PROFILE_IMPORT_MAX_BYTES) {
        throw new StoreError(400, 'bad_ui_profile', 'That look file is too large.');
    }
    let file;
    try {
        file = checkUiProfileFile(body);
    } catch (error) {
        if (error instanceof UiSchemaError) throw new StoreError(400, 'bad_ui_profile', error.message);
        throw error;
    }
    return addUiProfile(root, file.name, file.ui, { disambiguateName: true });
}

export async function getCampaignLook(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const meta = inspectRemovableCampaign(root, id);
    const stored = readCampaignLook(root, meta.familyId);
    return {
        campaignId: id,
        familyId: meta.familyId,
        ui: stored?.ui ? safeUi(stored.ui) : null,
        updatedAt: stored?.updatedAt ?? null,
    };
}

export async function putCampaignLook(accountRoot, id, body) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    assertNotFenced(root, [id]);
    const meta = inspectRemovableCampaign(root, id);
    const ui = body?.ui === null || body?.ui === undefined ? null : checkedUi(body.ui);
    const saved = await writeCampaignLook(root, meta.familyId, ui);
    return {
        campaignId: id,
        familyId: meta.familyId,
        ui: saved.ui,
        updatedAt: saved.updatedAt,
    };
}

export async function getCampaignColours(accountRoot, id, { cursor = '', limit = 64 } = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const meta = inspectRemovableCampaign(root, id);
    const stored = readCampaignColours(root, meta.familyId);
    const paged = pageCampaignColours(stored.entries, { cursor, limit });
    return {
        campaignId: id,
        familyId: meta.familyId,
        revision: stored.revision,
        entries: stored.entries,
        items: paged.items,
        total: paged.total,
        nextCursor: paged.nextCursor,
        updatedAt: stored.updatedAt,
    };
}

export async function putCampaignColours(accountRoot, id, body) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    assertNotFenced(root, [id]);
    const meta = inspectRemovableCampaign(root, id);
    let changes = [];
    if (body?.changes !== undefined) {
        const checked = checkColourChangeList(body.changes);
        if (!checked.ok) {
            throw new StoreError(400, checked.code || 'bad_colours', checked.detail || 'That colour change is not valid.');
        }
        changes = checked.changes;
    }
    const saved = await updateCampaignColours(root, meta.familyId, {
        revision: body?.revision,
        changes,
        resetAll: body?.resetAll === true,
        preserveLocked: body?.preserveLocked !== false,
    });
    if (saved.conflict) {
        throw new StoreError(409, 'colours_conflict', 'Dialogue colours changed in another window. Refresh and try again.');
    }
    return {
        campaignId: id,
        familyId: meta.familyId,
        revision: saved.revision,
        entries: saved.entries,
        total: Object.keys(saved.entries).length,
        nextCursor: null,
        updatedAt: saved.updatedAt,
    };
}

// What an archived adventure can be restarted from. The archive itself is never changed.
function restartOptionsFor(save) {
    const fromSave = save?.available === true && !save.slots;
    return {
        fromBeginning: true,
        fromSave,
        savedTurn: fromSave ? save.turn ?? null : null,
        savedAct: fromSave ? save.act ?? null : null,
    };
}

function archivedRows(root) {
    const register = readRegister(root) ?? emptyRegister();
    return Object.entries(register.campaigns)
        .filter(([, row]) => row.status === 'archived' && !row.removedFromDevice)
        .map(([id, row]) => ({ id, ...row }))
        .sort((a, b) => String(b.endedAt ?? '').localeCompare(String(a.endedAt ?? '')) || a.id.localeCompare(b.id));
}

// The Hall of Records lists every campaign, and every kamige once.
function archivedRowsOf(root, kind) {
    const rows = ofKind(archivedRows(root), kind);
    return kind === 'kamige' ? hallRows(root, rows, key => kamigeWorld(root, key)) : rows;
}

export async function listArchive(accountRoot, { cursor = 0, limit = 20, kind = null } = {}) {
    const root = await ready(accountRoot);
    const rows = archivedRowsOf(root, kind);
    const page = rows.slice(cursor, cursor + limit).map(row => {
        const save = saveSummary(root, { campaignId: row.id, registerRow: row });
        const tierDisplayLabel = row.tier === 'ironcat' && row.continuedFromSave
            ? 'Ironcat · Continued from save'
            : null;
        return {
            id: row.id,
            title: row.title ?? null,
            tier: row.tier ?? null,
            length: row.length ?? null,
            turn: row.turn,
            startedAt: row.startedAt ?? null,
            endedAt: row.endedAt ?? null,
            ending: row.ending ?? null,
            familyId: row.familyId ?? row.id,
            ...(row.kamigeId ? { kamigeId: row.kamigeId, found: row.found } : {}),
            continuedFromSave: row.continuedFromSave === true,
            restartedFrom: row.restartedFrom ?? null,
            closure: row.closure ?? null,
            ...(tierDisplayLabel ? { tierDisplayLabel } : {}),
            save,
            restart: restartOptionsFor(save),
        };
    });
    const next = cursor + page.length;
    return { items: page, cursor: next < rows.length ? String(next) : null, total: rows.length };
}

function openArchive(root, id) {
    if (registerRow(root, id)?.status === 'removed') {
        throw new StoreError(410, 'campaign_removed', 'That chronicle was removed from this device.');
    }
    if (!fs.existsSync(archiveDir(root, id))) {
        throw new StoreError(404, 'not_found', 'No chronicle has that id.');
    }
    return readArchive(root, id);
}

/** Reads a sealed game's own save for its story pictures. A damaged one shows none and stays readable. */
function sealedGame(root, id, read) {
    try {
        const dir = archiveDir(root, id);
        return read(readCampaignMeta(dir), loadState(dir, id, { repair: false }).state);
    } catch {
        return null;
    }
}

export async function getArchive(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const { chronicle } = openArchive(root, id);
        const verification = verifyArchive(root, id);
        const dataRoot = resolveArtDataRoot(accountRoot);
        const art = {
            ...endingPlateArt(chronicle?.ending?.class, { dataRoot, useArtPacks: chronicle?.useArtPacks !== false }),
            ...sealedGame(root, id, (campaign, state) => storyEndingArt(id, campaign, state, dataRoot)),
        };
        const row = registerRow(root, id);
        const save = saveSummary(root, { campaignId: id, registerRow: row });
        return {
            chronicle,
            art,
            storyPictures: sealedGame(root, id, (campaign, state) => storyPictureList(id, campaign, state, dataRoot)) ?? [],
            verified: verification.verified,
            verification: verification.status,
            problems: verification.problems,
            save,
            ...(row?.kind === 'kamige' ? { album: endingNote(root, id, key => kamigeWorld(root, key)) } : {}),
            ...chatroom.summary(root, archiveDir(root, id), { readOnly: true }),
            ...(verification.verified ? { restart: restartOptionsFor(save) } : {}),
        };
    });
}

export function chronicleText(chronicle) {
    const lines = [
        chronicle.title,
        `${chronicle.character?.name ?? 'Unknown'} - ${chronicle.difficulty}, ${chronicle.length}`,
        '',
    ];
    if (chronicle.opening?.text) lines.push(chronicle.opening.text, '');
    const openingPropText = formatStagePropText(chronicle.opening?.prop);
    if (openingPropText) lines.push(openingPropText, '');
    for (const turn of chronicle.turns ?? []) {
        lines.push(`Turn ${turn.n}`);
        if (turn.narration) lines.push(turn.narration);
        const turnPropText = formatStagePropText(turn.prop);
        if (turnPropText) lines.push(turnPropText);
        if (turn.roll !== null && turn.roll !== undefined) lines.push(`Rolled ${turn.roll} vs ${turn.target}: ${turn.outcome}`);
        lines.push('');
    }
    for (const battle of chronicle.battles ?? []) {
        lines.push(battleSummaryLine(battle));
    }
    if (chronicle.battles?.length) lines.push('');
    if (chronicle.party?.fallen?.length) {
        lines.push('The Fallen');
        for (const fallen of chronicle.party.fallen) lines.push(`${fallen.name}, turn ${fallen.turn}: ${fallen.cause}`);
        lines.push('');
    }
    if (chronicle.party?.parted?.length) {
        lines.push('Parted Ways');
        for (const parted of chronicle.party.parted) lines.push(`${parted.name}, turn ${parted.turn}: ${parted.reason}`);
        lines.push('');
    }
    if (chronicle.ending) lines.push(`${chronicle.ending.title}: ${chronicle.ending.cause ?? ''}`.trim());
    if (chronicle.epilogue?.text) lines.push('', chronicle.epilogue.text);
    if (chronicle.epitaph) lines.push('', chronicle.epitaph);
    return `${lines.join('\n').trim()}\n`;
}

export async function exportArchive(accountRoot, id, format = 'json') {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const { chronicle, seal } = openArchive(root, id);
        if (format === 'text') return { type: 'text/plain; charset=utf-8', filename: `${id}.txt`, body: chronicleText(chronicle) };
        return { type: 'application/json; charset=utf-8', filename: `${id}.json`, body: `${JSON.stringify({ chronicle, seal }, null, 2)}\n` };
    });
}

function inspectRemovableCampaign(root, id, { requireArchived = false } = {}) {
    const row = registerRow(root, id);
    if (row?.status === 'removed' || row?.removedFromDevice === true) {
        throw new StoreError(410, 'campaign_removed', 'That campaign was removed from this device.');
    }
    const liveExists = fs.existsSync(campaignDir(root, id));
    const archiveExists = fs.existsSync(archiveDir(root, id));
    if (requireArchived) {
        if (!archiveExists) {
            throw new StoreError(404, 'not_found', 'No chronicle has that id.');
        }
        const { chronicle } = readArchive(root, id);
        const familyId = chronicle?.origin?.familyId || row?.familyId || id;
        return {
            kind: 'archived',
            status: 'archived',
            title: chronicle?.title || row?.title || '',
            seq: row?.seq ?? null,
            familyId,
        };
    }
    if (liveExists) {
        const loaded = loadCampaign(root, id);
        const status = loaded.state?.status === 'ending' ? 'ending' : 'active';
        return {
            kind: 'live',
            status,
            title: loaded.campaign?.title || loaded.campaign?.frozen?.title || row?.title || '',
            seq: loaded.state?.seq ?? 0,
            familyId: familyIdFor(loaded.campaign),
        };
    }
    if (archiveExists) {
        const { chronicle } = readArchive(root, id);
        const familyId = chronicle?.origin?.familyId || row?.familyId || id;
        return {
            kind: 'archived',
            status: 'archived',
            title: chronicle?.title || row?.title || '',
            seq: row?.seq ?? null,
            familyId,
        };
    }
    throw new StoreError(404, 'not_found', 'No campaign has that id.');
}

// The confirmation covers the whole family: its record revision and its one
// playable run. Anything that changed since the prompt opened is refused.
function checkRemovalConfirmation(root, id, target, body) {
    if (body?.confirm !== target.title) {
        const label = target.kind === 'archived' ? 'chronicle' : 'campaign';
        throw new StoreError(400, 'confirm_mismatch', `Type the ${label} title exactly to remove it.`);
    }
    if (body?.status && body.status !== target.status) {
        throw new StoreError(409, 'campaign_status_changed', 'That campaign changed state before it could be removed.');
    }
    if (target.kind === 'live' && body?.seq !== undefined && body.seq !== target.seq) {
        throw new StoreError(409, 'stale_seq', 'That campaign advanced while you were confirming removal.');
    }
    const scope = familyScope(readRegister(root), target.familyId);
    const family = readFamily(root, target.familyId);
    const otherLive = scope.liveId && scope.liveId !== id;
    const stale = (body?.revision !== undefined && body.revision !== family.revision)
        || ((otherLive || body?.liveId !== undefined) && (body?.liveId ?? null) !== scope.liveId)
        || ((otherLive || body?.liveSeq !== undefined) && (body?.liveSeq ?? null) !== scope.liveSeq);
    if (stale) {
        throw new StoreError(409, 'stale_family', 'This campaign changed while you were confirming. Check what will be removed and try again.');
    }
}

// Puts back any job a run was waiting for when its removal did not happen.
async function resumeAfterFailedRemoval(root, ids) {
    for (const runId of ids) {
        await withLock(campaignLockKey(root, runId), () => {
            if (!fs.existsSync(campaignDir(root, runId))) return;
            try {
                ensureJob(root, runId, loadCampaign(root, runId).state);
            } catch {
                // An unreadable run is left for recovery to report.
            }
        });
    }
}

/**
 * Durably deletes either a live (`active` / `ending`) or `archived` campaign
 * (and any sibling runs and one-time save belonging to its campaign family):
 * verifies exact title confirmation and the confirmed family snapshot, fences
 * & cancels all active narration and QIG work, writes a durable delete intent
 * under `runtime/deletions/`, moves files out of discoverable roots,
 * tombstones primary + shadow registers, purges quarantined trees + assets +
 * checkpoints, and broadcasts `removed`.
 */
export async function removeCampaign(accountRoot, id, body = {}, { requireArchived = false } = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);

    const inspected = await withLock(campaignLockKey(root, id), () => {
        const target = inspectRemovableCampaign(root, id, { requireArchived });
        checkRemovalConfirmation(root, id, target, body);
        return target;
    });

    const relatedIds = collectFamilyRunIds(root, id, { familyId: inspected.familyId }).runIds;
    // Every run in the family is marked closing before any cancellation is awaited.
    for (const runId of relatedIds) fenceCampaignWork(accountRoot, runId, 'campaign_removed');

    let result = null;
    try {
        for (const runId of relatedIds) {
            await cancelCampaignWork(accountRoot, runId, { fence: true, reason: 'campaign_removed' });
        }
        result = await withLock(campaignLockKey(root, id), () => withLock(accountLockKey(root), () => {
            const current = inspectRemovableCampaign(root, id, { requireArchived });
            checkRemovalConfirmation(root, id, current, body);
            // What an ended kamige left is kept in the Album before the game goes.
            if (registerRow(root, id)?.kind === 'kamige') syncCarry(root);
            const when = now();
            const intent = writeDeleteIntent(root, id, {
                kind: current.kind,
                title: current.title,
                requestedAt: when,
                seq: current.seq,
                status: current.status,
                familyId: current.familyId,
            });
            return executeDeleteRollForward(root, id, { at: when, intent });
        }));
    } finally {
        for (const runId of relatedIds) {
            unfenceCampaignWork(accountRoot, runId);
        }
        if (!result) await resumeAfterFailedRemoval(root, relatedIds);
    }

    const removedIds = [...new Set([...result.removedIds, ...relatedIds])].sort();
    for (const runId of removedIds) {
        const sKey = streamKey(root, runId);
        failedLiveChoices.delete(sKey);
        storytellerNotices.delete(sKey);
        sideNotices.delete(sKey);
        publishTerminal(root, runId, { type: 'removed', id: runId });
    }
    return {
        removed: true,
        id,
        familyId: result.familyId ?? inspected.familyId,
        removedIds,
        kind: inspected.kind,
        status: inspected.status,
        tombstone: result.tombstone,
    };
}

// Compatibility endpoint for archived chronicle deletion; shares durable roll-forward engine.
export async function removeArchive(accountRoot, id, body) {
    return removeCampaign(accountRoot, id, body, { requireArchived: true });
}

let qigOverride = null;

function directoriesFor(root, accountRoot) {
    return accountDirectories.get(root) ?? (accountRoot ? { root: accountRoot } : null);
}

export async function getQigArtStatus(accountRoot, options = {}) {
    const root = await ready(accountRoot);
    const directories = options.directories ?? directoriesFor(root, accountRoot);
    const settingsOverride = options.settingsOverride ?? qigOverride?.settings ?? null;
    return getQigStatus({ directories, settingsOverride });
}

export async function listCampaignArtAssets(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const { archived } = resolveCampaignOrArchiveDir(root, id);
    const listed = listCampaignAssets(root, id);
    let slots = {};
    let packDefaults = { sceneBg: null, gmSprites: {} };
    let storyPictures = [];
    if (archived) {
        const { chronicle } = openArchive(root, id);
        slots = clone(chronicle?.assets ?? {});
        storyPictures = sealedGame(root, id, (campaign, state) => storyPictureList(id, campaign, state, resolveArtDataRoot(root))) ?? [];
    } else {
        const loaded = loadCampaign(root, id);
        slots = clone(loaded.state?.assets ?? {});
        const dataRoot = resolveArtDataRoot(root);
        storyPictures = storyPictureList(id, loaded.campaign, loaded.state, dataRoot);
        const useArtPacks = loaded.state?.table?.useArtPacks !== false;
        const world = readWorld(loaded.dir);
        const assetsManifest = loaded.dir ? readAssetManifest(loaded.dir) : null;
        const artPicks = loaded.dir ? readArtPicks(loaded.dir) : null;
        const baseArt = campaignArt(loaded.campaign, loaded.state, { dataRoot, useArtPacks, world, assetsManifest, artPicks });
        const gm = loaded.campaign?.frozen?.gm;
        const gmAppearance = baseArt?.gmAppearance ?? null;
        const genreKey = lookKeyFor(loaded.campaign?.frozen, loaded.state?.table);
        const baseGmSprites = gmAppearance?.normalSprites
            ? { ...gmAppearance.normalSprites }
            : ((gm?.kind === 'bundled' || gm?.kind === 'house')
                ? { ...(gm.sprites ?? {}), ...(houseGmArtSprites(gm.id, { dataRoot, useArtPacks }) ?? {}) }
                : { ...(gm?.sprites ?? {}) });
        packDefaults = {
            sceneBg: baseArt?.sceneBg ?? null,
            sceneBgChapter: baseArt?.sceneBgChapter ?? null,
            sceneBgInstalled: Boolean(baseArt?.sceneBgInstalled),
            gmSprites: baseGmSprites,
            gmAppearance,
            savedGmOutfits: savedGmOutfitsFor(assetsManifest, loaded.campaign, loaded.state?.table),
            matchGmOutfitToGenre: loaded.state?.table?.matchGmOutfitToGenre !== false,
            gmOutfitChoice: loaded.state?.table?.gmOutfitChoice ? clone(loaded.state.table.gmOutfitChoice) : null,
            wardrobeGenre: genreKey,
            customWorld: isCustomWorld(loaded.campaign?.frozen),
            ownLook: loaded.state?.table?.ownLook === true,
            actorSprites: baseArt?.actorSprites ?? {},
            useArtPacks,
            // An own look never borrows pictures from the packs.
            borrowsPacks: !ownLook(loaded.campaign?.frozen, loaded.state?.table),
            hasGenrePacks: [...installedChaptersSet(dataRoot)].some(chapter => chapter.startsWith('genre-')),
        };
    }
    const qig = await getQigArtStatus(accountRoot);
    let autoArt = normaliseAutoArtSettings();
    let momentCap = MOMENT_ART_MAX;
    let moments = false;
    let seq = null;
    if (!archived) {
        try {
            const loaded = loadCampaign(root, id);
            autoArt = normaliseAutoArtSettings(loaded.state?.table?.autoArt);
            moments = loaded.state?.table?.moments === true;
            momentCap = momentLimit(loaded.state);
            seq = loaded.state?.seq ?? 0;
        } catch { /* default cap */ }
    }
    const autoLimit = autoArt.limit;
    const artJobs = archived
        ? { jobs: [], activeCount: 0, queuedCount: 0, pendingCount: 0, autoUsed: 0, autoLimit, autoRemaining: autoLimit }
        : artQueue.listJobs(root, id, autoLimit);
    return {
        campaignId: id,
        seq,
        archived,
        readOnly: archived,
        assets: listed.assets,
        slots,
        availableSlots: listed.availableSlots,
        persona: listed.persona ?? null,
        packDefaults,
        storyPictures,
        qig,
        autoArt,
        moments,
        momentLimit: momentCap,
        artJobs,
    };
}

export async function uploadCampaignArtAsset(accountRoot, id, body) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), async () => {
        assertNotFenced(root, [id]);
        const result = await uploadCampaignAsset(root, id, body);
        const fresh = loadCampaign(root, id);
        const world = readWorld(fresh.dir);
        const view = viewOf(root, id, fresh, world);
        publish(root, id, { type: 'state', view });
        return {
            asset: result.asset,
            assigned: result.assigned,
            cutout: result.cutout,
            slots: clone(fresh.state?.assets ?? {}),
            campaign: view,
        };
    });
}

export async function cutoutCampaignArtAsset(accountRoot, id, assetId) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), async () => {
        assertNotFenced(root, [id]);
        const result = await cutoutCampaignAsset(root, id, assetId);
        const fresh = loadCampaign(root, id);
        const world = readWorld(fresh.dir);
        const view = viewOf(root, id, fresh, world);
        publish(root, id, { type: 'state', view });
        return {
            asset: result.asset,
            refreshedSlots: result.refreshedSlots,
            cutout: result.cutout,
            slots: clone(fresh.state?.assets ?? {}),
            campaign: view,
        };
    });
}

export async function assignCampaignArtSlot(accountRoot, id, body) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), async () => {
        assertNotFenced(root, [id]);
        const result = assignCampaignSlot(root, id, body);
        const fresh = loadCampaign(root, id);
        const world = readWorld(fresh.dir);
        const view = viewOf(root, id, fresh, world);
        publish(root, id, { type: 'state', view });
        return {
            slot: result.slot,
            asset: result.asset,
            slots: result.slots,
            campaign: view,
        };
    });
}

export async function deleteCampaignArtAsset(accountRoot, id, assetId) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), async () => {
        assertNotFenced(root, [id]);
        const result = removeCampaignAsset(root, id, assetId);
        const fresh = loadCampaign(root, id);
        const world = readWorld(fresh.dir);
        const view = viewOf(root, id, fresh, world);
        publish(root, id, { type: 'state', view });
        return {
            deleted: result.deleted,
            clearedSlots: result.clearedSlots,
            slots: result.slots,
            campaign: view,
        };
    });
}

export async function readCampaignArtAsset(accountRoot, id, assetId) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return readCampaignAssetById(root, id, assetId);
}

/** Workshop: people roster, sprite sets and the account Library. */
export const workshopRoster = (accountRoot, query) => workshop.roster(accountRoot, query);
export const workshopExport = (accountRoot, query) => workshop.exportPlan(accountRoot, query);
export const workshopGenerate = (accountRoot, body) => workshop.generate(accountRoot, body);
export const workshopPreview = (accountRoot, body) => workshop.preview(accountRoot, body);
export const workshopJobs = (accountRoot, query) => workshop.jobs(accountRoot, query);
export const workshopControl = (accountRoot, body) => workshop.control(accountRoot, body);
export const workshopUpload = (accountRoot, body) => workshop.upload(accountRoot, body);
export const workshopClear = (accountRoot, body) => workshop.clear(accountRoot, body);
export const workshopLibrary = (accountRoot, body) => workshop.library(accountRoot, body);
export const readLibraryAsset = (accountRoot, assetId) => workshop.libraryAsset(accountRoot, assetId);
/** The account's Library root, for copying sprites to and from Character Expressions. */
export const libraryRootFor = async directories => {
    rememberDirectories(directories.root, directories);
    return ready(directories.root);
};

export async function listCampaignArtJobs(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const { archived } = resolveCampaignOrArchiveDir(root, id);
    let autoLimit = BK_AUTO_ART_MAX;
    if (!archived) {
        const loaded = loadCampaign(root, id);
        autoLimit = normaliseAutoArtSettings(loaded.state?.table?.autoArt).limit;
    }
    return archived
        ? { campaignId: id, jobs: [], activeCount: 0, queuedCount: 0, pendingCount: 0, autoUsed: 0, autoLimit, autoRemaining: autoLimit }
        : { campaignId: id, ...artQueue.listJobs(root, id, autoLimit) };
}

export async function cancelCampaignArtJob(accountRoot, id, jobId) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    resolveCampaignOrArchiveDir(root, id);
    const res = artQueue.cancelJob(root, id, String(jobId || ''));
    return { campaignId: id, jobId: String(jobId || ''), ...res };
}

export async function generateCampaignArtAsset(accountRoot, id, body, options = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const directories = options.directories ?? directoriesFor(root, accountRoot);
    const purpose = body?.purpose === 'gm-outfit' ? 'gm-outfit' : 'slot';
    const slotInfo = body?.slot ? validateSlot(body.slot) : null;
    const kind = purpose === 'gm-outfit' || body?.kind === 'sprite' || slotInfo?.kind === 'sprite' ? 'sprite' : 'background';
    if (!slotInfo && kind === 'sprite' && purpose !== 'gm-outfit') {
        throw new StoreError(400, 'slot_required', 'Choose whose picture this is first.');
    }
    const slot = slotInfo ? slotInfo.slot : (kind === 'background' ? 'scene' : null);
    const payload = {
        kind,
        slot,
        purpose,
        genre: body?.genre ?? null,
        outfitGroupId: body?.outfitGroupId ?? null,
        wearing: body?.wearing ?? '',
        label: body?.label ?? '',
        subject: body?.subject ?? '',
        styleNote: body?.styleNote ?? '',
        locationName: body?.locationName ?? '',
        actorName: body?.actorName ?? '',
        actorRole: body?.actorRole ?? '',
        expression: body?.expression ?? '',
        noteId: typeof body?.noteId === 'string' ? body.noteId.slice(0, 80) : '',
        chromaKey: body?.chromaKey === 'green' ? 'green' : 'magenta',
        cutout: body?.cutout !== false,
        useReference: body?.useReference !== undefined
            ? Boolean(body.useReference)
            : (purpose === 'gm-outfit' || Boolean(body?.referenceAssetId)),
        referenceSource: body?.referenceSource ?? (purpose === 'gm-outfit' ? 'gm' : null),
        referenceAssetId: body?.referenceAssetId ?? null,
        focal: body?.focal,
        autoAssign: body?.autoAssign !== undefined ? Boolean(body.autoAssign) : (purpose !== 'gm-outfit'),
        chainReference: Boolean(options.chainReference),
        library: options.library ?? null,
        prompts: options.prompts ?? null,
    };

    if (options.preview && body?.expressions !== undefined) {
        return artQueue.previewExpressionPack({
            root,
            directories,
            campaignId: id,
            payload,
            expressions: body.expressions,
            settingsOverride: options.settingsOverride ?? qigOverride?.settings ?? null,
        });
    }

    if (body?.expressions !== undefined) {
        let autoLimit = BK_AUTO_ART_MAX;
        try {
            const loaded = loadCampaign(root, id);
            autoLimit = normaliseAutoArtSettings(loaded.state?.table?.autoArt).limit;
        } catch { /* validate inside enqueueExpressionPack */ }
        const queued = await artQueue.enqueueExpressionPack({
            root,
            directories,
            campaignId: id,
            payload,
            expressions: body.expressions,
            autoLimit,
            qigRunner: options.qigRunner ?? qigOverride?.runner ?? null,
            settingsOverride: options.settingsOverride ?? qigOverride?.settings ?? null,
        });
        return { background: true, accepted: true, ...queued };
    }

    if (body?.backgroundJob === true) {
        let autoLimit = BK_AUTO_ART_MAX;
        try {
            const loaded = loadCampaign(root, id);
            autoLimit = normaliseAutoArtSettings(loaded.state?.table?.autoArt).limit;
        } catch { /* validate inside enqueue */ }
        const queued = await artQueue.enqueue({
            root,
            directories,
            campaignId: id,
            payload,
            auto: Boolean(body?.auto),
            autoLimit,
            qigRunner: options.qigRunner ?? qigOverride?.runner ?? null,
            settingsOverride: options.settingsOverride ?? qigOverride?.settings ?? null,
            applyOutfit: purpose === 'gm-outfit' && body?.applyOutfit !== false,
        });
        return { background: true, ...queued };
    }

    // Synchronous path: prepare under a short lock, run provider outside the
    // lock so turns stay responsive, then commit under a second short lock.
    const prepared = await withLock(campaignLockKey(root, id), () => {
        if (isCampaignFenced(root, id)) {
            throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
        }
        assertWritableCampaign(root, id);
        return prepareCampaignQigRequest({
            root,
            campaignId: id,
            directories,
            ...payload,
            auto: Boolean(body?.auto),
            settingsOverride: options.settingsOverride ?? qigOverride?.settings ?? null,
            getArtInstructions: () => readSettings(root).values?.artInstructions ?? '',
            getGlobalArtCues: () => readSettings(root).values?.workshopGlobalArtCues ?? '',
        });
    });

    await applyWrittenPrompt({
        root,
        prepared,
        ask: (brief, askOptions) => promptAsker.ask(root, id, brief, askOptions),
        signal: options.signal ?? null,
    });
    const encoded = await runCampaignQigProvider({
        prepared,
        directories,
        qigRunner: options.qigRunner ?? qigOverride?.runner ?? null,
        signal: options.signal ?? null,
    });

    return withLock(campaignLockKey(root, id), () => {
        if (isCampaignFenced(root, id)) {
            throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
        }
        const generated = commitCampaignQigAsset({
            root,
            campaignId: id,
            prepared,
            encoded,
        });
        let fresh = loadCampaign(root, id);
        if (purpose === 'gm-outfit' && body?.applyOutfit !== false) {
            fresh = applyGeneratedOutfit(root, id, fresh, generated.asset?.outfitGroup?.groupId);
        }
        const world = readWorld(fresh.dir);
        const view = viewOf(root, id, fresh, world);
        publish(root, id, { type: 'state', view });
        return {
            asset: generated.asset,
            slot: generated.slot,
            usedEditMode: generated.usedEditMode,
            cutoutApplied: generated.cutoutApplied,
            view,
        };
    });
}

/**
 * Runs J10 (sprite expression/actor shortlist) and J11 (scene background shortlist)
 * for the live campaign, falling back cleanly when Jev is off or slow.
 */
export async function selectCampaignVisuals(accountRoot, id, {
    sceneText = '',
    tone = '',
    inBattle = false,
    signal = null,
    timeoutMs,
} = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const loaded = openLive(root, id);
    const world = readWorld(loaded.dir);
    const view = viewOf(root, id, loaded, world);
    const decision = await decisionFor(root);

    const gm = view.frozen?.gm;
    const gmName = gm?.displayName || 'Narrator';
    const spriteCandidates = [];
    for (const expr of ['neutral', 'pleased', 'dramatic', 'worried', 'mischievous', 'battle']) {
        if (gm?.sprites?.[expr]) {
            spriteCandidates.push({
                id: `gm:${expr}`,
                actorId: 'gm',
                slot: `gm:${expr}`,
                label: `${gmName} (${expr})`,
                expression: expr,
                summary: `${gmName} showing a ${expr} expression`,
            });
        }
    }
    for (const npc of view.state?.npcs ?? []) {
        spriteCandidates.push({
            id: `cast:${npc.id}`,
            actorId: npc.id,
            slot: `cast:${npc.id}`,
            label: npc.name,
            expression: npc.expression || 'neutral',
            summary: npc.role || npc.name,
        });
    }

    const bgCandidates = [];
    const locId = view.state?.scene?.location;
    const locName = view.state?.scene?.locationName || '';
    const assignedSlots = loaded.state?.assets ?? {};
    if (locId && assignedSlots[`location:${locId}`]?.url) {
        bgCandidates.push({
            id: assignedSlots[`location:${locId}`].assetId || `location:${locId}`,
            slot: `location:${locId}`,
            label: assignedSlots[`location:${locId}`].label || locName || 'Location backdrop',
            url: assignedSlots[`location:${locId}`].url,
            source: assignedSlots[`location:${locId}`].source || 'custom',
            priority: 30,
        });
    }
    if (assignedSlots.scene?.url) {
        bgCandidates.push({
            id: assignedSlots.scene.assetId || 'scene',
            slot: 'scene',
            label: assignedSlots.scene.label || 'Scene backdrop',
            url: assignedSlots.scene.url,
            source: assignedSlots.scene.source || 'custom',
            priority: 20,
        });
    }
    if (view.art?.sceneBg) {
        bgCandidates.push({
            id: 'pack-scene',
            slot: 'pack',
            label: locName || view.state?.scene?.title || 'Pack backdrop',
            url: view.art.sceneBg,
            source: 'pack',
            priority: 10,
        });
    }

    const text = sceneText || loaded.state?.turns?.at(-1)?.narration || loaded.state?.opening?.text || '';
    const [sprite, background] = await Promise.all([
        selectSpriteVisual(decision, {
            sceneText: text,
            candidates: spriteCandidates,
            inBattle: inBattle || loaded.state?.mode === 'battle',
            tone,
            signal,
            timeoutMs,
        }),
        selectSceneBackground(decision, {
            sceneText: text,
            locationName: locName,
            candidates: bgCandidates,
            signal,
            timeoutMs,
        }),
    ]);
    return { sprite, background };
}

function isCampaignBusy(root, id) {
    if (runner.liveFor(streamKey(root, id))) return true;
    if (fs.existsSync(campaignDir(root, id))) {
        try {
            const loaded = loadCampaign(root, id);
            if (isOpeningPending(root, id, loaded.state)) return true;
        } catch {
            // Let load/save validate the folder itself.
        }
    }
    return false;
}

export async function getCampaignSave(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const row = registerRow(root, id);
    if (row?.status === 'removed' || row?.removedFromDevice === true) {
        throw new StoreError(410, 'campaign_removed', 'That campaign was removed from this device.');
    }
    if (fs.existsSync(campaignDir(root, id))) {
        return withLock(campaignLockKey(root, id), () => {
            const loaded = openLive(root, id);
            return saveSummary(root, {
                campaignId: id,
                campaign: loaded.campaign,
                state: loaded.state,
                busy: isCampaignBusy(root, id),
            });
        });
    }
    if (fs.existsSync(archiveDir(root, id))) {
        return saveSummary(root, { campaignId: id, registerRow: row });
    }
    throw new StoreError(404, 'not_found', 'No campaign has that id.');
}

/** Whether an id is a run of a kamige, also one that a load has set aside. */
function isKamigeRun(root, id) {
    return registerRow(root, id)?.kind === 'kamige' || tellingOf(root, id) !== resolveFamilyId(root, id);
}

function pictureOf(root, id, dir) {
    try {
        const campaign = readCampaignMeta(dir);
        const saved = readJson(path.join(dir, 'state.json'), null);
        const state = { ...saved, assets: rebaseAssetSlots(saved.assets, id) };
        const assetsManifest = readAssetManifest(dir);
        const art = campaignArt(campaign, state, { dataRoot: resolveArtDataRoot(root), useArtPacks: state.table?.useArtPacks !== false, world: readWorld(dir), assetsManifest });
        return applyCampaignAssetOverrides({ state, art, gmSprites: {}, gmAppearance: art?.gmAppearance ?? null, gm: campaign.frozen?.gm ?? null, assetsManifest }).art?.sceneBg ?? null;
    } catch {
        // A save without its picture still loads.
        return null;
    }
}

export async function listKamigeSaves(accountRoot, id) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    if (!isKamigeRun(root, id)) throw new StoreError(409, 'not_a_kamige', 'This game is not a kamige, so it has no save slots.');
    const familyId = tellingOf(root, id);
    const { liveId } = familyScope(readRegister(root), familyId);
    const live = liveId ? openLive(root, liveId) : null;
    const notice = slotsNotice(root, familyId);
    const slots = publicSlots(root, familyId).map(({ saved, ...slot }) => {
        const shown = { ...saved };
        delete shown.place;
        return { ...slot, saved: saved ? { ...shown, picture: pictureOf(root, liveId ?? id, slotDirOf(root, familyId, slot.slot)) } : null };
    });
    return {
        slots,
        liveId,
        liveSeq: live?.state.seq ?? null,
        // A finished story keeps no 'Before your last load'.
        ended: !live || live.state.status !== 'active',
        canSave: Boolean(live) && canSaveKamige(live.state, { busy: isCampaignBusy(root, liveId) }).ok,
        ...(notice ? { notice } : {}),
    };
}

export async function removeKamigeSave(accountRoot, id, slot) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    if (!isKamigeRun(root, id)) throw new StoreError(409, 'not_a_kamige', 'This game is not a kamige, so it has no save slots.');
    const familyId = tellingOf(root, id);
    const liveOf = () => familyScope(readRegister(root), familyId).liveId;
    const remove = () => {
        const live = liveOf();
        return deleteSlot(root, familyId, slot, { busy: Boolean(live) && isCampaignBusy(root, live) });
    };
    const liveId = liveOf();
    await (liveId ? withLock(campaignLockKey(root, liveId), remove) : remove());
    return listKamigeSaves(accountRoot, id);
}

async function saveKamige(accountRoot, root, id, body) {
    if (body.confirm !== true || !body.slot) throw new StoreError(400, 'confirm_required', 'Choose a slot, then save.');
    return withLock(campaignLockKey(root, id), async () => {
        const loaded = openLive(root, id, { write: true });
        if (Number.isInteger(body.seq) && body.seq !== loaded.state.seq) {
            throw new StoreError(409, 'stale_state', 'The story moved on before saving. Open the save list again.');
        }
        await saveToSlot(root, loaded, body.slot, { busy: isCampaignBusy(root, id), replace: body.replace === true, at: now() });
        publish(root, id, { type: 'state', view: viewOf(root, id, openLive(root, id)) });
        return { status: 201, body: await listKamigeSaves(accountRoot, id) };
    });
}

export async function saveCampaignOnce(accountRoot, id, body = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    if (isKamigeRun(root, id)) return saveKamige(accountRoot, root, id, body ?? {});
    if (body?.confirm !== true) {
        throw new StoreError(400, 'confirm_required', 'Confirm before spending your one-time save.');
    }
    // The run is read under its campaign lock, the lock every play command
    // commits under, so the save checks the state it actually copies.
    return withLock(campaignLockKey(root, id), async () => {
        const loaded = openLive(root, id, { write: true });
        const result = await createOneTimeSave(root, {
            campaign: loaded.campaign,
            world: loaded.world,
            state: loaded.state,
            campaignDir: loaded.dir,
            expectedSeq: body.seq,
            expectedRevision: body.revision ?? null,
            requestId: body.requestId,
            busy: isCampaignBusy(root, id),
            at: now(),
        });
        const refreshed = openLive(root, id);
        const view = viewOf(root, id, refreshed);
        publish(root, id, { type: 'state', view });
        return {
            status: result.idempotent ? 200 : 201,
            body: {
                ...result,
                campaign: view,
            },
        };
    });
}

// Takes the campaign locks for several runs in one fixed order.
function withCampaignLocks(root, ids, work) {
    const sorted = [...new Set(ids.filter(isCampaignId))].sort();
    const run = index => (index >= sorted.length ? work() : withLock(campaignLockKey(root, sorted[index]), () => run(index + 1)));
    return run(0);
}

function assertNotFenced(root, ids) {
    for (const runId of ids) {
        if (isCampaignId(runId) && isCampaignFenced(root, runId)) {
            throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
        }
    }
}

function confirmedField(body, name) {
    return body && Object.prototype.hasOwnProperty.call(body, name) ? body[name] : undefined;
}

export async function loadCampaignFromSave(accountRoot, id, body = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const kamige = isKamigeRun(root, id);
    if (body?.confirm !== true || (kamige && !body.slot)) {
        throw new StoreError(400, 'confirm_required', kamige ? 'Choose a save, then load it.' : 'Confirm before loading from your one-time save.');
    }
    const parkId = body.park ?? body.parkId ?? null;
    const familyId = kamige ? tellingOf(root, id) : resolveFamilyId(root, id);
    const liveId = familyScope(readRegister(root), familyId).liveId;
    const held = [id, liveId, parkId].filter(isCampaignId);
    let result;
    try {
        result = await withCampaignLocks(root, held, () => {
            assertNotFenced(root, held);
            if (kamige) {
                return loadFromSlot(root, {
                    campaignId: id,
                    slot: body.slot,
                    expectedCurrentId: confirmedField(body, 'currentId') ?? null,
                    expectedCurrentSeq: confirmedField(body, 'currentSeq') ?? null,
                    requestId: body.requestId ?? null,
                    parkId,
                    heldIds: held,
                    isJobActive: cid => isCampaignBusy(root, cid),
                    at: now(),
                });
            }
            return loadFromOneTimeSave(root, {
                campaignId: id,
                expectedRevision: body.revision ?? null,
                expectedCurrentId: confirmedField(body, 'currentId'),
                expectedCurrentSeq: confirmedField(body, 'currentSeq'),
                requestId: body.requestId ?? null,
                parkId,
                heldIds: new Set(held),
                isJobActive: cid => isCampaignBusy(root, cid),
                at: now(),
            });
        });
    } catch (error) {
        // A load cut short after its folder moved finishes on the next recovery.
        if (fs.existsSync(kamige ? kamigeLoadDir(root, familyId) : loadIntentPath(root, familyId))) resetRecoveryMemo(root);
        throw error;
    }
    if (result.predecessorId) {
        // A kamige's run without an ending is gone, not sealed.
        const type = kamige && !fs.existsSync(archiveDir(root, result.predecessorId)) ? 'removed' : 'sealed';
        if (type === 'removed') void artQueue.cancelCampaignJobs(root, result.predecessorId, { waitMs: 500 });
        publishTerminal(root, result.predecessorId, { type, id: result.predecessorId });
    }
    let loaded = openLive(root, result.id);
    loaded = await upgradeLiveOffer(root, result.id, loaded, readWorld(loaded.dir));
    const view = viewOf(root, result.id, loaded);
    return {
        status: result.idempotent ? 200 : 201,
        body: {
            id: result.id,
            campaignId: result.id,
            familyId: result.familyId,
            revision: result.revision,
            loadedTurn: result.loadedTurn,
            loadCount: result.loadCount,
            parkedId: result.parkedId ?? null,
            tierDisplayLabel: view.frozen?.tierDisplayLabel ?? null,
            idempotent: result.idempotent === true,
            campaign: view,
        },
    };
}

/** The opening of a kamige played again, told to somebody who remembers what they have found since. */
function rememberTellings(root, { dir, campaign, world, seed, state }, at) {
    if (!state.kamige) return state;
    const carried = carriedInto(root, kamigeKeyOf(campaign), world);
    if (canonicalJson(carried) === canonicalJson(state.kamige.carried ?? null)) return state;
    const fresh = { ...state, opening: null, kamige: { ...state.kamige, carried } };
    const game = { ...gameFor({ dir, campaign, state: fresh, seed }, world, at), persona: readPersona(dir) };
    return tm.applyPreview(fresh, tm.openingEvents(fresh, game), at);
}

/** The kamige of this account as it stands now, or null when it is gone. */
function kamigeWorld(root, key) {
    try {
        const { world } = scenarioEntry(root, key);
        if (world?.sealed?.kamige) return world;
    } catch {
        // Not one of the bundled ones: it may be a build.
    }
    try {
        const build = isCampaignId(key) ? readBuild(root, key)?.build : null;
        return build?.kind === 'kamige' ? kamigeOutline(build) : null;
    } catch {
        // A damaged build keeps its Album; only what the build itself says is missing.
        return null;
    }
}

/** The kamige the Album shows: the bundled ones, and the player's own once they were played. */
const kamigeCards = root => [
    ...bundledCards('kamige', resolveArtDataRoot(root)),
    ...listBuilds(root, { kind: 'kamige' }).filter(card => card.kind === 'kamige' && (fs.existsSync(carryPath(root, card.id)) || fs.existsSync(readRecordPath(root, card.id)))),
];

function keepEndedStories(root) {
    const dataRoot = resolveArtDataRoot(root);
    keepEndedStoryMoments(
        root,
        (campaign, state) => storyMoments(campaign, state, dataRoot),
        key => (isChapterInstalled(storyChapterId(key), dataRoot) ? CHAPTER_MAP.get(storyChapterId(key))?.sha256 : null),
    );
}

export async function kamigeAlbum(accountRoot) {
    const root = await ready(accountRoot);
    const dataRoot = resolveArtDataRoot(root);
    noteAlbum(() => keepEndedStories(root));
    return { kamige: albumEntries(root, kamigeCards(root), key => kamigeWorld(root, key), key => isChapterInstalled(storyChapterId(key), dataRoot)) };
}

function assertKamige(root, key) {
    if (!kamigeWorld(root, key) && !syncCarry(root).has(key)) {
        throw new StoreError(404, 'no_kamige', 'There\'s no Album for this one. Only a kamige has an Album. Go back to the Hall and choose one.');
    }
}

/** Sets a damaged Album aside and fills a new one from the finished games. */
export async function rebuildKamige(accountRoot, key) {
    const root = await ready(accountRoot);
    return withLock(accountLockKey(root), async () => {
        assertKamige(root, key);
        rebuildCarry(root, key);
        return { status: 200, body: await kamigeAlbum(accountRoot) };
    });
}

export async function forgetKamige(accountRoot, key, body = {}) {
    const root = await ready(accountRoot);
    if (body.confirm !== true) throw new StoreError(400, 'confirm_required', 'Couldn\'t forget these tellings, so nothing has changed. Try again.');
    return withLock(accountLockKey(root), async () => {
        assertKamige(root, key);
        forgetTellings(root, key);
        return { status: 200, body: await kamigeAlbum(accountRoot) };
    });
}

/** A story picture of one game, once its save has reached it. */
export async function getStoryPicture(accountRoot, id, pictureId, { variant = 'full' } = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const { dir, archived } = resolveCampaignOrArchiveDir(root, id);
    const { campaign, state } = archived
        ? { campaign: readCampaignMeta(dir), state: loadState(dir, id, { repair: false }).state }
        : loadCampaign(root, id);
    return openStoryPicture(campaign, state, pictureId, { variant, dataRoot: resolveArtDataRoot(root) });
}

export async function albumPicture(accountRoot, key, name, { variant = 'full' } = {}) {
    const root = await ready(accountRoot);
    assertKamige(root, key);
    const storyPicture = albumStoryPicture(root, key, name);
    if (storyPicture) {
        const found = resolveArtAsset(storyPicture, { variant, dataRoot: resolveArtDataRoot(root), storyPicture: true });
        if (found.error) throw new StoreError(404, 'not_found', 'This picture has gone missing. The moment still counts.');
        return { bytes: fs.readFileSync(found.filePath), mime: found.contentType };
    }
    const bytes = readAlbumPicture(root, key, name);
    if (!bytes) throw new StoreError(404, 'not_found', 'This picture has gone missing. The moment still counts.');
    return { bytes, mime: 'image/webp' };
}

export async function restartArchivedCampaign(accountRoot, id, body = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    if (body?.confirm !== true) {
        throw new StoreError(400, 'confirm_required', 'Confirm before starting a new copy of this adventure.');
    }
    const parkId = body.park ?? body.parkId ?? null;
    const held = [id, parkId].filter(isCampaignId);
    const result = await withCampaignLocks(root, held, () => {
        assertNotFenced(root, held);
        return restartFromArchive(root, {
            campaignId: id,
            from: body.from,
            requestId: body.requestId ?? null,
            parkId,
            isJobActive: cid => isCampaignBusy(root, cid),
            at: now(),
            reopen: staged => rememberTellings(root, staged, now()),
        });
    });
    let loaded = openLive(root, result.id);
    if (!result.idempotent && loaded.state.kamige) markTold(root, kamigeKeyOf(loaded.campaign));
    const initialTemplate = isInitialTemplateOpening(loaded.state);
    if (!result.idempotent && initialTemplate) ensureOpeningJob(root, result.id);
    if (!initialTemplate) loaded = await upgradeLiveOffer(root, result.id, loaded, readWorld(loaded.dir));
    if (result.parkedId && !result.idempotent) {
        publish(root, result.parkedId, { type: 'state', view: viewOf(root, result.parkedId, openLive(root, result.parkedId)) });
    }
    const view = viewOf(root, result.id, loaded);
    return {
        status: result.idempotent ? 200 : 201,
        body: {
            id: result.id,
            campaignId: result.id,
            sourceId: result.sourceId,
            point: result.point,
            savedTurn: result.savedTurn ?? null,
            parkedId: result.parkedId ?? null,
            idempotent: result.idempotent === true,
            campaign: view,
        },
    };
}

export async function activateCampaign(accountRoot, id, body = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const parkId = body?.park ?? body?.parkId ?? null;
    const held = [id, parkId].filter(isCampaignId);
    const result = await withCampaignLocks(root, held, () => {
        assertNotFenced(root, held);
        return activateParkedCampaign(root, {
            campaignId: id,
            expectedSeq: body?.seq ?? null,
            requestId: body?.requestId ?? null,
            parkId,
            isJobActive: cid => isCampaignBusy(root, cid),
            at: now(),
        });
    });
    let loaded = openLive(root, id);
    loaded = await upgradeLiveOffer(root, id, loaded, readWorld(loaded.dir));
    const view = viewOf(root, id, loaded);
    publish(root, id, { type: 'state', view });
    return { status: 200, body: { ...result, campaign: view } };
}

// ---------------------------------------------------------------------------
// Part B: Unlimited Library Character Cards (read-only against RP library)
// ---------------------------------------------------------------------------

export async function browseCastLibrary(accountRoot, { q = '', tag = '', cursor = '', limit = 48 } = {}) {
    const root = await ready(accountRoot);
    const directories = directoriesFor(root, accountRoot);
    return listCastLibrary(directories, { q, tag, cursor, limit });
}

export async function createDraftCastSelection(accountRoot, body = {}) {
    const root = await ready(accountRoot);
    const initialItems = Array.isArray(body?.items) ? body.items : [];
    return withLock(draftLockKey(root), () => {
        tidyCastSelections(root);
        const created = createCastSelection(root, { items: initialItems, at: now() });
        return { status: 201, body: created };
    });
}

export async function readDraftCastSelection(accountRoot, selectionId) {
    const root = await ready(accountRoot);
    return getCastSelection(root, selectionId);
}

export async function editDraftCastSelection(accountRoot, selectionId, body = {}) {
    const root = await ready(accountRoot);
    const directories = directoriesFor(root, accountRoot);
    return updateCastSelection(root, selectionId, body, directories);
}

export async function removeDraftCastSelection(accountRoot, selectionId) {
    const root = await ready(accountRoot);
    return deleteCastSelection(root, selectionId);
}

export async function freezeDraftCastSelection(accountRoot, selectionId) {
    const root = await ready(accountRoot);
    const selection = getCastSelection(root, selectionId);
    const directories = directoriesFor(root, accountRoot);
    const { manifest } = await buildFrozenCast(selection, directories, { at: now() });
    return {
        status: 202,
        body: {
            id: selection.id,
            revision: selection.revision,
            manifestHash: selection.manifestHash,
            count: manifest?.members?.length ?? 0,
            starters: manifest ? manifest.members.filter(m => m.role === 'starter').length : 0,
            guests: manifest ? manifest.members.filter(m => m.role !== 'starter').length : 0,
            ready: true,
        },
    };
}

export async function listCampaignCast(accountRoot, id, { cursor = '', limit = 48 } = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const { dir, archived } = resolveCampaignOrArchiveDir(root, id);
    const cast = readCampaignCast(dir);
    let state = null;
    if (!archived) {
        const loaded = openLive(root, id);
        state = loaded.state;
    }
    return pageCampaignCast(id, cast, state, { cursor, limit });
}

export async function setCampaignCastPriority(accountRoot, id, body = {}) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    return withLock(campaignLockKey(root, id), () => {
        const loaded = openLive(root, id, { write: true });
        if (loaded.state?.parked === true) {
            throw new StoreError(409, 'campaign_parked', 'Resume this adventure before updating guest priority.');
        }
        if (loaded.state?.status !== 'active') {
            throw new StoreError(409, 'campaign_ended', 'That adventure has already ended.');
        }
        if (body.seq !== undefined && body.seq !== loaded.state.seq) {
            const err = new StoreError(409, 'stale_seq', 'That adventure moved on; refresh and try again.');
            err.state = viewOf(root, id, loaded).state;
            throw err;
        }
        const cast = readCampaignCast(loaded.dir);
        const guestId = body.guestId === null || body.guestId === '' ? null : String(body.guestId);
        let guestName = null;
        if (guestId !== null) {
            const found = (cast?.members ?? []).find(m => m.id === guestId);
            if (!found) {
                throw new StoreError(404, 'unknown_guest', 'That character is not in this adventure cast.');
            }
            guestName = found.name;
        }
        const state = commitEvents(root, id, loaded.state, [{
            type: 'cast.priority-changed',
            turn: loaded.state.turn,
            data: { guestId, guestName },
        }], { at: now(), campaign: loaded.campaign });
        const view = viewOf(root, id, { ...loaded, state });
        publish(root, id, { type: 'state', view });
        const priorityId = typeof state.castPriority === 'string'
            ? state.castPriority
            : (state.castPriority?.guestId ?? null);
        return { priorityId, guestName, state: view.state, campaign: view };
    });
}

export async function getCampaignCastPortrait(accountRoot, id, guestId) {
    assertCampaignId(id);
    const root = await ready(accountRoot);
    const { dir } = resolveCampaignOrArchiveDir(root, id);
    const cast = readCampaignCast(dir);
    const member = (cast?.members ?? []).find(m => m.id === guestId);
    if (!member?.portraitFile) {
        throw new StoreError(404, 'not_found', 'No portrait is frozen for that character.');
    }
    const file = campaignAsset(dir, member.portraitFile);
    if (!fs.existsSync(file)) {
        throw new StoreError(404, 'not_found', 'No portrait is frozen for that character.');
    }
    return {
        type: 'image/png',
        bytes: fs.readFileSync(file),
        etag: `"${member.portraitHash || member.id}"`,
    };
}

/**
 * Before an import replaces this account's files: refuse new generations,
 * stop the running ones and mark their tickets interrupted. Returns the
 * release for the admission fence.
 */
export async function beforeAccountImport(accountRoot, directories = null) {
    const release = fenceAccount(accountRoot);
    try {
        const root = rootFor(accountRoot);
        const draining = [...runner.liveForRoot(root)].map(job => job._settled).filter(Boolean);
        draining.push(...abortAccountWork(root, 'account_import'));
        interruptAccountGenerations(accountRoot, directories ?? accountDirectories.get(root) ?? { root: accountRoot }, 'account_import');
        await Promise.race([Promise.allSettled(draining), new Promise(resolve => setTimeout(resolve, ACCOUNT_DRAIN_MS).unref?.())]);
    } catch (error) {
        release();
        throw error;
    }
    return release;
}

/**
 * A complete-account import replaced this account's Boxes & Kitties files:
 * stops work started on the old files and forgets their recovery, so the next
 * request recovers the imported ones once.
 */
export function afterAccountImport(accountRoot) {
    const root = rootFor(accountRoot);
    abortAccountWork(root, 'account_import');
    resetRecoveryMemo(root);
}

// Test hooks: these never run in normal play.
export const testing = Object.freeze({
    runner,
    failJobs(kind, count, code = 'job_failed', message = null) {
        jobFaults.set(kind, { remaining: count, code, message });
    },
    clearFaults() {
        jobFaults.clear();
    },
    setQig(override) {
        qigOverride = override ?? null;
    },
    // Runs the after-turn moment check now instead of in a microtask.
    queueMomentArt(accountRoot, id) {
        const root = rootFor(accountRoot);
        return queueMomentArt(root, id, accountDirectories.get(root) ?? null, resolveArtDataRoot(root));
    },
    // Narrates with a scripted provider: { binding, generate, orchestration }; null restores settings.
    setNarrator(narrator) {
        narratorOverride = narrator ? { directories: null, orchestration: 'auto', ...narrator } : null;
    },
    // Stands in for the generation layer ({ profiles, service, version }), so the
    // saved Storyteller choice resolves without real secrets; null restores it.
    setGenerationModules(modules) {
        generationOverride = modules ?? null;
    },
    // Lists a card's expression sprites without the protected media store.
    setSpriteLister(lister) {
        spriteListerOverride = lister;
    },
    // Uses this Decision role connection (createDecision) or null for off; undefined restores settings.
    setDecision(decision) {
        decisionOverride = decision === undefined ? NO_OVERRIDE : decision;
    },
    // The J15 answer waiting for a campaign's current battle round, if any.
    tactics(accountRoot, id) {
        return waitForTactics(rootFor(accountRoot), id);
    },
    async idle() {
        while (talkReplyWork.size || puzzleDrafts.size) await Promise.allSettled([...talkReplyWork, ...puzzleDrafts.values()]);
        await runner.idle();
        while (artPickWork.size) await Promise.allSettled([...artPickWork.values()].map(work => work.promise));
    },
    // Waits for the Written replies still being drafted, and nothing else.
    async replies() {
        while (talkReplyWork.size) await Promise.allSettled([...talkReplyWork]);
    },
    // Sets the stall timeout (ms) used to abort hung jobs; null restores the 300 s default.
    setStallTimeoutMs(ms) {
        runner.setStallTimeoutMs(ms);
    },
    getStallTimeoutMs() {
        return runner.getStallTimeoutMs();
    },
    setAttemptTimeoutMs(ms) {
        runner.setAttemptTimeoutMs(ms);
    },
    getAttemptTimeoutMs() {
        return runner.getAttemptTimeoutMs();
    },
    cancelCampaignWork(accountRoot, id, options) {
        return cancelCampaignWork(accountRoot, id, options);
    },
    fenceCampaignWork(accountRoot, id, reason) {
        return fenceCampaignWork(accountRoot, id, reason);
    },
    unfenceCampaignWork(accountRoot, id) {
        return unfenceCampaignWork(accountRoot, id);
    },
    readCheckpoint(accountRoot, id) {
        return readCheckpoint(rootFor(accountRoot), id);
    },
    clearCheckpoint(accountRoot, id) {
        return clearCheckpoint(rootFor(accountRoot), id);
    },
    // The last opening job's ruling for a campaign, or null.
    openingDecision(accountRoot, id) {
        const decision = openingDecisions.get(streamKey(rootFor(accountRoot), id));
        return decision ? { ...decision } : null;
    },
    // Forgets in-memory jobs and recovery, as a restarted server would.
    restart() {
        runner.reset();
        generationTesting.reset();
        runner.setStallTimeoutMs(null);
        runner.setAttemptTimeoutMs(null);
        resetRecoveryMemo();
        jobFaults.clear();
        tacticJobs.clear();
        // A restarted process holds no reply in flight: the committed gist stays.
        for (const job of talkReplies.values()) job.abandoned = true;
        talkReplies.clear();
        partyReplies.clear();
        liveOfferUpgrades.clear();
        failedLiveChoices.clear();
        storytellerNotices.clear();
        sideNotices.clear();
        jobProgress.clear();
        openingDecisions.clear();
    },
});
