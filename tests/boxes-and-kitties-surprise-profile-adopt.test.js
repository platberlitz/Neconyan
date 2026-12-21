import { describe, expect, test } from '@jest/globals';
import {
    SURPRISE_DEVICE_KEY,
    forgetDeviceSurprise,
    planSurpriseAdoption,
    readDeviceSurprise,
    surpriseChoice,
    surpriseValue,
} from '../public/scripts/boxes-and-kitties/shared/surprise-adopt.js';

const PROFILES = ['main', 'prep', 'alt'];

function memoryStorage(initial = {}) {
    const data = new Map(Object.entries(initial));
    return {
        getItem: key => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => data.set(key, String(value)),
        removeItem: key => data.delete(key),
        has: key => data.has(key),
    };
}

const blocked = {
    getItem: () => { throw new Error('SecurityError'); },
    setItem: () => { throw new Error('SecurityError'); },
    removeItem: () => { throw new Error('SecurityError'); },
};

describe('Boxes & Kitties: moving the Surprise Me connection onto the account', () => {
    test('never chosen, and the device used a profile that still exists: saved to the account', () => {
        expect(planSurpriseAdoption({ account: null, device: 'alt', profileIds: PROFILES }))
            .toEqual({ forget: true, save: { kind: 'profile', profileId: 'alt' }, offer: null });
    });

    test('never chosen, and the device had nothing usable: the device value goes, nothing is shown', () => {
        expect(planSurpriseAdoption({ account: null, device: null, profileIds: PROFILES }))
            .toEqual({ forget: false, save: null, offer: null });
        expect(planSurpriseAdoption({ account: null, device: '', profileIds: PROFILES }))
            .toEqual({ forget: true, save: null, offer: null });
        expect(planSurpriseAdoption({ account: null, device: 'deleted', profileIds: PROFILES }))
            .toEqual({ forget: true, save: null, offer: null });
    });

    test('chosen, and the device used the same profile: nothing is shown', () => {
        expect(planSurpriseAdoption({ account: { kind: 'profile', profileId: 'alt' }, device: 'alt', profileIds: PROFILES }))
            .toEqual({ forget: true, save: null, offer: null });
    });

    test('chosen, and the device used a different profile: the account stays, the device profile is offered', () => {
        expect(planSurpriseAdoption({ account: { kind: 'profile', profileId: 'prep' }, device: 'alt', profileIds: PROFILES }))
            .toEqual({ forget: true, save: null, offer: 'alt' });
        expect(planSurpriseAdoption({ account: { kind: 'prep' }, device: 'alt', profileIds: PROFILES }))
            .toEqual({ forget: true, save: null, offer: 'alt' });
    });

    test('another device saved first: planning again with the fresh account value offers instead of saving', () => {
        const first = planSurpriseAdoption({ account: null, device: 'alt', profileIds: PROFILES });
        expect(first.save).toEqual({ kind: 'profile', profileId: 'alt' });
        const fresh = { kind: 'profile', profileId: 'main' };
        expect(planSurpriseAdoption({ account: fresh, device: 'alt', profileIds: PROFILES }))
            .toEqual({ forget: true, save: null, offer: 'alt' });
    });

    test('a malformed stored id is dropped, never saved or offered', () => {
        for (const device of ['../evil', 'a b', 'x'.repeat(129), '<script>']) {
            expect(planSurpriseAdoption({ account: null, device, profileIds: [...PROFILES, device] }))
                .toEqual({ forget: true, save: null, offer: null });
        }
    });

    test('device storage: reads and forgets the old key', () => {
        const storage = memoryStorage({ [SURPRISE_DEVICE_KEY]: 'alt' });
        expect(readDeviceSurprise(storage)).toBe('alt');
        expect(forgetDeviceSurprise(storage)).toBe(true);
        expect(storage.has(SURPRISE_DEVICE_KEY)).toBe(false);
        expect(readDeviceSurprise(storage)).toBeNull();
    });

    test('device storage: private mode or no storage never throws', () => {
        expect(readDeviceSurprise(blocked)).toBeNull();
        expect(forgetDeviceSurprise(blocked)).toBe(false);
        expect(readDeviceSurprise(null)).toBeNull();
        expect(forgetDeviceSurprise(undefined)).toBe(true);
    });

    test('select values map to account choices both ways', () => {
        expect(surpriseValue(null)).toBe('');
        expect(surpriseValue({ kind: 'prep' })).toBe('');
        expect(surpriseValue({ kind: 'profile', profileId: 'alt' })).toBe('profile:alt');
        expect(surpriseValue({ kind: 'profile', profileId: '../x' })).toBe('');
        expect(surpriseChoice('profile:alt')).toEqual({ kind: 'profile', profileId: 'alt' });
        expect(surpriseChoice('')).toEqual({ kind: 'prep' });
        expect(surpriseChoice('profile:../x')).toEqual({ kind: 'prep' });
    });
});
