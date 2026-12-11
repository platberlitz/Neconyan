import { element, textField } from './fields.js';
import { keepCreatorPlace } from './viewport.js';
import { renderCreatorWebSources } from './web-search.js';

const LIVE_REPLY = '[data-creator-live-reply]';
const LIVE_SOURCES = '[data-creator-live-sources]';

const sourcesPanel = metadata => {
    const node = renderCreatorWebSources(metadata);
    node.dataset.creatorLiveSources = '';
    return node;
};

/** Ephemeral output, never written into the draft or used as a proposal before completion. */
export function renderCreatorLiveReply(workspace, main) {
    main.querySelector(LIVE_REPLY)?.remove();
    const reply = workspace.liveReply;
    if (!reply || reply.draftId !== workspace.session.draft?.id) return;
    const panel = element('details', 'creator-fieldset');
    panel.dataset.creatorLiveReply = '';
    panel.open = true;
    panel.append(element('summary', '', 'Live model output'));
    const status = element('p', 'creator-muted', reply.status);
    status.dataset.creatorLiveStatus = '';
    status.setAttribute('role', 'status');
    status.toggleAttribute('data-i18n-ignore', Boolean(reply.statusRendered));
    panel.append(status);
    if (reply.webSearch) panel.append(sourcesPanel(reply.webSearch));
    for (const [key, label] of [['reasoning', 'Model reasoning'], ['text', 'Model reply']]) {
        const field = textField(label, reply[key], () => {}, { rows: key === 'text' ? 8 : 4 });
        const input = field.querySelector('textarea');
        input.readOnly = true;
        input.dataset.creatorLiveField = key;
        field.hidden = key === 'reasoning' && !reply.reasoning;
        panel.append(field);
    }
    // Streaming output leads the section so it stays visible while the model writes.
    main.prepend(panel);
}

/** `statusRendered` marks a status that is already translated and may hold a name. It lasts until the next status. */
export function updateCreatorLiveReply(workspace, change) {
    if (change.draftId) workspace.liveReply = { ...change };
    else if (workspace.liveReply) Object.assign(workspace.liveReply, change.status === undefined ? {} : { statusRendered: false }, change);
    const reply = workspace.liveReply;
    if (!reply || reply.draftId !== workspace.session.draft?.id) return;
    const main = workspace.host?.querySelector('.creator-content');
    if (!main) return;
    // The panel opens above the control that started the request, so the reader stays where they were.
    keepCreatorPlace(main, LIVE_REPLY, () => {
        if (!main.querySelector(LIVE_REPLY)) renderCreatorLiveReply(workspace, main);
        const status = main.querySelector('[data-creator-live-status]');
        status.toggleAttribute('data-i18n-ignore', Boolean(reply.statusRendered));
        status.textContent = reply.status;
        if (change.webSearch !== undefined) {
            main.querySelector(LIVE_SOURCES)?.remove();
            if (reply.webSearch) status.after(sourcesPanel(reply.webSearch));
        }
        for (const input of main.querySelectorAll('[data-creator-live-field]')) {
            const following = input.scrollTop + input.clientHeight >= input.scrollHeight - 24;
            input.value = reply[input.dataset.creatorLiveField] || '';
            input.closest('.creator-field').hidden = input.dataset.creatorLiveField === 'reasoning' && !input.value;
            if (following) input.scrollTop = input.scrollHeight;
            input.dispatchEvent(new Event('creator-output'));
        }
    });
}

/** A new request starts without the previous output, and the page does not move when it goes. */
export function clearCreatorLiveReply(workspace) {
    workspace.liveReply = null;
    const panel = workspace.host?.querySelector(LIVE_REPLY);
    if (panel) keepCreatorPlace(panel.parentElement, LIVE_REPLY, () => panel.remove());
}
