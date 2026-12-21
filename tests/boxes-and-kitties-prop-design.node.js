import test from 'node:test';
import assert from 'node:assert/strict';

import narrationModule from '../src/boxes-and-kitties/modules/narration.js';
import { PLAIN_VOICE } from '../src/boxes-and-kitties/prompts/voice.js';
import { rulesPromptTerms } from '../src/boxes-and-kitties/prompts/rules-core.js';
import { STORY_DEFAULTS, isStoryPatchValid, normaliseStorySettings } from '../src/boxes-and-kitties/prompts/story-controls.js';
import { DESIGN_LINE_RE, PROP_DESIGN_INSTRUCTION, parsePropDesignLine } from '../src/boxes-and-kitties/prop-design.js';
import { extractStagePropFromNarration, publicStageProp, validateStageProp } from '../src/boxes-and-kitties/stage-prop-html.js';
import { createStoryStreamParser } from '../src/boxes-and-kitties/story-stream.js';
import {
    PROP_DESIGN_CSP,
    PROP_DESIGN_LIMITS,
    propBlockHtml,
    validatePropDesign,
} from '../public/scripts/boxes-and-kitties/shared/prop-design.js';
import { buildPropDesignDocument } from '../public/scripts/boxes-and-kitties/components/prop-frame.js';

const RECIPE = { v: 1, form: 'docket', palette: 'parchment', type: 'serif', marks: ['ink-stain', 'seal'], interaction: 'flip', front: [0], back: [1] };
const PROP_LINE = '@prop clue paper: Pawn Ticket | Lot <strong>17</strong>: a silver locket | Redeemed by <em>M. Vane</em> on the 3rd';
const DESIGN_LINE = `@design ${JSON.stringify(RECIPE)}`;

function propWithDesign() {
    const out = extractStagePropFromNarration(['@narrator: The pawnbroker slides a ticket across the counter.', PROP_LINE, DESIGN_LINE].join('\n'), { idPrefix: 'turn-4' });
    assert.ok(out.prop, `prop parsed (${out.reason})`);
    return out;
}

test('validatePropDesign normalises closed recipes and rejects anything off-list', () => {
    assert.deepEqual(validatePropDesign(RECIPE, 2), RECIPE);
    assert.deepEqual(validatePropDesign({ v: 1, form: 'letter' }, 2), { v: 1, form: 'letter', palette: 'parchment', type: 'serif', marks: [], interaction: 'none', front: [0, 1], back: [] });
    // Unreferenced blocks join the front; a flip without a back takes the last block.
    assert.deepEqual(validatePropDesign({ v: 1, form: 'scroll', interaction: 'flip' }, 3).back, [2]);
    assert.equal(validatePropDesign({ v: 1, form: 'scroll', interaction: 'reveal' }, 1).interaction, 'none');
    assert.equal(validatePropDesign({ v: 1, form: 'dial', interaction: 'dial' }, 1).interaction, 'none');
    assert.deepEqual(validatePropDesign({ v: 1, form: 'map', interaction: 'tabs', back: [1] }, 2).front, [0, 1]);
    for (const bad of [
        null,
        [],
        'docket',
        { ...RECIPE, v: 2 },
        { ...RECIPE, form: 'billboard' },
        { ...RECIPE, palette: '#ff0000' },
        { ...RECIPE, type: 'url(https://evil.test/font.woff)' },
        { ...RECIPE, marks: ['seal', 'seal'] },
        { ...RECIPE, marks: ['seal', 'stamp', 'fold', 'tape'] },
        { ...RECIPE, marks: ['<script>'] },
        { ...RECIPE, interaction: 'javascript:alert(1)' },
        { ...RECIPE, front: [0, 0] },
        { ...RECIPE, front: [0], back: [0] },
        { ...RECIPE, back: [7] },
        { ...RECIPE, back: [1.5] },
        { ...RECIPE, style: 'body{background:url(https://evil.test)}' },
        { ...RECIPE, html: '<img src=x onerror=alert(1)>' },
    ]) {
        assert.equal(validatePropDesign(bad, 2), null, JSON.stringify(bad));
    }
    assert.equal(validatePropDesign(RECIPE, 0), null);
    const padded = { ...RECIPE, marks: [] };
    padded.front = [0];
    assert.equal(validatePropDesign({ ...padded, pad: 'x'.repeat(PROP_DESIGN_LIMITS.maxBytes) }, 2), null);
});

