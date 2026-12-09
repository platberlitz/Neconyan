// Narrates the opening scene of a campaign before the first choice.

import { narrativeModule } from './narrative.js';

const TASK = [
    'Open the story. Set the scene, show where the player character stands and why they are here.',
    'Two or three short paragraphs, about 100 to 180 words. End just before the first decision.',
    'Write every line with a tag: @narrate: for story text, @say speakerId (expression): for a present character, @aside: for one remark in your own voice.',
].join('\n');

export default narrativeModule({ id: 'opening', maxTokens: 260, task: TASK });
