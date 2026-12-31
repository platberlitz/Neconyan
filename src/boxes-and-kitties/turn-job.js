// Model narration for the turn, opening and epilogue jobs. The turn machine
// has already sealed every ruling and built template events; this module only
// swaps the template prose for the Game Master's narration. Rulings, effects,
// phases and outcomes pass through untouched (INV-13). When the turn goes on
// to an ordinary choice set, the model may also update the soft scene state
// and write that set's cards; both are bounded and sealed by code.

import { clone } from './rules/canonical.js';
import { applyPreview, event } from './rules/preview.js';
import { battleSummaryLine } from './rules/battle-flow.js';
import { choiceCtx, turnRuling } from './rules/turn-machine.js';
import { leadCards, puzzleSceneEvents } from './rules/puzzles.js';
import { talkCards } from './rules/dialogue.js';
import { resolveConcurrency, runParallelSteps } from './concurrency.js';
import battleNarrationModule from './modules/battle-narration.js';
import choicesModule, { composeSet, resealChoices } from './modules/choices.js';
import epilogueModule from './modules/epilogue.js';
import narrationModule from './modules/narration.js';
import openingModule from './modules/opening.js';
import { polishArtifact, resolvePolishPasses } from './modules/prose-polish.js';
import {
    battleAftermathModule,
    battleImpactModule,
    combinePieceLines,
    narrationContinuationModule,
    narrationReactionModule,
    openingArrivalModule,
    openingSceneModule,
} from './modules/story-pieces.js';
import { applyTropeGuard } from './modules/trope-guard.js';
import { dedupeErrors } from './modules/narration-autocorrect.js';
import { createStoryStreamParser } from './story-stream.js';
import { linkPropToLead } from './stage-prop-html.js';
import sceneExtractModule from './modules/scene-extract.js';
import scenePlanModule from './modules/scene-plan.js';
import perkNameModule from './modules/perk-name.js';
import { levelledBatch } from './rules/levels-flow.js';
import { campaignSeed } from './store/secret.js';
import { readBattleBlock } from './prompts/battle-block.js';
import { baseContext, battleContext, epilogueContext, loreScanText, openingContext, sheetSummary, turnContext } from './prompts/context.js';
import { renderLines } from './prompts/narration-format.js';
import { battleTemplate } from './templates/battle-narration.js';
import { PLAIN_VOICE, VOICE_SCHEMA } from './prompts/voice.js';
import { gmVoiceSheet } from './gm-voice-source.js';
import { mergeSoftIntoScene, softScenePatch } from './soft-state.js';
import { createStepContext, isTerminalStepError, optionalStepContext, runBkModelStep, runBkRewrite } from './run-step.js';
import { failureDetail } from './llm-dispatch.js';
import { checkNarration, narrationHint, reviewChoices } from './decision-sites.js';
import { checkedRegisterEvents, implicitIntroductions } from './rules/register.js';
import { isCustomWorld, knownGenre } from './genres.js';
import { shortfallOf } from './narrative-policy.js';
import { participationFor } from './scene-cast.js';

/** Names the Register must not take again, and the battle tier for foe numbers. */
function registerRules(loaded, state) {
    const cast = loaded.world?.sealed?.cast ?? [];
    const frozen = loaded.campaign?.frozen ?? {};
    return {
        tier: frozen.tier,
        act: state.act ?? 1,
        taken: [
            ...cast.map(person => person?.name),
            ...(loaded.cast?.members ?? []).map(person => person.name),
            ...Object.values(state.party?.members ?? {}).map(person => person.name),
            loaded.persona?.name ?? frozen.persona?.name,
            frozen.gm?.displayName ?? frozen.gm?.name,
        ].filter(Boolean),
    };
}

export const ORCHESTRATION_MODES = Object.freeze(['auto', 'swift', 'careful']);

/**
 * Swift: narration, then a scene report and the choices. Careful: a scene
 * plan (which also carries the scene report), the narration, then the choices.
 */
export const PROFILES = Object.freeze({
    swift: Object.freeze({ id: 'swift', plan: false }),
    careful: Object.freeze({ id: 'careful', plan: true }),
});

export function resolveProfile(setting) {
    return setting === 'careful' ? PROFILES.careful : PROFILES.swift;
}

const SOURCE_NAMES = Object.freeze({ model: 'model', repair: 'repaired', fallback: 'template' });

/**
 * The Voice Sheet frozen at Begin; a plain voice for campaigns that never chose a GM.
 * Mecha-Kris's voice follows his Home card as Kris writes it, so campaigns
 * begun before a correction read his current sheet (gm-voice-source.js).
 */
export function gmVoiceFor(campaign, packs = null, { wardrobe = null } = {}) {
    const frozen = campaign?.frozen?.gm;
    const gmId = frozen?.id;
    const kind = frozen?.kind ?? null;
    const packHash = frozen?.hash ?? null;
    const attachedWardrobe = wardrobe ?? frozen?.wardrobe ?? null;
    if (frozen?.voiceSheet?.schema === VOICE_SCHEMA) {
        return {
            id: gmId,
            kind,
            packHash,
            displayName: frozen.displayName ?? null,
            voiceSheet: gmVoiceSheet({ id: gmId, kind, voiceSheet: frozen.voiceSheet }),
            ...(attachedWardrobe ? { wardrobe: attachedWardrobe } : {}),
        };
    }
    const pack = typeof packs === 'function' ? packs(gmId, campaign) : null;
    return pack?.voiceSheet
        ? { id: gmId, kind: kind ?? pack.kind ?? null, packHash, voiceSheet: pack.voiceSheet, ...(attachedWardrobe ? { wardrobe: attachedWardrobe } : {}) }
        : { id: gmId ?? 'house-gm', kind, packHash, voiceSheet: PLAIN_VOICE, ...(attachedWardrobe ? { wardrobe: attachedWardrobe } : {}) };
}

function narratable(state, data) {
    const current = state.current;
    // Written-ahead words are shown as they were written.
    if (data.source === 'script' || !current || current.battle || !current.choiceId) return false;
    return current.turn === data.turn;
}

/** What the shown story still lacks against the chosen turn length, measured on the final lines. */
function shortfallField(module, ctx, artifact, lines) {
    if (artifact.source === 'fallback' || typeof module.policy !== 'function') return {};
    const shortfall = shortfallOf(lines, module.policy(ctx));
    return shortfall ? { shortfall } : {};
}

/** Which chosen mains the shown scene brought in, and who was away and why. */
function participationField(ctx, artifact, lines) {
    if (artifact.source === 'fallback' || ctx.death) return {};
    const participation = participationFor(ctx.sceneCast, lines, { aliases: ctx.speakerAliases ?? {} });
    return participation ? { participation } : {};
}

function report(artifact) {
    return {
        errors: artifact.errors ?? [],
        advisories: artifact.advisories ?? [],
        ...(artifact.detail ? { detail: artifact.detail } : {}),
        ...(artifact.partial ? { partial: artifact.partial } : {}),
        ...(artifact.trimmed ? { trimmed: artifact.trimmed } : {}),
    };
}

/** What the two pieces of a story each left out to fit the context window, added up, or null. */
function mergeTrimCounts(first, second) {
    if (!first && !second) return null;
    const counts = { ...(first ?? {}) };
    for (const [id, count] of Object.entries(second ?? {})) counts[id] = (counts[id] ?? 0) + count;
    return counts;
}