test('parsePropDesignLine reads one terminal @design line', () => {
    assert.ok(DESIGN_LINE_RE.test(DESIGN_LINE));
    assert.deepEqual(parsePropDesignLine(DESIGN_LINE, 2), { ok: true, design: RECIPE, reason: null });
    assert.equal(parsePropDesignLine('@design {not json', 2).reason, 'bad_json');
    assert.equal(parsePropDesignLine('@prop clue paper: x | y', 2).reason, 'not_design');
    assert.equal(parsePropDesignLine(`@design ${JSON.stringify({ ...RECIPE, form: 'billboard' })}`, 2).reason, 'invalid');
    assert.equal(parsePropDesignLine(`@design {"v":1,"form":"letter","x":"${'y'.repeat(1100)}"}`, 2).reason, 'too_large');
    assert.equal(parsePropDesignLine(42, 2).reason, 'bad_type');
    assert.match(PROP_DESIGN_INSTRUCTION, /@design \{json\}/);
    assert.match(PROP_DESIGN_INSTRUCTION, /docket/);
});

test('extractStagePropFromNarration attaches a valid design and never leaks it into prose', () => {
    const out = propWithDesign();
    assert.equal(out.discarded, false);
    assert.deepEqual(out.prop.design, RECIPE);
    assert.doesNotMatch(out.text, /@design|@prop|docket/);
    // A broken design keeps the prop in its plain form.
    const broken = extractStagePropFromNarration(['@narrator: A ticket.', PROP_LINE, '@design {"v":1,"form":"billboard"}'].join('\n'), { idPrefix: 'turn-5' });
    assert.ok(broken.prop);
    assert.equal(broken.prop.design, undefined);
    assert.doesNotMatch(broken.text, /@design/);
    // A design with no prop is stripped and reported.
    const orphan = extractStagePropFromNarration(['@narrator: Nothing on the counter.', DESIGN_LINE].join('\n'));
    assert.equal(orphan.prop, null);
    assert.equal(orphan.reason, 'design_without_prop');
    assert.doesNotMatch(orphan.text, /@design/);
    // Prose after the pair still makes the prop non-trailing.
    const late = extractStagePropFromNarration([PROP_LINE, DESIGN_LINE, '@narrator: And then more.'].join('\n'));
    assert.equal(late.prop, null);
    assert.equal(late.reason, 'not_trailing');
});

test('validateStageProp keeps a valid design through the public projection and drops a bad one', () => {
    const { prop } = propWithDesign();
    assert.deepEqual(validateStageProp(prop).design, RECIPE);
    assert.deepEqual(publicStageProp(prop).design, RECIPE);
    const bad = validateStageProp({ ...prop, design: { ...RECIPE, form: 'billboard' } });
    assert.ok(bad);
    assert.equal(bad.design, undefined);
    assert.equal(validateStageProp({ ...prop, recipe: RECIPE }), null);
});

test('story stream hides @design lines and attaches the design to the streamed prop', () => {
    const events = [];
    const parser = createStoryStreamParser({ jobId: 'job-design', deltaIntervalMs: 0, onEvent: event => events.push(event) });
    parser.push(['@narrate: A ticket slides across the counter.', PROP_LINE, DESIGN_LINE, ''].join('\n'));
    const text = events.map(event => event.text || event.delta || '').join(' ');
    assert.match(text, /A ticket slides/);
    assert.doesNotMatch(text, /@design|docket|interaction/);
    const props = events.filter(event => event.type === 'story-prop');
    assert.ok(props.length >= 1);
    assert.deepEqual(props.at(-1).prop.design, RECIPE);
});

