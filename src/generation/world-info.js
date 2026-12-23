import { promptImageCopyDescriptor } from '../../public/scripts/prompt-media-policy.js';
import { verifyPromptImageCopy } from '../managed-image-files.js';
import path from 'node:path';
import { createPromptMediaContext, promptMediaText, selectPromptMedia } from '../../public/scripts/prompt-media-policy.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { mergeChatPresetSettings } from '../../public/scripts/chat-preset-request.js';
import { resolveGenerationProfile } from './profiles.js';
import { imageSize } from 'image-size';
import { getExistingWorldInfoFilename, isValidWorldInfoData } from '../endpoints/worldinfo.js';
import { parseSavedWorldInfo } from '../world-info-file.js';
import { readJsonShared } from '../mewmory/store.js';
import { getCounter } from '../mewmory/tokens.js';
import { readRoleplayFile, roleplayError, roleplayHash, roleplaySettingsHash, saveRoleplayAccount, withRoleplayAccount } from '../roleplay-store.js';
import { assertRoleplaySourceLocked, followRoleplaySourceLocked, readRoleplayEntityLocked } from './roleplay-source.js';
import { roleplayChatFollowHash } from './roleplay-chat-follow.js';
import { prepareWorldInfoEntries } from '../../public/scripts/world-info-scan-core.js';
import { createMacroEnvironment } from '../macros/index.js';
import { capturedBrowserMacros, mergeBrowserMacros } from '../macros/browser-only.js';
import { applyRegexScriptList, AGENT_REGEX_PLACEMENT } from '../../public/scripts/extensions/in-chat-agents/regex-scripts.js';
import { scanWorldInfo, worldInfoScanWindow } from './world-info-scan.js';
import { normalizeExtensionBootId } from '../../public/scripts/extension-boot-lifecycle/index.js';
import { captureEnhancedMacros } from '../macros/enhanced.js';
import { getStringHash } from '../../public/scripts/macro-primitives.js';
import { captureScopedAuthorsNotes, findCharacterNoteEntry, findGroupCharacterNoteEntry, findGroupMemberNoteEntries, getPersonaNoteEntry } from '../../public/scripts/authors-note-profiles.js';
import { captureWorldInfoHookPolicy, worldInfoActivationActions } from './world-info-hook-policy.js';
import { capturePathfinderSource } from './world-info-pathfinder.js';
import { captureIncomingRoleplayTranslation, captureRoleplayInputTranslation } from './roleplay-translation.js';
import { captureRoleplayCaptions } from './roleplay-captions.js';
import { captureSpeechPolicy } from './speech-config.js';
import { agentHistorySources, captureRoleplayAgentSet } from './roleplay-agents-source.js';
import { captureGroupCards, usesGroupCardsMacro } from '../../public/scripts/extensions/in-chat-agents/agent-context-macros.js';
import { describeGroupCardMembers } from '../../public/scripts/extensions/in-chat-agents/group-agent-policy.js';
import { captureCompanionCapacity } from './companion-capacity.js';
import { captureRoleplayToolBindings } from './roleplay-tool-bindings.js';
import { activeRoleplayAuthorNote, isWorldInfoAuthorNoteActive, selectRoleplayPromptRecords, savedRoleplayMacroSnapshot } from './roleplay-prompt.js';
import { evaluateCharacterPurrks } from '../purrks.js';
import { blankUnheardGroupRecords, groupViewerMissedLines } from './roleplay-group-scene.js';
import { groupSceneCardMembers } from '../../public/scripts/group-chat-visibility.js';
import { MAX_DIRECTOR_REASON_LENGTH } from '../../public/scripts/group-chat-turn-state.js';
import { characterLorebookNames, groupContextMembers } from '../../public/scripts/group-member-context.js';
import { getGroupScenario, resolveGroupScenario } from '../../public/scripts/group-chat-options.js';
import { getCharacterChatName } from '../character-names.js';
import { getCastNames } from '../../public/scripts/character-cast.js';
import { createWorldInfoCardContext, getWorldInfoScanRejection } from '../../public/scripts/world-info-eligibility.js';
import { getCardExcludedEntryKeys, normalizeCardEntryExclusions } from '../../public/scripts/world-info-card-exclusions.js';
import { getNaturalReplyHistory, isValidNaturalSnapshot, normalizeNaturalSettings } from '../../public/scripts/world-info-natural.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

/**
 * Captures this card's hard lore exclusions and the natural activation inputs for one reply.
 * @param {object} settings Merged saved settings and World Info settings.
 * @param {string} avatar Speaking card.
 * @param {object[]} records Saved chat records after the header.
 * @param {string} trigger Generation trigger.
 */
function captureWorldInfoPolicy(settings, avatar, records, trigger) {
    const natural = normalizeNaturalSettings(settings.world_info_natural);
    const excludedEntries = getCardExcludedEntryKeys(normalizeCardEntryExclusions(settings.world_info?.cardEntryExclusions), avatar);
    const { recentKeys, reuseKeys, reuseChoice } = getNaturalReplyHistory(records, { trigger, settings: natural });
    return { excludedEntries, natural: { settings: natural, recentKeys, reuseKeys, ...(reuseChoice ? { reuseChoice } : {}) } };
}

/** Strictly checks a captured World Info policy before a scan trusts it. */
export function isValidWorldInfoPolicy(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).sort().join() === 'excludedEntries,natural'
        && Array.isArray(value.excludedEntries) && value.excludedEntries.length <= 5000
        && value.excludedEntries.every(key => typeof key === 'string' && key.length > 0 && key.length <= 1000)
        && isValidNaturalSnapshot(value.natural));
}

/**
 * Adds active Purrk text after a card field. Without Purrks the field stays exactly as saved,
 * including a non-text value that later validation rejects.
 * @param {unknown} base
 * @param {string[]} additions
 * @returns {unknown}
 */
function appendPurrkText(base, additions) {
    if (!additions.length || (base !== undefined && base !== null && typeof base !== 'string')) return base;
    return [base ?? '', ...additions].map(part => String(part).trim()).filter(Boolean).join('\n\n');
}

const SETTINGS = ['world_info_depth', 'world_info_min_activations', 'world_info_min_activations_depth_max',
    'world_info_budget', 'world_info_budget_cap', 'world_info_recursive', 'world_info_case_sensitive',
    'world_info_match_whole_words', 'world_info_use_group_scoring', 'world_info_character_strategy',
    'world_info_max_recursion_steps', 'world_info_include_names'];
const DEFAULTS = { world_info_depth: 2, world_info_budget: 25, world_info_recursive: true,
    world_info_case_sensitive: false, world_info_match_whole_words: false, world_info_include_names: true,
    world_info_character_strategy: 1, world_info_budget_cap: 0, world_info_min_activations: 0,
    world_info_min_activations_depth_max: 0, world_info_use_group_scoring: false, world_info_max_recursion_steps: 0 };

export function savedAttachments(directories, records) {
    return records.slice(1).map((message, index) => {
        const files = message.extra?.files;
        if (files === undefined) return null;
        if (!Array.isArray(files) || files.length > 16 || !files.length) {
            throw roleplayError('ROLEPLAY_INVALID', 'The saved Roleplay file attachments need a supported prompt.', 409);
        }
        const texts = files.map(file => {
            if (!file || typeof file !== 'object' || Array.isArray(file)) {
                throw roleplayError('ROLEPLAY_INVALID', 'The saved Roleplay file attachment is invalid.', 409);
            }
            if (typeof file.text === 'string' && file.text) return { text: file.text };
            if (typeof file.url !== 'string' || !file.url.startsWith('/user/files/')) {
                throw roleplayError('ROLEPLAY_INVALID', 'The saved Roleplay file is not in this account.', 409);
            }
            let name;
            try { name = decodeURIComponent(file.url.slice('/user/files/'.length)); } catch {
                throw roleplayError('ROLEPLAY_INVALID', 'The saved Roleplay file name is invalid.', 409);
            }
            if (!name || name === '.' || name === '..' || path.basename(name) !== name || name.includes('\\')) {
                throw roleplayError('ROLEPLAY_INVALID', 'The saved Roleplay file name is invalid.', 409);
            }
            const saved = readRoleplayFile(path.join(directories.files, name), 1024 * 1024);
            if (!saved) throw roleplayError('ROLEPLAY_SOURCE_MISSING', uiText('A saved Roleplay file attachment is missing.'), 404);
            try {
                return { text: new TextDecoder('utf-8', { fatal: true }).decode(saved.bytes),
                    rawHash: saved.rawHash, physical: saved.physical };
            } catch {
                throw roleplayError('ROLEPLAY_SOURCE_DAMAGED', uiText('A saved Roleplay file attachment is unreadable.'), 409);
            }
        }).filter(item => item?.text);
        return texts.length ? { index, text: `${texts.map(item => item.text).join('\n\n')}\n\n`, files: texts } : null;
    }).filter(Boolean);
}

