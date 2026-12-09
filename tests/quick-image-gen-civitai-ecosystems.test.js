import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import {
    buildCivitaiWorkflowBody,
    CIVITAI_SUPPORTED_ECOSYSTEMS,
    describeCivitaiSupportedEcosystems,
    describeCivitaiSupportedUrnPrefixes,
    getCivitaiModelProblem,
    inferCivitaiEcosystem,
    parseCivitaiAirEcosystem,
} from '../public/scripts/extensions/quick-image-gen/lib/hosted-provider.js';

const source = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

// The checkpoint from issue #1179: a MOSS Image model, which CivitAI files under its own ecosystem.
const MOSS_IMAGE = 'urn:air:mossimage:checkpoint:civitai:3015644@3473330+3378062';
const SUPPORTED = 'Quick Image Gen supports SD 1.5 (sd1) and SDXL (sdxl) checkpoints: use a model URN that starts with urn:air:sd1: or urn:air:sdxl:';

const workflow = model => buildCivitaiWorkflowBody({
    model, prompt: 'a cat', negativePrompt: '', sampler: 'Euler a', steps: 20, cfgScale: 7, width: 512, height: 512, seed: 1, loras: {},
});

describe('CivitAI supported ecosystems', () => {
    test('one list names every ecosystem Quick Image Gen builds a request for', () => {
        expect(CIVITAI_SUPPORTED_ECOSYSTEMS.map(({ id }) => id)).toEqual(['sd1', 'sdxl']);
        expect(Object.isFrozen(CIVITAI_SUPPORTED_ECOSYSTEMS)).toBe(true);
        expect(Object.isFrozen(CIVITAI_SUPPORTED_ECOSYSTEMS[0])).toBe(true);
        expect(describeCivitaiSupportedEcosystems()).toBe('SD 1.5 (sd1) and SDXL (sdxl)');
        expect(describeCivitaiSupportedUrnPrefixes()).toBe('urn:air:sd1: or urn:air:sdxl:');
    });

    test('reads the ecosystem from an AIR, ignoring case and surrounding spaces', () => {
        expect(parseCivitaiAirEcosystem(MOSS_IMAGE)).toBe('mossimage');
        expect(parseCivitaiAirEcosystem('  URN:AIR:SDXL:checkpoint:civitai:716733@801501 ')).toBe('sdxl');
        expect(parseCivitaiAirEcosystem('civitai:4201@130072')).toBe('');
        expect(parseCivitaiAirEcosystem('')).toBe('');
        expect(parseCivitaiAirEcosystem(undefined)).toBe('');
    });

    test('accepts SD 1.5 and SDXL checkpoints, Pony and Illustrious included', () => {
        expect(getCivitaiModelProblem('urn:air:sd1:checkpoint:civitai:4384@128713')).toBe('');
        expect(getCivitaiModelProblem('urn:air:sdxl:checkpoint:civitai:716733@801501')).toBe('');
        expect(getCivitaiModelProblem('urn:air:sdxl:checkpoint:civitai:827184@2514310')).toBe('');
        expect(inferCivitaiEcosystem(' urn:air:SDXL:checkpoint:civitai:716733@801501')).toBe('sdxl');
    });

    test('names the rejected ecosystem and lists the supported ones', () => {
        const message = `CivitAI ecosystem "mossimage" is not supported. ${SUPPORTED}.`;
        expect(getCivitaiModelProblem(MOSS_IMAGE)).toBe(message);
        expect(() => inferCivitaiEcosystem(MOSS_IMAGE)).toThrow(message);
        expect(() => workflow(MOSS_IMAGE)).toThrow(message);
        expect(getCivitaiModelProblem('urn:air:flux1:checkpoint:civitai:618692@691639')).toBe(`CivitAI ecosystem "flux1" is not supported. ${SUPPORTED}.`);
    });

    test('explains an empty URN and one without an ecosystem', () => {
        expect(getCivitaiModelProblem('   ')).toBe(`No CivitAI model URN is set. ${SUPPORTED}.`);
        expect(getCivitaiModelProblem('4201@130072')).toBe(`CivitAI model URN "4201@130072" does not name an ecosystem. ${SUPPORTED}, copied from the model page's API tab.`);
        const long = `https://civitai.com/models/${'1'.repeat(90)}`;
        expect(getCivitaiModelProblem(long)).toContain(`"${long.slice(0, 77)}..."`);
    });

    test('sends a trimmed URN with its ecosystem', () => {
        const body = workflow('  urn:air:sdxl:checkpoint:civitai:716733@801501\n');
        expect(body.steps[0].input).toMatchObject({ engine: 'sdcpp', ecosystem: 'sdxl', model: 'urn:air:sdxl:checkpoint:civitai:716733@801501' });
    });
});

describe('CivitAI settings guidance', () => {
    const index = source('public/scripts/extensions/quick-image-gen/index.js');

    test('the Model URN field explains which ecosystems work, from the shared list', () => {
        expect(index).toContain('<input id="qig-civitai-model" type="text" value="${esc(s.civitaiModel)}" placeholder="urn:air:sd1:checkpoint:civitai:4201@130072" aria-describedby="qig-civitai-ecosystem-hint">');
        expect(index).toContain('<small id="qig-civitai-ecosystem-hint">${esc(getCivitaiEcosystemHint())}</small>');
        expect(index).toContain('return `Supported ecosystems: ${describeCivitaiSupportedEcosystems()}. Pony and Illustrious checkpoints count as SDXL. The URN must start with ${describeCivitaiSupportedUrnPrefixes()}`;');
    });

    test('the status card warns about an unsupported model before Generate', () => {
        expect(index).toContain('const civitaiModelProblem = s.provider === "civitai" ? getCivitaiModelProblem(s.civitaiModel) : "";');
        expect(index).toContain('if (civitaiModelProblem) warnings.push(civitaiModelProblem);');
    });

    test('the hint is in the English catalogue so it can be translated', () => {
        const catalogue = JSON.parse(source('public/locales/neconyan/en.json'));
        const key = 'Supported ecosystems: ${0}. Pony and Illustrious checkpoints count as SDXL. The URN must start with ${1}';
        expect(catalogue[key]).toBe(key);
    });
});
