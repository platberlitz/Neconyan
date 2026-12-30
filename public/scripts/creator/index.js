import { rendered, writingProgress } from './captions.js';
import { characters, getOneCharacter } from '../../script.js';
import { CreatorSession } from './session.js';
import { actionFeedback, element, button, textField } from './fields.js';
import { editCreatorDraft, setCreatorField, undoCreatorDraft, renderCreatorFacts, creatorProposal, acceptCreatorProposal, acceptCreatorGreeting, FACT_SECTIONS, STYLES, creatorTextEditKey, creatorUndoSkipped } from './model.js';
import { DOSSIER_FIELDS } from './dossier.js';
import { startCreatorConversion, reviseCreatorConversion, creatorStepMessages, mergeCreatorStep, mergeCreatorFieldRevision } from './conversion.js';
import { renderCreatorQuestionsOption, creatorQuestionMessages, mergeCreatorQuestions, generateCreatorProposal } from './questions.js';
import { applyCreatorPlanLore, applyCreatorPlanWeb, creatorPlanNeedsLookup, creatorLorePullStatus, creatorPlanWeb } from './lore-context.js';
import { prepareCreatorReferenceLore, renderCreatorReferenceLore } from './reference-lore.js';
import { renderCreatorWebSources } from './web-search.js';
import { compareCreatorChanges } from './conflicts.js';
import { restoreCreatorBackup } from './backup.js';
import { downloadCreatorFile, creatorRecoveryFileName, creatorDamagedRecoveryNotice, creatorDamagedRecoveryDownloadLabel } from './export.js';
import { creatorPublicationCard, adoptCreatorComparedCard } from './embedded-book.js';
import { keepCreatorPlace, rememberCreatorFocus, rememberCreatorViewport } from './viewport.js';
import { CreatorPendingWrites, creatorAutosaveDelay } from './autosave.js';
import { attachCreatorGenerator } from './field-generator.js';
import { renderCreatorFormat } from './format-picker.js';
import { CREATOR_FORMATS, creatorTargetsSignature } from './formats.js';
import { renderCreatorLiveReply } from './live-reply.js';
import { creatorProposalDiff } from './proposal-diff.js';
import { renderCreatorPurrks } from './purrks.js';
import { renderCreatorCast } from './cast.js';
import { creatorUsesServer, continueCreatorServerWriting, renderCreatorServerRequests } from './server-generation.js';
import { foldSearchText } from '../util/fuzzy-search.js';
import { getCharacterNickname } from '../character-names.js';
import { isSafeCreatorImageDataUrl } from './media-url.js';
import { localizeMessage, translate } from '../i18n.js';
import { formatInterfaceCount, formatLocaleSlots } from '../localization-format.js';
import { uiText } from '../ui-text.js';

const sections = [['dossier', 'Dossier'], ['notebooks', 'Notebook sources'], ['identity', 'Identity'], ['facts', 'Guided facts'], ['greetings', 'Greetings & examples'], ['interview', 'Interview'], ['prompts', 'Prompts'], ['lore', 'Lorebooks'], ['macros', 'Macros & pronouns'], ['regex', 'Pretty HTML'], ['game', 'Gamify'], ['portrait', 'Portrait'], ['helper', 'Writing partner'], ['agents', 'Post-process with agents'], ['instructions', 'Writing instructions'], ['metadata', 'Details'], ['preview', 'Preview & export']];
const labels = { name: 'Display name', nickname: 'Character name ({{char}})', description: 'Description', personality: 'Personality', scenario: 'Scenario', first_mes: 'First greeting', mes_example: 'Interviewer examples', creator_notes: 'Public creator notes', system_prompt: 'Main prompt', post_history_instructions: 'Post-history instructions', creator: 'Creator', character_version: 'Card version' };
const factSections = {
    identity: () => translate('identity', 'scoped.creator.fact_identity'),
    appearance: () => translate('appearance', 'scoped.creator.fact_appearance'),
    traits: () => translate('traits', 'scoped.creator.fact_traits'),
    goals: () => translate('goals', 'scoped.creator.fact_goals'),
    limits: () => translate('limits', 'scoped.creator.fact_limits'),
    relationships: () => translate('relationships', 'scoped.creator.fact_relationships'),
    history: () => translate('history', 'scoped.creator.fact_history'),
    voice: () => translate('voice', 'scoped.creator.fact_voice'),
    scenario: () => translate('scenario', 'scoped.creator.fact_scenario', { fallbackKey: 'scenario' }),
};
const factStatuses = {
    decided: () => translate('decided', 'scoped.creator.fact_status_decided'),
    tentative: () => translate('tentative', 'scoped.creator.fact_status_tentative'),
    open: () => translate('open', 'scoped.creator.fact_status_open'),
};
const bookChanges = {
    linked: () => translate('linked: ${0}', 'scoped.creator.book_linked'),
    embedded: () => translate('embedded: ${0}', 'scoped.creator.book_embedded'),
    copy: () => translate('copy: ${0}', 'scoped.creator.book_copy'),
    detach: () => translate('Detach: ${0}', 'scoped.creator.book_detach'),
};
const MACRO_TEXT_FIELDS = new Set(['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history_instructions']);
let app;
let pageCloseBound = false;

// iOS Safari fires pagehide rather than beforeunload, and switching apps on a phone only hides the page.
function bindPageClose() {
    if (pageCloseBound) return;
    pageCloseBound = true;
    window.addEventListener('pagehide', () => app?.writes.flush());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') app?.writes.flush(); });
}

export async function mountCreator(host, { avatar = null, draftId = null } = {}) {
    if (!host) return;
    bindPageClose();
    if (app?.host === host) app.session.assertOwner();
    else {
        app = new CreatorWorkspace(host);
        if (!avatar && !draftId) {
            try { await app.home(); } catch (error) { app = null; throw error; }
        } else app.shell();
    }
    if (avatar || draftId) {
        // Opening a draft from outside this page (a Scratchpad link) asks to go there; it is not a click to refuse. A save or the
        // landing page finishing is short, so wait for it: refused, the landing page would replace the draft a moment later.
        // A model request lasts as long as the reader lets it, so that one is still refused and explained.
        if (app.busy && app.requestController) return app.busyNotice();
        await app.activeAction;
        await app.run(async () => {
            if (app.session.pending || app.session.publishing) throw new Error(uiText('Finish the previous save before opening another character.'));
            app.writes.cancelSave();
            if (app.session.draft) await app.session.save();
            if (draftId) await app.session.open(draftId);
            else await app.session.create(avatar);
            app.render();
        });
    }
}

class CreatorWorkspace {
    constructor(host) {
        this.host = host;
        this.session = new CreatorSession();
        this.message = '';
        this.writes = new CreatorPendingWrites({ remember: () => this.session.remember(), unsaved: () => this.session.unsavedSince !== null, onError: error => this.status(error.message, true) });
        this.busy = false;
    }

    /** A click while another action runs is not queued, so say so instead of ignoring it. */
    busyNotice() {
        this.status('Catelier is still finishing the previous action. Try again when it is done.');
    }

    /** `near` is the action's feedback box (see actionFeedback), where its error is shown. */
    async run(action, { near = null } = {}) {
        if (this.busy) return this.busyNotice();
        this.busy = true;
        this.host.setAttribute('aria-busy', 'true');
        this.activeAction = (async () => {
            try { await action(); } catch (error) { this.status(error.message, true, false, near); } finally { this.busy = false; this.host.removeAttribute('aria-busy'); }
        })();
        return this.activeAction;
    }

    /** There is one status message. It sits at the top of the page unless `near` asks for it beside an action. */
    status(message, error = false, projected = false, near = null) {
        this.statusRevision = (this.statusRevision ?? 0) + 1;
        this.message = message;
        this.messageError = error;
        this.messageProjected = projected;
        let output = this.host.querySelector('.creator-status');
        // The box that held it was redrawn away, so it returns to the top.
        if (!output && this.statusReady) output = this.statusTop(element('div', 'creator-status'));
        if (output) {
            const holder = output.parentElement;
            const place = message && near?.isConnected && this.host.contains(near) ? near : null;
            if (place && holder !== place) place.append(output);
            else if (!place && holder !== this.host) this.statusTop(output);
            if (place) place.hidden = false;
            const text = element('span', '', message);
            output.replaceChildren(projected ? rendered(text) : text);
            if (message) {
                const actions = element('div', 'creator-actions');
                actions.append(button('Dismiss', () => this.status(''), false, 'creator-chip-btn'));
                output.append(actions);
            }
            output.dataset.error = String(error);
            output.hidden = !message;
            if (holder && holder !== this.host && holder !== output.parentElement && ![...holder.children].some(child => !child.hidden)) holder.hidden = true;
        }
    }

