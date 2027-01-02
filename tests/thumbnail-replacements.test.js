import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import * as labels from '../public/scripts/thumbnail-versions.js';

const script = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
const personas = fs.readFileSync(new URL('../public/scripts/personas.js', import.meta.url), 'utf8');

function load(source, name, scope) {
    const match = source.match(new RegExp(`async function ${name}\\([\\s\\S]*?\\n\\}`));
    expect(match).not.toBeNull();
    return new Function(...Object.keys(scope), `${match[0]}\nreturn ${name};`)(...Object.values(scope));
}

const FILE = 'Nova.png';
const ADDRESS = `/characters/${FILE}`;
const plain = (type, file) => `/thumbnail?type=${type}&file=${file}`;
const toastr = { success: jest.fn(), warning: jest.fn(), error: jest.fn() };
const common = {
    toastr,
    t: (strings) => strings.join(''),
    getRequestHeaders: () => ({}),
    forgetThumbnailVersion: labels.forgetThumbnailVersion,
    withoutThumbnailVersion: labels.withoutThumbnailVersion,
    getThumbnailUrl: plain,
    getMobileThumbnailUrl: plain,
    getFullAvatarUrl: (type, file) => `/characters/${file}`,
    fetch: async () => new Response('{"file_name":"Nova"}'),
};

// A redraw between the replacement and the next list must not use the address that still shows the old picture.
describe('a picture replaced under the same name is drawn at a new address', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        for (const type of ['avatar', 'persona']) labels.rememberThumbnailVersions(type, { [FILE]: 'old' }, labels.beginThumbnailVersions());
    });
    const expectNewAddress = (type) => {
        expect(toastr.error).not.toHaveBeenCalled();
        expect(toastr.warning).not.toHaveBeenCalled();
        expect(labels.hasThumbnailVersion(type, FILE)).toBe(false);
        expect(labels.withThumbnailVersion(type, FILE, ADDRESS)).toMatch(/\?v=r\d+$/);
    };

    test.each([['a character is open', 0], ['no character is open', undefined]])('by importing a card over it while %s', async (_state, openCharacter) => {
        const field = { val: () => field, trigger: () => field };
        const importCharacter = load(script, 'importCharacter', {
            ...common,
            is_group_generating: false, is_send_press: false, name1: 'User', this_chid: openCharacter,
            characters: [{ avatar: FILE }], $: () => field, document: { getElementById: () => null }, HTMLInputElement: class {},
        });
        expect(await importCharacter(new File(['card'], 'card.png'), { preserveFileName: FILE })).toBe(FILE);
        expectNewAddress('avatar');
    });

    test('by copying a persona picture to the card', async () => {
        const upload = load(personas, 'uploadCharacterAvatarFromPersona', { ...common, getUserAvatar: file => `/User Avatars/${file}` });
        await upload('persona.png', FILE);
        expectNewAddress('avatar');
    });

    test('by changing or regenerating a character picture', async () => {
        const refresh = load(script, 'refreshCharacterAvatar', { ...common, document: { querySelectorAll: () => [] }, isMobile: () => false });
        await refresh(FILE);
        expectNewAddress('avatar');
    });

    test('by changing a persona picture', async () => {
        const refresh = load(personas, 'refreshPersonaAvatar', {
            ...common,
            getPersonaAvatarSources: file => ({ desktopThumbnail: plain('persona', file), mobileThumbnail: plain('persona', file), original: `/User Avatars/${file}` }),
            reloadPersonaAvatar: () => {}, updateSelectedPersonaMasthead: () => {}, user_avatar: '',
            eventSource: { emit: async () => {} }, event_types: {},
        });
        await refresh(FILE);
        expectNewAddress('persona');
    });
});
