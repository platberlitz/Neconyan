import { fitControls, fitPages, splitToFit } from '../public/scripts/boxes-and-kitties/components/page-fit.js';
import { beatsForLines, stageActorsForBeat } from '../public/scripts/boxes-and-kitties/shared/beats.js';
import { bareSpeech, quoteSpeech, renderAside, renderBubble } from '../public/scripts/boxes-and-kitties/components/bubble.js';
import { unmark } from '../public/scripts/boxes-and-kitties/shared/narration-format.js';
import { h } from '../public/scripts/boxes-and-kitties/ui.js';
import { installFakeDom } from './boxes-and-kitties-fake-dom.js';

/** A deterministic substitute for browser layout: measure only the story and its attachments. */
function measurePages(beats, attachment, contextBeat, prefix, height = 140, prefixIndex = 0) {
    const doc = installFakeDom();
    global.getComputedStyle = () => ({ maxHeight: `${height}px` });
    const create = doc.createElement;
    doc.createElement = tag => {
        const node = create(tag);
        // A live caret occupies a line even before the first word arrives.
        Object.defineProperty(node, 'scrollHeight', {
            get: () => node.querySelectorAll('.bk-bubble-text, .attachment')
                .reduce((length, item) => length + item.textContent.length, node.querySelector('.bk-live-caret') ? 16 : 0),
        });
        node.clientHeight = height;
        return node;
    };
    const track = h('div', { class: 'bk-pages' });
    const element = h('div', { class: 'bk-story-pager' }, [track]);
    const pages = beats.map((beat, i) => {
        const bubbles = contextBeat ? renderAside(beat, contextBeat) : [renderBubble(beat)];
        if (beat.live) {
            const line = bubbles[0].querySelector('.bk-spoken-line');
            line.replaceChildren(doc.createTextNode(''), h('span', { class: 'bk-live-caret' }));
        }
        return {
            at: [i, 0], beat, contextBeat, live: beat.live,
            node: h('div', { class: 'bk-page-inner' }, [
                i === prefixIndex ? prefix?.() : null,
                ...bubbles,
                i === beats.length - 1 ? attachment?.() : null,
            ]),
        };
    });
    return fitPages(pages, { track, element, index: () => 0 }).pages;
}

