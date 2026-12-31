import test from 'node:test';
import assert from 'node:assert/strict';

import { canonicalNpcName, speakerDisplayName } from '../public/scripts/boxes-and-kitties/shared/display-names.js';
import { meterNamesForQuestion, syncMeterNamesFromInterview } from '../public/scripts/boxes-and-kitties/shared/meter-names.js';
import { newSpeakerOf } from '../src/boxes-and-kitties/prompts/narration-format.js';
import { NPC_SPRITE_POSE_LINE, composeDraftPrompt } from '../src/boxes-and-kitties/art/prompt-fit.js';
import { buildSpritePrompt } from '../src/boxes-and-kitties/art/qig.js';
import { findMissingSpriteTarget } from '../src/boxes-and-kitties/art/queue.js';

test('lowercase speaker ids become readable authored names without changing their id', () => {
    assert.deepEqual(newSpeakerOf('chephren'), { id: 'chephren', name: 'Chephren' });
    assert.deepEqual(newSpeakerOf('Dehya'), { id: 'dehya', name: 'Dehya' });
    assert.equal(speakerDisplayName('o\'brien'), 'O\'Brien');
    assert.equal(speakerDisplayName('McDonald'), 'McDonald');
    assert.equal(speakerDisplayName('さくら'), 'さくら');
});

test('Beau\'s meter answer renames only the asked meters and leaves scores untouched', () => {
    const meters = [
        { id: 'heart', name: 'Heart', role: 'closeness', icon: 'heart', scope: 'story', start: 0 },
        { id: 'trust', name: 'Trust', role: 'safety', icon: 'shield', scope: 'story', start: 0 },
    ];
    const question = { id: 'q1', plain: 'Would you like to change the Heart and Trust meters?', answer: 'Yes, Devotion and Loyalty.', skipped: false };
    const parsed = meterNamesForQuestion(question, meters);
    assert.deepEqual(parsed.names, ['Devotion', 'Loyalty']);
    const interview = { rounds: [{ id: 'r1', questions: [question] }], characterChecks: [] };
    const synced = syncMeterNamesFromInterview(meters, interview, null, { onlyChanged: false });
    assert.equal(synced.changed, true);
    assert.deepEqual(synced.meters.map(meter => meter.name), ['Devotion', 'Loyalty']);
    assert.deepEqual(synced.meters.map(meter => meter.id), ['heart', 'trust']);
    assert.equal(synced.meters[0].role, 'closeness');
    assert.equal(meterNamesForQuestion({ ...question, plain: 'What colour is the door?', answer: 'Yes, Devotion and Loyalty.' }, meters), null);
    assert.equal(meterNamesForQuestion({ ...question, answer: 'No, keep them.' }, meters), null);
    const reverted = syncMeterNamesFromInterview(synced.meters, interview, null, { onlyChanged: false });
    assert.equal(reverted.changed, false);

    const exact = { id: 'q2', plain: 'Do you want to change Heart and Trust?', voiced: 'Do you want to change Heart and Trust?', answer: 'yes, Devotion and Loyalty', skipped: false };
    assert.deepEqual(meterNamesForQuestion(exact, meters).names, ['Devotion', 'Loyalty']);
    const three = [...meters, { id: 'dread', name: 'Dread', role: 'free', icon: 'skull', scope: 'story', start: 0 }];
    assert.deepEqual(meterNamesForQuestion({ ...question, answer: 'Heart and Trust to Devotion and Loyalty' }, three).names, ['Devotion', 'Loyalty', null]);
    assert.deepEqual(meterNamesForQuestion({ ...exact, answer: 'Devotion and Loyalty' }, three).names, ['Devotion', 'Loyalty', null]);
    assert.equal(meterNamesForQuestion({ ...exact, answer: 'Devotion' }, three), null);
    assert.equal(meterNamesForQuestion({ ...exact, answer: 'Devotion to Loyalty' }, three), null);
    assert.equal(meterNamesForQuestion({ ...question, skipped: true }, meters), null);
    const bonds = [{ id: 'bonds', name: 'Bonds', role: 'free', icon: 'heart', scope: 'story', start: 0 }, meters[1]];
    assert.equal(meterNamesForQuestion({ id: 'q3', plain: 'Which bonds are important?', voiced: 'Which bonds are important?', answer: 'family and friends', skipped: false }, bonds), null);
    assert.equal(meterNamesForQuestion({ id: 'q4', plain: 'What are the names of the bonds?', voiced: 'What are the names of the bonds?', answer: 'family', skipped: false }, bonds), null);
    const edited = synced.meters.map(meter => meter.id === 'heart' ? { ...meter, name: 'Heart' } : meter);
    assert.equal(syncMeterNamesFromInterview(edited, { ...interview, rounds: [{ id: 'r1', questions: [{ ...question, answer: 'Yes, Devotion and Loyalty.' }] }] }, interview, { onlyChanged: true }).meters[0].name, 'Heart');
    assert.equal(syncMeterNamesFromInterview({ ...synced.meters, 0: { ...synced.meters[0], name: 'Devotion' } }, interview, null, { onlyChanged: false }).changed, false);
});