    statusTop(output) {
        output.setAttribute('role', 'status');
        const intro = this.host.querySelector(':scope > .neconyan-native-page-heading');
        if (intro) intro.after(output);
        else this.host.prepend(output);
        return output;
    }

    syncRequestControls() {
        const hidden = !this.requestController;
        const controls = [...this.host.querySelectorAll('[data-creator-cancel-request]')].filter(control => control.hidden !== hidden);
        if (!controls.length) return;
        // On a phone Cancel active request adds a header row, so the section below stays where the reader left it.
        keepCreatorPlace(this.host, ':not(.creator-layout)', () => { for (const control of controls) control.hidden = hidden; });
    }

    shell() {
        // The page introduction and Nori's tour invitation belong to the shell, so redraws keep them.
        const intro = this.host.querySelector(':scope > .neconyan-native-page-heading');
        this.host.replaceChildren(...(intro ? [intro] : []));
        const output = element('div', 'creator-status');
        output.setAttribute('role', 'status');
        output.hidden = !this.message;
        this.host.append(output);
        this.statusReady = true;
        this.status(this.message, this.messageError, this.messageProjected);
    }

    async home() {
        this.writes.cancelSave();
        let saveFailed = false;
        if (this.session.draft) {
            try { await this.session.save(); } catch (error) {
                saveFailed = true;
                this.status(formatLocaleSlots(translate('${0} Your local draft remains available under Recover.'), localizeMessage(error.message)), true);
            }
        }
        this.shell();
        const hub = element('div', 'creator-hub');
        const welcome = element('div', 'creator-welcome');
        const welcomeCopy = element('div', 'creator-welcome-copy');
        welcomeCopy.append(
            element('p', 'creator-eyebrow', 'Private character studio'),
            element('h2', '', 'A character starts here.'),
            element('p', 'creator-muted', 'Keep a private draft, explore their voice, and review everything before it reaches your library.'),
        );
        const welcomeActions = element('div', 'creator-actions creator-welcome-actions');
        welcomeActions.append(button('Create a character', () => this.run(async () => { await this.session.create(); this.render(); }), true));
        const restore = element('label', 'menu_button creator-file-btn');
        restore.append(element('span', '', 'Restore a private draft backup'));
        const upload = element('input');
        upload.type = 'file'; upload.accept = '.json,application/json';
        upload.addEventListener('change', () => this.run(async () => {
            const file = upload.files[0];
            if (!file) return;
            if (file.size > 24 * 1024 * 1024) throw new Error(uiText('Choose a backup smaller than 24 MiB.'));
            const draft = restoreCreatorBackup(JSON.parse(await file.text()));
            await this.session.queue;
            if (this.session.draft) await this.session.save();
            this.session.restore({ draft, revision: null, pending: null });
            await this.session.save(); this.render();
            this.status(uiText('Backup restored as a new draft. External books will be new copies; rename them in Lorebooks if those names already exist.'));
        }));
        restore.append(upload);
        welcomeActions.append(restore);
        const stored = this.session.draft ? null : this.session.recovery();
        const recovery = this.session.draft ? { draft: this.session.draft, revision: this.session.revision, pending: this.session.pending, unconfirmed: this.session.unconfirmed } : stored?.damaged ? null : stored;
        const previousRecovery = this.session.recovery(true);
        // Damaged copies share the one status line, which a failed save above keeps for its own message.
        const notice = creatorDamagedRecoveryNotice(stored?.damaged, previousRecovery?.damaged && !saveFailed);
        if (notice) this.status(notice, true);
        const bothDamaged = Boolean(stored?.damaged && previousRecovery?.damaged);
        if (stored?.damaged) {
            welcomeActions.append(button('Discard damaged local recovery', () => {
                this.session.discardRecovery();
                // The notice described the copy just discarded; home() shows whichever notice still applies.
                this.status('');
                void this.run(() => this.home());
            }, false, 'creator-chip-btn'), button(creatorDamagedRecoveryDownloadLabel(false, bothDamaged), () => this.run(() => {
                const text = this.session.recoveryText();
                if (!text) throw new Error(uiText('The damaged local recovery copy is no longer on this device.'));
                downloadCreatorFile(text, creatorRecoveryFileName(text));
            }), false, 'creator-chip-btn'));
        }
        if (recovery?.draft) {
            const name = recovery.draft.card.data.name;
            const caption = name
                ? formatLocaleSlots(translate('Recover ${0}', 'scoped.creator.recover_named', { fallbackKey: 'Recover ${0}' }), name)
                : translate('Recover untitled draft', 'scoped.creator.recover_untitled');
            const recover = button(caption, () => this.run(async () => {
                this.session.restore(recovery); this.render();
                await this.session.saveGlobalSettings();
                this.status(recovery.pending ? 'A previous save needs recovery. Resume it from Review & save.' : 'Local draft recovered.');
            }));
            recover.setAttribute('data-i18n-ignore', '');
            welcomeActions.append(recover);
        }
        // A damaged previous copy can only be cleared; restoring it would fail.
        if (previousRecovery?.draft && !previousRecovery.damaged) welcomeActions.append(button('Recover previous local version', () => this.run(async () => {
            this.session.restore(previousRecovery); this.render();
            await this.session.saveGlobalSettings();
            this.status('Previous local version restored. Export a private backup before replacing a newer saved draft.');
        })));
        if (previousRecovery) welcomeActions.append(button('Clear previous local recovery', event => {
            if (event.currentTarget.dataset.confirm !== 'true') {
                event.currentTarget.dataset.confirm = 'true';
                event.currentTarget.textContent = 'Confirm clear previous local recovery';
                return;
            }
            this.session.discardRecovery(true);
            // Any notice about the copy just cleared is out of date; home() shows the current copy's notice again if it still applies.
            this.status('');
            void this.run(() => this.home());
        }, false, 'creator-chip-btn'));
        if (previousRecovery?.damaged) welcomeActions.append(button(creatorDamagedRecoveryDownloadLabel(true, bothDamaged), () => this.run(() => {
            const text = this.session.recoveryText(true);
            if (!text) throw new Error(uiText('The damaged previous local recovery copy is no longer on this device.'));
            downloadCreatorFile(text, creatorRecoveryFileName(text, new Date(), true));
        }), false, 'creator-chip-btn'));
        welcome.append(welcomeCopy, welcomeActions);
        hub.append(welcome);

        const columns = element('div', 'creator-hub-columns');
        const { drafts } = await this.session.request('list');
        const saved = element('section', 'creator-library creator-card');
        const savedHeader = element('div', 'creator-section-header');
        savedHeader.append(
            element('h3', '', 'Your drafts'),
            element('span', 'creator-badge', `${drafts.length} / 40`),
        );
        saved.append(savedHeader);
        if (!drafts.length) {
            saved.append(element('p', 'creator-muted', 'Your drafts will appear here, including work saved on another device.'));
        } else {
            const draftList = element('div', 'creator-draft-list');
            const ordered = [...drafts].sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
            for (const draft of ordered) {
                const row = element('div', 'creator-draft-row');
                const mainRow = element('div', 'creator-draft-row-main');
                const unnamed = draft.unnamed === true || !draft.name;
                const draftName = unnamed ? translate('Untitled character') : draft.name;
                const open = button(draftName, () => this.run(async () => { await this.session.open(draft.id); this.render(); }), false, 'creator-draft-open');
                open.title = formatLocaleSlots(draft.avatar
                    ? translate('${0} (Linked to library card)', 'scoped.creator.linked_draft')
                    : translate('${0} (New character draft)', 'scoped.creator.new_draft'), draftName);
                open.setAttribute('data-i18n-ignore', '');
                const meta = element('span', 'creator-draft-meta', draft.avatar ? 'Linked card' : 'New draft');
                const askDiscard = button(translate('Discard'), () => {
                    confirmBar.hidden = false;
                    askDiscard.hidden = true;
                }, false, 'creator-chip-btn creator-danger-outline');
                askDiscard.setAttribute('aria-label', unnamed
                    ? translate('Discard Untitled character', 'scoped.creator.discard_untitled')
                    : formatLocaleSlots(translate('Discard ${0}', 'scoped.creator.discard_named', { fallbackKey: 'Discard ${0}' }), draft.name));
                askDiscard.setAttribute('data-i18n-ignore', '');
                mainRow.append(open, meta, askDiscard);
                const confirmBar = element('div', 'creator-confirm-bar');
                confirmBar.hidden = true;
                const confirmActions = element('div', 'creator-actions creator-actions--pair');
                confirmActions.append(
                    button('Confirm discard', () => this.run(async () => {
                        if (recovery?.pending && recovery.draft?.id === draft.id) {
                            throw new Error(uiText('This draft has an unfinished library save. Recover it before discarding.'));
                        }
                        await this.session.request('delete', { id: draft.id, expectedRevision: draft.revision });
                        if (this.session.draft?.id === draft.id) {
                            this.session.draft = null;
                            this.session.revision = null;
                            this.session.pending = null;
                        }
                        if (recovery?.draft?.id === draft.id && !recovery.pending) {
                            try { localStorage.removeItem(this.session.recoveryKey); } catch { /* ignore */ }
                        }
                        await this.home();
                        this.status('Draft discarded. Nothing in your library was changed.');
                    }), false, 'creator-chip-btn creator-danger-btn'),
                    button('Keep draft', () => {
                        confirmBar.hidden = true;
                        askDiscard.hidden = false;
                    }, false, 'creator-chip-btn'),
                );
                confirmBar.append(
                    element('span', 'creator-confirm-text', draft.avatar ? 'Discard this draft? The saved character stays in your library.' : 'Discard this private draft permanently?'),
                    confirmActions,
                );
                row.append(mainRow, confirmBar);
                draftList.append(row);
            }
            saved.append(draftList);
        }
        columns.append(saved);

        const library = element('section', 'creator-library creator-card');
        const libHeader = element('div', 'creator-section-header');
        libHeader.append(
            element('h3', '', 'Edit an existing character'),
            element('span', 'creator-badge', `${characters.length}`),
        );
        library.append(libHeader);
        const list = element('div', 'creator-library-grid');
        const search = textField('Find a character', '', value => {
            const needle = foldSearchText(value);
            for (const item of list.children) {
                const haystack = item.dataset.creatorSearch || item.textContent;
                item.hidden = !foldSearchText(haystack).includes(needle);
            }
        }, { rows: 1, placeholder: 'Type a name to filter...' });
        for (const card of characters) {
            const open = rendered(button(card.name || card.avatar, () => this.run(async () => { await this.session.create(card.avatar); this.render(); }), false, 'creator-library-item'));
            const nickname = getCharacterNickname(card);
            open.dataset.creatorSearch = [card.name || card.avatar, nickname].filter(Boolean).join(' ');
            list.append(open);
        }
        library.append(search, list);
        columns.append(library);
        hub.append(columns);
        this.host.append(hub);
    }

