import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Turns a browser recording into a GIF for people to look at. The Ubuntu 24.04
 * browser image has no ffmpeg, so there the recording itself is kept instead.
 * @param {string} webmPath Finished recording.
 * @param {string} gifPath Where the GIF goes; its folder is created.
 * @param {string} filter ffmpeg video filter.
 * @returns {string} The file that was written.
 */
export function saveMotionGif(webmPath, gifPath, filter) {
    fs.mkdirSync(path.dirname(gifPath), { recursive: true });
    try {
        execFileSync('ffmpeg', ['-y', '-i', webmPath, '-vf', filter, gifPath], { stdio: 'ignore' });
        return gifPath;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const kept = gifPath.replace(/\.gif$/, '.webm');
        fs.copyFileSync(webmPath, kept);
        return kept;
    }
}
