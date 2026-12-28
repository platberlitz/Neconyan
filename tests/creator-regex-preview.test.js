import { describe, expect, jest, test } from '@jest/globals';
import { previewCreatorRegexInWorker } from '../public/scripts/creator/regex-worker.js';

jest.unstable_mockModule('../public/script.js', () => ({ sanitizeMessageHtml: html => html }));

const { previewCreatorRegex } = await import('../public/scripts/creator/regex.js');

describe('Catelier previewCreatorRegex', () => {
    test('previewCreatorRegex validates and forwards trimStrings to the worker', async () => {
        const previousWorker = global.Worker;
        try {
            let lastMessage = null;
            global.Worker = class {
                postMessage(data) {
                    lastMessage = data;
                    try {
                        this.onmessage({ data: previewCreatorRegexInWorker(data) });
                    } catch (error) {
                        this.onmessage({ data: { error: error.message } });
                    }
                }
                terminate() {}
            };

            await expect(previewCreatorRegex('/\\[([^\\]]+)\\]/g', '($1)', '[x: ok]', ['x:', ''])).resolves.toEqual({
                output: '( ok)',
                matches: 1,
            });
            expect(lastMessage.trimStrings).toEqual(['x:']);

            await previewCreatorRegex('/a/', 'b', 'a', undefined);
            expect(lastMessage.trimStrings).toEqual([]);
            await previewCreatorRegex('/a/', 'b', 'a', null);
            expect(lastMessage.trimStrings).toEqual([]);

            for (const badTrimStrings of [
                'not-an-array',
                [123],
                ['x'.repeat(100001)],
                ['x'.repeat(60000), 'y'.repeat(40001)],
                Array.from({ length: 100001 }, () => ''),
            ]) {
                expect(() => previewCreatorRegex('/a/', 'b', 'a', badTrimStrings)).toThrow('Keep each preview field within 100,000 characters.');
            }
        } finally {
            if (previousWorker === undefined) delete global.Worker;
            else global.Worker = previousWorker;
        }
    });
});