/** The piece a two-piece story wrote from its template while the other piece held: { stage, errors, detail? }. */
function partialPiece(firstPart, secondPart, pieceModules) {
    const failed = firstPart.source === 'fallback' ? [firstPart, pieceModules.first] : secondPart.source === 'fallback' ? [secondPart, pieceModules.second] : null;
    if (!failed) return null;
    const [part, module] = failed;
    return {
        stage: module.id,
        errors: part.errors ?? [],
        ...(part.detail ? { detail: part.detail } : {}),
        ...(part.route ? { route: part.route } : {}),
    };
}

/**
 * Runs optional post-narration passes (Proofreader, Dialogue Humaniser, Trope Guard)
 * strictly fail-safe: if any optional pass fails, times out or throws while the job
 * itself has not been cancelled, keeps the already-valid primary narration and records
 * an advisory note rather than failing the turn.
 */
async function runOptionalPostPasses(jobContext, {
    artifact,
    ctx,
    binding,
    generate,
    namespace,
    orchestration = 'swift',
    epilogue = false,
    runTropeGuard = true,
}) {
    if (!artifact || artifact.source === 'fallback') return artifact;
    const optional = optionalStepContext(jobContext);
    if (!optional) {
        return { ...artifact, advisories: [...(artifact.advisories ?? []), 'Optional passes skipped (timeout); kept primary narration.'] };
    }
    jobContext = optional;
    let current = artifact;
    try {
        current = await polishArtifact(jobContext, {
            artifact: current,
            ctx,
            binding,
            generate,
            namespace,
            orchestration,
            epilogue,
        });
    } catch (error) {
        if (jobContext?.signal?.aborted || error?.code === 'CAMPAIGN_FENCED') throw error;
        const reason = error?.name === 'AbortError' ? 'timeout' : (error?.message || 'error');
        current = {
            ...current,
            advisories: [...(current.advisories ?? []), `Optional prose pass skipped (${reason}); kept primary narration.`],
        };
    }
    if (!runTropeGuard) return current;
    try {
        current = await applyTropeGuard(jobContext, {
            artifact: current,
            ctx,
            binding,
            generate,
            namespace,
        });
    } catch (error) {
        if (jobContext?.signal?.aborted || error?.code === 'CAMPAIGN_FENCED') throw error;
        const reason = error?.name === 'AbortError' ? 'timeout' : (error?.message || 'error');
        current = {
            ...current,
            advisories: [...(current.advisories ?? []), `Optional trope guard pass skipped (${reason}); kept primary narration.`],
        };
    }
    return current;
}

function taggedText(lines) {
    return renderLines(lines);
}

function templateArtifact(jobContext, module, ctx, errors, route = null) {
    jobContext.usage.fallbacks += 1;
    const uniqueErrors = dedupeErrors(errors);
    return {
        value: module.fallback(ctx),
        source: 'fallback',
        model: null,
        errors: uniqueErrors,
        advisories: [],
        detail: failureDetail({ kind: 'unreadable', errors: uniqueErrors }),
        ...(route ? { route } : {}),
    };
}

/**
 * J3 (plan 6.8.2 and 6.9 Layer B): the decision model checks narration that
 * passed the code checks across opening, turn, battle and epilogue steps.
 * A failed hard question earns at most one targeted repair on the candidate
 * that wrote the draft. If that rewrite also fails J3 (or Layer A already
 * spent the single repair), remaining unspent Storyteller fallback candidates
 * are tried in order without restarting primary or repeating spent profiles.
 * A decision model that is off, slow or unsure leaves the verified narration.
 */
async function checkedNarration(jobContext, options, ctx, namespace, artifact, { module = narrationModule } = {}) {
    const { decision, binding, generate } = options;
    if (!decision || artifact.source === 'fallback') return artifact;
    const memo = `bk-j3:${namespace}:${module.id}`;
    if (jobContext.artifacts?.has(memo)) return jobContext.artifacts.get(memo);
    const save = value => {
        jobContext.artifacts?.set(memo, value);
        return value;
    };
    const signal = jobContext.signal;
    const plain = value => module.toDiff(value, ctx).narration;
    const first = await checkNarration(decision, ctx, plain(artifact.value), { signal });
    if (!first.ok) return save(artifact);
    if (!first.failed.length) return save({ ...artifact, advisories: [...(artifact.advisories ?? []), ...first.advisories] });

    const allErrors = [...first.failed.map(key => `j3:${key}`)];
    const hint = narrationHint(first.failed, ctx);
    const routeObj = jobContext?.routes?.story ?? null;
    const candidates = Array.isArray(routeObj?.candidates) ? routeObj.candidates : [];
    const totalCandidates = candidates.length;
    const draftIdx = Number.isInteger(artifact.route?.attempt) && artifact.route.attempt >= 1
        ? artifact.route.attempt - 1
        : 0;
    const candidateLabelAt = idx => String(candidates[idx]?.label || candidates[idx]?.profileId || (idx === 0 ? 'Primary' : `Fallback ${idx}`));
    const spent = new Set([draftIdx]);
    const priorAttempts = Array.isArray(artifact.route?.attempts) ? [...artifact.route.attempts] : [];
    for (const a of priorAttempts) {
        if (Number.isInteger(a?.attempt) && a.attempt >= 1) spent.add(a.attempt - 1);
    }
    const semanticAttempts = [...priorAttempts];
    // Record the initial semantic J3 rejection against the draft candidate.
    semanticAttempts.push({
        attempt: draftIdx + 1,
        label: candidateLabelAt(draftIdx),
        profileId: candidates[draftIdx]?.profileId ?? null,
        ok: false,
        stage: 'decision',
        reason: first.failed.map(key => `j3:${key}`).join(', '),
    });
    const onlyIndex = target => new Set(Array.from({ length: totalCandidates }, (_, idx) => idx).filter(idx => idx !== target));
    const emitAccepted = (accepted) => {
        if (accepted?.pendingNotice) {
            if (Array.isArray(jobContext?.routeHistory)) jobContext.routeHistory.push(accepted.pendingNotice);
            jobContext?.onRouteNotice?.(accepted.pendingNotice);
        }
        const clean = { ...accepted };
        delete clean.pendingNotice;
        return clean;
    };
    const buildFinalRoute = () => ({
        role: 'story',
        attempt: semanticAttempts.length,
        totalAttempts: Math.max(totalCandidates, 1),
        usedFallback: semanticAttempts.some(a => Number.isInteger(a?.attempt) && a.attempt > 1),
        label: '',
        profileId: null,
        attempts: semanticAttempts,
    });

    let lastPrevious = taggedText(artifact.value.lines);
    let lastHint = hint;

    // 1) At most one targeted repair strictly on the draft candidate (never traversing other candidates).
    if (artifact.source !== 'repair') {
        const rewrite = await runBkRewrite(jobContext, {
            module,
            ctx,
            binding,
            generate,
            namespace,
            previous: lastPrevious,
            hint: lastHint,
            tag: 'j3',
            startIndex: draftIdx,
            skipIndices: totalCandidates > 1 ? onlyIndex(draftIdx) : null,
            priorAttempts: semanticAttempts,
            deferNotice: true,
        });
        if (isTerminalStepError(rewrite.errors)) {
            return save(templateArtifact(jobContext, module, ctx, [...(artifact.errors ?? []), ...allErrors, ...(rewrite.errors ?? [])], buildFinalRoute()));
        }
        if (rewrite.source !== 'fallback') {
            const second = await checkNarration(decision, ctx, plain(rewrite.value), { signal });
            if (!second.ok || !second.failed.length) {
                return save(emitAccepted({
                    ...rewrite,
                    errors: dedupeErrors(allErrors),
                    advisories: [...(rewrite.advisories ?? []), ...(second.ok ? second.advisories : [])],
                }));
            }
            const codes = second.failed.map(key => `j3:${key}`);
            allErrors.push(...codes);
            semanticAttempts.push({
                attempt: draftIdx + 1,
                label: candidateLabelAt(draftIdx),
                profileId: candidates[draftIdx]?.profileId ?? null,
                ok: false,
                stage: 'decision',
                reason: codes.join(', '),
            });
            lastPrevious = taggedText(rewrite.value.lines);
            lastHint = narrationHint(second.failed, ctx);
        } else {
            allErrors.push(...(rewrite.errors ?? []));
            semanticAttempts.push({
                attempt: draftIdx + 1,
                label: candidateLabelAt(draftIdx),
                profileId: candidates[draftIdx]?.profileId ?? null,
                ok: false,
                stage: 'storyteller',
                reason: dedupeErrors(rewrite.errors ?? ['invalid'])[0] || 'invalid',
            });
        }
    }

    // 2) Irrecoverable rejection: advance strictly through remaining unspent fallback candidates in order.
    if (totalCandidates > 1 && !routeObj?.offline) {
        for (let fbIdx = 0; fbIdx < totalCandidates; fbIdx += 1) {
            if (spent.has(fbIdx)) continue;
            spent.add(fbIdx);
            const fbAttempt = await runBkRewrite(jobContext, {
                module,
                ctx,
                binding,
                generate,
                namespace,
                previous: lastPrevious,
                hint: lastHint,
                tag: `j3-fb${fbIdx}`,
                startIndex: fbIdx,
                skipIndices: onlyIndex(fbIdx),
                priorAttempts: semanticAttempts,
                deferNotice: true,
            });
            if (isTerminalStepError(fbAttempt.errors)) {
                allErrors.push(...(fbAttempt.errors ?? []));
                semanticAttempts.push({
                    attempt: fbIdx + 1,
                    label: candidateLabelAt(fbIdx),
                    profileId: candidates[fbIdx]?.profileId ?? null,
                    ok: false,
                    stage: 'storyteller',
                    reason: dedupeErrors(fbAttempt.errors ?? ['timeout'])[0] || 'timeout',
                });
                break;
            }
            if (fbAttempt.source === 'fallback') {
                allErrors.push(...(fbAttempt.errors ?? []));
                semanticAttempts.push({
                    attempt: fbIdx + 1,
                    label: candidateLabelAt(fbIdx),
                    profileId: candidates[fbIdx]?.profileId ?? null,
                    ok: false,
                    stage: 'storyteller',
                    reason: dedupeErrors(fbAttempt.errors ?? ['invalid'])[0] || 'invalid',
                });
                continue;
            }
            const fbCheck = await checkNarration(decision, ctx, plain(fbAttempt.value), { signal });
            if (!fbCheck.ok || !fbCheck.failed.length) {
                return save(emitAccepted({
                    ...fbAttempt,
                    errors: dedupeErrors(allErrors),
                    advisories: [...(fbAttempt.advisories ?? []), ...(fbCheck.ok ? fbCheck.advisories : [])],
                }));
            }
            const fbCodes = fbCheck.failed.map(key => `j3:${key}`);
            allErrors.push(...fbCodes);
            semanticAttempts.push({
                attempt: fbIdx + 1,
                label: candidateLabelAt(fbIdx),
                profileId: candidates[fbIdx]?.profileId ?? null,
                ok: false,
                stage: 'decision',
                reason: fbCodes.join(', '),
            });
            lastPrevious = taggedText(fbAttempt.value.lines);
            lastHint = narrationHint(fbCheck.failed, ctx);
        }
    }

    return save(templateArtifact(jobContext, module, ctx, [...(artifact.errors ?? []), ...allErrors], buildFinalRoute()));
}

