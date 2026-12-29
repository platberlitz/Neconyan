import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { acceptJob, getJob, releaseJob } from './store.js';
import { inspectRoleplayFileStat, readRoleplayFile, roleplayError, roleplayHash, roleplayLease, roleplayStoreDirectory,
    createRoleplayDirectory, withRoleplayAccount } from '../roleplay-store.js';
import { tryWriteFileSync } from '../util.js';

/** Permanent evidence for native workflows using the existing jobs runner. */
export function createOperationRecords({ namespace, label, errorCode, recordLimit, planLimit,
    storeLimit = 512 * 1024 * 1024, maximumRecordBytes = 64 * 1024 * 1024, canRelease = () => true,
    survivesReset = () => false, reconcile = () => false, reserves = value => ['preparing', 'accepted'].includes(value.state) }) {
    if (!/^[a-z][a-z-]*$/.test(namespace)) throw new Error('Invalid operation namespace.');
    const labError = (message, status = 409) => roleplayError(errorCode, message.replaceAll('Labs', label), status);
    const states = new Set(['preparing', 'accepted', 'completed', 'refused']);
    const evidence = file => file ? { rawHash: file.rawHash, physical: file.physical } : null;
    const directoryFor = base => path.join(roleplayStoreDirectory(base), namespace);
    const stamp = account => ({ accountId: account.accountId, dataEpoch: account.dataEpoch });
    const belongs = (value, account) => roleplayHash(value.account) === roleplayHash(stamp(account))
        || survivesReset(value.kind) && value.account.accountId === account.accountId;

    function filenameFor(base, account, key) {
        if (typeof key !== 'string' || !key || key.length > 200) throw labError('This Labs request needs a key.', 400);
        return path.join(directoryFor(base), `${roleplayHash([account.accountId, key])}.json`);
    }

    // Plans never change after admission; a byte-identical plan was already proven to match its canonical hash.
    const checkedPlans = new Map();
    const planChecked = value => {
        if (typeof value.planHash !== 'string') return false;
        const serialised = createHash('sha256').update(JSON.stringify(value.plan)).digest('hex');
        if (checkedPlans.get(value.planHash) === serialised) return true;
        if (value.planHash !== roleplayHash(value.plan)) return false;
        checkedPlans.set(value.planHash, serialised);
        if (checkedPlans.size > 64) checkedPlans.delete(checkedPlans.keys().next().value);
        return true;
    };
    function read(filename) {
        const file = readRoleplayFile(filename, maximumRecordBytes, { allowMissingParent: true });
        if (!file) return { file: null, value: null };
        let value;
        try { value = JSON.parse(file.bytes.toString('utf8')); } catch { throw labError('A saved Labs record could not be read.'); }
        if (file.bytes.length > recordLimit(value?.kind) || value?.version !== 1 || !states.has(value.state) || typeof value.key !== 'string'
        || !value.account || typeof value.requestHash !== 'string' || !value.plan
        || !planChecked(value) || !value.effects || Array.isArray(value.effects)
        || value.state !== 'preparing' && typeof value.jobId !== 'string'
        || value.state === 'completed' && value.resultHash !== roleplayHash(value.result)) throw labError('A saved Labs record is damaged and needs repair.');
        return { file, value };
    }

    // Listings only need a few fields, but each one re-read and re-verified every saved result, and a page load lists several times.
    const summaries = new Map();
    const statIdentity = stat => [stat.dev, stat.ino, stat.birthtimeNs, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    function summarize(filename) {
        const stat = inspectRoleplayFileStat(filename, maximumRecordBytes, { allowMissingParent: true });
        const identity = stat && statIdentity(stat);
        const cached = summaries.get(filename);
        if (cached && cached.identity === identity) return cached.entry;
        const { file, value } = read(filename);
        if (!file) {
            summaries.delete(filename);
            return { size: 0, value: null };
        }
        const fields = { ...value, plan: Object.freeze({ target: value.plan.target ? Object.freeze({ name: value.plan.target.name }) : undefined,
            operation: value.plan.operation }) };
        delete fields.result;
        const entry = Object.freeze({ size: file.bytes.length, value: Object.freeze(fields) });
        // A change after the identity check gives the file a new identity, so the next listing reads it again.
        if (identity) summaries.set(filename, { identity, entry });
        return entry;
    }

    const reserveScanner = base => {
        const context = {};
        return value => reserves(value, base, context);
    };

    function save(base, filename, value, before, { wasOpen = false } = {}) {
        const bytes = JSON.stringify(value);
        if (Buffer.byteLength(bytes) > recordLimit(value.kind)) throw labError('The saved Labs result is too large to store.', 413);
        // An open record already holds its full reservation, so rewriting it cannot increase the store total.
        if (!(before && wasOpen)) {
            const isReserved = reserveScanner(base);
            let reserved = isReserved(value) ? recordLimit(value.kind) : Buffer.byteLength(bytes);
            for (const name of fs.readdirSync(path.dirname(filename))) {
                const other = path.join(path.dirname(filename), name);
                if (other === filename || !/^[a-f0-9]{64}\.json$/.test(name)) continue;
                const item = summarize(other);
                if (!item.value) throw labError('A saved Labs record is missing.');
                reserved += isReserved(item.value) ? recordLimit(item.value.kind) : item.size;
            }
            if (reserved > storeLimit) throw labError('Labs storage is full. Existing records were kept.', 413);
        }
        const validate = () => {
            if (roleplayHash(evidence(readRoleplayFile(filename, maximumRecordBytes, { allowMissingParent: true })))
            !== roleplayHash(evidence(before))) throw labError('The Labs record changed before it could be saved.');
        };
        // A replacement is validated inside the write itself, immediately before the rename.
        if (!before) validate();
        tryWriteFileSync(filename, bytes, { encoding: 'utf8', mode: 0o600 }, before ? {
            replaceFileOnly: true, expectedFileIdentity: { dev: BigInt(before.physical.dev), ino: BigInt(before.physical.ino) },
            validateBeforeReplace: validate,
        } : { expectedFileAbsent: true, durable: true, preserveOnCreateError: true });
        const written = readRoleplayFile(filename, recordLimit(value.kind), { flush: true });
        if (!written || written.bytes.toString('utf8') !== bytes) throw labError('The Labs record could not be saved and needs repair.');
        return written;
    }

    function records(base) {
        const directory = directoryFor(base);
        readRoleplayFile(path.join(directory, '.path-check'), 1, { allowMissingParent: true });
        const filenames = fs.existsSync(directory) ? fs.readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/.test(name))
            .map(name => path.join(directory, name)) : [];
        const present = new Set(filenames);
        for (const filename of summaries.keys()) if (path.dirname(filename) === directory && !present.has(filename)) summaries.delete(filename);
        return filenames.map(filename => ({ filename, ...summarize(filename) }));
    }

    function reserve(base, target, account, kind = '', { excludeKey = null } = {}) {
        const excluded = excludeKey ? filenameFor(base, account, excludeKey) : null;
        const isReserved = reserveScanner(base);
        let used = recordLimit(kind);
        if (used > storeLimit) throw labError('Labs storage has no room for another result. Existing records were kept.', 413);
        for (const { filename, size, value } of records(base)) {
            if (filename === excluded) continue;
            if (!value) throw labError('A saved Labs record is missing.');
            const open = isReserved(value);
            used += open ? recordLimit(value.kind) : size;
            if (used > storeLimit) throw labError('Labs storage has no room for another result. Existing records were kept.', 413);
            if (['preparing', 'accepted'].includes(value.state) && value.applyTarget && Object.keys(value.effects).length && roleplayHash(value.account) === roleplayHash(stamp(account))
            && roleplayHash(value.applyTarget) === roleplayHash(target)) throw labError('That item has an unfinished reviewed Labs change.');
        }
    }

    function reserveLabLocked(lease, target, kind = '', options = {}) {
        const { scope } = roleplayLease(lease);
        reserve(scope, target, scope, kind, options);
    }

    /** Called by ordinary authoring writers under the same account lock. */
    function assertLabsTargetIdle(lease, target) {
        const { scope } = roleplayLease(lease);
        for (const { value } of records(scope)) {
            if (!value) throw labError('A saved Labs record is missing.');
            if (['preparing', 'accepted'].includes(value.state) && value.applyTarget && Object.keys(value.effects).length
            && roleplayHash(value.account) === roleplayHash(stamp(scope))
            && roleplayHash(value.applyTarget) === roleplayHash(target)) throw labError('This item has an unfinished reviewed Labs change.');
        }
    }

    /** Readback is independent of the disposable job log and its artefacts. */
    function readLabRecord(base, key) {
        return withRoleplayAccount(base, null, (lease, account) => {
            const filename = filenameFor(base, account, key);
            const { value, file } = read(filename);
            if (value && !belongs(value, account)) throw labError('This Labs request belongs to an earlier state of your account.');
            if (value) {
                const wasOpen = reserves(value, base);
                if (reconcile(value, lease)) save(base, filename, value, file, { wasOpen });
            }
            return value;
        });
    }

    /** A rejected key stays rejected even if an earlier, delayed submission reaches admission later. */
    function refuseLabSubmission(base, account, { key, kind, ...input }, message) {
        if (!/^[a-z][a-z.-]{0,63}$/.test(kind)) return false;
        return withRoleplayAccount(base, account, () => {
            const filename = filenameFor(base, account, key);
            const existing = read(filename).value;
            if (existing) return false;
            createRoleplayDirectory(directoryFor(base), roleplayStoreDirectory(base));
            const plan = {};
            save(base, filename, { version: 1, key, account: stamp(account), kind, label: 'Refused Labs submission',
                requestHash: roleplayHash({ kind, input }), plan, planHash: roleplayHash(plan), applyTarget: null,
                state: 'refused', jobId: '', effects: {}, error: message, createdAt: Date.now() }, null);
            return true;
        });
    }

    function listLabRecords(base, kind = '') {
        return withRoleplayAccount(base, null, (_lease, account) => records(base).flatMap(({ value }) => {
            if (!value || !belongs(value, account) || kind && value.kind !== kind) return [];
            return [{ key: value.key, kind: value.kind, state: value.state, jobId: value.jobId, createdAt: value.createdAt,
                label: value.label, book: value.plan.target?.name ?? null, operation: value.plan.operation ?? null,
                resultHash: value.resultHash ?? null, ...(value.lifecycle ? { lifecycle: value.lifecycle } : {}) }];
        }).sort((a, b) => b.createdAt - a.createdAt));
    }

    function withLabRecord(context, operation) {
        const base = { owner: context.owner, directories: context.directories };
        const identity = context.job.intent?.[namespace];
        if (!identity || !context.job.type.startsWith(`${namespace}.`)) throw labError('The Labs request is missing its identity.');
        const canTransition = survivesReset(context.job.type.slice(namespace.length + 1));
        return withRoleplayAccount(base, canTransition ? null : identity.account, (lease, currentAccount) => {
            const filename = filenameFor(base, identity.account, identity.key);
            let { file, value } = read(filename);
            if (!value || !belongs(value, currentAccount) || value.jobId !== context.job.id || value.planHash !== identity.planHash
            || roleplayHash(value.account) !== roleplayHash(identity.account)
            || value.kind !== context.job.type.slice(namespace.length + 1)) throw labError('This job does not belong to that Labs record.');
            let wasOpen = reserves(value, base);
            return operation({ lease, value, save: ({ roomHeld = false } = {}) => { file = save(base, filename, value, file, { wasOpen: wasOpen || roomHeld }); wasOpen = reserves(value, base); }, base, account: identity.account });
        });
    }

    /** Related proposal bookkeeping uses the caller's existing account lease. */
    function mutateLabRecordLocked(lease, key, operation) {
        const { scope } = roleplayLease(lease);
        const filename = filenameFor(scope, scope, key);
        const { file, value } = read(filename);
        if (!value || roleplayHash(value.account) !== roleplayHash(stamp(scope))) throw labError('The related Labs record is unavailable.');
        const wasOpen = reserves(value, scope);
        const result = operation(value);
        if (!result?.unchanged) save(scope, filename, value, file, { wasOpen });
        return result;
    }

    /** The complete plan is saved before a paused job can be accepted or released. */
    function admitLabJob(base, account, { key, kind, input, plan, label, applyTarget = null, validateLocked = () => {}, beforeAcceptLocked = () => {} }) {
        if (!/^[a-z][a-z.-]{0,63}$/.test(kind) || !plan || Buffer.byteLength(JSON.stringify(plan)) > planLimit(kind)) {
            throw labError('The Labs plan is invalid or too large.', 413);
        }
        const requestHash = roleplayHash({ kind, input });
        return withRoleplayAccount(base, account, lease => {
            const filename = filenameFor(base, account, key);
            let { file, value } = read(filename);
            if (value && (value.requestHash !== requestHash || roleplayHash(value.account) !== roleplayHash(account))) throw labError('This Labs key was already used for different work.');
            if (namespace === 'labs' && kind === 'distill' && value?.lifecycle?.retired) return {
                created: false, job: value.jobId ? getJob(base.directories, value.jobId) : null, record: value,
            };
            if (value && value.state !== 'preparing') return { created: false, job: value.jobId ? getJob(base.directories, value.jobId) : null, record: value };
            if (!value) {
                validateLocked(lease);
                reserve(base, applyTarget, account, kind);
                createRoleplayDirectory(directoryFor(base), roleplayStoreDirectory(base));
                value = { version: 1, key, account: stamp(account), kind, label, requestHash, plan, planHash: roleplayHash(plan),
                    applyTarget, state: 'preparing', jobId: null, effects: {}, createdAt: Date.now() };
                if (namespace === 'labs' && kind === 'distill') value.requestInput = input;
                file = save(base, filename, value, null);
            }
            beforeAcceptLocked(lease, value);
            let accepted;
            try {
                accepted = acceptJob(base.directories, { owner: base.owner, type: `${namespace}.${kind}`, submissionKey: `${namespace}:${account.accountId}:${key}`,
                    intent: { [namespace]: { key, account: stamp(account), planHash: value.planHash } },
                    target: applyTarget || { kind: namespace, id: roleplayHash([account.accountId, key]) }, paused: true, label: value.label });
            } catch (error) {
                // This named store refusal precedes its job log write. A lost write/acknowledgement is deliberately excluded.
                if (error.code === 'JOB_STORE_FULL') {
                    value.state = 'refused'; value.jobId = ''; value.error = error.message;
                    save(base, filename, value, file, { wasOpen: true });
                    error.notAccepted = true;
                }
                throw error;
            }
            value.jobId = accepted.job.id;
            value.state = 'accepted';
            save(base, filename, value, file, { wasOpen: true });
            return { ...accepted, record: value };
        });
    }

    function finalizeLabSubmission(context) {
        if (!context.job.type.startsWith(`${namespace}.`) || context.job.state !== 'waiting' || context.job.stage !== 'preparing') return;
        const identity = context.job.intent?.[namespace];
        if (!identity) throw labError('The paused Labs identity is missing.');
        const base = { owner: context.owner, directories: context.directories };
        const ready = withRoleplayAccount(base, identity.account, () => {
            const filename = filenameFor(base, identity.account, identity.key);
            const { file, value } = read(filename);
            if (!value || value.planHash !== identity.planHash || value.kind !== context.job.type.slice(namespace.length + 1)
            || value.jobId && value.jobId !== context.job.id) throw labError('A paused Labs record is damaged and needs repair.');
            if (value.state === 'preparing') { value.jobId = context.job.id; value.state = 'accepted'; save(base, filename, value, file, { wasOpen: true }); }
            return canRelease(context, value);
        });
        if (ready) releaseJob(context.directories, context.job.id);
    }

    function finishLabJob(context, result, options) {
        return withLabRecord(context, ({ value, save }) => {
            if (value.state === 'completed') return value.result;
            if (value.state !== 'accepted' || Object.values(value.effects).some(effect => effect.state !== 'done')) throw labError('A Labs change still needs repair before it can continue.');
            value.result = result;
            value.resultHash = roleplayHash(result);
            value.state = 'completed';
            if (namespace === 'labs' && value.kind === 'distill') delete value.partial;
            save(options);
            return result;
        });
    }

    /** Small synchronous transaction used by the Distiller's durable retry receipts. */
    function transaction(base, account, operation) {
        return withRoleplayAccount(base, account, lease => transactionLocked(lease, operation));
    }

    function transactionLocked(lease, operation) {
        const { scope: base } = roleplayLease(lease);
        const account = stamp(base);
        return operation(lease, {
            read: key => read(filenameFor(base, account, key)).value,
            write: value => {
                const filename = filenameFor(base, account, value.key);
                createRoleplayDirectory(directoryFor(base), roleplayStoreDirectory(base));
                const existing = read(filename);
                save(base, filename, value, existing.file, { wasOpen: Boolean(existing.value && reserves(existing.value, base)) });
            },
            all: (kind = '') => records(base).map(item => item.value).filter(value => value && belongs(value, account) && (!kind || value.kind === kind))
                .map(value => read(filenameFor(base, account, value.key)).value),
        });
    }

    return Object.freeze({ error: labError, assertTargetIdle: assertLabsTargetIdle, reserveLocked: reserveLabLocked,
        read: readLabRecord, refuse: refuseLabSubmission, list: listLabRecords, withRecord: withLabRecord,
        mutateLocked: mutateLabRecordLocked, admit: admitLabJob, finalize: finalizeLabSubmission, finish: finishLabJob,
        transaction, transactionLocked });
}
