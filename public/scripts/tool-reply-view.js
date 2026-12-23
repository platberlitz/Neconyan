import { changeRowsForReader } from './chat-render-lifecycle/anchor.js';
import { findToolReplyGroups, toolFailure } from './tool-reply-groups.js';
import { getCurrentLocale, t, translate } from './i18n.js';
import { formatInterfaceCount } from './localization-format.js';

const membership = new WeakMap();
const originalOpen = new WeakMap();
const interrupted = new WeakMap();
let refresh;
let scheduleRefresh;
let nextId = 0;

// Stop can keep a partial with the same saved fields as a successful reply.
// Remember the attempt per swipe for as long as this chat object survives.
export function noteInterruptedToolReply(message) {
    if (!message) return;
    if (!interrupted.has(message)) interrupted.set(message, new Map());
    interrupted.get(message).set(message.swipe_id ?? 0, message.gen_started);
}

function isInterrupted(message) {
    const attempts = interrupted.get(message);
    return attempts?.has(message.swipe_id ?? 0) && attempts.get(message.swipe_id ?? 0) === message.gen_started;
}

// Media removal and block redraws can finish without a message event.
export function scheduleToolReplyUpdate(row) {
    if (membership.has(row)) scheduleRefresh?.();
}

export function refreshToolReplyGroups() {
    refresh?.();
}

export function revealToolReplyMember(row) {
    const group = membership.get(row);
    if (group && !group.expanded) expand(group, true, false);
}

function restorePanel(panel) {
    if (originalOpen.has(panel)) {
        panel.open = originalOpen.get(panel);
        originalOpen.delete(panel);
    }
}

// Deep Swipe sets display, visibility and pointer-events inline with !important.
// Its phone arrows are direct row children, outside the native response strip.
function syncSwipeArrows(row) {
    const folded = row.hasAttribute('data-tool-reply') && !row.hasAttribute('data-tool-final');
    for (const arrow of row.querySelectorAll(':scope > :is(.deep-swipe-right, .deep-swipe-left-outer, [data-tool-display])')) {
        if (folded && !arrow.hasAttribute('data-tool-display') && arrow.style.getPropertyPriority('display') === 'important') {
            arrow.dataset.toolDisplay = arrow.style.display;
            arrow.style.setProperty('display', 'none', 'important');
        } else if (!folded && arrow.hasAttribute('data-tool-display')) {
            arrow.style.setProperty('display', arrow.dataset.toolDisplay, 'important');
            delete arrow.dataset.toolDisplay;
        }
    }
}

/** Only the actual native panels temporarily opened by this view may change on a clone. */
export function stripToolReplyView(row, liveRow) {
    if (membership.has(liveRow)) {
        const copies = row.querySelectorAll('details');
        liveRow.querySelectorAll('details').forEach((panel, i) => {
            if (originalOpen.has(panel)) copies[i].open = originalOpen.get(panel);
        });
        // Screenshots render offscreen, including a first capture in expanded mode.
        for (const image of row.querySelectorAll('.mes_media_wrapper img.mes_img')) image.loading = 'eager';
    }
    row.querySelectorAll('.tool-reply-controls, .tool-reply-notice').forEach(node => node.remove());
    delete row.dataset.toolReply;
    delete row.dataset.toolCaption;
    delete row.dataset.toolFinal;
    syncSwipeArrows(row);
}

function parseArgument(value) {
    try { return JSON.parse(value); } catch { return value; }
}