/**
 * J4: the decision model reads the model-written cards of a set that already
 * passed code validation. A card that cannot be attempted, or a second card
 * for the same action, is dropped and the set is topped up and sealed again
 * by code at offer time. Null keeps the set as it is.
 */
async function reviewedChoices(jobContext, options, ctx, namespace, artifact) {
    const { decision } = options;
    const value = artifact.value ?? {};
    if (!decision || artifact.source === 'fallback' || !(value.modelCount > 0) || !Array.isArray(value.proposals)) return null;
    const memo = `bk-j4:${namespace}`;
    if (jobContext.artifacts?.has(memo)) return jobContext.artifacts.get(memo);
    const save = result => {
        jobContext.artifacts?.set(memo, result);
        return result;
    };
    const written = value.proposals.slice(0, value.modelCount);
    const verdict = await reviewChoices(decision, { scene: ctx.history?.scene ?? '', proposals: written, persona: ctx.persona ?? null }, { signal: jobContext.signal });
    if (!verdict.ok || !verdict.drop.size) return save(null);
    const kept = written.filter((_proposal, index) => !verdict.drop.has(index));
    const set = kept.length ? composeSet(kept, ctx.offer) : null;
    // The memo keeps proposals only; offerChoices seals them against the state in hand.
    if (!set) return save({ source: 'model', modelCount: 0 });
    return save({ source: 'model', modelCount: set.modelCount, proposals: set.proposals });
}

function throwIfAborted(signal) {
    if (!signal?.aborted) return;
    const error = new Error('aborted');
    error.name = 'AbortError';
    throw error;
}

function findPendingOffer(events, turnIndex) {
    const turnData = events[turnIndex]?.data;
    if (turnData?.nextPhase && turnData.nextPhase !== 'awaiting-choice') return null;
    let hasCodeSceneUpdate = false;
    for (let i = turnIndex + 1; i < events.length; i += 1) {
        const entry = events[i];
        if (entry.type === 'turn.narrated' || entry.type === 'battle.narrated') break;
        if (entry.type === 'scene.updated') hasCodeSceneUpdate = true;
        if (entry.type === 'choices.offered' && modelOffer(entry.data)) {
            return { offerIndex: i, offerEvent: entry, hasCodeSceneUpdate };
        }
    }
    return null;
}

function previewOfferState({ state, events, turnIndex, offerIndex, narratedEvent, soft, world, at }) {
    let preview = applyPreview(state, [narratedEvent], at);
    let pendingSoft = soft && Object.keys(soft).length > 1 ? soft : null;
    for (let i = turnIndex + 1; i < offerIndex; i += 1) {
        let entry = events[i];
        if (entry.type === 'scene.updated' && pendingSoft) {
            entry = { ...entry, data: { ...entry.data, scene: mergeSoftIntoScene(entry.data.scene ?? {}, pendingSoft, preview) } };
            pendingSoft = null;
        }
        preview = applyPreview(preview, [entry], at);
    }
    if (pendingSoft) {
        const patch = softScenePatch(pendingSoft, preview, world);
        if (patch) {
            const scene = event('scene.updated', events[offerIndex].turn, { scene: patch, source: 'model' });
            preview = applyPreview(preview, [scene], at);
        }
    }
    return preview;
}