export function captureSavedRoleplayImages(directories, records, display, caption = {}, mediaPolicy = null) {
    if (mediaPolicy) {
        const projection = selectPromptMedia(records, mediaPolicy, { hash: roleplayHash, includeCaptionReads: true });
        return projection.records.slice(1).flatMap((record, index) => {
            if (record.extra?.tool_invocations !== undefined) return [];
            const decisions = projection.decisions.filter(item => item.index === index && item.read);
            return decisions.flatMap((decision, offset) => {
                const media = record.extra.media[offset];
                let originalEvidence;
                if (decision.image_url) {
                    const original = records[index + 1].extra?.media?.[decision.mediaIndex];
                    originalEvidence = verifyPromptImageCopy(directories, promptImageCopyDescriptor(original));
                }
                const isolated = { ...record, extra: { ...record.extra, media: [media], media_display: 'list' } };
                try {
                    return captureSavedRoleplayImages(directories, [records[0], isolated], 'list', caption)
                        .map(image => ({ ...image, index, mediaIndex: decision.mediaIndex,
                            ...(originalEvidence ? { originalEvidence } : {}),
                            ...(!decision.send ? { captionOnly: true } : {}) }));
                } catch (error) {
                    error.imageIssue = { reason: error.code === 'ROLEPLAY_SOURCE_MISSING' ? 'missing-file' : 'unsupported-image',
                        index, mediaIndex: decision.mediaIndex, actions: ['review', 'display-only', 'caption', 'replace'] };
                    throw error;
                }
            });
        });
    }
    return records.slice(1).flatMap((message, index) => {
        const media = message.extra?.media;
        if (media === undefined) return [];
        if (!Array.isArray(media) || !media.length || media.length > 4) {
            throw roleplayError('ROLEPLAY_INVALID', 'This saved media needs a supported Roleplay prompt.', 409);
        }
        const mode = message.extra?.media_display ?? display;
        if (!['list', 'gallery'].includes(mode)) throw roleplayError('ROLEPLAY_INVALID', 'The saved media display is unsupported.', 409);
        const selected = mode === 'gallery' ? [media[message.extra?.media_index ?? 0]] : media;
        if (selected.some(item => !item || (item.type !== undefined && !['image', 'video'].includes(item.type))
            || typeof item.url !== 'string' || !item.url.startsWith('/user/images/'))) {
            throw roleplayError('ROLEPLAY_INVALID', 'Only saved images from your account can be used in this Roleplay prompt.', 409);
        }
        return selected.map(item => {
            let components;
            try { components = item.url.slice('/user/images/'.length).split('/').map(decodeURIComponent); } catch {
                throw roleplayError('ROLEPLAY_INVALID', 'The saved Roleplay image location is invalid.', 409);
            }
            if (components.length < 1 || components.length > 2 || components.some(part => !part || part === '.'
                || part === '..' || part.includes('\\') || part.includes('/') || part.includes('\0'))) {
                throw roleplayError('ROLEPLAY_INVALID', 'The saved Roleplay image location is invalid.', 409);
            }
            const filename = path.join(directories.userImages ?? path.join(directories.root, 'user/images'), ...components);
            const video = item.type === 'video';
            const saved = readRoleplayFile(filename, (video ? 25 : 1) * 1024 * 1024);
            if (!saved) throw roleplayError('ROLEPLAY_SOURCE_MISSING', uiText('A saved Roleplay image is missing.'), 404);
            const captioned = item.captioned === true && typeof item.title === 'string' && item.title.trim()
                && (item.append_title === true || String(message.mes ?? '').includes(item.title));
            if (video) {
                if (!captioned && (caption.source !== 'multimodal' || !['google', 'vertexai', 'zai'].includes(caption.multimodal_api))) {
                    throw roleplayError('ROLEPLAY_INVALID', 'This saved video needs a compatible caption connection.', 409);
                }
                const mimeType = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mpeg': 'video/mpeg', '.mpg': 'video/mpeg', '.ogv': 'video/ogg' }[path.extname(filename).toLowerCase()];
                if (!mimeType || saved.bytes.length < 12) throw roleplayError('ROLEPLAY_INVALID', uiText('The saved video format is unsupported.'), 409);
                const file = path.relative(directories.root, filename).split(path.sep).join('/');
                if (file.split('/').some(part => !part || part === '..' || part === '.')) throw roleplayError('ROLEPLAY_INVALID', 'The saved video is outside this account.', 409);
                return { index, file, url: item.url, mimeType, width: 0, height: 0, captionOnly: true,
                    ...(captioned ? { captioned: true } : {}), rawHash: saved.rawHash, physical: saved.physical };
            }
            let dimensions;
            try { dimensions = imageSize(saved.bytes); } catch {
                throw roleplayError('ROLEPLAY_SOURCE_DAMAGED', uiText('A saved Roleplay image is unreadable.'), 409);
            }
            const mime = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }[dimensions.type];
            if (!mime || !Number.isSafeInteger(dimensions.width) || !Number.isSafeInteger(dimensions.height)
                || dimensions.width < 1 || dimensions.height < 1
                || dimensions.width > 2048 || dimensions.height > 2048) {
                throw roleplayError('ROLEPLAY_INVALID', uiText('This saved image format is not supported in a bound prompt.'), 409);
            }
            return { index, url: `data:${mime};base64,${saved.bytes.toString('base64')}`, ...(captioned ? { captioned: true } : {}),
                width: dimensions.width, height: dimensions.height, rawHash: saved.rawHash, physical: saved.physical };
        });
    });
}

/** The account's saved World Info scan settings, with the same defaults the Roleplay capture uses. */
export function readWorldInfoScanSettings(directories) {
    const savedSettings = readJsonShared(path.join(directories.root, 'settings.json'), {});
    const settings = { ...savedSettings, ...savedSettings.world_info_settings };
    return Object.fromEntries(SETTINGS.map(key => [key, settings[key] ?? DEFAULTS[key]]));
}

export function readAvailableBooks(directories, names) {
    const result = Object.create(null);
    let totalBytes = 0;
    for (const name of new Set(names.flat())) {
        if (typeof name !== 'string' || !name || name.length > 234) throw roleplayError('ROLEPLAY_INVALID', 'Invalid World Info book name.', 400);
        let file;
        try {
            const filename = getExistingWorldInfoFilename(directories, name, { followSymlinks: false });
            file = filename && readRoleplayFile(path.join(directories.worlds, filename), 8 * 1024 * 1024);
        } catch {
            throw roleplayError('ROLEPLAY_SOURCE_DAMAGED', formatLocaleSlots(uiText('A saved World Info book is unreadable: ${0}.'), name), 409);
        }
        if (!file) continue;
        if ((totalBytes += file.bytes.length) > 16 * 1024 * 1024) {
            throw roleplayError('ROLEPLAY_INVALID', uiText('The saved World Info books exceed their combined size limit.'), 409);
        }
        // Optional lore must not block a reply. Skip unusable content, not protected read failures.
        let book;
        try { book = parseSavedWorldInfo(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes)); } catch { continue; }
        if (!isValidWorldInfoData(book)) continue;
        result[name] = { data: book, hash: roleplayHash(book), rawHash: file.rawHash, physical: file.physical };
    }
    return result;
}

function boundBooks(directories, snapshot) {
    const current = readAvailableBooks(directories, [...Object.values(snapshot.names).flat(), ...(snapshot.pathfinder?.books ?? []), ...(snapshot.tools?.pathfinder?.books ?? [])]);
    for (const [name, hash] of Object.entries(snapshot.bookHashes)) {
        if (current[name]?.hash !== hash
            || roleplayHash({ rawHash: current[name].rawHash, physical: current[name].physical })
                !== roleplayHash(snapshot.bookEvidence?.[name])) {
            throw roleplayError('ROLEPLAY_SOURCE_CHANGED', uiText('A World Info book changed after the request was accepted.'));
        }
    }
    if (Object.keys(current).length !== Object.keys(snapshot.bookHashes).length) {
        throw roleplayError('ROLEPLAY_SOURCE_CHANGED', 'The World Info selection changed after the request was accepted.');
    }
    return current;
}

