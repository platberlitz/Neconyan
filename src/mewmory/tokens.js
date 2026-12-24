import { getTokenizerModel } from '../endpoints/tokenizers.js';
import { getTiktokenEncoding } from '../tiktoken-cache.js';
import { fail } from './core.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';
import { uiText } from '../../public/scripts/ui-text.js';

export { getTokenizerModel };
export const TOKENIZERS = ['auto', 'o200k_base', 'cl100k_base', 'gpt2', 'llama', 'llama3', 'mistral', 'gemma', 'claude', 'qwen2', 'deepseek', 'nemo', 'jamba', 'yi'];

function failFallback(choice, offered) {
    fail(formatLocaleSlots(uiText('The ${0} token counter is not available; the server offered ${1} instead, which Mewmory will not use because its counts differ. No chat history was trimmed.'), choice, offered), 503);
}

export async function getCounter(choice = 'o200k_base', hint = {}) {
    if (choice === 'auto') {
        const names = { nerd: 'nerdstash', nerd2: 'nerdstash_v2', command_r: 'command-r', command_a: 'command-a' };
        choice = names[hint.tokenizerKey] || hint.tokenizerKey;
        if (choice === 'openai') {
            choice = getTokenizerModel(String(hint.tokenizerName || ''));
        }
        if (!choice || ['none', 'api_current', 'api_kobold', 'api_textgenerationwebui', 'best_match'].includes(choice)) {
            fail(uiText('Choose a Token counter for replies (the tool that counts tokens, the units models measure text in) in Mewmory settings. Mewmory will not trim older chat using a rough character-count estimate.'), 409);
        }
    }
    if (['o200k_base', 'cl100k_base', 'gpt2'].includes(choice)) {
        const encoder = getTiktokenEncoding(choice);
        return { name: choice, count: value => encoder.encode(String(value), [], []).length };
    }
    const tokenizers = await import('../endpoints/tokenizers.js');
    if (tokenizers.sentencepieceTokenizers.includes(choice)) {
        const tokenizer = tokenizers.getSentencepiceTokenizer(choice);
        const encoder = await tokenizer?.get();
        if (!encoder) fail(uiText('The chosen token counter is not available on the server right now, so no chat history was trimmed. Choose another one in Mewmory settings.'), 503);
        if (tokenizer.fallback) failFallback(choice, tokenizer.loadedModel);
        return { name: choice, count: value => encoder.encodeIds(String(value)).length };
    }
    if (tokenizers.webTokenizers.includes(choice)) {
        const tokenizer = tokenizers.getWebTokenizer(choice);
        const encoder = await tokenizer?.get();
        if (!encoder) fail(uiText('The chosen token counter is not available on the server right now, so no chat history was trimmed. Choose another one in Mewmory settings.'), 503);
        if (tokenizer.fallback) failFallback(choice, tokenizer.loadedModel);
        return { name: choice, count: value => encoder.encode(String(value)).length };
    }
    if (/^(gpt-|o[134]|text-|code-)/.test(choice)) {
        const encoder = tokenizers.getTiktokenTokenizer(choice);
        return { name: choice, count: value => encoder.encode(String(value), [], []).length };
    }
    fail(uiText('Mewmory does not support that token counter. Choose another one in Mewmory settings.'), 400);
}
