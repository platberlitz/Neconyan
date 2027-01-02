import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import sanitize from 'sanitize-filename';
import { JimpMime } from '../jimp.js';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { imageSize as sizeOf } from 'image-size';

import { getConfigValue, getImages, invalidateFirefoxCache, recoverFileWriteSync } from '../util.js';
import {
    getThumbnailResolution,
    getThumbnailMobileResolution,
    isAnimatedWebP,
    isAnimatedApng,
    thumbnailDimensions as dimensions,
    thumbnailMobileDimensions as mobileDimensions,
} from './image-metadata.js';
import { ResizeStrategy } from '@jimp/plugin-resize';
import { readBoundedJimp, safeCover } from '../jimp-safe.js';

export const publicRouter = express.Router();
export const apiRouter = express.Router();

export const SKIPPED_EXTENSIONS = new Set(['.apng', '.mp4', '.webm', '.avi', '.mkv', '.flv', '.gif']);
export const ALLOWED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.apng']);

const thumbnailRuntimeSettings = {
    enabled: !!getConfigValue('thumbnails.enabled', true, 'boolean'),
    quality: Math.min(100, Math.max(1, parseInt(getConfigValue('thumbnails.quality', 100, 'number')))),
    format: String(getConfigValue('thumbnails.format', 'png')).toLowerCase().trim() === 'png' ? 'png' : 'jpg',
};

const thumbnailMobileRuntimeSettings = {
    enabled: !!getConfigValue('thumbnails.mobile.enabled', true, 'boolean'),
    quality: Math.min(100, Math.max(1, parseInt(getConfigValue('thumbnails.mobile.quality', 82, 'number')))),
    format: String(getConfigValue('thumbnails.mobile.format', 'jpg')).toLowerCase().trim() === 'png' ? 'png' : 'jpg',
};

/**
 * @typedef {'bg' | 'avatar' | 'persona'} ThumbnailType
 */


/**
 * @typedef {'desktop' | 'mobile'} ThumbnailPreset
 */

/**
 * Gets a path to thumbnail folder based on the type.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {ThumbnailType} type Thumbnail type
 * @param {ThumbnailPreset} [preset='desktop'] Thumbnail preset
 * @returns {string} Path to the thumbnails folder
 */
export function getThumbnailFolder(directories, type, preset = 'desktop') {
    let thumbnailFolder;
    const isMobile = preset === 'mobile';

    switch (type) {
        case 'bg':
            thumbnailFolder = isMobile ? directories.thumbnailsBgMobile : directories.thumbnailsBg;
            break;
        case 'avatar':
            thumbnailFolder = isMobile ? directories.thumbnailsAvatarMobile : directories.thumbnailsAvatar;
            break;
        case 'persona':
            thumbnailFolder = isMobile ? directories.thumbnailsPersonaMobile : directories.thumbnailsPersona;
            break;
    }

    return thumbnailFolder;
}

/**
 * Gets a path to the original images folder based on the type.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {ThumbnailType} type Thumbnail type
 * @returns {string} Path to the original images folder
 */
function getOriginalFolder(directories, type) {
    let originalFolder;

    switch (type) {
        case 'bg':
            originalFolder = directories.backgrounds;
            break;
        case 'avatar':
            originalFolder = directories.characters;
            break;
        case 'persona':
            originalFolder = directories.avatars;
            break;
    }

    return originalFolder;
}

// Neconyan: path containment permits POSIX-valid names that sanitize-filename rejects.
function resolveDirectChildPath(folder, file) {
    if (typeof file !== 'string' || !file || file.includes('\0') || path.basename(file) !== file) {
        return null;
    }

    const root = path.resolve(folder);
    const filePath = path.resolve(root, file);
    return path.dirname(filePath) === root ? filePath : null;
}

/**
 * Resolves a requested file name to the name that actually exists in the original images folder.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {ThumbnailType} type Thumbnail type
 * @param {string} file Requested file name
 * @returns {string} File name to use for thumbnail lookups
 */
