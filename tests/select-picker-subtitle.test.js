import { describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    localizeMessage: text => text,
    t: (strings, ...values) => String.raw({ raw: strings }, ...values),
}));
jest.unstable_mockModule('../public/scripts/ui-motion.js', () => ({
    revealUi: () => {},
    setUiVisibility: () => {},
}));

const { syncSelectPickerSubtitle } = await import('../public/scripts/select-picker.js');

function createHarness() {
    const children = [];
    const titles = {
        children,
        append(...nodes) {
            children.push(...nodes);
        },
    };
    const createNode = jest.fn(text => {
        let content = text;
        const setText = jest.fn(value => {
            content = value;
        });
        const node = {
            get textContent() {
                return content;
            },
            set textContent(value) {
                setText(value);
            },
            setText,
            remove: jest.fn(() => {
                const index = children.indexOf(node);
                if (index !== -1) children.splice(index, 1);
            }),
        };
        return node;
    });
    return { parts: { titles, subtitle: null }, titles, createNode };
}

describe('syncSelectPickerSubtitle', () => {
    test('ignores missing parts or titles container', () => {
        expect(() => syncSelectPickerSubtitle(null, '3 library lorebooks')).not.toThrow();
        expect(() => syncSelectPickerSubtitle({}, '3 library lorebooks')).not.toThrow();
    });

    test('leaves subtitle null and appends nothing when starting empty', () => {
        const { parts, titles, createNode } = createHarness();
        syncSelectPickerSubtitle(parts, '', createNode);
        expect(parts.subtitle).toBeNull();
        expect(titles.children).toHaveLength(0);
        expect(createNode).not.toHaveBeenCalled();
    });

    test('creates, preserves, updates in place, and removes subtitle across transitions', () => {
        const { parts, titles, createNode } = createHarness();

        syncSelectPickerSubtitle(parts, '', createNode);
        syncSelectPickerSubtitle(parts, '3 library lorebooks', createNode);
        const firstNode = parts.subtitle;
        expect(createNode).toHaveBeenCalledTimes(1);
        expect(titles.children).toEqual([firstNode]);
        expect(firstNode.textContent).toBe('3 library lorebooks');

        syncSelectPickerSubtitle(parts, '3 library lorebooks', createNode);
        expect(createNode).toHaveBeenCalledTimes(1);
        expect(parts.subtitle).toBe(firstNode);
        expect(firstNode.setText).not.toHaveBeenCalled();
        expect(titles.children).toEqual([firstNode]);

        syncSelectPickerSubtitle(parts, '2 library lorebooks', createNode);
        expect(createNode).toHaveBeenCalledTimes(1);
        expect(parts.subtitle).toBe(firstNode);
        expect(firstNode.setText).toHaveBeenCalledTimes(1);
        expect(firstNode.textContent).toBe('2 library lorebooks');
        expect(titles.children).toEqual([firstNode]);

        syncSelectPickerSubtitle(parts, '', createNode);
        expect(firstNode.remove).toHaveBeenCalledTimes(1);
        expect(parts.subtitle).toBeNull();
        expect(titles.children).toHaveLength(0);

        syncSelectPickerSubtitle(parts, '1 library lorebook', createNode);
        const secondNode = parts.subtitle;
        expect(createNode).toHaveBeenCalledTimes(2);
        expect(titles.children).toEqual([secondNode]);
        syncSelectPickerSubtitle(parts, undefined, createNode);
        expect(secondNode.remove).toHaveBeenCalledTimes(1);
        expect(parts.subtitle).toBeNull();
        expect(titles.children).toHaveLength(0);
    });
});