test('the sandboxed document puts the CSP first, escapes text and reaches nothing outside', () => {
    const hostile = {
        schema: 'bk.prop/1',
        id: 'turn-9-prop',
        kind: 'letter',
        skin: 'ink',
        title: '</title><script>alert(1)</script>',
        blocks: [
            { tag: 'p', text: '<strong>Bold</strong> &lt;img src=x onerror=alert(1)&gt; <a href="https://evil.test">link</a>' },
            { tag: 'p', text: '</p></div><script>parent.document.body.remove()</script><em>tail</em>' },
        ],
    };
    const html = buildPropDesignDocument(hostile, RECIPE, { nonce: 'abc123def456', kindLabel: 'Letter' });
    assert.ok(html.startsWith('<!doctype html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="'));
    assert.ok(html.includes(`content="${PROP_DESIGN_CSP}"`));
    // A pressed control keeps its filled look under a desktop pointer.
    assert.ok(html.includes('@media (hover:hover){button:not([aria-pressed=true],[aria-selected=true]):hover{'));
    for (const directive of ['default-src \'none\'', 'connect-src \'none\'', 'img-src data:', 'frame-src \'none\'', 'base-uri \'none\'', 'form-action \'none\'']) {
        assert.ok(PROP_DESIGN_CSP.includes(directive), directive);
    }
    assert.equal(html.match(/<script>/g).length, 1, 'only the fixed interaction script');
    assert.ok(html.includes('&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.doesNotMatch(html, /<a\b|<img\b|<[^>]*\sonerror=|href=/i);
    assert.doesNotMatch(html, /https?:|\/\/evil|url\(|@import|fetch\(|XMLHttpRequest|document\.cookie|localStorage|window\.top|top\.location/i);
    assert.ok(html.includes('<strong>Bold</strong>'));
    assert.ok(html.includes('<em>tail</em>'));
    assert.ok(html.includes('var N="abc123def456"'));
    assert.ok(html.includes('data-a="Turn over" data-b="Turn back"'));
    assert.ok(buildPropDesignDocument(hostile, RECIPE, { nonce: '"};alert(1);//' }).includes('var N=""'));
    assert.equal(buildPropDesignDocument(hostile, { ...RECIPE, form: 'billboard' }), '');
    assert.match(buildPropDesignDocument(hostile, RECIPE, { reducedMotion: true }), /<body class="f-docket p-parchment t-serif rm" data-i="flip">/);
    assert.equal(propBlockHtml('<strong onclick="x()">a</strong><em>b'), 'a<em>b</em>');
});

test('Style clues and objects defaults On and gates the design prompt', () => {
    assert.equal(STORY_DEFAULTS.styledObjects, true);
    assert.equal(normaliseStorySettings({}).styledObjects, true);
    assert.equal(normaliseStorySettings({ styledObjects: false }).styledObjects, false);
    assert.equal(normaliseStorySettings({ styledObjects: 'nope' }).styledObjects, true);
    assert.equal(isStoryPatchValid({ styledObjects: false }), true);
    assert.equal(isStoryPatchValid({ styledObjects: 'off' }), false);
    const ctx = story => ({
        kind: 'turn',
        campaign: { id: 'bk_design', frozen: { ...rulesPromptTerms(), genre: 'noir' } },
        world: { public: { title: 'Pawn Row', pitch: 'A pawnshop at closing.', setting: 'Rain.' } },
        history: { summary: '', recent: [], scene: 'Location: the counter.' },
        persona: { name: 'Pip', role: 'Scout' },
        gm: { id: 'house-gm', voiceSheet: PLAIN_VOICE },
        ruling: { action: 'Read the ticket', line: 'Read the ticket (Wits): SUCCESS', outcome: 'SUCCESS', mustShow: ['The ticket is read.'], sheet: '' },
        speakers: {},
        names: {},
        bad: false,
        critical: false,
        death: false,
        template: { text: 'Read the ticket.' },
        story,
    });
    const textOf = story => narrationModule.buildMessages(ctx(story)).messages.map(message => message.content).join('\n');
    assert.match(textOf(normaliseStorySettings({})), /@design \{json\}/);
    assert.doesNotMatch(textOf(normaliseStorySettings({ styledObjects: false })), /@design/);
});
