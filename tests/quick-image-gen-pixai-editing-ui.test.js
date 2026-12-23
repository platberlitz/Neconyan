import { readFileSync } from 'node:fs';
import { describe, expect, test } from '@jest/globals';
import {
    PIXAI_DEFAULT_SDEDIT_PRESET,
    PIXAI_TOOLBOX_TOOLS,
    normalizePixaiEdit,
} from '../public/scripts/extensions/quick-image-gen/lib/pixai-editing.js';
import { buildPixaiEditSpec, humanisePixaiLabel } from '../public/scripts/extensions/quick-image-gen/lib/pixai-editing-ui.js';

const source = (file) => readFileSync(new URL(`../public/scripts/extensions/quick-image-gen/${file}`, import.meta.url), 'utf8');
const base = { source: 'data:image/png;base64,QkFTRQ==', width: 848, height: 1280 };
const mask = { source: 'data:image/png;base64,TUFTSw==', width: 848, height: 1280 };
const masked = { source: 'data:image/png;base64,TUFTS0VE', width: 848, height: 1280 };
const painted = { base, mask, masked };

async function refusal(run) {
    try {
        await run();
    } catch (error) {
        return error;
    }
    throw new Error('expected the edit to be refused');
}

describe('PixAI editing dialog logic', () => {
    test('option names become readable labels', () => {
        expect(humanisePixaiLabel('twin-tails')).toBe('Twin tails');
        expect(humanisePixaiLabel('long-sleeves')).toBe('Long sleeves');
        expect(humanisePixaiLabel('outfit')).toBe('Outfit');
        expect(humanisePixaiLabel('')).toBe('');
    });

    test('a redraw carries its strength and preset', () => {
        const spec = buildPixaiEditSpec({ kind: 'redraw', prompt: '  a red scarf ', strength: '0.4', sdeditPreset: 'following' }, { base });
        expect(spec).toEqual({ edit: { kind: 'redraw', base, strength: 0.4, sdeditPreset: 'following' }, prompt: 'a red scarf' });
        expect(normalizePixaiEdit(spec.edit)).toMatchObject(spec.edit);
    });

    test('a redraw falls back to the default preset and refuses a strength outside 0 to 1', async () => {
        const spec = buildPixaiEditSpec({ kind: 'redraw', prompt: 'x', strength: '1', sdeditPreset: 'made-up' }, { base });
        expect(spec.edit.sdeditPreset).toBe(PIXAI_DEFAULT_SDEDIT_PRESET);
        expect(spec.edit.strength).toBe(1);
        expect((await refusal(() => buildPixaiEditSpec({ kind: 'redraw', prompt: 'x', strength: '1.5' }, { base }))).message).toBe('PixAI strength runs from 0 to 1.');
    });

    test('the prompt and the picture are required', async () => {
        expect((await refusal(() => buildPixaiEditSpec({ kind: 'redraw', prompt: '   ' }, { base }))).message).toBe('Prompt cannot be empty');
        expect((await refusal(() => buildPixaiEditSpec({ kind: 'redraw', prompt: 'x' }, {}))).message).toBe('Choose the image for PixAI to edit.');
    });

    test('a painted area is sent without a strength until the person sets one', () => {
        const loose = buildPixaiEditSpec({ kind: 'inpaint', prompt: 'a red scarf', strength: '' }, painted);
        expect(loose.edit).toEqual({ kind: 'inpaint', base, mask, masked });
        const firm = buildPixaiEditSpec({ kind: 'inpaint', prompt: 'a red scarf', strength: '0.5' }, painted);
        expect(firm.edit).toEqual({ kind: 'inpaint', base, mask, masked, strength: 0.5 });
    });

    test('an unpainted area is refused with the reason and the first thing to try', async () => {
        const error = await refusal(() => buildPixaiEditSpec({ kind: 'inpaint', prompt: 'x' }, { base }));
        expect(error.message).toBe('PixAI needs the mask and the masked image together. Paint the area again.');
    });

    test('an extended canvas becomes the base picture and keeps the offset of the original', () => {
        const outpaintBase = { source: 'data:image/png;base64,Q0FOVkFT', width: 1344, height: 1024 };
        const spec = buildPixaiEditSpec(
            { kind: 'outpaint', prompt: 'a wider beach' },
            { base, outpaintBase, mask: { ...mask, width: 1344, height: 1024 }, masked: { ...masked, width: 1344, height: 1024 }, offset: { left: '32', top: 0, right: 288, bottom: 0 } },
        );
        expect(spec.edit).toEqual({ kind: 'outpaint', base: outpaintBase, mask: spec.edit.mask, masked: spec.edit.masked, offset: { left: 32, top: 0 } });
        expect(spec.edit.base.width).toBe(1344);
        expect(normalizePixaiEdit(spec.edit)).toMatchObject(spec.edit);
    });

    test('an extension without new pixels is refused', async () => {
        const error = await refusal(() => buildPixaiEditSpec({ kind: 'outpaint', prompt: 'x' }, { base }));
        expect(error.message).toBe('PixAI outpaint needs a mask over the new area. Extend the canvas again.');
    });

    test('a Toolbox outfit with a colour and a strength', () => {
        const spec = buildPixaiEditSpec(
            {
                kind: 'toolbox',
                prompt: 'x',
                toolbox: {
                    tool: 'outfit-swap',
                    mode: 'preset',
                    values: { outfit: { option: 'kimono' }, color: { useColor: true, color: '#c0392b' } },
                    strength: '0.8',
                },
            },
            { subject: base },
        );
        expect(spec.edit).toEqual({
            kind: 'toolbox',
            toolbox: { key: 'outfit-swap', mode: 'preset', values: { outfit: { option: 'kimono' }, color: { color: '#C0392B' } }, strength: 0.8 },
            subject: base,
        });
        // The saved shape pads the edit with an empty reference and a blank upload ID.
        expect(normalizePixaiEdit(spec.edit)).toMatchObject(spec.edit);
    });

    test('a Toolbox pose in the person\'s own words carries no strength', () => {
        const spec = buildPixaiEditSpec(
            { kind: 'toolbox', prompt: 'x', toolbox: { tool: 'pose-tweaks', mode: 'describe', values: { pose: { option: '__custom', text: 'sitting cross-legged' } }, strength: '0.7' } },
            { subject: base },
        );
        expect(spec.edit.toolbox).toEqual({ key: 'pose-tweaks', mode: 'describe', values: { pose: { text: 'sitting cross-legged' } } });
        expect(spec.edit).not.toHaveProperty('reference');
    });

    test('a Toolbox mode that needs a reference picture refuses to run without one', async () => {
        const state = { kind: 'toolbox', prompt: 'x', toolbox: { tool: 'pose-tweaks', mode: 'reference', values: {} } };
        expect((await refusal(() => buildPixaiEditSpec(state, { subject: base }))).message).toBe('This PixAI Toolbox edit needs a reference image.');
        const spec = buildPixaiEditSpec(state, { subject: base, reference: mask });
        expect(spec.edit.reference).toBe(mask);
        expect(spec.edit.toolbox.values).toEqual({});
    });

    test('an unknown Toolbox tool or a missing picture is refused', async () => {
        expect((await refusal(() => buildPixaiEditSpec({ kind: 'toolbox', prompt: 'x', toolbox: { tool: 'nope', mode: 'default', values: {} } }, { subject: base }))).message).toBe('Choose a PixAI Toolbox edit first.');
        expect((await refusal(() => buildPixaiEditSpec({ kind: 'toolbox', prompt: 'x', toolbox: { tool: 'restyle', mode: 'default', values: { style: { option: 'chibi' } } } }, {}))).message).toBe('Choose the image for PixAI to edit.');
    });

    test('every Toolbox tool builds with its first mode and the first listed option of each setting', () => {
        for (const tool of PIXAI_TOOLBOX_TOOLS) {
            const mode = tool.modes[0];
            const values = Object.fromEntries(mode.params.filter((param) => param.kind === 'option').map((param) => [param.key, { option: param.options[0] }]));
            const state = { kind: 'toolbox', prompt: 'x', toolbox: { tool: tool.key, mode: mode.key, values } };
            const subject = { source: `data:image/png;base64,${Buffer.from(tool.key).toString('base64')}`, width: 512, height: 512 };
            const spec = buildPixaiEditSpec(state, { subject });
            expect(spec.edit.toolbox).toEqual({ key: tool.key, mode: mode.key, values });
            expect(normalizePixaiEdit(spec.edit)).toMatchObject(spec.edit);
            expect(normalizePixaiEdit(spec.edit).reference).toBeNull();
        }
    });
});

