import { assertMutableImagePath } from '../managed-image-files.js';
import fs from 'node:fs';
import path from 'node:path';
import { acceptJob, getJob, hasJob, selectJobs } from '../jobs/store.js';
import { assertRoleplaySourceLocked } from './roleplay-source.js';
import { assertConversationAssistantSourceLocked } from './conversation-assistant-source.js';
import { assertUntrackedRoleplayFiles, confirmRoleplayAccount, createRoleplayDirectory, readRoleplayFile,
    roleplayError, roleplayHash, roleplayStoreDirectory, withRoleplayAccount } from '../roleplay-store.js';
import { fsyncDirectorySync, tryWriteFileSync } from '../util.js';
import { reserveJobApprovalCapacityLocked } from './job-approvals.js';
import { MEDIA_RECEIPT_LIMIT as RECEIPT_LIMIT, mediaReceiptAbandoned, readMediaReceipt as readReceipt } from './media-receipts.js';
import { uiText } from '../../public/scripts/ui-text.js';
export { assertNativeMediaTargetIdle } from './media-receipts.js';

// Reserve enough for every allowed sprite replacement or 256-part speech result
// before accepting work, including file evidence and the final completion list.
const STORE_LIMIT = 16 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const fail = (message, code = 'MEDIA_RECOVERY_REQUIRED') => roleplayError(code, message);
const stamp = media => ({ accountId: media.accountId, dataEpoch: media.dataEpoch });

function assertMediaSourceLocked(lease, source, kind) {
    if (kind === 'assistant-tool' && source.kind === 'conversation-assistant') return assertConversationAssistantSourceLocked(lease, source);
    return assertRoleplaySourceLocked(lease, source);
}

function receiptPath(base, account, operationKey) {
    return path.join(roleplayStoreDirectory(base), 'media', `${roleplayHash([account.accountId, operationKey])}.json`);
}

function saveReceipt(filename, value, baseline) {
    const content = JSON.stringify(value);
    if (Buffer.byteLength(content) > RECEIPT_LIMIT) throw fail('The saved media record storage is full.', 'MEDIA_STORE_FULL');
    const validate = () => {
        const current = readRoleplayFile(filename, RECEIPT_LIMIT, { allowMissingParent: true });
        if (roleplayHash(current ? { rawHash: current.rawHash, physical: current.physical } : null)
            !== roleplayHash(baseline ? { rawHash: baseline.rawHash, physical: baseline.physical } : null)) {
            throw fail('The saved media record changed before it could be saved.');
        }
    };
    validate();
    try {
        tryWriteFileSync(filename, content, { encoding: 'utf8', mode: 0o600 }, baseline ? {
            replaceFileOnly: true, expectedFileIdentity: { dev: BigInt(baseline.physical.dev), ino: BigInt(baseline.physical.ino) },
            validateBeforeReplace: validate,
        } : { expectedFileAbsent: true, durable: true, preserveOnCreateError: true });
        const written = readRoleplayFile(filename, RECEIPT_LIMIT, { flush: true });
        if (!written || written.bytes.toString('utf8') !== content) throw fail('The media record could not be saved and checked.');
        return written;
    } catch (cause) {
        throw Object.assign(fail('Check the saved media record before continuing.', 'MEDIA_RECEIPT_UNCERTAIN'), { cause });
    }
}

