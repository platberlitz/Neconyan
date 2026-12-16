const BLOCK_HTML_TAGS = [
    'pre', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote',
    'table', 'dl', 'ol', 'ul', 'script', 'noscript', 'form', 'fieldset',
    'iframe', 'math', 'style', 'section', 'header', 'footer', 'nav',
    'article', 'aside', 'address', 'audio', 'canvas', 'figure', 'hgroup',
    'output', 'video', 'p',
];
const BLOCK_HTML_TAG_PATTERNS = BLOCK_HTML_TAGS.map(tag => ({
    openRegex: new RegExp(`^ {0,3}(<${tag}\\b[^>]*>)`, 'im'),
    patLeft: `<${tag}\\b[^>]*>`,
    patRight: `</${tag}>`,
}));
const BLOCK_HTML_ANY_OPEN_TAG_REGEX = new RegExp(`^ {0,3}<(?:${BLOCK_HTML_TAGS.join('|')})\\b[^>]*>`, 'im');
const BACKSLASH_ESCAPED_HTML_TAG_REGEX = /\\<(\/?[^>]+?)>/g;
const HTML_BLOCK_HR_REGEX = /(\n {0,3}(<(hr)\b([^<>])*?\/?>)[ \t]*(?=\n{2,}))/g;
const HTML_BLOCK_PHP_REGEX = /(?:\n\n)( {0,3}(?:<([?%])[^\r]*?\2>)[ \t]*(?=\n{2,}))/g;