async function attachEvidence(jobContext, options, step, state, ctx, scanText) {
    if (typeof options.resolveEvidence !== 'function') return { loreHits: [], webSources: [] };
    jobContext.onStep?.({ step: `${step}:evidence`, phase: 'evidence', label: 'Checking lore and references' });
    try {
        const resolved = await options.resolveEvidence({
            step,
            state,
            ctx,
            scanText: String(scanText ?? ''),
            limits: jobContext.limits ?? null,
            signal: jobContext.signal,
            decision: options.decision ?? null,
        });
        if (!resolved || typeof resolved !== 'object') return { loreHits: [], webSources: [] };
        const lore = Array.isArray(resolved.evidence?.lore) ? resolved.evidence.lore : [];
        const web = Array.isArray(resolved.evidence?.web) ? resolved.evidence.web : [];
        if (lore.length || web.length) {
            ctx.evidence = {
                ...(ctx.evidence ?? {}),
                ...(lore.length ? { lore } : {}),
                ...(web.length ? { web } : {}),
            };
        }
        return {
            loreHits: Array.isArray(resolved.loreHits) ? resolved.loreHits : [],
            webSources: Array.isArray(resolved.webSources) ? resolved.webSources : [],
        };
    } catch {
        return { loreHits: [], webSources: [] };
    }
}

function editorsActive(ctx, orchestration) {
    const passes = resolvePolishPasses({
        prose: ctx?.prose,
        orchestration: orchestration ?? 'swift',
        lines: [{ tag: 'say', speaker: 'npc', text: 'line' }],
    });
    return passes.length > 0;
}

function combinePieceSources(firstSource, secondSource) {
    if (firstSource === 'fallback' && secondSource === 'fallback') return 'fallback';
    if (firstSource === 'repair' || secondSource === 'repair') return 'repair';
    return 'model';
}

function makeStreamParser(options, ctx, { pieceIndex = 0, startBeatIndex = 0, holdLiveProse = false, epilogue = false } = {}) {
    return createStoryStreamParser({
        jobId: options.jobId ?? null,
        pieceIndex,
        startBeatIndex,
        holdLiveProse,
        speakers: ctx?.speakers,
        names: ctx?.names,
        aliases: ctx?.speakerAliases ?? ctx?.aliases ?? {},
        silenced: ctx?.silenced,
        writeForPlayer: Boolean(ctx?.writeForPlayer),
        newSpeakers: ctx?.newSpeakers === true,
        establishedNames: ctx?.establishedNames,
        epilogue,
        onEvent: event => options.onStoryEvent?.(event),
    });
}

async function draftNarrativeBlock(stepCtx, options, {
    baseModule,
    pieceModules = null,
    ctx,
    namespace,
    kind = 'turn',
    rulingSummary = '',
    epilogue = false,
}) {
    const { binding, generate, profile } = options;
    const orchestration = profile?.id ?? 'swift';
    const wantStream = Boolean(options.streamStory && typeof options.onStoryEvent === 'function');
    const willEdit = editorsActive(ctx, orchestration);
    const holdLiveProse = false;
    const usePieces = Boolean(options.storyCalls === 'pieces' && pieceModules?.first && pieceModules?.second);
    const callsMode = usePieces ? 'pieces' : 'single';

    if (wantStream) {
        options.onStoryEvent({
            type: 'story-start',
            jobId: options.jobId ?? null,
            kind,
            callsMode,
            mode: 'live',
            provisional: true,
            willEdit,
            holdingForReview: false,
            holdLiveProse: false,
            pieceCount: usePieces ? 2 : 1,
            rulingSummary: String(rulingSummary ?? '').trim(),
        });
    }

    const streamAllowed = wantStream;
    const parser1 = wantStream
        ? makeStreamParser(options, ctx, { pieceIndex: 0, startBeatIndex: 0, holdLiveProse, epilogue })
        : null;

    if (!usePieces) {
        const drafted = await runBkModelStep(stepCtx, {
            module: baseModule,
            ctx,
            binding,
            namespace,
            generate,
            stream: streamAllowed,
            onStream: streamAllowed && parser1 ? snap => parser1.push(snap?.text ?? '') : null,
            onStreamReset: streamAllowed && parser1 ? reason => parser1.reset(reason) : null,
        });
        parser1?.flush();
        return { drafted, parser: parser1, wantStream, holdLiveProse };
    }

    stepCtx.onStep?.({ step: pieceModules.first.id, phase: 'narrating', label: pieceModules.firstLabel || 'Writing what happens' });
    const firstPart = await runBkModelStep(stepCtx, {
        module: pieceModules.first,
        ctx,
        binding,
        namespace,
        generate,
        stream: streamAllowed,
        onStream: streamAllowed && parser1 ? snap => parser1.push(snap?.text ?? '') : null,
        onStreamReset: streamAllowed && parser1 ? reason => parser1.reset(reason) : null,
    });
    parser1?.flush();

    const firstLines = Array.isArray(firstPart?.value?.lines) ? firstPart.value.lines : [];
    const secondCtx = { ...ctx, pieceDraft: firstLines };
    const startBeat = parser1 ? parser1.nextBeatIndex() : 0;
    const parser2 = wantStream
        ? makeStreamParser(options, secondCtx, { pieceIndex: 1, startBeatIndex: startBeat, holdLiveProse, epilogue })
        : null;

    stepCtx.onStep?.({ step: pieceModules.second.id, phase: 'narrating', label: pieceModules.secondLabel || 'Continuing the scene' });
    const secondPart = await runBkModelStep(stepCtx, {
        module: pieceModules.second,
        ctx: secondCtx,
        binding,
        namespace,
        generate,
        stream: streamAllowed,
        onStream: streamAllowed && parser2 ? snap => parser2.push(snap?.text ?? '') : null,
        onStreamReset: streamAllowed && parser2 ? reason => parser2.reset(reason) : null,
    });
    parser2?.flush();
    if (parser1 && parser2) {
        parser1.adopt(parser2.getEmitted());
    }

    const bothFallback = firstPart.source === 'fallback' && secondPart.source === 'fallback';
    if (!bothFallback) {
        const policy = baseModule.policy?.(ctx);
        const combined = combinePieceLines(firstPart.value, secondPart.value, {
            asidesPerTurn: ctx?.prose?.asidesPerTurn,
            characterAsidesPerTurn: ctx?.prose?.characterAsidesPerTurn,
            ...(policy ? { maxChars: policy.maxChars, playerLinesPerTurn: policy.playerLineLimit || undefined } : {}),
        });
        const verdict = baseModule.validate(combined, ctx);
        if (verdict.ok || verdict.soft) {
            const partial = partialPiece(firstPart, secondPart, pieceModules);
            const trimmed = mergeTrimCounts(firstPart.trimmed, secondPart.trimmed);
            const drafted = {
                value: verdict.value ?? combined,
                source: combinePieceSources(firstPart.source, secondPart.source),
                model: secondPart.model ?? firstPart.model ?? null,
                errors: [...(firstPart.errors ?? []), ...(secondPart.errors ?? [])],
                advisories: [...(firstPart.advisories ?? []), ...(secondPart.advisories ?? []), ...(verdict.advisories ?? []), ...(verdict.soft ? verdict.errors : [])],
                ...(verdict.shortfall ? { shortfall: verdict.shortfall } : {}),
                ...(secondPart.route || firstPart.route ? { route: secondPart.route ?? firstPart.route } : {}),
                ...(partial ? { partial } : {}),
                ...(trimmed ? { trimmed } : {}),
            };
            return { drafted, parser: parser1, wantStream, holdLiveProse };
        }
    }

    // Combined pieces failed validation or both fell back; fall back cleanly to single-call baseModule.
    parser1?.reset('combine-fallback');
    const fallbackSingle = await runBkModelStep(stepCtx, {
        module: baseModule,
        ctx,
        binding,
        namespace,
        generate,
        stream: streamAllowed,
        onStream: streamAllowed && parser1 ? snap => parser1.push(snap?.text ?? '') : null,
        onStreamReset: streamAllowed && parser1 ? reason => parser1.reset(reason) : null,
    });
    parser1?.flush();
    return { drafted: fallbackSingle, parser: parser1, wantStream, holdLiveProse };
}