function reserveReceipt(base, account, filename, targetHash, releaseStoppedTarget) {
    const directory = path.dirname(filename);
    createRoleplayDirectory(directory, roleplayStoreDirectory(base));
    let used = RECEIPT_LIMIT;
    for (const name of fs.readdirSync(directory)) {
        if (!/^[a-f0-9]{64}\.json$/.test(name) || name === path.basename(filename)) continue;
        let { file, value } = readReceipt(path.join(directory, name));
        if (!file) throw fail('A saved media record went missing while the request was being accepted.');
        const abandoned = mediaReceiptAbandoned(base.directories, value);
        if (value.targetHash === targetHash && value.state !== 'closed' && !abandoned) {
            // Work that can no longer run or write is closed so it stops claiming the target.
            const result = releaseStoppedTarget?.(value) ?? null;
            if (!result) throw fail(uiText('This media item already has work in progress.'), 'MEDIA_TARGET_BUSY');
            value = { ...value, state: 'closed', result };
            file = saveReceipt(path.join(directory, name), value, file);
        }
        // A record from another data epoch belongs to retired data, and an accepted record
        // whose job has left the job log cannot be run or written again: every receipt writer
        // and retry needs the saved job. Keep both records and their proofs intact, but do
        // not reserve room that no future write can use.
        const settled = value.state === 'accepted'
            && (value.account.accountId !== account.accountId || value.account.dataEpoch !== account.dataEpoch
                || !hasJob(base.directories, value.jobId));
        used += value.state === 'closed' || settled || abandoned ? file.bytes.length : RECEIPT_LIMIT;
        if (used > STORE_LIMIT) throw fail(uiText('Media record storage is full. Earlier records were kept.'), 'MEDIA_STORE_FULL');
    }
}

/** A refused request saved no job, so its record must not keep claiming the target. */
function discardRefusedReceipt(base, filename, submissionKey) {
    try {
        if (selectJobs(base.directories, job => job.owner === base.owner && job.submissionKey === submissionKey).length) return;
        fs.unlinkSync(filename);
        fsyncDirectorySync(path.dirname(filename));
    } catch (error) {
        console.warn('[Media] Could not remove the record of a refused request:', error.message);
    }
}

/** Private admission for media work. Ownership survives job history and imported account settings. */
export function admitNativeMediaJob(base, account, { operationKey, source, kind, request, target, approvalReservation = null,
    releaseStoppedTarget = null }) {
    if (typeof operationKey !== 'string' || !operationKey || operationKey.length > 200
        || !/^[a-z][a-z-]{0,31}$/.test(kind) || !source || !request || !target
        || Buffer.byteLength(JSON.stringify(request)) > 2 * 1024 * 1024) {
        throw fail('The media request is incomplete or too large.', 'MEDIA_INVALID');
    }
    const intent = { media: { ...stamp(account), operationKey }, source, kind, request, target };
    const intentHash = roleplayHash(intent);
    const targetHash = roleplayHash([account.accountId, account.dataEpoch, target]);
    if (approvalReservation && (typeof approvalReservation.key !== 'string' || !approvalReservation.key
        || approvalReservation.key.length > 256 || !Number.isSafeInteger(approvalReservation.bytes))) {
        throw fail('The accepted media approval reservation is invalid.', 'MEDIA_INVALID');
    }
    return withRoleplayAccount(base, account, lease => {
        confirmRoleplayAccount(lease);
        const filename = receiptPath(base, account, operationKey);
        let { file, value } = readReceipt(filename);
        if (value && value.intentHash !== intentHash) throw fail('This media key already names different work.', 'MEDIA_INTENT_CONFLICT');
        if (value && value.state !== 'preparing') return { jobId: value.jobId, state: value.state, created: false, result: value.result ?? null };
        assertMediaSourceLocked(lease, source, kind);
        if (value && roleplayHash(value.approvalReservation ?? null) !== roleplayHash(approvalReservation)) {
            throw fail('The saved approval differs from the media request.', 'MEDIA_INTENT_CONFLICT');
        }
        // An abandoned record holds no claim, so a retry has to reserve again like a new request.
        if (approvalReservation && (!value || mediaReceiptAbandoned(base.directories, value))) {
            reserveJobApprovalCapacityLocked(lease, approvalReservation);
        }
        reserveReceipt(base, account, filename, targetHash, releaseStoppedTarget);
        if (!value) {
            value = { version: 1, account: stamp(account), intentHash, targetHash, jobId: null, state: 'preparing', effects: {},
                ...(approvalReservation ? { approvalReservation } : {}) };
            file = saveReceipt(filename, value, null);
        }
        const submissionKey = `media:${account.accountId}:${operationKey}`;
        let accepted;
        try {
            accepted = acceptJob(base.directories, { owner: base.owner, type: `media.${kind}`,
                submissionKey, intent, target, paused: true });
        } catch (error) {
            discardRefusedReceipt(base, filename, submissionKey);
            throw error;
        }
        const { job, created } = accepted;
        value.jobId = job.id;
        value.state = 'accepted';
        saveReceipt(filename, value, file);
        return { jobId: job.id, state: value.state, created, result: null };
    });
}

