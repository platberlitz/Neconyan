import { describe, expect, jest, test } from '@jest/globals';

const { applyCase, restoreState } = await import('../public/scripts/extensions/third-party/Neconyan-Prompting-Lab/src/apply-state.js');

// selectCharacterById answers true when it switched, false when it refused or failed, and null when a newer chat
// open took over before it finished. Neither false nor null leaves the test case's character on screen.
function host(answer) {
    const context = {
        characters: [{ avatar: 'alice.png', name: 'Alice' }, { avatar: 'bob.png', name: 'Bob' }],
        characterId: 0,
        userAvatar: 'me.png',
        eventTypes: { CHAT_CHANGED: 'chat_changed' },
        selectCharacterById: jest.fn(async () => answer),
        executeSlashCommandsWithOptions: jest.fn(async () => ({})),
    };
    return { context, hostRef: () => context };
}

describe('Prompting Lab character switches', () => {
    test.each([
        ['refused', false, 'Neconyan would not switch character'],
        ['taken over by a newer chat open', null, 'Another chat was opened while Neconyan was switching'],
    ])('a test case whose character switch is %s stops before applying anything', async (_name, answer, message) => {
        const { context, hostRef } = host(answer);

        await expect(applyCase(hostRef, { characterAvatar: 'bob.png', personaKey: 'other.png' })).rejects.toThrow(message);

        expect(context.selectCharacterById).toHaveBeenCalledWith(1, { switchMenu: false });
        expect(context.executeSlashCommandsWithOptions).not.toHaveBeenCalled();
    });

    test.each([
        ['refused', false, 'character: Neconyan refused to restore the original character.'],
        ['taken over by a newer chat open', null, 'character: another chat was opened before the original character was restored.'],
    ])('restoring a character whose switch is %s reports it and checks nothing further about it', async (_name, answer, problem) => {
        const { context, hostRef } = host(answer);
        context.characterId = 1;

        const problems = await restoreState(hostRef, { characterAvatar: 'alice.png', personaKey: 'me.png' });

        expect(context.selectCharacterById).toHaveBeenCalledWith(0, { switchMenu: false });
        expect(problems).toContain(problem);
        expect(problems.filter(entry => entry.startsWith('character:'))).toEqual([problem]);
    });
});
