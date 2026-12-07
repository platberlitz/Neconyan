import { captureSource, fetchStudioState, saveStudioState, sourceIsCurrent } from './state-contract.js';

/** One editor's read version and ordered saves. A conflict holds the local draft for review. */
export function createScopedSlice(name, { getContext, getHeaders, fetchImpl, isActive }) {
    let current = null;
    const valid = slot => Boolean(slot && slot === current && isActive() && sourceIsCurrent(slot.source, getContext()));
    function slot() {
        if (!valid(current)) current = { source: captureSource(getContext()), revision: null, reading: null, writes: Promise.resolve(), blocked: false };
        return current;
    }
    function guard(record) {
        if (!valid(record)) throw new Error('The open story changed. Reopen the panel to retry.');
    }
    async function options(record) {
        const headers = await getHeaders();
        guard(record);
        return { source: record.source, getContext, headers, fetchImpl };
    }
    function read(record) {
        guard(record);
        if (!record.reading) {
            record.reading = (async () => {
                const state = await fetchStudioState(await options(record));
                guard(record);
                record.revision = state.revisions[name];
                return state[name];
            })();
        }
        return record.reading;
    }
    function write(record, value) {
        const snapshot = structuredClone(value);
        const operation = record.writes.then(async () => {
            guard(record);
            if (!record.revision || record.blocked) throw new Error('Refresh the saved version before making another change.');
            try {
                const state = await saveStudioState({ [name]: snapshot }, {
                    ...await options(record), expectedRevisions: { [name]: record.revision },
                });
                guard(record);
                record.revision = state.revisions[name];
            } catch (error) {
                record.blocked = true;
                throw error;
            }
        });
        record.writes = operation.catch(() => {});
        return operation;
    }
    return { slot, valid, read, write, reset: () => { current = null; } };
}
