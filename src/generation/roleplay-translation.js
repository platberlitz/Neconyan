import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { translate as bingTranslate } from 'bing-translate-api';
import { Translator } from 'google-translate-api-x';

import { readSecret, SECRET_KEYS } from '../endpoints/secrets.js';
import { isDefiniteProviderRefusal, providerNotDispatched, providerRefused, providerStep, readArtifact, unresolvedProviderStep, writeArtifact } from '../jobs/artifacts.js';
import { roleplayError, roleplayHash, withRoleplayAccount } from '../roleplay-store.js';
import { readResponseText } from '../../public/scripts/extensions/quick-image-gen/lib/security.js';
import { assertRoleplayWorldInfoCurrent } from './world-info.js';
import { getConfigValue } from '../util.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

const PROVIDERS = new Set(['libre', 'google', 'yandex', 'lingva', 'deepl', 'oneringtranslator', 'deeplx', 'bing']);
const DEFAULT_URLS = Object.freeze({ lingva: 'https://lingva.ml/api/v1',
    oneringtranslator: 'http://127.0.0.1:4990/translate', deeplx: 'http://127.0.0.1:1188/translate' });
const MAX_TRANSLATION_BYTES = 256 * 1024;
const bad = (message, code = 'ROLEPLAY_TRANSLATION_INVALID', status = 409) => roleplayError(code, message, status);

function endpoint(value, name) {
    let url;
    try { url = new URL(value); } catch { throw bad(`The saved ${name} URL is invalid.`); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
        throw bad(`The saved ${name} URL is invalid.`);
    }
    return url.href;
}

export function translatorCredentials(directories, provider, options) {
    switch (provider) {
        case 'libre': return { key: readSecret(directories, SECRET_KEYS.LIBRE),
            url: readSecret(directories, SECRET_KEYS.LIBRE_URL) };
        case 'deepl': return { key: readSecret(directories, SECRET_KEYS.DEEPL),
            url: options.deepl_endpoint === 'pro' ? 'https://api.deepl.com/v2/translate' : 'https://api-free.deepl.com/v2/translate' };
        case 'lingva': return { url: readSecret(directories, SECRET_KEYS.LINGVA_URL) || DEFAULT_URLS.lingva };
        case 'oneringtranslator': return { url: readSecret(directories, SECRET_KEYS.ONERING_URL) || DEFAULT_URLS.oneringtranslator };
        case 'deeplx': return { url: readSecret(directories, SECRET_KEYS.DEEPLX_URL) || DEFAULT_URLS.deeplx };
        default: return {};
    }
}

function validateCredentials(provider, credentials) {
    if (provider === 'deepl' && !credentials.key) throw bad(uiText('The configured translation key is unavailable.'));
    if (['libre', 'deepl', 'lingva', 'oneringtranslator', 'deeplx'].includes(provider)) {
        if (!credentials.url) throw bad(uiText('The configured translation address is unavailable.'));
        endpoint(credentials.url, provider);
    }
}

/** Called under the original account lock while capturing the immutable Roleplay prompt source. */
export function captureIncomingRoleplayTranslation(directories, savedSettings, { serverPrompt } = {}) {
    return serverPrompt ? captureTranslationPolicy(directories, savedSettings, 'output') : null;
}

function captureTranslationPolicy(directories, savedSettings, direction) {
    return captureSavedTranslationPolicy(directories, savedSettings, { direction });
}