function finishStoryStream(streamState, lines, ctx, { prop = null } = {}) {
    if (!streamState?.wantStream || !streamState?.parser) return;
    const finalLines = Array.isArray(lines) ? lines : [];
    const emitted = streamState.parser.emittedCount();
    streamState.parser.emitFinalBeats(finalLines, { names: ctx?.names, replace: emitted > 0, prop });
}

const AUTOMATIC_PROGRESS_PHASES = new Set(['calling', 'choices', 'narrating']);

/**
 * Keeps parallel step progress deterministic without dropping retry or revision
 * updates. Automatic phases follow task order, and the waiting task's latest
 * phase is shown once the task ahead finishes. Other phases are shown at once.
 */
function createParallelProgress(jobContext) {
    const emit = typeof jobContext?.onStep === 'function' ? patch => jobContext.onStep(patch) : null;
    const active = new Map();
    let shown = null;
    let urgentSeq = 0;
    const choose = () => {
        let automatic = null;
        let urgent = null;
        for (const entry of active.values()) {
            if (!entry.latest) continue;
            if (entry.urgent) {
                if (!urgent || entry.urgentSeq > urgent.urgentSeq) urgent = entry;
            } else if (!automatic || entry.order < automatic.order) {
                automatic = entry;
            }
        }
        return (urgent ?? automatic)?.latest ?? null;
    };
    const show = patch => {
        if (!emit || !patch || patch === shown) return;
        shown = patch;
        emit(patch);
    };
    return {
        async run(key, order, stepCtx, body) {
            if (!emit) return await body(stepCtx);
            const entry = { order, latest: null, urgent: false, urgentSeq: 0 };
            active.set(key, entry);
            const taskCtx = {
                ...stepCtx,
                onStep: patch => {
                    if (active.get(key) !== entry || !patch) return;
                    entry.latest = patch;
                    entry.urgent = !AUTOMATIC_PROGRESS_PHASES.has(patch.phase);
                    entry.urgentSeq = entry.urgent ? ++urgentSeq : 0;
                    show(choose());
                },
            };
            try {
                return await body(taskCtx);
            } finally {
                if (active.get(key) === entry) active.delete(key);
                show(choose());
            }
        },
    };
}

/**
 * Narrates one resolved turn. With `offers`, the turn also yields a soft
 * scene diff: from the plan on Careful, from a scene report on Swift.
 * When concurrency > 1 and dependencies are already satisfied, independent
 * post-plan / post-draft steps run in parallel via runParallelSteps.
 * @returns {Promise<{data: object, soft: object|null, prefetchedOffer?: object|null}>}
 */