// Neconyan: diverges from upstream. Clients can send a `file` that was percent-encoded twice
// ("Mara%2520Rodriguez.png"); Express decodes it once, leaving a literal "%20" that never matches
// the file on disk. The name as sent always wins, so real '%' characters keep working.
function resolveOriginalFileName(directories, type, file) {
    if (!file.includes('%')) {
        return file;
    }

    const originalFolder = getOriginalFolder(directories, type);
    if (originalFolder === undefined || fs.existsSync(path.join(originalFolder, file))) {
        return file;
    }

    let decodedFile;
    try {
        decodedFile = decodeURIComponent(file);
    } catch {
        // A '%' that is not a valid escape sequence is a legal file name character.
        return file;
    }

    // Re-run the sanitizer so a decoded name can never escape the folder.
    if (!decodedFile || decodedFile === file || decodedFile !== sanitize(decodedFile)) {
        return file;
    }

    return fs.existsSync(path.join(originalFolder, decodedFile)) ? decodedFile : file;
}

/**
 * Removes the generated thumbnail from the disk.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {ThumbnailType} type Type of the thumbnail
 * @param {string} file Name of the file
 */
export function invalidateThumbnail(directories, type, file) {
    for (const preset of ['desktop', 'mobile']) {
        const folder = getThumbnailFolder(directories, type, preset);
        if (folder === undefined) throw new Error('Invalid thumbnail type');

        const pathToThumbnail = resolveDirectChildPath(folder, file);
        if (!pathToThumbnail) continue;
        if (fs.existsSync(pathToThumbnail)) {
            fs.unlinkSync(pathToThumbnail);
        }
    }
}

export function setThumbnailRuntimeSettings(settings = {}) {
    thumbnailRuntimeSettings.enabled = Boolean(settings.enabled);
    thumbnailRuntimeSettings.quality = Math.min(100, Math.max(1, parseInt(settings.quality, 10) || 100));
    thumbnailRuntimeSettings.format = String(settings.format ?? 'png').toLowerCase().trim() === 'png' ? 'png' : 'jpg';
}

export function getThumbnailRuntimeSettings() {
    return { ...thumbnailRuntimeSettings };
}

export function setThumbnailMobileRuntimeSettings(settings = {}) {
    thumbnailMobileRuntimeSettings.enabled = Boolean(settings.enabled);
    thumbnailMobileRuntimeSettings.quality = Math.min(100, Math.max(1, parseInt(settings.quality, 10) || 82));
    thumbnailMobileRuntimeSettings.format = String(settings.format ?? 'jpg').toLowerCase().trim() === 'png' ? 'png' : 'jpg';
}

export function getThumbnailMobileRuntimeSettings() {
    return { ...thumbnailMobileRuntimeSettings };
}

const describeFile = stat => stat ? [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs] : null;

/**
 * Labels the thumbnails stored for a picture now. It describes the stored files themselves and not the settings they
 * would be made with, because changed settings leave existing thumbnails alone and a cleared one is made anew from the
 * same picture. The picture itself is part of it, so that a replaced one has a new address before its thumbnail exists.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {ThumbnailType} type Type of the thumbnail
 * @param {string} file File name
 * @param {fs.Stats} [stat] Current stat of the original file, if the caller already has it
 * @returns {string|null} Label to send as `v` in the address, or null without an original
 */
export function thumbnailVersion(directories, type, file, stat = fs.statSync(path.join(getOriginalFolder(directories, type), file), { throwIfNoEntry: false })) {
    if (!stat) return null;
    const stored = preset => {
        const folder = getThumbnailFolder(directories, type, preset);
        return folder ? describeFile(fs.statSync(path.join(folder, file), { throwIfNoEntry: false })) : null;
    };
    return createHash('sha256').update(JSON.stringify([
        directories.root, type, file, describeFile(stat), stored('desktop'), stored('mobile'),
        // Without mobile thumbnails, their addresses are answered with the desktop ones.
        thumbnailMobileRuntimeSettings.enabled,
    ])).digest('base64url').slice(0, 16);
}

/**
 * Labels several pictures of one kind. Files that cannot be read are left out.
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {ThumbnailType} type Type of the thumbnails
 * @param {string[]} files File names
 * @returns {Record<string, string>} Labels by file name
 */
export function thumbnailVersions(directories, type, files) {
    const versions = Object.create(null);
    for (const file of files) {
        const version = thumbnailVersion(directories, type, file);
        if (version) versions[file] = version;
    }
    return versions;
}