    change(operation, redraw = false, { shareCreator = false } = {}) {
        if (this.session.pending || this.session.publishing) { this.status('Finish the previous save before changing this draft.', true); return false; }
        try {
            const next = operation(this.session.draft);
            if (shareCreator && next.card.data.creator !== this.session.draft.card.data.creator) this.session.updateGlobalSettings(next, { shareCreator: true });
            this.session.draft = next;
            this.session.applyGlobalSettings();
            this.writes.recover(Boolean(creatorTextEditKey()));
            const heading = this.host.querySelector('.creator-draft-header h2');
            if (heading) {
                const { name } = this.session.draft.card.data;
                heading.toggleAttribute('data-i18n-ignore', Boolean(name));
                heading.textContent = name || 'Untitled character';
            }
            const undo = this.host.querySelector('[data-creator-undo]');
            const redo = this.host.querySelector('[data-creator-redo]');
            if (undo) undo.disabled = !this.session.draft.history.length;
            if (redo) redo.disabled = !this.session.draft.future.length;
            const undoSkipped = creatorUndoSkipped(next);
            this.status(undoSkipped === 'undo' ? 'This change is too large to undo. Catelier kept it in the draft.' : undoSkipped === 'redo' ? 'Undone. This step is too large to redo.' : creatorTextEditKey() ? 'Saving draft changes…' : this.session.localRecoveryError ? 'Device recovery storage is full. Saving to your account…' : 'Draft changes saved on this device.', this.session.localRecoveryError);
            const statusRevision = this.statusRevision;
            // Steady typing keeps pushing the save back, so the account copy still catches up every few seconds.
            const now = Date.now();
            this.session.unsavedSince ??= now;
            const delay = creatorAutosaveDelay(this.session.unsavedSince, now);
            this.writes.schedule(options => {
                // Inside a page-close event save() must write the device copy before the page goes, so it runs now.
                void new Promise(resolve => resolve(this.session.save(options))).then(() => {
                    if (!undoSkipped && this.statusRevision === statusRevision) this.status(this.session.localRecoveryError ? 'Draft saved to your account. Device recovery storage is full.' : 'Draft saved. Your library has not changed.', this.session.localRecoveryError);
                }).catch(error => { if (this.statusRevision === statusRevision) this.status(error.message, true); });
            }, delay);
            if (redraw) this.render();
            return true;
        } catch (error) { this.status(error.message, true); return false; }
    }

    edit(operation, redraw = false, options) { return this.change(draft => editCreatorDraft(draft, operation, options), redraw, options); }

    editGlobal(operation, redraw = false, { shareCreator = false } = {}) {
        return this.change(draft => {
            const next = editCreatorDraft(draft, operation, { record: false });
            this.session.updateGlobalSettings(next, shareCreator ? { shareCreator } : undefined);
            return next;
        }, redraw);
    }

    field(field) {
        const draft = this.session.draft;
        const isNameField = field === 'name' || field === 'nickname';
        const node = textField(labels[field] || field, draft.card.data[field] ?? '', value => field === 'creator'
            ? this.editGlobal(next => { next.card.data.creator = value; }, false, { shareCreator: true })
            : this.change(current => setCreatorField(current, field, value)), {
            name: isNameField,
            rows: field === 'creator' || field === 'character_version' ? 1 : 4,
            macros: MACRO_TEXT_FIELDS.has(field),
            placeholder: field === 'nickname' ? 'Optional - defaults to display name' : '',
            hint: field === 'creator' ? 'Shared across Catelier drafts on your account. Saved library cards change only after Review & save.' : field === 'mes_example' ? uiText('Use Interviewer: for questions and {{char}}: for the character’s replies.') : '',
        });
        if (field === 'creator') return node;
        if (!isNameField) {
            const locked = draft.locks.includes(field);
            const lock = button(locked ? 'Locked for AI' : 'Lock for AI', () => this.edit(next => {
                next.locks = locked ? next.locks.filter(item => item !== field) : [...next.locks, field];
            }, true), false, 'creator-chip-btn');
            lock.dataset.creatorLock = field;
            lock.setAttribute('aria-pressed', String(locked));
            node.querySelector('.creator-field-heading').append(lock);
        }
        return attachCreatorGenerator(this, node, field);
    }

