// Runs one campaign build job (plan 3.2, 3.7, 3.9): the steps in order, the
// parts of one group together, every step on its own derived step context
// (its own attempt timeout and deadline, its own model), and a checkpoint to
// build.json after every step, so a stopped, failed or interrupted job keeps
// every finished part and a retry writes only what is still missing.
//
// A job writes a part only while it is empty and unlocked. A part the player
// edited while the job ran gets the result as a suggestion marked 'You
// changed this part while it was being written'; a locked part gets nothing.

import { formatLocaleSlots } from '../../../public/scripts/localization-format.js';
import { uiText } from '../../../public/scripts/ui-text.js';
import { setGenerationOutcome } from '../generation-jobs.js';
import { readGmSource } from '../gms.js';
import { castGuestIdForAvatar } from '../cast-library.js';
import { loadLorebookEntries } from '../lore.js';
import { normaliseBuilderSettings } from '../model-routing.js';
import { buildPartModule, allowedGenres } from '../modules/build-part.js';
import { buildAskModule } from '../modules/build-ask.js';
import { buildQuestionsModule } from '../modules/build-questions.js';
import { buildReviseModule } from '../modules/build-revise.js';
import { buildReviewModule } from '../modules/build-review.js';
import { evidenceCurrent, evidenceHeld, kamigeRelationshipChecks, textFingerprint, withCurrentEvidence } from '../modules/build-shared.js';
import { snapshotPersona } from '../personas.js';
import { resolveProsePlan } from '../prompts/prose-craft.js';
import { sanitiseText } from '../prompts/sanitise.js';
import { GM_AVATAR_ID } from '../rules/gm-avatar.js';
import { runParallelSteps } from '../concurrency.js';
import { kamigeSurprise } from '../surprise.js';
import { fallbackReason, runBkModelStep } from '../run-step.js';
import * as store from '../store/builds.js';
import { buildFrozenCast, getCastSelection } from '../store/cast.js';
import { StoreError } from '../store/paths.js';
import { NO_OPENING, readCardSource } from './card-source.js';
import { checkVoicedRound, knownNames, namesIn, resolveAsker, withRoundWording } from './ask.js';
import { buildSkeleton, missingParts } from './compile.js';
import { castMissingError, kamigeCast, verifyInvitedCast } from './kamige-cast.js';
import { kamigeSettings } from './kamige-parts.js';
import { planKamigeReview, planKamigeRevision, planKamigeWrite, reviewKamige, reviseKamige, writeKamige } from './kamige-run.js';
import { checkSampleOpening, sampleCoverage } from './sample.js';
import { filterSealedQuestions, hasSealedSecret, isPublicRound, isSealedKamige, publicRoundCount, publicSealedReport, sealedAnswers, sealedMaterial, sealedSecrets, withoutRetiredWords } from './sealed.js';
import {
    BUILD_COUNTS,
    LOCKED_PART_MESSAGE,
    OPEN_TABLE_GENRE,
    PART_IDS,
    emptyPartValue,
    jobMayWrite,
    makeProposal,
    partIdsOf,
    setPart,
    valueHash,
} from './model.js';
import {
    BUILD_LORE_TOKENS,
    PART_DEPENDENCIES,
    REASONING_ONLY_HINT,
    REASONING_ONLY_THINKING_HINT,
    lateBefore,
    basisFor,
    jobDeadlineMs,
    jobStallTimeoutMs,
    markStale,
    partsToWrite,
    stepOrder,
    stepRouting,
    stepTiming,
} from './plan.js';

export const BUILD_ACTIONS = Object.freeze(['questions', 'write', 'revise', 'review', 'sample-opening']);
export const BUSY_MESSAGE = 'Something is already being written for this build.';
export const NOTHING_TO_WRITE_MESSAGE = 'Every part you asked for is already written, edited by you or locked.';
export const TOO_MANY_ROUNDS_MESSAGE = `This build holds ${BUILD_COUNTS.rounds} question rounds, the most it can keep. Write the campaign with the answers it has.`;
export const ONE_PART_MESSAGE = 'Ask for a change to one part at a time.';
export const EMPTY_PART_MESSAGE = 'This part is empty. Write it first, then ask for a change.';
export const NO_INSTRUCTION_MESSAGE = 'Say what should change, or pick one of the suggestions.';
export const NOTHING_TO_REVIEW_MESSAGE = 'Nothing is written yet, so there is nothing to check.';
export const SEALED_RUN_MESSAGE = 'This build keeps its secrets sealed, so its parts cannot be changed or checked.';
// Leads are written over the finished world's places, people and facts.
const LAST_PARTS = Object.freeze(['puzzles']);

const NO_CHANGE = Symbol('no change');

function abortError(reason = 'stopped') {
    const error = new Error(String(reason));
    error.name = 'AbortError';
    return error;
}

/** Whether the build will be the player's own world (no starting ally). */
function ownWorld(build, knownGenres) {
    const genre = build.parts.premise.value.genre;
    if (build.parts.premise.status !== 'empty' && genre) return genre === OPEN_TABLE_GENRE;
    const allowed = allowedGenres(build.brief, knownGenres);
    return allowed.length === 1 && allowed[0] === OPEN_TABLE_GENRE;
}

/** Rounds that count towards the limit: a sealed kamige's private old ones never stand in the way. */
function roundCount(build) {
    return isSealedKamige(build) ? publicRoundCount(build.interview) : build.interview.rounds.length;
}

/** The one part a revision is for, after the checks a revision needs (plan 1.7). */
function revisionTarget(build, parts, { instruction = '', chip = null }) {
    if (!Array.isArray(parts) || parts.length !== 1 || !partIdsOf(build.kind).includes(parts[0])) throw new StoreError(400, 'bad_part', ONE_PART_MESSAGE);
    if (build.sealed) throw new StoreError(409, 'sealed_scenario', SEALED_RUN_MESSAGE);
    const part = parts[0];
    const record = build.parts[part];
    if (record.locked) throw new StoreError(409, 'part_locked', LOCKED_PART_MESSAGE);
    if (build.kind !== 'kamige' && record.status === 'empty') throw new StoreError(409, 'part_empty', EMPTY_PART_MESSAGE);
    // 'Update this part' on a part that needs another look asks for nothing more.
    const effective = chip ?? (String(instruction ?? '').trim() ? null : record.status === 'stale' ? 'update' : null);
    if (!effective && !String(instruction ?? '').trim()) throw new StoreError(400, 'no_instruction', NO_INSTRUCTION_MESSAGE);
    const groups = build.kind === 'kamige' ? planKamigeRevision(build, part, { instruction: String(instruction ?? ''), chip: effective }) : [['build-revise']];
    if (record.status === 'empty' || !groups.length) throw new StoreError(409, 'part_empty', EMPTY_PART_MESSAGE);
    return { part, chip: effective, groups };
}

/**
 * What a job would do, before it runs: the parts, the groups they run in,
 * how many requests that is and how many of them think, and the job's
 * deadline and stall timer (plan 3.9). A question round asked by a Game
 * Master counts the Game Master's wording as one more request; a job that may
 * raise questions keeps room in its deadline for that wording. Pure.
 * @param {object} build
 * @param {{action: 'questions'|'write'|'revise'|'review'|'sample-opening', parts?: string[]|null, thinking?: boolean, knownGenres?: string[], instruction?: string, chip?: string|null, finish?: boolean}} options
 */
