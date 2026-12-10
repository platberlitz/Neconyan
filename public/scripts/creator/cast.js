import { characters, getThumbnailUrl } from '../../script.js';
import { CHARACTER_CAST_EXTENSION_KEY } from '../character-cast.js';
import { editCastValue, mountCastEditor } from '../character-cast-editor.js';
import { translate } from '../i18n.js';
import { commitTextInput, element } from './fields.js';

/**
 * Write a cast edit into a draft copy. An empty cast leaves no key behind.
 * @param {object} next Draft being edited.
 * @param {(members: object[]) => void} mutate
 */
export function applyCreatorCastEdit(next, mutate) {
    const data = next.card.data;
    if (!data.extensions || typeof data.extensions !== 'object' || Array.isArray(data.extensions)) data.extensions = {};
    const value = editCastValue(data.extensions[CHARACTER_CAST_EXTENSION_KEY], mutate);
    if (value) data.extensions[CHARACTER_CAST_EXTENSION_KEY] = value;
    else delete data.extensions[CHARACTER_CAST_EXTENSION_KEY];
}

/**
 * The Cast section in Identity. Adding, removing, moving and linking redraw the draft;
 * names and aliases commit as they are typed, like every other Catelier text field.
 * @param {object} workspace CreatorWorkspace
 * @param {HTMLElement} main
 * @param {HTMLInputElement|HTMLTextAreaElement|null} [nameInput] Name field, so the cast suggestion follows it.
 * @param {typeof mountCastEditor} [mount]
 */
export function renderCreatorCast(workspace, main, nameInput = null, mount = mountCastEditor) {
    const root = element('div', 'creator-field creator-cast');
    const editor = mount(root, {
        scope: 'catelier',
        read: () => {
            const draft = workspace.session.draft;
            return {
                value: draft.card.data.extensions?.[CHARACTER_CAST_EXTENSION_KEY] ?? null,
                cardName: String(draft.card.data.name ?? ''),
                selfAvatar: draft.source?.avatar ?? null,
            };
        },
        characters: () => characters,
        thumbnail: avatar => getThumbnailUrl('avatar', avatar),
        translate: (text, key) => translate(text, key),
        change: mutate => workspace.edit(next => applyCreatorCastEdit(next, mutate), true),
        bindText: (input, apply) => commitTextInput(input, value => workspace.edit(next => applyCreatorCastEdit(next, members => apply(members, value)))),
    });
    nameInput?.addEventListener('input', () => {
        if (root.isConnected && !root.querySelector('.nn-cast-member')) editor.render();
    });
    main.append(root);
    return root;
}
