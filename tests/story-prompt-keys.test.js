import { readFileSync } from 'node:fs';

import { STORY_DIRECTION_KEY, STORY_RULES_KEY, STORY_SUMMARIES_KEY } from '../public/scripts/story-prompt-keys.js';
import { PROMPT_DIRECTION_KEY, PROMPT_RULES_KEY } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/core.js';
import { SUMMARIES_PROMPT_KEY } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/compaction.js';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const EXT = 'public/scripts/extensions/third-party/Neconyan-Story-Mode/src';

describe('Story prompt keys', () => {
    it('keeps the saved prompt key names', () => {
        expect(STORY_RULES_KEY).toBe('sbstory_rules');
        expect(STORY_DIRECTION_KEY).toBe('sbstory_direction');
        expect(STORY_SUMMARIES_KEY).toBe('page_sbstory_summaries');
    });

    it('gives the extension the same names the host reads', () => {
        expect(PROMPT_RULES_KEY).toBe(STORY_RULES_KEY);
        expect(PROMPT_DIRECTION_KEY).toBe(STORY_DIRECTION_KEY);
        expect(SUMMARIES_PROMPT_KEY).toBe(STORY_SUMMARIES_KEY);
    });

    it.each([
        ['public/scripts/neconyan-conversation/roleplay-workflows.js', '../story-prompt-keys.js'],
        ['public/scripts/story-rewrite-operation.js', './story-prompt-keys.js'],
        [`${EXT}/core.js`, '../../../../story-prompt-keys.js'],
        [`${EXT}/compaction.js`, '../../../../story-prompt-keys.js'],
    ])('%s imports the keys instead of spelling them out', (path, specifier) => {
        const source = read(path);
        expect(source).toContain(`from '${specifier}'`);
        expect(source).not.toMatch(/['"](?:sbstory_rules|sbstory_direction|page_sbstory_summaries)['"]/u);
    });
});