/** Synchronous receipt/file changes share the account lock; providers never run inside this callback. */
export function withNativeMediaReceipt(context, operation, { checkSource = true } = {}) {
    const base = { owner: context.owner, directories: context.directories };
    const intent = context.job.intent;
    if (!intent?.media || !intent.source) throw fail('The media request is missing.');
    return withRoleplayAccount(base, stamp(intent.media), lease => {
        const filename = receiptPath(base, intent.media, intent.media.operationKey);
        let { file, value } = readReceipt(filename);
        if (!value || value.intentHash !== roleplayHash(intent) || value.jobId !== context.job.id
            || roleplayHash(value.account) !== roleplayHash(stamp(intent.media))) throw fail('This job does not belong to that media record.');
        const savedJob = getJob(context.directories, context.job.id);
        if (!savedJob || roleplayHash(savedJob.intent) !== value.intentHash) throw fail('The media job changed after it was accepted.');
        if (checkSource && value.state !== 'closed') assertMediaSourceLocked(lease, intent.source, intent.kind);
        const save = () => { file = saveReceipt(filename, value, file); };
        return operation({ lease, value, save, base, account: stamp(intent.media) });
    });
}

/** Prove a child's completed result and exact file effects after its replayable job has been pruned. */
export function readNativeMediaJobProof(base, account, { operationKey, jobId, intentHash }) {
    if (typeof operationKey !== 'string' || !operationKey || typeof jobId !== 'string' || !jobId || !HASH.test(intentHash)) {
        throw fail('The media result ownership is incomplete.');
    }
    return withRoleplayAccount(base, account, () => {
        const { value } = readReceipt(receiptPath(base, account, operationKey));
        if (!value || value.jobId !== jobId || value.intentHash !== intentHash
            || roleplayHash(value.account) !== roleplayHash(stamp(account))) {
            throw fail('This media job does not own the saved result.');
        }
        if (value.state !== 'closed') return null;
        if (Object.values(value.effects).some(effect => effect.state !== 'done')) {
            throw fail('The saved media result has an unsettled file effect.');
        }
        return { result: structuredClone(value.result), effects: structuredClone(value.effects) };
    });
}

/** A parent can prove a child's completed result after the replayable job has been pruned. */
export function readNativeMediaJobResult(base, account, identity) {
    const proof = readNativeMediaJobProof(base, account, identity);
    return proof === null ? null : proof.result;
}

/**
 * The owner's own readback of one accepted operation, named by the same
 * operation key the browser submitted. The receipt is account-scoped and
 * outlives the replayable job, so a reopened page learns a finished result
 * without submitting or replaying anything. A missing receipt is not an
 * error: the operation may never have been accepted.
 */
export function readNativeMediaJobResultForOwner(base, { operationKey, allowUnsettled = false } = {}) {
    if (typeof operationKey !== 'string' || !operationKey || operationKey.length > 256) {
        throw fail('The media result ownership is incomplete.', 'MEDIA_INVALID');
    }
    return withRoleplayAccount(base, null, (lease, account) => {
        const { value } = readReceipt(receiptPath(base, account, operationKey));
        if (!value || roleplayHash(value.account) !== roleplayHash(stamp(account))) return null;
        if (!allowUnsettled && value.state === 'accepted' && Object.values(value.effects).some(effect => effect.state !== 'done')) {
            throw fail('The saved media result has an unsettled file effect.');
        }
        return { state: value.state, jobId: value.jobId ?? null,
            result: value.state === 'closed' ? structuredClone(value.result) : null };
    });
}

/**
 * Publication state for a readback that must not fail just because an effect is
 * still uncertain. `none` means no normal chat write has started.
 */