async function narrateTurn(jobContext, options, state, data, { offers = false, upcomingOffer = null, events = null, turnIndex = -1, at = null } = {}) {
    const { loaded, gm, binding, generate, profile, game, decision } = options;
    const ruling = turnRuling(state);
    const ctx = {
        ...turnContext({ ...loaded, state, gm }, ruling, { text: data.narration }),
        limits: jobContext.limits ?? null,
        orchestration: profile?.id ?? 'swift',
    };
    if (data.decisionScene) {
        const scene = loaded.world.sealed?.kamige?.chart?.scenes.find(entry => entry.id === data.decisionScene);
        if (scene) {
            const location = loaded.world.sealed.locations.find(entry => entry.id === scene.place)?.name;
            ctx.history.scene = [
                ctx.history.scene,
                'After showing the result of the chosen action, establish the next scene before the player sees the same question again.',
                'Give this new decision a concrete situation of its own. Use the aim as private guidance; leave unrevealed facts, dialogue and the player\'s answer for play.',
                `Next scene: ${scene.title}${location ? ` (${location})` : ''}. Aim: ${scene.goal}`,
            ].join('\n');
        }
    }
    const attached = await attachEvidence(jobContext, options, 'turn', state, ctx, ctx.loreScan);
    jobContext.onStep?.({ step: 'turn', phase: 'narrating', label: 'Writing what happens' });
    const namespace = `bk:${loaded.campaign.id}:turn-${data.turn}`;
    const bounds = { state, world: loaded.world };
    const concurrency = resolveConcurrency(jobContext.concurrency, { scope: 'turn' });
    const turnPieces = {
        first: narrationReactionModule,
        second: narrationContinuationModule,
        firstLabel: 'Writing the immediate reaction',
        secondLabel: 'Continuing the scene',
    };
    const rulingSummary = ruling?.line || '';
    let soft = null;
    let artifact = null;
    let prefetchedOffer = null;
    let streamState = null;

    if (profile.plan) {
        const plan = await runBkModelStep(jobContext, { module: scenePlanModule, ctx: offers ? { ...ctx, bounds } : ctx, binding, namespace, generate });
        ctx.plan = plan.value;
        if (offers) soft = scenePlanModule.toDiff(plan.value).soft;

        const canParallelOffer = Boolean(
            concurrency.parallel
            && offers
            && upcomingOffer
            && game
            && events
            && turnIndex >= 0,
        );
        if (canParallelOffer) {
            const previewJournal = soft?.journal ? [...(data.journal ?? []), soft.journal] : data.journal;
            const previewNarrated = {
                ...events[turnIndex],
                data: { ...data, journal: previewJournal },
            };
            const offerPreviewState = previewOfferState({
                state,
                events,
                turnIndex,
                offerIndex: upcomingOffer.offerIndex,
                narratedEvent: previewNarrated,
                soft,
                world: loaded.world,
                at,
            });
            const offerData = clone(upcomingOffer.offerEvent.data);
            const offerNamespace = `bk:${loaded.campaign.id}:offer-${offerData.turn}-${offerData.set}:choices`;
            const progress = createParallelProgress(jobContext);
            const batch = await runParallelSteps(jobContext, [
                {
                    key: 'narration',
                    stepNamespace: `${namespace}:narration`,
                    run: stepCtx => progress.run('narration', 0, stepCtx, async taskCtx => {
                        const res = await draftNarrativeBlock(taskCtx, options, {
                            baseModule: narrationModule,
                            pieceModules: turnPieces,
                            ctx,
                            namespace,
                            kind: 'turn',
                            rulingSummary,
                        });
                        streamState = res;
                        return checkedNarration(taskCtx, options, ctx, namespace, res.drafted);
                    }),
                },
                {
                    key: 'choices',
                    stepNamespace: offerNamespace,
                    run: stepCtx => progress.run('choices', 1, stepCtx, taskCtx => offerChoices(taskCtx, options, offerPreviewState, offerData)),
                },
            ], { scope: 'turn' });
            throwIfAborted(jobContext.signal);
            artifact = batch.byKey.narration?.ok
                ? batch.byKey.narration.value
                : templateArtifact(jobContext, narrationModule, ctx, ['step-error']);
            if (batch.byKey.choices?.ok) {
                prefetchedOffer = batch.byKey.choices.value;
            }
        } else {
            const res = await draftNarrativeBlock(jobContext, options, {
                baseModule: narrationModule,
                pieceModules: turnPieces,
                ctx,
                namespace,
                kind: 'turn',
                rulingSummary,
            });
            streamState = res;
            artifact = await checkedNarration(jobContext, options, ctx, namespace, res.drafted);
        }
    } else {
        const res = await draftNarrativeBlock(jobContext, options, {
            baseModule: narrationModule,
            pieceModules: turnPieces,
            ctx,
            namespace,
            kind: 'turn',
            rulingSummary,
        });
        streamState = res;
        const drafted = res.drafted;
        const draftedDiff = narrationModule.toDiff(drafted.value, ctx);
        const canParallelCodeOffer = Boolean(
            concurrency.parallel
            && offers
            && upcomingOffer?.hasCodeSceneUpdate
            && game
            && events
            && turnIndex >= 0,
        );
        const canParallelJ3 = Boolean(
            concurrency.parallel
            && offers
            && decision
            && drafted.source !== 'fallback',
        );

        if (offers && (canParallelJ3 || canParallelCodeOffer)) {
            const progress = createParallelProgress(jobContext);
            const tasks = [];
            if (decision && drafted.source !== 'fallback') {
                tasks.push({
                    key: 'j3',
                    stepNamespace: `${namespace}:narration:j3`,
                    run: stepCtx => progress.run('j3', 0, stepCtx, taskCtx => checkedNarration(taskCtx, options, ctx, namespace, drafted)),
                });
            }
            const extractCtx = { ...ctx, narration: draftedDiff.narration, bounds };
            tasks.push({
                key: 'extract',
                stepNamespace: `${namespace}:scene-extract`,
                run: stepCtx => progress.run('extract', 1, stepCtx, taskCtx => runBkModelStep(taskCtx, { module: sceneExtractModule, ctx: extractCtx, binding, namespace, generate })),
            });
            if (canParallelCodeOffer) {
                const previewNarrated = {
                    ...events[turnIndex],
                    data: { ...data, narration: draftedDiff.narration, lines: draftedDiff.lines, source: SOURCE_NAMES[drafted.source] },
                };
                const offerPreviewState = previewOfferState({
                    state,
                    events,
                    turnIndex,
                    offerIndex: upcomingOffer.offerIndex,
                    narratedEvent: previewNarrated,
                    soft: null,
                    world: loaded.world,
                    at,
                });
                const offerData = clone(upcomingOffer.offerEvent.data);
                tasks.push({
                    key: 'choices',
                    stepNamespace: `bk:${loaded.campaign.id}:offer-${offerData.turn}-${offerData.set}:choices`,
                    run: stepCtx => progress.run('choices', 2, stepCtx, taskCtx => offerChoices(taskCtx, options, offerPreviewState, offerData)),
                });
            }
            const batch = await runParallelSteps(jobContext, tasks, { scope: 'turn' });
            throwIfAborted(jobContext.signal);
            artifact = tasks.some(t => t.key === 'j3')
                ? (batch.byKey.j3?.ok ? batch.byKey.j3.value : drafted)
                : drafted;
            const finalDiff = narrationModule.toDiff(artifact.value, ctx);
            if (finalDiff.narration !== draftedDiff.narration) {
                const retryExtractCtx = { ...ctx, narration: finalDiff.narration, bounds };
                const extract = await runBkModelStep(jobContext, { module: sceneExtractModule, ctx: retryExtractCtx, binding, namespace: `${namespace}:final`, generate });
                soft = sceneExtractModule.toDiff(extract.value, retryExtractCtx).soft;
            } else if (batch.byKey.extract?.ok) {
                soft = sceneExtractModule.toDiff(batch.byKey.extract.value.value, extractCtx).soft;
            }
            if (batch.byKey.choices?.ok) {
                prefetchedOffer = batch.byKey.choices.value;
            }
        } else {
            artifact = await checkedNarration(jobContext, options, ctx, namespace, drafted);
            const diff = narrationModule.toDiff(artifact.value, ctx);
            if (offers) {
                const extractCtx = { ...ctx, narration: diff.narration, bounds };
                const extract = await runBkModelStep(jobContext, { module: sceneExtractModule, ctx: extractCtx, binding, namespace, generate });
                soft = sceneExtractModule.toDiff(extract.value, extractCtx).soft;
            }
        }
    }

    artifact = await runOptionalPostPasses(jobContext, {
        artifact,
        ctx,
        binding,
        generate,
        namespace,
        orchestration: profile?.id ?? 'swift',
    });
    const diff = narrationModule.toDiff(artifact.value, ctx);
    if (diff.prop) diff.prop = linkPropToLead(diff.prop, state);
    finishStoryStream(streamState, diff.lines, ctx, { prop: diff.prop ?? null });
    const journal = soft?.journal ? [...(data.journal ?? []), soft.journal] : data.journal;
    const featuredGuests = [];
    if (ctx.guests?.focused?.length) {
        const plainLower = String(diff.narration ?? '').toLowerCase();
        const spokenIds = new Set((diff.lines ?? []).filter(l => (l.tag === 'say' || l.tag === 'aside') && l.speaker).map(l => l.speaker));
        for (const guest of ctx.guests.focused) {
            const firstToken = String(guest.name ?? '').toLowerCase().split(/\s+/)[0] || '';
            if (spokenIds.has(guest.id) || (firstToken.length >= 2 && plainLower.includes(firstToken))) {
                featuredGuests.push(guest.id);
            }
        }
        if (!featuredGuests.length) featuredGuests.push(ctx.guests.focused[0].id);
    }
    const told = {
        ...data,
        narration: diff.narration,
        lines: diff.lines,
        ...(diff.prop ? { prop: diff.prop } : {}),
        source: SOURCE_NAMES[artifact.source],
        verify: report(artifact),
        ...shortfallField(narrationModule, ctx, artifact, diff.lines),
        ...participationField(ctx, artifact, diff.lines),
        journal,
        ...(featuredGuests.length ? { featuredGuests } : {}),
        ...(artifact.tropeGuard ? { tropeGuard: artifact.tropeGuard } : {}),
        ...(attached.loreHits.length ? { loreHits: attached.loreHits } : {}),
        ...(attached.webSources.length ? { webSources: attached.webSources } : {}),
    };
    const { register: tail = [], ...sceneSoft } = soft ?? {};
    const register = ctx.newSpeakers ? [...implicitIntroductions(diff.lines, state.register, ctx.names), ...tail] : [];
    return { data: told, soft: soft && Object.keys(sceneSoft).length > 1 ? sceneSoft : null, prefetchedOffer, register };
}

/** The model writes the cards of an ordinary set; the code-made set stays when it cannot. */
async function offerChoices(jobContext, options, state, data) {
    const { loaded, gm, binding, generate, game } = options;
    jobContext.onStep?.({ step: 'choices', phase: 'choices', label: 'Weighing your next moves' });
    const seal = choiceCtx(state, { ...game, world: loaded.world }, data.set);
    const ctx = {
        ...baseContext({ ...loaded, state, gm }),
        ruling: { sheet: sheetSummary(state) },
        offer: { state, world: loaded.world, seal, fallback: data.choices, source: data.source ?? 'template' },
    };
    const namespace = `bk:${loaded.campaign.id}:offer-${data.turn}-${data.set}`;
    const artifact = await runBkModelStep(jobContext, { module: choicesModule, ctx, binding, namespace, generate });
    const reviewed = await reviewedChoices(jobContext, options, ctx, namespace, artifact);
    const diff = choicesModule.toDiff(resealChoices(reviewed ?? artifact.value, ctx), ctx);
    return { ...data, choices: diff.choices, source: diff.source };
}

// An ordinary set: not a battle deck, dialogue offer, the finale or a kamige scene's own cards, which stay code-made.
function modelOffer(data) {
    return Boolean(data) && !data.finale && !['battle', 'dialogue', 'scene'].includes(data.source) && !data.battleDeck;
}

function offersFollow(events, index) {
    const data = events[index].data;
    if (data?.nextPhase && data.nextPhase !== 'awaiting-choice') return false;
    return events.slice(index + 1).some(item => item.type === 'choices.offered' && item.data?.source !== 'battle' && !item.data?.battleDeck);
}