function toolPanel(row, calls) {
    const text = row.querySelector('.mes_block > .mes_text');
    const details = text?.querySelector(':scope > details:only-child');
    const code = details?.querySelector(':scope > pre > code');
    const summary = details?.querySelector(':scope > summary:first-child');
    if (!code || !summary || !code.querySelector('.code-copy') || summary.children.length || details.children.length !== 2
        || code.parentElement.children.length !== 1 || code.parentElement.textContent.trim() !== code.textContent.trim()
        || details.textContent.trim() !== (summary.textContent + code.textContent).trim()
        || text.textContent.trim() !== details.textContent.trim()) return null;
    const names = new Map();
    for (const call of calls) {
        const label = call.displayName || call.name;
        names.set(label, (names.get(label) || 0) + 1);
    }
    const labels = [...names].map(([label, count]) => count > 1 ? label + ' (' + count + ')' : label);
    if (summary.textContent !== 'Tool calls: ' + labels.join(', ')) return null;
    const expected = calls.map(call => ({ ...call, parameters: parseArgument(call.parameters), result: parseArgument(call.result) }));
    try {
        return JSON.stringify(JSON.parse(code.textContent)) === JSON.stringify(expected) ? details : null;
    } catch { return null; }
}

function describe(rows, records, steps) {
    let head = -1, count = 0;
    const panels = [], kinds = [], captions = [];
    for (const [i, record] of records.entries()) {
        const row = rows[i];
        if (isInterrupted(record) || row.inert || row.matches('[data-roleplay-draft]')) return null;
        const calls = record.extra.tool_invocations;
        if (calls) {
            const panel = toolPanel(row, calls);
            if (!panel) return null;
            panels.push(panel);
            count += calls.length;
            kinds.push('hidden');
            continue;
        }
        const reasoning = row.querySelector('.mes_block > .mes_reasoning_details');
        if (record.extra.reasoning?.trim() && row.classList.contains('reasoning')
            && reasoning?.dataset.state !== 'hidden' && reasoning?.querySelector('.mes_reasoning')?.textContent.trim()) {
            panels.push(reasoning);
            count++;
        }
        if (record.extra.inline_image && record.mes === 'Generated image'
            && row.querySelector('.mes_block > .mes_text')?.textContent.trim() === record.mes) captions.push(i);
        if (!record.mes.trim() && !record.extra.media?.length) {
            kinds.push('hidden');
        } else if (head === -1) {
            head = i;
            kinds.push('head');
        } else {
            kinds.push(i === rows.length - 1 ? 'tail' : 'middle');
        }
    }
    if (head < 0 || !count || count > steps) return null;
    return { rows, records, panels, kinds, captions, head, count };
}

function button(className, label) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = className;
    node.textContent = label;
    return node;
}

function updateActions(group) {
    // Document only renders native actions on the last message. The same mounted
    // turn can lose that role on append and regain it after the next row is deleted.
    const historical = document.body.classList.contains('documentstyle') && !group.rows.at(-1).classList.contains('last_mes');
    const hidden = group.expanded || !group.canAct || historical;
    if (group.actions.hidden !== hidden) group.actions.hidden = hidden;
}

function paint(group, showDetails = false) {
    const { expanded, rows, panels, kinds, captions, toggle, count } = group;
    for (const [index, row] of rows.entries()) {
        if (expanded) {
            delete row.dataset.toolReply;
            delete row.dataset.toolCaption;
            delete row.dataset.toolFinal;
        } else {
            row.dataset.toolReply = kinds[index];
            if (index === rows.length - 1) row.dataset.toolFinal = '';
            if (captions.includes(index)) row.dataset.toolCaption = '';
        }
        syncSwipeArrows(row);
    }
    for (const panel of panels) {
        if (expanded && showDetails) {
            originalOpen.set(panel, panel.open);
            panel.open = true;
        } else restorePanel(panel);
    }
    toggle.textContent = expanded ? t`Hide steps` : formatInterfaceCount('tool_steps_hidden', count, { getCurrentLocale, translate });
    toggle.setAttribute('aria-expanded', String(expanded));
    updateActions(group);
}

function expand(group, expanded, showDetails = true) {
    if (group.expanded === expanded) return;
    changeRowsForReader(group.rows[0].parentElement, group.rows, () => {
        group.expanded = expanded;
        paint(group, showDetails);
    });
}

