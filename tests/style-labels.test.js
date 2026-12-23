import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { knowledgeRevision, topics } from '../public/scripts/neconyan-assistant-knowledge/index.js';

const publicRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const read = file => fs.readFileSync(path.join(publicRoot, file), 'utf8');

function scripts(directory = publicRoot) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) return entry.name === 'lib' || entry.name === 'third-party' ? [] : scripts(file);
        return entry.name.endsWith('.js') ? [file] : [];
    });
}

describe('automatic style and help labels', () => {
    test('no script or page writes a label for a sheet in css by hand', () => {
        const handWritten = /css\/[\w/${}.-]+\.css\?v=/;
        const offenders = scripts().filter(file => handWritten.test(fs.readFileSync(file, 'utf8')));
        expect(offenders.map(file => path.relative(publicRoot, file))).toEqual([]);
        expect(read('style.css')).not.toMatch(/@import url\([^)]*\?v=/);
        // The icon sheets keep the labels that tests/catline-icons.test.js pins; the server replaces them.
        const links = read('index.html').match(/"(?:style|css\/[\w/-]+)\.css\?v=/g) ?? [];
        expect(links.filter(link => !link.includes('css/neconyan-icons'))).toEqual([]);
    });

    test('the page has the label block before the script that first needs it', () => {
        const html = read('index.html');
        const block = html.indexOf('<script type="application/json" id="neconyan-style-labels">{}</script>');
        expect(block).toBeGreaterThan(-1);
        expect(html.indexOf('localStorage.getItem(\'sb-theme\')')).toBeGreaterThan(block);
    });

    test('the help revision follows the help text and stays three characters long', () => {
        const revision = knowledgeRevision(topics);
        expect(revision).toMatch(/^[0-9a-z]{3}$/);
        expect(knowledgeRevision(topics)).toBe(revision);
        const [first, ...rest] = topics;
        expect(knowledgeRevision([{ ...first, content: `${first.content} More.` }, ...rest])).not.toBe(revision);
    });
});