/** Read a manually enabled Pathfinder book under the same account/source/physical identity checks as native lore. */
export function readBoundPathfinderBooks(base, snapshot) {
    if (!snapshot.pathfinder) return {};
    assertRoleplayWorldInfoCurrent(base, snapshot);
    return withRoleplayAccount(base, snapshot.account, lease => {
        followRoleplaySourceLocked(lease, snapshot.source, { followHash: snapshot.chatFollowHash });
        if (roleplaySettingsHash(readJsonShared(path.join(base.directories.root, 'settings.json'), {})) !== snapshot.settingsHash) {
            throw roleplayError('ROLEPLAY_SOURCE_CHANGED', 'The saved Pathfinder settings changed after the request was accepted.');
        }
        const current = boundBooks(base.directories, snapshot);
        return Object.fromEntries(snapshot.pathfinder.books.map(name => [name, current[name].data]));
    });
}

/** Every bound book's data, read under the same identity checks as the scan, without scanning it. */
export function readBoundRoleplayBooks(base, snapshot) {
    return withRoleplayAccount(base, snapshot.account, lease => {
        followRoleplaySourceLocked(lease, snapshot.source, { followHash: snapshot.chatFollowHash });
        if (roleplaySettingsHash(readJsonShared(path.join(base.directories.root, 'settings.json'), {})) !== snapshot.settingsHash) {
            throw roleplayError('ROLEPLAY_SOURCE_CHANGED', 'The saved World Info settings changed after the request was accepted.');
        }
        return Object.fromEntries(Object.entries(boundBooks(base.directories, snapshot)).map(([name, value]) => [name, value.data]));
    });
}

/** Resolve the chat lock, character connection and default before reading the account's last active persona. */
function selectedPersona(settings, saved, source, avatar, directories) {
    const power = settings.power_user ?? {};
    const descriptions = power.persona_descriptions ?? {};
    if (!descriptions || typeof descriptions !== 'object' || Array.isArray(descriptions)) {
        throw roleplayError('ROLEPLAY_INVALID', 'Saved persona descriptions are invalid.', 409);
    }
    const scope = saved.locator.group ? source.groupId : avatar;
    const locked = saved.records[0].chat_metadata?.persona;
    const connected = locked ? [] : Object.entries(descriptions)
        .filter(([, descriptor]) => {
            if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)
                || (descriptor.connections != null && !Array.isArray(descriptor.connections))) {
                throw roleplayError('ROLEPLAY_INVALID', 'A saved persona connection is invalid.', 409);
            }
            return descriptor.connections?.some(connection => connection?.id === scope);
        })
        .map(([id]) => id);
    if (!locked && connected.length > 1 && power.persona_allow_multi_connections) {
        throw roleplayError('ROLEPLAY_INVALID', 'Select a persona for this chat before a bound World Info scan.', 409);
    }
    const selected = locked || connected[0] || power.default_persona || settings.user_avatar;
    const descriptor = selected && Object.hasOwn(descriptions, selected) ? descriptions[selected] : null;
    if (!selected || (!locked && !connected.length && !power.default_persona && !descriptor)) {
        return { name: settings.username, description: power.persona_description ?? '', position: power.persona_description_position ?? 0,
            depth: power.persona_description_depth ?? 2, role: power.persona_description_role ?? 0,
            lorebook: power.persona_description_lorebook ?? '', evidence: null };
    }
    if (typeof selected !== 'string' || !selected || selected === '.' || selected === '..'
        || path.basename(selected) !== selected || selected.includes('\\')) {
        throw roleplayError('ROLEPLAY_INVALID', 'The selected persona avatar name is invalid.', 409);
    }
    const savedAvatar = readRoleplayFile(path.join(directories.avatars ?? path.join(directories.root, 'User Avatars'), selected),
        8 * 1024 * 1024, { allowMissingParent: true });
    if (!savedAvatar) throw roleplayError('ROLEPLAY_SOURCE_MISSING', uiText('The selected persona avatar is missing.'), 404);
    if (descriptor && (typeof descriptor !== 'object' || Array.isArray(descriptor))) {
        throw roleplayError('ROLEPLAY_INVALID', 'The selected persona description is invalid.', 409);
    }
    const appendices = descriptor?.appendices ?? [];
    const selections = descriptor?.activeAppendices;
    if (selections != null && (typeof selections !== 'object' || Array.isArray(selections))) {
        throw roleplayError('ROLEPLAY_INVALID', 'The selected persona appendices are invalid.', 409);
    }
    const selectedIds = selections && Object.hasOwn(selections, scope) ? selections[scope]
        : saved.records[0].chat_metadata?.persona_appendices?.[selected] ?? [];
    if (!Array.isArray(appendices) || !Array.isArray(selectedIds)) {
        throw roleplayError('ROLEPLAY_INVALID', 'The selected persona description is invalid.', 409);
    }
    const parts = [String(descriptor?.description ?? '').trim()];
    for (const appendix of appendices) {
        if (!selectedIds.includes(appendix?.id)) continue;
        if (typeof appendix.description !== 'string' || typeof appendix.name !== 'string') {
            throw roleplayError('ROLEPLAY_INVALID', 'A selected persona appendix is invalid.', 409);
        }
        if (appendix.description.trim()) parts.push(`(${appendix.name})\n${appendix.description.trim()}`);
    }
    return { name: power.personas?.[selected] || settings.username, description: parts.filter(Boolean).join('\n\n'), position: descriptor?.position ?? 0,
        depth: descriptor?.depth ?? 2, role: descriptor?.role ?? 0, lorebook: descriptor?.lorebook ?? '',
        evidence: { avatar: selected, rawHash: savedAvatar.rawHash, physical: savedAvatar.physical } };
}

export { selectedPersona as selectSavedRoleplayPersona };

/**
 * @param {{avatar: string, character: object}[]} characterMembers The speaker, then in a group every other member
 * still in the scene who is not muted
 */
function selectedBooks(settings, saved, characterMembers, personaLorebook) {
    const global = settings.world_info?.globalSelect ?? [];
    const charLore = settings.world_info?.charLore ?? [];
    if (!Array.isArray(global) || !Array.isArray(charLore)) {
        throw roleplayError('ROLEPLAY_INVALID', 'Invalid saved World Info selection.', 400);
    }
    const chat = saved.records[0].chat_metadata?.world_info || '';
    const persona = personaLorebook || '';
    const characterBooks = characterMembers.flatMap(({ avatar, character }) => {
        const extraBooks = charLore.find(item => item?.name === path.parse(avatar).name)?.extraBooks ?? [];
        if (!Array.isArray(extraBooks)) throw roleplayError('ROLEPLAY_INVALID', 'Invalid character World Info selection.', 400);
        return characterLorebookNames(character, avatar, charLore);
    });
    return { global, chat: chat && !global.includes(chat) ? [chat] : [],
        persona: persona && persona !== chat && !global.includes(persona) ? [persona] : [],
        character: [...new Set(characterBooks)].filter(name => name !== chat && name !== persona && !global.includes(name)) };
}

const isNameList = value => Array.isArray(value) && value.every(name => typeof name === 'string');

/** The speaking order a group turn's Agents read through {{speakers}} and {{nextSpeaker}}. */
function isRoleplayGroupTurn(value) {
    return Boolean(value) && typeof value === 'object' && isNameList(value.speakers) && isNameList(value.whisperTargets)
        && Number.isSafeInteger(value.index) && value.index >= 0 && value.index < value.speakers.length
        && (value.narrator === undefined || value.narrator === true)
        && (value.directorReason === undefined || typeof value.directorReason === 'string' && value.directorReason.length <= MAX_DIRECTOR_REASON_LENGTH);
}