    render() {
        this.session.applyGlobalSettings();
        const draft = this.session.draft;
        const key = `${draft.id}:${draft.view.section}`;
        const railLeft = this.renderKey?.startsWith(`${draft.id}:`) ? this.host.querySelector('.creator-sections')?.scrollLeft ?? 0 : 0;
        const restore = this.renderKey === key ? rememberCreatorViewport(this.host) : null;
        const height = restore ? this.host.querySelector('.creator-content')?.getBoundingClientRect().height ?? 0 : 0;
        const refocus = rememberCreatorFocus(this.host, { samePlace: this.renderKey === key });
        this.renderKey = key;
        this.shell();
        const header = element('header', 'creator-draft-header');
        const heading = element('div', 'creator-draft-title');
        heading.append(element('p', 'creator-eyebrow', draft.source.avatar ? 'Editing a library character' : 'New character draft'), draft.card.data.name ? rendered(element('h2', '', draft.card.data.name)) : element('h2', '', 'Untitled character'));
        const actions = element('div', 'creator-actions creator-header-actions');
        const undo = button('Undo', () => this.change(value => undoCreatorDraft(value), true), false, 'creator-chip-btn');
        const redo = button('Redo', () => this.change(value => undoCreatorDraft(value, true), true), false, 'creator-chip-btn');
        undo.dataset.creatorUndo = '';
        redo.dataset.creatorRedo = '';
        undo.disabled = !draft.history.length;
        redo.disabled = !draft.future.length;
        const review = button('Review & save', () => this.review(), true, 'creator-chip-btn');
        review.dataset.creatorReview = '';
        actions.append(button('Drafts', () => this.run(() => this.home()), false, 'creator-chip-btn'), undo, redo, review);
        const cancelRequest = button('Cancel active request', () => this.requestController?.abort(), false, 'creator-chip-btn');
        cancelRequest.dataset.creatorCancelRequest = '';
        cancelRequest.hidden = !this.requestController;
        actions.append(cancelRequest);
        renderCreatorServerRequests(this, actions);
        header.append(heading, actions);
        const layout = element('div', 'creator-layout');
        const nav = element('nav', 'creator-sections');
        nav.setAttribute('aria-label', 'Catelier sections');
        for (const [id, label] of sections) {
            const tab = button(label, () => { this.session.draft.view.section = id; this.session.remember(); this.render(); }, false, 'creator-section-tab');
            tab.dataset.creatorSection = id;
            const isCurrent = draft.view.section === id;
            tab.setAttribute('aria-current', isCurrent ? 'page' : 'false');
            tab.setAttribute('tabindex', isCurrent ? '0' : '-1');
            nav.append(tab);
        }
        nav.addEventListener('keydown', event => {
            const target = event.target instanceof HTMLElement ? event.target.closest('.creator-section-tab') : null;
            if (!target) return;
            const tabs = [...nav.querySelectorAll('.creator-section-tab')];
            const index = tabs.indexOf(target);
            if (index < 0) return;
            let nextIndex = -1;
            if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % tabs.length;
            else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + tabs.length) % tabs.length;
            else if (event.key === 'Home') nextIndex = 0;
            else if (event.key === 'End') nextIndex = tabs.length - 1;
            if (nextIndex < 0) return;
            event.preventDefault();
            const nextId = sections[nextIndex]?.[0];
            if (nextId) {
                this.session.draft.view.section = nextId;
                this.session.remember();
                this.render();
                this.host.querySelector('.creator-sections [aria-current="page"]')?.focus({ preventScroll: true });
                const rail = this.host.querySelector('.creator-sections');
                const selected = rail.querySelector('[aria-current="page"]');
                const bounds = rail.getBoundingClientRect();
                const tabBounds = selected.getBoundingClientRect();
                if (tabBounds.left < bounds.left) rail.scrollLeft += tabBounds.left - bounds.left;
                else if (tabBounds.right > bounds.right) rail.scrollLeft += tabBounds.right - bounds.right;
            }
        });
        const main = element('div', 'creator-content creator-card');
        const section = draft.view.section;
        const tool = !['dossier', 'identity', 'facts', 'greetings', 'prompts', 'metadata'].includes(section);
        // A tool section fills in after a short wait, so its redraw keeps the old height and the page does not jump up and back.
        if (tool && height) main.style.minHeight = `${height}px`;
        if (section === 'identity') {
            renderCreatorFormat(this, main);
            const name = this.field('name');
            main.append(element('div', 'creator-section-intro', 'Core character profile sent to the model in chat.'), name, this.field('nickname'));
            renderCreatorCast(this, main, name.querySelector('input, textarea'));
            main.append(this.field('description'), this.field('personality'), this.field('scenario'));
        } else if (section === 'dossier') this.dossier(main);
        else if (section === 'facts') this.facts(main);
        else if (section === 'greetings') {
            main.append(element('div', 'creator-section-intro', 'Opening scenes and dialogue examples using Interviewer: for prompts.'), this.field('first_mes'), this.field('mes_example'));
            this.stringList(main, 'Alt greetings', 'alternate_greetings');
            this.stringList(main, 'Group greetings', 'group_only_greetings');
        } else if (section === 'prompts') {
            main.append(element('div', 'creator-section-intro', 'Optional system and depth instructions for this character.'), this.field('system_prompt'), this.field('post_history_instructions'));
            const depth = draft.card.data.extensions?.depth_prompt ?? { prompt: '', depth: 4, role: 'system' };
            main.append(attachCreatorGenerator(this, textField('Depth prompt / Character’s Note', depth.prompt, value => this.edit(next => { next.card.data.extensions ??= {}; next.card.data.extensions.depth_prompt = { ...depth, ...next.card.data.extensions.depth_prompt, prompt: value }; }), { macros: true }), 'depth_prompt'));
            this.jsonField(main, 'Depth and role', { depth: depth.depth, role: depth.role }, value => {
                if (!Number.isInteger(value.depth) || value.depth < 0 || !['system', 'user', 'assistant'].includes(value.role)) throw new Error(uiText('Use a non-negative depth and system, user or assistant role.'));
                this.edit(next => { next.card.data.extensions ??= {}; next.card.data.extensions.depth_prompt = { ...depth, ...next.card.data.extensions.depth_prompt, ...value }; });
            });
            renderCreatorPurrks(this, main);
        } else if (section === 'metadata') {
            const metaRow = element('div', 'creator-form-grid');
            metaRow.append(this.field('creator'), this.field('character_version'));
            main.append(metaRow, this.field('creator_notes'));
            this.stringList(main, 'Tags', 'tags');
            main.append(textField('Private author notes', draft.privateNotes, value => this.edit(next => { next.privateNotes = value; }), { hint: 'Kept only in this draft. Excluded from character saves and AI requests unless you explicitly include them.' }));
        }
        // Phones get the shared swipe-rail arrows (mobile-swipe-rails.js), the same as the character tabs.
        const rail = element('div', 'creator-rail');
        rail.append(nav);
        layout.append(rail, main);
        this.host.append(header, layout);
        renderCreatorLiveReply(this, main);
        nav.scrollLeft = railLeft;
        restore?.();
        const focused = refocus();
        if (tool) {
            void this.renderTool(section, main).then(() => {
                if (!main.isConnected) return;
                restore?.settle();
                if (!focused) refocus();
            }).catch(error => this.status(error.message, true));
        }
    }

    async renderTool(section, main) {
        try {
            // A second import of the same module still waits a moment, which a redraw would show as an empty section.
            this.tools ??= import('./tools.js').catch(error => {
                this.tools = null;
                throw error;
            });
            const module = await this.tools;
            if (main.isConnected) {
                await module.renderCreatorTool(this, section, main);
                renderCreatorLiveReply(this, main);
            }
        } finally {
            main.style.removeProperty('min-height');
        }
    }

    dossier(main) {
        renderCreatorFormat(this, main);
        main.append(element('h3', '', 'Put all your canon info and extra details here'), textField('Character dossier', this.session.draft.dossier ?? '', value => this.edit(next => { next.dossier = value; }), {
            rows: 10,
            hint: 'Paste anything you have: canon wiki notes, history, appearance, relationships, voice, setting, and your own additions or headcanons. \'Convert dossier to card\' turns it into card fields for you to review. This text stays private to the draft and is never published with the card.',
        }));
        const selection = new Set((this.session.draft.writing?.dossierFields ?? DOSSIER_FIELDS).filter(field => DOSSIER_FIELDS.includes(field)));
        const choices = element('fieldset', 'creator-fieldset creator-selector-card');
        choices.append(element('legend', '', 'Fields to create'));
        const unlockedFields = DOSSIER_FIELDS.filter(field => !this.session.draft.locks.includes(field));
        const toolbar = element('div', 'creator-selector-toolbar');
        const summary = element('span', 'creator-selector-summary');
        const actions = element('div', 'creator-selector-actions creator-selector-actions--pair');
        const selectAllBtn = button('All', () => {
            for (const field of unlockedFields) selection.add(field);
            for (const item of choiceInputs) if (!item.input.disabled) item.input.checked = true;
            syncCreateSummary();
            this.editGlobal(next => { next.writing ??= {}; next.writing.dossierFields = [...selection]; });
        });
        selectAllBtn.classList.add('creator-mini-btn');
        selectAllBtn.setAttribute('aria-label', 'Select all fields to create');
        const clearAllBtn = button(translate('None', 'scoped.creator.fields_none', { fallbackKey: 'None' }), () => {
            for (const field of unlockedFields) selection.delete(field);
            for (const item of choiceInputs) if (!item.input.disabled) item.input.checked = false;
            syncCreateSummary();
            this.editGlobal(next => { next.writing ??= {}; next.writing.dossierFields = [...selection]; });
        });
        clearAllBtn.classList.add('creator-mini-btn');
        clearAllBtn.setAttribute('aria-label', translate('Clear fields to create'));
        clearAllBtn.setAttribute('data-i18n-ignore', '');
        actions.append(selectAllBtn, clearAllBtn);
        toolbar.append(summary, actions);
        const choiceGrid = element('div', 'creator-choice-grid creator-choice-grid--fields');
        const choiceInputs = [];
        const syncCreateSummary = () => {
            summary.textContent = `${selection.size} of ${DOSSIER_FIELDS.length} selected`;
            selectAllBtn.disabled = !unlockedFields.length || unlockedFields.every(field => selection.has(field));
            clearAllBtn.disabled = !unlockedFields.some(field => selection.has(field));
        };
        for (const field of DOSSIER_FIELDS) {
            const label = element('label', 'creator-choice-pill creator-field-pill');
            const checkbox = element('input');
            checkbox.type = 'checkbox'; checkbox.checked = selection.has(field);
            checkbox.disabled = this.session.draft.locks.includes(field);
            checkbox.setAttribute('aria-label', checkbox.disabled ? formatLocaleSlots(translate('${0} (locked)', 'scoped.creator.field_locked'), translate(labels[field])) : labels[field]);
            if (checkbox.disabled) rendered(checkbox);
            checkbox.addEventListener('change', () => {
                if (checkbox.checked) selection.add(field); else selection.delete(field);
                syncCreateSummary();
                this.editGlobal(next => { next.writing ??= {}; next.writing.dossierFields = [...selection]; });
            });
            const textSpan = element('span', 'creator-choice-label', labels[field]);
            label.append(checkbox, textSpan);
            if (checkbox.disabled) {
                const meta = element('span', 'creator-choice-meta', 'Locked');
                meta.setAttribute('aria-hidden', 'true');
                label.append(meta);
            }
            choiceInputs.push({ field, input: checkbox });
            choiceGrid.append(label);
        }
        syncCreateSummary();
        choices.append(toolbar, choiceGrid);
        let controller;
        const cancel = button('Cancel conversion', () => controller?.abort());
        cancel.hidden = true;
        const { box: feedback, say } = actionFeedback('creator-conversion-status');
        const convert = button('Convert dossier to card', () => {
            if (this.busy) { say(this.requestController ? 'A Catelier request is still running. Use Cancel active request above to stop it, then try again.' : 'Catelier is saving your draft. Try again when the save finishes.'); return; }
            return this.run(async () => {
                try {
                    const draft = structuredClone(this.session.draft);
                    const referenceBooks = await prepareCreatorReferenceLore(this, draft);
                    const proposal = startCreatorConversion(draft, [...selection], { referenceBooks });
                    controller = new AbortController(); cancel.hidden = false; convert.disabled = true;
                    convert.textContent = proposal.plan.phase === 'questions' ? 'Asking questions…' : 'Converting…';
                    say(proposal.plan.phase === 'questions' ? 'Checking your dossier for questions before writing.' : 'Sending your Dossier to the current model. The converted fields will appear here for review.');
                    if (!this.edit(next => { next.proposals.push(proposal); })) {
                        say('');
                        this.status(this.message, this.messageError, false, feedback);
                        return;
                    }
                    await this.continueWriting(proposal.id, controller.signal);
                    say('');
                    this.status(this.message, this.messageError, this.messageProjected, feedback);
                } catch (error) {
                    say('');
                    if (error?.message) throw error;
                    throw new Error(typeof error === 'string' ? error : uiText('Conversion failed. Check your model connection and try again.'));
                } finally { cancel.hidden = true; convert.disabled = false; convert.textContent = 'Convert dossier to card'; }
            }, { near: feedback });
        }, true);
        convert.dataset.creatorConvert = '';
        const actionRow = element('div', 'creator-actions');
        actionRow.append(convert, cancel);
        for (const proposal of this.session.draft.proposals.filter(item => item.dossierBefore !== undefined)) {
            actionRow.append(rendered(button(formatLocaleSlots(translate('Review ${0}'), translate(proposal.label)), () => this.proposal(proposal))));
        }
        main.append(choices);
        renderCreatorQuestionsOption(this, main);
        renderCreatorReferenceLore(this, main);
        main.append(actionRow, feedback);
    }

    stringList(main, title, field) {
        const list = this.session.draft.card.data[field] ?? [];
        const addLabels = {
            alternate_greetings: translate('Add alt greetings', 'scoped.creator.add_alt_greetings'),
            group_only_greetings: translate('Add group greetings', 'scoped.creator.add_group_greetings'),
            tags: translate('Add tags', 'scoped.creator.add_tags', { fallbackKey: 'Add tags' }),
        };
        const add = button(addLabels[field], () => this.edit(next => { next.card.data[field] ??= []; next.card.data[field].push(''); }, true), false, 'creator-chip-btn');
        add.setAttribute('data-i18n-ignore', '');
        const sectionHeader = element('div', 'creator-section-header');
        sectionHeader.append(element('h3', '', title), add);
        main.append(sectionHeader);
        list.forEach((text, index) => {
            const row = textField(`${translate(title)} ${index + 1}`, text, value => this.edit(next => { next.card.data[field][index] = value; }), { rows: field === 'tags' ? 1 : 3, className: field === 'alternate_greetings' ? 'creator-greeting-field' : '', macros: field !== 'tags', userLabel: true });
            const removeBtn = button('Remove', () => this.edit(next => { next.card.data[field].splice(index, 1); }, true), false, 'creator-chip-btn creator-danger-outline');
            row.querySelector('.creator-field-heading').append(removeBtn);
            main.append(attachCreatorGenerator(this, row, `${field}:${index}`));
        });
    }

    jsonField(main, title, value, accept) {
        main.append(textField(title, JSON.stringify(value, null, 2), text => {
            try { accept(JSON.parse(text)); } catch (error) { this.status(error.message, true); }
        }, { rows: 3, className: 'creator-mono-field' }));
    }

    facts(main) {
        const draft = this.session.draft;
        main.append(element('h3', '', 'Decide who they are'), element('p', 'creator-muted', 'Decided, model-visible facts can become a reviewed writing proposal. Tentative and private facts stay in your draft.'));
        const add = element('div', 'creator-actions creator-chip-strip');
        for (const section of FACT_SECTIONS) add.append(rendered(button(`+ ${factSections[section]()}`, () => this.edit(next => { next.facts.push({ id: crypto.randomUUID(), section, text: '', status: 'decided', visibility: 'model' }); }, true), false, 'creator-chip-btn')));
        main.append(add);
        for (const fact of draft.facts) {
            const card = element('section', 'creator-fact');
            const fieldNode = textField(factSections[fact.section](), fact.text, value => this.edit(next => { next.facts.find(item => item.id === fact.id).text = value; }), { rows: 2, userLabel: true });
            card.append(fieldNode);
            const actions = element('div', 'creator-actions creator-fact-controls');
            const statusGroup = element('div', 'creator-actions creator-segmented-strip');
            for (const status of ['decided', 'tentative', 'open']) {
                const toggle = rendered(button(factStatuses[status](), () => this.edit(next => { next.facts.find(item => item.id === fact.id).status = status; }, true), false, 'creator-chip-btn'));
                toggle.setAttribute('aria-pressed', String(fact.status === status));
                statusGroup.append(toggle);
            }
            const factActionPair = element('div', 'creator-actions creator-actions--pair');
            factActionPair.append(
                button(fact.visibility === 'private' ? 'Private' : 'Model-visible', () => this.edit(next => { next.facts.find(item => item.id === fact.id).visibility = fact.visibility === 'private' ? 'model' : 'private'; }, true), false, 'creator-chip-btn'),
                button('Remove fact', () => this.edit(next => { next.facts = next.facts.filter(item => item.id !== fact.id); }, true), false, 'creator-chip-btn creator-danger-outline'),
            );
            actions.append(statusGroup, factActionPair);
            card.append(actions); main.append(card);
        }
        main.append(element('h3', '', 'Writing format'));
        if (draft.rawAhead) main.append(element('p', 'creator-muted', 'Raw text has changed. Review the differences before replacing it with guided facts.'));
        const formats = element('div', 'creator-actions creator-actions--grid');
        for (const style of STYLES.filter(style => style !== 'custom')) formats.append(button(CREATOR_FORMATS[style].label, () => {
            const written = renderCreatorFacts(this.session.draft, style);
            this.proposal(creatorProposal(this.session.draft, written.fields, formatLocaleSlots(translate('${0}: ${1} facts kept, ${2} excluded', 'scoped.creator.facts_kept'), translate(CREATOR_FORMATS[style].label), written.kept.length, written.excluded.length)));
        }));
        main.append(formats);
    }

    async continueWriting(id, signal) {
        if (await creatorUsesServer()) return continueCreatorServerWriting(this, id, signal);
        const { requestCreatorReply } = await import('./assistant.js');
        const { loadCreatorReferenceBooks } = await import('./reference-lore.js');
        const source = structuredClone(this.session.draft);
        const content = this.host.querySelector('.creator-content');
        const show = proposal => {
            if (content?.isConnected || [...this.host.querySelectorAll('.creator-proposal')].some(node => node.dataset.proposalId === id)) this.proposal(proposal);
        };
        const current = () => this.session.draft?.id === source.id && this.session.draft.proposals.some(item => item.id === id) && this.session.draft.dossier === source.dossier && this.session.draft.style === source.style && creatorTargetsSignature(this.session.draft) === creatorTargetsSignature(source);
        const update = change => {
            const latest = this.session.draft.proposals.find(item => item.id === id);
            if (!latest) return null;
            const next = change(latest);
            if (!this.edit(draft => { draft.proposals[draft.proposals.findIndex(item => item.id === id)] = next; }, false, { record: false })) throw new Error(this.message);
            return next;
        };
        // Reference books resolve the entries a lorebook lookup pulls; the pulled set is kept on the plan, so
        // later steps carry it inline and the lookup is paid for once.
        const pending = this.session.draft.proposals.find(item => item.id === id);
        const referenceBooks = creatorPlanNeedsLookup(pending?.plan) ? (await loadCreatorReferenceBooks(source)).books : [];
        const remember = (pulled, webSearch) => update(latest => {
            const next = applyCreatorPlanLore(latest, pulled);
            return webSearch ? applyCreatorPlanWeb(next, webSearch) : next;
        });
        this.writingProposal = id;
        try {
            while (current()) {
                const proposal = this.session.draft.proposals.find(item => item.id === id);
                if (proposal.plan.phase === 'answers') break;
                if (proposal.plan.next >= proposal.plan.steps.length) break;
                if ((proposal.dossierBefore !== undefined && proposal.dossierBefore !== (source.dossier ?? '')) || (proposal.formatBefore !== undefined && proposal.formatBefore !== source.style) || (proposal.targetsBefore !== undefined && proposal.targetsBefore !== creatorTargetsSignature(source))) throw new Error('The source changed. Request a fresh proposal.');
                show(proposal);
                const loreOptions = { referenceBooks, loreLookup: creatorPlanNeedsLookup(proposal.plan), onLorePulled: pulled => remember(pulled, null) };
                // One search per proposal: its results stay on the plan and every later step reuses them.
                const webOptions = { web: creatorPlanWeb(proposal) };
                if (proposal.plan.phase === 'questions') {
                    this.status('Asking questions before writing.');
                    const output = await requestCreatorReply(this, source, creatorQuestionMessages(proposal), { signal, isCurrent: current, ...loreOptions, ...webOptions });
                    const latest = this.session.draft.proposals.find(item => item.id === id);
                    const next = mergeCreatorQuestions(latest, output);
                    if (!this.edit(draft => { draft.proposals[draft.proposals.findIndex(item => item.id === id)] = next; }, false, { record: false })) throw new Error(this.message);
                    break;
                }
                this.status(writingProgress(proposal.plan, true), false, true);
                const step = proposal.plan.steps[proposal.plan.next];
                const sameStep = () => {
                    const latest = this.session.draft?.proposals.find(item => item.id === id);
                    return current() && latest.plan.next === proposal.plan.next && JSON.stringify(latest.plan.steps[latest.plan.next]) === JSON.stringify(step);
                };
                const output = step.agent
                    ? await (await import('./agent-processing.js')).requestCreatorAgentStep(this, this.session.draft, proposal, { signal, isCurrent: sameStep, ...loreOptions, ...webOptions })
                    : await requestCreatorReply(this, source, creatorStepMessages(this.session.draft, proposal), { signal, isCurrent: sameStep, ...loreOptions, ...webOptions });
                if (this.webOutcome && !proposal.plan?.web) remember(null, this.webOutcome);
                const latest = this.session.draft.proposals.find(item => item.id === id);
                const next = mergeCreatorStep(this.session.draft, latest, output);
                if (!this.edit(draft => { draft.proposals[draft.proposals.findIndex(item => item.id === id)] = next; }, false, { record: false })) throw new Error(this.message);
            }
            if (!current()) throw new Error('The source changed. Request a fresh proposal.');
            this.status(this.session.draft.proposals.find(item => item.id === id)?.plan.phase === 'answers'
                ? 'Questions ready. Answer what you like, then choose Generate.'
                : 'Writing finished. Review the proposed fields before accepting them.');
        } catch (error) {
            if (this.session.draft?.proposals.find(item => item.id === id)?.plan.phase === 'questions') throw new Error(formatLocaleSlots(translate('${0} Use Retry questions to try again.'), localizeMessage(error.message)), { cause: error });
            throw new Error(formatLocaleSlots(translate('${0} Finished steps remain available. Use Continue writing to retry the unfinished step.'), localizeMessage(error.message)), { cause: error });
        } finally {
            this.writingProposal = null;
            const proposal = this.session.draft?.id === source.id && this.session.draft.proposals.find(item => item.id === id);
            if (proposal) show(proposal);
        }
    }

    async reviseProposal(id, field) {
        if (this.busy) {
            if (this.writingProposal !== id) return this.busyNotice();
            this.requestController?.abort();
            await this.activeAction;
        }
        return this.run(async () => {
            const proposal = this.session.draft.proposals.find(item => item.id === id);
            if (!proposal) return;
            const next = reviseCreatorConversion(this.session.draft, proposal, field ? { field, note: proposal.fieldNotes?.[field] ?? '', regenerate: true } : {});
            if (!field) {
                if (!this.edit(draft => { draft.proposals[draft.proposals.findIndex(item => item.id === id)] = next; })) return;
                await this.continueWriting(id);
                return;
            }
            if (await creatorUsesServer()) return continueCreatorServerWriting(this, id, undefined, field);
            const { requestCreatorReply } = await import('./assistant.js');
            const source = structuredClone(this.session.draft);
            const original = JSON.stringify(proposal.changes.find(change => change.field === field));
            const current = () => this.session.draft?.id === source.id && this.session.draft.dossier === source.dossier && this.session.draft.style === source.style && creatorTargetsSignature(this.session.draft) === creatorTargetsSignature(source) && JSON.stringify(this.session.draft.proposals.find(item => item.id === id)?.changes.find(change => change.field === field)) === original;
            let revised = next;
            this.writingProposal = id;
            try {
                this.proposal(proposal);
                while (revised.plan.next < revised.plan.steps.length) {
                    const output = await requestCreatorReply(this, source, creatorStepMessages(source, revised), { isCurrent: current });
                    revised = mergeCreatorStep(source, revised, output);
                }
                if (!this.edit(draft => {
                    const index = draft.proposals.findIndex(item => item.id === id);
                    draft.proposals[index] = mergeCreatorFieldRevision(draft.proposals[index], revised, field);
                })) return;
                this.status('Field regenerated. Review it before accepting.');
            } finally {
                this.writingProposal = null;
                const latest = this.session.draft?.id === source.id && this.session.draft.proposals.find(item => item.id === id);
                if (latest) this.proposal(latest);
            }
        });
    }

    proposal(proposal) {
        proposal = structuredClone(proposal);
        const persist = update => this.edit(next => {
            const current = next.proposals.find(item => item.id === proposal.id);
            if (!current) throw new Error(uiText('This proposal is no longer available.'));
            update(current);
        });
        if (!this.session.draft.proposals.some(item => item.id === proposal.id) && !this.edit(next => next.proposals.push(structuredClone(proposal)))) return;
        const content = this.host.querySelector('.creator-content');
        if (!content) return;
        for (const node of content.querySelectorAll('.creator-proposal')) if (node.dataset.proposalId !== proposal.id) node.remove();
        const review = element('section', 'creator-proposal');
        review.dataset.proposalId = proposal.id;
        review.append(element('h3', '', proposal.label));
        const unfinished = proposal.plan && proposal.plan.next < proposal.plan.steps.length;
        const writing = this.writingProposal === proposal.id;
        const asking = proposal.plan?.phase === 'questions';
        const answering = proposal.plan?.phase === 'answers';
        if (asking || answering) review.append(element('p', 'creator-muted', asking ? 'Ask questions before generating any fields.' : proposal.questions.length ? 'Answer what you like, then choose Generate. Unanswered questions can be revisited later.' : 'The model has no questions. Choose Generate when you are ready.'));
        else if (proposal.plan) review.append(rendered(element('p', 'creator-muted', writingProgress(proposal.plan))));
        if (proposal.plan?.lore?.lookup === 'done') review.append(rendered(element('p', 'creator-muted', creatorLorePullStatus(proposal.plan.lore.pulled))));
        if (proposal.plan?.web?.metadata) review.append(renderCreatorWebSources(proposal.plan.web.metadata));
        if (unfinished && !writing && !answering) review.append(button(asking ? 'Retry questions' : 'Continue writing', () => this.run(() => this.continueWriting(proposal.id)), true));
        for (const [key, title] of [['coverage', 'How your information was used']]) {
            if (!proposal[key]?.length) continue;
            review.append(element('h4', '', title));
            for (const note of proposal[key]) review.append(rendered(element('p', '', note)));
        }
        if (proposal.questions?.length) {
            review.append(element('h4', '', 'Questions to resolve'));
            for (const question of proposal.questions) {
                review.append(textField(question, (proposal.answers && Object.hasOwn(proposal.answers, question) ? proposal.answers[question] : ''), value => persist(current => { current.answers ??= {}; Object.defineProperty(current.answers, question, { value, enumerable: true, writable: true, configurable: true }); }), { rows: 2, placeholder: 'Your answer', userLabel: true }));
            }
        }
        if (proposal.resolved?.length) {
            const history = element('details');
            history.append(element('summary', '', `Answered questions (${proposal.resolved.length})`));
            for (const answer of proposal.resolved) history.append(rendered(element('p', '', `${answer.question}\n${answer.answer}`)));
            review.append(history);
        }
        if (answering && !writing) review.append(button('Generate', () => this.run(async () => {
            const next = generateCreatorProposal(this.session.draft.proposals.find(item => item.id === proposal.id));
            if (!this.edit(draft => { draft.proposals[draft.proposals.findIndex(item => item.id === proposal.id)] = next; })) return;
            await this.continueWriting(proposal.id);
        }), true));
        if (proposal.changes.length || proposal.questions?.length) {
            review.append(textField('Anything else to change?', proposal.note ?? '', value => persist(current => { current.note = value; }), { rows: 2 }));
            review.append(button(unfinished || writing ? 'Apply revisions now' : 'Revise with my answers', () => this.reviseProposal(proposal.id), true));
        }
        for (const change of proposal.changes) {
            const group = element('section', 'creator-proposal-field');
            group.dataset.field = change.field;
            const before = Array.isArray(change.before) ? change.before.join('\n\n') : change.before;
            const showDiff = proposal.agentProcessing || proposal.plan?.steps.some(step => step.agent);
            group.append(element('h4', '', change.field === 'depth_prompt' ? 'Character’s Note' : change.field === 'alternate_greetings' ? 'Alternate greetings' : labels[change.field] || change.field));
            if (!showDiff) group.append(element('pre', 'creator-before', before || translate('(empty)')));
            if (change.field === 'alternate_greetings') {
                if (!change.after.length) {
                    const message = change.before.length
                        ? rendered(element('p', 'creator-muted', formatInterfaceCount('catelier_remove_greetings', change.before.length, globalThis.SillyTavern?.getContext?.())))
                        : element('p', 'creator-muted', 'No alternate greetings proposed.');
                    group.append(message);
                }
                change.after.forEach((text, index) => {
                    if (change.acceptedGreetings?.includes(index)) return;
                    const diff = showDiff ? creatorProposalDiff((change.greetingBase ?? change.before)?.[index] ?? '', text) : null;
                    const greeting = textField(formatLocaleSlots(translate('Proposed alternate greeting ${0}'), index + 1), text, value => {
                        if (persist(current => { current.changes.find(item => item.field === change.field).after[index] = value; })) diff?.update(value);
                    }, { userLabel: true });
                    if (diff) greeting.prepend(diff.element);
                    greeting.append(button(`Accept greeting ${index + 1}`, () => {
                        this.change(draft => acceptCreatorGreeting(draft, draft.proposals.find(item => item.id === proposal.id), index));
                        const remaining = this.session.draft.proposals.find(item => item.id === proposal.id);
                        if (remaining) this.proposal(remaining);
                        else review.remove();
                    }, true));
                    group.append(greeting);
                });
            } else {
                const diff = showDiff ? creatorProposalDiff(change.before, change.after) : null;
                if (diff) group.append(diff.element);
                group.append(textField('Proposed text', change.after, value => {
                    if (persist(current => { current.changes.find(item => item.field === change.field).after = value; })) diff?.update(value);
                }));
            }
            group.append(button('Accept this field', () => {
                this.change(draft => acceptCreatorProposal(draft, draft.proposals.find(item => item.id === proposal.id), [change.field]), false, { shareCreator: true });
                const remaining = this.session.draft.proposals.find(item => item.id === proposal.id);
                if (remaining) this.proposal(remaining);
                else review.remove();
            }, true));
            const revision = element('details');
            revision.append(element('summary', '', 'Revision notes (optional)'), textField('Revision notes for this field', proposal.fieldNotes?.[change.field] ?? '', value => {
                persist(current => {
                    current.fieldNotes ??= {};
                    current.fieldNotes[change.field] = value;
                });
            }, { rows: 2 }));
            group.append(revision, button('Regenerate this field', () => this.reviseProposal(proposal.id, change.field)));
            review.append(group);
        }
        const footer = element('div', 'creator-actions creator-actions--equal-wide');
        if (proposal.changes.length) footer.append(button('Accept all fields', () => {
            this.change(draft => acceptCreatorProposal(draft, draft.proposals.find(item => item.id === proposal.id)), false, { shareCreator: true });
            const remaining = this.session.draft.proposals.find(item => item.id === proposal.id);
            if (remaining) this.proposal(remaining);
            else review.remove();
        }, true));
        if (!writing) footer.append(button('Reject proposal', () => {
            this.edit(next => { next.proposals = next.proposals.filter(item => item.id !== proposal.id); }, true);
        }));
        review.append(footer);
        const previous = [...content.querySelectorAll('.creator-proposal')].find(node => node.dataset.proposalId === proposal.id);
        if (previous) {
            const restore = rememberCreatorViewport(this.host);
            const focused = previous.contains(document.activeElement) ? document.activeElement : null;
            const field = focused?.closest('[data-field]')?.dataset.field;
            // The label on screen may be translated already while a new one is not, so fields are matched by their source label.
            const label = focused?.dataset.sourceLabel;
            const selection = focused && [focused.selectionStart, focused.selectionEnd];
            previous.replaceWith(review);
            // Folds reopen first: a field inside a closed one cannot take the focus.
            restore();
            if (label) {
                const replacement = [...review.querySelectorAll('input, textarea')].find(input => input.dataset.sourceLabel === label && input.closest('[data-field]')?.dataset.field === field);
                replacement?.focus({ preventScroll: true });
                if (replacement && selection[0] !== null) replacement.setSelectionRange(...selection);
            }
        } else { content.prepend(review); review.scrollIntoView({ block: 'start' }); }
    }

    review() {
        const draft = this.session.draft;
        const content = this.host.querySelector('.creator-content');
        content.replaceChildren(element('h3', '', 'Review your library changes'));
        content.append(element('p', 'creator-muted', 'Lorebooks save first, then the character. If a later step fails, resume this save to finish the remaining steps.'));
        const pubData = creatorPublicationCard(draft).data;
        const originalData = draft.source.original?.data ?? {};
        const reviewKeys = new Set([...Object.keys(pubData), ...Object.keys(originalData)]);
        for (const key of reviewKeys) {
            const before = originalData[key];
            const value = pubData[key];
            if (JSON.stringify(before) === JSON.stringify(value)) continue;
            const item = element('details', 'creator-review-item');
            item.append(element('summary', '', labels[key] || key), element('pre', '', formatLocaleSlots(translate('Before\n${0}\n\nAfter\n${1}'), typeof before === 'string' ? before : JSON.stringify(before ?? null, null, 2), typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2))));
            content.append(item);
        }
        for (const book of draft.books) {
            const item = element('details', 'creator-review-item');
            item.append(rendered(element('summary', '', formatLocaleSlots(bookChanges[book.detached ? 'detach' : book.mode](), book.name))),
                element('pre', '', formatLocaleSlots(translate('Before\n${0}\n\nAfter\n${1}'), JSON.stringify(book.original ?? null, null, 2), book.detached ? translate('(detached, library file retained)') : JSON.stringify(book.data, null, 2))));
            content.append(item);
        }
        if (draft.selectedMedia) {
            const portrait = draft.media.find(item => item.id === draft.selectedMedia);
            if (portrait && isSafeCreatorImageDataUrl(portrait.dataUrl)) { const image = element('img', 'creator-portrait creator-review-portrait'); image.src = portrait.dataUrl; image.alt = translate('Portrait selected for this save'); content.append(image); }
        }
        if (JSON.stringify(draft.additionalBooks) !== JSON.stringify(draft.source.extraBooks)) content.append(element('pre', '', formatLocaleSlots(translate('Additional lorebook links\nBefore: ${0}\nAfter: ${1}'), JSON.stringify(draft.source.extraBooks ?? []), JSON.stringify(draft.additionalBooks ?? []))));
        const publish = copy => this.run(async () => {
            this.writes.cancelSave();
            const result = await this.session.publish(copy);
            let refreshed = false;
            try { refreshed = await getOneCharacter(result.avatar, { allowInsert: true }); } catch { /* The publication is already saved. */ }
            this.render(); this.status(!refreshed ? 'Saved to your library. Reload the page to refresh the character list.' : result.refreshWarning || 'Character and reviewed lorebooks saved to your library.');
        });
        const actionRow = element('div', 'creator-actions creator-actions--equal-wide');
        actionRow.append(button(this.session.pending ? 'Resume save' : 'Save to library', () => publish(false), true));
        if (!this.session.pending) actionRow.append(button('Save as a new copy', () => publish(true)));
        if (this.session.pending) actionRow.append(button('Recover for comparison', () => this.run(async () => {
            this.writes.cancelSave();
            await this.session.recoverPublication();
            await this.compareLibrary();
            this.status('Interrupted save stopped. Saved resources are retained. Compare the remaining changes before saving again.');
        })));
        else actionRow.append(button('Compare with library', () => this.run(() => this.compareLibrary())));
        content.append(actionRow);
    }

    async compareLibrary() {
        const draft = structuredClone(this.session.draft);
        const localCard = creatorPublicationCard(draft);
        const source = draft.source.avatar ? await this.session.request('character', { avatar: draft.source.avatar }) : null;
        const resources = [{ label: 'Character', base: draft.source.original ?? localCard, local: localCard, remote: source?.card ?? localCard, choices: {} },
            { label: 'Additional lorebook links', base: draft.source.extraBooks ?? [], local: draft.additionalBooks ?? [], remote: source?.extraBooks ?? draft.additionalBooks ?? [], choices: {} }];
        for (const book of draft.books.filter(book => book.mode === 'linked' && !book.detached)) {
            const current = await this.session.request('book', { name: book.name });
            resources.push({ label: book.name, bookId: book.id, base: book.original, local: book.data, remote: current.data, revision: current.revision, choices: {} });
        }
        if (this.session.draft.id !== draft.id) throw new Error(uiText('Reopen comparison for the current draft.'));
        const content = this.host.querySelector('.creator-content');
        content.replaceChildren(element('h3', '', 'Compare with your library'), element('p', '', 'Independent changes are combined. Choose which version to keep wherever both copies changed. Choosing a different creator name also updates it for your other Catelier drafts. This comparison saves nothing to your library.'));
        const draftChoices = [];
        const selectAll = button('Keep all draft changes', () => {
            for (const radio of draftChoices) {
                radio.checked = true;
                radio.dispatchEvent(new Event('change'));
            }
        });
        content.append(selectAll);
        for (const resource of resources) {
            const title = () => resource.bookId ? rendered(element('h4', '', resource.label)) : element('h4', '', resource.label);
            content.append(title());
            const compared = compareCreatorChanges(resource.base, resource.local, resource.remote);
            if (!compared.conflicts.length) content.append(element('p', 'creator-muted', 'No conflicting changes.'));
            for (const conflict of compared.conflicts) {
                const group = element('section', 'creator-review-item');
                const path = conflict.path.join(' / ');
                group.append(path ? rendered(element('h4', '', path)) : title());
                const radioName = crypto.randomUUID();
                for (const [key, label] of [['draft', 'Keep draft'], ['library', 'Keep library']]) {
                    const optionWrap = element('div', 'creator-conflict-option');
                    const pill = element('label', 'creator-choice-pill');
                    const radio = element('input'); radio.type = 'radio'; radio.name = radioName;
                    radio.addEventListener('change', () => {
                        resource.choices[conflict.id] = key;
                        for (const input of group.querySelectorAll('input')) input.checked = input === radio;
                    });
                    if (key === 'draft') draftChoices.push(radio);
                    pill.append(radio, document.createTextNode(label));
                    optionWrap.append(pill, element('pre', '', JSON.stringify(conflict[key], null, 2) ?? translate('(removed)')));
                    group.append(optionWrap);
                }
                content.append(group);
            }
        }
        selectAll.hidden = !draftChoices.length;
        content.append(button('Apply comparison to draft', () => this.run(async () => {
            if (JSON.stringify(this.session.draft) !== JSON.stringify(draft)) throw new Error(uiText('The draft changed during comparison. Compare again before applying.'));
            const merged = resources.map(resource => compareCreatorChanges(resource.base, resource.local, resource.remote, resource.choices));
            if (merged.some(item => item.conflicts.length)) throw new Error(uiText('Choose a version for every conflicting field.'));
            const { convertCharacterBook } = await import('../world-info.js');
            this.edit(next => {
                adoptCreatorComparedCard(next, merged[0].value, convertCharacterBook);
                next.additionalBooks = merged[1].value;
                if (source) next.source = { ...next.source, original: structuredClone(source.card), revision: source.revision, extraBooks: source.extraBooks };
                for (let index = 2; index < resources.length; index++) {
                    const resource = resources[index];
                    const book = next.books.find(item => item.id === resource.bookId);
                    book.data = merged[index].value; book.original = structuredClone(resource.remote); book.revision = resource.revision;
                }
            }, true, { shareCreator: true });
            this.status('Comparison applied to your draft. Review it before saving to the library.');
        }), true));
    }
}