function focusControl(node) {
    if (!node) return;
    if (!node.hasAttribute('tabindex') && node.tabIndex < 0) {
        node.tabIndex = -1;
        node.addEventListener('blur', () => node.removeAttribute('tabindex'), { once: true });
    }
    node.focus({ preventScroll: true });
    const reveal = () => {
        if (document.activeElement === node) node.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    };
    reveal();
    // The chat's pending resize correction may finish on the next paint.
    requestAnimationFrame(() => requestAnimationFrame(reveal));
}

function firstAction(rows) {
    for (const row of rows) {
        for (const action of row.querySelectorAll('.mes_buttons .mes_button:not(.disabled, [disabled], [aria-disabled="true"])')) {
            if (action.getClientRects().length && getComputedStyle(action).visibility === 'visible') return action;
        }
    }
}

function mount(group, onNavigate) {
    const { rows, head, panels } = group;
    const block = rows[head].querySelector('.mes_block');
    group.expanded = false;
    // The Echo header can be temporarily clipped while a style switch settles.
    // Choose the actual visible action only after the rows are revealed.
    group.canAct = rows.some(row => row.querySelector('.mes_buttons .mes_button:not(.disabled, [disabled], [aria-disabled="true"])'));
    group.toggle = button('tool-reply-steps', '');
    group.actions = button('tool-reply-actions', t`Show message actions`);
    group.ids = panels.filter(panel => !panel.id);
    for (const panel of group.ids) panel.id = 'tool-reply-panel-' + ++nextId;
    group.toggle.setAttribute('aria-controls', panels.map(panel => panel.id).join(' '));
    group.toggle.addEventListener('click', () => {
        if (rows.some(row => row.matches('.is_editing, .is_reasoning_editing') || row.querySelector('.extraMesButtons:is(.expanded, .visible)'))) return;
        onNavigate();
        expand(group, !group.expanded);
        focusControl(group.expanded ? panels[0].querySelector('summary') : group.toggle);
    });
    group.actions.addEventListener('click', () => {
        onNavigate();
        expand(group, true, false);
        focusControl(firstAction(rows));
    });
    const controls = document.createElement('div');
    controls.className = 'tool-reply-controls';
    controls.append(group.toggle, group.actions);
    block.querySelector('.mes_reasoning_details').before(controls);
    group.arrows = new MutationObserver(changes => {
        for (const change of changes) syncSwipeArrows(change.target);
    });
    for (const row of rows) {
        membership.set(row, group);
        group.arrows.observe(row, { childList: true });
    }
    paint(group);
}

function unmount(group) {
    group.arrows.disconnect();
    for (const row of group.rows) {
        membership.delete(row);
        stripToolReplyView(row);
    }
    for (const panel of group.ids) panel.removeAttribute('id');
    group.panels.forEach(restorePanel);
}

function sameTurn(a, b) {
    return a && a.toggle.isConnected && a.count === b.count && a.head === b.head && a.rows.length === b.rows.length
        && a.rows.every((row, i) => row === b.rows[i] && a.records[i] === b.records[i])
        && a.panels.length === b.panels.length && a.panels.every((panel, i) => panel === b.panels[i])
        && String(a.captions) === String(b.captions) && String(a.kinds) === String(b.kinds);
}

function updateNotice(row, failure) {
    const existing = row.querySelector('.tool-reply-notice');
    if (!failure) return existing?.remove();
    const label = failure === 'declined' ? t`Image generation declined` : failure === 'cancelled' ? t`Image generation cancelled` : t`Tool call failed`;
    if (existing?.textContent === label) return;
    const notice = existing || document.createElement('div');
    notice.className = 'tool-reply-notice';
    notice.textContent = label;
    if (!existing) row.querySelector('.mes_block > .mes_text')?.before(notice);
}

