import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const indexHtml = readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');
const scriptSource = readFileSync(path.join(repoRoot, 'public', 'script.js'), 'utf8');
const powerUserSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'power-user.js'), 'utf8');
const mobileStreamingSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'mobile-streaming.js'), 'utf8');
const settingsTabsSource = readFileSync(path.join(repoRoot, 'public', 'scripts', 'neconyan-settings-tabs.js'), 'utf8');

const androidSettingIds = [
    'android_conservative_streaming',
    'android_reduce_streaming_work',
    'android_disable_smooth_streaming',
    'android_disable_stream_fade_in',
    'android_streaming_basic_markdown',
];

describe('Android streaming settings UI', () => {
    test('keeps a persistent Android streaming settings section', () => {
        expect(indexHtml).toContain('name="AndroidStreamingToggles" data-sb-persistent-menu="true"');
        expect(indexHtml).toContain('Applies when the browser is Android, even if the server runs on another machine.');

        for (const settingId of androidSettingIds) {
            expect(indexHtml).toContain(`id="${settingId}"`);
        }
    });

    test('backs Android streaming controls with saved power-user settings', () => {
        expect(mobileStreamingSource).toContain('export const ANDROID_STREAMING_SETTING_DEFAULTS = Object.freeze({');
        expect(powerUserSource).toContain('initializeAndroidStreamingSettings(power_user, savedPowerUserSettings)');

        for (const settingId of androidSettingIds) {
            expect(mobileStreamingSource).toContain(`${settingId}: ${settingId === 'android_streaming_basic_markdown' ? 'false' : 'true'}`);
            expect(powerUserSource).toContain(`$('#${settingId}').prop('checked', power_user.${settingId});`);
            expect(powerUserSource).toContain(`power_user.${settingId} = !!$(this).prop('checked');`);
        }
    });

    test('promotes Android streaming settings into the Advanced tab', () => {
        expect(settingsTabsSource).toContain('name: \'AndroidStreamingToggles\',');
        expect(settingsTabsSource).toContain('id: \'sb-android-streaming-drawer\',');
        expect(settingsTabsSource).toMatch(/'advanced': Object\.freeze\(\[[^\]]*'sb-ios-webkit-streaming-drawer',\s*'sb-android-streaming-drawer',/);
    });

    test('shows each streaming stability drawer only on its own platform', async () => {
        const { isIOSWebKitPlatform } = await import('../public/scripts/mobile-send-button.js');
        const { isAndroidStreamingPlatform } = await import('../public/scripts/mobile-streaming.js');
        const start = settingsTabsSource.indexOf('    function applyStreamingPlatformGates(');
        const end = settingsTabsSource.indexOf('\n    }\n', start) + 6;
        const makeDrawer = () => {
            const attributes = new Map();
            return {
                attributes,
                setAttribute: (name, value) => attributes.set(name, String(value)),
                removeAttribute: name => attributes.delete(name),
            };
        };
        class FakeElement {}
        const drawers = {};
        const document = { getElementById: id => drawers[id] || null };
        const applyGates = new Function('document', 'HTMLElement', 'isIOSWebKitPlatform', 'isAndroidStreamingPlatform',
            `${settingsTabsSource.slice(start, end)}\nreturn applyStreamingPlatformGates;`)(document, FakeElement, isIOSWebKitPlatform, isAndroidStreamingPlatform);
        const platforms = {
            desktop: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140', platform: 'Linux x86_64', maxTouchPoints: 0 },
            iphone: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1', platform: 'iPhone', maxTouchPoints: 5 },
            android: { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140 Mobile', platform: 'Linux armv8l', maxTouchPoints: 5 },
        };
        const hidden = {};
        for (const [name, navigatorRef] of Object.entries(platforms)) {
            for (const id of ['sb-ios-webkit-streaming-drawer', 'sb-android-streaming-drawer']) {
                drawers[id] = Object.assign(Object.create(FakeElement.prototype), makeDrawer());
            }
            applyGates(navigatorRef);
            hidden[name] = Object.fromEntries(Object.entries(drawers).map(([id, drawer]) => [id, drawer.attributes.get('data-sb-platform-hidden') === 'true' && drawer.attributes.get('data-sb-search-index-ignore') === 'true']));
        }
        expect(hidden).toEqual({
            desktop: { 'sb-ios-webkit-streaming-drawer': true, 'sb-android-streaming-drawer': true },
            iphone: { 'sb-ios-webkit-streaming-drawer': false, 'sb-android-streaming-drawer': true },
            android: { 'sb-ios-webkit-streaming-drawer': true, 'sb-android-streaming-drawer': false },
        });
        expect(settingsTabsSource).toContain('#user-settings-block-content .inline-drawer[data-sb-platform-hidden="true"]');
        expect(settingsTabsSource).toContain('&& drawer.getAttribute(\'data-sb-platform-hidden\') !== \'true\'');
    });

    test('routes reduced Android stream ticks through the plain-text preview path', () => {
        expect(scriptSource).toContain('shouldUsePlainTextStreamingPreview({');
        expect(scriptSource).toContain('isAndroidPlatform: isAndroidStreamingPreview');
        expect(scriptSource).toContain('formatMobileStreamingPreview(');
        expect(scriptSource).toContain('collapseOocBlocks: !preparedPreview?.isSystem');
        expect(scriptSource).toContain('sanitizeHtml: sanitizeMessageHtml');
    });
});
