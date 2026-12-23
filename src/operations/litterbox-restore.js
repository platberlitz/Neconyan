import { setImmediate as pause } from 'node:timers/promises';
import { invalidateCharacterListCache } from '../endpoints/characters.js';
import { roleplayNativeHost } from '../endpoints/chats.js';
import { setJobResume } from '../jobs/store.js';
import { LITTERBOX_KIND_HOOKS } from '../litterbox/kinds.js';
import { checkRestoreLocked, closeRestoreLocked, restoreStepLocked } from '../litterbox/restore.js';
import { settleRoleplayPendingLocked } from '../roleplay-lifecycle.js';
import { withRoleplayAccount } from '../roleplay-store.js';
import { registerOperation } from './jobs.js';
import { withOperation } from './store.js';

const host = Object.freeze({ host: roleplayNativeHost });

function captureRestore(base, account, { id, options = {} } = {}) {
    return withRoleplayAccount(base, account, lease => {
        settleRoleplayPendingLocked(lease, roleplayNativeHost);
        const { manifest } = checkRestoreLocked(lease, id, options, LITTERBOX_KIND_HOOKS, host);
        return { id, options, label: manifest.label, account };
    });
}

/**
 * Restores an item with many chats, one store transaction at a time. The item itself remembers which steps are done, so
 * a job that is stopped and runs again goes on where it was and repeats nothing.
 */
export async function runRestore(context, plan) {
    const base = { owner: context.owner, directories: context.directories };
    const locked = operation => withRoleplayAccount(base, plan.account, operation);
    let answer = withOperation(context, ({ value }) => value.effects.restored?.answer ?? null);
    if (!answer) setJobResume(context.directories, context.job.id, 'litterbox-restore');
    try {
        while (!answer) {
            context.signal.throwIfAborted();
            const step = locked(lease => {
                settleRoleplayPendingLocked(lease, roleplayNativeHost);
                return restoreStepLocked(lease, plan.id, plan.options, LITTERBOX_KIND_HOOKS, host);
            });
            answer = step.answer;
            await context.progress({ stage: `Restoring ${plan.label}`, completed: step.completed, total: step.total });
            await pause();
        }
    } finally {
        invalidateCharacterListCache(context.owner);
    }
    // The answer is saved before the item can go, so a stop in between never loses what the page has to be told.
    withOperation(context, ({ value, save }) => { value.effects.restored = { state: 'done', answer }; save(); });
    locked(lease => closeRestoreLocked(lease, plan.id));
    return answer;
}

registerOperation('litterbox-restore', { label: 'Restore from the Litterbox', resultInRecord: true, capture: captureRestore, run: runRestore,
    target: plan => ({ kind: 'litterbox', id: plan.id }), canRecover: () => true });