export function readNativeMediaJobPublicationForOwner(base, { operationKey } = {}) {
    if (typeof operationKey !== 'string' || !operationKey || operationKey.length > 256) return null;
    return withRoleplayAccount(base, null, (lease, account) => {
        const { value } = readReceipt(receiptPath(base, account, operationKey));
        if (!value || roleplayHash(value.account) !== roleplayHash(stamp(account))) return null;
        const effects = Object.values(value.effects ?? {});
        return { state: value.state, jobId: value.jobId ?? null,
            publication: effects.some(effect => effect.state === 'done') ? 'done'
                : effects.some(effect => effect.state === 'writing') ? 'writing' : 'none' };
    });
}

export function finishNativeMediaJob(context, result, { checkSource = true, checkLocked } = {}) {
    if (Buffer.byteLength(JSON.stringify(result)) > 128 * 1024) throw fail('The media result record is too large.', 'MEDIA_INVALID');
    roleplayHash(result);
    return withNativeMediaReceipt(context, ({ lease, value, save }) => {
        checkLocked?.(lease, value);
        if (value.state === 'closed') {
            if (roleplayHash(value.result) !== roleplayHash(result)) throw fail('This media job already recorded a different result.');
            return { result: value.result };
        }
        if (Object.values(value.effects).some(effect => effect.state !== 'done')) throw fail('A media file operation has not settled.');
        value.result = result;
        value.state = 'closed';
        save();
        return { result };
    }, { checkSource });
}

function destination(base, relative) {
    if (typeof relative !== 'string' || !relative || relative.includes('\\') || relative.includes('\0')
        || relative.split('/').some(part => !part || part === '.' || part === '..')) throw fail('The media destination is invalid.', 'MEDIA_INVALID');
    const filename = path.resolve(base.directories.root, relative);
    if (!filename.startsWith(path.resolve(base.directories.root) + path.sep)) throw fail('The media destination is outside this account.');
    return filename;
}

export function mediaFileEvidence(file) { return file ? { rawHash: file.rawHash, physical: file.physical } : null; }