export function initToolReplyGroups({ getChat, busy, deleting, onNavigate, eventSource, events }) {
    const chat = document.getElementById('chat'), shell = document.getElementById('sheld');
    const groups = new Set();
    const indices = new MutationObserver(schedule);
    const watched = new Set();
    let frame = 0, documentStyle = false;
    function schedule() {
        if (!frame) frame = requestAnimationFrame(reconcile);
    }
    function reconcile() {
        cancelAnimationFrame(frame);
        frame = 0;
        const body = document.body;
        const active = body.matches('.neconyan:not(.sbterm, .neco-own-surface)') && body.dataset.neconyanChatMode === 'roleplay'
            && shell.dataset.sbtwMode !== 'on' && shell.dataset.sbConversationMode !== 'on';
        const records = getChat();
        const rows = Array.from(chat.querySelectorAll(':scope > .mes[mesid]'));
        const current = new Set(rows);
        if (watched.size !== current.size || rows.some(row => !watched.has(row))) {
            indices.disconnect();
            watched.clear();
            for (const row of rows) {
                watched.add(row);
                indices.observe(row, { attributeFilter: ['mesid'] });
            }
        }
        const style = body.classList.contains('documentstyle');
        const remove = new Set(groups), add = [];
        const byId = new Map();
        for (const row of rows) {
            const id = Number(row.getAttribute('mesid'));
            byId.set(id, row);
            if (records[id]?.extra?.tool_invocations || row.querySelector('.tool-reply-notice')) updateNotice(row, active && toolFailure(records[id]));
        }
        if (active && !deleting() && rows.length) {
            const first = Number(rows[0].getAttribute('mesid')), last = Number(rows.at(-1).getAttribute('mesid'));
            // Never scan through an unmounted range after a jump or prune.
            if (last - first + 1 === rows.length && byId.size === rows.length) {
                for (const span of findToolReplyGroups(records, first, last)) {
                    const members = rows.slice(span.first - first, span.last - first + 1);
                    if (busy() && span.last === records.length - 1) continue;
                    if (!members.every((row, i) => row === byId.get(span.first + i) && (!i || row.previousElementSibling === members[i - 1]))) continue;
                    const candidate = describe(members, records.slice(span.first, span.last + 1), span.steps);
                    if (!candidate) continue;
                    const prior = membership.get(members[0]);
                    if (style === documentStyle && sameTurn(prior, candidate)) {
                        remove.delete(prior);
                        if (style) updateActions(prior);
                    } else if (!members.some(row => row.matches('.is_editing, .is_reasoning_editing') || row.querySelector('.extraMesButtons:is(.expanded, .visible)'))) add.push(candidate);
                }
            }
        }
        documentStyle = style;
        if (!remove.size && !add.length) return;
        const changed = [...remove, ...add].flatMap(group => group.rows);
        changeRowsForReader(chat, changed, () => {
            for (const group of remove) {
                unmount(group);
                groups.delete(group);
            }
            for (const group of add) {
                mount(group, onNavigate);
                groups.add(group);
            }
        }, { keepBottom: true });
    }
    refresh = reconcile;
    scheduleRefresh = schedule;
    new MutationObserver(schedule).observe(chat, { childList: true });
    const modes = new MutationObserver(schedule);
    modes.observe(document.body, { attributeFilter: ['class', 'data-neconyan-chat-mode', 'data-generating'] });
    modes.observe(shell, { attributeFilter: ['data-sbtw-mode', 'data-sb-conversation-mode'] });
    for (const event of [events.CHAT_CHANGED, events.MORE_MESSAGES_LOADED, events.MESSAGE_EDITED, events.MESSAGE_UPDATED,
        events.MESSAGE_DELETED, events.MESSAGE_SWIPED, events.MESSAGE_SWIPE_DELETED, events.MESSAGE_REASONING_EDITED,
        events.MESSAGE_REASONING_DELETED, events.MESSAGE_FILE_EMBEDDED, events.CHARACTER_MESSAGE_RENDERED,
        events.TOOL_CALLS_RENDERED, events.GENERATION_STARTED, events.GENERATION_STOPPED, events.GENERATION_ENDED]) {
        eventSource.on(event, schedule);
    }
    schedule();
}