/** Capture the actual saved book selection before private job admission. */
export function captureRoleplayWorldInfo(base, account, source, { avatar, maxContext, tokenizer = 'o200k_base', trigger = 'normal', serverPrompt = false,
    agentIds = [], agentContext = false, nativeBindingVersion = 1, promptEffect = null, mediaPolicyVersion = 0, mediaBinding = null,
    bundledMacros = null, browserMacros = null, groupHears = null, groupTurn = null, followHash = null }) {
    if (![0, 1].includes(mediaPolicyVersion)) throw roleplayError('ROLEPLAY_INVALID', uiText('The page and the server are running different versions. Reload the page, then try again.'), 409);
    if (!['normal', 'continue', 'swipe', 'regenerate'].includes(trigger) || typeof serverPrompt !== 'boolean'
        || groupHears !== null && (!Number.isSafeInteger(groupHears) || groupHears < 0)
        || groupTurn !== null && !isRoleplayGroupTurn(groupTurn)
        || ![0, 1].includes(nativeBindingVersion) || nativeBindingVersion === 0 && agentIds.length
        || promptEffect !== null && !['append', 'continue', 'swipe', 'alternative', 'replace'].includes(promptEffect)) {
        throw roleplayError('ROLEPLAY_INVALID', 'The World Info generation trigger is invalid.', 400);
    }
    return withRoleplayAccount(base, account, lease => {
        // `followHash` lets a recheck follow a save that left the chat's reply input unchanged (see followRoleplaySourceLocked).
        const followed = followHash ? followRoleplaySourceLocked(lease, source, { followHash })
            : { saved: assertRoleplaySourceLocked(lease, source), source };
        const saved = followed.saved;
        source = followed.source;
        const effect = promptEffect ?? { normal: 'append', regenerate: 'replace', swipe: 'swipe', continue: 'continue' }[trigger];
        // A first speaker answering a line they missed hears it now, as in the page.
        const viewer = groupHears !== null ? { avatar, hears: groupHears } : avatar;
        const promptRecords = serverPrompt ? selectRoleplayPromptRecords(saved.records, source, effect, viewer) : saved.records;
        // A group speaker who missed a line cannot read Agent variables, which hold no record of who heard them.
        const groupHistoryRestricted = serverPrompt && groupViewerMissedLines(selectRoleplayPromptRecords(saved.records, source, effect), source, viewer);
        if (!source.dependencies?.some(dependency => dependency.kind === 'character' && dependency.locator.avatar === avatar)) {
            throw roleplayError('ROLEPLAY_INVALID', 'World Info must use a character in the accepted Roleplay source.', 409);
        }
        const character = readRoleplayEntityLocked(lease, 'character', avatar);
        if (character.changed) saveRoleplayAccount(lease);
        const savedSettings = readJsonShared(path.join(base.directories.root, 'settings.json'), {});
        const settings = { ...savedSettings, ...savedSettings.world_info_settings };
        let mediaMaterial = null;
        if (mediaPolicyVersion && mediaBinding) {
            try { mediaMaterial = resolveGenerationProfile(base.directories, mediaBinding); } catch (error) {
                // Keep accepted connection changes on the existing retry/review path.
                if (!error.code && error.status === 409) throw roleplayError('ROLEPLAY_SOURCE_CHANGED', error.message);
                throw error;
            }
        }
        const mediaPolicy = mediaPolicyVersion ? createPromptMediaContext(savedSettings, saved.records[0].chat_metadata,
            mediaMaterial ? mergeChatPresetSettings(mediaMaterial.active, mediaMaterial.preset) : savedSettings.oai_settings ?? {},
            { backend: mediaMaterial?.backend ?? (savedSettings.main_api === 'textgenerationwebui' ? 'text' : 'chat') }) : null;
        const mediaProjection = mediaPolicy ? selectPromptMedia(promptRecords, mediaPolicy, { hash: roleplayHash }) : null;
        settings.power_user = savedSettings.power_user;
        const persona = selectedPersona(settings, saved, source, avatar, base.directories);
        const group = source.locator.group ? readRoleplayEntityLocked(lease, 'group', source.groupId).data : null;
        const members = group ? group.members.map(member => ({ avatar: member,
            card: member === avatar ? character.data : readRoleplayEntityLocked(lease, 'character', member).data })) : [];
        const cardMembers = group ? groupSceneCardMembers(saved.records[0].chat_metadata, group.members, [avatar]) : [];
        const memberName = member => getCharacterChatName(member.card);
        const characterCast = getCastNames(character.data);
        // Every member still in the scene who is not muted brings their own Character's Note and lorebooks.
        const contextMembers = group ? groupContextMembers(saved.records[0].chat_metadata, group, [avatar])
            .filter(member => member !== avatar) : [];
        const names = selectedBooks(settings, saved, [{ avatar, character }, ...contextMembers.map(member => ({
            avatar: member, character: { data: members.find(item => item.avatar === member)?.card } }))], persona.lorebook);
        const hookPolicy = captureWorldInfoHookPolicy(base.directories, savedSettings,
            saved.records[0].chat_metadata, avatar, saved.locator.group);
        const pathfinder = capturePathfinderSource(base.directories, hookPolicy, {
            chatBook: saved.records[0].chat_metadata?.world_info, personaBook: persona.lorebook,
            members: group ? members : [{ avatar, card: character.data }], charLore: settings.world_info?.charLore ?? [],
        });
        const agentSet = nativeBindingVersion && serverPrompt ? captureRoleplayAgentSet(lease, savedSettings,
            { group: Boolean(source.locator.group), serverPrompt,
                characterAvatars: source.locator.group ? members.map(member => member.avatar) : [avatar],
                ...agentHistorySources(saved.records), forcedIds: agentIds }) : null;
        const agents = agentSet?.policy ?? null;
        // Member cards ride along only when an Agent asks for them, so large groups stay under the snapshot limit.
        const groupCards = group && agentSet?.definitions.some(agent => usesGroupCardsMacro(agent.prompt))
            ? captureGroupCards(describeGroupCardMembers(group, avatar => members.find(member => member.avatar === avatar)?.card,
                saved.records[0].chat_metadata)) : null;
        const companionCapacity = agents ? captureCompanionCapacity(agentSet.definitions, saved.records,
            source, { agentContext, trigger, hiddenIds: agents.hiddenIds }) : null;
        const tools = nativeBindingVersion && serverPrompt && !agentContext
            ? captureRoleplayToolBindings(lease, source, avatar, character.data, agents, savedSettings) : null;
        const selected = readAvailableBooks(base.directories, [...Object.values(names).flat(), ...(pathfinder?.books ?? []), ...(tools?.pathfinder?.books ?? [])]);
        const available = list => list.filter(name => Object.hasOwn(selected, name));
        for (const scope of Object.keys(names)) names[scope] = available(names[scope]);
        if (pathfinder) pathfinder.books = available(pathfinder.books);
        if (tools?.pathfinder) tools.pathfinder.books = available(tools.pathfinder.books);
        const characterTags = savedSettings.tag_map?.[avatar] ?? [];
        if (!Array.isArray(characterTags)) throw roleplayError('ROLEPLAY_INVALID', 'The saved character tags are invalid.', 400);
        const extensions = savedSettings.extension_settings ?? {};
        if (!Array.isArray(extensions.regex ?? []) || !Array.isArray(extensions.character_allowed_regex ?? [])) {
            throw roleplayError('ROLEPLAY_INVALID', 'Saved World Info text changes are invalid.', 409);
        }
        const scopedRegex = extensions.character_allowed_regex?.includes(avatar)
            ? character.data?.data?.extensions?.regex_scripts ?? character.data?.extensions?.regex_scripts ?? [] : [];
        if (!Array.isArray(scopedRegex)) throw roleplayError('ROLEPLAY_INVALID', 'Saved World Info text changes are invalid.', 409);
        const regex = extensions.disabledExtensions?.includes('regex') ? [] : [
            ...(extensions.regex ?? []), ...scopedRegex,
        ];
        const note = extensions.note ?? {};
        if (!note || typeof note !== 'object' || !Array.isArray(note.chara ?? [])
            || (note.persona != null && (typeof note.persona !== 'object' || Array.isArray(note.persona)))) {
            throw roleplayError('ROLEPLAY_INVALID', 'Saved Author\'s Note settings are invalid.', 409);
        }
        const personaAvatar = persona.evidence?.avatar ?? settings.user_avatar ?? '';
        const scopedNotes = captureScopedAuthorsNotes(saved.locator.group
            ? findGroupCharacterNoteEntry(note.chara, source.groupId, [avatar, ...members.map(member => member.avatar)], saved.records[0].chat_metadata?.note_chara)
            : findCharacterNoteEntry(note.chara, avatar), getPersonaNoteEntry(note.persona, personaAvatar), personaAvatar,
        group ? findGroupMemberNoteEntries(note.chara, [avatar, ...contextMembers]) : []);
        const attachments = agentContext ? [] : savedAttachments(base.directories, promptRecords);
        const images = agentContext ? [] : captureSavedRoleplayImages(base.directories, promptRecords, settings.power_user?.media_display ?? 'list', extensions.caption, mediaPolicy);
        const captions = agentContext ? null : captureRoleplayCaptions(base.directories, savedSettings, { records: promptRecords, images,
            serverPrompt, display: settings.power_user?.media_display ?? 'list', mediaPolicy });
        const history = promptRecords.slice(1).flatMap((message, index) => {
            if (message.is_system) return [];
            const text = (attachments.find(item => item.index === index)?.text ?? '') + (mediaProjection ? promptMediaText(mediaProjection.records[index + 1], index, mediaProjection) : String(message.mes ?? ''));
            return [(settings.world_info_include_names ?? DEFAULTS.world_info_include_names)
                ? `${message.name}: ${text}` : text];
        }).reverse();
        const scanSettings = Object.fromEntries(SETTINGS.map(key => [key, settings[key] ?? DEFAULTS[key]]));
        // Scans never read past this window, so long chats keep only the newest messages here.
        const chat = history.slice(0, worldInfoScanWindow(Object.values(names).flat()
            .flatMap(name => Object.values(selected[name]?.data?.entries ?? {})), scanSettings));
        const authorNote = { prompt: saved.records[0].chat_metadata?.note_prompt ?? note.default ?? '',
            interval: saved.records[0].chat_metadata?.note_interval ?? note.defaultInterval ?? 1,
            position: saved.records[0].chat_metadata?.note_position ?? note.defaultPosition ?? 1,
            depth: saved.records[0].chat_metadata?.note_depth ?? note.defaultDepth ?? 4,
            role: saved.records[0].chat_metadata?.note_role ?? note.defaultRole ?? 0,
            scoped: scopedNotes.scoped ? structuredClone(scopedNotes.scoped) : null,
            persona: scopedNotes.persona ? structuredClone(scopedNotes.persona) : null,
            userMessages: promptRecords.slice(1).filter(message => message.is_user).length };
        const evaluatedPurrks = evaluateCharacterPurrks(character.data?.data ?? character.data, {
            chatMetadata: saved.records[0].chat_metadata,
            messages: promptRecords.slice(1),
            characterKey: avatar,
        });
        const baseDepthPrompt = character.data?.data?.extensions?.depth_prompt?.prompt
            ?? character.data?.extensions?.depth_prompt?.prompt ?? '';
        const depthPrompt = appendPurrkText(baseDepthPrompt, evaluatedPurrks.placements.depth.map(item => item.prompt));
        const purrksDepthEntries = [
            ...(typeof baseDepthPrompt === 'string' && baseDepthPrompt.trim() ? [{
                prompt: String(baseDepthPrompt),
                depth: (character.data?.data?.extensions ?? character.data?.extensions)?.depth_prompt?.depth ?? 4,
                role: (character.data?.data?.extensions ?? character.data?.extensions)?.depth_prompt?.role ?? 'system',
            }] : []),
            ...evaluatedPurrks.placements.depth.map(item => ({
                prompt: item.prompt,
                depth: item.depth,
                role: item.role,
            })),
        ];
        // Swap mode sends one card at a time, so the other members' notes join beside the speaker's own.
        const memberDepthPrompts = group && !group.generation_mode ? contextMembers.map(avatar => {
            const card = members.find(item => item.avatar === avatar)?.card ?? {};
            const memberPurrks = evaluateCharacterPurrks(card.data ?? card, {
                chatMetadata: saved.records[0].chat_metadata,
                messages: blankUnheardGroupRecords(promptRecords, source, avatar).slice(1),
                characterKey: avatar,
            });
            const depth = card.data?.extensions?.depth_prompt ?? card.extensions?.depth_prompt ?? {};
            const cast = getCastNames(card);
            const prompts = [
                ...(typeof depth.prompt === 'string' && depth.prompt.trim()
                    ? [{ prompt: depth.prompt, depth: depth.depth ?? 4, role: depth.role ?? 'system' }] : []),
                ...memberPurrks.placements.depth.map(item => ({ prompt: item.prompt, depth: item.depth, role: item.role })),
            ];
            return { name: memberName({ card }), ...(cast.length ? { cast } : {}), prompts };
        }).filter(member => member.prompts.length) : [];
        const inject = [];
        if (note.allowWIScan) {
            let depthPrompts = [depthPrompt];
            if (saved.locator.group) {
                const group = readRoleplayEntityLocked(lease, 'group', source.groupId).data;
                if (group.generation_mode !== 0) {
                    depthPrompts = cardMembers.filter(member => member === avatar || !group.disabled_members?.includes(member))
                        .map(member => {
                            const card = member === avatar ? character : readRoleplayEntityLocked(lease, 'character', member);
                            const memberPurrks = evaluateCharacterPurrks(card.data?.data ?? card.data, {
                                chatMetadata: saved.records[0].chat_metadata,
                                messages: blankUnheardGroupRecords(promptRecords, source, member).slice(1),
                                characterKey: member,
                            });
                            const memberBaseDepth = card.data?.data?.extensions?.depth_prompt?.prompt
                                ?? card.data?.extensions?.depth_prompt?.prompt ?? '';
                            return appendPurrkText(memberBaseDepth, memberPurrks.placements.depth.map(item => item.prompt));
                        }).filter(prompt => typeof prompt === 'string' && prompt.trim());
                    if (!depthPrompts.length) depthPrompts = [depthPrompt];
                }
            }
            depthPrompts.push(...memberDepthPrompts.map(member => member.prompts.map(item => String(item.prompt).trim()).filter(Boolean).join('\n\n')));
            for (const prompt of depthPrompts) {
                if (typeof prompt !== 'string') {
                    throw roleplayError('ROLEPLAY_INVALID', 'The saved depth prompt must be text.', 409);
                }
                if (prompt.trim()) inject.push(prompt.trim());
            }
        }
        if (note.allowWIScan && isWorldInfoAuthorNoteActive(authorNote)) {
            let prompt = activeRoleplayAuthorNote(authorNote);
            if (persona.description && persona.position === 2) prompt = `${persona.description}\n${prompt}`;
            if (persona.description && persona.position === 3) prompt = `${prompt}\n${persona.description}`;
            if (typeof prompt !== 'string') throw roleplayError('ROLEPLAY_INVALID', 'The saved Author\'s Note must be text.', 409);
            if (prompt) inject.push(prompt);
        }
        // The browser sets the persona depth prompt before World Info scans.
        if (persona.position === 4 && persona.description) {
            if (typeof persona.description !== 'string') {
                throw roleplayError('ROLEPLAY_INVALID', 'The saved persona description must be text.', 409);
            }
            inject.push(persona.description);
        }
        const translation = captureIncomingRoleplayTranslation(base.directories, savedSettings, { serverPrompt: serverPrompt && !agentContext });
        const inputTranslation = captureRoleplayInputTranslation(base.directories, savedSettings, promptRecords, { serverPrompt: serverPrompt && !agentContext });
        const speech = serverPrompt && !agentContext ? captureSpeechPolicy(base.directories, savedSettings) : null;
        const macroEnhanced = captureEnhancedMacros(settings, character.data?.data?.extensions ?? character.data?.extensions,
            { personaAvatar, group: Boolean(source.locator.group) });
        const enhancedMacros = macroEnhanced.enabled;
        const snapshot = { account: { accountId: account.accountId, dataEpoch: account.dataEpoch }, source, serverPrompt,
            // The page-captured bundled macros travel with the accepted request itself;
            // an absent field keeps the old snapshot shape for already accepted jobs.
            ...(bundledMacros ? { bundledMacros: structuredClone(bundledMacros) } : {}),
            ...(mediaPolicy ? { mediaPolicyVersion, mediaPolicy, mediaBinding, captionTexts: mediaProjection.captionTexts.filter(item => !item.composed) } : {}),
            macroPolicyVersion: serverPrompt ? 1 : 0,
            macroEnhanced,
            // Browser-local custom macros travel by name from the active page
            // registry. Merging keeps the saved vocabulary and adds only names the
            // server could not read from account data; an absent list is a no-op.
            browserMacros: mergeBrowserMacros(capturedBrowserMacros(settings.extension_settings,
                character.data?.data?.extensions ?? character.data?.extensions, saved.records[0].chat_metadata), browserMacros),
            browserMacroSyntax: { compatExpressions: enhancedMacros && Boolean(extensions.MacroEnhanced?.compatExpressions),
                fixImportedSyntax: enhancedMacros && Boolean(extensions.MacroEnhanced?.fixImportedSyntax) },
            ...(serverPrompt && nativeBindingVersion ? { nativeBindingVersion } : {}),
            ...(agentContext ? { agentContext: true } : {}),
            character: { instanceId: character.instanceId, revision: character.revision, rawHash: character.rawHash },
            speakerNames: { character: getCharacterChatName(character.data),
                ...(characterCast.length ? { cast: characterCast } : {}),
                user: persona.name || (saved.records[0].user_name !== 'unused' && saved.records[0].user_name) || 'User' },
            groupNames: members.map(memberName),
            unmutedGroupNames: members.filter(member => !group.disabled_members?.includes(member.avatar)).map(memberName),
            ...(group ? { groupMembers: members.map(member => {
                const cast = getCastNames(member.card);
                return { avatar: member.avatar, name: memberName(member) ?? member.avatar, ...(cast.length ? { cast } : {}) };
            }) } : {}),
            pinExamples: Boolean(settings.power_user?.pin_examples),
            alwaysForceName: Boolean(settings.power_user?.always_force_name2),
            contextRetention: { html: settings.power_user?.html_context_depth ?? -1, ooc: settings.power_user?.ooc_context_depth ?? -1 },
            characterExamples: saved.records[0].chat_metadata?.mes_example || character.data?.data?.mes_example || character.data?.mes_example || '',
            characterFields: { version: character.data?.data?.character_version ?? character.data?.character_version ?? '',
                firstMessage: character.data?.data?.first_mes ?? character.data?.first_mes ?? '',
                alternateGreetings: character.data?.data?.alternate_greetings ?? character.data?.alternate_greetings ?? [] },
            promptSettings: Object.fromEntries(['instruct', 'context', 'sysprompt', 'collapse_newlines', 'strip_examples', 'token_padding', 'user_prompt_bias']
                .filter(key => settings.power_user?.[key] !== undefined).map(key => [key, structuredClone(settings.power_user[key])])),
            groupPrompt: group?.generation_mode ? { mode: group.generation_mode, ...(getGroupScenario(group) ? { scenario: getGroupScenario(group) } : {}),
                prefix: group.generation_mode_join_prefix ?? '',
                suffix: group.generation_mode_join_suffix ?? '', members: members.filter(member => cardMembers.includes(member.avatar)).map(member => {
                    const memberPurrks = evaluateCharacterPurrks(member.card.data ?? member.card, {
                        chatMetadata: saved.records[0].chat_metadata,
                        messages: blankUnheardGroupRecords(promptRecords, source, member.avatar).slice(1),
                        characterKey: member.avatar,
                    });
                    const baseDesc = member.card.data?.description ?? member.card.description ?? '';
                    const memberDesc = appendPurrkText(baseDesc, memberPurrks.placements.description);
                    const baseDepthObj = member.card.data?.extensions?.depth_prompt ?? member.card.extensions?.depth_prompt ?? {};
                    const memberCast = getCastNames(member.card);
                    return {
                        name: memberName(member),
                        ...(memberCast.length ? { cast: memberCast } : {}),
                        selected: member.avatar === avatar,
                        disabled: Boolean(group.disabled_members?.includes(member.avatar)),
                        fields: {
                            ...Object.fromEntries(['description', 'personality', 'scenario', 'mes_example'].map(key => [key, member.card.data?.[key] ?? member.card[key] ?? ''])),
                            description: memberDesc,
                        },
                        depth: baseDepthObj,
                        ...(memberPurrks.placements.depth.length ? { purrkDepths: memberPurrks.placements.depth.map(item => ({
                            prompt: item.prompt, depth: item.depth, role: item.role,
                        })) } : {}),
                    };
                }) } : null,
            attachments,
            images,
            mediaDisplay: settings.power_user?.media_display ?? 'list',
            systemPrompt: (settings.power_user?.prefer_character_prompt ?? true)
                ? appendPurrkText(saved.records[0].chat_metadata?.system_prompt || character.data?.data?.system_prompt
                    || character.data?.system_prompt || '', evaluatedPurrks.placements.system) : '',
            postHistory: { character: (settings.power_user?.prefer_character_jailbreak ?? true)
                ? appendPurrkText(character.data?.data?.post_history_instructions ?? character.data?.post_history_instructions ?? '',
                    evaluatedPurrks.placements.post_history) : '',
            textEnabled: Boolean(settings.power_user?.sysprompt?.enabled),
            text: settings.power_user?.sysprompt?.post_history ?? '' },
            storyTemplate: settings.power_user?.context?.story_string ?? '',
            storyPosition: settings.power_user?.context?.story_string_position ?? 0,
            personaPosition: persona.position, personaDepth: persona.depth, personaRole: persona.role, personaEvidence: persona.evidence,
            promptVariables: { local: saved.records[0].chat_metadata?.variables ?? {}, global: extensions.variables?.global ?? {} },
            ...(groupHistoryRestricted ? { groupHistoryRestricted: true } : {}),
            ...(groupHears !== null ? { groupHears } : {}),
            ...(groupTurn !== null ? { groupTurn } : {}),
            experimentalMacroEngine: Boolean(settings.power_user?.experimental_macro_engine),
            depthPrompt: { prompt: depthPrompt,
                depth: (character.data?.data?.extensions ?? character.data?.extensions)?.depth_prompt?.depth ?? 4,
                role: (character.data?.data?.extensions ?? character.data?.extensions)?.depth_prompt?.role ?? 'system' },
            ...(evaluatedPurrks.placements.depth.length > 0 ? { depthPrompts: purrksDepthEntries } : {}),
            ...(memberDepthPrompts.length ? { memberDepthPrompts } : {}),
            enhancedLoreMacros: enhancedMacros,
            noteScanEnabled: Boolean(note.allowWIScan), cfg: extensions.cfg ?? null,
            reasoningInPrompt: Boolean(settings.power_user?.reasoning?.add_to_prompts),
            reasoning: {
                prefix: settings.power_user?.reasoning?.prefix ?? '<think>',
                suffix: settings.power_user?.reasoning?.suffix ?? '</think>',
                separator: settings.power_user?.reasoning?.separator ?? '\n',
                max_additions: settings.power_user?.reasoning?.max_additions ?? 1,
            },
            settingsHash: roleplaySettingsHash(savedSettings),
            ...(agents ? { agents } : {}),
            ...(groupCards ? { groupCards } : {}),
            ...(companionCapacity ? { companionCapacity } : {}),
            ...(tools ? { tools } : {}),
            ...(serverPrompt && !agentContext && !extensions.disabledExtensions?.some(name => normalizeExtensionBootId(name) === 'vectors')
                && ['enabled_chats', 'enabled_files', 'enabled_world_info'].some(key => extensions.vectors?.[key])
                ? { vectors: { settingsHash: roleplayHash(extensions.vectors) } } : {}),
            hookPolicy, ...(pathfinder ? { pathfinder } : {}),
            ...(translation ? { translation } : {}),
            ...(inputTranslation ? { inputTranslation } : {}),
            ...(speech ? { speech } : {}),
            ...(captions ? { captions } : {}),
            names, settings: scanSettings,
            worldInfoPolicy: captureWorldInfoPolicy(settings, avatar, saved.records.slice(1), trigger),
            bookHashes: Object.fromEntries(Object.entries(selected).map(([name, value]) => [name, value.hash])),
            bookEvidence: Object.fromEntries(Object.entries(selected).map(([name, value]) =>
                [name, { rawHash: value.rawHash, physical: value.physical }])),
            characterFile: path.parse(avatar).name, avatar, maxContext, tokenizer, chat, chatLength: history.length, regex,
            savedChatLength: saved.records.length - 1,
            chatFollowHash: roleplayChatFollowHash(saved),
            metadata: structuredClone(saved.records[0].chat_metadata ?? {}),
            authorNote,
            global: {
                trigger, ...(promptEffect ? { promptEffect } : {}),
                characterDescription: appendPurrkText(character.data?.data?.description ?? character.data?.description ?? '',
                    evaluatedPurrks.placements.description),
                characterPersonality: character.data?.data?.personality ?? character.data?.personality ?? '',
                personaDescription: persona.description,
                characterDepthPrompt: depthPrompt,
                creatorNotes: character.data?.data?.creator_notes ?? character.data?.creator_notes ?? '',
                scenario: resolveGroupScenario(saved.records[0].chat_metadata?.scenario, getGroupScenario(group),
                    character.data?.data?.scenario || character.data?.scenario || ''),
                characterTags, inject,
            } };
        if (!Number.isSafeInteger(maxContext) || maxContext < 1 || Buffer.byteLength(JSON.stringify(snapshot)) > 2 * 1024 * 1024) {
            throw roleplayError('ROLEPLAY_INVALID', 'World Info input is too large or lacks a context limit.', 400);
        }
        roleplayHash(snapshot);
        return snapshot;
    });
}

