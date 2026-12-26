import { gmName } from '../shared/gm-face.js';

export async function runFreeAction(ctx, freeActionText) {
    const view = ctx.getView();
    if (view.state.phase !== 'awaiting-choice' || ctx.isSubmitting()) return false;
    if (view.state.choices?.finale && view.state.mode !== 'battle') {
        ctx.announce('Choose one of the finale choices to end the story.');
        return false;
    }
    const cleaned = String(freeActionText ?? '').trim();
    if (!cleaned) return false;
    const composer = ctx.getComposer();
    const said = composer ? composer.takeSpeech() : { ok: true, spoken: null };
    if (!said.ok) {
        ctx.announce(said.reason);
        ctx.focusSayInput();
        return false;
    }
    ctx.beginSubmit();
    const sentSeq = view.state.seq;
    const body = { seq: sentSeq, freeAction: cleaned };
    if (said.spoken) body.say = said.spoken;
    const changed = ctx.stanceChanges();
    if (changed) body.stances = changed;
    const result = await ctx.submitIntent(view.id, body);
    ctx.endSubmit();
    if (!result) {
        ctx.clearProgressAndRender();
        return false;
    }
    const pointed = result.dialogue?.pointed;
    if (pointed) {
        // Nothing was said or done: the words stay in the box beside what to press.
        ctx.clearProgressAndRender();
        ctx.point(pointed);
        ctx.announce(pointed.text);
        return false;
    }
    composer?.sent();
    const latest = ctx.getView();
    const settled = latest.state.seq > sentSeq && latest.state.phase === 'awaiting-choice';
    const callout = result.callout || result.ruling?.callout || null;
    if (settled) {
        ctx.setLiveProgress(null);
    } else if (callout) {
        ctx.setLiveProgress({ phase: 'calling', label: `${gmName(ctx.gm)} spots a tall tale...` });
    }
    ctx.renderChoices();
    if (result.battle?.report) {
        const endText = result.battle.result
            ? `The battle is over: ${result.battle.result.replace(/-/g, ' ')}.`
            : 'Round resolved.';
        ctx.announce(callout ? `${gmName(ctx.gm)} calls out the attempt. ${endText}` : endText);
        return true;
    }
    if (result.ruling || callout) {
        const turnNum = result.ruling?.turn ?? (Number(latest.state.turn) || 0) + 1;
        const freeChoice = result.ruling?.freeAction || { text: cleaned, origin: 'free-action' };
        const rulingData = {
            ...(result.ruling || {}),
            n: turnNum,
            chosen: result.ruling?.chosen || freeChoice.id || 'free-action',
            freeAction: freeChoice,
            callout,
            spoken: said.spoken,
            choiceSets: [],
        };
        ctx.handleFreeActionRuling(turnNum, rulingData, freeChoice);
    }
    return true;
}
