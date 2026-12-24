/** Chat-side Mewmory controls: what each reply used, off-the-record messages and the message menu entry. */
import { formatLocaleSlots } from '../localization-format.js';

export const MEWMORY_OFF_RECORD_KEY = 'mewmory_off_record';
export const MEWMORY_RECALL_LIMIT = 40;

/** Reduces a recall inspection to what a reply keeps: the memory ids it used and how many original passages came along. */
export function recallSummary(inspection, now = Date.now()) {
    const selected = inspection?.retrieval?.selected;
    if (!Array.isArray(selected)) return null;
    const ids = selected.filter(id => typeof id === 'string' && id);
    const records = [...new Set(ids.filter(id => !id.startsWith('source:')))].slice(0, MEWMORY_RECALL_LIMIT);
    const cued = new Set(Array.isArray(inspection.cuePromiseIds) ? inspection.cuePromiseIds : []);
    const promises = records.filter(id => cued.has(id)).length;
    const summary = { at: now, records, passages: ids.filter(id => id.startsWith('source:')).length };
    if (promises) {
        summary.promises = promises;
        summary.promiseCountVersion = 2;
    }
    return summary;
}

/** Older replies counted every pinned memory as a promise and cannot establish a cue match. */
export function recallPromiseCount(recall) {
    if (recall?.promiseCountVersion !== 2 || !Number.isSafeInteger(recall.promises) || !Array.isArray(recall.records)) return 0;
    return Math.max(0, Math.min(recall.promises, recall.records.length));
}

/** Writes the recall summary and the off-the-record flag onto a message and its current swipe. */
export function stampMessage(message, { summary, offRecord = false } = {}) {
    if (!message || typeof message !== 'object') return false;
    const swipe = Array.isArray(message.swipe_info) ? message.swipe_info[message.swipe_id ?? 0] : null;
    let changed = false;
    for (const holder of [message, swipe]) {
        if (!holder || typeof holder !== 'object') continue;
        if (!summary && !offRecord && !(summary === null && holder.extra?.mewmoryRecall)) continue;
        const next = { ...holder.extra };
        if (summary) next.mewmoryRecall = summary;
        else if (summary === null) delete next.mewmoryRecall;
        if (offRecord) next.mewmoryExclude = true;
        holder.extra = next;
        changed = true;
    }
    return changed;
}

/** Clears the off-the-record flag from a message and every swipe, so Mewmory reads it again. */
export function putBackOnRecord(message) {
    if (!message || typeof message !== 'object') return false;
    let changed = false;
    for (const holder of [message, ...(Array.isArray(message.swipe_info) ? message.swipe_info : [])]) {
        if (holder?.extra?.mewmoryExclude) {
            holder.extra = { ...holder.extra };
            delete holder.extra.mewmoryExclude;
            changed = true;
        }
    }
    return changed;
}

/** What the chips under a message should say, or null when it needs none. */
export function messageChips(message) {
    if (!message || (message.is_system && !message.extra?.mewmoryKeepHidden)) return null;
    const recall = message.extra?.mewmoryRecall;
    const used = Array.isArray(recall?.records) ? recall.records.length : 0;
    const passages = Number.isSafeInteger(recall?.passages) ? recall.passages : 0;
    const promises = recallPromiseCount(recall);
    const offRecord = message.extra?.mewmoryExclude === true;
    if (!used && !passages && !offRecord) return null;
    return { used, passages, promises, offRecord };
}

export function usedLabel({ used, passages, promises = 0 }, translate = text => text) {
    if (used) {
        const label = formatLocaleSlots(used === 1
            ? translate('Used ${0} memory', 'scoped.mewmory.used_memory_one')
            : translate('Used ${0} memories', 'scoped.mewmory.used_memory_many'), used);
        if (!promises) return label;
        const promiseCount = formatLocaleSlots(promises === 1
            ? translate('${0} promise', 'scoped.mewmory.used_promise_one')
            : translate('${0} promises', 'scoped.mewmory.used_promise_many'), promises);
        return [label, promiseCount].join(' · ');
    }
    return formatLocaleSlots(passages === 1
        ? translate('Used ${0} earlier passage', 'scoped.mewmory.used_passage_one')
        : translate('Used ${0} earlier passages', 'scoped.mewmory.used_passage_many'), passages);
}

function chipButton(label, icon, kind) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'mewmory-chip';
    chip.dataset.mewmoryChip = kind;
    const glyph = document.createElement('i');
    glyph.className = 'fa-solid ' + icon;
    glyph.setAttribute('aria-hidden', 'true');
    chip.append(glyph, document.createTextNode(label));
    return chip;
}

/** Adds, updates or removes the chip row of one rendered message. */
export function decorateMessage(element, message, translate = text => text) {
    const block = element?.querySelector('.mes_block');
    if (!block) return;
    const chips = messageChips(message);
    let row = block.querySelector(':scope > .mewmory-chips');
    if (!chips) {
        row?.remove();
        return;
    }
    const signature = JSON.stringify(chips);
    if (row?.dataset.signature === signature) return;
    if (!row) {
        row = document.createElement('div');
        row.className = 'mewmory-chips';
        const bias = block.querySelector(':scope > .mes_bias');
        if (bias) bias.before(row);
        else block.append(row);
    }
    row.dataset.signature = signature;
    row.replaceChildren();
    if (chips.used || chips.passages) {
        const chip = chipButton(usedLabel(chips, translate), 'fa-brain', 'used');
        chip.setAttribute('data-i18n-ignore', '');
        chip.title = translate('See which memories Mewmory gave this reply');
        row.append(chip);
    }
    if (chips.offRecord) {
        const chip = chipButton(translate('Off the record'), 'fa-eye-slash', 'off-record');
        chip.title = translate('Mewmory does not read this message');
        row.append(chip);
    }
}

/** Reconciles every rendered message with its chat entry. */
export function decorateMessages(chatElement, messages, translate) {
    if (!chatElement || !Array.isArray(messages)) return;
    for (const element of chatElement.querySelectorAll('.mes[mesid]')) {
        decorateMessage(element, messages[Number(element.getAttribute('mesid'))], translate);
    }
}