function battleRoundOf(state) {
    const battle = state.battle;
    if (!battle?.lastReport) return null;
    return { report: battle.lastReport, previous: battle.previousReport ?? null, actors: Object.values(battle.actors ?? {}), name: battle.name ?? '' };
}

/** One model call per round (or two in pieces mode): the saved block in, narration out; the template when the checks fail. */
async function narrateBattleRound(jobContext, options, state, close, step) {
    const { loaded, gm, binding, generate } = options;
    jobContext.onStep?.({ step: 'battle', phase: 'battle', label: 'Describing the battle round' });
    const block = readBattleBlock(close.report);
    if (!block) return null;
    const pcName = state.sheet?.name ?? loaded.persona?.name ?? '';
    const template = battleTemplate(close.report, { pcName, battleName: close.name });
    const round = { report: close.report, block, actors: close.actors, previous: close.previous, battleName: close.name };
    const ctx = {
        ...battleContext({ ...loaded, state, gm }, round, template),
        limits: jobContext.limits ?? null,
        orchestration: options.profile?.id ?? 'swift',
    };
    const namespace = `bk:${loaded.campaign.id}:battle-${state.turn}-${step}`;
    const battlePieces = Array.isArray(block.actions) && block.actions.length >= 1
        ? {
            first: battleImpactModule,
            second: battleAftermathModule,
            firstLabel: 'Describing the clash',
            secondLabel: 'Describing the aftermath',
        }
        : null;
    const streamState = await draftNarrativeBlock(jobContext, options, {
        baseModule: battleNarrationModule,
        pieceModules: battlePieces,
        ctx,
        namespace,
        kind: 'battle',
        rulingSummary: close.name ? `Battle round - ${close.name}` : 'Battle round',
    });
    let artifact = await checkedNarration(jobContext, options, ctx, namespace, streamState.drafted, { module: battleNarrationModule });
    artifact = await runOptionalPostPasses(jobContext, {
        artifact,
        ctx,
        binding,
        generate,
        namespace,
        orchestration: options.profile?.id ?? 'swift',
    });
    const diff = battleNarrationModule.toDiff(artifact.value, ctx);
    finishStoryStream(streamState, diff.lines, ctx);
    return {
        narration: diff.narration,
        lines: diff.lines,
        source: SOURCE_NAMES[artifact.source],
        verify: report(artifact),
        ...(artifact.tropeGuard ? { tropeGuard: artifact.tropeGuard } : {}),
    };
}

async function narrateBattle(jobContext, options, state, data) {
    const close = battleRoundOf(state);
    const told = close ? await narrateBattleRound(jobContext, options, state, close, `r${data.round}`) : null;
    return told ? { ...data, ...told } : data;
}

/** The turn that closes a battle: the summary line, then the last round in the GM's words. */
async function narrateBattleClose(jobContext, options, state, data) {
    const close = state.current.battleClose;
    const told = await narrateBattleRound(jobContext, options, state, close, 'end');
    if (!told) return data;
    const summary = battleSummaryLine(state.current.battle);
    const lines = summary ? [{ tag: 'narrate', text: summary }, ...told.lines] : told.lines;
    return { ...data, ...told, narration: [summary, told.narration].filter(Boolean).join(' '), lines };
}

async function narrateEpilogue(jobContext, options, state, data) {
    const { loaded, gm, binding, generate } = options;
    const ctx = {
        ...epilogueContext({ ...loaded, state, gm }, { text: data.text, epitaph: data.epitaph }),
        limits: jobContext.limits ?? null,
        orchestration: options.profile?.id ?? 'swift',
    };
    const scanText = [loreScanText(state, loaded.world, loaded.lore), data.title, data.cause].filter(Boolean).join('\n');
    await attachEvidence(jobContext, options, 'epilogue', state, ctx, scanText);
    jobContext.onStep?.({ step: 'ending', phase: 'ending', label: 'Writing the ending' });
    const namespace = `bk:${loaded.campaign.id}:epilogue`;
    const streamState = await draftNarrativeBlock(jobContext, options, {
        baseModule: epilogueModule,
        pieceModules: null,
        ctx,
        namespace,
        kind: 'epilogue',
        rulingSummary: data.title || 'Campaign ending',
        epilogue: true,
    });
    let artifact = await checkedNarration(jobContext, options, ctx, namespace, streamState.drafted, { module: epilogueModule });
    artifact = await runOptionalPostPasses(jobContext, {
        artifact,
        ctx,
        binding,
        generate,
        namespace,
        orchestration: options.profile?.id ?? 'swift',
        epilogue: true,
        runTropeGuard: false,
    });
    const diff = epilogueModule.toDiff(artifact.value, ctx);
    finishStoryStream(streamState, diff.lines, ctx);
    return { ...data, text: diff.narration, lines: diff.lines, epitaph: diff.epitaph || data.epitaph, source: SOURCE_NAMES[artifact.source], verify: report(artifact) };
}

async function narrateOpening(jobContext, options, state, data) {
    const { loaded, gm, binding, generate } = options;
    const ctx = {
        ...openingContext({ ...loaded, state, gm }, { text: data.narration }),
        limits: jobContext.limits ?? null,
        orchestration: options.profile?.id ?? 'swift',
    };
    const worldPublic = loaded.world?.public ?? {};
    const scanText = [
        loreScanText(state, loaded.world, loaded.lore),
        worldPublic.title,
        worldPublic.setting,
        worldPublic.pitch,
        worldPublic.objective,
    ].filter(Boolean).join('\n');
    const attached = await attachEvidence(jobContext, options, 'opening', state, ctx, scanText);
    jobContext.onStep?.({ step: 'opening', phase: 'opening', label: 'Writing the opening scene' });
    const namespace = `bk:${loaded.campaign.id}:opening`;
    const openingPieces = {
        first: openingArrivalModule,
        second: openingSceneModule,
        firstLabel: 'Setting the scene',
        secondLabel: 'Introducing the opening',
    };
    const streamState = await draftNarrativeBlock(jobContext, options, {
        baseModule: openingModule,
        pieceModules: openingPieces,
        ctx,
        namespace,
        kind: 'opening',
        rulingSummary: worldPublic.title || '',
    });
    let artifact = await checkedNarration(jobContext, options, ctx, namespace, streamState.drafted, { module: openingModule });
    artifact = await runOptionalPostPasses(jobContext, {
        artifact,
        ctx,
        binding,
        generate,
        namespace,
        orchestration: options.profile?.id ?? 'swift',
    });
    const diff = openingModule.toDiff(artifact.value, ctx);
    finishStoryStream(streamState, diff.lines, ctx, { prop: diff.prop ?? null });
    return {
        ...data,
        narration: diff.narration,
        lines: diff.lines,
        ...(diff.prop ? { prop: diff.prop } : {}),
        source: SOURCE_NAMES[artifact.source],
        verify: report(artifact),
        ...shortfallField(openingModule, ctx, artifact, diff.lines),
        ...participationField(ctx, artifact, diff.lines),
        ...(artifact.tropeGuard ? { tropeGuard: artifact.tropeGuard } : {}),
        ...(attached.loreHits.length ? { loreHits: attached.loreHits } : {}),
        ...(attached.webSources.length ? { webSources: attached.webSources } : {}),
    };
}

