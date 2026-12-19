import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveActorArt } from '../public/scripts/boxes-and-kitties/shared/actor-art.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

const CMP_ID = 'abcdef234567abcdef23';
const CAST_MIMI = 'c-0123456789abcdef0123';

function baseView() {
    return {
        id: CMP_ID,
        frozen: {
            gm: {
                id: 'beau',
                name: 'Beau',
                sprites: {
                    neutral: '/api/boxes-and-kitties/art/asset/gm-beau-neutral',
                },
            },
        },
        state: {
            party: {
                members: {
                    'companion:beau': { id: 'companion:beau', name: 'Beau', gm: 'beau' },
                    dez: { id: 'dez', name: 'Dez' },
                    lark: { id: 'lark', name: 'Lark' },
                    'guest-mimi': {
                        id: 'guest-mimi',
                        name: 'Mimi',
                        npcId: CAST_MIMI,
                        portraitUrl: `/api/boxes-and-kitties/campaigns/${CMP_ID}/cast/${CAST_MIMI}/portrait`,
                    },
                },
            },
        },
        invitedCast: {
            members: [
                { id: CAST_MIMI, name: 'Mimi', portraitUrl: `/api/boxes-and-kitties/campaigns/${CMP_ID}/cast/${CAST_MIMI}/portrait` },
            ],
        },
        art: {
            actorSprites: {
                'gm:combat-ready': '/api/boxes-and-kitties/art/asset/gm-beau-combat-ready',
                'gm:combat-struck': '/api/boxes-and-kitties/art/asset/gm-beau-combat-struck',
                'party:companion:beau': '/api/boxes-and-kitties/art/asset/ally-cp-fixer',
                'enemy:foe-drone-1': '/api/boxes-and-kitties/art/asset/enemy-cp-drone',
            },
            actorFocus: {
                'gm:combat-ready': { x: 50, y: 18, framing: 'standing' },
                'enemy:foe-drone-1': { x: 48, y: 22, framing: 'standing' },
            },
            assignedSlots: {},
            battleSprites: {
                allies: ['/api/boxes-and-kitties/art/asset/ally-cp-fixer'],
                foes: ['/api/boxes-and-kitties/art/asset/enemy-cp-heavy'],
            },
        },
    };
}

describe('Boxes & Kitties shared/actor-art resolver', () => {
    test('gives house companion Beau his real GM combat pose and never Lark Delgado', () => {
        const view = baseView();
        const ready = resolveActorArt(view, {
            id: 'companion:beau',
            name: 'Beau',
            kind: 'member',
            side: 'party',
            gm: 'beau',
            health: { now: 14, max: 14 },
        }, { battle: true });
        expect(ready.url).toBe('/api/boxes-and-kitties/art/asset/gm-beau-combat-ready');
        expect(ready.url).not.toContain('ally-cp-fixer');
        expect(ready.focal).toEqual({ x: 50, y: 18, framing: 'standing' });

        const struck = resolveActorArt(view, {
            id: 'companion:beau',
            name: 'Beau',
            kind: 'member',
            side: 'party',
            gm: 'beau',
            health: { now: 4, max: 14 },
        }, { battle: true });
        expect(struck.url).toBe('/api/boxes-and-kitties/art/asset/gm-beau-combat-struck');
    });

    test('lets explicit studio override beat auto art for a house companion', () => {
        const view = baseView();
        view.art.actorSprites['party:companion:beau'] = `/api/boxes-and-kitties/campaigns/${CMP_ID}/assets/custom-beau`;
        view.art.assignedSlots['party:companion:beau'] = true;
        const resolved = resolveActorArt(view, {
            id: 'companion:beau',
            name: 'Beau',
            kind: 'member',
            side: 'party',
            gm: 'beau',
            health: { now: 14, max: 14 },
        }, { battle: true });
        expect(resolved.url).toBe(`/api/boxes-and-kitties/campaigns/${CMP_ID}/assets/custom-beau`);
        expect(resolved.source).toBe('override');
    });

    test('never invents or shares portraits for unmatched party members Dez and Lark', () => {
        const view = baseView();
        const dez = resolveActorArt(view, { id: 'dez', name: 'Dez', kind: 'member', side: 'party' }, { battle: true });
        const lark = resolveActorArt(view, { id: 'lark', name: 'Lark', kind: 'member', side: 'party' }, { battle: true });
        expect(dez.url).toBe('');
        expect(dez.source).toBe('monogram');
        expect(dez.monogram).toBe('DE');
        expect(lark.url).toBe('');
        expect(lark.source).toBe('monogram');
        expect(lark.monogram).toBe('LA');
    });

    test('binds foes strictly by enemy:<id> and never falls back to positional battleSprites.foes', () => {
        const view = baseView();
        const matched = resolveActorArt(view, { id: 'foe-drone-1', name: 'Drone 1', kind: 'foe', side: 'foe' }, { battle: true });
        expect(matched.url).toBe('/api/boxes-and-kitties/art/asset/enemy-cp-drone');
        expect(matched.focal).toEqual({ x: 48, y: 22, framing: 'standing' });

        const unmatched = resolveActorArt(view, { id: 'foe-unknown', name: 'Rooftop Scout', kind: 'foe', side: 'foe' }, { battle: true });
        expect(unmatched.url).toBe('');
        expect(unmatched.source).toBe('monogram');
        expect(unmatched.monogram).toBe('RS');
    });

    test('shows linked portraitUrl cleanly for invited library cast members', () => {
        const view = baseView();
        const mimi = resolveActorArt(view, {
            id: 'guest-mimi',
            name: 'Mimi',
            kind: 'member',
            side: 'party',
            npcId: CAST_MIMI,
        }, { battle: true });
        expect(mimi.url).toBe(`/api/boxes-and-kitties/campaigns/${CMP_ID}/cast/${CAST_MIMI}/portrait`);
        expect(mimi.source).toBe('invited-cast');
    });

    test('falls back to a real neutral face for every house GM companion without matched art', () => {
        const view = baseView();
        view.art.actorSprites = {};
        view.art.battleSprites = {};
        view.state.party.members['companion:mecha-kris'] = { id: 'companion:mecha-kris', name: 'Mecha-Kris', gm: 'mecha-kris' };
        view.state.party.members['companion:bella'] = { id: 'companion:bella', name: 'Bella', gm: 'bella' };
        const expected = {
            'mecha-kris': '/api/boxes-and-kitties/art/asset/gm-mecha-kris-neutral',
            bella: '/img/boxes-and-kitties/core/gm-bella-neutral.webp',
        };
        for (const [gm, url] of Object.entries(expected)) {
            const actor = { id: `companion:${gm}`, kind: 'member', side: 'party', gm };
            for (const opts of [{ battle: true }, { battle: true, struck: true }, {}]) {
                const art = resolveActorArt(view, actor, opts);
                expect(art.url).toBe(url);
                expect(art.source).toBe('gm-sprite');
            }
        }
        expect(fs.existsSync(path.join(PUBLIC_DIR, expected.bella))).toBe(true);
    });
});