test('a named register NPC pictured on stage is offered to automatic sprite art', () => {
    const target = findMissingSpriteTarget('/tmp', 'aaaaaaaaaaaaaaaaaaaa', { sealed: { cast: [] } }, {
        scene: { npcsPresent: ['chephren'] },
        register: { people: { chephren: { id: 'chephren', name: 'chephren', role: 'smuggler' } } },
        assets: {},
        table: { useArtPacks: false },
    }, {}, { dataRoot: '/tmp', castMembers: [] });
    assert.equal(target?.slot, 'cast:chephren');
    assert.equal(target.actorName, 'Chephren');
    assert.equal(target.actorRole, 'smuggler');
});

test('NPC sprite prompts ask for a viewer-facing head and relaxed three-quarter body', () => {
    assert.ok(NPC_SPRITE_POSE_LINE.includes('head turned comfortably toward the viewer'));
    assert.ok(NPC_SPRITE_POSE_LINE.includes('three-quarter torso'));
    const npc = buildSpritePrompt({ subject: 'Chephren', expression: 'smug', npcPose: true });
    assert.ok(npc.prompt.includes(NPC_SPRITE_POSE_LINE));
    const normal = buildSpritePrompt({ subject: 'Chephren', expression: 'smug' });
    assert.ok(!normal.prompt.includes(NPC_SPRITE_POSE_LINE));
    const edit = buildSpritePrompt({ subject: 'Chephren', expression: 'smug', npcPose: true, editMode: true });
    assert.ok(edit.prompt.includes(NPC_SPRITE_POSE_LINE));
    assert.ok(edit.prompt.includes('Update the facial expression'));
    const draft = { positive: 'A confident cat in a green apron', look: 'green apron', expressions: { smug: 'smug smile' } };
    const drafted = composeDraftPrompt({ draft, expression: 'smug', keySpec: 'solid flat magenta background', npcPose: true });
    assert.ok(drafted.prompt.includes(NPC_SPRITE_POSE_LINE));
    assert.ok(drafted.prompt.includes('Expression and pose:'));
    const plain = composeDraftPrompt({ draft, expression: 'smug', keySpec: 'solid flat magenta background' });
    assert.ok(!plain.prompt.includes(NPC_SPRITE_POSE_LINE));
    assert.throws(
        () => composeDraftPrompt({ draft, expression: 'smug', keySpec: 'solid flat magenta background', npcPose: true, limit: 20 }),
        { code: 'prompt_too_long' },
        'an NPC prompt that cannot fit the pose and framing rules is refused clearly',
    );
    const short = composeDraftPrompt({ draft, expression: 'smug', keySpec: 'solid flat magenta background', limit: 20 });
    assert.ok(short.prompt.length <= 20, 'a non-NPC prompt always respects the provider limit');
    const npcFits = composeDraftPrompt({ draft, expression: 'smug', keySpec: 'solid flat magenta background', npcPose: true, limit: 2000 });
    assert.ok(npcFits.prompt.includes(NPC_SPRITE_POSE_LINE));
    assert.ok(npcFits.prompt.includes('no lettering'));
});

test('old saves keep the authored NPC spelling over a lowercase register collision', () => {
    assert.equal(canonicalNpcName('mira', 'Mira', 'mira'), 'Mira');
    const target = findMissingSpriteTarget('/tmp', 'aaaaaaaaaaaaaaaaaaaa', {
        sealed: { cast: [{ id: 'mira', name: 'Mira', role: 'smith' }] },
    }, {
        scene: { npcsPresent: ['mira'] },
        register: { people: { mira: { id: 'mira', name: 'mira', role: 'smith' } } },
        assets: {},
        table: { useArtPacks: false },
    }, {}, { dataRoot: '/tmp', castMembers: [] });
    assert.equal(target?.slot, 'cast:mira');
    assert.equal(target.actorName, 'Mira');
});