/** One small call for an earned perk's words (plan 9.5), or null when it fails or does not pass. */
async function perkWords(jobContext, settings, perk) {
    const optional = optionalStepContext(jobContext);
    if (!optional) return null;
    const { loaded, binding, generate } = settings;
    const sheet = loaded.state.sheet ?? {};
    const ctx = {
        perk,
        name: loaded.persona?.name ?? sheet.name ?? '',
        genreLabel: knownGenre(loaded.campaign?.frozen?.genre)?.label ?? '',
        skillLabels: sheet.skillLabels ?? {},
        limits: jobContext.limits ?? null,
    };
    try {
        const named = await runBkModelStep(optional, { module: perkNameModule, ctx, binding, generate, namespace: `bk:${loaded.campaign.id}:perk-${perk.level ?? perk.earnedAt}`, countFallback: false });
        return named.source === 'fallback' || !named.value ? null : named.value;
    } catch (error) {
        if (isTerminalStepError(error)) throw error;
        return null;
    }
}

/**
 * Words each perk earned this turn with one small call (plan 9.5): a perk in
 * this batch is named in place, and one the turn's choice already earned gets
 * a perk.named event ahead of the narration. A failed or refused call keeps
 * the stock words, and the perk stays earned.
 */
async function namePerks(jobContext, settings, events) {
    const state = settings.loaded.state;
    const named = [];
    for (const perk of state.sheet?.perks ?? []) {
        if (!perk.stock || perk.earnedTurn !== state.turn) continue;
        const words = await perkWords(jobContext, settings, perk);
        if (words) named.push(event('perk.named', state.turn, { id: perk.id, ...words }));
    }
    const out = [];
    for (const item of events) {
        const words = item.type === 'perk.earned' && item.data?.stock ? await perkWords(jobContext, settings, item.data) : null;
        out.push(words ? { ...item, data: { ...item.data, ...words, stock: false } } : item);
    }
    return [...named, ...out];
}

/**
 * Replaces template narration in a job's events with model narration.
 * Without a binding every step takes its fallback, which keeps the template prose.
 * After a narrated turn the soft scene diff is merged into the turn's scene
 * update (or added as one before the offer), and with `game` the model writes
 * the next ordinary set's cards, sealed exactly as the code-made set would be.
 * @param {{loaded: {campaign: object, world: object, state: object, persona?: object},
 *   events: object[], gm?: object, binding?: object|null, generate?: Function|null,
 *   orchestration?: string, jobContext?: object, at?: string, game?: object|null, decision?: object|null,
 *   resolveEvidence?: Function|null, streamStory?: boolean, storyCalls?: string,
 *   onStoryEvent?: Function|null, jobId?: string|null}} options
 *   decision: the Decision role (J3 narration check, J4 choice quality); null keeps the code checks alone
 * @returns {Promise<{events: object[], usage: object}>}
 */
export async function narrateJobEvents(options) {
    const { loaded, at = null } = options;
    // Levelling first (plan 9.7), so the narration knows a level was gained and an earned perk has its name.
    let events = options.events;
    const jobContext = options.jobContext ?? createStepContext({ concurrency: options.concurrency });
    const settings = {
        loaded,
        gm: options.gm ?? gmVoiceFor(loaded.campaign),
        binding: options.binding ?? null,
        generate: options.generate ?? null,
        profile: resolveProfile(options.orchestration),
        game: options.game ?? null,
        decision: options.decision ?? jobContext.decision ?? null,
        resolveEvidence: typeof options.resolveEvidence === 'function' ? options.resolveEvidence : null,
        streamStory: options.streamStory !== false,
        storyCalls: options.storyCalls === 'pieces' ? 'pieces' : 'single',
        onStoryEvent: typeof options.onStoryEvent === 'function' ? options.onStoryEvent : null,
        jobId: options.jobId ?? null,
    };
    if (!settings.binding || typeof settings.generate !== 'function') return { events, usage: jobContext.usage };
    if (loaded.state?.levels) {
        events = levelledBatch(loaded.state, events, { campaignId: loaded.campaign.id, seed: () => loaded.seed ?? campaignSeed(loaded.dir), at });
        events = await namePerks(jobContext, settings, events);
    }
    let state = loaded.state;
    const out = [];
    // Set by a narrated turn that goes on to a choice set in this job.
    let pending = null;
    const ownWorld = isCustomWorld(loaded.campaign?.frozen);
    for (const [index, item] of events.entries()) {
        let next = item;
        let register = [];
        if (item.type === 'turn.narrated' && narratable(state, item.data)) {
            const offers = offersFollow(events, index);
            const upcomingOffer = offers ? findPendingOffer(events, index) : null;
            const told = await narrateTurn(jobContext, settings, state, clone(item.data), {
                offers,
                upcomingOffer,
                events,
                turnIndex: index,
                at,
            });
            next = { ...item, data: told.data };
            register = told.register ?? [];
            pending = offers ? { soft: told.soft, prefetchedOffer: told.prefetchedOffer ?? null } : null;
        } else if (item.type === 'scene.updated' && pending?.soft) {
            // A code-made move decides place, title and cast; the report adds mood, time and faces.
            next = { ...item, data: { ...item.data, scene: mergeSoftIntoScene(item.data.scene ?? {}, pending.soft, state) } };
            pending.soft = null;
        } else if (item.type === 'choices.offered') {
            const hadTurn = Boolean(pending);
            const patch = pending?.soft ? softScenePatch(pending.soft, state, loaded.world) : null;
            if (patch) {
                const scene = event('scene.updated', item.turn, { scene: patch, source: 'model' });
                out.push(scene);
                state = applyPreview(state, [scene], at);
                if (settings.game && state.adventure) {
                    // The model's scene may bring the hero to a lead's place or its holder into view.
                    const leads = puzzleSceneEvents(state, { ...settings.game, at });
                    out.push(...leads.events);
                    state = leads.after;
                }
            }
            if (settings.game && modelOffer(item.data)) {
                next = {
                    ...item,
                    data: pending?.prefetchedOffer ?? await offerChoices(jobContext, settings, state, clone(item.data)),
                };
            }
            if (hadTurn && settings.game && state.adventure && !next.data.finale && state.mode !== 'battle') {
                const leads = leadCards(state, { ...settings.game, at }, next.data.set ?? 0);
                // The model's scene may change who is present, so the Talk row is made again too.
                const talks = talkCards(state, { ...settings.game, at }, next.data.set ?? 0);
                const data = { ...next.data };
                delete data.leads;
                delete data.talks;
                if (leads.length) data.leads = leads;
                if (talks.length) data.talks = talks;
                next = { ...next, data };
            }
            pending = null;
        } else if (item.type === 'turn.narrated' && state.current?.battleClose && state.current.turn === item.data.turn) {
            next = { ...item, data: await narrateBattleClose(jobContext, settings, state, clone(item.data)) };
        } else if (item.type === 'battle.narrated') {
            next = { ...item, data: await narrateBattle(jobContext, settings, state, clone(item.data)) };
        } else if (item.type === 'epilogue.narrated' && item.data.source !== 'script') {
            next = { ...item, data: await narrateEpilogue(jobContext, settings, state, clone(item.data)) };
        } else if (item.type === 'opening.narrated' && item.data.source !== 'script') {
            next = { ...item, data: await narrateOpening(jobContext, settings, state, clone(item.data)) };
            if (ownWorld) register = implicitIntroductions(next.data.lines, state.register);
        }
        out.push(next);
        state = applyPreview(state, [next], at);
        if (ownWorld && register.length) {
            const checked = checkedRegisterEvents(state.register, register, registerRules(loaded, state));
            const made = checked.events.map(entry => event(entry.type, item.turn, entry.data));
            out.push(...made);
            state = applyPreview(state, made, at);
        }
    }
    return { events: out, usage: jobContext.usage };
}
