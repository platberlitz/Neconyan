import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import {
    isQigFunctionToolEnabled,
    QIG_FUNCTION_TOOL_DESCRIPTION,
    QIG_FUNCTION_TOOL_DISPLAY_NAME,
    QIG_FUNCTION_TOOL_NAME,
    QIG_FUNCTION_TOOL_PARAMETERS,
} from '../public/scripts/extensions/quick-image-gen/lib/function-tool.js';

const source = readFileSync(new URL('../public/scripts/extensions/quick-image-gen/index.js', import.meta.url), 'utf8');

function slice(from, to) {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    if (start < 0 || end < 0) throw new Error(`Could not find ${from}`);
    return source.slice(start, end);
}

function loadRegistration(extensionSettings) {
    const code = [
        'let hostToolManager = null;',
        slice('function registerQigFunctionTool(toolManager)', 'async function generateImage()'),
        'return { registerQigFunctionTool, manager: () => hostToolManager };',
    ].join('\n');
    const action = async () => 'generated';
    return new Function(
        'extension_settings', 'extensionName', 'isQigFunctionToolEnabled', 'generateImageFromFunctionTool',
        'QIG_FUNCTION_TOOL_NAME', 'QIG_FUNCTION_TOOL_DISPLAY_NAME', 'QIG_FUNCTION_TOOL_DESCRIPTION', 'QIG_FUNCTION_TOOL_PARAMETERS',
        code,
    )(
        extensionSettings, 'quick-image-gen', isQigFunctionToolEnabled, action,
        QIG_FUNCTION_TOOL_NAME, QIG_FUNCTION_TOOL_DISPLAY_NAME, QIG_FUNCTION_TOOL_DESCRIPTION, QIG_FUNCTION_TOOL_PARAMETERS,
    );
}

describe('Quick Image Gen function tool in the browser', () => {
    test('the tool is registered once and only offered while Let the AI generate images is on', () => {
        const extensionSettings = { 'quick-image-gen': {} };
        const api = loadRegistration(extensionSettings);
        const registered = [];
        const manager = { registerFunctionTool: tool => registered.push(tool) };

        expect(api.registerQigFunctionTool(manager)).toBe(true);
        expect(api.manager()).toBe(manager);
        expect(registered).toHaveLength(1);
        const [tool] = registered;
        expect(tool).toMatchObject({ name: 'generate_image', displayName: 'Generate image', description: QIG_FUNCTION_TOOL_DESCRIPTION });
        expect(tool.parameters).toEqual(QIG_FUNCTION_TOOL_PARAMETERS);
        expect(tool.parameters).not.toBe(QIG_FUNCTION_TOOL_PARAMETERS);
        expect(tool.formatMessage()).toBe('Generating a picture with Quick Image Gen...');

        expect(tool.shouldRegister()).toBe(false);
        extensionSettings['quick-image-gen'].functionTool = true;
        expect(tool.shouldRegister()).toBe(true);
        extensionSettings['quick-image-gen'].functionTool = 'yes';
        expect(tool.shouldRegister()).toBe(false);
        delete extensionSettings['quick-image-gen'];
        expect(tool.shouldRegister()).toBe(false);
    });

    test('a host without tool calling is left alone', () => {
        const api = loadRegistration({});
        expect(api.registerQigFunctionTool(null)).toBe(false);
        expect(api.registerQigFunctionTool({})).toBe(false);
        expect(api.manager()).toBeNull();
    });

    test('the setting is off by default, saved from its checkbox and removed when Quick Image Gen turns off', () => {
        expect(slice('const defaultSettings', '};')).toContain('functionTool: false,');
        expect(source).toContain('bindCheckbox("qig-function-tool", "functionTool");');
        expect(source).toContain('"qig-function-tool": "functionTool",');
        expect(source).toMatch(/<input id="qig-function-tool" type="checkbox" \$\{s\.functionTool \? "checked" : ""\}>/);
        expect(source).toContain('<span>Let the AI generate images</span>');
        const deactivate = slice('export function deactivate()', '\n}\n');
        expect(deactivate).toContain('hostToolManager?.unregisterFunctionTool?.(QIG_FUNCTION_TOOL_NAME);');
    });

    test('a tool call always posts the picture and keeps the normal prompt pipeline', () => {
        const body = slice('async function generateImageFromFunctionTool', 'function registerQigFunctionTool');
        expect(body).toContain('prepareQigFinalPrompt({');
        expect(body).toContain('useLastMessage: false');
        expect(body).toContain('insertImageAsNewMessage(r, insertOptions)');
        expect(body).toContain('insertImageAsHiddenReply(r, insertOptions)');
        expect(body).toContain('return QIG_FUNCTION_TOOL_CANCELLED;');
        expect(body).not.toContain('s.autoInsert');
    });
});
