// Model narration for the turn, opening and epilogue jobs. The turn machine
// has already sealed every ruling and built template events; this module only
// swaps the template prose for the Game Master's narration. Rulings, effects,
// phases and the next choice set pass through untouched (INV-13).

import { clone } from './rules/canonical.js';
import { applyPreview } from './rules/preview.js';
import { battleSummaryLine } from './rules/battle-flow.js';
import { turnRuling } from './rules/turn-machine.js';
import battleNarrationModule from './modules/battle-narration.js';
import epilogueModule from './modules/epilogue.js';
import narrationModule from './modules/narration.js';
import openingModule from './modules/opening.js';
import scenePlanModule from './modules/scene-plan.js';
import { readBattleBlock } from './prompts/battle-block.js';
import { battleContext, epilogueContext, openingContext, turnContext } from './prompts/context.js';
import { battleTemplate } from './templates/battle-narration.js';
import { clampVoiceSheet, PLAIN_VOICE, VOICE_SCHEMA } from './prompts/voice.js';
import { createStepContext, runBkModelStep } from './run-step.js';

export const ORCHESTRATION_MODES = Object.freeze(['auto', 'swift', 'careful']);

/** Swift: one narration call. Careful: a scene plan, then the narration. */
export const PROFILES = Object.freeze({
    swift: Object.freeze({ id: 'swift', plan: false }),
    careful: Object.freeze({ id: 'careful', plan: true }),
});

export function resolveProfile(setting) {
    return setting === 'careful' ? PROFILES.careful : PROFILES.swift;
}

const SOURCE_NAMES = Object.freeze({ model: 'model', repair: 'repaired', fallback: 'template' });

/** The Voice Sheet frozen at Begin; a plain voice for campaigns that never chose a GM. */
export function gmVoiceFor(campaign, packs = null) {
    const frozen = campaign?.frozen?.gm;
    const gmId = frozen?.id;
    if (frozen?.voiceSheet?.schema === VOICE_SCHEMA) {
        return { id: gmId, displayName: frozen.displayName ?? null, voiceSheet: clampVoiceSheet(frozen.voiceSheet) };
    }
    const pack = typeof packs === 'function' ? packs(gmId, campaign) : null;
    return pack?.voiceSheet ? { id: gmId, voiceSheet: pack.voiceSheet } : { id: gmId ?? 'house-gm', voiceSheet: PLAIN_VOICE };
}

function narratable(state, data) {
    const current = state.current;
    if (!current || current.battle || !current.choiceId) return false;
    return current.turn === data.turn;
}

function report(artifact) {
    return { errors: artifact.errors ?? [], advisories: artifact.advisories ?? [] };
}

async function narrateTurn(jobContext, options, state, data) {
    const { loaded, gm, binding, generate, profile } = options;
    const ruling = turnRuling(state);
    const ctx = turnContext({ ...loaded, state, gm }, ruling, { text: data.narration });
    const namespace = `bk:${loaded.campaign.id}:turn-${data.turn}`;
    if (profile.plan) {
        const plan = await runBkModelStep(jobContext, { module: scenePlanModule, ctx, binding, namespace, generate });
        ctx.plan = plan.value;
    }
    const artifact = await runBkModelStep(jobContext, { module: narrationModule, ctx, binding, namespace, generate });
    const diff = narrationModule.toDiff(artifact.value, ctx);
    return { ...data, narration: diff.narration, lines: diff.lines, source: SOURCE_NAMES[artifact.source], verify: report(artifact) };
}

function battleRoundOf(state) {
    const battle = state.battle;
    if (!battle?.lastReport) return null;
    return { report: battle.lastReport, previous: battle.previousReport ?? null, actors: Object.values(battle.actors ?? {}), name: battle.name ?? '' };
}