export function planBuildRun(build, { action, parts = null, thinking = false, knownGenres = [], instruction = '', chip = null, finish = false, root = null }) {
    if (!BUILD_ACTIONS.includes(action)) throw new StoreError(400, 'bad_action', 'That is not something a build can be asked to do.');
    const voice = Boolean(build.setup?.gm);
    let groups;
    let writing = [];
    let revise = null;
    if (action === 'questions') {
        if (roundCount(build) >= BUILD_COUNTS.rounds) throw new StoreError(409, 'too_many_rounds', build.kind === 'kamige' ? formatLocaleSlots(uiText('This build holds ${0} question rounds, the most it can keep. Write the kamige with the answers it has.'), BUILD_COUNTS.rounds) : TOO_MANY_ROUNDS_MESSAGE);
        groups = [['build-questions'], ...(voice ? [['build-ask']] : [])];
    } else if (action === 'revise') {
        revise = revisionTarget(build, parts, { instruction, chip });
        writing = [revise.part];
        ({ groups } = revise);
    } else if (action === 'sample-opening') {
        // The first scene, written by the same opening step as a campaign's, on the 'Opening scene' model.
        checkSampleOpening(build, { gm: root ? resolveAsker(root, build)?.gm ?? null : null });
        writing = ['opening'];
        groups = [['build-opening']];
    } else if (action === 'review') {
        if (build.sealed) throw new StoreError(409, 'sealed_scenario', SEALED_RUN_MESSAGE);
        if (partIdsOf(build.kind).every(part => build.parts[part].status === 'empty')) throw new StoreError(409, 'nothing_to_review', NOTHING_TO_REVIEW_MESSAGE);
        groups = build.kind === 'kamige' ? planKamigeReview(build) : [['build-review']];
    } else if (build.kind === 'kamige') {
        const cast = root ? kamigeCast(root, build) : { gm: null, invited: [] };
        ({ parts: writing, groups } = planKamigeWrite(build, parts, cast.gm, cast.invited, finish));
        if (!writing.length) throw new StoreError(409, 'nothing_to_write', NOTHING_TO_WRITE_MESSAGE);
    } else {
        const asked = parts ?? PART_IDS;
        const applicable = PART_IDS.filter(part => asked.includes(part) && !(part === 'ally' && ownWorld(build, knownGenres)));
        writing = partsToWrite(build, applicable);
        if (!writing.length) throw new StoreError(409, 'nothing_to_write', NOTHING_TO_WRITE_MESSAGE);
        const first = stepOrder(writing.filter(part => !LAST_PARTS.includes(part)));
        const last = writing.filter(part => LAST_PARTS.includes(part));
        groups = [...first, ...(last.length ? [last] : [])].map(group => group.map(part => `build-${part}`));
    }
    const modules = groups.flat();
    const settings = { thinking: thinking === true, ...(revise ? { part: revise.part } : {}) };
    // Questions raised while writing or revising are worded together at the end of the job.
    const timed = voice && (action === 'write' || action === 'revise') ? [...groups, ['build-ask']] : groups;
    return {
        action,
        parts: writing,
        groups,
        ...(revise ? { chip: revise.chip } : {}),
        voice,
        requests: modules.length,
        thinking: modules.filter(moduleId => stepTiming(moduleId, settings).think).length,
        operationDeadlineMs: jobDeadlineMs(timed, settings),
        stallTimeoutMs: jobStallTimeoutMs(groups, settings),
    };
}

function personaText(persona) {
    return [persona.description, persona.campaignNotes, ...persona.notes.map(note => note.description)].filter(Boolean).join('\n\n');
}

/** What a surprise is written from: a story nobody asked for also gets the ingredients its seed draws, which no reply shows. */
function drawnBrief(build) {
    const { brief, origin } = build;
    if (build.kind !== 'kamige' || !build.sealed || origin.kind !== 'surprise' || brief.text.trim()) return brief;
    return { ...brief, text: kamigeSurprise(build.seed, brief.genres).idea };
}

/**
 * What every step reads as data: the brief, the answers, the decided checks,
 * the invited cards whole, the persona with every selected Scenario Note, and
 * the lorebooks. Cards and the persona are only read, never written.
 */
export async function gatherMaterial(root, build, directories, { at = new Date().toISOString() } = {}) {
    // A card that is somebody else's now is not read, and whoever it was waits for their own.
    const cast = await verifyInvitedCast(root, build, directories);
    const material = {
        brief: drawnBrief(build),
        ...(build.kind === 'kamige' ? { kamige: kamigeSettings(build) } : {}),
        answers: build.interview.rounds.flatMap(round => round.questions.map(question => ({ plain: question.plain, answer: question.answer, skipped: question.skipped }))),
        checks: [],
        cards: [],
        invited: cast.invited,
        castMissing: cast.problems,
        castFit: build.setup.castFit,
        persona: null,
        lore: [],
        notes: [],
    };
    if (build.setup.castSelection && directories) {
        try {
            const people = new Map(cast.people.map(person => [person.key, person]));
            const selection = getCastSelection(root, build.setup.castSelection.id);
            // One card that cannot be read must not take the others with it.
            const items = selection.items.filter(item => !people.get(item.key)?.reason);
            const { manifest } = await buildFrozenCast({ ...selection, items }, directories, { at });
            material.cards = (manifest?.members ?? []).map(member => ({
                id: people.get(member.key)?.id ?? member.id,
                key: member.key,
                name: member.name,
                role: member.role,
                cardHash: member.cardHash ?? null,
                text: [member.description, member.personality, member.voiceSample].filter(text => typeof text === 'string' && text.trim()).join('\n\n'),
            }));
        } catch {
            material.notes.push('cast_unavailable');
        }
    }
    const persona = build.setup.persona;
    if (persona?.id && directories?.root) {
        try {
            const { persona: snapshot } = await snapshotPersona(directories, { personaId: persona.id, noteIds: persona.noteIds }, at);
            // Known by a fingerprint of its own words, as a card is, so an
            // Allow given on it is carried only while they stay the same.
            const text = personaText(snapshot);
            material.persona = {
                key: persona.id,
                name: snapshot.name,
                pronouns: snapshot.pronouns,
                description: [snapshot.description, snapshot.campaignNotes].filter(Boolean).join('\n'),
                notes: snapshot.notes.map(note => ({ name: note.name, text: note.description })).filter(note => note.text),
                text,
                cardHash: textFingerprint(text),
            };
        } catch {
            material.notes.push('persona_unavailable');
        }
    }
    const from = build.setup.source?.card && directories ? await sourceCard(build, cast, directories) : null;
    if (from) material.source = sourceMaterial(from, build.setup.source.role, material.cards);
    else if (build.setup.source?.card) material.notes.push('source_unavailable');
    if ((build.setup.lore?.books?.length || from) && directories) {
        // The card's own lore comes first, in the order its reader gave it. The rest are the build's other books.
        const read = new Set(from?.books.filter(book => book.used).map(book => book.name));
        const { entries } = await loadLorebookEntries(directories, build.setup.lore.books.filter(book => !read.has(book)));
        const own = from?.lore.map(({ text, tokens }) => ({ text, tokens })) ?? [];
        const seen = new Set(own.map(entry => entry.text));
        const others = entries.map(entry => sanitiseText(entry.content ?? '', { max: Infinity, stripInstructions: true })).filter(text => text && !seen.has(text));
        const lore = [...own, ...others.map(text => ({ text }))];
        material.lore = lore.map((entry, index) => ({ ...entry, score: lore.length - index }));
    }
    const asker = resolveAsker(root, build);
    // A custom GM's private source is evidence for a bonded kamige relationship
    // check, not another invited card for every campaign and drafting step.
    if (build.kind === 'kamige' && kamigeSettings(build).bonded.includes(GM_AVATAR_ID) && asker?.gm?.kind === 'custom') {
        const source = readGmSource(root, asker.gm.id);
        const f = source?.fields ?? {};
        const gmText = [f.description, f.personality, f.scenario, f.first_mes, f.mes_example, f.creator_notes, asker.gm.voiceSheet?.summary, asker.gm.voiceSheet?.cadence]
            .map(v => String(v ?? '').trim()).filter(Boolean).join('\n\n');
        if (gmText) {
            material.gm = { key: asker.gm.id, name: asker.gm.displayName, cardHash: source?.cardHash ?? null, text: gmText };
        }
    }
    const names = new Map([
        ...material.cards.map(card => [card.key, card.name]),
        ...(material.persona ? [[material.persona.key, material.persona.name]] : []),
        ...(material.gm ? [[material.gm.key, material.gm.name]] : []),
    ]);
    const subjects = new Map([
        ...material.cards.map(card => [`card:${card.key}`, card]),
        ...(material.gm?.key ? [[`gm:${material.gm.key}`, material.gm]] : []),
    ]);
    material.checks = build.interview.characterChecks.map((check) => {
        const held = subjects.get(`${check.subject.kind}:${check.subject.key}`);
        let decision = check.decision;
        if (build.kind === 'kamige' && decision === 'allow' && held) {
            const hashOk = (held.cardHash ?? null) === (check.subject.cardHash ?? null);
            if (!hashOk || !evidenceCurrent(held.text, check)) decision = 'keep';
        }
        return { ...check, decision, subjectName: names.get(check.subject.key) ?? check.subject.key };
    });
    return material;
}

