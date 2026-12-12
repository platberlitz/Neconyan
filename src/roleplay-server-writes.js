// What the server itself recently wrote to saved chats, so a page that has not read a write yet can carry it
// instead of being refused. Memory only: after a restart a refused page reports a conflict, as it always has.
const MAX_WRITES = 32;
const MAX_CHARACTERS = 8 * 1024 * 1024;
const chats = new Map();

const version = ({ revision, rawHash }) => ({ revision, rawHash });
const same = (a, b) => a.revision === b.revision && a.rawHash === b.rawHash;
const size = list => list.reduce((total, write) => total + write.text.length, 0);

export function rememberServerWrite(accountId, instanceId, before, after, change) {
    const key = `${accountId}:${instanceId}`;
    const known = chats.get(key) ?? [];
    // A page's own save in between starts the list again: nothing before it is missing from that page.
    const list = known.length && same(known.at(-1).to, before) ? known : [];
    chats.delete(key);
    const text = JSON.stringify(change);
    // A write too big to keep must not push out what is kept for other chats.
    if (text.length > MAX_CHARACTERS / 4) return;
    chats.set(key, [...list, { from: version(before), to: version(after), text }].slice(-MAX_WRITES));
    let total = [...chats.values()].reduce((sum, writes) => sum + size(writes), 0);
    for (const [oldest, writes] of chats) {
        if (total <= MAX_CHARACTERS) break;
        chats.delete(oldest);
        total -= size(writes);
    }
}

/** Every write from one exact version to another, oldest first, or null unless the server made all of them. */
export function serverWritesBetween(accountId, from, to) {
    const list = chats.get(`${accountId}:${to.instanceId}`) ?? [];
    const start = from.instanceId === to.instanceId ? list.findIndex(write => same(write.from, from)) : -1;
    if (start < 0 || !same(list.at(-1).to, to)) return null;
    return list.slice(start).map(write => JSON.parse(write.text));
}