/** One model call per round: the saved block in, narration out; the template when the checks fail. */
async function narrateBattleRound(jobContext, options, state, close, step) {
    const { loaded, gm, binding, generate } = options;
    const block = readBattleBlock(close.report);
    if (!block) return null;
    const pcName = state.sheet?.name ?? loaded.persona?.name ?? '';
    const template = battleTemplate(close.report, { pcName, battleName: close.name });
    const round = { report: close.report, block, actors: close.actors, previous: close.previous, battleName: close.name };
    const ctx = battleContext({ ...loaded, state, gm }, round, template);
    const namespace = `bk:${loaded.campaign.id}:battle-${state.turn}-${step}`;
    const artifact = await runBkModelStep(jobContext, { module: battleNarrationModule, ctx, binding, namespace, generate });
    const diff = battleNarrationModule.toDiff(artifact.value, ctx);
    return { narration: diff.narration, lines: diff.lines, source: SOURCE_NAMES[artifact.source], verify: report(artifact) };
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
    const ctx = epilogueContext({ ...loaded, state, gm }, { text: data.text, epitaph: data.epitaph });
    const namespace = `bk:${loaded.campaign.id}:epilogue`;
    const artifact = await runBkModelStep(jobContext, { module: epilogueModule, ctx, binding, namespace, generate });
    const diff = epilogueModule.toDiff(artifact.value, ctx);
    return { ...data, text: diff.narration, lines: diff.lines, epitaph: diff.epitaph || data.epitaph, source: SOURCE_NAMES[artifact.source], verify: report(artifact) };
}

async function narrateOpening(jobContext, options, state, data) {
    const { loaded, gm, binding, generate } = options;
    const ctx = openingContext({ ...loaded, state, gm }, { text: data.narration });
    const namespace = `bk:${loaded.campaign.id}:opening`;
    const artifact = await runBkModelStep(jobContext, { module: openingModule, ctx, binding, namespace, generate });
    const diff = openingModule.toDiff(artifact.value, ctx);
    return { ...data, narration: diff.narration, lines: diff.lines, source: SOURCE_NAMES[artifact.source], verify: report(artifact) };
}

/**
 * Replaces template narration in a job's events with model narration.
 * Without a binding every step takes its fallback, which keeps the template prose.
 * @param {{loaded: {campaign: object, world: object, state: object, persona?: object},
 *   events: object[], gm?: object, binding?: object|null, generate?: Function|null,
 *   orchestration?: string, jobContext?: object, at?: string}} options
 * @returns {Promise<{events: object[], usage: object}>}
 */
export async function narrateJobEvents(options) {
    const { loaded, events, at = null } = options;
    const jobContext = options.jobContext ?? createStepContext();
    const settings = {
        loaded,
        gm: options.gm ?? gmVoiceFor(loaded.campaign),
        binding: options.binding ?? null,
        generate: options.generate ?? null,
        profile: resolveProfile(options.orchestration),
    };
    if (!settings.binding || typeof settings.generate !== 'function') return { events, usage: jobContext.usage };
    let state = loaded.state;
    const out = [];
    for (const item of events) {
        let next = item;
        if (item.type === 'turn.narrated' && narratable(state, item.data)) {
            next = { ...item, data: await narrateTurn(jobContext, settings, state, clone(item.data)) };
        } else if (item.type === 'turn.narrated' && state.current?.battleClose && state.current.turn === item.data.turn) {
            next = { ...item, data: await narrateBattleClose(jobContext, settings, state, clone(item.data)) };
        } else if (item.type === 'battle.narrated') {
            next = { ...item, data: await narrateBattle(jobContext, settings, state, clone(item.data)) };
        } else if (item.type === 'epilogue.narrated') {
            next = { ...item, data: await narrateEpilogue(jobContext, settings, state, clone(item.data)) };
        } else if (item.type === 'opening.narrated') {
            next = { ...item, data: await narrateOpening(jobContext, settings, state, clone(item.data)) };
        }
        out.push(next);
        state = applyPreview(state, [next], at);
    }
    return { events: out, usage: jobContext.usage };
}