/** Rescan for Agents and Companions with their own budget, not a new selection of native lore. */
export function captureRoleplayWorldInfoForAgentScan(base, snapshot) {
    const captured = captureRoleplayWorldInfo(base, snapshot.account, snapshot.source, {
        avatar: snapshot.avatar, tokenizer: snapshot.tokenizer, maxContext: 4096, serverPrompt: true, trigger: snapshot.global?.trigger,
        agentIds: snapshot.agents?.forcedIds ?? [], agentContext: snapshot.agentContext ?? false,
        mediaPolicyVersion: snapshot.mediaPolicyVersion ?? 0, mediaBinding: snapshot.mediaBinding ?? null,
        followHash: snapshot.chatFollowHash ?? null,
    });
    const names = new Set(Object.values(snapshot.names).flat());
    if (roleplayHash(captured.names) !== roleplayHash(snapshot.names) || [...names].some(name =>
        captured.bookHashes[name] !== snapshot.bookHashes[name]
        || roleplayHash(captured.bookEvidence[name] ?? null) !== roleplayHash(snapshot.bookEvidence?.[name] ?? null))) {
        throw roleplayError('ROLEPLAY_SOURCE_CHANGED', 'The saved World Info selection no longer matches your account data.');
    }
    return captured;
}

const ROLEPLAY_FOLLOWED_INPUT_KEYS = Object.freeze(['names', 'settings', 'bookHashes', 'bookEvidence', 'agents', 'settingsHash', 'character', 'chatFollowHash']);

