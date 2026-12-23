import { mergeChatPresetSettings } from '../../public/scripts/chat-preset-request.js';
import { bindChatInputSettings } from '../../public/scripts/chat-input-capabilities.js';
import { normalizeCustomApiFormat, resolveChatProtocolSource } from '../../public/scripts/custom-api-format.js';

/** The API format a saved connection uses. Only Custom has one; a profile saved without it uses Chat Completions. */
export function getMaterialApiFormat(material) {
    if (material?.source !== 'custom') return normalizeCustomApiFormat(undefined);
    return normalizeCustomApiFormat(material.kind === 'active'
        ? mergeChatPresetSettings(material.active, material.preset).custom_api_format
        : material.profile?.['custom-api-format']);
}

/** The provider whose reply and request rules a saved connection follows. */
export function getMaterialProtocolSource(material) {
    return resolveChatProtocolSource(material?.source, getMaterialApiFormat(material));
}

/** Chat settings of a saved connection, bound to its own source, model and API format. */
export function bindMaterialChatSettings(material, model = material.profile?.model) {
    const settings = bindChatInputSettings(mergeChatPresetSettings(material.active, material.preset), material.source, model);
    return material.source === 'custom' ? { ...settings, custom_api_format: getMaterialApiFormat(material) } : settings;
}
