import { characters, saveSettingsDebounced } from '../../../script.js';
import { extension_settings } from '../../extensions.js';
import { t } from '../../i18n.js';
import { Popup, POPUP_TYPE } from '../../popup.js';
import { shownError } from '../../shown-error.js';
import { escapeHtml } from '../../utils.js';
import { FROM_LIBRARY, mapFromLibrary, mapToLibrary, similarRows } from './library-face-map.js';
import { personaExpressionFolder } from './persona-expressions.js';
import { copyLibrary, previewLibrary } from './sprite-draw-client.js';
import { defaultSpriteFolderName } from './sprite-folder.js';
import { EXPRESSION_POSES } from './sprite-prompts.js';

/** Sent on `document` after pictures reach a chat folder, so an open Expressions page can catch up. */
export const LIBRARY_COPIED_EVENT = 'neconyan:expressions-library-copied';

function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

/** The chat folder that belongs to a card or persona picked outside the Expressions page. */
export async function expressionFolderFor(kind, avatar, name) {
    if (kind === 'persona') return personaExpressionFolder(avatar);
    const key = avatar.replace(/\.[^/.]+$/, '');
    const override = extension_settings.expressionOverrides?.find(item => item.name === key);
    return override?.path || defaultSpriteFolderName(characters.find(item => item.avatar === avatar)?.name ?? name, avatar);
}

function resultText(result, toLibrary) {
    const place = toLibrary ? t`your Boxes & Kitties Library` : t`Character Expressions`;
    const parts = [result.copied === 1 ? t`Copied 1 picture to ${place}.` : t`Copied ${result.copied} pictures to ${place}.`];
    const same = result.kept + result.unchanged;
    if (same) parts.push(t`${same} already there and left alone.`);
    if (result.skipped.length) {
        const reasons = result.skipped.map(item => `${toLibrary ? item.label : item.face} (${item.reason})`).join(', ');
        parts.push(t`${result.skipped.length} could not be copied: ${reasons}.`);
    }
    return parts.join(' ');
}

/**
 * Opens the copy screen and resolves to the line to show on the page behind it, or '' when nothing was copied.
 * @param {object} options
 * @param {'to-library'|'from-library'} options.direction
 * @param {'character'|'persona'} options.kind
 * @param {string} options.avatar
 * @param {string} options.name
 * @param {string} [options.folder] Chat folder, worked out from the avatar when left out
 * @param {string} [options.picture]
 * @returns {Promise<string>}
 */