/**
 * Generates or retrieves a thumbnail for a given file.
 * @param {import('../users.js').UserDirectoryList} directories - User's directory configuration.
 * @param {ThumbnailType} type - Type of thumbnail ('bg', 'avatar', 'persona').
 * @param {string} file - The filename of the image.
 * @param {boolean} [forceGenerate=false] - Whether to force generation even if a thumbnail exists.
 * @param {boolean|null} [isKnownAnimated=null] - If true, skips generation. If false, assumes static. If null, checks.
 * @param {ThumbnailPreset} [preset='desktop'] - Thumbnail preset to generate.
 * @returns {Promise<{path: string|null, aspectRatio: number|null, resolution: number|null}>} Path to thumbnail, its aspect ratio, and resolution.
 */
export async function generateThumbnail(directories, type, file, forceGenerate = false, isKnownAnimated = null, preset = 'desktop', { includeCachedAspectRatio = true } = {}) {
    // If the caller has already determined the file is animated, skip processing.
    if (isKnownAnimated) {
        return { path: null, aspectRatio: null, resolution: null };
    }

    const isMobile = preset === 'mobile';
    const thumbnailFolder = getThumbnailFolder(directories, type, preset);
    const originalFolder = getOriginalFolder(directories, type);
    if (thumbnailFolder === undefined || originalFolder === undefined) throw new Error('Invalid thumbnail type');
    if (!resolveDirectChildPath(originalFolder, file) || !resolveDirectChildPath(thumbnailFolder, file)) {
        return { path: null, aspectRatio: null, resolution: null };
    }
    // Neconyan: tolerate a double percent-encoded name (see resolveOriginalFileName).
    file = resolveOriginalFileName(directories, type, file);
    const pathToCachedFile = resolveDirectChildPath(thumbnailFolder, file);
    const pathToOriginalFile = resolveDirectChildPath(originalFolder, file);
    if (!pathToCachedFile || !pathToOriginalFile) {
        return { path: null, aspectRatio: null, resolution: null };
    }

    try {
        if (type === 'avatar' && path.extname(pathToOriginalFile).toLowerCase() === '.png') {
            recoverFileWriteSync(pathToOriginalFile);
        }

        // Check if thumbnail already exists and return it if not forcing regeneration
        if (!forceGenerate && fs.existsSync(pathToCachedFile)) {
            try {
                // Check if original image was updated after thumbnail creation
                const originalFileExists = fs.existsSync(pathToOriginalFile);
                if (originalFileExists) {
                    const originalStat = fs.statSync(pathToOriginalFile);
                    const cachedStat = fs.statSync(pathToCachedFile);

                    // A restored or renamed file keeps an old modified time; its change time still moves.
                    if (Math.max(originalStat.mtimeMs, originalStat.ctimeMs) > cachedStat.ctimeMs) {
                        // Original file changed, regenerate thumbnail
                        forceGenerate = true;
                    }
                }

                if (!forceGenerate) {
                    // The public route only sends the bytes, so it can skip reading
                    // the cached file once more just to measure it.
                    let ratio = null;
                    if (includeCachedAspectRatio) {
                        const buffer = fs.readFileSync(pathToCachedFile);
                        const fileDimensions = sizeOf(buffer);
                        ratio = (fileDimensions.height > 0) ? (fileDimensions.width / fileDimensions.height) : 1.0;
                    }
                    // When a thumbnail exists, return the current resolution from config so the JSON can be updated.
                    const resolution = isMobile ? getThumbnailMobileResolution(type) : getThumbnailResolution(type);
                    return { path: pathToCachedFile, aspectRatio: ratio, resolution };
                }
            } catch (e) {
                forceGenerate = true;
            }
        }
        if (!fs.existsSync(pathToOriginalFile)) {
            console.error(`[generateThumbnail] Cannot generate thumbnail, original file not found: ${pathToOriginalFile}`);
            return { path: null, aspectRatio: null, resolution: null };
        }

        const fileExtension = path.extname(file).toLowerCase();

        // For WebP files, we must check if they are animated, as Jimp cannot process them.
        // If isKnownAnimated is false, we assume the caller knows it is static and skip this check.
        if (fileExtension === '.webp' && isKnownAnimated !== false) {
            const buffer = fs.readFileSync(pathToOriginalFile);
            const isAnimated = isAnimatedWebP(buffer);
            if (isAnimated) {
                // The client is expected to handle it.
                return { path: null, aspectRatio: null, resolution: null };
            }
        }

        // For PNG files, check if they are actually APNGs.
        if (fileExtension === '.png' && isKnownAnimated !== false) {
            const buffer = fs.readFileSync(pathToOriginalFile);
            const isAnimated = isAnimatedApng(buffer);
            if (isAnimated) {
                // The client is expected to handle it.
                return { path: null, aspectRatio: null, resolution: null };
            }
        }

        if (SKIPPED_EXTENSIONS.has(fileExtension)) {
            return { path: null, aspectRatio: null, resolution: null };
        }

        // Process the image to generate thumbnail
        const result = await processSingleImage(file, originalFolder, thumbnailFolder, type, preset);
        if (result.success) {
            return { path: pathToCachedFile, aspectRatio: result.aspectRatio ?? null, resolution: result.resolution ?? null };
        } else {
            console.error(`[generateThumbnail] Failed to process image ${file}:`, result.error);
            return { path: null, aspectRatio: null, resolution: null };
        }
    } catch (error) {
        console.error(`[generateThumbnail] Unexpected error processing ${file}:`, error);
        return { path: null, aspectRatio: null, resolution: null };
    }
}

