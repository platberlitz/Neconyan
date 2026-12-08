import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

const publicFolder = fileURLToPath(new URL('../public/', import.meta.url));
const read = file => fs.readFileSync(publicFolder + file, 'utf8');
const openai = read('scripts/openai.js');
const script = read('script.js');
const workflows = read('scripts/neconyan-conversation/roleplay-workflows.js');
const locales = JSON.parse(read('locales/neconyan/en.json'));

const TOAST = 'This model does not accept assistant prefills, so the prefill was skipped and the reply was written without it.';

describe('a reply written without a prefill the model cannot accept', () => {
    test('the notice has a translation entry and a brief duration', () => {
        const toast = openai.match(/export function showAssistantPrefillSkippedToast\(\) \{([\s\S]*?)\n\}/)[1];
        expect(toast).toContain(`t\`${TOAST}\``);
        expect(locales[TOAST]).toBe(TOAST);
        expect(toast).toMatch(/timeOut: 5000/);
    });

    test('a streamed notice is read before the reply and stays quiet for background requests', () => {
        const stream = openai.match(/export function readChatCompletionStream\([\s\S]*?\n\}/)[0];
        const notice = stream.match(/if \(value\.type === PREFILL_SKIPPED_EVENT \|\| parsed\?\.\[PREFILL_SKIPPED_FIELD\] === true\) \{([\s\S]*?)\n {12}\}/)[1];
        expect(notice).toContain('state.assistantPrefillSkipped = true;');
        expect(notice).toContain('if (!quiet) showAssistantPrefillSkippedToast();');
        expect(stream.indexOf('value.type === PREFILL_SKIPPED_EVENT')).toBeLessThan(stream.indexOf('generationErrorEnvelope('));
    });

    test('a non-streamed notice is read from the reply and stays quiet for background requests', () => {
        expect(openai).toMatch(/const data = await response\.json\(\);\s*\/\/ Neconyan: the server left out the prefill/);
        expect(openai).toMatch(/data\[PREFILL_SKIPPED_FIELD\] = true;\s*if \(type !== 'quiet'\) showAssistantPrefillSkippedToast\(\);/);
    });

    test('Start Reply With is sent as a marked prefill and saved replies are not', () => {
        expect(openai).toContain('import { PREFILL_SKIPPED_EVENT, PREFILL_SKIPPED_FIELD, isPrefillPrompt } from \'./assistant-prefill.js\';');
        expect(openai).toMatch(/isPrefillPrompt\(item, index > lastHistory, index > lastNonAssistant\) \? \{ prefill: true \} : \{\}/);
        expect(openai).toMatch(/identifier\?\.startsWith\('chatHistory-'\)/);
    });

    test('the reply is never prefixed with the prefill that was skipped', () => {
        const streaming = script.match(/this\.assistantPrefillSkipped = state\?\.assistantPrefillSkipped \?\? this\.assistantPrefillSkipped/g) ?? [];
        expect(streaming.length).toBeGreaterThanOrEqual(2);
        // Twelve reply assemblies read the verdict; the thirteenth never carries a prefill.
        const biasFlags = script.match(/includeUserPromptBias: [^\n]+/g);
        expect(biasFlags).toHaveLength(13);
        const carrying = biasFlags.filter(flag => flag !== 'includeUserPromptBias: false,');
        expect(carrying).toHaveLength(12);
        expect(carrying.filter(flag => /^includeUserPromptBias: !structuredPrefill && !assistantPrefillSkipped/.test(flag))).toHaveLength(5);
        expect(carrying.filter(flag => /^includeUserPromptBias: !this\.structuredPrefill && !this\.assistantPrefillSkipped/.test(flag))).toHaveLength(2);
        expect(carrying.filter(flag => /^includeUserPromptBias: !activeStreamingProcessor\./.test(flag))).toHaveLength(3);
        expect(carrying.filter(flag => flag.startsWith('includeUserPromptBias: !this.structuredPrefills'))).toHaveLength(1);
        expect(carrying.filter(flag => flag.startsWith('includeUserPromptBias: !data.choices'))).toHaveLength(1);
        // Every carrying site accounts for the six kinds above, so a new one cannot slip in unguarded.
        expect(carrying.filter(flag => !/^includeUserPromptBias: !(structuredPrefill && !assistantPrefillSkipped|this\.structuredPrefill && !this\.assistantPrefillSkipped|activeStreamingProcessor\.|this\.structuredPrefills|data\.choices)/.test(flag))).toHaveLength(0);
        for (const flag of carrying) {
            expect(flag).toContain('!');
            expect(flag).toMatch(/assistant_?[pP]refill_?[sS]kipped/);
        }
    });

    test('every request builder marks its prefill and every join-back waits for the verdict', () => {
        expect(read('scripts/generation-format.js')).toContain('if (api === \'openai\' && prefill) prompt.push(markAssistantPrefill({ role: \'assistant\', content: prefill }));');
        const helperPrefill = read('scripts/extensions/helper-prefill.js');
        expect(helperPrefill).toContain('while (trailing > 0 && prefillMessages[trailing - 1].role === \'assistant\') trailing--;');
        expect(helperPrefill).toContain('prefillMessages.map((message, index) => message.role === \'assistant\' && index >= trailing ? markAssistantPrefill(message) : message)');
        expect(helperPrefill).toContain('markAssistantPrefill({ role: \'assistant\', content: text, partial: true })');
        expect(read('scripts/extensions/quick-image-gen/lib/prompt-pipeline.js')).toContain('if (prefill) messages.push(markAssistantPrefill({ role: "assistant", content: prefill }));');
        // The Agents join strips echoed reasoning and joins the partial prefill only to a reply that used it.
        const join = read('scripts/extensions/in-chat-agents/agent-runner.js').match(/const prefillSkipped = result\.assistantPrefillSkipped === true;\n[^\n]+\n[^\n]+/)[0];
        expect(join).toContain('prefillSkipped ? result.output : stripPrefilledReasoning(');
        expect(join).toContain('prefillSkipped ? output : joinHelperPartialPrefill(output, prefill.reply)');
        expect(read('scripts/custom-request.js')).toContain('if (assistantPrefillWasSkipped(json)) result.assistant_prefill_skipped = true;');
        const creator = read('scripts/creator/assistant.js');
        expect(creator).toContain('prompt.push(markAssistantPrefill({ role: \'assistant\', content: prefill.text,');
        expect(creator).toContain('const text = prefillSkipped ? continuation : joinCreatorPrefill(continuation, prefill);');
        expect(read('scripts/generation-stream-result.js')).toMatch(/\.\.\.\(prefillSkipped \? \{ assistant_prefill_skipped: true \} : \{\}\)/);
        // A prefill the model never saw is not merged into an image prompt either.
        expect(read('scripts/extensions/quick-image-gen/index.js')).toContain('if (!helperResponseMeta?.assistant_prefill_skipped) cleaned = mergeMeaningfulPrefillIntoLLMResult(cleaned, effectivePrefill, profile);');
    });

    test('a server job reply carries the notice to the chat', () => {
        const announce = workflows.match(/function announceSkippedAssistantPrefill\(message\) \{([\s\S]*?)\n\}/)[1];
        expect(announce).toContain('message?.extra?.assistant_prefill_skipped');
        expect(announce).toMatch(/import\('\.\.\/openai\.js'\)/);
        expect(announce).toContain('showAssistantPrefillSkippedToast()');
        // A completed job is written by the server, so the chat readback announces it too.
        expect(workflows).toMatch(/announceSkippedAssistantPrefill\(reply\)/);
        expect(workflows).toMatch(/await readback\(key, name, \{ locator, account \}\)[\s\S]{0,400}announceSkippedAssistantPrefill\(/);
    });
});
