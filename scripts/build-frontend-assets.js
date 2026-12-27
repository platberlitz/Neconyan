#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { minify } from 'terser';
import webpack from 'webpack';
import getPublicLibConfig from '../webpack.config.js';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const publicRoot = path.join(repoRoot, 'public');
const distRoot = path.join(repoRoot, 'dist', 'frontend');
const manifestFile = 'asset-manifest.json';
// Source maps stay on the server: Scratchpad uses them to turn a minified stack
// position back into a source line. The static asset routes never serve them.
const sourceMapDirectory = '.sourcemaps';

const hashedExtensions = new Set([
    '.css',
    '.js',
    '.mjs',
    '.woff2',
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.gif',
    '.svg',
    '.ico',
    '.mp3',
    '.wav',
    '.wasm',
]);

const copyExtensions = new Set([
    '.html',
    '.json',
    '.txt',
    '.map',
    '.woff',
    '.ttf',
]);

const ignoreSegments = new Set([
    '.git',
    '.github',
    '.playwright-cli',
    'output',
    'node_modules',
]);

function toPosix(value) {
    return value.split(path.sep).join('/');
}

function shouldIgnore(relativePath) {
    return relativePath.split(path.sep).some(segment => ignoreSegments.has(segment));
}

function getHash(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 12);
}

function getOutputName(relativePath, hash) {
    const parsed = path.parse(relativePath);
    return path.join(parsed.dir, `${parsed.name}-${hash}${parsed.ext}`);
}

function minifyCssSegment(segment) {
    return segment
        .replace(/\s+/g, ' ')
        // Keep calc() spacing and descendant whitespace before pseudo-classes.
        .replace(/\s*([{};,>~])\s*/g, '$1')
        .replace(/;}/g, '}');
}

function minifyCss(source) {
    const parts = [];
    let codeStart = 0;
    let codeChunk = '';
    const length = source.length;
    let index = 0;

    const flushCode = () => {
        if (index > codeStart) {
            codeChunk += source.slice(codeStart, index);
        }
        if (codeChunk) {
            parts.push(minifyCssSegment(codeChunk));
            codeChunk = '';
        }
    };

    while (index < length) {
        const ch = source[index];

        // Skip CSS backslash escapes outside strings/URLs so \' \" \/* cannot flip quote/comment state.
        if (ch === '\\' && index + 1 < length && source[index + 1] !== '\n' && source[index + 1] !== '\r' && source[index + 1] !== '\f') {
            index += 2;
            continue;
        }

        // Strip CSS comments outside strings and unquoted url(...) tokens.
        if (ch === '/' && source[index + 1] === '*') {
            if (index > codeStart) {
                codeChunk += source.slice(codeStart, index);
            }
            const end = source.indexOf('*/', index + 2);
            index = end === -1 ? length : end + 2;
            codeStart = index;
            continue;
        }

        // Preserve single- and double-quoted string literals verbatim (including escapes).
        if (ch === '"' || ch === '\'') {
            flushCode();
            let end = index + 1;
            while (end < length) {
                if (source[end] === '\\') {
                    end = source[end + 1] === '\r' && source[end + 2] === '\n'
                        ? end + 3
                        : Math.min(end + 2, length);
                    continue;
                }
                if (source[end] === ch) {
                    end++;
                    break;
                }
                end++;
            }
            parts.push(source.slice(index, end));
            index = end;
            codeStart = index;
            continue;
        }

        // Preserve unquoted url(...) tokens verbatim so data: URIs keep punctuation and /* sequences.
        if (
            (ch === 'u' || ch === 'U')
            && (index === 0 || !/[a-zA-Z0-9_-]/.test(source[index - 1]))
            && /^url\(/i.test(source.slice(index, index + 4))
        ) {
            let valueStart = index + 4;
            while (valueStart < length && /\s/.test(source[valueStart])) {
                valueStart++;
            }
            if (
                valueStart < length
                && source[valueStart] !== '"'
                && source[valueStart] !== '\''
                && !(source[valueStart] === '/' && source[valueStart + 1] === '*')
            ) {
                flushCode();
                let end = valueStart;
                while (end < length) {
                    if (source[end] === '\\') {
                        end = Math.min(end + 2, length);
                        continue;
                    }
                    if (source[end] === ')') {
                        end++;
                        break;
                    }
                    end++;
                }
                parts.push(source.slice(index, end));
                index = end;
                codeStart = index;
                continue;
            }
        }

        index++;
    }

    flushCode();
    return parts.join('').trim();
}

async function runWebpackCompiler(config) {
    const compiler = webpack(config);

    return new Promise((resolve, reject) => {
        compiler.run((error, stats) => {
            const output = stats?.toString(config.stats);
            if (output) {
                console.log(output);
            }

            compiler.close((closeError) => {
                const compileError = error ?? closeError;
                if (compileError) {
                    reject(compileError);
                    return;
                }

                if (stats?.hasErrors()) {
                    reject(new Error('Webpack failed to compile frontend libraries.'));
                    return;
                }

                resolve();
            });
        });
    });
}

async function buildPublicLibBundle(bundle = 'lib') {
    const temporaryOutputPath = await fs.mkdtemp(path.join(os.tmpdir(), 'neconyan-public-lib-'));
    const config = getPublicLibConfig({
        forceDist: true,
        bundle,
        outputPath: temporaryOutputPath,
    });

    try {
        await runWebpackCompiler(config);
        return await fs.readFile(path.join(temporaryOutputPath, `${bundle}.js`));
    } finally {
        await fs.rm(temporaryOutputPath, { recursive: true, force: true });
    }
}

async function writeFile(inputPath, outputRelativePath, buffer = null) {
    const outputPath = path.join(distRoot, outputRelativePath);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });

    if (buffer) {
        await fs.writeFile(outputPath, buffer);
    } else {
        await fs.copyFile(inputPath, outputPath);
    }
}