describe('Boxes & Kitties beat auto-pagination and stage actor continuity', () => {
    const upTo = limit => part => part.length <= limit;
    const words = parts => parts.map(part => part.text).join(' ');

    test('splits a long text at sentence ends, and every word appears once and in order', () => {
        const text = [
            'The lantern swings low over the wet flagstones while rain taps against the copper awning.',
            'Three alleys branch away into the fog, each smelling of wet timber, salt water, and toasted chestnuts.',
            'A brass bell chimes once from the watchtower above the wharf, warning latecomers that the harbour chain is rising.',
        ].join(' ');
        const parts = splitToFit(text, upTo(140));
        expect(parts).toHaveLength(3);
        for (const part of parts) {
            expect(part.text.length).toBeLessThanOrEqual(140);
            expect(part.text.endsWith('.')).toBe(true);
            expect(text.slice(part.from).trim().startsWith(part.text)).toBe(true);
        }
        expect(words(parts)).toBe(text);
        expect(splitToFit(text, () => true)).toEqual([{ from: 0, text }]);
    });

    test('splits a very long sentence at a comma, then at a space, and only then inside a word', () => {
        const commas = 'She counted the lamps along the quay, the ropes coiled beneath them, the gulls asleep on the rail and the boats beyond.';
        expect(splitToFit(commas, upTo(70))[0].text).toBe('She counted the lamps along the quay, the ropes coiled beneath them,');
        const spaces = 'one two three four five six seven eight nine ten';
        const parts = splitToFit(spaces, upTo(14));
        expect(parts[0].text).toBe('one two three');
        expect(words(parts)).toBe(spaces);
        expect(splitToFit('a'.repeat(25), upTo(10)).map(part => part.text).join('')).toBe('a'.repeat(25));
        expect(splitToFit('no room at all', () => false).map(part => part.text).join('')).toBe('noroomatall');
    });

    test('does not end a page after a title such as Mr.', () => {
        expect(splitToFit('We asked for Mr. Pell at the desk by the door.', upTo(20))[0].text).not.toMatch(/Mr\.$/);
    });

    test('moves words onto a short final sentence without dropping punctuation', () => {
        const text = 'The rain rattled on the tiles, but he kept counting. “Wait!”';
        const parts = splitToFit(text, upTo(53));
        expect(parts).toHaveLength(2);
        expect(words(parts)).toBe(text);
        expect(parts[1].text.length).toBeGreaterThan(15);
        expect(parts.every(part => part.text.length <= 53)).toBe(true);
    });

    test('retains the exact speech, tone and identity on every numbered page', () => {
        const text = `${'The bells are ringing across the harbour and the tide gate is jamming fast, '.repeat(6)}hurry!!`;
        const [beat] = beatsForLines([{ tag: 'say', speaker: 'guard', text }], '', {
            state: { npcs: [{ id: 'guard', name: 'Harbour Guard' }], party: [] },
        });
        const pages = measurePages([beat]);
        const bubbles = pages.map(page => page.node.querySelector('.bk-bubble'));
        expect(pages.length).toBeGreaterThan(2);
        expect(pages.map(page => page.beat.text).join(' ')).toBe(text);
        expect(bubbles.map(bubble => bubble.querySelector('.bk-bubble-part').textContent)).toEqual(pages.map((_, i) => `${i + 1}/${pages.length}`));
        for (const bubble of bubbles) {
            expect(bubble.dataset.bkLineTone).toBe('exclaim');
            expect(bubble.dataset.bkSpeakerId).toBe('guard');
            expect(bubble.querySelector('.bk-bubble-name').textContent).toBe('Harbour Guard');
        }
    });

    test('leaves a report that fits intact and keeps a long report, result and attachment exactly once', () => {
        const report = { kind: 'report', tag: 'narrate', text: 'Check the lock.', roll: '17', outcomeWord: 'Pass' };
        const [short] = measurePages([report]);
        expect(short.beat).toBe(report);
        expect(short.node.querySelector('.bk-bubble-part')).toBeNull();
        const detail = [
            'The lantern swings low over the wet flagstones while rain taps against the copper awning.',
            'Three alleys branch away into the fog, each smelling of wet timber, salt water, and toasted chestnuts.',
        ].join(' ');
        const attachment = 'The sealed envelope was found beside the door.';
        const pages = measurePages([{ ...report, detail }], () => h('p', { class: 'attachment', text: attachment }));
        const shown = selector => pages.flatMap(page => page.node.querySelectorAll(selector).map(node => node.textContent));
        expect(pages.length).toBeGreaterThan(2);
        expect(shown('.bk-bubble-report-what')).toEqual([report.text]);
        expect(shown('.bk-report-roll')).toEqual(['17']);
        expect(shown('.bk-report-outcome')).toEqual(['Pass']);
        expect(shown('.bk-bubble-report-detail').join(' ')).toBe(detail);
        expect(shown('.attachment')).toEqual([attachment]);
    });

    test('keeps an empty live speech and its caret when the ruling fills the previous page', () => {
        const beat = { kind: 'spoken', tag: 'say', text: '', role: 'npc', speakerId: 'guard', speakerName: 'Harbour Guard', live: true };
        const ruling = 'R'.repeat(140);
        const pages = measurePages([beat], null, null, () => h('p', { class: 'attachment', text: ruling }));
        expect(pages.map(page => page.at)).toEqual([[0, -1], [0, 0]]);
        expect(pages[0].node.textContent).toBe(ruling);
        expect(pages[1].beat).toBe(beat);
        expect(pages[1].node.querySelector('.bk-bubble-name').textContent).toBe('Harbour Guard');
        expect(pages[1].node.querySelector('.bk-spoken-line').textContent).toBe('');
        expect(pages[1].node.querySelector('.bk-live-caret')).not.toBeNull();
    });

    test('preserves pages before a ruling when longer speech moves onto its own pages', () => {
        const preceding = ['The fog rolls in.', 'Footsteps echo down the passage.'];
        const speech = 'The lantern on the far side flickers twice before dropping in the grass.';
        const pages = measurePages([
            ...preceding.map(text => ({ tag: 'narrate', text })),
            { tag: 'say', text: speech, role: 'npc', speakerName: 'Harbour Guard' },
        ], null, null, () => h('p', { class: 'attachment', text: 'R'.repeat(140) }), 140, 2);
        expect(pages.map(page => page.at)).toEqual([[0, 0], [1, 0], [2, -1], [2, 0]]);
        expect(pages.slice(0, 2).map(page => page.beat.text)).toEqual(preceding);
        expect(pages[2].node.querySelector('.attachment')).not.toBeNull();
        expect(pages[3].beat.text).toBe(speech);
    });

    test('keeps an empty live speech below a ruling when there is room for it', () => {
        const beat = { kind: 'spoken', tag: 'say', text: '', role: 'npc', speakerId: 'guard', speakerName: 'Harbour Guard', live: true };
        const ruling = 'R'.repeat(120);
        const pages = measurePages([beat], null, null, () => h('p', { class: 'attachment', text: ruling }));
        expect(pages.map(page => page.at)).toEqual([[0, 0]]);
        expect(pages[0].node.querySelector('.attachment').textContent).toBe(ruling);
        expect(pages[0].node.querySelector('.bk-spoken-line').textContent).toBe('');
        expect(pages[0].node.querySelector('.bk-live-caret')).not.toBeNull();
    });

    test('keeps the full line together when the available space is less than a word', () => {
        const text = 'Lanterns shudder in the wind as rain fills the courtyard.';
        const pages = measurePages([{ tag: 'narrate', text }], null, null, null, 1);
        expect(pages).toHaveLength(1);
        expect(pages[0].node.querySelector('.bk-bubble-text').textContent).toBe(text);
        expect(pages[0].className).toContain('bk-page--full-content');
    });

    test.each([140, 0])('keeps long choices intact and bounds the layout work when even one word cannot fit in %i px', height => {
        const doc = installFakeDom();
        const create = doc.createElement;
        let layouts = 0;
        doc.createElement = tag => {
            const node = create(tag);
            node.clientHeight = height;
            Object.defineProperty(node, 'scrollHeight', {
                get: () => {
                    layouts++;
                    return 140 + 2 * node.querySelectorAll('.bk-plaque-text')
                        .reduce((length, label) => length + label.textContent.length, 0);
                },
            });
            return node;
        };
        const track = h('div', { class: 'bk-pages' });
        const element = h('div', { class: 'bk-story-pager' }, [track]);
        h('div', { class: 'bk-table-view' }, [element]);
        const captions = [
            'The guard listens to the rain and watches the old gate. '.repeat(9).trim(),
            'Follow the wet footprints left in the lane that nobody takes after dark. '.repeat(6).trim(),
        ];
        const controls = captions.map(text => h('button', { class: 'bk-plaque' }, [h('span', { class: 'bk-plaque-text', text })]));
        const node = h('div', { class: 'bk-page-choices' }, [h('div', { class: 'bk-choices' }, controls)]);
        const { pages, restore } = fitControls([{ node, kind: 'choices', className: 'bk-page--choices' }], { track, element, index: () => 0 });
        expect(pages).toHaveLength(2);
        expect(pages.map(page => page.node.querySelector('button'))).toEqual(controls);
        expect(pages.map(page => page.node.querySelector('.bk-plaque-text').textContent)).toEqual(captions);
        expect(pages.every(page => page.className.includes('bk-page--full-content'))).toBe(true);
        expect(layouts).toBeLessThan(30);
        restore();
        expect(node.querySelectorAll('button')).toEqual(controls);
    });

    test('measures earlier choice pages as continuations and the last page as a button', () => {
        const doc = installFakeDom();
        const create = doc.createElement;
        doc.createElement = tag => {
            const node = create(tag);
            node.clientHeight = 140;
            Object.defineProperty(node, 'scrollHeight', {
                get: () => node.querySelectorAll('.bk-plaque').reduce((height, card) => {
                    const words = card.textContent.trim().split(/\s+/).length;
                    return height + words * (card.classList.contains('bk-choice-continuation') ? 90 : 55);
                }, 0),
            });
            return node;
        };
        const track = h('div', { class: 'bk-pages' });
        const element = h('div', { class: 'bk-story-pager' }, [track]);
        h('div', { class: 'bk-table-view' }, [element]);
        const choice = h('button', { class: 'bk-plaque' }, [h('span', { class: 'bk-plaque-text', text: 'Ask the dockhands first' })]);
        const node = h('div', { class: 'bk-page-choices' }, [h('div', { class: 'bk-choices' }, [choice])]);
        const { pages, restore } = fitControls([{ node, kind: 'choices', className: 'bk-page--choices' }], { track, element, index: () => 0 });
        expect(pages.map(page => page.node.querySelector('.bk-plaque-text').textContent)).toEqual(['Ask', 'the', 'dockhands first']);
        expect(pages.map(page => page.node.querySelector('button'))).toEqual([null, null, choice]);
        expect(pages.every(page => !page.className.includes('bk-page--full-content'))).toBe(true);
        restore();
        expect(choice.textContent).toBe('Ask the dockhands first');
    });

    test('splits a fight card that is taller than the page, and keeps its button', () => {
        const doc = installFakeDom();
        const create = doc.createElement;
        doc.createElement = tag => {
            const node = create(tag);
            node.clientHeight = 140;
            Object.defineProperty(node, 'scrollHeight', { get: () => 2 * node.textContent.length });
            return node;
        };
        const track = h('div', { class: 'bk-pages' });
        const element = h('div', { class: 'bk-story-pager' }, [track]);
        h('div', { class: 'bk-table-view' }, [element]);
        const caption = 'A hill troll and two goblins stand between you and the ford, and none of them has eaten since the bridge fell.';
        const fight = h('button', { class: 'bk-plaque' }, [h('span', { class: 'bk-plaque-text', text: caption })]);
        const card = h('div', { class: 'bk-encounter' }, [h('p', { class: 'bk-quiet', text: 'Or stand and fight. The battle runs until one side gives way.' }), fight]);
        const node = h('div', { class: 'bk-page-choices' }, [h('div', { class: 'bk-choices' }, [card])]);
        const { pages, restore } = fitControls([{ node, kind: 'choices', className: 'bk-page--choices' }], { track, element, index: () => 0 });
        expect(pages.length).toBeGreaterThan(2);
        expect(pages.some(page => page.className.includes('bk-page--full-content'))).toBe(false);
        expect(pages.flatMap(page => page.node.querySelectorAll('.bk-plaque-text')).map(part => part.textContent).join(' ')).toBe(caption);
        expect(pages.at(-1).node.querySelector('button')).toBe(fight);
        restore();
        expect(fight.querySelector('.bk-plaque-text').textContent).toBe(caption);
    });

    test('gives the costs and the odds of a choice pages of their own when its words have no room beside them', () => {
        const doc = installFakeDom();
        const create = doc.createElement;
        doc.createElement = tag => {
            const node = create(tag);
            node.clientHeight = 74;
            // The odds leave the words beside them no whole line, and the costs take one below.
            Object.defineProperty(node, 'scrollHeight', {
                get: () => {
                    const words = node.querySelector('.bk-plaque-text')?.textContent.length || 0;
                    const odds = node.querySelector('.bk-odds');
                    return (words && odds ? 80 : words > 14 ? 90 : 60) + (words && node.querySelector('.bk-plaque-meta') ? 30 : 0);
                },
            });
            return node;
        };
        const track = h('div', { class: 'bk-pages' });
        const element = h('div', { class: 'bk-story-pager' }, [track]);
        h('div', { class: 'bk-table-view' }, [element]);
        const caption = 'Ride hard down the steep gully';
        const choice = h('button', { class: 'bk-plaque' }, [
            h('span', { class: 'bk-plaque-text', text: caption }),
            h('span', { class: 'bk-odds', text: '40%, Standard' }),
            h('span', { class: 'bk-plaque-meta', text: 'Could cost: Health' }),
        ]);
        const node = h('div', { class: 'bk-page-choices' }, [h('div', { class: 'bk-choices' }, [choice])]);
        const { pages, restore } = fitControls([{ node, kind: 'choices', className: 'bk-page--choices' }], { track, element, index: () => 0 });
        expect(pages.some(page => page.className.includes('bk-page--full-content'))).toBe(false);
        expect(pages.map(page => page.node.textContent).join(' ')).toBe(`40%, Standard Could cost: Health ${caption}`);
        expect(pages.at(-1).node.querySelector('button')).toBe(choice);
        restore();
        expect(choice.textContent).toBe(`${caption}40%, StandardCould cost: Health`);
    });

    test('leaves out the reminder above an aside when both cannot fit, and never gives it a page', () => {
        const spoken = { tag: 'say', text: 'We can go back when the watch returns. I left the light on by the stairs.', speakerName: 'Ada' };
        const aside = { tag: 'aside', text: 'She means the stairs next to the pantry. The other stairs were bricked up when the foundations slipped.', speakerName: 'Ada' };
        const pages = measurePages([aside], null, spoken);
        expect(pages).toHaveLength(1);
        expect(pages[0].node.querySelector('.bk-bubble-text').textContent).toBe(aside.text);
        expect(pages[0].node.querySelector('.bk-bubble--context')).toBeNull();
        expect(pages[0].node.textContent).not.toContain('the watch returns');
        expect(pages.every(page => page.className !== 'bk-page--full-content')).toBe(true);
    });

    test('uses one set of quotes for speech and keeps dialogue mixed with actions readable', () => {
        expect(bareSpeech('"Close the case."')).toBe('Close the case.');
        expect(bareSpeech('closes the case."')).toBe('closes the case.');
        expect(bareSpeech('"Yes," she said, "now."')).toBe('"Yes," she said, "now."');
        expect(quoteSpeech('“"Close the case."”')).toBe('‘Close the case.’');
        expect(quoteSpeech(unmark('*Folds arms* "There is nobody here."'))).toBe('Folds arms "There is nobody here."');
    });

    test('takes the marks off emphasis and leaves other asterisks alone', () => {
        expect(unmark('She *really. Truly* meant **it**.')).toBe('She really. Truly meant it.');
        expect(unmark('5*3 and 2 * 4 * 6')).toBe('5*3 and 2 * 4 * 6');
        expect(unmark('Footnote*')).toBe('Footnote*');
    });

    test('keeps GM sprite visible and softly dimmed during narration, brightening on GM speech and aside beats', () => {
        const gmUrl = '/img/boxes-and-kitties/core/gm-neutral.webp';
        const npcUrl = '/api/boxes-and-kitties/campaigns/abcdefghijklmnopqrst/portrait';
        const gm = { name: 'Beau', portraitUrl: gmUrl, isCatArt: true, expression: 'neutral' };

        const narration = stageActorsForBeat(
            { role: 'gm', tag: 'narrate', text: 'Rain settles on the quay.' },
            { gm },
        );
        expect(narration.primary).toMatchObject({ role: 'gm', portraitUrl: gmUrl, state: 'dimmed' });

        const gmSpeech = stageActorsForBeat(
            { role: 'gm', tag: 'say', text: 'Mind the loose board.' },
            { gm },
        );
        expect(gmSpeech.primary).toMatchObject({ role: 'gm', portraitUrl: gmUrl, state: 'active' });

        const gmAside = stageActorsForBeat(
            { role: 'gm', tag: 'aside', text: 'You hear a soft purr.' },
            { gm },
        );
        expect(gmAside.primary).toMatchObject({ role: 'gm', state: 'active' });

        const npcTurn = stageActorsForBeat(
            { role: 'npc', tag: 'say', speakerId: 'npc-1', speakerName: 'Rook', portraitUrl: npcUrl, isCatArt: false },
            { gm },
        );
        expect(npcTurn.primary).toMatchObject({ role: 'npc', name: 'Rook', portraitUrl: npcUrl, state: 'active' });
        expect(npcTurn.secondary).toMatchObject({ role: 'gm', portraitUrl: gmUrl, state: 'dimmed' });
        expect(npcTurn.speakerId).toBe('npc-1');
        expect(npcTurn.primary.actorId).toBe('npc-1');

        const choices = stageActorsForBeat(null, { gm, pageKind: 'choices' });
        expect(choices.speakerId).toBeNull();
        expect(choices.primary).toMatchObject({ role: 'gm', state: 'dimmed' });
        expect(choices.secondary).toBeNull();
    });

    test('respects Kittyless mode by hiding cat-art sprites while preserving non-cat portraits', () => {
        const gmUrl = '/img/boxes-and-kitties/core/gm-neutral.webp';
        const npcUrl = '/api/boxes-and-kitties/campaigns/abcdefghijklmnopqrst/portrait';
        const gm = { name: 'Beau', portraitUrl: gmUrl, isCatArt: true };
        const npc = { role: 'npc', tag: 'say', speakerId: 'npc-1', speakerName: 'Rook', portraitUrl: npcUrl, isCatArt: false };
        const res = stageActorsForBeat(npc, { gm, kittyless: true });
        expect(res.primary).toMatchObject({ name: 'Rook', state: 'active' });
        expect(res.secondary).toBeNull();
    });

    test('never promotes the GM as primary actor on a player beat without persona art', () => {
        const gmUrl = '/img/boxes-and-kitties/core/gm-neutral.webp';
        const gm = { name: 'Beau', portraitUrl: gmUrl, isCatArt: true };
        const pcBeat = { role: 'player', tag: 'player', speakerId: 'pc', speakerName: 'Lady Sera', portraitUrl: '', text: 'Wait here.' };
        const res = stageActorsForBeat(pcBeat, { gm, persona: null, personaMode: 'auto' });
        expect(res.primary).toBeNull();
        expect(res.secondary).toMatchObject({ role: 'gm', state: 'dimmed' });
    });

    test('resolves NPC asides under the NPC with an Aside badge while keeping empty asides as GM', async () => {
        const { beatsForLines } = await import('../public/scripts/boxes-and-kitties/shared/beats.js');
        const view = {
            gm: { displayName: 'Beau', portrait: 'img/boxes-and-kitties/gm-beau-neutral.webp' },
            state: {
                sheet: { name: 'Pip' },
                npcs: [{ id: 'ada', name: 'Ada Marsh', role: 'harbourmaster', sprite: 'img/boxes-and-kitties/ada.webp' }],
                party: [],
            },
        };
        const beats = beatsForLines([
            { tag: 'aside', text: 'Keep your eyes peeled.' },
            { tag: 'aside', speaker: 'ada', expression: 'smug', text: 'She hid the spare key.' },
        ], '', view);
        expect(beats[0]).toMatchObject({ role: 'gm', speakerName: 'Beau', tag: 'aside', badge: '' });
        expect(beats[1]).toMatchObject({ role: 'npc', speakerId: 'ada', speakerName: 'Ada Marsh', tag: 'aside', expression: 'smug', badge: 'Aside', badgeTone: 'aside' });
    });
});