/** Manual translations share the saved provider policy without changing automatic-translation settings. */
export function captureSavedTranslationPolicy(directories, savedSettings, { direction = 'output', manual = false,
    target: requestedTarget, internal: requestedInternal, provider: requestedProvider } = {}) {
    const options = savedSettings?.extension_settings?.translate;
    if (!manual && (!(direction === 'input' ? ['inputs', 'both'] : ['responses', 'both']).includes(options?.auto_mode)
        || savedSettings?.extension_settings?.disabledExtensions?.some(name => String(name).toLowerCase() === 'translate'))) return null;
    const selected = options || {};
    const provider = String(manual && requestedProvider || selected.provider || 'google');
    if (!PROVIDERS.has(provider)) throw bad('The saved incoming translation provider is not supported.');
    const target = String(requestedTarget ?? selected.target_language ?? 'en');
    const internal = String(requestedInternal ?? selected.internal_language ?? 'en');
    if (![target, internal].every(lang => /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(lang))) {
        throw bad('The saved translation language is invalid.');
    }
    const credentials = translatorCredentials(directories, provider, selected);
    validateCredentials(provider, credentials);
    return { provider, target: direction === 'input' ? internal : target, internal, translateReasoning: manual || selected.translate_reasoning === true,
        ...(direction === 'input' ? { direction, from: target } : {}),
        ...(manual && direction !== 'input' ? { from: target === internal ? String(selected.target_language || 'en') : internal } : {}),
        deeplEndpoint: selected.deepl_endpoint || 'free',
        formality: getConfigValue('deepl.formality', 'default'),
        settingsHash: roleplayHash(selected), credentialsHash: roleplayHash(credentials),
        ...(manual ? { manual: true, requestedTarget: requestedTarget ?? null, requestedInternal: requestedInternal ?? null,
            requestedProvider: requestedProvider ?? null } : {}) };
}

/** Bind only the new user input at the end of the accepted prompt, never older unrelated history. */
export function captureRoleplayInputTranslation(directories, savedSettings, records, { serverPrompt } = {}) {
    if (!serverPrompt) return null;
    let index = records.length - 2;
    while (index >= 0 && records[index + 1].is_system) index--;
    const record = records[index + 1];
    if (index < 0 || !record?.is_user || typeof record.mes !== 'string' || record.extra?.display_text) return null;
    const policy = captureTranslationPolicy(directories, savedSettings, 'input');
    return policy ? { policy, item: { index, recordHash: roleplayHash(record) } } : null;
}

function currentCredentials(base, snapshot, policy = snapshot.translation) {
    return withRoleplayAccount(base, snapshot.account, () => {
        const settings = requireSettings(base.directories);
        const current = captureTranslationPolicy(base.directories, settings, policy.direction || 'output');
        if (!current || roleplayHash(current) !== roleplayHash(policy)) {
            throw bad('The accepted translation connection or settings changed.', 'ROLEPLAY_TRANSLATION_SOURCE_CHANGED');
        }
        return translatorCredentials(base.directories, policy.provider, settings.extension_settings.translate);
    });
}

function requireSettings(directories) {
    // Read the same account file the World Info admission snapshot hashes, under its account lock.
    try { return JSON.parse(fs.readFileSync(path.join(directories.root, 'settings.json'), 'utf8')); } catch {
        throw bad('The accepted translation settings are unavailable.', 'ROLEPLAY_TRANSLATION_SOURCE_CHANGED');
    }
}

function language(provider, input) {
    switch (provider) {
        case 'libre': return input === 'zh-CN' ? 'zh' : input === 'zh-TW' ? 'zt'
            : ['pt-BR', 'pt-PT'].includes(input) ? 'pt' : input;
        case 'google': return input === 'pt-BR' ? 'pt' : input;
        case 'yandex': return ['zh-CN', 'zh-TW'].includes(input) ? 'zh' : input === 'pt-PT' ? 'pt' : input;
        case 'lingva': return ['zh-CN', 'zh-TW'].includes(input) ? 'zh' : ['pt-BR', 'pt-PT'].includes(input) ? 'pt' : input;
        case 'deepl': case 'deeplx': return ['zh-CN', 'zh-TW'].includes(input) ? 'ZH' : input;
        case 'bing': return input === 'zh-CN' ? 'zh-Hans' : input === 'zh-TW' ? 'zh-Hant'
            : input === 'pt-BR' ? 'pt' : input;
        default: return input;
    }
}

