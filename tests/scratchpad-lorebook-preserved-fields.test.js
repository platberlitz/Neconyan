import { describe, expect, test } from '@jest/globals';

const {
    LOREBOOK_EDITABLE_FIELDS,
    LOREBOOK_PRESERVED_FIELDS,
    applyLorebookActivationFields,
    assertAllowedLorebookKeys,
} = await import('../public/scripts/scratchpad/lorebook-fields.js');

function failer() {
    const errors = [];
    return { errors, fail: message => errors.push(message) };
}

describe('Scratchpad lorebook preserved fields', () => {
    test('a proposal can never set or clear the card filter, Agent blacklist or natural exclusion', () => {
        expect(LOREBOOK_PRESERVED_FIELDS).toEqual(['agentBlacklisted', 'excludeNaturalActivation', 'characterFilter']);
        for (const field of LOREBOOK_PRESERVED_FIELDS) {
            expect(LOREBOOK_EDITABLE_FIELDS).not.toContain(field);
            for (const action of ['add', 'edit']) {
                const { errors, fail } = failer();
                assertAllowedLorebookKeys({ [field]: false }, action, fail);
                expect(errors).toEqual([`Unsupported lorebook field: ${field}.`]);
            }
        }
    });

    test('an accepted edit keeps the entry\'s own natural exclusion and filters', () => {
        const entry = {
            uid: 4,
            key: ['bazaar'],
            constant: false,
            agentBlacklisted: true,
            excludeNaturalActivation: true,
            characterFilter: { isExclude: true, names: ['Kaveh'], tags: [] },
        };
        applyLorebookActivationFields(entry, { keys: ['grand bazaar'], constant: true });
        expect(entry).toMatchObject({
            key: ['grand bazaar'],
            constant: true,
            agentBlacklisted: true,
            excludeNaturalActivation: true,
            characterFilter: { isExclude: true, names: ['Kaveh'], tags: [] },
        });
    });
});
