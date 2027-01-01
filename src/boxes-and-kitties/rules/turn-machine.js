import { FREE_ACTION_MAX_CHARS, JOB_ATTEMPTS, MAX_REROLLS_PER_TURN } from './constants.js';
import { rollFor } from './dice.js';
import { buildCheckRecord, publicCheck } from './check-record.js';
import { consumedStatusEffects, resolveEffects, turnTickEffects } from './effects.js';
import { buildExplorationCalloutEffects, nextCalloutState } from './free-action-callout.js';
import { combineGuardAndAdjudication } from './free-action-adjudicator.js';
import { bkOutcome, formatRuling, isSuccessOutcome, outcomeKey, OUTCOMES } from './outcome.js';
import { PlayError } from './play-error.js';
import { checkSay } from './speech.js';
import { freeActionChoiceId, sealFreeAction } from './stakes.js';
import { buildFreeBattleChoice } from './battle-deck.js';
import { recoveredMakerCard } from './maker-menu-words.js';
import {
    actCompletes,
    actCompletionEvents,
    actFor,
    boundaryEffects,
    chapterOffers,
    chapterRecovery,
    finaleDue,
    isDoomFull,
    nextActStart,
    objectiveMaxFor,
    restLimit,
} from './arc.js';
import { authoredEnding, causeText, earlyEnding, evaluateEnding, writtenEnding } from './endings.js';
import { buildFallbackChoices, buildFinaleChoices, burnedIntents } from './fallback-choices.js';
import { avatarEvents } from './gm-avatar.js';
import { actJoinEvents, recruitEvents } from './recruits.js';
import { answerLines, closingLines, openingLines, partingLines, plainWords, rolledWords, scripted } from './script.js';
import { signatureFor } from './signature.js';
import { CONSUMABLES, SKILLS, TIERS } from './tables/v1.js';
import { EDGE_KEEP } from './tables/adventure-v1.js';
import { activeEdge, activeWard } from './adventure.js';
import { leadCardLive, leadCards, leadOutcomeEvent, puzzleAuthorEvents, puzzleSceneEvents } from './puzzles.js';
import { canTalkTo, cardName, offeredTalks, startTalk, talkCards, talkChoose, talkDuplicate, talkSummary } from './dialogue.js';
import { actOnItem } from './items.js';
import { requireRoom } from './trade.js';
import { genreFor } from '../content/genres.js';
import { sanitiseText } from '../prompts/sanitise.js';
import {
    battleContinues,
    battleJob,
    battleOffer,
    battleRound,
    battleSummaryLine,
    checkStances,
    encounterChoice,
    startEncounter,
} from './battle-flow.js';
import { applyPreview, event } from './preview.js';
import { neglectEffects } from './bonds.js';
import { currentScene, freeformScenePlan, heartEvents, openChapter, openNextScene, sceneCardEffects, sceneNarration, sceneOffer, sceneTopics, settleScene, skippableLines, systemOn } from './kamige.js';
import { hearingTurnEvents, presentEvidence, pressStatement, readTyped, runningHearing, startHearing, unsettledIn, yielded } from './testimony.js';
import { shortText } from './short-text.js';
import { personaModeOf } from '../narrative-policy.js';
import { publicFreeAction } from '../store/public.js';

export { applyPreview };

const FORFEIT_PHASES = new Set(['awaiting-choice', 'awaiting-advance', 'paused-error']);

function requireSeq(state, body) {
    if (!Number.isInteger(body?.seq) || body.seq !== state.seq) {
        throw new PlayError(409, 'stale_seq', 'This campaign has moved on. Here is the latest state.');
    }
}

function requireActive(state) {
    if (state.status !== 'active') {
        throw new PlayError(409, 'campaign_sealed', 'This campaign has ended and can no longer change.');
    }
}

function requirePhase(state, phase) {
    if (state.phase !== phase) {
        throw new PlayError(409, 'wrong_phase', 'That is not possible right now.');
    }
}

/** The sealing context of one offered set; model-written sets seal with the same one. */
export function choiceCtx(state, game, set, extra = {}) {
    return {
        seed: game.seed,
        campaignId: game.campaignId,
        turn: state.turn,
        set,
        tierId: game.tierId,
        lengthId: game.lengthId,
        signatureId: game.signatureId ?? 'none',
        source: game.choiceSource ?? 'template',
        burnedIntents: burnedIntents(state),
        ...extra,
    };
}

/**
 * Builds the choices.offered event for the current turn and set.
 */
export function offerEvent(state, game, set = 0) {
    if (state.mode === 'battle' && state.battle) return battleOffer(state, game, set);
    const due = finaleDue(state, game.lengthId);
    const hearing = state.kamige ? runningHearing(state, game.world) : null;
    // A final hearing comes before the finale's own roll.
    const waits = state.kamige && Boolean(unsettledIn(state, game.world, currentScene(state, game.world)));
    const finale = !waits && (due.due || due.forced || (set > 0 && Boolean(state.choices?.finale)));
    const ctx = choiceCtx(state, game, set, { forced: due.forced });
    // A kamige offers what its current scene asks; a campaign its usual four.
    const own = state.kamige && !finale ? sceneOffer(state, game, {
        ...ctx,
        canTalk: npc => canTalkTo(state, game.world, npc),
        nameOf: npc => cardName(game.world, npc),
    }) : null;
    const choices = finale
        ? buildFinaleChoices(state, game.world, ctx)
        : own?.choices ?? buildFallbackChoices(state, game.world, ctx);
    const encounter = finale || hearing || !systemOn(state, 'fights') ? null : encounterChoice(state, game, set);
    const leads = finale || hearing ? [] : leadCards(state, game, set);
    const talks = finale || hearing ? [] : talkCards(state, game, set);
    return event('choices.offered', state.turn, {
        turn: state.turn,
        set,
        source: own ? 'scene' : ctx.source,
        finale,
        choices,
        ...(encounter ? { encounter } : {}),
        ...(leads.length ? { leads } : {}),
        ...(talks.length ? { talks } : {}),
        ...(own?.decision ? { decision: own.decision } : {}),
        ...(own?.deduction ? { deduction: own.deduction } : {}),
    });
}

