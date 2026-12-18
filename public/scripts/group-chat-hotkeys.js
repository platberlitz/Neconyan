/**
 * Group bar shortcuts. Alt with a digit switches browser tabs on Linux, and Alt+E, Alt+F,
 * Alt+D and the Firefox menu letters are taken, so the bar uses Alt+C, Alt+L and Alt+W.
 */
export const GROUP_BAR_HOTKEYS = Object.freeze({
    KeyC: 'cast',
    KeyL: 'talk',
    KeyW: 'scene',
});

export const GROUP_BAR_HOTKEY_LABELS = Object.freeze({
    cast: 'Alt+C',
    talk: 'Alt+L',
    scene: 'Alt+W',
});

/**
 * @param {Pick<KeyboardEvent, 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing' | 'repeat'>} event
 * @returns {'' | 'cast' | 'talk' | 'scene'}
 */
export function matchGroupBarHotkey(event) {
    if (!event || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing || event.repeat) {
        return '';
    }
    return GROUP_BAR_HOTKEYS[event.code] || '';
}
