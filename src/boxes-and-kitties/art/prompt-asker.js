import picturePromptModule from '../modules/picture-prompt.js';
import { contextBudgetFor } from '../prompts/compiler.js';
import { runBkModelStep } from '../run-step.js';
import { newId } from '../store/paths.js';

// Asks the Picture prompts model for one picture's words: the player's own
// choice under Specialist roles with its backups, or else the story model.

const MAX_TURNS_GIVEN_WAY = 2;
const REASONS = Object.freeze({
    no_connection: 'no text model is connected',
    timed_out: 'it took too long',
    context_too_small: 'the details do not fit its context',
});
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });

export function createPromptAsker({ resolveNarrator, directStepContext, stepFailure, runner, isSingleSlot, isFenced, campaignJobKey }) {
    const live = new Map();

    /** On a connection that takes one request at a time, the player's turn goes first. */
    async function letTurnsFinish(root, signal) {
        const until = Date.now() + runner.getStallTimeoutMs();
        while (!signal?.aborted && Date.now() < until) {
            const jobs = runner.liveForRoot(root);
            if (!jobs.length) return;
            await Promise.race([Promise.allSettled(jobs.map(job => job._settled ?? wait(500))), wait(1000)]);
            await wait(20);
        }
    }

    async function askOnce(root, id, brief, narrator, controller) {
        const key = id ? campaignJobKey(root, id) : null;
        const unregister = key ? runner.registerAbortable(key, controller) : () => {};
        const limits = narrator.limits ?? null;
        try {
            const context = await directStepContext(root, narrator, {
                signal: controller.signal,
                checkFence: () => Boolean(id && isFenced(root, id)),
            });
            const step = await runBkModelStep(context, {
                module: picturePromptModule,
                ctx: { brief, limits, budget: contextBudgetFor(limits) },
                binding: narrator.binding ?? null,
                generate: narrator.generate ?? null,
                namespace: `bk-picture-prompt:${id || 'library'}:${newId()}`,
                // Backups come before a second try: this step never costs more than one request per model.
                allowRetry: false,
            });
            return { step, usage: context.usage };
        } finally {
            unregister();
        }
    }

    async function ask(root, id, brief, { signal = null } = {}) {
        const { narrator, reason, detail } = await resolveNarrator(root, 'picturePrompts');
        if (!narrator) {
            // Offline play was chosen on purpose, so there is nothing to report.
            return { standard: reason === 'offline_mode' ? '' : (detail || REASONS[reason] || 'no text model is connected') };
        }
        for (let turn = 0; turn < MAX_TURNS_GIVEN_WAY; turn += 1) {
            if (isSingleSlot(root)) await letTurnsFinish(root, signal);
            const controller = new AbortController();
            const stop = () => controller.abort(signal.reason);
            if (signal?.aborted) stop();
            signal?.addEventListener('abort', stop, { once: true });
            const mine = { controller, gaveWay: false };
            if (!live.has(root)) live.set(root, new Set());
            live.get(root).add(mine);
            try {
                const { step, usage } = await askOnce(root, id, brief, narrator, controller);
                if (mine.gaveWay) continue;
                if (step.source === 'fallback' || !step.value) {
                    const failure = stepFailure(step);
                    return { standard: failure.detail || REASONS[failure.reason] || String(failure.reason || 'no usable answer').replace(/_/g, ' ') };
                }
                return {
                    value: step.value,
                    model: step.route?.label || step.model || 'Storyteller',
                    usage: { requests: usage.requests, tokensIn: usage.tokensIn, tokensOut: usage.tokensOut },
                };
            } catch (error) {
                if (!mine.gaveWay || signal?.aborted) throw error;
            } finally {
                signal?.removeEventListener('abort', stop);
                live.get(root)?.delete(mine);
                if (!live.get(root)?.size) live.delete(root);
            }
        }
        return { standard: 'your turns came first on a connection that takes one request at a time' };
    }

    /** Called when a turn is accepted. */
    function beforeTurn(root) {
        const mine = live.get(root);
        if (!mine?.size || !isSingleSlot(root)) return;
        for (const entry of mine) {
            entry.gaveWay = true;
            entry.controller.abort('turn_first');
        }
    }

    return Object.freeze({ ask, beforeTurn });
}