describe('Quick Image Gen wires PixAI editing into the browser', () => {
    const index = source('index.js');
    const styles = source('style.css');

    test('reference pictures are a saved PixAI setting that follows the character like the other lists', () => {
        expect(index).toMatch(/\n {4}pixaiRefImages: \[\],/);
        expect(index).toMatch(/pixai: \["pixaiKey", "pixaiModel", "pixaiMode", "pixaiPromptHelper", "pixaiLoras", "pixaiRefImages"\]/);
        expect(index).toMatch(/if \(s\.provider === "pixai"\) return s\.pixaiRefImages \|\| \[\];/);
        expect(index).toMatch(/pixaiRefImages: \[\.\.\.\(s\.pixaiRefImages \|\| \[\]\)\]/);
        expect(index).toMatch(/"nanogptRefImages", "pixaiRefImages", "kieRefImages"\]\)/);
        expect(index).toMatch(/settings\.pixaiRefImages = \[\];/);
    });

    test('the picture popups open the editing dialog', () => {
        expect(index).toMatch(/<button id="qig-edit-with-pixai" title="[^"]+">/);
        expect(index).toMatch(/<button id="qig-batch-edit-with-pixai" title="[^"]+">/);
        expect(index).toMatch(/document\.getElementById\("qig-edit-with-pixai"\)\.onclick = \(e\) => \{/);
        expect(index).toMatch(/document\.getElementById\("qig-batch-edit-with-pixai"\)\.onclick = \(e\) => \{/);
        expect(index).toMatch(/<div id="qig-pixai-reference-fields" class="qig-field">/);
        expect(index).toMatch(/<div id="qig-pixai-refs" class="qig-ref-grid"><\/div>/);
    });

    test('the edit chosen in the dialog reaches the one PixAI generator and is dropped afterwards', () => {
        expect(index).toMatch(/settings\.provider === "pixai" && pendingPixaiEdit && !options\.pixaiEdit && !options\.externalRun\s*\?\s*\{ \.\.\.options, pixaiEdit: pendingPixaiEdit \}/);
        expect(index).toMatch(/const edit = pixaiEditFromSettings\(\{ \.\.\.s, pixaiEdit: options\.pixaiEdit \}\);/);
        expect(index).toMatch(/pendingPixaiEdit = null;/);
        const start = index.indexOf('async function generatePixaiEdit(');
        expect(start).toBeGreaterThan(0);
        const body = index.slice(start, index.indexOf('\nasync function ', start + 1));
        expect(body).toMatch(/createPixaiEditTask\(\{ url, body, apiKey, fetchImpl: fetch, signal \}\)/);
        expect(body).not.toMatch(/\bcreatePixaiTask\(/);
        // The upload never receives the key: only the PixAI task submission and polling do.
        expect(body).toMatch(/resolvePixaiEditMediaIds\(/);
        expect(body).toMatch(/pollPixaiTask\(/);
    });

    test('the paint canvas keeps its touch gestures and the dialog styles avoid forced rules', () => {
        expect(styles).toMatch(/\.qig-pixai-edit-paint \{\s*touch-action: none;/);
        const block = styles.slice(styles.indexOf('PixAI editing dialog'));
        expect(block).not.toMatch(/!important/);
        expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(block).not.toMatch(/transition|animation/);
    });
});