const moduleAssets = new Set(['script.js', 'lib.js', 'notes-editor.js']);

function shouldMinifyAsModule(relativePath, ext) {
    // Most files under scripts/ are modules, but the early boot scripts
    // (crash-diagnostics.js and neconyan-boot-guard.js) are classic scripts.
    // Minifying those as modules would mangle or drop their top-level globals,
    // so module-only syntax is detected by the parse fallback instead.
    return ext === '.mjs' || moduleAssets.has(toPosix(relativePath));
}

/**
 * The app loads its modules from their plain paths, so those paths get the small
 * copy too. Bundled libraries (a lib/ folder or a .min.js file) are already built
 * for release and stay as their authors shipped them.
 */
function servesMinifiedCopy(relativePath) {
    const source = toPosix(relativePath);
    return /\.m?js$/i.test(source) && !/(?:^|\/)lib\//i.test(source) && !/\.min\.m?js$/i.test(source);
}

function getMinifyOptions(module, sourceMap = null) {
    return {
        module,
        // Crash reports show function and error class names.
        keep_fnames: true,
        keep_classnames: true,
        compress: {
            passes: 1,
        },
        mangle: true,
        format: {
            // Licence notices only.
            comments: 'some',
        },
        ...(sourceMap ? { sourceMap } : {}),
    };
}

/**
 * Minifies one asset. With `sourceMap: true`, JavaScript also returns a source
 * map whose only source is the file's path under public/, written without a
 * sourceMappingURL comment so browsers never ask for it.
 */
async function optimizeAssetWithMap(inputPath, relativePath, ext, warnings, sourceBuffer = null, { sourceMap = false } = {}) {
    const buffer = sourceBuffer ?? await fs.readFile(inputPath);

    if (ext === '.js' || ext === '.mjs') {
        const source = buffer.toString('utf8');
        const module = shouldMinifyAsModule(relativePath, ext);
        const sourceName = `public/${toPosix(relativePath)}`;
        const input = sourceMap ? { [sourceName]: source } : source;
        const mapOptions = sourceMap ? { filename: path.basename(relativePath), url: false, includeSources: false } : null;
        let result;
        try {
            result = await minify(input, getMinifyOptions(module, mapOptions));
        } catch (error) {
            if (module) {
                warnings.push(`Skipped JS minification for ${toPosix(relativePath)}: ${error.message}`);
            } else {
                // Terser parses import/export without module mode, but top-level
                // await only parses as a module. Retry so such files are still
                // minified without classifying every scripts/ file as a module.
                try {
                    result = await minify(input, getMinifyOptions(true, mapOptions));
                } catch (moduleError) {
                    warnings.push(`Skipped JS minification for ${toPosix(relativePath)}: ${moduleError.message}`);
                }
            }
        }

        if (result?.code) {
            const map = sourceMap && result.map ? (typeof result.map === 'string' ? JSON.parse(result.map) : result.map) : null;
            return { buffer: Buffer.from(result.code, 'utf8'), map };
        }
    }

    if (ext === '.css') {
        return { buffer: Buffer.from(minifyCss(buffer.toString('utf8')), 'utf8'), map: null };
    }

    return { buffer, map: null };
}