/** Leads for the settled scene (found, arrivals, the automatic Nudge), added before the next offer. */
function withLeadEvents(events, after, game) {
    if (!after.adventure) return after;
    const leads = puzzleSceneEvents(after, game);
    events.push(...leads.events);
    return leads.after;
}

function locationName(world, id) {
    return (world.sealed?.locations ?? []).find(location => location.id === id)?.name ?? id;
}

function presentAt(state, world, location) {
    return (world.sealed?.cast ?? [])
        .filter(member => member.location === location && state.npcs?.[member.id]?.alive !== false)
        .map(member => member.id);
}

/**
 * Moves the scene when the act changes or the objective passes its halfway mark.
 * A forced move to a worse exit stays in place until then.
 */
export function sceneEvent(state, world) {
    const act = actFor(world, state.act);
    const locations = act?.locations ?? [];
    if (!locations.length) return null;
    const objective = state.clocks.objective;
    const stage = objective.max > 0 && objective.now * 2 >= objective.max && locations.length > 1 ? 1 : 0;
    const currentStage = state.scene?.stage ?? 0;
    const currentAct = state.scene?.act ?? 1;
    if (stage === currentStage && currentAct === state.act) return null;
    const location = locations[stage];
    return event('scene.updated', state.turn, {
        scene: {
            location,
            title: locationName(world, location),
            npcsPresent: presentAt(state, world, location),
            stage,
            act: state.act,
            artCue: null,
        },
    });
}