/** Verify named books, scan them with local token counts, and return an immutable result for a job artifact. */
export function assertRoleplayWorldInfoCurrent(base, snapshot) {
    if (!snapshot?.account || !snapshot.source || !snapshot.character || !snapshot.names || !snapshot.bookHashes) {
        throw roleplayError('ROLEPLAY_INVALID', 'A bound World Info selection is required.', 400);
    }
    const captured = captureRoleplayWorldInfo(base, snapshot.account, snapshot.source, {
        avatar: snapshot.avatar, maxContext: snapshot.maxContext, tokenizer: snapshot.tokenizer,
        trigger: snapshot.global?.trigger,
        promptEffect: snapshot.global?.promptEffect ?? null,
        serverPrompt: snapshot.serverPrompt,
        agentIds: snapshot.agents?.forcedIds ?? [], agentContext: snapshot.agentContext ?? false,
        // Re-assert the captured page macro text that was accepted, never whatever
        // the current extension settings would resolve to now.
        bundledMacros: Object.hasOwn(snapshot, 'bundledMacros') ? snapshot.bundledMacros : null,
        // The accepted vocabulary already includes browser-local names, so replaying
        // it through the merge reproduces the same snapshot for old and new jobs.
        browserMacros: snapshot.browserMacros ?? null,
        nativeBindingVersion: Object.hasOwn(snapshot, 'nativeBindingVersion') ? snapshot.nativeBindingVersion : 0,
        mediaPolicyVersion: snapshot.mediaPolicyVersion ?? 0, mediaBinding: snapshot.mediaBinding ?? null,
        groupHears: snapshot.groupHears ?? null,
        groupTurn: snapshot.groupTurn ?? null,
        followHash: snapshot.chatFollowHash ?? null,
    });
    // Previously accepted jobs retain their original snapshot shape and write
    // policy; adding the boundary must not invalidate paid work after an update.
    if (!Object.hasOwn(snapshot, 'macroEnhanced')) delete captured.macroEnhanced;
    if (!Object.hasOwn(snapshot, 'groupMembers')) delete captured.groupMembers;
    if (!Object.hasOwn(snapshot, 'groupHistoryRestricted')) delete captured.groupHistoryRestricted;
    if (!Object.hasOwn(snapshot, 'chatFollowHash')) delete captured.chatFollowHash;
    if (!Object.hasOwn(snapshot, 'worldInfoPolicy')) delete captured.worldInfoPolicy;
    if (!Object.hasOwn(snapshot, 'macroPolicyVersion')) {
        delete captured.macroPolicyVersion;
        delete captured.browserMacros;
        delete captured.browserMacroSyntax;
    }
    // After a followed save (for example Dialogue Colors recolouring an earlier message) the chat-derived parts
    // differ only in display markup and later steps read the saved chat again, so the account inputs and the
    // chat's reply input still bind the reply.
    const followed = captured.source.revision !== snapshot.source.revision || captured.source.rawHash !== snapshot.source.rawHash;
    const bound = value => followed
        ? Object.fromEntries(ROLEPLAY_FOLLOWED_INPUT_KEYS.map(key => [key, value[key] ?? null]))
        : value;
    if (roleplayHash(bound(captured)) !== roleplayHash(bound(snapshot))) {
        // This snapshot binds the whole reply, including settings and Agents,
        // even when no lorebooks are selected. Name the input that changed.
        const changed = key => roleplayHash(captured[key] ?? null) !== roleplayHash(snapshot[key] ?? null);
        const message = ['names', 'settings', 'bookHashes', 'bookEvidence'].some(changed)
            ? 'The saved World Info selection no longer matches your account data.'
            : changed('agents') ? 'The accepted Agents or their model connections have changed.'
                : changed('settingsHash') ? 'The saved reply settings changed after the request was accepted.'
                    : 'The saved reply inputs no longer match your account data.';
        throw roleplayError('ROLEPLAY_SOURCE_CHANGED', message);
    }
}

