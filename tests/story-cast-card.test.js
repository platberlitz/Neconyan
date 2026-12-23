import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const PRIVATE = 'PRIVATE NOTE SENTINEL';
const state = {};
class Popup {
    constructor(body) {
        state.asked.push(body);
    }
    async show() {
        return state.answer;
    }
}
const node = (tag, className = '', text = '', attrs = {}) => ({
    tag, className, text, attrs, children: [], checked: false,
    append(...items) {
        this.children.push(...items);
    },
});
const flat = (item) => [item, ...item.children.flatMap(flat)];
const words = () => flat(state.asked.at(-1)).map((item) => item.text).filter(Boolean).join('\n');

jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ t: (parts, ...values) => String.raw({ raw: parts }, ...values) }));
jest.unstable_mockModule('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/dom.js', () => ({ h: node }));
jest.unstable_mockModule('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js', () => ({
    ctx: () => ({ characters: state.characters, Popup, POPUP_TYPE: { CONFIRM: 2 }, POPUP_RESULT: { AFFIRMATIVE: 1 } }),
}));
jest.unstable_mockModule('../public/scripts/neconyan-character-create.js', () => ({
    saveCharacterDraft: async (draft) => {
        state.sent.push(draft);
        if (state.error) throw state.error;
        return { refreshFailed: state.refreshFailed };
    },
}));
const { cardDraft, saveAsCard } = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/cast-card.js');

const fran = Object.freeze({
    id: 'p1', name: 'Fran', aliases: ['the keeper'], role: 'Lighthouse keeper', looks: '', personality: 'Dry', wants: 'Quiet', voice: 'Short words',
    relationships: '', secret: 'She put the lamp out.', privateNotes: PRIVATE, presence: 'off', loreUid: 3, source: 'me',
});

beforeEach(() => {
    Object.assign(state, { asked: [], sent: [], answer: 1, characters: [], error: null, refreshFailed: false });
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('a person as a character card', () => {
    it('fills the card from the person and leaves empty fields and Private notes out', () => {
        const draft = cardDraft(fran);
        expect(draft).toEqual({ character: {
            name: 'Fran',
            description: 'Also called: the keeper\nRole: Lighthouse keeper\nWants: Quiet\nSecret: She put the lamp out.',
            personality: 'Personality: Dry\nVoice: Short words',
        } });
        expect(JSON.stringify(draft)).not.toContain(PRIVATE);
    });

    it('puts Private notes in Creator\'s notes only when they are asked for', () => {
        const { creator_notes: notes, ...rest } = cardDraft(fran, { includePrivate: true }).character;
        expect(notes).toBe(PRIVATE);
        expect(rest).toEqual(cardDraft(fran).character);
        expect(cardDraft({ ...fran, privateNotes: ' ' }, { includePrivate: true }).character).not.toHaveProperty('creator_notes');
    });

    it('asks with the tick off every time, and does not remember it', async () => {
        const tick = () => flat(state.asked.at(-1)).find((item) => item.attrs.type === 'checkbox');
        await saveAsCard(fran, { onStart: () => {} });
        expect(tick().checked).toBe(false);
        expect(JSON.stringify(state.sent)).not.toContain(PRIVATE);
        const show = Popup.prototype.show;
        Popup.prototype.show = async function () {
            tick().checked = true;
            return 1;
        };
        await saveAsCard(fran);
        Popup.prototype.show = show;
        expect(state.sent.at(-1).character.creator_notes).toBe(PRIVATE);
        await saveAsCard(fran);
        expect(tick().checked).toBe(false);
        expect(state.sent.at(-1).character).not.toHaveProperty('creator_notes');
        await saveAsCard({ ...fran, privateNotes: '' });
        expect(tick()).toBeUndefined();
    });

    it('says when the name is taken and when the Secret goes along', async () => {
        await saveAsCard({ ...fran, secret: '' });
        expect(words()).not.toMatch(/Secret|already have/);
        state.characters = [{ name: 'Fran' }];
        expect(await saveAsCard(fran)).toBe('Fran is saved as a character card.');
        expect(words()).toMatch(/already have a card with this name[\s\S]*Their Secret goes into the description/);
    });

    it('sends nothing after a no, or for a name a card cannot have', async () => {
        state.answer = 0;
        expect(await saveAsCard(fran)).toBe('');
        expect(await saveAsCard({ ...fran, name: 'Fran/Coco' })).toMatch(/without \/ or \\/);
        expect(state.asked).toHaveLength(1);
        expect(state.sent).toHaveLength(0);
    });

    it('sends once, and tells a refusal from a dropped connection', async () => {
        state.error = new Error('Character creation failed: 500');
        expect(await saveAsCard(fran)).toBe('The card was not made. Try again.');
        state.error = new TypeError('Failed to fetch');
        expect(await saveAsCard(fran)).toMatch(/Look in your characters before you try again/);
        expect(state.sent).toHaveLength(2);
        state.error = null;
        state.refreshFailed = true;
        expect(await saveAsCard(fran)).toMatch(/Reload the page to see it/);
    });
});