export async function openLibraryCopy({ direction, kind, avatar, name, folder, picture }) {
    const settings = extension_settings.expressions;
    const toLibrary = direction === 'to-library';
    const owner = { kind, avatar, name: name.slice(0, 120) };
    const labels = [...new Set([...Object.keys(EXPRESSION_POSES), ...(settings.custom ?? [])])];
    const target = folder ?? await expressionFolderFor(kind, avatar, name);
    const preview = await previewLibrary({ name: target, owner, labels });

    const chat = new Map(preview.expressions.map(item => [item.label, item]));
    const copyable = preview.expressions.filter(item => item.copyable).map(item => item.label);
    const library = new Map(preview.faces.map(item => [item.face, item]));
    const rows = toLibrary ? mapToLibrary(copyable) : mapFromLibrary([...library.keys()], labels);
    let replace = false;
    let similar = false;
    let working = false;
    let outcome = '';

    const root = el('div', 'expression_copy');
    const heading = el('h3', 'expression_copy_title', toLibrary ? t`Copy to Boxes & Kitties Library` : t`Copy from Boxes & Kitties Library`);
    const intro = el('p', 'expression_copy_quiet', t`Chat has 28 moods, the tabletop has 14 faces. Check which picture goes where, then copy.`);

    const who = el('div', 'expression_copy_who');
    if (picture) {
        const image = el('img', 'expression_copy_avatar');
        image.src = picture;
        image.alt = '';
        who.append(image);
    }
    const whoText = el('div');
    const whoName = el('strong', '', name);
    whoName.dataset.i18nIgnore = 'true';
    whoText.append(whoName, el('small', 'expression_copy_quiet', [
        kind === 'persona' ? t`Persona` : t`Chat character`,
        t`${chat.size} chat pictures`,
        t`${library.size} Library pictures`,
    ].join(' · ')));
    who.append(whoText);

    const list = el('div', 'expression_copy_rows');
    const views = rows.map(row => {
        const item = el('div', 'expression_copy_row');
        const thumb = el('span', 'expression_copy_thumb');
        const picker = el('select', 'text_pole expression_copy_picker');
        const arrow = el('i', 'fa-solid fa-arrow-right expression_copy_arrow');
        arrow.setAttribute('aria-hidden', 'true');
        const face = el('span', 'expression_copy_name', row.face);
        const badge = el('span', 'expression_copy_badge');
        if (toLibrary) {
            picker.setAttribute('aria-label', t`Picture for ${row.face}`);
            picker.append(new Option(t`Do not copy`, ''), ...copyable.map(label => new Option(label, label)));
            item.append(thumb, picker, arrow, face, badge);
        } else {
            picker.setAttribute('aria-label', t`Chat expression for ${row.face}`);
            picker.append(new Option(t`Do not copy`, ''), ...labels.map(label => new Option(label, label)));
            if (!FROM_LIBRARY[row.face] && !labels.includes(row.face)) {
                picker.append(new Option(t`New custom expression '${row.face}'`, row.face));
            }
            item.append(thumb, face, arrow, picker, badge);
        }
        picker.value = row.label;
        picker.addEventListener('change', () => {
            row.label = picker.value;
            // Two Library pictures cannot land on one mood, so the latest choice wins.
            if (!toLibrary && row.label) {
                for (const other of rows) if (other !== row && other.label === row.label) other.label = '';
            }
            render();
        });
        list.append(item);
        return { row, item, thumb, picker, badge };
    });

    const check = (text, change) => {
        const label = el('label', 'checkbox_label expression_copy_check');
        const input = el('input');
        input.type = 'checkbox';
        input.addEventListener('change', () => { change(input.checked); render(); });
        label.append(input, el('span', '', text));
        return { label, input };
    };
    const replaceBox = check(t`Replace pictures that are already there`, value => { replace = value; });
    const similarBox = check(t`Also fill similar moods that have no picture yet`, value => { similar = value; });
    const left = el('p', 'expression_copy_quiet');
    const summary = el('p', 'expression_copy_summary');
    summary.setAttribute('role', 'status');
    const failure = el('p', 'expression_copy_error');
    failure.setAttribute('role', 'alert');
    failure.hidden = true;
    const actions = el('div', 'expression_copy_actions');
    const cancel = el('button', 'menu_button expression_copy_cancel', t`Cancel`);
    const submit = el('button', 'menu_button menu_button_primary expression_copy_submit');
    cancel.type = submit.type = 'button';
    actions.append(cancel, submit);

    root.append(heading, intro, who);
    if (toLibrary && settings.agentSpriteFraming !== 'full_body' && copyable.length) {
        root.append(el('p', 'expression_copy_note', t`These are bust pictures. Boxes & Kitties tables are drawn for full figures, so they will show from the chest up.`));
    }
    if (rows.length) root.append(list, replaceBox.label);
    if (!toLibrary && rows.length) root.append(similarBox.label);
    root.append(left, summary, failure, actions);

    const exists = row => toLibrary ? library.has(row.face) : chat.has(row.label);

    function plan() {
        const chosen = rows.filter(row => row.label);
        const extra = similar && !toLibrary ? similarRows(chosen, [...chat.keys()]) : [];
        const replaced = replace ? chosen.filter(exists).length : 0;
        const kept = replace ? 0 : chosen.filter(exists).length;
        return { chosen, replaced, kept, empty: rows.length - chosen.length, total: chosen.length - kept + extra.length };
    }

    function render() {
        for (const { row, item, thumb, picker, badge } of views) {
            picker.value = row.label;
            picker.disabled = working;
            const src = toLibrary ? chat.get(row.label)?.path : library.get(row.face)?.url;
            const image = thumb.querySelector('img');
            if (!src) thumb.replaceChildren();
            else if (image?.getAttribute('src') !== src) {
                const next = el('img');
                next.alt = '';
                next.src = src;
                thumb.replaceChildren(next);
            }
            const state = !row.label ? 'none' : !exists(row) ? 'new' : replace ? 'replace' : 'kept';
            item.dataset.state = state;
            badge.textContent = { none: t`Not copied`, new: t`New`, replace: t`Replaces a picture`, kept: t`Kept` }[state];
        }
        const now = plan();
        const lines = [];
        if (!rows.length) lines.push(t`There are no Library pictures to copy yet. Make some in the Boxes & Kitties Workshop first.`);
        else {
            lines.push(now.total === 1 ? t`Copies 1 picture.` : t`Copies ${now.total} pictures.`);
            if (now.kept) lines.push(now.kept === 1 ? t`Keeps 1 that is already there.` : t`Keeps ${now.kept} that are already there.`);
            if (now.empty) {
                lines.push(toLibrary
                    ? now.empty === 1 ? t`1 face has no picture to copy.` : t`${now.empty} faces have no picture to copy.`
                    : now.empty === 1 ? t`1 Library picture is not copied.` : t`${now.empty} Library pictures are not copied.`);
            }
        }
        const text = lines.join(' ');
        if (summary.textContent !== text) summary.textContent = text;

        const notes = [];
        if (toLibrary) {
            const used = new Set(rows.map(row => row.label));
            const unused = copyable.filter(label => !used.has(label));
            if (unused.length) notes.push(t`Left out, because no face above uses them: ${unused.join(', ')}.`);
            const refused = preview.expressions.filter(item => !item.copyable);
            if (refused.length) notes.push(t`Cannot be copied: ${refused.map(item => `${item.label} (${item.reason})`).join(', ')}.`);
        }
        left.textContent = notes.join(' ');
        left.hidden = !notes.length;
        submit.textContent = working ? t`Copying...` : now.total === 1 ? t`Copy 1 picture` : t`Copy ${now.total} pictures`;
        submit.disabled = working || !now.total;
        cancel.disabled = replaceBox.input.disabled = similarBox.input.disabled = working;
    }

    const popup = new Popup(root, POPUP_TYPE.DISPLAY, '', { wide: true, allowVerticalScrolling: true, onClosing: () => !working });
    popup.dlg.classList.add('expression_copy_dialog');
    popup.dlg.setAttribute('aria-label', heading.textContent);

    cancel.addEventListener('click', () => popup.completeCancelled());
    submit.addEventListener('click', async () => {
        if (working) return;
        const { chosen, replaced } = plan();
        if (replaced) {
            const question = replaced === 1 ? t`Replace 1 picture of ${name}?` : t`Replace ${replaced} pictures of ${name}?`;
            const sure = await Popup.show.confirm(escapeHtml(question), t`The old pictures are deleted. This cannot be undone.`, { okButton: t`Replace`, cancelButton: t`Cancel` });
            if (!sure) return;
        }
        working = true;
        failure.hidden = true;
        render();
        try {
            const result = await copyLibrary({
                name: target, owner, direction, replace, fillSimilar: similar && !toLibrary,
                map: chosen.map(({ face, label }) => ({ face, label })),
            });
            if (!toLibrary) {
                const skipped = new Set(result.skipped.map(item => item.label));
                const added = chosen.map(row => row.label).filter(label => !labels.includes(label) && !skipped.has(label));
                if (added.length) {
                    settings.custom = [...(settings.custom ?? []), ...added];
                    saveSettingsDebounced();
                }
                document.dispatchEvent(new CustomEvent(LIBRARY_COPIED_EVENT, { detail: { folder: target, added } }));
            }
            outcome = resultText(result, toLibrary);
            working = false;
            await popup.completeAffirmative();
        } catch (error) {
            working = false;
            failure.textContent = shownError(error);
            failure.hidden = false;
            render();
        }
    });

    render();
    await popup.show();
    return outcome;
}