async function optimizeAsset(inputPath, relativePath, ext, warnings, sourceBuffer = null) {
    return (await optimizeAssetWithMap(inputPath, relativePath, ext, warnings, sourceBuffer)).buffer;
}

async function walk(directory, files = []) {
    const entries = await fs.readdir(directory, { withFileTypes: true });

    for (const entry of entries) {
        const fullPath = path.join(directory, entry.name);
        const relativePath = path.relative(publicRoot, fullPath);

        if (shouldIgnore(relativePath)) {
            continue;
        }

        if (entry.isDirectory()) {
            await walk(fullPath, files);
        } else if (entry.isFile()) {
            files.push(fullPath);
        }
    }

    return files;
}

async function build() {
    await fs.rm(distRoot, { recursive: true, force: true });
    await fs.mkdir(distRoot, { recursive: true });

    const files = await walk(publicRoot);
    const assetSourceBuffers = new Map([
        ['lib.js', await buildPublicLibBundle()],
        ['notes-editor.js', await buildPublicLibBundle('notes-editor')],
    ]);
    const assets = {};
    const skipped = [];
    const warnings = [];

    for (const inputPath of files) {
        const relativePath = path.relative(publicRoot, inputPath);
        const ext = path.extname(relativePath).toLowerCase();
        const source = toPosix(relativePath);

        if (hashedExtensions.has(ext)) {
            const sourceBuffer = assetSourceBuffers.get(source) ?? null;
            // The webpack bundles have no single source file under public/, so they get no map.
            const { buffer, map } = await optimizeAssetWithMap(inputPath, relativePath, ext, warnings, sourceBuffer, { sourceMap: !sourceBuffer });
            const hash = getHash(buffer);
            const output = getOutputName(relativePath, hash);
            await writeFile(inputPath, relativePath, sourceBuffer || servesMinifiedCopy(relativePath) ? buffer : null);
            await fs.mkdir(path.dirname(path.join(distRoot, output)), { recursive: true });
            await fs.writeFile(path.join(distRoot, output), buffer);
            const mapOutput = map ? `${sourceMapDirectory}/${toPosix(output)}.map` : '';
            if (map) {
                map.file = path.basename(output);
                await fs.mkdir(path.dirname(path.join(distRoot, mapOutput)), { recursive: true });
                await fs.writeFile(path.join(distRoot, mapOutput), JSON.stringify(map));
            }
            assets[source] = {
                hash,
                output: toPosix(output),
                bytes: buffer.length,
                ...(mapOutput ? { map: mapOutput } : {}),
            };
            continue;
        }

        if (copyExtensions.has(ext)) {
            await writeFile(inputPath, relativePath);
            assets[source] = {
                output: source,
                bytes: (await fs.stat(inputPath)).size,
            };
            continue;
        }

        skipped.push(source);
    }

    const manifest = {
        version: 1,
        generatedAt: new Date().toISOString(),
        publicRoot: 'public',
        assets,
        skipped,
        warnings,
    };

    await fs.writeFile(path.join(distRoot, manifestFile), `${JSON.stringify(manifest, null, 2)}\n`);

    const hashedCount = Object.values(assets).filter(asset => asset.hash).length;
    console.log(`Built ${Object.keys(assets).length} frontend assets (${hashedCount} hashed) in ${path.relative(repoRoot, distRoot)}`);
    warnings.forEach(warning => console.warn(warning));
}

export { minifyCss, optimizeAsset, optimizeAssetWithMap, servesMinifiedCopy };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    build().catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
}