/**
 * The card a build was made from, read again as it is now. An edited card is still that card; another
 * character's card under the same file name is not, and a kamige then looks where that person's card went.
 */
async function sourceCard(build, cast, directories) {
    const { card, name, fingerprint, opening, embedded, books } = build.setup.source;
    const id = castGuestIdForAvatar(card);
    const moved = cast.people.find(person => person.id === id && !person.reason)?.key;
    // A book the player has since taken off the build is not read through the card either.
    const wanted = { embedded, books: books.filter(book => build.setup.lore.books.includes(book)) };
    for (const key of new Set([card, moved].filter(Boolean))) {
        try {
            const found = await readCardSource(directories, key, { ...wanted, opening })
                .catch(error => {
                    // The chosen greeting was deleted from the card. The rest of it still counts.
                    if (error?.code !== 'unknown_opening') throw error;
                    return readCardSource(directories, key, { ...wanted, opening: NO_OPENING });
                });
            if (found.fingerprint === fingerprint || found.name === name) return found;
        } catch {
            // Deleted, unreadable or emptied since: the build is written without it.
        }
    }
    return null;
}

/** What the builder reads of that card beside the invited character, whose description it has already. */
function sourceMaterial(from, role, cards) {
    const world = role === 'world';
    const chosen = [...from.openings, ...from.groupOpenings].find(item => item.id === from.opening);
    return {
        name: from.name,
        cardHash: from.fingerprint,
        description: world ? [from.description, from.personality].filter(Boolean).join('\n\n') : '',
        scenario: from.scenario,
        opening: chosen?.text ?? '',
        others: from.openings.filter(item => item !== chosen).map(item => item.text),
        // Nobody is there to talk like that once the player took the character out.
        examples: world || cards.some(card => card.key === from.card) ? from.examples : '',
    };
}

