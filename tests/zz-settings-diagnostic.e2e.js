/* eslint-disable */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { acknowledgeActiveSettings, test } from './neconyan-conversation-durable-fixture.js';
import { createCustomCapabilityProvider } from './custom-capability-provider.js';
const flat = (o, p = '', r = {}) => { for (const [k, v] of Object.entries(o ?? {})) { const q = p ? p + '.' + k : k; if (v && typeof v === 'object') flat(v, q, r); else r[q] = v; } return r; };
test.setTimeout(180000);
for (const settle of [false, true]) test(`settings after a send, settled first ${settle}`, async ({ app }) => {
    const provider = await createCustomCapabilityProvider();
    const account = await app.account({ phone: false, seedConversation: true, activeConnection: true, configureSettings(saved) {
        saved.extension_settings.lockedExtensionsUnlockApplied = true;
        saved.extension_settings.disabledExtensions.push('in-chat-agents', 'guided-generations', 'quick-image-gen');
        saved.power_user.auto_connect = false; saved.main_api = 'openai';
        saved.oai_settings = { ...saved.oai_settings, chat_completion_source: 'custom', custom_url: provider.url('openrouter'), custom_model: 'acme/reasoner-large', reasoning_effort: 'xhigh', custom_reasoning_param_format: 'openai', custom_reasoning_param_name: 'reasoning_effort', custom_reasoning_documented_levels: false, bind_preset_to_connection: false };
    } });
    const file = path.join(app.dataRoot, 'default-user', 'settings.json');
    const read = () => { try { return flat(JSON.parse(readFileSync(file, 'utf8'))); } catch { return null; } };
    const t0 = Date.now(); let previous = read();
    const timer = setInterval(() => {
        const now = read(); if (!now || now._version === previous._version) return;
        const keys = [...new Set([...Object.keys(now), ...Object.keys(previous)])].filter(k => now[k] !== previous[k] && !/^(accountStorage|extension_settings\.(neconyan_conversation|dialogue-colors)|power_user\.(character_folder_sort|sb_|personas))/.test(k));
        console.log('ZZ disk', Date.now() - t0, keys.length, JSON.stringify((keys.length > 200 ? keys.filter(k => /^(active_generation|extension_settings\.(regex|disabled))/.test(k)) : keys).slice(0, 120).map(k => `${k}:${String(previous[k]).slice(0, 40)}=>${String(now[k]).slice(0, 40)}`)));
        previous = now;
    }, 20);
    account.context.on('request', r => { if (/settings\/save|reply\/submit|binding\/preflight|automation\/configure/.test(r.url())) console.log('ZZ req', Date.now() - t0, r.url().split('/').slice(-2).join('/')); });
    const page = await account.open({ workspace: true, waitForFirstStart: false });
    if (settle) await acknowledgeActiveSettings(page);
    console.log('ZZ sending', Date.now() - t0);
    await page.locator('#sb_conversation_input').fill('Hello there.');
    const submitted = page.waitForResponse(r => r.url().endsWith('/api/neconyan-conversation/reply/submit'));
    await page.locator('#sb_conversation_input').press('Enter');
    const { job } = await (await submitted).json();
    const done = await account.settled(job.id, 'failed');
    console.log('ZZ result', Date.now() - t0, JSON.stringify(done.error));
    clearInterval(timer); await page.close(); await provider.close();
});
