import { getRequestHeaders, adoptServerSettingsWrite, saveSettings } from '../../script.js';
import { getCurrentUserHandle } from '../user.js';
import { extension_settings } from '../extensions.js';
import { createCreatorDraft, normalizeCreatorDraft, validateCreatorDraft } from './model.js';
import { applyCreatorGlobalSettings, creatorGlobalSettings } from './settings.js';
import { compactCreatorDraft, unpackCreatorDraft } from './draft-pack.js';
import { readJsonResponse, responseErrorMessage } from '../json-response.js';
import { translate } from './captions.js';
import { formatLocaleSlots } from '../localization-format.js';
import { uiText } from '../ui-text.js';

const openDraft = value => validateCreatorDraft(normalizeCreatorDraft(unpackCreatorDraft(value)));

/** Browsers cap keepalive bodies at 64 KiB in flight, shared with every other keepalive request on the page. */
export const CREATOR_KEEPALIVE_LIMIT = 60000;
const fitsKeepalive = text => text.length <= CREATOR_KEEPALIVE_LIMIT && new TextEncoder().encode(text).length <= CREATOR_KEEPALIVE_LIMIT;
// LAN HTTP has getRandomValues even when randomUUID requires a secure context.
const saveId = () => crypto.randomUUID?.() ?? [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
const unconfirmedIds = value => (Array.isArray(value) ? value.filter(id => typeof id === 'string').slice(-8) : []);

/** Each workspace owns its account, source and request queue, independently of the active chat. */
export class CreatorSession {
    constructor() {
        this.owner = getCurrentUserHandle();
        this.draft = null;
        this.revision = null;
        this.pending = null;
        this.queue = Promise.resolve();
        this.settingsRevision = 0;
        this.savedSettingsRevision = 0;
        this.unsavedSince = null;
        this.unconfirmed = [];
    }

    assertOwner() {
        if (this.owner !== getCurrentUserHandle()) throw new Error(uiText('The account changed. Reopen Catelier before continuing.'));
    }

    applyGlobalSettings() {
        this.assertOwner();
        // A pending library save must keep its exact frozen document for recovery.
        if (!this.draft || this.pending) return;
        applyCreatorGlobalSettings(this.draft, extension_settings.neconyan_creator);
    }

    updateGlobalSettings(draft, { shareCreator = !draft.source?.avatar } = {}) {
        this.assertOwner();
        extension_settings.neconyan_creator = creatorGlobalSettings(draft, { previous: extension_settings.neconyan_creator, shareCreator });
        this.settingsRevision++;
    }

    migrateGlobalSettings() {
        this.assertOwner();
        // Seed once from the first existing draft opened, never from a library import.
        // A card Catelier itself saved to the library (it has a journal) still counts as the author's own draft.
        const own = !this.draft?.source?.avatar || Boolean(this.draft?.journal);
        if (!this.pending && !extension_settings.neconyan_creator && own) this.updateGlobalSettings(this.draft);
        this.applyGlobalSettings();
    }

    async saveGlobalSettings() {
        this.assertOwner();
        const revision = this.settingsRevision;
        if (revision === this.savedSettingsRevision) return;
        if (!await saveSettings(0, { returnResult: true })) throw new Error(uiText('Catelier settings could not be saved to your account. Keep this page open and try again.'));
        this.assertOwner();
        this.savedSettingsRevision = revision;
    }

    async request(path, body = {}, { keepalive = false } = {}) {
        this.assertOwner();
        const text = JSON.stringify(body);
        const response = await fetch(`/api/creator/${path}`, {
            method: 'POST', cache: 'no-store',
            headers: { ...getRequestHeaders(), 'X-Neconyan-Account': this.owner },
            body: text,
            // A keepalive request outlives a closing page. A larger body still goes out at once and
            // finishes while the page lives; if the page dies first, the server keeps its previous copy.
            ...(keepalive && fitsKeepalive(text) ? { keepalive: true } : {}),
        });
        this.assertOwner();
        // Proxies and body-size limits can answer with HTML; Safari reports a bare
        // JSON parse failure as 'The string did not match the expected pattern.'
        const { data: result, readable } = await readJsonResponse(response);
        if (!response.ok) throw Object.assign(new Error(responseErrorMessage(response, result, translate('Catelier could not finish this request.'))), { status: response.status, code: result?.code ?? (response.status === 413 ? 'PAYLOAD_TOO_LARGE' : undefined) });
        if (!readable || !result || typeof result !== 'object') throw Object.assign(new Error(uiText('Catelier could not read the server’s answer. Your local draft is still available. Try again.')), { status: response.status, code: 'CREATOR_UNREADABLE' });
        if (result.owner !== this.owner) throw new Error(uiText('The account changed. Reopen Catelier.'));
        return result;
    }

    /** Drafts travel compactly; repeated lorebook copies are stored once. */
    async requestDraft(path, body) {
        const result = await this.request(path, { ...body, packed: true });
        return { ...result, draft: openDraft(result.draft) };
    }

    get recoveryKey() { return `neconyan.creator.recovery:${encodeURIComponent(this.owner)}`; }

    remember(stored = this.draft ? compactCreatorDraft(this.draft) : this.draft) {
        this.assertOwner();
        // A browser quota failure must not prevent the account-scoped server save.
        try {
            localStorage.setItem(this.recoveryKey, JSON.stringify({ draft: stored, revision: this.revision, pending: this.pending, ...(this.unconfirmed.length ? { unconfirmed: this.unconfirmed } : {}) }));
            this.localRecoveryError = false;
        } catch {
            this.localRecoveryError = true;
        }
        return stored;
    }

    /** The local recovery copy exactly as stored, readable or not, so a damaged copy can be saved before it is discarded. */
    recoveryText(previous = false) {
        this.assertOwner();
        try {
            return localStorage.getItem(`${this.recoveryKey}${previous ? ':previous' : ''}`);
        } catch {
            return null;
        }
    }

    recovery(previous = false) {
        const text = this.recoveryText(previous);
        if (!text) return null;
        // One damaged local copy must not block Catelier; it is reported and can be discarded.
        try {
            const value = JSON.parse(text);
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The local recovery copy is not a draft.');
            return value.draft ? { ...value, draft: openDraft(value.draft) } : value;
        } catch (error) {
            return { damaged: true, previous, message: error instanceof Error ? error.message : String(error) };
        }
    }

    discardRecovery(previous = false) {
        this.assertOwner();
        try { localStorage.removeItem(`${this.recoveryKey}${previous ? ':previous' : ''}`); } catch { /* Storage is unavailable; nothing remains to discard. */ }
    }

    async open(id) {
        await this.queue;
        await this.saveGlobalSettings();
        const openingDraft = this.draft;
        const openingRevision = this.revision;
        const stored = this.draft ? null : this.recovery();
        const recovery = this.draft ? { draft: this.draft, revision: this.revision, pending: this.pending, ...(this.unconfirmed.length ? { unconfirmed: this.unconfirmed } : {}) } : stored?.damaged ? null : stored;
        const result = await this.requestDraft('get', { id });
        let savedRecovery = result;
        if (recovery?.draft && recovery.draft.id !== id) {
            try { savedRecovery = await this.requestDraft('get', { id: recovery.draft.id }); } catch (error) { if (error.status !== 404) throw error; savedRecovery = null; }
        }
        const content = draft => JSON.stringify(draft ? { ...draft, view: undefined } : null);
        if (this.draft !== openingDraft || this.revision !== openingRevision) throw new Error(uiText('Your local draft changed while opening another version. Save it or export a backup, then try again.'));
        if (recovery?.draft && content(recovery.draft) !== content(savedRecovery?.draft)) {
            // Keep the previous local version separately before replacing the only
            // recovery slot, including when opening another account draft.
            try {
                const previous = this.recovery(true);
                if (previous && JSON.stringify(previous) !== JSON.stringify(recovery)) throw new Error(uiText('A previous local version is already retained.'));
                localStorage.setItem(`${this.recoveryKey}:previous`, JSON.stringify({ ...recovery, draft: compactCreatorDraft(recovery.draft) }));
            } catch { throw new Error(uiText('Export your local draft and recover or clear the previous local version before opening another version; recovery storage could not retain both.')); }
        }
        this.draft = result.draft;
        this.revision = result.revision;
        this.pending = result.publication ?? null;
        this.unconfirmed = [];
        this.migrateGlobalSettings();
        await this.saveGlobalSettings();
        this.remember();
    }

    async create(avatar = null) {
        await this.queue;
        if (this.draft) await this.save();
        if (avatar) {
            const { drafts } = await this.request('list');
            const existing = drafts.filter(item => item.avatar === avatar).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
            if (existing) { await this.open(existing.id); return; }
        }
        if (avatar && !await saveSettings(0, { returnResult: true })) throw new Error(uiText('Save your current settings before opening this character.'));
        const source = avatar ? await this.request('character', { avatar }) : {};
        const draft = createCreatorDraft({ id: crypto.randomUUID(), ...source });
        const embedded = draft.card.data.character_book;
        if (Array.isArray(embedded?.entries)) {
            const { convertCharacterBook } = await import('../world-info.js');
            const data = convertCharacterBook(embedded);
            draft.books.push({ id: crypto.randomUUID(), name: embedded.name || 'Portable lorebook', mode: 'embedded', data, original: structuredClone(data), revision: null });
        }
        const linkedName = draft.card.data.extensions?.world;
        if (linkedName) {
            try {
                const linked = await this.request('book', { name: linkedName });
                draft.books.push({ id: crypto.randomUUID(), ...linked, mode: 'linked', original: structuredClone(linked.data) });
            } catch (error) {
                if (error.status !== 404) throw error;
                draft.missingBooks = [linkedName];
            }
        }
        for (const name of draft.additionalBooks) {
            if (draft.books.some(book => book.name === name && book.mode !== 'embedded')) continue;
            try {
                const linked = await this.request('book', { name });
                draft.books.push({ id: crypto.randomUUID(), ...linked, mode: 'linked', original: structuredClone(linked.data) });
            } catch (error) {
                if (error.status !== 404) throw error;
                (draft.missingBooks ??= []).push(name);
            }
        }
        this.draft = draft;
        this.revision = null;
        this.pending = null;
        this.unconfirmed = [];
        this.applyGlobalSettings();
        this.remember();
        await this.save();
    }

    restore(value) {
        this.assertOwner();
        this.draft = openDraft(structuredClone(value.draft));
        this.revision = value.revision;
        this.pending = value.pending;
        this.unconfirmed = unconfirmedIds(value.unconfirmed);
        this.migrateGlobalSettings();
    }

    /** keepalive lets the request outlive a closing page when the draft is small enough. */
    save({ keepalive = false } = {}) {
        this.assertOwner();
        this.applyGlobalSettings();
        const id = this.draft.id;
        // Every save starts the autosave wait afresh, including saves made outside the autosave timer.
        this.unsavedSince = null;
        // A save can reach the account after its page closed. Its id stays with the local copy until
        // the account answers, so recovering that copy builds on the saved one without a false conflict.
        const sent = saveId();
        this.unconfirmed = unconfirmedIds([...this.unconfirmed, sent]);
        // The stored copy is also the frozen snapshot this queued save sends.
        const draft = this.remember();
        const action = async () => {
            if (this.draft?.id !== id) throw new Error(uiText('The draft changed before it could be saved.'));
            await this.saveGlobalSettings();
            const result = await this.request('save', { draft, expectedRevision: this.revision, saveId: sent, unconfirmed: this.unconfirmed }, { keepalive });
            this.revision = result.revision;
            // Saves run one at a time, so an answer also settles every earlier one.
            this.unconfirmed = this.unconfirmed.slice(this.unconfirmed.indexOf(sent) + 1);
            this.remember();
            return result;
        };
        const task = this.queue.then(action);
        this.queue = task.catch(() => {});
        return task;
    }

    async publish(copy = false) {
        if (this.publishing) throw new Error(uiText('A save is already in progress.'));
        this.publishing = true;
        try {
            return await this.publishFrozen(copy);
        } finally { this.publishing = false; }
    }

    async clearPendingPublication() {
        this.pending = null;
        this.migrateGlobalSettings();
        this.remember();
        await this.saveGlobalSettings();
    }

    async recoverPublication() {
        if (!this.pending || this.publishing) throw new Error(uiText('Wait for the current save before recovering it.'));
        await this.queue;
        const result = await this.requestDraft('recover', { id: this.draft.id, operationId: this.pending.operationId, expectedRevision: this.revision });
        this.draft = result.draft;
        this.revision = result.revision;
        await this.refreshPublishedResources(result.draft.journal);
        await this.clearPendingPublication();
    }

    async refreshPublishedResources(result) {
        if (!result) return;
        try {
            const { world_info, invalidateWorldInfoCache, updateWorldInfoList } = await import('../world-info.js');
            this.assertOwner();
            if (result.binding?.state === 'done') {
                const filename = result.avatar.replace(/\.[^.]+$/, '');
                const entries = world_info.charLore ??= [];
                const index = entries.findIndex(item => item.name === filename);
                if (!result.binding.books.length) {
                    if (index >= 0) entries.splice(index, 1);
                } else if (index >= 0) entries[index].extraBooks = [...result.binding.books];
                else entries.push({ name: filename, extraBooks: [...result.binding.books] });
                if (result.binding.settingsWrite) adoptServerSettingsWrite({ account: this.owner, ...result.binding.settingsWrite });
            }
            const books = (result.books ?? []).filter(book => book.state === 'done');
            for (const book of books) invalidateWorldInfoCache(book.name);
            if (books.length && await updateWorldInfoList() === false) throw new Error(uiText('The lorebook list could not be refreshed.'));
        } catch {
            result.refreshWarning = 'Saved resources retained. Reload the page to refresh the lorebook list.';
        }
        this.assertOwner();
    }

    async publishFrozen(copy) {
        if (this.pending && this.revision !== this.pending.expectedRevision) {
            const journal = this.draft.journal;
            if (journal?.operationId === this.pending.operationId && this.draft.source.avatar === journal.avatar && this.draft.source.revision === journal.revision) {
                // Adoption already succeeded before an acknowledgement was lost.
                // Acknowledge that identity without replacing any subsequent edits.
                await this.refreshPublishedResources(journal);
                await this.request('acknowledge', { id: this.draft.id, operationId: journal.operationId });
                await this.clearPendingPublication();
                return journal;
            }
            throw new Error(uiText('This draft contains edits made after the library save started. Use Recover for comparison to keep those edits.'));
        }
        if (!this.pending) {
            if (!await saveSettings(0, { returnResult: true })) throw new Error(uiText('Save your current settings before saving this character to your library.'));
            await this.save();
            this.pending = { id: this.draft.id, expectedRevision: this.revision, operationId: crypto.randomUUID(), copy };
            this.remember();
        }
        const adoptingRevision = this.revision;
        let result;
        try {
            result = await this.request('publish', this.pending);
            this.pending.operationId = result.operationId;
            this.remember();
            await this.refreshPublishedResources(result);
        } catch (error) {
            // Only a definitive missing receipt proves that no resource was committed.
            try {
                const receipt = await this.request('receipt', this.pending);
                this.pending.operationId = receipt.operationId;
                this.remember();
                await this.refreshPublishedResources(receipt);
            } catch (receiptError) {
                if (receiptError.status === 404) await this.clearPendingPublication();
            }
            throw error;
        }
        // Read every committed resource before changing the local baseline. A later
        // library edit must never acquire a fresh revision beside our older text.
        const source = await this.request('character', { avatar: result.avatar });
        if (source.revision !== result.revision) throw new Error(uiText('The save completed, but the character changed again. Your draft and save receipt are retained. Reopen the library character to compare it.'));
        const next = structuredClone(this.draft);
        for (const book of next.books) {
            if (!book.detached && (book.mode === 'copy' || book.mode === 'linked')) {
                const committed = result.books.find(item => item.id ? item.id === book.id : item.name === book.name);
                const current = await this.request('book', { name: committed?.name ?? book.name });
                if (!committed || current.revision !== committed.revision) throw new Error(formatLocaleSlots(translate('The save completed, but ${0} changed again. Your draft and save receipt are retained.'), book.name));
                book.mode = 'linked';
                book.name = current.name;
                book.revision = current.revision;
                book.original = structuredClone(current.data);
            }
        }
        // Keep the operation until the source and draft acknowledge the committed identity.
        next.source = { avatar: source.avatar, revision: source.revision, original: structuredClone(source.card), extraBooks: source.extraBooks };
        next.card = structuredClone(source.card);
        next.additionalBooks = structuredClone(source.extraBooks ?? []);
        next.journal = result;
        next.history = [];
        next.future = [];
        // Conditional server adoption happens before replacing local work. A remote
        // edit during readback remains recoverable and cannot acquire our receipt.
        const adopted = await this.request('save', { draft: compactCreatorDraft(next), expectedRevision: adoptingRevision });
        this.draft = next;
        this.revision = adopted.revision;
        this.remember();
        await this.request('acknowledge', { id: next.id, operationId: result.operationId });
        await this.clearPendingPublication();
        return result;
    }
}