export function mediaDirectoryEvidence(filename) {
    const stat = fs.lstatSync(filename, { bigint: true, throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail('A media directory is not a physical account directory.', 'MEDIA_SOURCE_CHANGED');
    return { dev: String(stat.dev), ino: String(stat.ino), birthtimeNs: String(stat.birthtimeNs) };
}

export function ensureNativeMediaDirectory(context, { relative, before }) {
    return withNativeMediaReceipt(context, ({ value, save, base }) => {
        const filename = destination(base, relative);
        const key = roleplayHash(['directory', relative]);
        let effect = value.effects[key];
        let current = mediaDirectoryEvidence(filename);
        if (effect?.state === 'done') {
            if (roleplayHash(effect.after) !== roleplayHash(current)) throw fail('The media directory was replaced.', 'MEDIA_SOURCE_CHANGED');
            return current;
        }
        if (effect && current) {
            if (!effect.before || roleplayHash(current) !== roleplayHash(effect.before)) throw fail('The unfinished media directory creation needs recovery.');
            effect.after = current;
            effect.state = 'done';
            save();
            return current;
        }
        if (effect?.before && !current) throw fail('The media folder is missing.', 'MEDIA_SOURCE_CHANGED');
        if (!effect) {
            if (roleplayHash(current) !== roleplayHash(before)) throw fail('The media directory changed before work began.', 'MEDIA_SOURCE_CHANGED');
            effect = { relative, before, state: 'creating' };
            value.effects[key] = effect;
            save();
        }
        createRoleplayDirectory(filename, base.directories.root);
        current = mediaDirectoryEvidence(filename);
        effect.after = current;
        effect.state = 'done';
        save();
        return current;
    });
}

/** Record intent before atomic publication; a saved file proves recovery without another provider call. */
export function publishNativeMediaFile(context, { relative, before, bytes, checkLocked }) {
    const outputHash = roleplayHash(Buffer.from(bytes).toString('base64'));
    return withNativeMediaReceipt(context, ({ lease, value, save, base }) => {
        const filename = destination(base, relative);
        assertUntrackedRoleplayFiles(lease, [filename]);
        const key = roleplayHash(['write', relative]);
        let effect = value.effects[key];
        if (effect && (effect.relative !== relative || effect.outputHash !== outputHash || roleplayHash(effect.before) !== roleplayHash(before))) {
            throw fail('The media file operation differs from its saved intent.');
        }
        let current = readRoleplayFile(filename, 25 * 1024 * 1024, { allowMissingParent: true });
        if (effect?.state === 'done') {
            if (roleplayHash(mediaFileEvidence(current)) !== roleplayHash(effect.after)) throw fail('The completed media file changed.', 'MEDIA_SOURCE_CHANGED');
            return effect.after;
        }
        checkLocked?.(lease, value);
        if (!effect) {
            if (roleplayHash(mediaFileEvidence(current)) !== roleplayHash(before)) throw fail('The media destination changed before publication.', 'MEDIA_SOURCE_CHANGED');
            effect = { relative, before, outputHash, state: 'writing' };
            value.effects[key] = effect;
            save();
        }
        const matchesOutput = current && roleplayHash(current.bytes.toString('base64')) === outputHash;
        if (!matchesOutput) {
            if (roleplayHash(mediaFileEvidence(current)) !== roleplayHash(before)) throw fail('The unfinished media publication needs recovery.');
            createRoleplayDirectory(path.dirname(filename), base.directories.root);
            const validate = () => {
                const fresh = readRoleplayFile(filename, 25 * 1024 * 1024);
                if (roleplayHash(mediaFileEvidence(fresh)) !== roleplayHash(before)) throw fail('The media file changed before replacement.', 'MEDIA_SOURCE_CHANGED');
            };
            assertMutableImagePath(base.directories, filename);
            tryWriteFileSync(filename, Buffer.from(bytes), { mode: 0o600 }, before ? {
                replaceFileOnly: true, expectedFileIdentity: { dev: BigInt(before.physical.dev), ino: BigInt(before.physical.ino) },
                validateBeforeReplace: validate,
            } : { expectedFileAbsent: true, durable: true, preserveOnCreateError: true });
            current = readRoleplayFile(filename, 25 * 1024 * 1024, { flush: true });
        }
        if (!current || roleplayHash(current.bytes.toString('base64')) !== outputHash) throw fail('The saved media file could not be checked.');
        effect.after = mediaFileEvidence(current);
        effect.state = 'done';
        save();
        return effect.after;
    });
}

/** Remove an old format only after its replacement is durable, recording the removal before it happens. */
export function removeReplacedMediaFile(context, { relative, before, replacement }) {
    return withNativeMediaReceipt(context, ({ lease, value, save, base }) => {
        const written = value.effects[roleplayHash(['write', replacement])];
        if (written?.state !== 'done') throw fail('The replacement must be saved before the old sprite can be removed.');
        const replacementFile = readRoleplayFile(destination(base, replacement), 25 * 1024 * 1024);
        if (roleplayHash(mediaFileEvidence(replacementFile)) !== roleplayHash(written.after)) throw fail('The saved replacement changed.');
        const filename = destination(base, relative);
        assertUntrackedRoleplayFiles(lease, [filename]);
        const key = roleplayHash(['remove', relative]);
        let effect = value.effects[key];
        const current = readRoleplayFile(filename, 25 * 1024 * 1024, { allowMissingParent: true });
        if (!effect) {
            if (!before || roleplayHash(mediaFileEvidence(current)) !== roleplayHash(before)) throw fail('The old sprite changed before removal.', 'MEDIA_SOURCE_CHANGED');
            value.effects[key] = effect = { relative, before, replacement, state: 'removing' };
            save();
        }
        if (effect.relative !== relative || effect.replacement !== replacement || roleplayHash(effect.before) !== roleplayHash(before)) throw fail('The saved removal does not match its file.');
        if (current) {
            if (effect.state === 'done' || roleplayHash(mediaFileEvidence(current)) !== roleplayHash(before)) throw fail('The old sprite was replaced by unrelated work.', 'MEDIA_SOURCE_CHANGED');
            fs.unlinkSync(filename);
            fsyncDirectorySync(path.dirname(filename));
        }
        effect.state = 'done';
        save();
    });
}
