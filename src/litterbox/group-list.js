import fs from 'node:fs';
import path from 'node:path';
import sanitize from 'sanitize-filename';
import { readRoleplayEntityLocked } from '../generation/roleplay-source.js';
import { commitSingleGroupUpdateLocked } from '../roleplay-lifecycle.js';

export const groupFile = (directories, groupId) => path.join(directories.groups, sanitize(`${groupId}.json`));

/** The chat names a group lists, spelled the way its delete spells them. */
export function listedChats(group) {
    const chats = Array.isArray(group?.chats) ? group.chats : [];
    return [...new Set(chats.map(chat => path.parse(sanitize(`${chat}.jsonl`)).name))];
}

/** The group that lists this chat and where in the list it stands, or null. A group named by the page is asked first. */
export function groupOfChat(directories, chat, groupId = null) {
    let names;
    try { names = fs.readdirSync(directories.groups).filter(name => name.endsWith('.json')).sort(); } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
    const wanted = groupId === null ? null : path.basename(groupFile(directories, groupId));
    if (wanted && names.includes(wanted)) names = [wanted, ...names.filter(name => name !== wanted)];
    for (const name of names) {
        let group;
        try { group = JSON.parse(fs.readFileSync(path.join(directories.groups, name), 'utf8')); } catch { continue; }
        const position = Array.isArray(group?.chats) ? group.chats.findIndex(listed => String(listed) === chat) : -1;
        if (position >= 0) return { groupId: path.parse(name).name, position };
    }
    return wanted && names[0] === wanted ? { groupId: path.parse(wanted).name, position: null } : null;
}

/** Saves a change to a group's chat list. `change` gets a copy and returns null when there is nothing left to do. */
export function changeGroupLocked(lease, step, groupId, change) {
    const { instanceId, revision, rawHash, data } = readRoleplayEntityLocked(lease, 'group', groupId, { storage: true });
    const group = change(structuredClone(data));
    if (group) commitSingleGroupUpdateLocked(lease, { operationKey: step.operationKey, source: { instanceId, revision, rawHash }, group });
}