/**
 * `natural` lets this scan introduce lore (a real reply), and `naturalChoose` asks the 'Let AI
 * choose' model for it. `keywordPolicy` and `retrievedKeys` come from Pawthfinder's selection
 * for the same reply (see scanWorldInfo).
 */
export async function prepareRoleplayWorldInfo(base, snapshot, { random = Math.random, onEntriesLoaded, onScan, macros, promptChat, chatLength, promptGlobal, promptInjections = [], vectorEntries = [], capturedNow = false, natural = false,
    naturalChoose = null, keywordPolicy = null, retrievedKeys = [] } = {}) {
    if (Object.hasOwn(snapshot ?? {}, 'worldInfoPolicy') && !isValidWorldInfoPolicy(snapshot.worldInfoPolicy)) {
        throw roleplayError('ROLEPLAY_INVALID', 'The saved lorebook policy is invalid.', 409);
    }
    // Snapshots accepted before card exclusions and natural activation keep their original scan.
    const policy = snapshot?.worldInfoPolicy ?? null;
    // A caller that captured this exact snapshot synchronously just before this
    // call does not need a second full capture at the start. The check after the
    // asynchronous scan still runs, so an edit during preparation is refused.
    if (!capturedNow) assertRoleplayWorldInfoCurrent(base, snapshot);
    let records;
    const selected = withRoleplayAccount(base, snapshot.account, lease => {
        records = followRoleplaySourceLocked(lease, snapshot.source, { followHash: snapshot.chatFollowHash }).saved.records;
        const character = readRoleplayEntityLocked(lease, 'character', snapshot.avatar);
        if (character.instanceId !== snapshot.character.instanceId || character.revision !== snapshot.character.revision
            || character.rawHash !== snapshot.character.rawHash) {
            throw roleplayError('ROLEPLAY_SOURCE_CHANGED', 'The World Info character changed after the request was accepted.');
        }
        if (character.changed) saveRoleplayAccount(lease);
        if (roleplaySettingsHash(readJsonShared(path.join(base.directories.root, 'settings.json'), {})) !== snapshot.settingsHash) {
            throw roleplayError('ROLEPLAY_SOURCE_CHANGED', 'The saved reply settings changed after the request was accepted.');
        }
        return boundBooks(base.directories, snapshot);
    });
    const lore = Object.fromEntries(['global', 'character', 'chat', 'persona'].map(type => [type + 'Lore',
        (snapshot.names[type] ?? []).flatMap(name => Object.entries(selected[name].data.entries).map(([key, entry]) => {
            const { uid = Number.isNaN(Number(key)) ? key : Number(key), ...rest } = entry;
            return { uid, world: name, ...rest };
        }))]));
    const entriesLoaded = { bookHashes: snapshot.bookHashes, entries: Object.fromEntries(
        ['global', 'character', 'chat', 'persona'].map(type => [type,
            lore[type + 'Lore'].map(entry => ({ world: entry.world, uid: entry.uid, rawHash: roleplayHash(entry) }))])) };
    const loadedHash = roleplayHash(lore);
    await onEntriesLoaded?.(lore);
    if (roleplayHash(lore) !== loadedHash) {
        throw roleplayError('ROLEPLAY_INVALID', 'A World Info script changed the saved book selection while it loaded.', 409);
    }
    const entries = prepareWorldInfoEntries(lore, Number(snapshot.settings.world_info_character_strategy ?? 1));
    const { count } = await getCounter(snapshot.tokenizer);
    const environment = createMacroEnvironment(macros ?? savedRoleplayMacroSnapshot(snapshot, records), {}, { readOnly: true });
    const substitute = value => environment.evaluate(value, { strictCapabilities: true });
    if (!Array.isArray(snapshot.regex)) throw roleplayError('ROLEPLAY_INVALID', 'Saved World Info text changes are invalid.', 409);
    for (const script of snapshot.regex) {
        if (!script || !Array.isArray(script.placement)) {
            throw roleplayError('ROLEPLAY_INVALID', 'Saved World Info text changes are invalid.', 409);
        }
        if (!script.placement.includes(AGENT_REGEX_PLACEMENT.WORLD_INFO) || script.disabled
            || script.markdownOnly || !script.promptOnly) continue;
        if (script.trimStrings !== undefined && !Array.isArray(script.trimStrings)) {
            throw roleplayError('ROLEPLAY_INVALID', 'Saved World Info text changes are invalid.', 409);
        }
        if (Number(script.substituteRegex) || [script.findRegex, script.replaceString, ...(script.trimStrings ?? [])]
            .some(value => typeof value !== 'string' || value.includes('{{') || /<(?:USER|BOT|CHAR|GROUP)>/i.test(value))) {
            throw roleplayError('ROLEPLAY_INVALID', 'This World Info text change needs macros that only work in the browser.', 409);
        }
    }
    const transform = (content, entry) => applyRegexScriptList(content, snapshot.regex, AGENT_REGEX_PLACEMENT.WORLD_INFO,
        { isPrompt: true, depth: entry.position === 4 ? entry.depth ?? 4 : undefined });
    const scanChat = (promptChat ?? snapshot.chat)?.slice?.(0, worldInfoScanWindow(entries, snapshot.settings));
    if (promptChat !== undefined && (!Array.isArray(promptChat) || promptChat.some(value => typeof value !== 'string')
        || Buffer.byteLength(JSON.stringify(scanChat)) > 2 * 1024 * 1024)) {
        throw roleplayError('ROLEPLAY_INVALID', 'The prepared World Info history is invalid.', 409);
    }
    if (!Array.isArray(promptInjections) || promptInjections.some(value => typeof value !== 'string')
        || Buffer.byteLength(JSON.stringify(promptInjections)) > 2 * 1024 * 1024) {
        throw roleplayError('ROLEPLAY_INVALID', 'The prepared World Info prompt contributions are invalid.', 409);
    }
    const global = promptGlobal ?? { ...snapshot.global, inject: snapshot.global.inject.map(substitute) };
    if (global.trigger !== snapshot.global.trigger || roleplayHash(global.characterTags) !== roleplayHash(snapshot.global.characterTags)
        || Object.keys(global).some(key => !Object.hasOwn(snapshot.global, key))
        || Object.keys(snapshot.global).some(key => !Object.hasOwn(global, key))
        || !Array.isArray(global.inject) || global.inject.some(value => typeof value !== 'string')
        || Object.entries(global).some(([key, value]) => !['inject', 'characterTags'].includes(key) && typeof value !== 'string')
        || Buffer.byteLength(JSON.stringify(global)) > 2 * 1024 * 1024) {
        throw roleplayError('ROLEPLAY_INVALID', 'The prepared World Info character context is invalid.', 409);
    }
    if (!Array.isArray(vectorEntries) || vectorEntries.length && !snapshot.vectors) throw roleplayError('ROLEPLAY_INVALID', 'Similarity search needs its saved context.', 409);
    const external = vectorEntries.map(item => {
        const book = selected[item.world];
        const entry = book && Object.entries(book.data.entries).find(([key, entry]) => String(entry.uid ?? key) === String(item.uid))?.[1];
        if (!entry || entry.disable || getStringHash(String(entry.content ?? '')) !== item.hash) throw roleplayError('ROLEPLAY_SOURCE_CHANGED', 'A lore entry picked by similarity search changed.', 409);
        return `${item.world}.${item.uid}`;
    });
    const result = await scanWorldInfo({ entries, chat: scanChat,
        chatLength: chatLength ?? promptChat?.length ?? snapshot.chatLength ?? snapshot.chat.length, metadata: snapshot.metadata,
        settings: snapshot.settings, global: { ...global, inject: [...global.inject, ...promptInjections], characterFile: snapshot.characterFile,
            ...(external.length ? { external } : {}) },
        maxContext: snapshot.maxContext, countTokens: count, substitute, random, onScan, transform,
        excludedEntries: policy?.excludedEntries ?? [], keywordPolicy, retrievedKeys,
        natural: policy ? { ...policy.natural, run: natural === true, ...(typeof naturalChoose === 'function' ? { choose: naturalChoose } : {}) } : null });
    const cardContext = createWorldInfoCardContext({ characterFile: snapshot.characterFile,
        tags: snapshot.global.characterTags, excludedEntries: policy?.excludedEntries ?? [] });
    const outputText = [result.worldInfoBefore, result.worldInfoAfter,
        ...result.EMEntries.map(entry => entry.content), ...result.WIDepthEntries.flatMap(entry => entry.entries),
        ...result.ANBeforeEntries, ...result.ANAfterEntries, ...Object.values(result.outletEntries).flat()].join('\n');
    if (await count(outputText) > snapshot.maxContext) {
        throw roleplayError('ROLEPLAY_INVALID', uiText('The World Info text is longer than the saved context limit.'), 409);
    }
    assertRoleplayWorldInfoCurrent(base, snapshot);
    const hookEvents = { ...result.hookEvents, entriesLoaded,
        actions: worldInfoActivationActions(snapshot.hookPolicy, result.activated) };
    return { ...result, hookEvents, bookHashes: snapshot.bookHashes, snapshotHash: roleplayHash(snapshot),
        ...(promptChat !== undefined ? { promptChatHash: roleplayHash(promptChat) } : {}),
        ...(promptGlobal !== undefined ? { promptGlobalHash: roleplayHash(promptGlobal) } : {}),
        ...(promptInjections.length ? { promptInjectionsHash: roleplayHash(promptInjections) } : {}),
        ...(snapshot.vectors ? { vectorEntriesHash: roleplayHash(vectorEntries) } : {}),
        boundLore: [...new Set([...snapshot.names.chat, ...snapshot.names.character, ...snapshot.names.global])]
            .flatMap(name => Object.entries(selected[name].data.entries)
                .filter(([key, entry]) => !getWorldInfoScanRejection({ ...entry, uid: entry.uid ?? key }, cardContext, name))
                .map(([, entry]) => ({
                    book: name,
                    title: String(entry.comment ?? '').trim() || String(Array.isArray(entry.key) && entry.key[0] || entry.uid),
                    content: String(entry.content ?? ''),
                    entry,
                }))),
        activeLore: result.activated.map(({ title, content }) => ({ title, content })),
        timedBaseline: roleplayHash(snapshot.metadata.timedWorldInfo ?? {}) };
}
