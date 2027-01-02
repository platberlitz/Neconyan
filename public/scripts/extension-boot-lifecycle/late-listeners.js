import { callerStack } from '../startup-gate.js';

/**
 * Notes which listeners of one event are added by extensions that are still loading. Others that are
 * added meanwhile, such as the app's own, are left out.
 * @param {object} emitter
 * @param {string} event
 * @param {string[]} folders Path of each extension
 * @returns {(folder: string) => Function[]} Gives an extension's listeners and stops watching it
 */
export function watchLateListeners(emitter, event, folders) {
    const added = new Map(folders.map(folder => [folder, new Set()]));
    const methods = ['on', 'makeFirst', 'makeLast'];
    for (const method of methods) {
        const original = emitter[method];
        emitter[method] = function (name, listener) {
            if (name === event && added.size) {
                const stack = callerStack();
                for (const [folder, listeners] of added) {
                    if (stack.includes(folder)) listeners.add(listener);
                }
            }
            return original.apply(this, arguments);
        };
    }
    return folder => {
        const listeners = [...added.get(folder) ?? []];
        added.delete(folder);
        return listeners.filter(listener => emitter.events[event]?.includes(listener));
    };
}
