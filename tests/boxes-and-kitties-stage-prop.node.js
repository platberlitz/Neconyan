import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    extractStagePropFromNarration,
    formatStagePropText,
    linkPropToLead,
    parseStagePropLine,
    publicStageProp,
    sanitiseStagePropFragment,
    validateStageProp,
} from '../src/boxes-and-kitties/stage-prop-html.js';
import { createStoryStreamParser } from '../src/boxes-and-kitties/story-stream.js';
import { reduceAll } from '../src/boxes-and-kitties/store/reducer.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { buildChronicle } from '../src/boxes-and-kitties/store/seal.js';
import { checkUi, resolveUi } from '../public/scripts/boxes-and-kitties/shared/ui-schema.js';
import { buildSafeBlockNodes } from '../public/scripts/boxes-and-kitties/components/stage-prop.js';
import { STAGE_PROP_SCHEMA } from '../public/scripts/boxes-and-kitties/shared/stage-prop.js';

describe('Boxes & Kitties Wave 4: Safe HTML & CSS Stage Objects', () => {
    it('extracts valid trailing @prop lines cleanly before narration parsing without breaking prose', () => {
        const raw = [
            '@narrator: Rain ticks against the shutters of the harbour office.',
            '@npc:Tamsin:worried: Look at the board beside the door.',
            '@prop poster paper: Harbour Curfew | <strong>By Order of the Warden</strong> | All lanterns out by <em>midnight</em> | Pier code <code>NORTH-4</code>',
        ].join('\n');

        const { text, prop, discarded } = extractStagePropFromNarration(raw, { idPrefix: 'turn-1' });
        assert.equal(discarded, false);
        assert.ok(!text.includes('@prop'));
        assert.ok(text.includes('@npc:Tamsin:worried:'));
        assert.ok(prop);
        assert.equal(prop.schema, STAGE_PROP_SCHEMA);
        assert.equal(prop.kind, 'poster');
        assert.equal(prop.skin, 'paper');
        assert.equal(prop.title, 'Harbour Curfew');
        assert.equal(prop.blocks.length, 3);
        assert.equal(prop.blocks[0].text, '<strong>By Order of the Warden</strong>');
        assert.equal(prop.blocks[1].text, 'All lanterns out by <em>midnight</em>');
        assert.equal(prop.blocks[2].text, 'Pier code <code>NORTH-4</code>');
    });

    it('discards malformed @prop directives cleanly without breaking surrounding prose', () => {
        const malformedCases = [
            '@prop invalidkind paper: Title | Body',
            '@prop poster neon: Title | Body',
            '@prop poster paper: NoBlocksHere',
            '@prop poster paper: <script>alert(1)</script> | Body',
            '@prop poster paper: Evil | <img src=x onerror=alert(1)>',
            '@prop poster paper: Link | Visit https://evil.example/steal',
            '@prop poster paper: Macro | Hello {{user}}',
            '@prop poster paper: Style | <p style="color:red">Bad</p>',
            '@prop poster paper: TooMany | A | B | C | D | E',
        ];

        for (const directive of malformedCases) {
            const raw = `@narrator: The bell tolls once.\n${directive}`;
            const result = extractStagePropFromNarration(raw);
            assert.equal(result.prop, null, `expected null for: ${directive}`);
            assert.equal(result.discarded, true, `expected discarded=true for: ${directive}`);
            assert.equal(result.text.trim(), '@narrator: The bell tolls once.');
        }
    });

    it('enforces the server positive HTML tokeniser & AST gate (tags, 0 attrs, depth, nodes, zero URLs/CSS/scripts)', () => {
        const good = sanitiseStagePropFragment('<strong>Notice</strong>: report to <em>Dock 3</em><br>Code <code>B-12</code>');
        assert.equal(good.ok, true);
        assert.equal(good.html, '<strong>Notice</strong>: report to <em>Dock 3</em><br>Code <code>B-12</code>');

        const rejectedPayloads = [
            '<script>alert(1)</script>',
            '<svg onload=alert(1)>',
            '<img src="https://attacker.test/ping.png">',
            '<a href="javascript:alert(1)">click</a>',
            '<strong onclick="alert(1)">click</strong>',
            '<p style="background:url(https://attacker.test/x)">hi</p>',
            '<style>body{display:none}</style>',
            '<iframe srcdoc="<p>hi</p>"></iframe>',
            '<strong><em><code><p>too deep</p></code></em></strong>',
            'https://example.com/beacon',
            'data:text/html;base64,PHNjcmlwdD4=',
            'background: url(x)',
            '@import "evil.css"',
            '{{macro}}',
            '<!-- comment -->',
            '<strong unclosed',
        ];
        for (const payload of rejectedPayloads) {
            const res = sanitiseStagePropFragment(payload);
            assert.equal(res.ok, false, `expected rejection for payload: ${payload}`);
        }

        // Node count cap (> 24 nodes rejected)
        const manyTags = Array.from({ length: 13 }, (_, i) => `<em>n${i}</em>`).join('');
        assert.equal(sanitiseStagePropFragment(manyTags).ok, false);
    });

    it('strips @prop lines cleanly during live story streaming', () => {
        const events = [];
        const parser = createStoryStreamParser({
            jobId: 'job-1',
            onEvent: (event) => events.push(event),
        });
        const streamText = [
            '@narrate: A notice flutters on the noticeboard.',
            '@prop flyer ink: Midnight Ferry | Last crossing leaves at <strong>23:45</strong>',
        ].join('\n');
        parser.push(streamText);
        const textOut = events.map(e => e.text || e.delta || '').join(' ');
        assert.ok(textOut.includes('A notice flutters on the noticeboard.'));
        assert.ok(!textOut.includes('@prop'));
        assert.ok(!textOut.includes('Midnight Ferry'));
    });

    it('validates closed bk.prop/1 objects and persists them across reducer, public projection, Chronicle, and text export', () => {
        const parsed = parseStagePropLine('@prop letter paper: Sealed Note | Meet behind the <em>greenhouse</em> | Bring <code>Key 7</code>', { idPrefix: 'open' });
        assert.equal(parsed.ok, true);
        const prop = parsed.prop;
        assert.ok(prop);
        assert.equal(validateStageProp({ ...prop, extraField: 'nope' }), null);

        const events = [
            {
                seq: 1,
                type: 'campaign.begun',
                at: '2026-12-13T10:00:00.000Z',
                hash: 'h1',
                data: {
                    state: {
                        id: 'bk_prop_campaign_001',
                        title: 'Lantern Quay',
                        gmId: 'bella',
                        difficulty: 'standard',
                        act: 1,
                        turn: 0,
                        clocks: { doom: 0, maxDoom: 12, extra: {} },
                        choices: { set: 0, offer: [], burned: [], turnRerollsUsed: 0 },
                        character: { name: 'Rowan', hp: 10, maxHp: 10, skills: {}, items: [], conditions: [] },
                        scene: { location: 'Pier 4', npcsPresent: [] },
                    },
                },
            },
            {
                seq: 2,
                type: 'opening.narrated',
                at: '2026-12-13T10:01:00.000Z',
                hash: 'h2',
                data: {
                    narration: 'Rain sweeps the pier.',
                    lines: [{ kind: 'narrator', text: 'Rain sweeps the pier.' }],
                    prop,
                },
            },
            {
                seq: 3,
                type: 'turn.narrated',
                at: '2026-12-13T10:02:00.000Z',
                hash: 'h3',
                data: {
                    turn: 1,
                    act: 1,
                    narration: 'You read the board.',
                    lines: [{ kind: 'narrator', text: 'You read the board.' }],
                    prop: { ...prop, id: 'turn-1-prop', kind: 'terminal', skin: 'signal', title: 'Dock Telemetry' },
                },
            },
        ];

        const state = reduceAll(events);
        assert.equal(state.opening.prop.title, 'Sealed Note');
        assert.equal(state.turns[0].prop.title, 'Dock Telemetry');

        const campaign = {
            id: 'bk_prop_campaign_001',
            title: 'Lantern Quay',
            createdAt: '2026-12-13T10:00:00.000Z',
            frozen: { gm: { id: 'bella', displayName: 'Bella' }, tier: 'standard', length: 'short' },
        };
        const world = { public: { title: 'Lantern Quay', pitch: 'A misty port.' }, places: [], npcs: [] };
        const pub = publicCampaign(campaign, world, state);
        assert.equal(pub.state.opening.prop.schema, STAGE_PROP_SCHEMA);
        assert.equal(pub.state.opening.prop.title, 'Sealed Note');
        assert.equal(pub.state.turns[0].prop.title, 'Dock Telemetry');

        // Re-validation strips tampered fields in publicStageProp
        assert.equal(publicStageProp({ ...prop, blocks: [{ tag: 'p', text: '<script>x</script>' }] }), null);

        const chronicle = buildChronicle({ campaign, world, records: events });
        assert.equal(chronicle.opening.prop.title, 'Sealed Note');
        assert.equal(chronicle.turns[0].prop.title, 'Dock Telemetry');

        const plainExport = formatStagePropText(chronicle.opening.prop);
        assert.ok(plainExport.includes('[Letter: Sealed Note]'));
        assert.ok(plainExport.includes('Meet behind the greenhouse'));
        assert.ok(!plainExport.includes('<em>'));
    });

    it('validates stage.props in look schema and fails closed to plain text when DOMPurify is absent', () => {
        const showLook = resolveUi({ overrides: { stage: { props: 'show' } } });
        assert.equal(showLook.stage.props, 'show');
        const plainLook = resolveUi({ overrides: { stage: { props: 'plain' } } });
        assert.equal(plainLook.stage.props, 'plain');
        assert.throws(() => checkUi({ overrides: { stage: { props: 'raw-html' } } }));

        // Minimal fake DOM without window.DOMPurify: must fail closed to plain text node
        const textNodes = [];
        const fakeDoc = {
            createDocumentFragment: () => ({
                childNodes: textNodes,
                appendChild(node) { textNodes.push(node); return node; },
            }),
            createTextNode: (value) => ({ nodeType: 3, nodeValue: value }),
        };
        const frag = buildSafeBlockNodes('<strong>Alert</strong> <script>evil()</script>', { plain: false, win: {}, doc: fakeDoc });
        assert.ok(frag);
        assert.equal(textNodes.length, 1);
        assert.equal(textNodes[0].nodeType, 3);
        assert.equal(textNodes[0].nodeValue, 'Alert evil()');
    });

    it('ties a clue to the found lead it names, by id only, and leaves other props alone', () => {
        const clue = parseStagePropLine('@prop clue paper: Tide Log | The keeper\'s last <em>tide log</em> lies in the net').prop;
        const def = (title, items, objects = []) => ({ title, items: items.map(name => ({ key: name, name })), objects: objects.map(name => ({ id: name, name })) });
        const state = { adventure: { puzzles: {
            'pz-1': { def: def('The Other Key', ['Keeper\'s last tide log']), status: 'solved' },
            'pz-2': { def: def('The Hatch on the Stair', ['Mended stair key'], ['Iron hatch on the stair']), status: 'hidden' },
            'pz-3': { def: def('Lost at Sea', ['Tide log', 'Wet chart']), status: 'open' },
        } } };
        const linked = linkPropToLead(clue, state);
        assert.equal(linked.sourceId, 'pz-3', 'open leads first');
        assert.deepEqual(publicStageProp(linked), linked, 'the id survives the public projection');
        assert.equal(linkPropToLead(clue, { adventure: { puzzles: { 'pz-1': state.adventure.puzzles['pz-1'] } } }).sourceId, 'pz-1', 'a solved lead still links');
        const hatch = parseStagePropLine('@prop clue ink: Iron hatch on the stair | Locked from above').prop;
        assert.equal(linkPropToLead(hatch, state).sourceId, undefined, 'a hidden lead never links');
        assert.equal(linkPropToLead(clue, { adventure: null }), clue);
        assert.equal(linkPropToLead(null, state), null);
        const own = { ...clue, sourceId: 'pz-9' };
        assert.equal(linkPropToLead(own, state).sourceId, 'pz-9');
        assert.ok(!JSON.stringify(linked).includes('Wet chart'), 'nothing of the lead itself rides on the prop');
    });
});
