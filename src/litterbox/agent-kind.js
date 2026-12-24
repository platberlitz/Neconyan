import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { agentCollectionDirectory, agentRecordRevision, readAgentCollection, readAgentRecordLocked, writeAgentRecordLocked } from '../in-chat-agent-storage.js';
import { roleplayError, roleplayLease } from '../roleplay-store.js';
import { moveToLitterboxLocked } from './disposal.js';
import { accountSettings, ownValue } from './entity-files.js';
import { purgeItemLocked } from './purge.js';
import { payloadIntact, payloadPath, readAllItems, saveRestorePlanLocked } from './store.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

// The server calls a starter kit a group.
const KINDS = Object.freeze({ agent: 'agent', group: 'agent-group' });
const collectionOf = item => item.manifest.kind === KINDS.agent ? 'agent' : 'group';
const recordFileOf = item => item.manifest.files.find(file => file.role === 'record');
const keptRecord = item => JSON.parse(fs.readFileSync(payloadPath(item, recordFileOf(item).path), 'utf8'));

/** The chat types an Agent is switched on for. The page removes them from the settings after the delete. */
function chatTypesOf(directories, id) {
    const scopes = accountSettings(directories).extension_settings?.inChatAgents?.globalSettings?.enabledAgentIdsByChatType;
    if (!scopes || typeof scopes !== 'object') return [];
    return Object.keys(scopes).filter(scope => {
        const ids = ownValue(scopes, scope);
        return Array.isArray(ids) && ids.includes(id);
    });
}

/** The other records from the same template at the time of the delete, here or already in the Litterbox: none of them is a newer copy. */
function siblingsOf(directories, collection, id, templateId) {
    if (!templateId) return [];
    const folder = agentCollectionDirectory(directories, collection);
    // Deleting many Agents comes through here for each one, so only files that name the template are decoded.
    const live = fs.readdirSync(folder).filter(name => name.endsWith('.json')).flatMap(name => {
        try {
            const text = fs.readFileSync(path.join(folder, name), 'utf8');
            return text.includes(JSON.stringify(templateId)) && JSON.parse(text).sourceTemplateId === templateId ? [name.slice(0, -'.json'.length)] : [];
        } catch {
            return [];
        }
    });
    const kept = readAllItems(directories).items
        .filter(({ manifest }) => manifest.kind === KINDS[collection] && manifest.origin.templateId === templateId)
        .map(({ manifest }) => manifest.origin.id);
    return [...new Set([...live, ...kept])].filter(other => other !== id);
}

/** @returns {object|null} the receipt, or null when there is no such record and so nothing to keep */
export function moveAgentRecordLocked(lease, collection, id, { batch, kinds, remove }) {
    const current = readAgentRecordLocked(lease, collection, id);
    if (!current) return null;
    const { directories } = roleplayLease(lease).scope;
    const chatTypes = collection === 'agent' ? chatTypesOf(directories, id) : [];
    const templateId = current.record.sourceTemplateId || '';
    const origin = { id, ...(templateId ? { templateId, siblings: siblingsOf(directories, collection, id, templateId) } : {}) };
    return moveToLitterboxLocked(lease, {
        directories, kind: KINDS[collection], label: current.record.name?.trim() || id, origin, batch, kinds, remove,
        files: [{ filename: path.join(agentCollectionDirectory(directories, collection), `${id}.json`), role: 'record' }],
        linked: chatTypes.length ? { chatTypes } : {},
    });
}

/**
 * A deleted record saved again, as when a delete of several Agents is undone, needs no copy here any more.
 * One that came back changed keeps its copy.
 */
export function forgetReturnedAgentLocked(lease, collection, record, { kinds }) {
    const { directories } = roleplayLease(lease).scope;
    for (const item of readAllItems(directories).items) {
        const { kind, origin, state } = item.manifest;
        if (kind !== KINDS[collection] || origin.id !== record.id || state !== 'committed') continue;
        if (!payloadIntact(item, recordFileOf(item)) || agentRecordRevision(keptRecord(item)) !== agentRecordRevision(record)) continue;
        purgeItemLocked(lease, item.id, kinds, {});
    }
}