function partsForTranslation(text, provider) {
    const size = ({ google: 5000, lingva: 5000, deeplx: 1500, bing: 1000 })[provider] || Infinity;
    if (provider === 'yandex') return [splitChunks(text, 5000)];
    return splitChunks(text, size).map(value => [value]);
}

function splitChunks(text, size) {
    const chunks = [];
    let start = 0;
    while (text.length - start > size) {
        const window = text.slice(start, start + size);
        let end = window.length;
        for (const separator of ['\n\n', '\n', ' ']) {
            const index = window.lastIndexOf(separator);
            if (index <= 0) continue;
            end = index + separator.length;
            break;
        }
        // Don't split a Unicode character between provider calls.
        if (/[\uD800-\uDBFF]/.test(window[end - 1])) end--;
        chunks.push(window.slice(0, end));
        start += end;
    }
    chunks.push(text.slice(start));
    return chunks;
}

async function responseText(response, field) {
    if (!response.ok) throw Object.assign(bad(formatLocaleSlots(uiText('The translation provider returned HTTP ${0}.'), response.status),
        'ROLEPLAY_TRANSLATION_PROVIDER', response.status), { translationProviderResponse: true });
    let result;
    try { result = JSON.parse(await readResponseText(response, 1024 * 1024)); } catch {
        throw bad('The translation provider returned invalid JSON.', 'ROLEPLAY_TRANSLATION_PROVIDER', 502);
    }
    const text = field(result);
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_TRANSLATION_BYTES) {
        throw bad(uiText('The translation provider returned no bounded text.'), 'ROLEPLAY_TRANSLATION_PROVIDER', 502);
    }
    return text;
}

async function transport({ provider, chunks, policy, credentials, fetchImpl, signal }) {
    const text = chunks.join('');
    const lang = language(provider, policy.target);
    const options = { signal, redirect: 'error' };
    switch (provider) {
        case 'libre': {
            const response = await fetchImpl(credentials.url, { ...options, method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ q: text, source: 'auto', target: lang, format: 'text', api_key: credentials.key }) });
            return responseText(response, data => data?.translatedText);
        }
        case 'google': {
            const translator = new Translator({ to: lang, requestFunction: (...args) => fetchImpl(...args) });
            const result = await translator.translate(text);
            return result?.text;
        }
        case 'yandex': {
            const form = new URLSearchParams();
            form.set('lang', lang);
            for (const chunk of chunks) form.append('text', chunk);
            const response = await fetchImpl(`https://translate.yandex.net/api/v1/tr.json/translate?ucid=${randomUUID()}&srv=android&format=text`,
                { ...options, method: 'POST', body: form });
            return responseText(response, data => Array.isArray(data?.text) && data.text.every(value => typeof value === 'string')
                ? data.text.join('') : null);
        }
        case 'lingva': {
            const url = `${credentials.url.replace(/\/$/, '')}/auto/${encodeURIComponent(lang)}/${encodeURIComponent(text)}`;
            return responseText(await fetchImpl(url, options), data => data?.translation);
        }
        case 'deepl': {
            const form = new URLSearchParams({ text, target_lang: lang });
            if (['de', 'fr', 'it', 'es', 'nl', 'ja', 'ru', 'pt-BR', 'pt-PT'].includes(policy.target)) {
                form.set('formality', policy.formality);
            }
            const response = await fetchImpl(credentials.url, { ...options, method: 'POST',
                headers: { Authorization: `DeepL-Auth-Key ${credentials.key}` }, body: form });
            return responseText(response, data => data?.translations?.[0]?.text);
        }
        case 'oneringtranslator': {
            const url = new URL(credentials.url);
            url.searchParams.set('text', text);
            url.searchParams.set('from_lang', policy.from ?? policy.internal);
            url.searchParams.set('to_lang', policy.target);
            return responseText(await fetchImpl(url, options), data => data?.result);
        }
        case 'deeplx': {
            const response = await fetchImpl(credentials.url, { ...options, method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text, source_lang: 'auto', target_lang: lang }) });
            return responseText(response, data => data?.data);
        }
        case 'bing': return (await bingTranslate(text, null, lang))?.translation;
        default: throw bad(uiText('The selected translation provider is unavailable.'));
    }
}

