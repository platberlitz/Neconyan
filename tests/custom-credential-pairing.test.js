import { describe, expect, test } from '@jest/globals';
import { customCredentialsWithheld, nextCustomCredentialsOrigin } from '../public/scripts/custom-credential-pairing.js';

/** Enter addresses one after another and return the settings that result. */
function enter(settings, ...urls) {
    return urls.reduce((current, url) => ({
        custom_url: url,
        custom_credentials_origin: nextCustomCredentialsOrigin(current.custom_credentials_origin, current.custom_url, url),
    }), settings);
}

describe('which address a Custom key belongs to', () => {
    const saved = { custom_url: 'https://one.example/v1' };

    test('settings saved before this rule keep their key', () => {
        expect(customCredentialsWithheld(saved)).toBe(false);
        expect(customCredentialsWithheld({ ...saved, custom_credentials_origin: '' })).toBe(false);
        expect(customCredentialsWithheld(undefined)).toBe(false);
    });

    test('a different host, port or scheme withholds the key; another path on the same host keeps it', () => {
        for (const url of ['https://two.example/v1', 'https://one.example:8443/v1', 'http://one.example/v1', 'https://one.exam', 'https://one.example.evil.test/v1']) {
            expect(customCredentialsWithheld(enter(saved, url))).toBe(true);
        }
        expect(customCredentialsWithheld(enter(saved, 'https://one.example/other/v1'))).toBe(false);
    });

    test('the key stays with its first address across several edits and returns with it', () => {
        expect(customCredentialsWithheld(enter(saved, 'https://two.example/v1', '', 'half typed', 'https://three.example'))).toBe(true);
        expect(enter(saved, 'https://two.example/v1', '', 'https://one.example/v1').custom_credentials_origin).toBe('');
    });

    test('a first address typed beside an existing key is not paired with it', () => {
        expect(customCredentialsWithheld(enter({ custom_url: '' }, 'https://one.example/v1'))).toBe(true);
        expect(customCredentialsWithheld(enter({ custom_url: '' }, 'https://one.example/v1', 'https://two.example/v1'))).toBe(true);
    });
});