/** @returns {{record: object|null}|null} null when the place is free; no record when what is there cannot be read */
function liveRecord(lease, collection, id) {
    try {
        return readAgentRecordLocked(lease, collection, id);
    } catch (error) {
        if (error?.code !== 'AGENT_STORAGE_CHANGED') throw error;
        return { record: null };
    }
}

const equals = (live, record) => Boolean(live?.record) && agentRecordRevision(live.record) === agentRecordRevision(record);

function restoredRecord(item) {
    const record = keptRecord(item);
    const { recordId, name } = item.manifest.restore;
    if (recordId === record.id) return record;
    // Two copies of one Agent switched on would both run.
    return { ...record, id: recordId, name, ...(record.enabled ? { enabled: false } : {}) };
}

function copyName(records, name) {
    const base = name.replace(/ \(restored(?: \d+)?\)$/, '');
    const taken = new Set(records.map(record => record.name));
    for (let count = 1; ; count++) {
        const candidate = `${base} (restored${count === 1 ? '' : ` ${count}`})`;
        if (!taken.has(candidate)) return candidate;
    }
}

function planRestoreLocked(lease, item) {
    const file = recordFileOf(item);
    if (!payloadIntact(item, file)) {
        throw roleplayError('LITTERBOX_PAYLOAD_DAMAGED', formatLocaleSlots(uiText('The kept copy of ${0} is damaged, so it cannot be restored.'), item.manifest.label), 409);
    }
    const collection = collectionOf(item);
    const record = keptRecord(item);
    const live = liveRecord(lease, collection, record.id);
    const { records } = readAgentCollection(agentCollectionDirectory(item.directories, collection), collection);
    const plan = { recordId: record.id, name: item.manifest.label, renamedFrom: null, report: [], steps: [{ role: 'record', files: [file.path] }] };
    if (equals(live, record)) {
        plan.report.push({ code: 'already-in-library' });
        return plan;
    }
    if (live) {
        plan.recordId = crypto.randomUUID();
        plan.name = copyName(records, item.manifest.label);
        plan.renamedFrom = item.manifest.label;
        plan.report.push({ code: 'agent-copy' });
    } else if (record.sourceTemplateId && records.some(other => other.sourceTemplateId === record.sourceTemplateId
        && !item.manifest.origin.siblings?.includes(other.id))) {
        plan.report.push({ code: 'template-copy' });
    }
    return plan;
}

function runRestoreStepLocked(lease, item) {
    const collection = collectionOf(item);
    const { restore } = item.manifest;
    const live = liveRecord(lease, collection, restore.recordId);
    if (equals(live, restoredRecord(item))) return undefined;
    if (live) {
        // Taken since the plan was made: come back beside it rather than write over it.
        const { records } = readAgentCollection(agentCollectionDirectory(item.directories, collection), collection);
        Object.assign(restore, { recordId: crypto.randomUUID(), name: copyName(records, item.manifest.label), renamedFrom: item.manifest.label });
        if (!restore.report.some(entry => entry.code === 'agent-copy')) restore.report.push({ code: 'agent-copy' });
        saveRestorePlanLocked(lease, item);
    }
    try {
        writeAgentRecordLocked(lease, collection, restoredRecord(item), { expectedRevision: 'missing' });
    } catch (error) {
        if (error?.status !== 413) throw error;
        throw roleplayError('LITTERBOX_LIBRARY_FULL', collection === 'agent'
            ? uiText('Your Agents library is full. Delete or export some Agents, then restore.')
            : uiText('You have too many starter kits. Delete or export some, then restore.'), 413);
    }
    return undefined;
}

export const agentKind = Object.freeze({ planRestoreLocked, runRestoreStepLocked });