function translatedTarget(output, effect, savedSource, source) {
    if (output.message) return { original: output.message.mes, extra: output.message.extra };
    if (output.messages?.length === 1) return { original: output.messages[0].mes, extra: output.messages[0].extra };
    if (typeof output.text === 'string') {
        const index = source?.message?.index;
        if (effect.type === 'continue' && (!Number.isSafeInteger(index) || index < 0)) {
            throw bad('The accepted continuation anchor is unavailable.');
        }
        const prefix = effect.type === 'continue' ? savedSource?.records?.[index + 1]?.mes : '';
        if (typeof prefix !== 'string') throw bad('The accepted continuation text is unavailable.');
        return { original: output.continuedText ?? prefix + output.text, extra: output.extra };
    }
    throw bad('The saved reply cannot be translated.');
}

/** Translate a saved model reply progressively, retaining its original text and presentation identity. */
export async function translateIncomingRoleplayOutput(context, { base, snapshot, effect, output, assertSource,
    assertCurrent, fetchImpl = fetch } = {}) {
    const policy = snapshot?.translation;
    if (!policy) return output;
    const savedSource = assertSource();
    const { original, extra } = translatedTarget(output, effect, savedSource, snapshot.source);
    const fields = [{ key: 'display_text', text: original }];
    if (policy.translateReasoning && typeof extra.reasoning === 'string' && extra.reasoning) {
        fields.push({ key: 'reasoning_display_text', text: extra.reasoning });
    }
    await translateSavedFields(context, { base, snapshot, policy, fields, extra, assertSource, assertCurrent, fetchImpl });
    return output;
}

async function translateSavedFields(context, { base, snapshot, policy, fields, extra, assertSource, assertCurrent, fetchImpl }) {
    return translateCapturedFields(context, { base, account: snapshot.account, policy, fields, extra, fetchImpl,
        verify: () => {
            if (assertCurrent) {
                assertCurrent();
            } else {
                assertSource();
                assertRoleplayWorldInfoCurrent(base, snapshot);
            }
            return currentCredentials(base, snapshot, policy);
        } });
}

