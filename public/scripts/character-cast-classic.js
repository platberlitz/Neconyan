import { CHARACTER_CAST_EXTENSION_KEY, normalizeCharacterCast } from './character-cast.js';
import { editCastValue, mountCastEditor } from './character-cast-editor.js';

export const CLASSIC_CAST_SAVE_DELAY = 500;

/**
 * The Cast section of the Classic Character Editor. Saved cards write through
 * `writeField` (merge-attributes) half a second after the last change; the create form keeps
 * the cast in `create_save.extensions` so it is sent with the new card.
 *
 * @param {object} options
 * @param {HTMLElement} options.root
 * @param {() => object[]} options.getCharacters
 * @param {() => { extensions?: object }} options.getCreateSave
 * @param {() => string} options.getCardName Name typed in Display name.
 * @param {(avatar: string) => string} options.thumbnail
 * @param {(chid: number, key: string, value: unknown) => Promise<unknown>} options.writeField
 * @param {string} options.unsetValue
 * @param {(text: string, key?: string) => string} [options.translate]
 * @param {number} [options.saveDelay]
 * @param {typeof mountCastEditor} [options.mount]
 */
export function createClassicCastEditor({ root, getCharacters, getCreateSave, getCardName, thumbnail, writeField, unsetValue, translate, saveDelay = CLASSIC_CAST_SAVE_DELAY, mount = mountCastEditor }) {
    /** @type {{ mode: 'none'|'edit'|'create', avatar: string|null, value: unknown, dirty: boolean, timer: ReturnType<typeof setTimeout>|null, saving: Promise<void>|null }} */
    const state = { mode: 'none', avatar: null, value: null, dirty: false, timer: null, saving: null };
    /** Whether focus is inside the Cast section. */
    const working = () => root.contains(globalThis.document?.activeElement ?? null);

    function persistCreate() {
        const save = getCreateSave();
        save.extensions ??= {};
        if (state.value) save.extensions[CHARACTER_CAST_EXTENSION_KEY] = structuredClone(state.value);
        else delete save.extensions[CHARACTER_CAST_EXTENSION_KEY];
    }

    /** Write any pending change for the card it was made on, even if another card is open now. */
    function flush() {
        if (state.timer) clearTimeout(state.timer);
        state.timer = null;
        if (!state.dirty || state.mode !== 'edit' || !state.avatar) return state.saving ?? Promise.resolve();
        state.dirty = false;
        const avatar = state.avatar;
        const value = normalizeCharacterCast(state.value, { selfAvatar: avatar });
        const previous = state.saving ?? Promise.resolve();
        const saving = previous.then(async () => {
            const chid = getCharacters().findIndex(card => card?.avatar === avatar);
            if (chid < 0) return;
            await writeField(chid, CHARACTER_CAST_EXTENSION_KEY, value ?? unsetValue);
        }).catch(error => console.error('Could not save the cast', error)).finally(() => {
            if (state.saving === saving) state.saving = null;
        });
        state.saving = saving;
        return saving;
    }

    function change(mutate) {
        if (state.mode === 'none') return false;
        state.value = editCastValue(state.value, mutate);
        if (state.mode === 'create') {
            persistCreate();
            return true;
        }
        state.dirty = true;
        if (state.timer) clearTimeout(state.timer);
        state.timer = setTimeout(() => void flush(), saveDelay);
        return true;
    }

    const editor = mount(root, {
        scope: 'classic',
        read: () => ({ value: state.value, cardName: getCardName(), selfAvatar: state.mode === 'edit' ? state.avatar : null }),
        characters: getCharacters,
        thumbnail,
        translate,
        change,
        bindText: (input, apply) => {
            input.addEventListener('input', () => change(members => apply(members, input.value)));
            input.addEventListener('change', () => void flush());
        },
    });

    return {
        /** Show the cast of a saved card. */
        showCard(chid) {
            const character = getCharacters()[chid];
            const avatar = character?.avatar ?? null;
            const same = state.mode === 'edit' && state.avatar === avatar;
            const stored = character?.data?.extensions?.[CHARACTER_CAST_EXTENSION_KEY] ?? null;
            const saved = value => JSON.stringify(normalizeCharacterCast(value, { selfAvatar: avatar }));
            // Other tools reselect the open card: keep unsaved edits, blank rows and the row,
            // menu or picker someone is using unless the saved cast really changed.
            if (same && (state.dirty || saved(state.value) === saved(stored))) {
                if (!working()) {
                    editor.close();
                    editor.render();
                }
                return;
            }
            if (!same) void flush();
            state.value = structuredClone(stored);
            state.mode = avatar ? 'edit' : 'none';
            state.avatar = avatar;
            editor.close();
            editor.render();
        },
        /** Show the cast being prepared for a new card. */
        showCreate() {
            void flush();
            state.mode = 'create';
            state.avatar = null;
            state.value = structuredClone(getCreateSave().extensions?.[CHARACTER_CAST_EXTENSION_KEY] ?? null);
            editor.close();
            editor.render();
        },
        /** Redraw, for example after Display name changed while the cast is still empty. */
        refresh() {
            if (!working()) editor.render();
        },
        flush,
        get value() { return state.value; },
    };
}