/**
 * Processes a single image to generate its thumbnail.
 * @param {string} file - The filename of the image.
 * @param {string} originalFolder - Path to the original image folder.
 * @param {string} thumbnailFolder - Path to the thumbnail output folder.
 * @param {ThumbnailType} type - The type of thumbnail to generate.
 * @param {ThumbnailPreset} [preset='desktop'] - Thumbnail preset to generate.
 * @returns {Promise<{success: boolean, filename?: string, error?: string, aspectRatio?: number, resolution?: number}>} Result of the processing.
 */
async function processSingleImage(file, originalFolder, thumbnailFolder, type, preset = 'desktop') {
    for (let attempt = 0; attempt < 3; attempt++) {
        const result = await processImageOnce(file, originalFolder, thumbnailFolder, type, preset);
        if (!result.replaced) return result;
    }
    return { success: false, filename: file, error: 'The picture kept changing while its thumbnail was being made' };
}

async function processImageOnce(file, originalFolder, thumbnailFolder, type, preset) {
    const pathToOriginalFile = path.join(originalFolder, file);
    const pathToCachedFile = path.join(thumbnailFolder, file);

    try {
        const isMobile = preset === 'mobile';
        const originalStat = fs.statSync(pathToOriginalFile);
        const fileBuffer = fs.readFileSync(pathToOriginalFile);
        const image = await readBoundedJimp(fileBuffer);

        // Calculate aspect ratio from original image dimensions
        const originalWidth = image.bitmap.width;
        const originalHeight = image.bitmap.height;
        const aspectRatio = (originalHeight > 0) ? (originalWidth / originalHeight) : 1.0;

        const thumbnailResolution = isMobile ? getThumbnailMobileResolution(type) : getThumbnailResolution(type);
        const dimensionSource = isMobile ? mobileDimensions : dimensions;
        const settings = isMobile ? thumbnailMobileRuntimeSettings : thumbnailRuntimeSettings;

        if (type === 'bg') {
            const [configWidth, configHeight] = dimensionSource[type];
            const targetPixelArea = configWidth * configHeight;
            // A small picture gains no detail by being enlarged; it only makes a
            // larger file and a slower resize.
            const scale = Math.min(1, Math.sqrt(targetPixelArea / (originalWidth * originalHeight)));
            const thumbWidth = Math.max(1, Math.round(originalWidth * scale));
            const thumbHeight = Math.max(1, Math.round(originalHeight * scale));

            image.resize({ w: thumbWidth, h: thumbHeight, mode: ResizeStrategy.BILINEAR });
        } else if (type === 'avatar' || type === 'persona') {
            // Crop and resize to fixed dimensions, without enlarging the source.
            const [configWidth, configHeight] = dimensionSource[type];
            const scale = Math.min(1, originalWidth / configWidth, originalHeight / configHeight);
            safeCover(image, {
                w: Math.max(1, Math.round(configWidth * scale)),
                h: Math.max(1, Math.round(configHeight * scale)),
                mode: ResizeStrategy.BILINEAR,
            });
        }

        const buffer = settings.format === 'png'
            ? await image.getBuffer(JimpMime.png)
            : await image.getBuffer(JimpMime.jpeg, { quality: settings.quality, jpegColorSpace: 'ycbcr' });

        // Saved now, a thumbnail of the previous picture would look newer than the picture that replaced it.
        const currentStat = fs.statSync(pathToOriginalFile);
        if (['ino', 'size', 'mtimeMs', 'ctimeMs'].some(key => currentStat[key] !== originalStat[key])) {
            return { success: false, replaced: true };
        }

        writeFileAtomicSync(pathToCachedFile, buffer);

        return { success: true, aspectRatio, resolution: thumbnailResolution };
    } catch (error) {
        console.warn(`[Thumbnails] Failed to process image ${file}:`, error);
        return { success: false, filename: file, error: error.message };
    }
}

