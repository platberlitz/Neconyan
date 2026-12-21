/* eslint playwright/expect-expect: off -- Uses node:assert, not Playwright expect. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { narrativePolicy, policyInstruction } from '../src/boxes-and-kitties/narrative-policy.js';
import { proseCraftBlock } from '../src/boxes-and-kitties/prompts/prose-craft.js';
import { PERSONA_FULL_LINE, PERSONA_VOICE_LINE } from '../src/boxes-and-kitties/prompts/rules-core.js';

test('context.js replaces all-mains roll call with natural 1-3 speaker guidance', () => {
    const src = fs.readFileSync(new URL('../src/boxes-and-kitties/prompts/context.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /Every main character takes part this turn/);
    assert.match(src, /aim for about 1 to 3 speakers in an ordinary turn/);
    assert.match(src, /not as a roll-call quota/);
});

test('proseCraftBlock scopes prose rules to narration, softens dialogue work and limits quirks', () => {
    const compact = proseCraftBlock({ tier: 'compact' });
    const full = proseCraftBlock({ tier: 'full' });
    for (const block of [compact, full]) {
        assert.match(block, /Apply prose guidance to narration by default, preserving character-specific dialogue\./);
        assert.match(block, /about 1 to 3 speakers in an ordinary turn/);
        assert.match(block, /tics, catchphrases and puns/);
    }
    assert.doesNotMatch(full, /Make dialogue carry real scene work: pursue goals, trade information/);
    assert.match(full, /never crack jokes beside a corpse unless the character deliberately deflects/);
});

test('Write-for-me persona rules keep quirks contextual and sparingly matched to scene tone', () => {
    assert.match(PERSONA_VOICE_LINE, /quirks, tics, catchphrases and puns contextually and sparingly/);
    assert.match(PERSONA_FULL_LINE, /quirks, tics, catchphrases and puns contextually and sparingly/);
    assert.match(PERSONA_FULL_LINE, /never joking beside a corpse unless the character deliberately deflects/);
    assert.match(PERSONA_FULL_LINE, /excludes the Game Master's own house voice/);
});

test('Full Write-for-me inner feelings are brief and grounded across rules-core, narrative-policy and prose-craft', () => {
    const fullPolicy = policyInstruction(narrativePolicy({ kind: 'turn', personaMode: 'full' }));
    const briefPolicy = policyInstruction(narrativePolicy({ kind: 'turn', personaMode: 'brief' }));
    const offPolicy = policyInstruction(narrativePolicy({ kind: 'turn', personaMode: 'off' }));
    const fullCraft = proseCraftBlock({ tier: 'full', writeForPlayer: true, personaMode: 'full' });
    const compactCraft = proseCraftBlock({ tier: 'compact', writeForPlayer: true, personaMode: 'full' });

    for (const text of [PERSONA_FULL_LINE, fullPolicy, fullCraft, compactCraft]) {
        assert.match(text, /brief, grounded inner reactions tied to what just happened/i);
        assert.match(text, /shame, self-loathing, longing, desire, fear/i);
    }
    assert.doesNotMatch(briefPolicy, /shame, self-loathing/);
    assert.doesNotMatch(offPolicy, /shame, self-loathing/);

    // House voice kaomoji rule remains completely untouched.
    const hv = fs.readFileSync(new URL('../src/boxes-and-kitties/prompts/house-voice.js', import.meta.url), 'utf8');
    assert.match(hv, /requireKaomoji/);
});

test('narration, opening and story-pieces require natural turn-taking and shared MUST SHOW', () => {
    for (const rel of ['narration.js', 'opening.js', 'story-pieces.js']) {
        const src = fs.readFileSync(new URL(`../src/boxes-and-kitties/modules/${rel}`, import.meta.url), 'utf8');
        assert.match(src, /Let speakers answer the last relevant line or what just happened\./, rel);
        assert.match(src, /never one clue per head\./, rel);
    }
});