const WIDE_LETTERS = /[\u0e00-\u0eff\u1100-\u11ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;

/** A careful guess at the tokens in a text: Chinese, Japanese, Korean and Thai letters take about one each. */
function textCost(text) {
    const wide = text.match(WIDE_LETTERS)?.length ?? 0;
    return wide + Math.ceil((text.length - wide) / 4);
}

/**
 * The part of the source card one step carries. The situation and the chosen opening always go in whole;
 * the examples and the other openings go in while the room its lore left lasts.
 */
export function sourceForBand(source, room) {
    if (!source) return { source: null, dropped: 0 };
    let left = room;
    let dropped = 0;
    const fits = text => {
        if (!text) return false;
        const cost = textCost(text);
        if (cost > left) {
            dropped += 1;
            return false;
        }
        left -= cost;
        return true;
    };
    const examples = fits(source.examples) ? source.examples : '';
    return { source: { ...source, examples, others: source.others.filter(fits) }, dropped };
}

/**
 * The lore one step carries: the highest-ranked entries that fit the step's
 * context band (BUILD_LORE_TOKENS). How many were left out is reported.
 */
export function loreForBand(lore, limits) {
    const band = resolveProsePlan({ limits }).tierBand;
    const budget = BUILD_LORE_TOKENS[band] ?? BUILD_LORE_TOKENS.small;
    const ranked = [...lore].sort((a, b) => b.score - a.score);
    const kept = [];
    let used = 0;
    for (const entry of ranked) {
        const cost = entry.tokens ?? Math.ceil(entry.text.length / 4);
        if (used + cost > budget) continue;
        kept.push(entry);
        used += cost;
    }
    return { lore: kept, dropped: lore.length - kept.length, band, left: budget - used };
}

/** Why a step gave no value, in the reason vocabulary the screen already words. */
export function stepFailureOf(result, { narratorReason = null, narratorDetail = '', think = false } = {}) {
    const errors = Array.isArray(result?.errors) ? result.errors : [];
    let reason = errors.includes('no-model') && narratorReason ? narratorReason : fallbackReason(errors);
    if (reason === 'no_connection' && narratorReason) reason = narratorReason;
    const detail = String(result?.detail || (reason === narratorReason ? narratorDetail : '') || '').slice(0, 300);
    const out = { reason, ...(detail ? { detail } : {}) };
    if (/only reasoning and no text/.test(detail)) out.hint = think ? REASONING_ONLY_THINKING_HINT : REASONING_ONLY_HINT;
    return out;
}

async function checkpoint(root, id, mutate, at) {
    try {
        return await store.updateBuild(root, id, { at }, current => {
            const next = mutate(current);
            if (!next) throw NO_CHANGE;
            return next;
        });
    } catch (error) {
        if (error === NO_CHANGE) return null;
        throw error;
    }
}

function nextNumber(ids, prefix) {
    const pattern = new RegExp(`^${prefix}-(\\d+)$`);
    return ids.reduce((max, id) => Math.max(max, Number(pattern.exec(id)?.[1] ?? 0)), 0) + 1;
}

/**
 * Adds a plain question round and new character checks ('Keep as written'
 * until the player says otherwise). `required` holds the plan's own checks of
 * a kamige; a check a model raises lands by `landedChecks`. `open` marks
 * questions of a sealed kamige written from public inputs alone, the only ones
 * its player sees; its other rounds are left out of repeats and limits. A
 * campaign gets every question it is given, always in a round of their own.
 */
export function withInterview(build, { step, questions = [], characterChecks = [], mergeOpen = false, required = [], open = false }) {
    const next = { ...build, interview: { rounds: [...build.interview.rounds], characterChecks: [...build.interview.characterChecks] } };
    const kamige = build.kind === 'kamige';
    const sealed = isSealedKamige(build);
    let round = null;
    let dropped = 0;
    const isOpen = item => item.step === step && item.askedBy === null && !item.greeting && !item.voiceFailed
        && item.questions.every(q => !q.answer && !q.skipped) && (!sealed || isPublicRound(item));
    const mark = sealed && open ? { open: true } : {};
    const seenPlain = new Set(
        next.interview.rounds.filter(isOpen).flatMap(item => item.questions.map(q => String(q.plain ?? '').trim().toLowerCase())),
    );
    const freshQuestions = [];
    for (const question of questions) {
        const key = String(question?.plain ?? '').trim().toLowerCase();
        if (kamige && (!key || seenPlain.has(key))) continue;
        seenPlain.add(key);
        freshQuestions.push(question);
    }
    if (freshQuestions.length) {
        const last = next.interview.rounds.at(-1);
        if (mergeOpen && last && isOpen(last) && last.questions.length < BUILD_COUNTS.questionsPerRound) {
            const room = BUILD_COUNTS.questionsPerRound - last.questions.length;
            const taken = freshQuestions.slice(0, room);
            dropped = freshQuestions.length - taken.length;
            const merged = {
                ...last,
                questions: [
                    ...last.questions,
                    ...taken.map((question, index) => ({
                        id: `q-${last.questions.length + index + 1}`,
                        plain: question.plain,
                        voiced: null,
                        suggestions: question.suggestions,
                        answer: '',
                        ...mark,
                        skipped: false,
                    })),
                ],
            };
            next.interview.rounds[next.interview.rounds.length - 1] = merged;
            round = merged;
        } else if (roundCount(next) >= BUILD_COUNTS.rounds) {
            dropped = freshQuestions.length;
        } else {
            const n = nextNumber(next.interview.rounds.map(item => item.id), 'round');
            const taken = freshQuestions.slice(0, BUILD_COUNTS.questionsPerRound);
            dropped = kamige ? freshQuestions.length - taken.length : 0;
            round = {
                id: `round-${n}`,
                step,
                askedBy: null,
                greeting: '',
                voiceFailed: null,
                questions: taken.map((question, index) => ({
                    id: `q-${index + 1}`,
                    plain: question.plain,
                    voiced: null,
                    suggestions: question.suggestions,
                    answer: '',
                    ...mark,
                    skipped: false,
                })),
            };
            next.interview.rounds.push(round);
        }
    }
    // One rule for every check a model raises: it takes the place of the
    // plan's required check for the same person and trait while that one is
    // still waiting, and stands aside for one the player has already decided.
    // Retired ids stay spent so a pending Allow on an earlier check can never
    // match its replacement by id.
    const usedIds = next.interview.characterChecks.map(item => item.id);
    const { checks: landing, retired } = landedChecks(next.interview.characterChecks, required, characterChecks);
    if (retired.length) next.interview.characterChecks = next.interview.characterChecks.filter(check => !retired.includes(check.id));
    const seen = new Set(next.interview.characterChecks.map(check => `${check.subject.key}|${check.trait}|${check.proposed}`));
    let checks = retired.length;
    for (const check of landing) {
        const key = `${check.subject.key}|${check.trait}|${check.proposed}`;
        if (seen.has(key) || next.interview.characterChecks.length >= BUILD_COUNTS.characterChecks) continue;
        seen.add(key);
        const id = `check-${nextNumber(usedIds, 'check')}`;
        usedIds.push(id);
        next.interview.characterChecks.push({ id, ...check, decision: 'keep' });
        checks += 1;
    }
    return { build: next, round, checks, dropped };
}

const sameCheck = (a, b) => a.subject.key === b.subject.key && a.trait === b.trait;

/**
 * Brings a kamige's character checks in line with what the build holds now.
 * A custom Game Master who no longer takes part loses their check, and a
 * required check whose card, Game Master or persona changed gets a fresh one
 * in its place, 'Keep as written' until the player says otherwise. An Allow
 * is carried only while its card, Game Master or persona is in the build with
 * the fingerprint it was given on; one that lost either is asked again under
 * a new id, so no editor lays the old answer back on it. A check for somebody
 * who is no longer bondable, or whose card keeps the words it quotes, stays
 * as history. Cards are only ever quoted.
 */
export function reconcileChecks(build, material) {
    const stored = build.interview.characterChecks;
    const required = build.kind === 'kamige' ? kamigeRelationshipChecks(material) : [];
    const gmBonded = material.kamige?.bonded.includes(GM_AVATAR_ID) ?? false;
    // The server's own copy of who a check is about, never the check's word for it.
    const heldOf = (check) => {
        if (check.subject?.kind === 'gm') return (build.kind === 'campaign' || gmBonded) && material.gm?.key === check.subject.key ? material.gm : null;
        if (check.subject?.kind === 'persona') return material.persona?.key === check.subject.key ? material.persona : null;
        return material.cards?.find(card => card.key === check.subject?.key) ?? null;
    };
    const current = (check, held) => Boolean(held?.cardHash) && check.subject?.cardHash === held.cardHash;
    const ids = stored.map(check => check.id);
    // Somebody whose card is missing keeps their check as it stands: it is held against their card once that is back.
    const waiting = new Set((material.castMissing ?? []).map(person => person.key));
    const reissue = (check) => {
        const n = nextNumber(ids, 'check');
        ids.push(`check-${n}`);
        return { ...check, id: `check-${n}`, decision: 'keep' };
    };
    // Consent given on words or relationship evidence the build no longer holds as they were.
    const consentLost = (check, held) => {
        if (!held) return check.decision === 'allow' ? reissue(check) : check;
        if (!evidenceHeld(held.text, check)) return null;
        const stamped = { ...check, subject: { ...check.subject, cardHash: held.cardHash ?? null } };
        if (!evidenceCurrent(held.text, check)) return reissue(withCurrentEvidence(stamped, held.text));
        if (check.decision === 'allow') return reissue(stamped);
        return stamped.subject.cardHash === check.subject.cardHash ? check : stamped;
    };
    const taken = new Set();
    const settled = stored.map((check) => {
        if (check.subject?.kind === 'card' && waiting.has(check.subject.key)) return check;
        const need = required.find(item => sameCheck(item, check));
        const held = heldOf(check);
        const valid = current(check, held) && (check.trait !== 'relationships' || evidenceCurrent(held.text, check));
        // A required check is asked again whenever its card or relationship evidence cannot be shown to match.
        const orphan = (build.kind !== 'campaign' && check.subject?.kind === 'gm' && !gmBonded)
            || (Boolean(need) && check.proposed === need.proposed && !valid && Boolean(held?.cardHash));
        if (!orphan) return valid ? check : consentLost(check, held);
        const at = required.findIndex((item, index) => !taken.has(index) && sameCheck(item, check));
        if (at < 0) return null;
        taken.add(at);
        return reissue(required[at]);
    });
    const covered = new Set(settled.filter(Boolean).map(check => `${check.subject.key}|${check.trait}`));
    required.forEach((need, index) => {
        if (taken.has(index)) return;
        const key = `${need.subject.key}|${need.trait}`;
        if (covered.has(key)) return;
        covered.add(key);
        settled.push(reissue(need));
    });
    const checks = settled.filter(Boolean);
    const changed = checks.length !== stored.length || checks.some((check, index) => check !== stored[index]);
    if (!changed) return { build, added: false };
    const next = { ...build, interview: { ...build.interview, characterChecks: checks } };
    if (build.sealed && build.kind === 'kamige') next.interview = withoutRetiredWords(next.interview, sealedSecrets(build), sealedSecrets(next));
    return { build: next, added: true };
}

/** Revalidates incoming model checks against current source cards on disk right before landing. */
export async function revalidateIncomingChecks(root, build, incoming, directories = null) {
    const fresh = await gatherMaterial(root, build, directories);
    const required = build.kind === 'kamige' ? kamigeRelationshipChecks(fresh) : [];
    const gmBonded = fresh.kamige?.bonded.includes(GM_AVATAR_ID) ?? false;
    const heldOf = (check) => {
        if (check?.subject?.kind === 'gm') return (build.kind === 'campaign' || gmBonded) && fresh.gm?.key === check.subject.key ? fresh.gm : null;
        if (check?.subject?.kind === 'persona') return fresh.persona?.key === check.subject.key ? fresh.persona : null;
        return fresh.cards?.find(card => card.key === check?.subject?.key) ?? null;
    };
    const checks = [];
    for (const check of Array.isArray(incoming) ? incoming : []) {
        const held = heldOf(check);
        if (!held) continue;
        if ((held.cardHash ?? null) !== (check.subject?.cardHash ?? null)) continue;
        if (!evidenceHeld(held.text, check)) continue;
        checks.push(withCurrentEvidence(check, held.text));
    }
    return {
        checks,
        required,
        reconcile: current => reconcileChecks(current, fresh).build,
    };
}

/**
 * The checks a model just raised beside the ones the plan requires. A
 * model's check for the same person and trait takes the place of a required
 * one that is still waiting for a decision, which is retired; one the player
 * has already allowed stands and the model's is left out. A check already
 * stored as it is lands nothing.
 */
export function landedChecks(stored, required, landed) {
    const kept = Array.isArray(stored) ? stored : [];
    const retired = [];
    const checks = [];
    const sameProposal = (a, b) => sameCheck(a, b) && a.proposed === b.proposed;
    for (const check of landed) {
        const need = required.find(item => sameCheck(item, check));
        const placeholder = need ? kept.find(item => sameProposal(item, need)) : null;
        if (placeholder && sameProposal(placeholder, check)) continue;
        if (placeholder?.decision === 'allow') continue;
        // An Allow on any check of this person and trait already answers the plan's required one.
        if (need && check.proposed === need.proposed && kept.some(item => sameCheck(item, check) && item.decision === 'allow')) continue;
        if (placeholder) retired.push(placeholder.id);
        checks.push(check);
    }
    return { checks, retired };
}

/** Settles the required checks of a kamige a save just changed. */
export async function reconcileRelationshipChecks(root, build, directories, { at } = {}) {
    return reconcileChecks(build, await gatherMaterial(root, build, directories, { at: at ?? new Date().toISOString() }));
}

/**
 * Runs one accepted build job.
 * @param {object} job runner job: { id, root, buildId, action, parts, instruction, snapshot, signal, deadlineAt }
 * @param {object} deps
 * @param {object} deps.directories the account's folders (cards, personas, lorebooks)
 * @param {(step: {moduleId: string, part: string|null, think: boolean, values: object, attemptTimeoutMs: number, deadlineAt: number, signal: AbortSignal}) => Promise<{jobContext: object, binding: object|null, generate: Function|null, reason?: string|null, detail?: string}>} deps.contextFor
 * @param {string[]} [deps.knownGenres]
 * @param {object} [deps.prose]
 * @param {() => void} [deps.touch]
 * @param {() => string} [deps.now]
 * @param {(build: object, options: object) => Promise<object>} [deps.sampleOpening] writes a sample opening (sample.js)
 */
export async function executeBuildJob(job, deps) {
    const { root, buildId: id } = job;
    const now = deps.now ?? (() => new Date().toISOString());
    const touch = () => deps.touch?.();
    const snapshot = job.snapshot ?? {};
    const thinking = normaliseBuilderSettings(snapshot.builder).thinking;
    const report = { buildId: id, action: job.action, written: [], suggested: [], failed: [], waiting: [], skipped: [], round: null, questions: 0, checks: 0, notes: [], revision: null };
    const progress = job.progress = { action: job.action, total: 0, done: 0, running: [], parts: {}, thinking: false, ...(job.resumed ? { resumed: true } : {}) };
    const stopIfAbandoned = () => {
        if (job.abandoned || job.signal?.aborted) throw abortError(job.abortReason ?? 'stopped');
    };

    let found = store.requireBuild(root, id);
    if (found.readOnly) throw new StoreError(409, 'build_newer', `${found.notice}. Update Neconyan to change it.`);
    if (found.build.kind === 'kamige' && job.action === 'write' && job.doneBefore) {
        progress.done = job.doneBefore;
        progress.counted = true;
    }
    let material = await gatherMaterial(root, found.build, deps.directories ?? null, { at: now() });
    report.notes.push(...material.notes);
    if (material.castMissing.length) throw castMissingError(material.castMissing, { sealed: found.build.sealed });
    stopIfAbandoned();
    // Who can be bonded may have changed since a job last read this build: a
    // save made before checks were raised, a card edited on disk, an Allow
    // given on words that have since changed. The plan's required checks are
    // settled before any step reads them, when the cards can be read at all.
    const settled = deps.directories && found.build.kind === 'kamige'
        ? reconcileChecks(found.build, material)
        : null;
    if (settled?.added) {
        const saved = await checkpoint(root, id, () => settled.build, now());
        if (saved) {
            found = store.requireBuild(root, id);
            material = await gatherMaterial(root, found.build, deps.directories ?? null, { at: now() });
            report.revision = saved.revision;
        }
    }
    const sealedSecretsFor = (build) => {
        if (!isSealedKamige(build)) return null;
        const gmSource = build.setup?.gm ? (() => { try { return readGmSource(root, build.setup.gm); } catch { return null; } })() : null;
        const gm = gmSource ? { source: gmSource } : (material.gm?.source ? { source: material.gm.source } : null);
        const from = material.source;
        const told = from ? [{ name: from.name, cardHash: from.cardHash, text: [from.description, from.scenario, from.opening, ...from.others, from.examples].join('\n') }] : [];
        return sealedSecrets(build, { cards: [...material.cards, ...told], gm });
    };
    const revalidateChecks = (build, incoming) => revalidateIncomingChecks(root, build, incoming, deps.directories ?? null);
    const requiredChecks = found.build.kind === 'kamige' ? kamigeRelationshipChecks(material) : [];
    // Every check a model raises lands under one rule, against the required
    // checks as this build holds them now.
    const land = (build, raised) => withInterview(build, { ...raised, required: raised.required ?? requiredChecks });

    const runStep = async (moduleId, part, module, makeCtx, signal, { withLore = true, label = '' } = {}) => {
        const timing = stepTiming(moduleId, { thinking, part });
        const { think, values } = stepRouting(snapshot, moduleId, part);
        const deadlineAt = Math.min(job.deadlineAt ?? Infinity, Date.now() + timing.deadlineMs);
        const resolved = await deps.contextFor({ moduleId, part, think, values, attemptTimeoutMs: timing.attemptTimeoutMs, deadlineAt, signal });
        const limits = resolved.jobContext?.limits ?? null;
        const { lore, dropped, left } = loreForBand(withLore ? material.lore : [], limits);
        if (dropped) report.notes.push(`lore_trimmed:${part ?? moduleId}:${dropped}`);
        const told = sourceForBand(material.source, left);
        if (told.dropped) report.notes.push(`source_trimmed:${part ?? moduleId}:${told.dropped}`);
        if (think) progress.thinking = true;
        touch();
        // Only the premise can raise a new custom-GM relationship check. Other
        // jobs receive names and decisions, never the private source text.
        const stepMaterial = moduleId === 'build-premise' ? material : { ...material, gm: null, gmEvidence: material.gm ?? null };
        const result = await runBkModelStep(resolved.jobContext, {
            module,
            ctx: makeCtx({ ...stepMaterial, lore, ...(told.source ? { source: told.source } : {}) }, limits),
            binding: resolved.binding ?? null,
            generate: resolved.generate ?? null,
            // Steps of one part need names of their own, or one's kept reply would answer another.
            namespace: ['bk-build', id, job.id, label].filter(Boolean).join(':'),
            think,
        });
        if (found.build.kind === 'kamige' && moduleId === 'build-premise' && result.value && typeof result.value === 'object') {
            // The player may have changed who takes part or who can be bonded
            // while the premise was being written. The live build decides.
            const live = store.requireBuild(root, id).build;
            material.kamige = kamigeSettings(live);
            if (!material.kamige.bonded.includes(GM_AVATAR_ID)) material.gm = null;
            const settled = deps.directories ? reconcileChecks(live, material) : null;
            if (settled?.added) await checkpoint(root, id, () => settled.build, now());
            // A check about the Game Master cannot land while they are out of
            // the story. The rest land under withInterview's one rule.
            const raised = result.value.characterChecks ?? [];
            const kept = raised.filter(check => material.kamige.bonded.includes(GM_AVATAR_ID) || check.subject?.kind !== 'gm');
            if (kept.length !== raised.length) result.value = { ...result.value, characterChecks: kept };
        }
        touch();
        return { result, think, resolved };
    };

    /** What a part's own step reads, for a first draft or a revision. */
    const partCtx = (build, skeleton, data, limits) => {
        const genres = allowedGenres(build.brief, deps.knownGenres ?? []);
        return {
            build,
            skeleton,
            gm: resolveAsker(root, build)?.gm ?? null,
            material: data,
            cards: data.cards,
            invited: data.invited,
            people: build.parts.cast.value.map(person => person.name).filter(Boolean),
            allyAllowed: skeleton ? skeleton.ally : true,
            genres,
            secondaryGenres: genres.includes(OPEN_TABLE_GENRE) ? [] : (deps.knownGenres ?? []).filter(genre => genre !== OPEN_TABLE_GENRE),
            allowNames: [...data.cards.map(card => card.name), data.persona?.name, data.gm?.name ?? data.gmEvidence?.name].filter(Boolean),
            prose: deps.prose ?? null,
            limits,
        };
    };

    /**
     * The Game Master's wording of a round that is already saved in plain
     * words (plan 3.13). Nothing waits on it: the plain round is on disk first,
     * a failed or skipped wording leaves it plain with the real reason, and
     * the job never fails because of it.
     */
    const voiceRound = async roundId => {
        if (!roundId) return;
        const build = store.requireBuild(root, id).build;
        const round = build.interview.rounds.find(item => item.id === roundId);
        const sealed = isSealedKamige(build);
        if (!round || (sealed && !isPublicRound(round))) return;
        const asked = sealed ? round.questions.filter(question => question.open === true) : round.questions;
        const asker = resolveAsker(root, build);
        if (!asker) {
            report.voice = { round: roundId, state: 'no_gm' };
            return;
        }
        if (asker.unavailable) {
            report.voice = { round: roundId, state: 'no_gm', reason: asker.unavailable };
            return;
        }
        if (asker.adapting) report.notes.push('gm_voice_adapting');
        const secrets = sealedSecretsFor(build);
        const names = sealed ? [material.persona?.name].filter(Boolean) : knownNames(build, material);
        const used = [...new Set(Object.values(namesIn(asked, names)).flat())];
        const safeAnswers = sealed ? sealedAnswers(build, secrets) : null;
        const questions = asked.map(question => ({ id: question.id, plain: question.plain }));
        progress.total += 1;
        progress.running = ['ask'];
        touch();
        let wording;
        let failure = null;
        try {
            const { result, resolved } = await runStep('build-ask', null, buildAskModule, (data, limits) => ({
                gm: asker.gm,
                questions,
                names: used,
                answers: sealed ? safeAnswers : data.answers,
                kamige: Boolean(data.kamige),
                prose: deps.prose ?? null,
                limits,
            }), job.signal, { withLore: false });
            if (result.source === 'fallback' || !result.value) {
                failure = stepFailureOf(result, { narratorReason: resolved.reason, narratorDetail: resolved.detail });
            } else {
                wording = checkVoicedRound(asker.gm, questions, result.value, { names, prose: deps.prose ?? null });
                if (sealed && secrets) {
                    if (hasSealedSecret(wording.greeting, secrets)) wording.greeting = '';
                    for (const question of questions) {
                        const line = wording.voiced[question.id];
                        if (line && hasSealedSecret(line, secrets)) {
                            wording.voiced[question.id] = null;
                            wording.fallbacks.push({ id: question.id, reason: 'sealed_secret' });
                        }
                    }
                }
                if (questions.every(question => wording.voiced[question.id] === null)) failure = { reason: 'checks_failed', detail: wording.fallbacks.map(item => `${item.id}:${item.reason}`).join(', ') };
            }
        } catch (error) {
            if (job.abandoned || job.signal?.aborted) throw error;
            failure = { reason: 'model_error', detail: String(error?.message ?? '').slice(0, 300) };
        }
        stopIfAbandoned();
        progress.running = [];
        progress.done += 1;
        const voiceFailed = failure?.reason ?? null;
        const saved = await checkpoint(root, id, current => withRoundWording(current, roundId, {
            askedBy: asker.askedBy,
            greeting: failure ? '' : wording.greeting,
            voiced: failure ? {} : wording.voiced,
            voiceFailed,
        }), now());
        if (saved) report.revision = saved.revision;
        report.voice = {
            round: roundId,
            state: failure ? 'plain' : 'voiced',
            gmId: asker.askedBy.gmId,
            ...(failure ? failure : {}),
            ...(!failure && wording.fallbacks.length ? { fallbacks: wording.fallbacks } : {}),
        };
    };

    /** Questions and checks a writing or revising step raised: one round, worded at the end. */
    const addRaised = async (raised, step, { includeOpen = false } = {}) => {
        const isOpen = item => item.step === step && item.askedBy === null && !item.greeting && !item.voiceFailed
            && item.questions.every(q => !q.answer && !q.skipped);
        const currentBuild = store.requireBuild(root, id).build;
        const openBefore = includeOpen && !currentBuild.sealed ? currentBuild.interview.rounds.findLast(isOpen) ?? null : null;
        if (!raised.questions.length && !raised.characterChecks.length && !openBefore) return;
        const liveChecks = currentBuild.kind === 'kamige' && !currentBuild.sealed && raised.characterChecks.length
            ? await revalidateChecks(currentBuild, raised.characterChecks)
            : { checks: raised.characterChecks, required: requiredChecks, reconcile: null };
        let added = null;
        const saved = await checkpoint(root, id, current => {
            const synced = liveChecks.reconcile ? liveChecks.reconcile(current) : current;
            added = land(synced, { step, questions: raised.questions, characterChecks: liveChecks.checks, required: liveChecks.required, mergeOpen: includeOpen });
            return added.round || added.checks || synced !== current ? added.build : null;
        }, now());
        const round = added?.round ?? openBefore;
        report.round = round?.id ?? null;
        report.questions = round?.questions.length ?? 0;
        report.checks = added?.checks ?? 0;
        if (added?.dropped) report.notes.push(`questions_dropped:${added.dropped}`);
        if (saved) report.revision = saved.revision;
        if (report.round) await voiceRound(report.round);
    };

    if (job.action === 'questions') {
        progress.total = 1;
        progress.running = ['questions'];
        const build = store.requireBuild(root, id).build;
        const premise = build.parts.premise.value;
        const sealed = isSealedKamige(build);
        const { result, think, resolved } = await runStep('build-questions', null, buildQuestionsModule, (data, limits) => ({
            material: sealed ? sealedMaterial(data, build, sealedSecretsFor(build)) : data,
            premise: { title: premise.title, pitch: premise.pitch, genre: premise.genre, length: premise.length },
            prose: deps.prose ?? null,
            limits,
        }), job.signal, { withLore: !sealed });
        stopIfAbandoned();
        progress.running = [];
        progress.done = 1;
        if (result.source === 'fallback' || !result.value) {
            report.failed.push({ part: 'questions', ...stepFailureOf(result, { narratorReason: resolved.reason, narratorDetail: resolved.detail, think }) });
        } else {
            const latest = store.requireBuild(root, id).build;
            const liveChecks = latest.kind === 'kamige' && !latest.sealed && (result.value.characterChecks?.length || latest.interview.characterChecks.length)
                ? await revalidateChecks(latest, result.value.characterChecks ?? [])
                : { checks: [], required: requiredChecks, reconcile: null };
            // The story may have changed while the questions were written, so
            // they are held against everything it hides now.
            if (isSealedKamige(latest)) material = await gatherMaterial(root, latest, deps.directories ?? null, { at: now() });
            const landedValue = current => isSealedKamige(current)
                ? { questions: filterSealedQuestions(result.value.questions, sealedSecretsFor(current)), characterChecks: [], open: true }
                : { questions: result.value.questions, characterChecks: latest.kind === 'kamige' ? liveChecks.checks : result.value.characterChecks, required: liveChecks.required };
            let added = null;
            const saved = await checkpoint(root, id, current => {
                const synced = liveChecks.reconcile ? liveChecks.reconcile(current) : current;
                added = land(synced, { step: 'questions', ...landedValue(current) });
                return added.round || added.checks || synced !== current ? added.build : null;
            }, now());
            report.round = added?.round?.id ?? null;
            report.questions = added?.round?.questions.length ?? 0;
            report.checks = added?.checks ?? 0;
            if (saved) report.revision = saved.revision;
            if (report.round) await voiceRound(report.round);
        }
        return finish(job, sealed ? publicSealedReport(report, sealedSecretsFor(store.requireBuild(root, id).build)) : report);
    }

    if (job.action === 'revise') return reviseJob();
    if (job.action === 'review') return reviewJob();
    if (job.action === 'sample-opening') return sampleJob();

    let plan;
    try {
        plan = planBuildRun(found.build, { action: 'write', parts: job.parts, thinking, knownGenres: deps.knownGenres ?? [], finish: job.finish });
    } catch (error) {
        // A retry after every asked part was written has nothing left to do.
        if (error?.code === 'nothing_to_write') return finish(job, report);
        throw error;
    }
    progress.total = plan.parts.length;
    for (const part of plan.parts) progress.parts[part] = 'waiting';
    const raised = { questions: [], characterChecks: [] };
    if (found.build.kind === 'kamige') {
        progress.total = plan.requests;
        try {
            await writeKamige({
                root, id, job, parts: plan.parts, gm: resolveAsker(root, found.build)?.gm ?? null, invited: material.invited, finish: job.finish, read: () => store.requireBuild(root, id).build, report, progress, raised,
                runStep, partCtx, checkpoint, withInterview: land, revalidateChecks, failureOf: stepFailureOf, stopIfAbandoned, touch, now, concurrency: deps.concurrency,
            });
        } catch (error) {
            if (error?.status === 404) throw abortError('deleted');
            throw error;
        }
        stopIfAbandoned();
        await addRaised(raised, 'write', { includeOpen: true });
        return finish(job, report);
    }
    const blocked = new Set();
    // The job writes empty parts only: a suggestion is measured against the empty part it read.
    const before = Object.fromEntries(PART_IDS.map(part => [part, valueHash(emptyPartValue(part))]));

    for (const group of plan.groups) {
        stopIfAbandoned();
        const build = store.requireBuild(root, id).build;
        const skeleton = buildSkeleton(build);
        const tasks = [];
        for (const moduleId of group) {
            const part = moduleId.slice('build-'.length);
            if (PART_DEPENDENCIES[part].some(dep => blocked.has(dep) && build.parts[dep].status === 'empty')) {
                blocked.add(part);
                report.waiting.push(part);
                progress.parts[part] = 'waiting-on-failed';
                progress.done += 1;
                continue;
            }
            if (!jobMayWrite(build.parts[part])) {
                report.skipped.push({ part, reason: build.parts[part].locked ? 'locked' : 'edited' });
                progress.parts[part] = 'skipped';
                progress.done += 1;
                continue;
            }
            if (part !== 'premise' && !skeleton) {
                blocked.add(part);
                report.failed.push({ part, reason: 'needs_premise' });
                progress.parts[part] = 'failed';
                progress.done += 1;
                continue;
            }
            if (LAST_PARTS.includes(part) && missingParts(build).length) {
                blocked.add(part);
                report.waiting.push(part);
                progress.parts[part] = 'waiting-on-failed';
                progress.done += 1;
                continue;
            }
            tasks.push({
                key: part,
                stepNamespace: `bk-build:${id}:${job.id}:${part}`,
                run: async stepCtx => {
                    progress.parts[part] = 'running';
                    progress.running = [...progress.running, part];
                    const module = buildPartModule(part);
                    const out = await runStep(moduleId, part, module, (data, limits) => partCtx(build, skeleton, data, limits), stepCtx.signal);
                    progress.running = progress.running.filter(item => item !== part);
                    return out;
                },
            });
        }
        if (!tasks.length) continue;
        const batch = await runParallelSteps({ concurrency: deps.concurrency, signal: job.signal }, tasks, { scope: 'worldgen' });
        stopIfAbandoned();
        for (const item of batch.results) {
            const part = item.key;
            progress.done += 1;
            if (!item.ok) {
                blocked.add(part);
                progress.parts[part] = 'failed';
                report.failed.push({ part, reason: item.timedOut ? 'timeout' : 'model_error', ...(item.error?.message ? { detail: String(item.error.message).slice(0, 300) } : {}) });
                continue;
            }
            const { result, think, resolved } = item.value;
            if (result.source === 'fallback' || !result.value) {
                blocked.add(part);
                progress.parts[part] = 'failed';
                report.failed.push({ part, ...stepFailureOf(result, { narratorReason: resolved.reason, narratorDetail: resolved.detail, think }) });
                continue;
            }
            const { value, coverage, questions, characterChecks } = result.value;
            if (!isSealedKamige(found.build)) {
                raised.questions.push(...questions);
                raised.characterChecks.push(...characterChecks);
            }
            const by = { kind: 'model', label: String(result.route?.label ?? '').slice(0, 120) };
            if (result.route?.usedFallback) report.notes.push(`fallback:${part}`);
            let outcome = null;
            try {
                const saved = await checkpoint(root, id, current => {
                    const record = current.parts[part];
                    if (record.locked) {
                        outcome = 'locked';
                        return null;
                    }
                    if (jobMayWrite(record)) {
                        outcome = 'written';
                        return markStale(setPart(current, part, value, { by, at: now(), basis: basisFor(current, part), status: 'drafted' }));
                    }
                    if (current.proposals.length >= BUILD_COUNTS.proposals) {
                        outcome = 'too_many_suggestions';
                        return null;
                    }
                    outcome = 'suggested';
                    return makeProposal(current, {
                        id: `${part}-${job.id}`.toLowerCase().slice(0, 40),
                        part,
                        after: value,
                        coverage,
                        questions: questions.map(question => question.plain),
                        by,
                        at: now(),
                        jobId: job.id,
                        before: before[part],
                    });
                }, now());
                if (saved) report.revision = saved.revision;
            } catch (error) {
                if (error?.status === 404) throw abortError('deleted');
                outcome = 'failed';
                report.failed.push({ part, reason: 'checks_failed', detail: String(error?.message ?? '').slice(0, 300) });
                blocked.add(part);
            }
            progress.parts[part] = outcome === 'failed' ? 'failed' : outcome === 'written' ? 'done' : outcome;
            if (outcome === 'written') report.written.push(part);
            else if (outcome === 'suggested') report.suggested.push(part);
            else if (outcome === 'locked' || outcome === 'too_many_suggestions') report.skipped.push({ part, reason: outcome });
            touch();
        }
    }
    stopIfAbandoned();
    await addRaised(raised, 'write');
    return finish(job, report);

    /**
     * 'Ask for a change', 'Write again' and 'Update this part' (plan 1.7): one
     * part, returned as a suggestion beside it. A locked part gets nothing; a
     * part the player changed meanwhile gets the suggestion marked stale, and
     * it replaces nothing until the player uses it.
     */
    async function reviseJob() {
        const part = job.parts?.[0];
        progress.total = 1;
        progress.parts[part] = 'running';
        progress.running = [part];
        const build = store.requireBuild(root, id).build;
        const record = build.parts[part];
        if (record.locked) {
            report.skipped.push({ part, reason: 'locked' });
            progress.parts[part] = 'skipped';
            progress.running = [];
            progress.done = 1;
            return finish(job, report);
        }
        if (build.kind === 'kamige') {
            const raised = { questions: [], characterChecks: [] };
            await reviseKamige({
                root, id, job, build, part, store, report, progress, raised, runStep, partCtx, checkpoint, withInterview: land, revalidateChecks,
                failureOf: stepFailureOf, stopIfAbandoned, touch, now, concurrency: deps.concurrency,
            });
            await addRaised(raised, 'revise');
            return finish(job, report);
        }
        const before = valueHash(record.value);
        const beforeBasis = basisFor(build, part);
        const skeleton = buildSkeleton(build);
        const { result, think, resolved } = await runStep('build-revise', part, buildReviseModule, (data, limits) => ({
            ...partCtx(build, skeleton, data, limits),
            part,
            instruction: job.instruction ?? '',
            chip: job.chip ?? null,
        }), job.signal);
        stopIfAbandoned();
        progress.running = [];
        progress.done = 1;
        if (result.source === 'fallback' || !result.value) {
            progress.parts[part] = 'failed';
            report.failed.push({ part, ...stepFailureOf(result, { narratorReason: resolved.reason, narratorDetail: resolved.detail, think }) });
            return finish(job, report);
        }
        const { value, coverage, questions, characterChecks } = result.value;
        const by = { kind: 'model', label: String(result.route?.label ?? '').slice(0, 120) };
        if (result.route?.usedFallback) report.notes.push(`fallback:${part}`);
        const proposalId = `${part}-${job.id}-${job.attempt ?? 1}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40);
        let outcome = null;
        try {
            const saved = await checkpoint(root, id, current => {
                if (current.parts[part].locked) {
                    outcome = 'locked';
                    return null;
                }
                if (current.proposals.length >= BUILD_COUNTS.proposals) {
                    outcome = 'too_many_suggestions';
                    return null;
                }
                outcome = 'suggested';
                const upstreamChanged = basisFor(current, part) !== beforeBasis;
                return makeProposal(current, {
                    id: proposalId,
                    part,
                    after: value,
                    coverage,
                    questions: questions.map(question => question.plain),
                    by,
                    at: now(),
                    jobId: job.id,
                    before: lateBefore(before, valueHash(current.parts[part].value), { moved: upstreamChanged }),
                    basis: beforeBasis,
                });
            }, now());
            if (saved) {
                report.revision = saved.revision;
                const proposal = saved.proposals.find(item => item.id === proposalId);
                report.proposal = { id: proposalId, part, coverage: proposal?.coverage ?? coverage, stale: proposal?.stale === true };
            }
        } catch (error) {
            if (error?.status === 404) throw abortError('deleted');
            outcome = 'failed';
            report.failed.push({ part, reason: 'checks_failed', detail: String(error?.message ?? '').slice(0, 300) });
        }
        progress.parts[part] = outcome === 'suggested' ? 'done' : outcome;
        if (outcome === 'suggested') report.suggested.push(part);
        else if (outcome === 'locked' || outcome === 'too_many_suggestions') report.skipped.push({ part, reason: outcome });
        if (!found.build.sealed) await addRaised({ questions, characterChecks }, 'revise');
        return finish(job, report);
    }

    /**
     * 'Write a sample opening' (plan 1.6): the build begun in memory and its
     * first scene written on the 'Opening scene' model with thinking off,
     * returned as a suggestion beside the Opening part. Nothing else is written.
     */
    async function sampleJob() {
        const part = 'opening';
        progress.total = 1;
        progress.parts[part] = 'running';
        progress.running = ['sample'];
        const build = store.requireBuild(root, id).build;
        const before = valueHash(build.parts[part].value);
        const beforeBasis = basisFor(build, part);
        const timing = stepTiming('build-opening', { thinking });
        const { values } = stepRouting(snapshot, 'build-opening', part);
        const deadlineAt = Math.min(job.deadlineAt ?? Infinity, Date.now() + timing.deadlineMs);
        const resolved = await deps.contextFor({ moduleId: 'build-opening', part, think: false, values, attemptTimeoutMs: timing.attemptTimeoutMs, deadlineAt, signal: job.signal, narrate: true });
        touch();
        let written;
        if (!resolved.binding || typeof resolved.generate !== 'function') {
            written = { failure: { reason: resolved.reason || 'no_connection', ...(resolved.detail ? { detail: resolved.detail } : {}) } };
        } else {
            try {
                written = await deps.sampleOpening(build, { narrator: resolved, jobContext: resolved.jobContext, at: now(), jobId: job.id });
            } catch (error) {
                if (job.abandoned || job.signal?.aborted) throw error;
                // Begin's own refusals (a persona that cannot be read, a Game Master that is gone) say why.
                written = { failure: { reason: error instanceof StoreError ? 'begin_refused' : 'model_error', detail: String(error?.message ?? '').slice(0, 300) } };
            }
        }
        touch();
        stopIfAbandoned();
        progress.running = [];
        progress.done = 1;
        if (written.failure) {
            progress.parts[part] = 'failed';
            report.failed.push({ part, ...written.failure });
            return finish(job, report);
        }
        const proposalId = `sample-${job.id}-${job.attempt ?? 1}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40);
        const coverage = sampleCoverage(build, written.standIn);
        let outcome = null;
        try {
            const saved = await checkpoint(root, id, current => {
                if (current.proposals.length >= BUILD_COUNTS.proposals) {
                    outcome = 'too_many_suggestions';
                    return null;
                }
                outcome = 'suggested';
                return makeProposal(current, {
                    id: proposalId,
                    part,
                    // The direction stays as the player has it; the scene is what 'Use suggestion' keeps.
                    after: { direction: current.parts[part].value.direction, pinned: { text: written.text } },
                    coverage,
                    by: { kind: 'model', label: '' },
                    at: now(),
                    jobId: job.id,
                    late: true,
                    before: lateBefore(before, valueHash(current.parts[part].value), { moved: basisFor(current, part) !== beforeBasis, touched: current.parts[part].locked }),
                    basis: beforeBasis,
                });
            }, now());
            if (saved) {
                report.revision = saved.revision;
                const proposal = saved.proposals.find(item => item.id === proposalId);
                report.proposal = { id: proposalId, part, coverage: proposal?.coverage ?? coverage, stale: proposal?.stale === true };
            }
        } catch (error) {
            if (error?.status === 404) throw abortError('deleted');
            outcome = 'failed';
            report.failed.push({ part, reason: 'checks_failed', detail: String(error?.message ?? '').slice(0, 300) });
        }
        progress.parts[part] = outcome === 'suggested' ? 'done' : outcome;
        if (outcome === 'suggested') report.suggested.push(part);
        else if (outcome === 'locked' || outcome === 'too_many_suggestions') report.skipped.push({ part, reason: outcome });
        return finish(job, report);
    }

    /** 'Check the campaign' (plan 1.7): findings only. The build is not written. */
    async function reviewJob() {
        progress.total = 1;
        progress.running = ['review'];
        const build = store.requireBuild(root, id).build;
        if (build.kind === 'kamige') {
            await reviewKamige({ root, id, store, job, build, gm: resolveAsker(root, build)?.gm ?? null, invited: material.invited, report, progress, runStep, failureOf: stepFailureOf, stopIfAbandoned, touch, prose: deps.prose ?? null, concurrency: deps.concurrency });
            progress.running = [];
            return finish(job, report);
        }
        const { result, think, resolved } = await runStep('build-review', null, buildReviewModule, (data, limits) => ({
            build,
            material: data,
            allowNames: [...data.cards.map(card => card.name), data.persona?.name, data.gm?.name ?? data.gmEvidence?.name].filter(Boolean),
            prose: deps.prose ?? null,
            limits,
        }), job.signal);
        stopIfAbandoned();
        progress.running = [];
        progress.done = 1;
        report.reviewedRevision = build.revision;
        if (result.source === 'fallback' || !result.value) {
            report.complete = false;
            report.failed.push({ part: 'review', ...stepFailureOf(result, { narratorReason: resolved.reason, narratorDetail: resolved.detail, think }) });
            return finish(job, report);
        }
        const latest = store.requireBuild(root, id).build;
        report.complete = true;
        report.stale = latest.revision !== build.revision;
        report.findings = result.value.findings;
        return finish(job, report);
    }
}

function finish(job, report) {
    report.notes = [...new Set(report.notes)];
    job.progress = { ...job.progress, running: [] };
    const first = report.failed[0];
    setGenerationOutcome(job, first
        ? { state: 'failed', reason: first.reason, retryable: true, result: report }
        : { state: 'completed', reason: null, retryable: false, result: report });
    job.generationResult = report;
    return report;
}