/**
 * Current labels for every avatar, persona and background picture, for a page that was left open while another browser replaced one.
 */
apiRouter.post('/versions', function (request, response) {
    const { directories } = request.user;
    return response.send({
        avatar: thumbnailVersions(directories, 'avatar', fs.readdirSync(directories.characters).filter(file => file.endsWith('.png'))),
        persona: thumbnailVersions(directories, 'persona', getImages(directories.avatars)),
        bg: thumbnailVersions(directories, 'bg', getImages(directories.backgrounds)),
    });
});

/**
 * Public endpoint for serving thumbnails.
 * @param {express.Request} request - The Express request object.
 * @param {express.Response} response - The Express response object.
 */
publicRouter.get('/', async function (request, response) {
    try {
        const { file: rawFile, type, animated, preset: rawPreset, v: requestedVersion } = request.query;
        if (typeof rawFile !== 'string' || typeof type !== 'string') return response.sendStatus(400);
        if (!(type === 'bg' || type === 'avatar' || type === 'persona')) {
            return response.sendStatus(400);
        }

        const originalFolder = getOriginalFolder(request.user.directories, type);
        if (!resolveDirectChildPath(originalFolder, rawFile)) return response.sendStatus(403);

        // Neconyan: tolerate a double percent-encoded `file` param (see resolveOriginalFileName).
        const file = resolveOriginalFileName(request.user.directories, type, rawFile);
        const pathToOriginalFile = resolveDirectChildPath(originalFolder, file);
        if (!pathToOriginalFile) return response.sendStatus(403);

        const requestedPreset = rawPreset === 'mobile' ? 'mobile' : 'desktop';

        const serveOriginal = () => {
            if (!fs.existsSync(pathToOriginalFile)) return response.sendStatus(404);
            invalidateFirefoxCache(pathToOriginalFile, request, response);
            response.set('X-Content-Type-Options', 'nosniff');
            response.set('Content-Security-Policy', 'default-src \'none\'; media-src \'self\'; img-src \'self\'; style-src \'unsafe-inline\'; sandbox');
            return response.sendFile(pathToOriginalFile);
        };

        if (!thumbnailRuntimeSettings.enabled) {
            return serveOriginal();
        }

        const animatedEnabled = animated === 'true';
        const fileExtension = path.extname(file).toLowerCase();
        const isAnimatedFormat = SKIPPED_EXTENSIONS.has(fileExtension);

        // Serve original for animated formats or GIFs
        if (animatedEnabled && isAnimatedFormat) {
            return serveOriginal();
        }

        if (fileExtension === '.gif') {
            return serveOriginal();
        }

        // If the mobile preset is disabled, fall back to the desktop thumbnail.
        const effectivePreset = (requestedPreset === 'mobile' && thumbnailMobileRuntimeSettings.enabled) ? 'mobile' : 'desktop';
        const thumbnailFolder = getThumbnailFolder(request.user.directories, type, effectivePreset);
        const pathToCachedFile = resolveDirectChildPath(thumbnailFolder, file);
        if (!pathToCachedFile) return response.sendStatus(403);

        const currentVersion = () => thumbnailVersion(request.user.directories, type, file);
        const versionBefore = requestedVersion ? currentVersion() : null;

        // Check freshness even when a cached desktop or mobile thumbnail exists.
        const thumbResult = await generateThumbnail(request.user.directories, type, file, false, null, effectivePreset, {
            includeCachedAspectRatio: false,
        });
        // If generation failed (path is null), serve the original file
        if (!thumbResult.path) {
            return serveOriginal();
        }

        if (fs.existsSync(pathToCachedFile)) {
            const bytes = await fs.promises.readFile(pathToCachedFile);
            response.type(bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'jpg'
                : bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png' : path.extname(file));
            if (versionBefore && requestedVersion === versionBefore && versionBefore === currentVersion()) {
                // The stored file was the same before and after it was read, and a new one gets a new address.
                // A thumbnail made by this very request is not labelled yet, so it is asked for once more.
                response.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
            } else {
                response.setHeader('Cache-Control', 'public, max-age=0');
                invalidateFirefoxCache(pathToCachedFile, request, response);
            }
            // Buffer responses use a content ETag, including same-size writes in one millisecond.
            return response.send(bytes);
        }

        // Send a 404 so the frontend can display a placeholder
        return response.sendStatus(404);
    } catch (error) {
        console.error('Failed getting thumbnail', error);
        return response.sendStatus(500);
    }
});

/**
 * Normalises a display name for loose avatar matching: drops bracketed notes such as
 * "(Female)", separators and trailing copy numbers ("Akito1").
 * @param {string} value
 * @returns {string}
 */
function normalisePortraitName(value) {
    return String(value || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, ' ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .replace(/\s\d+$|(?<=\p{L})\d+$/u, '')
        .trim()
        .replace(/\s+/g, ' ');
}

/**
 * Finds the character avatar that best matches a name written in a message.
 * Order: the open or bound character when the written name is part of its Display name
 * or its {{char}} name, an exact file name, a loose name match, then a unique whole-word match.
 * @param {string[]} files Avatar file names in the characters folder
 * @param {string} name Name written in the message
 * @param {string} [currentChar] Display name of the character the portrait is bound to
 * @param {string} [currentAvatar] Avatar file of that character
 * @param {string} [currentNickname] Optional {{char}} name of that character
 * @param {boolean} [castMember] The name is a cast member of the open card, bound to its own
 *   solo card: only that avatar answers, so a missing solo card shows no portrait rather than a
 *   loose match such as the open card's own file
 * @returns {string|null}
 */
export function findPortraitFile(files, name, currentChar = '', currentAvatar = '', currentNickname = '', castMember = false) {
    const images = files.filter(file => ALLOWED_IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase()));
    if (castMember) {
        return String(name || '').trim() && currentAvatar && images.includes(currentAvatar) ? currentAvatar : null;
    }
    const stem = file => file.slice(0, -path.extname(file).length);
    const rawName = String(name || '').trim().toLowerCase();
    const looseName = normalisePortraitName(name);
    if (!rawName || !looseName) return null;

    const hasWords = (haystack, needle) => ` ${haystack} `.includes(` ${needle} `);
    // The Display name comes first so an existing match is never decided by the {{char}} name.
    const boundNames = [currentChar, currentNickname]
        .filter((value, index, all) => all.indexOf(value) === index)
        .map(value => ({ raw: String(value || '').trim().toLowerCase(), loose: normalisePortraitName(value) }))
        .filter(candidate => candidate.raw && candidate.loose && hasWords(candidate.loose, looseName));
    if (boundNames.length) {
        if (images.includes(currentAvatar)) return currentAvatar;
        for (const candidate of boundNames) {
            const charFile = images.find(file => stem(file).toLowerCase() === candidate.raw);
            if (charFile) return charFile;
        }
    }

    const exact = images.find(file => stem(file).toLowerCase() === rawName);
    if (exact) return exact;

    const loose = images.filter(file => normalisePortraitName(stem(file)) === looseName);
    if (loose.length) {
        return loose.sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
    }

    const words = images.filter(file => hasWords(normalisePortraitName(stem(file)), looseName));
    return words.length === 1 ? words[0] : null;
}

/**
 * Redirects to the thumbnail of the character whose name best matches `name`.
 * Lets tracker cards and other regex output show a portrait from a name alone.
 */
publicRouter.get('/portrait', async function (request, response) {
    try {
        const { name, char, nickname, avatar, preset, cast } = request.query;
        if (typeof name !== 'string' || !name.trim() || name.length > 200) return response.sendStatus(400);
        const files = await fs.promises.readdir(request.user.directories.characters);
        const hint = value => typeof value === 'string' ? value : '';
        const file = findPortraitFile(files, name, hint(char), hint(avatar), hint(nickname), cast === '1');
        if (!file) return response.sendStatus(404);
        const query = new URLSearchParams({ type: 'avatar', file });
        if (preset === 'mobile') query.set('preset', 'mobile');
        response.setHeader('Cache-Control', 'private, max-age=60');
        return response.redirect(302, `${request.baseUrl}?${query}`);
    } catch (error) {
        console.error('Failed resolving portrait', error);
        return response.sendStatus(500);
    }
});

export const router = express.Router();
router.use(publicRouter);
router.use(apiRouter);