/** Complete a field set with durable per-chunk outcomes; callers supply their real source validator. */
export async function translateCapturedFields(context, { base, account, policy, fields, extra = {}, verify, fetchImpl = fetch, onField }) {
    const withAccount = operation => withRoleplayAccount(base, account, operation);
    for (const field of fields) {
        const split = field.text.split(/(!\[.*?]\([^)]*\))/g);
        const translated = [];
        for (const [segment, value] of split.entries()) {
            if (!value || /^!\[.*?]\([^)]*\)$/.test(value)) { translated.push(value); continue; }
            const requests = partsForTranslation(value, policy.provider);
            for (const [chunk, chunks] of requests.entries()) {
                const step = `translation:${field.key}:${segment}:${chunk}`;
                const identity = roleplayHash({ account, policy, field: field.key,
                    source: roleplayHash(field.text), segment, chunk, chunks });
                const artifact = `input:${step}`;
                const saved = withAccount(() => readArtifact(context.directories, context.job.id, artifact));
                const input = { identity, provider: policy.provider, target: policy.target, chunks };
                if (saved !== undefined && roleplayHash(saved) !== roleplayHash(input)) {
                    throw bad('A saved translation input needs recovery.', 'ROLEPLAY_TRANSLATION_RECOVERY', 503);
                }
                if (saved === undefined) withAccount(() => writeArtifact(context.directories, context.job.id, artifact, input));
                const providerArtifact = `provider:${step}`;
                if (readArtifact(context.directories, context.job.id, providerArtifact) === undefined
                    && unresolvedProviderStep(context.directories, context.job.id)) {
                    throw bad('The previous translation provider outcome is unknown.', 'ROLEPLAY_TRANSLATION_RECOVERY', 503);
                }
                let credentials;
                if (readArtifact(context.directories, context.job.id, providerArtifact) === undefined) {
                    credentials = verify();
                }
                const result = await providerStep(context, step, async () => {
                    try {
                        const verified = verify();
                        if (roleplayHash(verified) !== roleplayHash(credentials)) {
                            throw bad('The translation connection changed before dispatch.', 'ROLEPLAY_TRANSLATION_SOURCE_CHANGED');
                        }
                    } catch (error) { throw providerNotDispatched(error); }
                    let text;
                    try {
                        text = await transport({ provider: policy.provider, chunks, policy, credentials,
                            fetchImpl, signal: context.signal });
                    } catch (error) {
                        if (context.signal?.aborted) throw error;
                        if (error.translationProviderResponse && isDefiniteProviderRefusal(error.status)) throw providerRefused(error);
                        throw bad(uiText('The translation provider did not return a result.'), 'ROLEPLAY_TRANSLATION_PROVIDER', 502);
                    }
                    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_TRANSLATION_BYTES) {
                        throw bad('The translation provider result is invalid.', 'ROLEPLAY_TRANSLATION_PROVIDER', 502);
                    }
                    return { identity, text };
                }, { readResult: (...args) => withAccount(() => readArtifact(...args)), writeResult: (...args) => withAccount(() => writeArtifact(...args)) });
                if (result?.identity !== identity || typeof result.text !== 'string') {
                    throw bad('The saved translation provider result needs recovery.', 'ROLEPLAY_TRANSLATION_RECOVERY', 503);
                }
                translated.push(result.text);
            }
        }
        const content = translated.join('');
        if (Buffer.byteLength(content) > MAX_TRANSLATION_BYTES) {
            throw bad('The translated reply exceeds its saved limit.', 'ROLEPLAY_TRANSLATION_INVALID');
        }
        extra[field.key] = content;
        await onField?.(field.key);
    }
    return extra;
}

/** Prepare translated input before lore and prompt construction, retaining its accepted original for display. */
export async function prepareRoleplayInputTranslation(context, { base, snapshot, records, assertSource, fetchImpl = fetch }) {
    const captured = snapshot.inputTranslation;
    if (!captured) return { records };
    const { item, policy } = captured;
    const withAccount = operation => withRoleplayAccount(base, snapshot.account, operation);
    const original = records[item.index + 1];
    if (!original?.is_user || !Number.isSafeInteger(item.index) || item.index < 0) throw bad('The saved outgoing translation source is invalid.');
    const identity = roleplayHash({ captured, records, account: snapshot.account, source: snapshot.source });
    const validate = saved => {
        const { hash, ...data } = saved ?? {};
        if (hash !== roleplayHash(data) || data.identity !== identity || typeof data.text !== 'string'
            || data.displayText !== original.mes || Buffer.byteLength(data.text) > MAX_TRANSLATION_BYTES) {
            throw bad('The saved outgoing translation result needs recovery.', 'ROLEPLAY_TRANSLATION_RECOVERY', 503);
        }
        const derived = structuredClone(records);
        derived[item.index + 1].mes = data.text;
        derived[item.index + 1].extra = { ...derived[item.index + 1].extra, display_text: original.mes };
        return { records: derived, hash, change: { index: item.index, recordHash: item.recordHash, text: data.text, displayText: original.mes } };
    };
    const saved = withAccount(() => readArtifact(context.directories, context.job.id, 'roleplay-input-translation'));
    if (saved !== undefined) return validate(saved);
    const extra = {};
    await translateSavedFields(context, { base, snapshot, policy, fields: [{ key: `input:${item.index}`, text: original.mes }],
        extra, assertSource, fetchImpl });
    const data = { identity, text: extra[`input:${item.index}`], displayText: original.mes };
    const result = { ...data, hash: roleplayHash(data) };
    withAccount(() => writeArtifact(context.directories, context.job.id, 'roleplay-input-translation', result));
    return validate(result);
}