const EMPTY_LINK_URL_REGEX = /^[ \t]*\([ \t]?<?\s*>?[ \t]*(?:"[^"\n]*"|'[^'\n]*')?[ \t]?\)$/m;
const REF_LINK_REGEX = /\[((?:\[[^[\]]*]|[^[\]])*)] ?(?:\n *)?\[([^[\]]*)]()()()()/g;
const ANGLE_LINK_REGEX = /\[((?:\[[^[\]]*]|[^[\]])*)]()[ \t]*\([ \t]?<([^<>\n]*)>(?:[ \t]*()(?:"([^"]*)"|'([^']*)'))?[ \t]?\)/g;
const INLINE_LINK_REGEX = /\[((?:\[[^[\]]*]|[^[\]])*)]()[ \t]*\([ \t]?<?((?:\((?:[^\s()]|\([^\s()]*\))*\)|[^\s()])+)>?(?:[ \t]*()(?:"([^"]*)"|'([^']*)'))?[ \t]?\)/g;
const SHORTCUT_LINK_REGEX = /\[([^[\]]+)]()()()()()/g;
const GH_MENTIONS_REGEX = /(^|\s)(\\)?(@([a-z\d]+(?:[a-z\d.-]+?[a-z\d]+)*))/gmi;

const INLINE_IMAGE_REGEX = /!\[((?:\[[^[\]]*]|[^[\]])*)][ \t]*()\([ \t]?<?((?:\((?:[^\s()]|\([^\s()]*\))*\)|[^\s()])+)>?(?: =([*\d]+[A-Za-z%]{0,4})x([*\d]+[A-Za-z%]{0,4}))?[ \t]*(?:"([^"]*)"|'([^']*)')?[ \t]?\)/g;
const ANGLE_IMAGE_REGEX = /!\[((?:\[[^[\]]*]|[^[\]])*)][ \t]*()\([ \t]?<([^<>\n]*)>(?: =([*\d]+[A-Za-z%]{0,4})x([*\d]+[A-Za-z%]{0,4}))?[ \t]*(?:"([^"]*)"|'([^']*)')?[ \t]?\)/g;
const BASE64_IMAGE_REGEX = /!\[((?:\[[^[\]]*]|[^[\]])*)][ \t]*()\([ \t]?<?(data:[^\s/;()<>]+\/[^\s;()<>]+;base64,[A-Za-z0-9+/=\n]+)>?(?: =([*\d]+[A-Za-z%]{0,4})x([*\d]+[A-Za-z%]{0,4}))?[ \t]*(?:"([^"]*)"|'([^']*)')?[ \t]?\)/g;
const REF_IMAGE_REGEX = /!\[((?:\[[^[\]]*]|[^[\]])*)] ?(?:\n *)?\[([^[\]]*)]()()()()()/g;
const SHORTCUT_IMAGE_REGEX = /!\[([^[\]]+)]()()()()()/g;

const BASE64_DATA_URI_PREFIX_REGEX = /^data:[^\s/;()<>]+\/[^\s;()<>]+;base64,/i;
const BASE64_DATA_URI_STICKY_REGEX = /data:[^\s/;()<>]+\/[^\s;()<>]+;base64,[A-Za-z0-9+/=]+(?:\n[A-Za-z0-9+/=]+)*/iy;
const DIMENSIONS_STICKY_REGEX = / =([*\d]+[A-Za-z%]{0,4})x([*\d]+[A-Za-z%]{0,4})/y;
const BRACKET_SPAN_REGEX = /\[((?:\[[^[\]]*]|[^[\]])+)]/g;
const MAX_FALLBACK_SUBSTRING_SEARCHES = 32;

const TAG_ATTR_HTML_TAG_REGEX = /<\/?[a-z\d_:-]+(?:\s(?:[^<>]|<code>[^<>]*<\/code>)+)?>/gi;
const TAG_ATTR_HTML_COMMENT_REGEX = /<!(--(?:(?:[^>-]|-[^>])(?:[^-]|-[^-])*)--)>/gi;
const TAG_ATTR_SPECIAL_CHARS_REGEX = /([\\`*_~=|])/g;

const HTML_SPAN_SELF_CLOSING_REGEX = /<[^<>]+?\/>/gi;
const HTML_SPAN_NO_ATTR_REGEX = /<([^\s<>]+)>[\s\S]*?<\/\1>/g;
const HTML_SPAN_WITH_ATTR_REGEX = /<([^\s<>]+)\s[^<>]+>[\s\S]*?<\/\1>/g;
const HTML_SPAN_OPEN_TAG_REGEX = /<[^<>]+?>/gi;

const SETEXT_H1_REGEX = /^(.+)\n=+[ \t]*\n+/gm;
const SETEXT_H1_SMOOTH_REGEX = /^(.+)\n={2,}[ \t]*\n+/gm;
const SETEXT_H2_REGEX = /^(.+)\n-+[ \t]*\n+/gm;
const SETEXT_H2_SMOOTH_REGEX = /^(.+)\n-{2,}[ \t]*\n+/gm;
const ATX_HEADER_LINE_REGEX = /^(#.*)\n+/gm;
const CUSTOM_HEADER_ID_STRIP_REGEX = /\s?\{([^{]+?)}\s*$/;
const CUSTOM_HEADER_ID_MATCH_REGEX = /\{([^{]+?)}\s*$/;
const GH_HEADER_ID_DISALLOWED_REGEX = /[&+$,/:;=?@"#{}|^¨~[\]`\\*)(%.!'<>]/g;
const RAW_HEADER_ID_QUOTE_REGEX = /["']/g;
const DEFAULT_HEADER_ID_DISALLOWED_REGEX = /[^\w]/g;

function isTitleOpener(ch) {
    return ch === '"' || ch === '\'' || ch === '(' || ch === '|';
}

function isTitleCloser(ch) {
    return ch === '"' || ch === '\'' || ch === ')' || ch === '|';
}

function skipSpacesAndTabs(text, index, limit) {
    while (index < limit && (text[index] === ' ' || text[index] === '\t')) {
        index++;
    }
    return index;
}

function parseAtxHeaderLine(line, requireSpace) {
    const len = line.length;
    let hashes = 0;
    while (hashes < 6 && hashes < len && line[hashes] === '#') {
        hashes++;
    }
    if (hashes === 0) {
        return null;
    }

    let contentStart = skipSpacesAndTabs(line, hashes, len);
    if (requireSpace) {
        if (contentStart === hashes) {
            return null;
        }
        if (contentStart === len) {
            if (contentStart - hashes < 2) {
                return null;
            }
            contentStart = len - 1;
        }
    } else if (contentStart === len) {
        if (contentStart > hashes) {
            contentStart = len - 1;
        } else if (hashes >= 2) {
            hashes -= 1;
            contentStart = hashes;
        } else {
            return null;
        }
    }

    let contentEnd = len;
    while (contentEnd > contentStart + 1 && line[contentEnd - 1] === '#') {
        contentEnd--;
    }
    while (contentEnd > contentStart + 1 && (line[contentEnd - 1] === ' ' || line[contentEnd - 1] === '\t')) {
        contentEnd--;
    }

    return {
        levelOffset: hashes,
        text: line.slice(contentStart, contentEnd),
    };
}

function replaceVanillaHardBreaks(text) {
    if (!text.includes('  \n')) {
        return text;
    }

    let out = '';
    let lastCopied = 0;
    let searchFrom = 0;

    while (true) {
        const idx = text.indexOf('  \n', searchFrom);
        if (idx === -1) {
            break;
        }

        let runStart = idx;
        while (runStart > lastCopied && text[runStart - 1] === ' ') {
            runStart--;
        }

        out += text.slice(lastCopied, runStart) + '<br />\n';
        lastCopied = idx + 3;
        searchFrom = lastCopied;
    }

    return out + text.slice(lastCopied);
}

function extractLineTitle(text, lineStart, lineEnd) {
    const start = skipSpacesAndTabs(text, lineStart, lineEnd);
    let end = lineEnd;
    while (end > start && (text[end - 1] === ' ' || text[end - 1] === '\t')) {
        end--;
    }
    if (end - start >= 3 && isTitleOpener(text[start]) && isTitleCloser(text[end - 1])) {
        return text.slice(start + 1, end - 1);
    }
    return null;
}

function hasOwnProperties(obj) {
    for (const key in obj) {
        if (Object.hasOwn(obj, key)) {
            return true;
        }
    }
    return false;
}

/**
 * Patches showdown to unrestrictedly unhash HTML spans and harden link, image, tag, header, and spanGamut subParsers against ReDoS, while skipping regex scans whose delimiters are absent.
 * @param {import('showdown')} showdown The showdown object to patch
 */
export function addShowdownPatch(showdown) {
    if (!showdown || typeof showdown.subParser !== 'function') {
        return;
    }

    showdown.subParser('detab', function (text, options, globals) {
        'use strict';
        text = globals.converter._dispatch('detab.before', text, options, globals);

        if (text.includes('\t') || text.includes('¨A') || text.includes('¨B')) {
            if (!text.includes('¨A') && !text.includes('¨B')) {
                let tabRuns = 0;
                text = text.replace(/\t+/g, (tabs) => {
                    tabRuns++;
                    return (tabs.length > 1 ? '    '.repeat(tabs.length - 1) : '') + '¨A¨B';
                });
                if (tabRuns === 1) {
                    text = text.replace('¨A¨B', '    ');
                } else {
                    text = text.replace(/¨B(.+?)¨A/g, (_wholeMatch, m1) => m1 + ' '.repeat(4 - (m1.length % 4)));
                    text = text.replace(/¨A/g, '    ');
                    text = text.replace(/¨B/g, '');
                }
            } else {
                text = text.replace(/\t(?=\t)/g, '    ');
                text = text.replace(/\t/g, '¨A¨B');
                text = text.replace(/¨B(.+?)¨A/g, (_wholeMatch, m1) => m1 + ' '.repeat(4 - (m1.length % 4)));
                text = text.replace(/¨A/g, '    ');
                text = text.replace(/¨B/g, '');
            }
        }

        text = globals.converter._dispatch('detab.after', text, options, globals);
        return text;
    });

    showdown.subParser('hashHTMLBlocks', function (text, options, globals) {
        'use strict';
        text = globals.converter._dispatch('hashHTMLBlocks.before', text, options, globals);

        if (text.includes('<')) {
            const repFunc = function (wholeMatch, match, left, right) {
                let txt = wholeMatch;
                if (left.search(/\bmarkdown\b/) !== -1) {
                    txt = left + globals.converter.makeHtml(match) + right;
                }
                return '\n\n¨K' + (globals.gHtmlBlocks.push(txt) - 1) + 'K\n\n';
            };

            if (options.backslashEscapesHTMLTags) {
                text = text.replace(BACKSLASH_ESCAPED_HTML_TAG_REGEX, function (_wm, inside) {
                    return '&lt;' + inside + '&gt;';
                });
            }

            if (BLOCK_HTML_ANY_OPEN_TAG_REGEX.test(text)) {
                for (let i = 0; i < BLOCK_HTML_TAG_PATTERNS.length; ++i) {
                    const { openRegex, patLeft, patRight } = BLOCK_HTML_TAG_PATTERNS[i];
                    let opTagPos;
                    while ((opTagPos = showdown.helper.regexIndexOf(text, openRegex)) !== -1) {
                        const subTexts = showdown.helper.splitAtIndex(text, opTagPos);
                        const newSubText1 = showdown.helper.replaceRecursiveRegExp(subTexts[1], repFunc, patLeft, patRight, 'im');
                        if (newSubText1 === subTexts[1]) {
                            break;
                        }
                        text = subTexts[0].concat(newSubText1);
                    }
                }
            }

            if (text.includes('<hr')) {
                text = text.replace(HTML_BLOCK_HR_REGEX, showdown.subParser('hashElement')(text, options, globals));
            }

            if (text.includes('<!--')) {
                text = showdown.helper.replaceRecursiveRegExp(text, function (txt) {
                    return '\n\n¨K' + (globals.gHtmlBlocks.push(txt) - 1) + 'K\n\n';
                }, '^ {0,3}<!--', '-->', 'gm');
            }

            if (text.includes('<?') || text.includes('<%')) {
                text = text.replace(HTML_BLOCK_PHP_REGEX, showdown.subParser('hashElement')(text, options, globals));
            }
        }

        text = globals.converter._dispatch('hashHTMLBlocks.after', text, options, globals);
        return text;
    });

    showdown.subParser('unhashHTMLSpans', function (text, options, globals) {
        'use strict';
        text = globals.converter._dispatch('unhashHTMLSpans.before', text, options, globals);

        for (var i = 0; i < globals.gHtmlSpans.length; ++i) {
            var repText = globals.gHtmlSpans[i],
                // limiter to prevent infinite loop (assume 10 as limit for recurse)
                limit = 0;

            while (/¨C(\d+)C/.test(repText)) {
                var num = RegExp.$1;
                repText = repText.replace('¨C' + num + 'C', globals.gHtmlSpans[num]);
                if (limit === 10000) {
                    console.error('maximum nesting of 10000 spans reached!!!');
                    break;
                }
                ++limit;
            }
            text = text.replace('¨C' + i + 'C', repText);
        }

        text = globals.converter._dispatch('unhashHTMLSpans.after', text, options, globals);
        return text;
    });

    showdown.subParser('escapeSpecialCharsWithinTagAttributes', function (text, options, globals) {
        'use strict';
        text = globals.converter._dispatch('escapeSpecialCharsWithinTagAttributes.before', text, options, globals);

        if (text.includes('<')) {
            text = text.replace(TAG_ATTR_HTML_TAG_REGEX, function (wholeMatch) {
                return wholeMatch
                    .replace(/(.)<\/?code>(?=.)/g, '$1`')
                    .replace(TAG_ATTR_SPECIAL_CHARS_REGEX, showdown.helper.escapeCharactersCallback);
            });

            if (text.includes('<!--')) {
                text = text.replace(TAG_ATTR_HTML_COMMENT_REGEX, function (wholeMatch) {
                    return wholeMatch
                        .replace(TAG_ATTR_SPECIAL_CHARS_REGEX, showdown.helper.escapeCharactersCallback);
                });
            }
        }

        text = globals.converter._dispatch('escapeSpecialCharsWithinTagAttributes.after', text, options, globals);
        return text;
    });

    showdown.subParser('hashHTMLSpans', function (text, options, globals) {
        'use strict';
        text = globals.converter._dispatch('hashHTMLSpans.before', text, options, globals);

        if (text.includes('<')) {
            function hashHTMLSpan(html) {
                return '¨C' + (globals.gHtmlSpans.push(html) - 1) + 'C';
            }

            text = text.replace(HTML_SPAN_SELF_CLOSING_REGEX, function (wm) {
                return hashHTMLSpan(wm);
            });
            text = text.replace(HTML_SPAN_NO_ATTR_REGEX, function (wm) {
                return hashHTMLSpan(wm);
            });
            text = text.replace(HTML_SPAN_WITH_ATTR_REGEX, function (wm) {
                return hashHTMLSpan(wm);
            });
            text = text.replace(HTML_SPAN_OPEN_TAG_REGEX, function (wm) {
                return hashHTMLSpan(wm);
            });
        }

        text = globals.converter._dispatch('hashHTMLSpans.after', text, options, globals);
        return text;
    });

    showdown.subParser('anchors', function (text, options, globals) {
        'use strict';
        text = globals.converter._dispatch('anchors.before', text, options, globals);

        var writeAnchorTag = function (wholeMatch, linkText, linkId, url, m5, m6, title) {
            title = title || m6 || '';
            linkId = (linkId || '').toLowerCase();

            // Special case for explicit empty url
            if (url !== undefined && EMPTY_LINK_URL_REGEX.test(wholeMatch.slice(linkText.length + 2))) {
                url = '';
            } else if (!url) {
                if (!linkId) {
                    // lower-case and turn embedded newlines into spaces
                    linkId = linkText.toLowerCase().replace(/ ?\n/g, ' ');
                }
                url = '#' + linkId;

                if (!showdown.helper.isUndefined(globals.gUrls[linkId])) {
                    url = globals.gUrls[linkId];
                    if (!showdown.helper.isUndefined(globals.gTitles[linkId])) {
                        title = globals.gTitles[linkId];
                    }
                } else {
                    return wholeMatch;
                }
            }

            url = url.replace(showdown.helper.regexes.asteriskDashAndColon, showdown.helper.escapeCharactersCallback);

            var result = '<a href="' + url + '"';

            if (title !== '' && title !== null) {
                title = title.replace(/"/g, '&quot;');
                title = title.replace(showdown.helper.regexes.asteriskDashAndColon, showdown.helper.escapeCharactersCallback);
                result += ' title="' + title + '"';
            }

            if (options.openLinksInNewWindow && !/^#/.test(url)) {
                result += ' rel="noopener noreferrer" target="¨E95Eblank"';
            }

            result += '>' + linkText + '</a>';

            return result;
        };

        if (text.includes('[')) {
            const hasDefinedUrls = hasOwnProperties(globals.gUrls);
            if (hasDefinedUrls) {
                text = text.replace(REF_LINK_REGEX, writeAnchorTag);
            }
            if (text.includes('(')) {
                text = text.replace(ANGLE_LINK_REGEX, writeAnchorTag);
                text = text.replace(INLINE_LINK_REGEX, writeAnchorTag);
            }
            if (hasDefinedUrls) {
                text = text.replace(SHORTCUT_LINK_REGEX, writeAnchorTag);
            }
        }

        if (options.ghMentions && text.includes('@')) {
            text = text.replace(GH_MENTIONS_REGEX, function (wm, st, escape, mentions, username) {
                if (escape === '\\') {
                    return st + mentions;
                }

                if (!showdown.helper.isString(options.ghMentionsLink)) {
                    throw new Error('ghMentionsLink option must be a string');
                }
                var lnk = options.ghMentionsLink.replace(/\{u}/g, username),
                    target = '';
                if (options.openLinksInNewWindow) {
                    target = ' rel="noopener noreferrer" target="¨E95Eblank"';
                }
                return st + '<a href="' + lnk + '"' + target + '>' + mentions + '</a>';
            });
        }

        text = globals.converter._dispatch('anchors.after', text, options, globals);
        return text;
    });

    showdown.subParser('images', function (text, options, globals) {
        'use strict';
        text = globals.converter._dispatch('images.before', text, options, globals);

        function writeImageTagBase64(wholeMatch, altText, linkId, url, width, height, m5, title) {
            url = url.replace(/\s/g, '');
            return writeImageTag(wholeMatch, altText, linkId, url, width, height, m5, title);
        }

        function writeImageTag(wholeMatch, altText, linkId, url, width, height, m5, title) {
            var gUrls = globals.gUrls,
                gTitles = globals.gTitles,
                gDims = globals.gDimensions;

            linkId = (linkId || '').toLowerCase();
            title = title || m5 || '';

            if (url !== undefined && EMPTY_LINK_URL_REGEX.test(wholeMatch.slice(altText.length + 3))) {
                url = '';
            } else if (url === '' || url === null) {
                if (linkId === '' || linkId === null) {
                    linkId = altText.toLowerCase().replace(/ ?\n/g, ' ');
                }
                url = '#' + linkId;

                if (!showdown.helper.isUndefined(gUrls[linkId])) {
                    url = gUrls[linkId];
                    if (!showdown.helper.isUndefined(gTitles[linkId])) {
                        title = gTitles[linkId];
                    }
                    if (!showdown.helper.isUndefined(gDims[linkId])) {
                        width = gDims[linkId].width;
                        height = gDims[linkId].height;
                    }
                } else {
                    return wholeMatch;
                }
            }

            altText = altText
                .replace(/"/g, '&quot;')
                .replace(showdown.helper.regexes.asteriskDashAndColon, showdown.helper.escapeCharactersCallback);
            url = url.replace(showdown.helper.regexes.asteriskDashAndColon, showdown.helper.escapeCharactersCallback);
            var result = '<img src="' + url + '" alt="' + altText + '"';

            if (title && showdown.helper.isString(title)) {
                title = title
                    .replace(/"/g, '&quot;')
                    .replace(showdown.helper.regexes.asteriskDashAndColon, showdown.helper.escapeCharactersCallback);
                result += ' title="' + title + '"';
            }

            if (width && height) {
                width = (width === '*') ? 'auto' : width;
                height = (height === '*') ? 'auto' : height;

                result += ' width="' + width + '"';
                result += ' height="' + height + '"';
            }

            result += ' />';

            return result;
        }

        if (text.includes('![')) {
            const hasDefinedUrls = hasOwnProperties(globals.gUrls);
            if (hasDefinedUrls) {
                text = text.replace(REF_IMAGE_REGEX, writeImageTag);
            }
            if (text.includes('(')) {
                text = text.replace(BASE64_IMAGE_REGEX, writeImageTagBase64);
                text = text.replace(ANGLE_IMAGE_REGEX, writeImageTag);
                text = text.replace(INLINE_IMAGE_REGEX, writeImageTag);
            }
            if (hasDefinedUrls) {
                text = text.replace(SHORTCUT_IMAGE_REGEX, writeImageTag);
            }
        }

        text = globals.converter._dispatch('images.after', text, options, globals);
        return text;
    });

    showdown.subParser('stripLinkDefinitions', function (text, options, globals) {
        'use strict';
        if (!text.includes(']:')) {
            return text;
        }

        const docLen = text.length;
        let bracketCounts = null;
        let lowerText = null;
        let fallbackSearches = 0;
        const linkIdCountCache = new Map();

        function addBracketCount(key) {
            bracketCounts.set(key, (bracketCounts.get(key) || 0) + 1);
        }

        function hasAtLeastTwoOccurrences(linkId) {
            if (linkIdCountCache.has(linkId)) {
                return linkIdCountCache.get(linkId);
            }
            if (bracketCounts === null) {
                bracketCounts = new Map();
                for (const match of text.matchAll(BRACKET_SPAN_REGEX)) {
                    const raw = match[1].toLowerCase();
                    addBracketCount(raw);
                    if (raw.includes('\n')) {
                        const normalized = raw.replace(/ ?\n/g, ' ');
                        if (normalized !== raw) {
                            addBracketCount(normalized);
                        }
                    }
                }
            }
            let ok = (bracketCounts.get(linkId) || 0) >= 2;
            if (!ok && fallbackSearches < MAX_FALLBACK_SUBSTRING_SEARCHES) {
                fallbackSearches++;
                if (lowerText === null) {
                    lowerText = text.toLowerCase();
                }
                const first = lowerText.indexOf(linkId);
                ok = first !== -1 && lowerText.indexOf(linkId, first + linkId.length) !== -1;
            }
            linkIdCountCache.set(linkId, ok);
            return ok;
        }

        let out = '';
        let lastCopied = 0;
        let pos = 0;

        while (pos < docLen) {
            const lineStart = pos;
            let lineEnd = text.indexOf('\n', lineStart);
            if (lineEnd === -1) {
                lineEnd = docLen;
            }

            let cursor = lineStart;
            while (cursor < lineEnd && cursor - lineStart < 3 && text[cursor] === ' ') {
                cursor++;
            }
            if (cursor >= lineEnd || text[cursor] !== '[') {
                pos = lineEnd + 1;
                continue;
            }

            const idStart = cursor + 1;
            let idEnd = idStart;
            while (idEnd < lineEnd && text[idEnd] !== ']' && text[idEnd] !== '[') {
                idEnd++;
            }
            if (idEnd === idStart || idEnd + 1 >= lineEnd || text[idEnd] !== ']' || text[idEnd + 1] !== ':') {
                pos = lineEnd + 1;
                continue;
            }

            const rawLinkId = text.slice(idStart, idEnd);
            cursor = skipSpacesAndTabs(text, idEnd + 2, lineEnd);
            let urlLineEnd = lineEnd;
            if (cursor === lineEnd && lineEnd < docLen && text[lineEnd] === '\n') {
                cursor = lineEnd + 1;
                urlLineEnd = text.indexOf('\n', cursor);
                if (urlLineEnd === -1) {
                    urlLineEnd = docLen;
                }
                cursor = skipSpacesAndTabs(text, cursor, urlLineEnd);
            }

            if (cursor >= urlLineEnd) {
                pos = lineEnd + 1;
                continue;
            }

            const hasLeadingAngle = text[cursor] === '<';
            const urlStart = hasLeadingAngle ? cursor + 1 : cursor;
            let url = '';
            let afterUrl = urlStart;
            let isBase64 = false;
            let isMultiLineBase64 = false;

            let b64Match = null;
            if (text[urlStart] === 'd' || text[urlStart] === 'D') {
                BASE64_DATA_URI_STICKY_REGEX.lastIndex = urlStart;
                b64Match = BASE64_DATA_URI_STICKY_REGEX.exec(text);
            }
            if (b64Match) {
                url = b64Match[0];
                afterUrl = urlStart + url.length;
                isBase64 = true;
                isMultiLineBase64 = url.includes('\n');
                if (isMultiLineBase64) {
                    urlLineEnd = text.indexOf('\n', afterUrl);
                    if (urlLineEnd === -1) {
                        urlLineEnd = docLen;
                    }
                }
                if (afterUrl < urlLineEnd && text[afterUrl] === '>') {
                    afterUrl++;
                }
            } else {
                let uEnd = urlStart;
                while (uEnd < urlLineEnd && text[uEnd] !== '>' && text[uEnd] !== ' ' && text[uEnd] !== '\t') {
                    uEnd++;
                }
                if (uEnd === urlStart) {
                    pos = lineEnd + 1;
                    continue;
                }
                url = text.slice(urlStart, uEnd);
                afterUrl = uEnd;
                if (afterUrl < urlLineEnd && text[afterUrl] === '>') {
                    afterUrl++;
                }
            }

            let width;
            let height;
            if (afterUrl + 1 < urlLineEnd && text[afterUrl] === ' ' && text[afterUrl + 1] === '=') {
                DIMENSIONS_STICKY_REGEX.lastIndex = afterUrl;
                const dimMatch = DIMENSIONS_STICKY_REGEX.exec(text);
                if (dimMatch && afterUrl + dimMatch[0].length <= urlLineEnd) {
                    width = dimMatch[1];
                    height = dimMatch[2];
                    afterUrl += dimMatch[0].length;
                }
            }

            const afterUrlSpaces = skipSpacesAndTabs(text, afterUrl, urlLineEnd);
            let title = '';
            let blankLines = '';
            let defEnd = urlLineEnd;
            let matchedDef = false;

            if (afterUrlSpaces < urlLineEnd) {
                if (afterUrlSpaces > afterUrl || text[afterUrl - 1] === '>') {
                    const sameLineTitle = extractLineTitle(text, afterUrlSpaces, urlLineEnd);
                    if (sameLineTitle !== null) {
                        title = sameLineTitle;
                        defEnd = urlLineEnd;
                        matchedDef = true;
                    }
                }
            } else {
                matchedDef = true;
                defEnd = urlLineEnd;
                if (urlLineEnd < docLen && text[urlLineEnd] === '\n') {
                    const nextLineStart = urlLineEnd + 1;
                    if (nextLineStart < docLen && text[nextLineStart] === '\n') {
                        let blankEnd = nextLineStart;
                        while (blankEnd < docLen && text[blankEnd] === '\n') {
                            blankEnd++;
                        }
                        let candEnd = text.indexOf('\n', blankEnd);
                        if (candEnd === -1) {
                            candEnd = docLen;
                        }
                        const blankTitle = extractLineTitle(text, blankEnd, candEnd);
                        if (blankTitle !== null) {
                            blankLines = text.slice(nextLineStart, blankEnd);
                            title = blankTitle;
                            defEnd = candEnd;
                        }
                    } else if (nextLineStart < docLen) {
                        let candEnd = text.indexOf('\n', nextLineStart);
                        if (candEnd === -1) {
                            candEnd = docLen;
                        }
                        const nextLineTitle = extractLineTitle(text, nextLineStart, candEnd);
                        if (nextLineTitle !== null) {
                            title = nextLineTitle;
                            defEnd = candEnd;
                        }
                    }
                }
            }

            if (!matchedDef) {
                pos = lineEnd + 1;
                continue;
            }

            let consumeEnd = defEnd;
            if (isBase64) {
                if (text.slice(defEnd, defEnd + 2) === '\n\n') {
                    consumeEnd = defEnd + 2;
                } else if (defEnd === docLen || text.slice(defEnd, defEnd + 2) === '\n[') {
                    consumeEnd = defEnd;
                } else if (!isMultiLineBase64) {
                    while (consumeEnd < docLen && text[consumeEnd] === '\n') {
                        consumeEnd++;
                    }
                } else {
                    pos = lineEnd + 1;
                    continue;
                }
            } else {
                while (consumeEnd < docLen && text[consumeEnd] === '\n') {
                    consumeEnd++;
                }
            }

            const linkId = rawLinkId.toLowerCase();
            if (!hasAtLeastTwoOccurrences(linkId)) {
                pos = lineEnd + 1;
                continue;
            }

            if (isBase64 || BASE64_DATA_URI_PREFIX_REGEX.test(url)) {
                globals.gUrls[linkId] = url.replace(/\s/g, '');
            } else {
                globals.gUrls[linkId] = showdown.subParser('encodeAmpsAndAngles')(url, options, globals);
            }

            let replacement = '';
            if (blankLines) {
                replacement = blankLines + title;
            } else {
                if (title) {
                    globals.gTitles[linkId] = title.replace(/"|'/g, '&quot;');
                }
                if (options.parseImgDimensions && width && height) {
                    globals.gDimensions[linkId] = {
                        width: width,
                        height: height,
                    };
                }
            }

            out += text.slice(lastCopied, lineStart) + replacement;
            lastCopied = consumeEnd;
            pos = consumeEnd > lineStart ? consumeEnd : lineEnd + 1;
        }

        if (lastCopied === 0) {
            return text;
        }
        return out + text.slice(lastCopied);
    });

    showdown.subParser('headers', function (text, options, globals) {
        'use strict';

        text = globals.converter._dispatch('headers.before', text, options, globals);

        const parsedHeaderLevelStart = parseInt(options.headerLevelStart);
        const headerLevelStart = Number.isNaN(parsedHeaderLevelStart) ? 1 : parsedHeaderLevelStart;

        const setextRegexH1 = options.smoothLivePreview ? SETEXT_H1_SMOOTH_REGEX : SETEXT_H1_REGEX;
        const setextRegexH2 = options.smoothLivePreview ? SETEXT_H2_SMOOTH_REGEX : SETEXT_H2_REGEX;

        function headerId(m) {
            let title;
            let prefix;

            // It is separate from other options to allow combining prefix and customized
            if (options.customizedHeaderId) {
                const match = m.match(CUSTOM_HEADER_ID_MATCH_REGEX);
                if (match && match[1]) {
                    m = match[1];
                }
            }

            title = m;

            // Prefix id to prevent causing inadvertent pre-existing style matches.
            if (showdown.helper.isString(options.prefixHeaderId)) {
                prefix = options.prefixHeaderId;
            } else if (options.prefixHeaderId === true) {
                prefix = 'section-';
            } else {
                prefix = '';
            }

            if (!options.rawPrefixHeaderId) {
                title = prefix + title;
            }

            if (options.ghCompatibleHeaderId) {
                title = title
                    .replace(/ /g, '-')
                    .replace(/&amp;/g, '')
                    .replace(/¨T/g, '')
                    .replace(/¨D/g, '')
                    .replace(GH_HEADER_ID_DISALLOWED_REGEX, '')
                    .toLowerCase();
            } else if (options.rawHeaderId) {
                title = title
                    .replace(/ /g, '-')
                    .replace(/&amp;/g, '&')
                    .replace(/¨T/g, '¨')
                    .replace(/¨D/g, '$')
                    .replace(RAW_HEADER_ID_QUOTE_REGEX, '-')
                    .toLowerCase();
            } else {
                title = title
                    .replace(DEFAULT_HEADER_ID_DISALLOWED_REGEX, '')
                    .toLowerCase();
            }

            if (options.rawPrefixHeaderId) {
                title = prefix + title;
            }

            if (globals.hashLinkCounts[title]) {
                title = title + '-' + (globals.hashLinkCounts[title]++);
            } else {
                globals.hashLinkCounts[title] = 1;
            }
            return title;
        }

        if (text.includes('\n=')) {
            text = text.replace(setextRegexH1, function (wholeMatch, m1) {
                const spanGamut = showdown.subParser('spanGamut')(m1, options, globals);
                const hID = options.noHeaderId ? '' : ' id="' + headerId(m1) + '"';
                const hLevel = headerLevelStart;
                const hashBlock = '<h' + hLevel + hID + '>' + spanGamut + '</h' + hLevel + '>';
                return showdown.subParser('hashBlock')(hashBlock, options, globals);
            });
        }

        if (text.includes('\n-')) {
            text = text.replace(setextRegexH2, function (matchFound, m1) {
                const spanGamut = showdown.subParser('spanGamut')(m1, options, globals);
                const hID = options.noHeaderId ? '' : ' id="' + headerId(m1) + '"';
                const hLevel = headerLevelStart + 1;
                const hashBlock = '<h' + hLevel + hID + '>' + spanGamut + '</h' + hLevel + '>';
                return showdown.subParser('hashBlock')(hashBlock, options, globals);
            });
        }

        if (text.includes('#')) {
            const requireSpace = Boolean(options.requireSpaceBeforeHeadingText);
            text = text.replace(ATX_HEADER_LINE_REGEX, function (wholeMatch, line) {
                const parsed = parseAtxHeaderLine(line, requireSpace);
                if (!parsed) {
                    return wholeMatch;
                }

                let hText = parsed.text;
                if (options.customizedHeaderId) {
                    hText = hText.replace(CUSTOM_HEADER_ID_STRIP_REGEX, '');
                }

                const span = showdown.subParser('spanGamut')(hText, options, globals);
                const hID = options.noHeaderId ? '' : ' id="' + headerId(parsed.text) + '"';
                const hLevel = headerLevelStart - 1 + parsed.levelOffset;
                const header = '<h' + hLevel + hID + '>' + span + '</h' + hLevel + '>';

                return showdown.subParser('hashBlock')(header, options, globals);
            });
        }

        text = globals.converter._dispatch('headers.after', text, options, globals);
        return text;
    });

    showdown.subParser('spanGamut', function (text, options, globals) {
        'use strict';

        text = globals.converter._dispatch('spanGamut.before', text, options, globals);
        text = showdown.subParser('codeSpans')(text, options, globals);
        text = showdown.subParser('escapeSpecialCharsWithinTagAttributes')(text, options, globals);
        text = showdown.subParser('encodeBackslashEscapes')(text, options, globals);

        // Process anchor and image tags. Images must come first,
        // because ![foo][f] looks like an anchor.
        text = showdown.subParser('images')(text, options, globals);
        text = showdown.subParser('anchors')(text, options, globals);

        // Make links out of things like `<http://example.com/>`
        // Must come after anchors, because you can use < and >
        // delimiters in inline links like [this](<url>).
        text = showdown.subParser('autoLinks')(text, options, globals);
        text = showdown.subParser('simplifiedAutoLinks')(text, options, globals);
        text = showdown.subParser('emoji')(text, options, globals);
        text = showdown.subParser('underline')(text, options, globals);
        text = showdown.subParser('italicsAndBold')(text, options, globals);
        text = showdown.subParser('strikethrough')(text, options, globals);
        text = showdown.subParser('ellipsis')(text, options, globals);

        // we need to hash HTML tags inside spans
        text = showdown.subParser('hashHTMLSpans')(text, options, globals);

        // now we encode amps and angles
        text = showdown.subParser('encodeAmpsAndAngles')(text, options, globals);

        // Do hard breaks
        if (options.simpleLineBreaks) {
            // GFM style hard breaks
            // only add line breaks if the text does not contain a block (special case for lists)
            if (text.includes('\n') && !text.includes('\n\n¨K')) {
                text = text.replace(/\n+/g, '<br />\n');
            }
        } else {
            // Vanilla hard breaks
            text = replaceVanillaHardBreaks(text);
        }

        text = globals.converter._dispatch('spanGamut.after', text, options, globals);
        return text;
    });
}
