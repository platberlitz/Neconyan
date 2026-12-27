import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { write as writeCard } from '../src/character-card-parser.js';
import { GM_AVATAR_ID } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { createCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { buildDir } from '../src/boxes-and-kitties/store/paths.js';
import { requireBuild, updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { PART_VALUES, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { ok } from './boxes-and-kitties-kamige-server.js';
import { beginBuild, finishWriting, writeAnything, writtenCampaign } from './boxes-and-kitties-kamige-writer.js';

const file = (server, id) => path.join(buildDir(server.root, id), 'build.json');
const bytes = (server, id) => fs.readFileSync(file(server, id), 'utf8');
const stored = (server, id) => requireBuild(server.root, id).build;
const convert = (server, id) => ok(server, 'POST', `/builds/${id}/copy`, { as: 'kamige' });
const sentences = places => places.map(place => place.actions.map(action => action?.text ?? action));

/** Mira and Jade, both invited. */
function two(server) {
    const mira = path.join(server.directories.characters, 'mira.png');
    fs.writeFileSync(path.join(server.directories.characters, 'jade.png'), writeCard(fs.readFileSync(mira), JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Jade', data: { name: 'Jade', description: 'Jade mends clocks.' } })));
    const { id, revision, manifestHash } = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }, { key: 'jade.png', name: 'Jade', role: 'guest' }] });
    return { id, revision, manifestHash };
}

const { premise, places, core, cast, bible } = PART_VALUES;

describe('A kamige made from a campaign', () => {
    for (const [name, { parts, lock = [], setup = {}, invited = false, withCard = false, bonded = false }] of Object.entries({
        'nothing written': { parts: {} },
        'only its places written': { parts: { places } },
        'its story, people and places written': { parts: { premise, core, cast, places, bible } },
        'every part written': { parts: PART_VALUES },
        'six people written and two invited': { parts: PART_VALUES, invited: true },
        'one invited, and its Game Master to bond with': { parts: PART_VALUES, setup: { gm: 'beau', gmInStory: true }, withCard: true, bonded: true },
        'its parts locked': { parts: PART_VALUES, lock: ['premise', 'core', 'cast', 'places', 'bible', 'loot'] },
        'its Game Master in the story': { parts: PART_VALUES, setup: { gm: 'beau', gmInStory: true } },
    })) {
        it(`can be finished and played: ${name}`, async t => {
            const server = await startServer(t);
            writeAnything(server);
            for (const sealed of [false, true]) {
                const { id } = await writtenCampaign(server, { parts, sealed, withCard, setup: invited ? { castSelection: two(server) } : setup });
                await updateBuild(server.root, id, {}, build => {
                    for (const part of lock) build.parts[part].locked = true;
                    return build;
                });
                const before = bytes(server, id);
                const made = await convert(server, id);
                const kamige = stored(server, made.build.id);
                assert.equal(kamige.sealed, sealed);
                const written = stored(server, id).parts.places.value ?? [];
                assert.deepEqual(sentences(kamige.parts.places.value ?? []), sentences(written), 'every sentence as it was');

                if (bonded) {
                    await updateBuild(server.root, made.build.id, {}, build => {
                        build.brief.kamige.bonded = [GM_AVATAR_ID];
                        return build;
                    });
                }
                const { started, done } = await finishWriting(server, made.build.id);
                assert.equal(started.status, 202, JSON.stringify(started.data));
                assert.deepEqual([done.status, done.result?.failed], ['completed', []], JSON.stringify(done).slice(0, 600));
                assert.deepEqual(sentences(stored(server, made.build.id).parts.places.value).slice(0, written.length), sentences(written));
                await beginBuild(server, made.build.id);
                const told = (made.notices ?? []).join(' ');
                if (!sealed && written.length) assert.match(told, /World tab/);
                else assert.doesNotMatch(told, /World tab/);
                for (const place of kamige.parts.places.value ?? []) for (const action of place.actions) assert.ok(action.skill, 'each action names its skill');
                assert.equal(bytes(server, id), before, 'the campaign build is only read');
            }
        });
    }

    it('gives each action the skill the campaign itself tests for it', async t => {
        const server = await startServer(t);
        writeAnything(server);
        const { id } = await writtenCampaign(server);
        const { build } = await convert(server, id);
        const shown = (await ok(server, 'GET', `/builds/${build.id}`)).build.parts.places.value;
        const skills = shown.map(place => place.actions.map(action => action.skill));
        assert.deepEqual(skills[0], ['notice', 'athletics', 'deceive', 'survival', 'tinker']);

        const campaign = await beginBuild(server, id);
        const world = JSON.parse(fs.readFileSync(path.join(server.root, 'campaigns', campaign, 'world.json'), 'utf8'));
        const played = world.sealed.locations.map(place => Object.fromEntries(place.affordances.map(action => [action.text, action.skill])));
        shown.forEach((place, index) => place.actions.forEach(action => assert.equal(action.skill, played[index][action.text], action.text)));
    });
});
