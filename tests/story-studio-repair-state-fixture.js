/** In-memory sidecar transport with the same replacement preconditions as the endpoint. */
export function storySidecarFixture() {
    const states = new Map();
    let version = 0;
    function state(chatId) {
        if (!states.has(chatId)) states.set(chatId, { version: 1, chatId, archive: [], librarian: {},
            characterChats: { version: 1, activeId: null, threads: [] }, revisions: { archive: 'a0', librarian: 'l0', characterChats: 'c0' } });
        return states.get(chatId);
    }
    function reply(status, data) {
        return { ok: status === 200, status, json: async () => structuredClone(data) };
    }
    function send(url, init) {
        const body = JSON.parse(init.body);
        const saved = state(body.chatId ?? body.fromChatId);
        if (url.endsWith('/save')) {
            for (const key of Object.keys(body.patch)) {
                if (body.expectedRevisions?.[key] !== saved.revisions[key]) return reply(409, {});
                saved[key] = structuredClone(body.patch[key]);
                saved.revisions[key] = String(++version);
            }
        }
        if (url.endsWith('/clone')) {
            const branch = { ...structuredClone(saved), chatId: body.toChatId };
            states.set(body.toChatId, branch);
            return reply(200, { ok: true, state: branch });
        }
        return reply(200, { ok: true, state: saved });
    }
    return { state, send };
}