function cleanPersonaLabel(text) {
    const firstLine = String(text ?? '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(Boolean) ?? '';
    return firstLine
        .replace(/^[\s#>*_~`-]+/, '')
        .replace(/[*_`~]+/g, '')
        .replace(/\s+/g, ' ')
        .replace(/[.!?,;:\s]+$/, '')
        .trim();
}

// The template opening introduces the player cleanly by name (and optional
// plain-text title). Full persona descriptions and Scenario Notes are supplied
// to the Storyteller prompt context rather than pasted raw into the opening.
function personaLine(persona) {
    const name = cleanPersonaLabel(persona?.name);
    if (!name) return '';
    const title = cleanPersonaLabel(persona?.title);
    if (title && title.toLowerCase() !== name.toLowerCase()) {
        return `You are ${name}, ${title}.`;
    }
    return `You are ${name}.`;
}

/**
 * Events that open a fresh campaign: the opening narration and the first choice set.
 */
function startingAlliesLine(state, world, pitch) {
    const party = state?.party;
    const ids = [...(party?.active ?? []), ...(party?.reserve ?? [])];
    if (!ids.length) return '';
    const pitchLower = String(pitch ?? '').toLowerCase();
    const avatarId = state?.avatar?.id ?? '';
    const worldAllies = new Map((world?.sealed?.allies ?? []).map(a => [a.id, a]));
    const seen = new Set();
    const present = [];
    for (const id of ids) {
        const member = party.members?.[id];
        if (!member?.name) continue;
        if (member.alive === false || member.status === 'dead' || member.status === 'parted' || member.out) continue;
        if (avatarId && (member.id === avatarId || member.npcId === avatarId)) continue;
        const nameLower = String(member.name).trim().toLowerCase();
        if (!nameLower || seen.has(nameLower)) continue;
        seen.add(nameLower);
        if (pitchLower.includes(nameLower)) continue;
        const allyDef = worldAllies.get(member.npcId) || worldAllies.get(member.id) || null;
        present.push({
            name: member.name,
            about: allyDef?.about ? String(allyDef.about).trim() : '',
        });
    }
    if (!present.length) return '';
    if (present.length === 1) {
        const only = present[0];
        return only.about ? `${only.name} travels with you: ${only.about}` : `${only.name} travels at your side.`;
    }
    const list = present.length === 2
        ? `${present[0].name} and ${present[1].name}`
        : `${present.slice(0, -1).map(a => a.name).join(', ')}, and ${present[present.length - 1].name}`;
    return `${list} travel at your side.`;
}

// Turns a written-ahead scene tells itself, beside the rolled actions that have written results.
const TOLD_BY_SCRIPT = new Set(['talk', 'decision', 'scene-on']);

/** A turn's plain sentence, as a line of the story. */
const plainLines = narration => [{ tag: 'narrate', text: narration.data.narration }];

/** Puts written-ahead lines on a narration, so no model writes over them. */
function asWritten(narration, lines) {
    if (lines.length) Object.assign(narration.data, { narration: plainWords(lines), lines, source: 'script' });
}

/** What a written-ahead story says after the player's choice, and whether it tells that turn itself. */
function choiceWords(state, game) {
    const chosen = state.kamige ? lockedChoice(state) : null;
    const written = Boolean(chosen) && scripted(state, game.world);
    const given = written ? yielded(state, game.world) : [];
    // The talk closes with its last reply, so the turn has to show those words.
    const parting = written && chosen.kind === 'talk' ? partingLines(state, game.world) : [];
    if (parting.length) given.push(...parting, { tag: 'narrate', text: templateNarration(state, game.world) });
    return {
        written,
        said: given.length ? given : answerLines(state, game.world, chosen?.decision),
        told: written && (given.length > 0 || TOLD_BY_SCRIPT.has(chosen.kind) || rolledWords(state, game.world, chosen, state.current?.outcome) !== null),
    };
}

/** The written words a new act or chapter opens with, as a story entry of their own. */
function chapterWords(state, lines) {
    if (!lines.length) return [];
    const told = event('turn.narrated', state.turn, { turn: state.turn, narration: '', nextTurn: state.turn + 1, nextPhase: 'awaiting-choice' });
    asWritten(told, lines);
    return [told];
}

export function openingEvents(state, game) {
    const world = game.world;
    const existingText = [world.public?.pitch, world.public?.objective].filter(Boolean).join(' ');
    const opening = [
        world.public?.pitch,
        startingAlliesLine(state, world, existingText),
        personaLine(game.persona),
        world.public?.objective,
    ].filter(Boolean).join(' ');
    const events = [event('opening.narrated', state.turn, {
        narration: opening || 'The story begins.',
        source: 'template',
    })];
    asWritten(events[0], openingLines(state, game.world));
    const previewed = applyPreview(state, events, game.at);
    events.push(offerEvent(previewed, game, 0));
    return events;
}

function rulingFrom(current, choice) {
    if (!current) return null;
    return {
        turn: current.turn,
        choiceId: current.choiceId,
        skill: current.skill ?? choice?.skill ?? null,
        roll: current.roll ?? null,
        target: current.target ?? null,
        outcome: current.outcome ?? null,
        line: current.outcome ? formatRuling({
            action: choice?.text ?? '',
            skillLabel: SKILLS[current.skill]?.label ?? 'Fate',
            roll: current.roll,
            target: current.target,
            outcome: current.outcome,
        }) : null,
        effects: current.effects ?? [],
        ...(current.avatar ? { avatar: { ...current.avatar } } : {}),
        ...(current.callout ? { callout: { ...current.callout } } : {}),
        ...(current.freeAction ? { freeAction: publicFreeAction(current.freeAction) } : {}),
        ...(current.check && current.outcome ? { check: publicCheck(current.check) } : {}),
    };
}

export function lockedChoice(state) {
    if (state.current?.talk && state.current.talk.id === state.current.choiceId) return state.current.talk;
    const offered = (state.choices?.offered ?? []).find(choice => choice.id === state.current?.choiceId);
    if (offered) return offered;
    if (state.current?.freeAction && state.current.freeAction.id === state.current.choiceId) {
        return state.current.freeAction;
    }
    return null;
}

/** The sealed ruling for the locked choice, with the action text, for the narrator. */
export function turnRuling(state, world) {
    const choice = recoveredMakerCard(world, lockedChoice(state));
    const ruling = rulingFrom(state.current, choice);
    if (ruling && choice?.kind === 'talk') {
        // The narrator wraps the conversation up from what was said and how it ended.
        return { ...ruling, action: choice.text ?? '', line: talkSummary(state.adventure?.lastTalk, talkName(choice)) || null };
    }
    if (ruling && !ruling.line && choice?.kind === 'decision') {
        const action = sanitiseText(choice.text, { stripInstructions: true }).replace(/\s+/g, ' ');
        if (action) return { ...ruling, action, line: `The player chose: ${action}` };
    }
    return ruling ? { ...ruling, action: choice?.text ?? '' } : null;
}

const talkName = choice => String(choice?.text ?? '').replace(/^Talk(?::| to)\s*/, '') || choice?.npc || 'them';

function resolveExplorationTurn(state, game, choice, say, { slot, rollRequired = true, fixed = null, callout = null, calloutHeatState = null }) {
    const tier = TIERS[game.tierId];
    const finale = choice.kind === 'finale';
    const effectCtx = {
        seed: game.seed,
        campaignId: game.campaignId,
        turn: state.turn,
        world: game.world,
        tierId: game.tierId,
        noSecondWind: false,
        signature: signatureFor(game.signatureId ?? 'none'),
        ...(state.kamige && choice.origin === 'free-action' ? { typed: true } : {}),
    };

    let roll = null;
    let familyDraw = false;
    let familyDrawSource = null;
    let outcome = null;
    let outcomeList = [];
    let edge = null;
    let pair = null;
    let ward = null;

    if (callout) {
        outcomeList = buildExplorationCalloutEffects({
            level: callout.level,
            tierId: game.tierId,
            signatureId: game.signatureId ?? 'none',
            state,
        });
    } else if (rollRequired) {
        const draw = drawSlot => {
            const committed = game.committedDraws?.[`${state.turn}:${drawSlot}`] ?? null;
            if (committed && Number.isInteger(committed.roll)) {
                familyDraw = true;
                familyDrawSource ??= committed.sourceRunId ?? null;
                return committed.roll;
            }
            return rollFor(game.seed, game.campaignId, state.turn, drawSlot);
        };
        roll = draw(slot);
        edge = state.adventure ? activeEdge(state) : null;
        if (edge) {
            const slots = [slot, `${slot}:b`];
            const rolls = [roll, draw(slots[1])];
            const keep = EDGE_KEEP[edge];
            roll = keep === 'lower' ? Math.min(...rolls) : Math.max(...rolls);
            pair = { slots, rolls, keep };
        }
        outcome = bkOutcome(roll, choice.target, tier);
        const key = outcomeKey(outcome);
        outcomeList = [...consumedStatusEffects(state, choice.skill), ...(choice.sealed?.[key] ?? [])];
        ward = state.adventure ? activeWard(state) : null;
        if (ward) {
            const at = outcomeList.findIndex(effect => effect?.type === 'doom' && effect.value > 0 && ['time', 'exposure'].includes(effect.source));
            if (at < 0) ward = null;
            else if (outcomeList[at].value > 1) outcomeList = outcomeList.map((effect, index) => (index === at ? { ...effect, value: effect.value - 1 } : effect));
            else outcomeList = outcomeList.filter((_, index) => index !== at);
        }
    } else if (Array.isArray(fixed)) {
        outcomeList = [...fixed];
    }

    const first = resolveEffects(state, outcomeList, effectCtx);
    let effects = first.effects;
    let resolvedEvents = first.events;
    let killedBy = first.killedBy;
    if (!killedBy && first.state.sheet.health.now > 0) {
        const ticks = turnTickEffects(first.state, { tierId: game.tierId, lengthId: game.lengthId, signature: effectCtx.signature });
        if (ticks.length) {
            const second = resolveEffects(first.state, ticks, effectCtx);
            effects = [...effects, ...second.effects];
            resolvedEvents = [...resolvedEvents, ...second.events];
            killedBy = second.killedBy;
        }
    }

    const calamities = resolvedEvents.filter(entry => entry.type === 'calamity.drawn');
    const winds = resolvedEvents.filter(entry => entry.type === 'secondwind.spent');
    const events = [
        event('choice.locked', state.turn, {
            turn: state.turn,
            set: state.choices.set,
            choiceId: choice.id,
            spokenDialogue: say.spoken,
            speechGuard: say.speechGuard,
            ...(choice.origin === 'free-action' ? { origin: 'free-action', freeAction: choice } : {}),
            ...(calloutHeatState ? { calloutHeatState } : {}),
            ...(Array.isArray(fixed) && !callout ? { noRoll: true } : {}),
            ...(choice.sceneCard ? { sceneCard: choice.sceneCard } : {}),
        }),
    ];

    if (callout) {
        events.push(event('gm.callout', state.turn, {
            category: callout.category,
            severity: callout.severity,
            level: callout.level,
            reason: callout.reason,
            inCharacterHook: callout.inCharacterHook || null,
            rawText: choice.rawText || choice.text,
            mode: 'exploration',
            heat: calloutHeatState?.heat ?? 0,
            cleanTurns: calloutHeatState?.cleanTurns ?? 0,
            penalty: calloutHeatState?.penalty ?? 0,
        }));
    } else if (rollRequired) {
        const check = buildCheckRecord({
            sheet: state.sheet,
            skill: choice.skill,
            target: choice.target,
            modifiers: choice.modifiers,
            roll,
            tier,
            ...(pair ? { dice: pair.rolls, edge } : {}),
        });
        events.push(event('roll.resolved', state.turn, {
            turn: state.turn,
            choiceId: choice.id,
            slot,
            roll,
            target: choice.target,
            outcome,
            skill: choice.skill,
            fallback: choice.source === 'fallback',
            ...(check ? { check } : {}),
            ...(pair ? { pair } : {}),
            ...(ward ? { ward } : {}),
            ...(familyDraw ? { familyDraw: true, ...(familyDrawSource ? { sourceRunId: familyDrawSource } : {}) } : {}),
        }));
    }

    events.push(
        ...calamities.map(entry => event('calamity.drawn', state.turn, entry.data)),
        event('effects.applied', state.turn, { effects, stage: callout ? 'callout' : 'outcome' }),
        ...winds.map(entry => event('secondwind.spent', state.turn, entry.data)),
        ...(rollRequired && !callout ? avatarEvents(state, choice, { outcome, tierId: game.tierId, turn: state.turn }) : []),
        ...(choice.lead && !callout ? [leadOutcomeEvent(state, choice, outcome)] : []),
        ...(choice.decision ? [event('decision.made', state.turn, choice.decision), ...heartEvents(state, game, choice)] : []),
    );

    let after = applyPreview(state, events, game.at);
    if (rollRequired && !callout) {
        const joins = recruitEvents(after, game, { choice, outcome });
        if (joins.length > 0) {
            events.push(...joins);
            after = applyPreview(after, joins, game.at);
        }
    }
    if (choice.hearing && !callout) {
        const heard = hearingTurnEvents(after, game, choice, outcome);
        events.push(...heard);
        after = applyPreview(after, heard, game.at);
    }
    let freeformAdvanced = false;
    const fallbackCard = (choice.sceneCard?.done || []).some(id => {
        const value = String(id);
        return value.startsWith('fallback-') || value.startsWith('live-');
    });
    const hasProgress = (choice.reward || []).includes('progress');
    if (!callout && hasProgress && rollRequired && isSuccessOutcome(outcome) && after.kamige && after.status === 'active' && after.sheet.health.now > 0 && (choice.origin === 'free-action' || fallbackCard)) {
        const plan = freeformScenePlan(after, game.world);
        if (plan) {
            const advance = [];
            if (plan.cut.length) advance.push(event('scene.skipped', state.turn, { lines: plan.cut, cut: true }));
            for (const decision of plan.decisions) advance.push(event('decision.made', state.turn, { scene: plan.scene, decision, option: 'freeform' }));
            if (plan.effects.length) {
                const cut = resolveEffects(after, plan.effects, effectCtx);
                if (cut.effects.length) advance.push(event('effects.applied', state.turn, { effects: cut.effects, stage: 'outcome' }));
                advance.push(...cut.events.map(entry => event(entry.type, state.turn, entry.data)));
            }
            if (advance.length) {
                events.push(...advance);
                after = applyPreview(after, advance, game.at);
            }
            freeformAdvanced = true;
        }
    }
    const ending = evaluateEnding(after, game.world, {
        signatureId: game.signatureId ?? 'none',
        killedBy: killedBy || (callout ? 'callout' : null),
        finale: finale ? { outcome } : null,
        check: rollRequired && !callout ? { skill: choice.skill, target: choice.target, outcome } : null,
    });
    if (!ending && after.kamige) {
        const closing = settleScene(after, game, { force: choice.kind === 'scene-on' || freeformAdvanced });
        events.push(...closing);
        after = applyPreview(after, closing, game.at);
    }
    let tail = [];
    if (ending) {
        tail = [event('ending.triggered', state.turn, { ...ending, at: game.at ?? null })];
    } else if (actCompletes(after)) {
        tail = actCompletionEvents(after, game.world);
    }
    if (tail.length) {
        events.push(...tail);
        after = applyPreview(after, tail, game.at);
    }
    return {
        duplicate: false,
        events,
        ruling: rulingFrom(after.current, choice),
        after,
    };
}

function checkFreeActionShape(body, hasChoiceId, hasFreeAction) {
    if (body.freeAction !== undefined && body.freeAction !== null && typeof body.freeAction !== 'string') {
        throw new PlayError(400, 'bad_free_action', 'Free action must be text.');
    }
    if (typeof body.freeAction === 'string' && body.freeAction.length > FREE_ACTION_MAX_CHARS) {
        throw new PlayError(400, 'bad_free_action', `Free actions are capped at ${FREE_ACTION_MAX_CHARS} characters.`);
    }
    if ((hasChoiceId && hasFreeAction) || (!hasChoiceId && !hasFreeAction)) {
        throw new PlayError(400, 'bad_choose_payload', 'Provide either choiceId or freeAction, not both.');
    }
}

/**
 * One exchange of a conversation, through the same route as any choice. The
 * spoken line stays speech only: it is checked, never read by the rules.
 */
function chooseInTalk(state, game, body) {
    const hasChoiceId = typeof body.choiceId === 'string' && body.choiceId.trim().length > 0;
    const hasFreeAction = typeof body.freeAction === 'string' && body.freeAction.trim().length > 0;
    const hasSay = typeof body.say === 'string' && body.say.trim().length > 0;
    if (!hasSay || hasChoiceId || hasFreeAction) checkFreeActionShape(body, hasChoiceId, hasFreeAction);
    requireActive(state);
    requireSeq(state, body);
    requirePhase(state, 'awaiting-choice');
    checkStances(state, body.stances);
    return talkChoose(state, game, body, { actOnItem });
}

/**
 * Locks a choice (offered card or free action), rolls it and applies sealed effects in one batch.
 * @returns {{duplicate: boolean, events: object[], ruling: object, after: object}}
 */
export function choose(state, game, body = {}) {
    const say = checkSay(body.say, game.speechVerdict ?? null);
    const hasChoiceId = typeof body.choiceId === 'string' && body.choiceId.trim().length > 0;
    const rawFree = typeof body.freeAction === 'string' ? body.freeAction.trim() : '';
    const hasFreeAction = rawFree.length > 0;

    // A conversation line sent again after it landed (the seq it carried has moved on) changes nothing.
    const hasSay = typeof body.say === 'string' && body.say.trim().length > 0;
    if (state.adventure && ((hasChoiceId !== hasFreeAction) || (!hasChoiceId && !hasFreeAction && hasSay)) && body.seq !== state.seq && talkDuplicate(state, body)) {
        return { duplicate: true, events: [], ruling: null, after: state, dialogue: null };
    }
    if (state.mode === 'dialogue' && state.adventure?.talk) return chooseInTalk(state, game, body);

    if (state.current && state.current.turn === state.turn && state.current.choiceId) {
        if (hasChoiceId && !hasFreeAction && state.current.choiceId === body.choiceId) {
            return { duplicate: true, events: [], ruling: rulingFrom(state.current, lockedChoice(state)), after: state };
        }
        if (hasFreeAction && !hasChoiceId && state.current.freeAction?.rawText === rawFree) {
            return { duplicate: true, events: [], ruling: rulingFrom(state.current, lockedChoice(state)), after: state };
        }
        throw new PlayError(409, 'choice_locked', 'A choice is already locked in for this turn.');
    }

    checkFreeActionShape(body, hasChoiceId, hasFreeAction);

    requireActive(state);
    requireSeq(state, body);
    requirePhase(state, 'awaiting-choice');
    requireRoom(state);

    const prevHeat = state.clocks?.extra?.calloutHeat ?? 0;
    const prevClean = state.clocks?.extra?.calloutCleanTurns ?? 0;

    if (hasFreeAction && state.kamige && runningHearing(state, game.world)) {
        const read = readTyped(state, game.world, rawFree);
        if (read.statement) return betweenTurns(state, game, pressStatement(state, game, read.statement));
        return { ...betweenTurns(state, game, []), dialogue: { pointed: { text: read.text } } };
    }
    if (hasFreeAction) {
        const stances = checkStances(state, body.stances);
        const inBattle = state.mode === 'battle' && Boolean(state.battle);
        if (!inBattle && (state.choices?.finale || finaleDue(state, game.lengthId).forced)) {
            throw new PlayError(409, 'finale_required', 'Choose one of the finale choices to end the story.');
        }
        const adjudicated = combineGuardAndAdjudication({
            rawText: rawFree,
            state,
            world: game.world,
            battle: inBattle ? state.battle : null,
            tier1: game.freeActionTier1 ?? null,
            j13: game.freeActionJ13 ?? null,
            llmDraft: game.freeActionAdjudication ?? null,
        });
        const isCallout = adjudicated.classification === 'callout';
        const heatState = nextCalloutState({
            heat: prevHeat,
            cleanTurns: prevClean,
            tierId: game.tierId,
            isCallout,
            severity: adjudicated.callout?.severity ?? 'major',
        });
        const calloutPayload = isCallout
            ? { ...adjudicated.callout, level: heatState.level }
            : null;

        if (inBattle) {
            const choice = buildFreeBattleChoice({
                battle: state.battle,
                sheet: state.sheet,
                tierId: game.tierId,
                draft: adjudicated.draft,
                rawText: rawFree,
                callout: calloutPayload,
                calloutPenalty: state.clocks?.extra?.calloutPenalty ?? 0,
            });
            return battleRound(state, game, choice, say, stances, { callout: calloutPayload, calloutHeatState: heatState });
        }

        if (isCallout) {
            const calloutChoice = {
                id: freeActionChoiceId(state.turn),
                origin: 'free-action',
                kind: 'callout',
                text: shortText(rawFree),
                rawText: rawFree,
                skill: null,
                band: null,
                risk: 'high',
                stakes: [],
                reward: [],
                target: null,
                chance: null,
                modifiers: [],
            };
            return resolveExplorationTurn(state, game, calloutChoice, say, {
                slot: 'free-act',
                rollRequired: false,
                callout: calloutPayload,
                calloutHeatState: heatState,
            });
        }

        const choice = sealFreeAction({ ...adjudicated.draft, rawText: rawFree }, {
            ...choiceCtx(state, game, 0),
            state,
            world: game.world,
            consumables: CONSUMABLES,
            signature: signatureFor(game.signatureId ?? 'none'),
            calloutPenalty: state.clocks?.extra?.calloutPenalty ?? 0,
        });
        return resolveExplorationTurn(state, game, choice, say, {
            slot: 'free-act',
            rollRequired: choice.kind !== 'safe',
            callout: null,
            calloutHeatState: heatState,
        });
    }

    const encounter = state.mode === 'battle' ? null : state.choices?.encounter;
    const lead = state.mode === 'battle' ? null : (state.choices?.leads ?? []).find(entry => entry.id === body.choiceId);
    const talk = offeredTalks(state, game).find(entry => entry.id === body.choiceId);
    const choice = (state.choices?.offered ?? []).find(entry => entry.id === body.choiceId)
        ?? (encounter && encounter.id === body.choiceId ? encounter : null)
        ?? lead ?? talk ?? null;
    if (!choice) throw new PlayError(400, 'unknown_choice', 'That choice is not on offer.');
    if (choice.lead && !leadCardLive(state, choice)) throw new PlayError(409, 'lead_settled', 'That lead has already moved on.');
    const stances = checkStances(state, body.stances);
    const cleanHeatState = nextCalloutState({
        heat: prevHeat,
        cleanTurns: prevClean,
        tierId: game.tierId,
        isCallout: false,
    });

    if (state.mode === 'battle' && state.battle) {
        if (choice.kind !== 'battle') throw new PlayError(400, 'unknown_choice', 'That choice is not on offer.');
        return battleRound(state, game, choice, say, stances, { calloutHeatState: cleanHeatState });
    }
    if (choice.kind === 'encounter') return startEncounter(state, game, choice, say);
    if (choice.kind === 'talk') return startTalk(state, game, choice, say);
    if (choice.kind === 'hearing') return betweenTurns(state, game, startHearing(state, game, currentScene(state, game.world)));
    if (choice.kind === 'press') return betweenTurns(state, game, pressStatement(state, game, choice.press));
    if (choice.kind === 'decision' || choice.kind === 'scene-on') {
        // A kamige's answers never roll: the chart says what each one does.
        return resolveExplorationTurn(state, game, choice, say, {
            slot: 'check',
            rollRequired: false,
            fixed: sceneCardEffects(state, game, choice),
            callout: null,
            calloutHeatState: cleanHeatState,
        });
    }
    if (choice.lead?.route === 'costly' || choice.hearing?.route === 'costly') {
        // The costly way past a lock never rolls: its sealed costs and the step land as they are.
        return resolveExplorationTurn(state, game, choice, say, {
            slot: 'check',
            rollRequired: false,
            fixed: choice.sealed.success,
            callout: null,
            calloutHeatState: cleanHeatState,
        });
    }

    const finale = choice.kind === 'finale';
    return resolveExplorationTurn(state, game, choice, say, {
        slot: finale ? 'finale' : 'check',
        rollRequired: true,
        callout: null,
        calloutHeatState: cleanHeatState,
    });
}

/** What a hearing or a question did, with the cards that follow. It takes no turn. */
function betweenTurns(state, game, events) {
    const after = applyPreview(state, events, game.at);
    if (!events.length || after.phase !== 'awaiting-choice') return { duplicate: false, events, ruling: null, after };
    const offer = offerEvent(after, game, state.choices?.set ?? 0);
    return { duplicate: false, events: [...events, offer], ruling: null, after: applyPreview(after, [offer], game.at) };
}

/** Puts an item or a fact against a statement, or answers the scene's question. */
export function present(state, game, input) {
    const { events, outcome } = presentEvidence(state, game, currentScene(state, game.world), input);
    return { ...betweenTurns(state, game, events), outcome };
}

/**
 * Passes over what an open scene told in an earlier reading: its lines count as
 * heard, in their own order, and one paragraph says what they held. It never
 * rolls, answers or closes the scene.
 */
export function skip(state, game, input) {
    requireActive(state);
    requireSeq(state, input);
    const { id: scene } = state.kamige.scene;
    const events = [];
    const gists = [];
    let after = state;
    const add = batch => {
        events.push(...batch);
        after = applyPreview(after, batch, game.at);
    };
    for (let [line] = skippableLines(after, game.world); line; [line] = skippableLines(after, game.world)) {
        const { effects } = sceneTopics(after, game.world, line.npc).find(topic => topic.id === `line-${line.id}`);
        add([event('scene.skipped', state.turn, { scene, lines: [line.id] })]);
        const resolved = resolveEffects(after, effects, {
            seed: game.seed, campaignId: game.campaignId, turn: state.turn, world: game.world, tierId: game.tierId,
            noSecondWind: true, signature: signatureFor(game.signatureId ?? 'none'),
        });
        add([
            ...(resolved.effects.length ? [event('effects.applied', state.turn, { stage: 'dialogue', effects: resolved.effects })] : []),
            ...resolved.events.map(entry => event(entry.type, state.turn, entry.data)),
        ]);
        gists.push(line.gist);
    }
    if (!gists.length) throw new PlayError(409, 'nothing_to_skip', 'There is nothing here that you have read before. Read on.');
    add([event('turn.narrated', state.turn, {
        turn: state.turn, narration: gists.filter(Boolean).join(' '), source: 'summary', nextTurn: state.turn + 1, nextPhase: 'awaiting-choice',
    })]);
    add([offerEvent(after, game, 0)]);
    return { duplicate: false, events, ruling: null, after };
}

export function templateNarration(state, world = null) {
    const current = state.current;
    const choice = recoveredMakerCard(world, lockedChoice(state));
    if (current?.battle) {
        return [battleSummaryLine(current.battle), current.battle.narration].filter(Boolean).join(' ');
    }
    if (!current || !choice) return `Turn ${state.turn} passes quietly.`;
    if (current.callout) {
        return 'You try to force the moment, but the world refuses to bend. That stunt costs you dearly.';
    }
    const sceneWords = state.kamige ? sceneNarration(state, choice, state.adventure?.lastTalk?.partner?.name || talkName(choice)) : null;
    if (sceneWords) return sceneWords;
    if (choice.kind === 'talk') {
        const last = state.adventure?.lastTalk;
        const name = last?.partner?.name || talkName(choice);
        const where = last?.partner?.role === 'narrator' ? ' at the table' : '';
        const close = { patience: `${name} has had enough of questions for now.`, solved: 'What you came for is settled.' }[last?.reason] ?? `You leave ${name} to it.`;
        return `You stop to talk with ${name}${where}. ${close}`;
    }
    if (choice.kind === 'safe') {
        return `${choice.text}. The moment passes without opposition.`;
    }
    const parts = [`${choice.text}.`];
    const own = state.kamige && world ? rolledWords(state, world, choice, current.outcome) : null;
    if (own) parts.push(own);
    else switch (current.outcome) {
        case OUTCOMES.CRITICAL_SUCCESS: parts.push('It goes better than you dared hope.'); break;
        case OUTCOMES.SUCCESS: parts.push('It works.'); break;
        case OUTCOMES.PARTIAL_SUCCESS: parts.push('It works, at a cost.'); break;
        case OUTCOMES.FAILURE: parts.push('It goes wrong.'); break;
        case OUTCOMES.CRITICAL_FAILURE: parts.push('It goes badly wrong.'); break;
        default: break;
    }
    if (current.calamity?.title) parts.push(`${current.calamity.title}.`);
    if (current.avatar && state.avatar) {
        const name = state.avatar.name;
        if (current.avatar.dead) parts.push(`${name} falls and does not get up again.`);
        else if (current.avatar.harm) parts.push(`${name} is hurt in the attempt.`);
        else if (current.avatar.assisted) parts.push(`${name} lends a hand.`);
    }
    return parts.join(' ');
}

/**
 * The turn job: narrates the resolved turn and offers the next set.
 */
export function turnJob(state, game) {
    if (state.phase !== 'narrating' || state.status !== 'active') {
        throw new PlayError(409, 'wrong_phase', 'There is no turn waiting for narration.');
    }
    if (battleContinues(state)) return battleJob(state, game);
    const nextPhase = state.advance ? 'awaiting-advance' : 'awaiting-choice';
    const events = [event('turn.narrated', state.turn, {
        turn: state.turn,
        narration: templateNarration(state, game.world),
        source: 'template',
        writeForPlayer: Boolean(state.table?.writeForPlayer),
        personaMode: personaModeOf(state.table),
        nextTurn: state.turn + (state.current?.battleTurns ?? 1),
        nextPhase,
        journal: [],
    })];
    // What follows the player's answer, then the words the next scene opens with.
    const { said, told } = choiceWords(state, game);
    let opened = [];
    if (nextPhase === 'awaiting-choice') {
        let previewed = applyPreview(state, events, game.at);
        const scenes = previewed.kamige ? openNextScene(previewed, game) : [sceneEvent(previewed, game.world)].filter(Boolean);
        if (scenes.length) {
            events.push(...scenes);
            previewed = applyPreview(previewed, scenes, game.at);
            if (previewed.kamige) opened = openingLines(previewed, game.world);
        }
        previewed = withLeadEvents(events, previewed, game);
        events.push(offerEvent(previewed, game, 0));
    }
    const closing = closingLines(state, game.world);
    if (told || closing.length || opened.length) {
        asWritten(events[0], [...(said.length ? said : plainLines(events[0])), ...closing, ...opened]);
    }
    return { events, after: applyPreview(state, events, game.at) };
}

function campaignRerollBudget(tier, lengthId) {
    const budget = tier.rerollsPerCampaign;
    if (budget === null || budget === undefined) return null;
    if (typeof budget === 'number') return budget;
    return budget[lengthId] ?? 0;
}

/**
 * Spends the turn's reroll on the current set.
 */
export function reroll(state, game, body = {}) {
    requireActive(state);
    if (state.phase === 'rerolling' && Number.isInteger(body.seq) && body.seq === state.seq - 1) {
        return { duplicate: true, events: [], after: state };
    }
    requireSeq(state, body);
    if (state.mode === 'dialogue') throw new PlayError(409, 'in_dialogue', 'Finish the conversation first.');
    if (state.kamige) throw new PlayError(409, 'no_reroll', 'The answers in a kamige are fixed, so there is nothing to reroll.');
    if ((state.choices?.turnRerollsUsed ?? 0) >= MAX_REROLLS_PER_TURN) {
        throw new PlayError(409, 'reroll_spent', 'You have already rerolled this turn.');
    }
    requirePhase(state, 'awaiting-choice');
    const tier = TIERS[game.tierId];
    const budget = campaignRerollBudget(tier, game.lengthId);
    if (tier.rerollsPerTurn < 1 || (budget !== null && (state.choices?.campaignRerollsUsed ?? 0) >= budget)) {
        throw new PlayError(409, 'reroll_unavailable', 'No rerolls are left on this difficulty.');
    }
    const events = [event('choices.reroll-spent', state.turn, { set: state.choices.set })];
    return { duplicate: false, events, after: applyPreview(state, events, game.at) };
}

/**
 * The reroll job: offers a fresh set that avoids the burned intents.
 */
export function rerollJob(state, game) {
    if (state.phase !== 'rerolling' || state.status !== 'active') {
        throw new PlayError(409, 'wrong_phase', 'There is no reroll waiting.');
    }
    const events = [offerEvent(state, game, (state.choices?.set ?? 0) + 1)];
    return { events, after: applyPreview(state, events, game.at) };
}

/**
 * Chooses an advance at the act boundary, rests, then starts the next act.
 */
export function advance(state, game, body = {}) {
    requireActive(state);
    requireSeq(state, body);
    requirePhase(state, 'awaiting-advance');
    const offers = chapterOffers(state);
    const offer = offers.find(entry => entry.id === body.advanceId);
    if (!offer) throw new PlayError(400, 'unknown_offer', 'That advance is not on offer.');
    const rest = body.rest ?? 0;
    if (!Number.isInteger(rest) || rest < 0) throw new PlayError(400, 'bad_rest', 'Rest must be a whole number.');
    const signature = signatureFor(game.signatureId ?? 'none');
    const restExtraSupplies = signature.restExtraSupplies;
    const restUsed = Math.min(rest, restLimit(state, restExtraSupplies));
    const effectCtx = {
        seed: game.seed,
        campaignId: game.campaignId,
        turn: state.turn,
        world: game.world,
        tierId: game.tierId,
        noSecondWind: true,
        signature,
    };
    const boundary = resolveEffects(state, [
        ...boundaryEffects(state, { tierId: game.tierId, offer: null, rest: restUsed, restExtraSupplies }),
        ...neglectEffects(state, game.world, game.tierId),
    ], effectCtx);
    const nextAct = state.act + 1;
    const events = [];
    if (boundary.effects.length) events.push(event('effects.applied', state.turn, { effects: boundary.effects, stage: 'advance' }));
    events.push(event('advance.chosen', state.turn, {
        act: state.act,
        advanceId: offer.id,
        rest: restUsed,
        nextAct,
        objectiveMax: objectiveMaxFor(game.world, nextAct, game.lengthId),
        training: offer.training ?? {},
        maxHealth: offer.maxHealth ?? 0,
    }));
    let after = applyPreview(state, events, game.at);
    const recovery = chapterRecovery(state);
    const health = offer.heal || Math.min(recovery, after.sheet.health.max - after.sheet.health.now);
    if (health > 0) {
        const heal = resolveEffects(after, [{ type: 'health', value: health, source: offer.heal ? 'advance' : 'chapter' }], effectCtx);
        if (heal.effects.length) {
            const healEvent = event('effects.applied', state.turn, { effects: heal.effects, stage: 'advance' });
            events.push(healEvent);
            after = applyPreview(after, [healEvent], game.at);
        }
    }
    if (isDoomFull(after)) {
        const cls = 'defeat';
        const picked = game.world?.sealed?.noFights ? evaluateEnding(after, game.world) : {
            cause: causeText(cls, { state: after, world: game.world }),
            ...earlyEnding(game.world, cls, 'doom', after),
            turn: after.turn,
        };
        const tail = event('ending.triggered', state.turn, {
            ...picked,
            at: game.at ?? null,
        });
        events.push(tail);
        return { events, after: applyPreview(after, [tail], game.at) };
    }
    const start = nextActStart(game.world, nextAct);
    const scene = event('scene.updated', state.turn, {
        scene: {
            location: start,
            title: locationName(game.world, start),
            npcsPresent: presentAt(after, game.world, start),
            stage: 0,
            act: nextAct,
            artCue: null,
        },
    });
    const chapter = openChapter(after, game);
    const scenes = chapter.length ? chapter : [scene];
    events.push(...scenes);
    after = applyPreview(after, scenes, game.at);
    const arrivals = actJoinEvents(after, game, nextAct);
    if (arrivals.length > 0) {
        events.push(...arrivals);
        after = applyPreview(after, arrivals, game.at);
    }
    // A new act authors any of the campaign's leads the state does not hold yet.
    const authored = puzzleAuthorEvents(after, game);
    if (authored.length) {
        events.push(...authored);
        after = applyPreview(after, authored, game.at);
    }
    const arrival = chapter.length
        ? openingLines(after, game.world)
        : (actFor(game.world, nextAct)?.arrival ?? []).map(text => ({ tag: 'narrate', text }));
    const words = chapterWords(after, arrival);
    if (words.length) {
        events.push(...words);
        after = applyPreview(after, words, game.at);
    }
    after = withLeadEvents(events, after, game);
    const offered = offerEvent(after, game, 0);
    events.push(offered);
    return { events, after: applyPreview(after, [offered], game.at) };
}

/**
 * Ends the campaign at the player's request.
 */
export function forfeit(state, game, body = {}) {
    if (body.confirm !== 'forfeit') throw new PlayError(400, 'bad_confirm', 'Type forfeit to confirm.');
    requireActive(state);
    requireSeq(state, body);
    if (!FORFEIT_PHASES.has(state.phase)) throw new PlayError(409, 'wrong_phase', 'Wait for the turn to finish first.');
    const ending = evaluateEnding(state, game.world, { signatureId: game.signatureId ?? 'none', forfeit: true });
    // A conversation under way is closed first, so the record never holds an open talk.
    const events = [
        ...(state.mode === 'dialogue' && state.adventure?.talk ? [event('dialogue.ended', state.turn, { reason: 'left' })] : []),
        event('ending.triggered', state.turn, { ...ending, at: game.at ?? null }),
    ];
    return { events, after: applyPreview(state, events, game.at) };
}

/**
 * Resumes a campaign paused after repeated job failures.
 */
export function resume(state, game, body = {}) {
    requireActive(state);
    requireSeq(state, body);
    if (state.phase !== 'paused-error') throw new PlayError(409, 'not_paused', 'This campaign is not paused.');
    const events = [event('resumed', state.turn, {
        kind: state.pending?.kind ?? 'turn',
        attempt: (state.pending?.attempt ?? 1) + 1,
        to: state.pausedFrom ?? 'narrating',
    })];
    return { events, after: applyPreview(state, events, game.at) };
}

/**
 * Records a failed job attempt; the third failure pauses the campaign.
 */
export function jobFailed(state, game, kind, code = 'job_failed') {
    const events = [event('job.failed', state.turn, { kind, code })];
    if ((state.pending?.failures ?? 0) + 1 >= JOB_ATTEMPTS) {
        events.push(event('paused', state.turn, { from: state.phase }));
    }
    return { events, after: applyPreview(state, events, game.at) };
}

/**
 * Holds a turn the storyteller could not tell; Retry tells it again with the
 * same sealed roll.
 */
export function storytellerFailed(state, game, reason = 'model_error') {
    const events = [event('paused', state.turn, { from: state.phase, reason })];
    return { events, after: applyPreview(state, events, game.at) };
}

/**
 * Template epilogue text for an ended campaign.
 */
export function templateEpilogue(state, world, genreId) {
    const ending = state.ending ?? {};
    const name = state.sheet?.name ?? 'The hero';
    const epitaph = `${name}, turn ${ending.turn ?? state.turn}.`;
    const written = writtenEnding(state, world);
    if (written) return { text: written, source: 'script', epitaph };
    const authored = authoredEnding(state, world);
    if (authored) return { text: authored, source: 'template', epitaph };
    let flavour = '';
    try {
        flavour = genreFor(genreId).endingsFlavour?.[ending.class] ?? '';
    } catch {
        flavour = '';
    }
    const text = [flavour, ending.title ? `${ending.title}.` : '', ending.cause ? `${ending.cause}.` : '']
        .filter(Boolean).join(' ');
    return {
        text: text || `${name}'s story ends here.`,
        source: 'template',
        epitaph,
    };
}

/**
 * The epilogue job: narrates the final turn if needed, then the epilogue.
 */
export function epilogueJob(state, game) {
    if (state.status !== 'ending') throw new PlayError(409, 'wrong_phase', 'This campaign has not ended.');
    const events = [];
    if (state.current && state.current.turn === state.turn && state.current.choiceId) {
        events.push(event('turn.narrated', state.turn, {
            turn: state.turn,
            narration: templateNarration(state, game.world),
            source: 'template',
            writeForPlayer: Boolean(state.table?.writeForPlayer),
            personaMode: personaModeOf(state.table),
            nextTurn: state.turn,
            nextPhase: 'ending',
            journal: [],
        }));
        // The last turn of a written story is never left to a model, whatever the player did.
        const { written, said } = choiceWords(state, game);
        if (written) asWritten(events[0], said.length ? said : plainLines(events[0]));
    }
    if (!state.epilogue) {
        const after = applyPreview(state, events, game.at);
        events.push(event('epilogue.narrated', state.turn, templateEpilogue(after, game.world, game.genreId)));
    }
    return { events, after: applyPreview(state, events, game.at) };
}
