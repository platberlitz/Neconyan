import './server-log-buffer.js';
import { startMemoryPressureMonitor } from './memory-pressure.js';

// native node modules
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import dns from 'node:dns';
import process from 'node:process';
import http from 'node:http';
import https from 'node:https';

import cors from 'cors';
import { csrfSync } from 'csrf-sync';
import express from 'express';
import cookieSession from 'cookie-session';
import multer from 'multer';
import responseTime from 'response-time';
import helmet from 'helmet';

// local library imports
import './fetch-patch.js';
import { APP_NAME, isBunRuntime } from './runtime.js';
import { serverDirectory } from './server-directory.js';
import { createRequestTrace } from './request-trace.js';
import { getServerBootId } from './server-boot-marker.js';
import { buildWhatsNew, readChangelog } from './whats-new.js';
import { AGENT_STORAGE_LIMITS } from '../public/scripts/extensions/in-chat-agents/setup-presets.js';
import { JOB_INTENT_LIMIT_BYTES } from './jobs/store.js';
import { pairingRouter as deviceSyncPairingRouter } from './endpoints/device-sync.js';
import { createShareReader } from './endpoints/shares.js';

import { serverEvents, EVENT_NAMES } from './server-events.js';
import { getLoadedServerPlugins, loadPlugins } from './plugin-loader.js';
import { clearStartupShutdown, registerGracefulShutdown } from './shutdown.js';
import { closeListeningServers } from './server-listen.js';
import { notifyServerStartup } from './server-plugin-update-ipc.js';
import { SUPERVISED_ENV, SUPERVISOR_FORCE_KILL_TIMEOUT_MS, SUPERVISOR_SHUTDOWN_MESSAGE } from './server-supervisor.js';
import {
    initUserStorage,
    getCookieSecret,
    getCookieSessionName,
    ensurePublicDirectoriesExist,
    getUserDirectoriesList,
    migrateSystemPrompts,
    migrateUserData,
    requireLoginMiddleware,
    setUserDataMiddleware,
    shouldRedirectToLogin,
    cleanUploads,
    getSessionCookieAge,
    getSessionCookieExpires,
    verifySecuritySettings,
    loginPageMiddleware,
    migratePublicOverrides,
} from './users.js';

import { FRONTEND_ASSET_PREFIX, readRewrittenFrontendHtml, validateBundledFrontend } from './frontend-assets.js';
import { blockServerOnlyFrontendFiles, getFrontendAssetMiddleware, redirectLegacyFrontendAsset, setPublicAssetHeaders, shouldServeFrontendAssets } from './middleware/frontend-assets.js';
import getResponseCompressionMiddleware from './middleware/response-compression.js';
import basicAuthMiddleware from './middleware/basicAuth.js';
import apiBodyErrorMiddleware from './middleware/api-body-errors.js';
import { createImageReferenceHandler } from './generation/image-reference-links.js';
import { renderRegisteredDocsPage } from './docs-reader.js';
import { serveCardScriptSandbox } from './card-script-sandbox.js';
import { CARD_SCRIPT_SANDBOX_PATH } from '../public/scripts/card-script-sandbox/policy.js';
import requireHttpsMiddleware from './middleware/requireHttps.js';
import authRouter, { handleSessionAuthLogin, setAuthRouterBasicAuthMode } from './endpoints/auth.js';
import { quickImageGenRelayRouter } from './endpoints/quick-image-gen-relay.js';
import { destroySession, isSessionAuthEnabled } from './middleware/sessionAuth.js';
import getWhitelistMiddleware from './middleware/whitelist.js';
import accessLoggerMiddleware, { getAccessLogPath, migrateAccessLog } from './middleware/accessLogWriter.js';
import multerMonkeyPatch from './middleware/multerMonkeyPatch.js';
import initRequestProxy from './request-proxy.js';
import initPrivateRequestFilter from './private-request-filter.js';
import cacheBuster from './middleware/cacheBuster.js';
import corsProxyMiddleware from './middleware/corsProxy.js';
import hostWhitelistMiddleware from './middleware/hostWhitelist.js';
import { syncErrorPages, readErrorPage, readNotFoundPage } from './error-pages.js';
import userCssMiddleware from './middleware/userCss.js';
import { createUploadStorage } from './middleware/uploadStorage.js';
import {
    getVersion,
    color,
    removeColorFormatting,
    getSeparator,
    recoverFileWritesInDirectorySync,
    setupLogLevel,
    setWindowTitle,
    getConfigValue,
} from './util.js';
import { setCrashContext } from './crash-diagnostics.js';
import { getDiagnosticServerActivity } from './diagnostic-activity.js';
import { getRecentRequests } from './request-trace.js';
import { UPLOADS_DIRECTORY } from './constants.js';

// Routers
import { router as usersPublicRouter } from './endpoints/users-public.js';
import { init as statsInit, onExit as statsOnExit } from './endpoints/stats.js';
import { checkForNewContent, PRESET_CONTENT_TYPES } from './endpoints/content-manager.js';
import { init as settingsInit } from './endpoints/settings.js';
import { ServerStartup, setupPrivateEndpoints } from './server-startup.js';
import { router as storyStudioRouter } from './endpoints/story-studio.js';
import { router as boxesAndKittiesRouter, useBodyParsers as useBoxesAndKittiesBodyParsers } from './endpoints/boxes-and-kitties.js';
import { writeStartupNote } from './startup-note.js';
import { diskCache } from './endpoints/characters.js';
import { migrateFlatSecrets } from './endpoints/secrets.js';
import { migrateGroupChatsMetadataFormat } from './endpoints/groups.js';
import { roleplayNativeHost } from './endpoints/chats.js';
import { recoverLitterbox, startLitterbox } from './endpoints/litterbox.js';
import { bootstrapRoleplayAccount } from './roleplay-lifecycle.js';

// Unrestrict console logs display limit
util.inspect.defaultOptions.maxArrayLength = null;
util.inspect.defaultOptions.maxStringLength = null;
util.inspect.defaultOptions.depth = 4;

/** @type {import('./users.js').UserDirectoryList[]} */
let startupDirectories = [];

/** @type {import('./command-line.js').CommandLineArguments} */
const cliArgs = globalThis.COMMAND_LINE_ARGS;

if (!cliArgs.enableIPv6 && !cliArgs.enableIPv4) {
    console.error('error: You can\'t disable all internet protocols: at least IPv6 or IPv4 must be enabled.');
    process.exit(1);
}

// Set keep-alive preference for all HTTP/HTTPS requests.
http.globalAgent = new http.Agent({ keepAlive: cliArgs.enableKeepAlive });
https.globalAgent = new https.Agent({ keepAlive: cliArgs.enableKeepAlive });

const app = express();
app.set('trust proxy', 'loopback');
app.use(helmet({
    contentSecurityPolicy: false,
}));
app.use(getResponseCompressionMiddleware());
app.use(responseTime());
app.use(createRequestTrace(process.env.NECONYAN_REQUEST_TRACE));
setCrashContext({ requests: getRecentRequests, activity: getDiagnosticServerActivity });

// CORS Settings //
const corsEnabled = getConfigValue('cors.enabled', false, 'boolean');
if (corsEnabled) {
    const corsOrigin = getConfigValue('cors.origin', []);
    const corsMethods = getConfigValue('cors.methods', ['OPTIONS']);
    const corsAllowedHeaders = getConfigValue('cors.allowedHeaders', []);
    const corsExposedHeaders = getConfigValue('cors.exposedHeaders', []);
    const corsCredentials = getConfigValue('cors.credentials', false, 'boolean');
    const corsMaxAge = getConfigValue('cors.maxAge', null, 'number');

    /** @type {cors.CorsOptions} */
    const corsOptions = {
        origin: corsOrigin,
        methods: corsMethods,
        credentials: corsCredentials,
    };
    if (Array.isArray(corsAllowedHeaders) && corsAllowedHeaders.length > 0) {
        corsOptions.allowedHeaders = corsAllowedHeaders;
    }
    if (Array.isArray(corsExposedHeaders) && corsExposedHeaders.length > 0) {
        corsOptions.exposedHeaders = corsExposedHeaders;
    }
    if (corsMaxAge !== null && Number.isInteger(corsMaxAge)) {
        corsOptions.maxAge = corsMaxAge;
    }
    app.use(cors(corsOptions));
}

// HTTPS enforcement (applies to all connections when enabled)
app.use(requireHttpsMiddleware);

app.get('/api/media-reference/:store/:id/:token', createImageReferenceHandler());

const cookieSessionName = getCookieSessionName(globalThis.DATA_ROOT, cliArgs.port);
app.use(cookieSession({
    name: cookieSessionName,
    sameSite: 'lax',
    httpOnly: true,
    maxAge: isBunRuntime() ? undefined : getSessionCookieAge(),
    secret: getCookieSecret(globalThis.DATA_ROOT),
}));

if (isBunRuntime()) {
    app.use((req, _res, next) => {
        // Bun 1.3.11 overflows large millisecond cookie ages via Date.now(),
        // so we provide a concrete expiry date on each request instead.
        req.sessionOptions.expires = getSessionCookieExpires();
        delete req.sessionOptions.maxAge;
        next();
    });
}

// Mark the session cookie Secure on HTTPS. req.secure honours 'trust proxy', so a
// spoofed X-Forwarded-Proto from an untrusted client is ignored, and it matches the
// check the cookies library makes before it will send a Secure cookie.
app.use((req, _res, next) => {
    if (req.secure && req.sessionOptions) {
        req.sessionOptions.secure = true;
    }
    next();
});

if (cliArgs.whitelistMode) {
    const whitelistMiddleware = await getWhitelistMiddleware();
    app.use(whitelistMiddleware);
}

app.use(hostWhitelistMiddleware);

// Independently authenticated encrypted exchanges only; browser APIs retain normal auth and CSRF.
app.use('/api/device-sync/pair', deviceSyncPairingRouter);

// Shared chat pages open without a login, but stay behind the HTTPS, address and host checks above.
app.use('/share', createShareReader());

// Session auth login/logout endpoints (registered after IP/host admission, before basic auth to allow unauthenticated login)
if (isSessionAuthEnabled()) {
    app.post('/api/auth/login', express.json({ limit: '32kb', inflate: false }), handleSessionAuthLogin);

    app.post('/api/auth/logout', express.json({ limit: '32kb', inflate: false }), (req, res) => {
        const authHeader = req.headers.authorization;
        if (authHeader) {
            const [scheme, token] = authHeader.split(' ');
            if (scheme === 'Bearer' && token) {
                destroySession(token);
            }
        }
        return res.json({ success: true });
    });
}

if (cliArgs.listen && cliArgs.basicAuthMode) {
    setAuthRouterBasicAuthMode(true);
    app.use(basicAuthMiddleware);
} else {
    setAuthRouterBasicAuthMode(false);
}

if (cliArgs.listen) {
    app.use(accessLoggerMiddleware());
}

app.use(setUserDataMiddleware);

// Pre-authentication sign-in and recovery routes use a small, non-inflating body parser.
app.use('/api/auth', express.json({ limit: '32kb', inflate: false }), express.urlencoded({ extended: false, limit: '32kb', inflate: false }));
app.use('/api/users', (request, response, next) => {
    const publicPaths = new Set(['/list', '/login', '/recover-step1', '/recover-step2']);
    if (!publicPaths.has(request.path)) return next();
    return express.json({ limit: '32kb', inflate: false })(request, response, (err) => {
        if (err) return next(err);
        return express.urlencoded({ extended: false, limit: '32kb', inflate: false })(request, response, next);
    });
});

function parseCookieHeaderNames(cookieHeader) {
    return String(cookieHeader || '')
        .split(';')
        .map(cookie => cookie.trim().split('=')[0]?.trim())
        .filter(Boolean);
}

function getServerCookieClearDomains(hostname) {
    const cleanHostname = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');

    if (!cleanHostname || cleanHostname === 'localhost' || cleanHostname.includes(':') || /^[\d.]+$/.test(cleanHostname)) {
        return [''];
    }

    const parts = cleanHostname.split('.').filter(Boolean);
    if (parts.length < 2) {
        return [''];
    }

    const domains = new Set(['']);
    for (let index = 0; index < parts.length - 1; index++) {
        const domain = parts.slice(index).join('.');
        domains.add(domain);
        domains.add(`.${domain}`);
    }

    return [...domains];
}

function getServerCookieClearPaths(pathname) {
    const paths = new Set(['/']);
    const segments = String(pathname || '/').split('/').filter(Boolean);
    let currentPath = '';

    for (const segment of segments) {
        currentPath += `/${segment}`;
        paths.add(currentPath);
        paths.add(`${currentPath}/`);
    }

    return [...paths];
}

function isSecureCookieRequest(request) {
    const forwardedProto = request.get('x-forwarded-proto')?.split(',')[0]?.trim();
    return Boolean(request.secure || request.protocol === 'https' || forwardedProto === 'https');
}

// CSRF Protection //
function applyCsrfTokenHeaders(res) {
    res.set({
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        'Pragma': 'no-cache',
        'Expires': '0',
        'Vary': 'Cookie',
    });
}

if (!cliArgs.disableCsrf) {
    const csrfSyncProtection = csrfSync({
        getTokenFromState: (req) => {
            if (!req.session) {
                console.error('(CSRF error) getTokenFromState: Session object not initialized');
                return;
            }
            return req.session.csrfToken;
        },
        getTokenFromRequest: (req) => {
            return req.headers['x-csrf-token']?.toString();
        },
        storeTokenInState: (req, token) => {
            if (!req.session) {
                console.error('(CSRF error) storeTokenInState: Session object not initialized');
                return;
            }
            req.session.csrfToken = token;
        },
        skipCsrfProtection: (req) => {
            if (!cliArgs.enableCorsProxy || !/^\/proxy\//.test(req.path)) return false;
            return req.headers['sec-fetch-site'] === 'same-origin';
        },
        size: 32,
    });

    app.get('/csrf-token', (req, res) => {
        applyCsrfTokenHeaders(res);
        res.json({
            'token': csrfSyncProtection.generateToken(req),
        });
    });

    // Customize the error message
    csrfSyncProtection.invalidCsrfTokenError.message = color.red('Invalid CSRF token. Please refresh the page and try again.');
    csrfSyncProtection.invalidCsrfTokenError.stack = undefined;

    app.use(csrfSyncProtection.csrfSynchronisedProtection);
} else {
    console.warn('\nCSRF protection is disabled. This will make your server vulnerable to CSRF attacks.\n');
    app.get('/csrf-token', (req, res) => {
        applyCsrfTokenHeaders(res);
        res.json({
            'token': 'disabled',
        });
    });
}

// Neconyan: Clear cookies & cache must also expire HttpOnly cookie-session data.
// Mounted after CSRF protection so cross-site POSTs cannot clear a user's session.
app.post('/api/cookies/clear', express.json({ limit: '32kb', inflate: false }), (request, response) => {
    const sessionName = cookieSessionName;
    const cookieNames = new Set([
        ...parseCookieHeaderNames(request.headers.cookie),
        sessionName,
        `${sessionName}.sig`,
        'session',
        'session.sig',
    ]);
    const domains = getServerCookieClearDomains(request.hostname);
    const paths = getServerCookieClearPaths(request.path);
    const secure = isSecureCookieRequest(request);
    let expirationAttempts = 0;

    if (request.session) {
        if (request.session.basicAuthToken) destroySession(request.session.basicAuthToken);
        request.sessionOptions.overwrite = false;
        request.session.handle = null;
        request.session.csrfToken = null;
        request.session = null;
    }

    for (const name of cookieNames) {
        for (const path of paths) {
            for (const domain of domains) {
                const options = {
                    path,
                    sameSite: 'lax',
                    httpOnly: true,
                    expires: new Date(0),
                };

                if (secure) {
                    options.secure = true;
                }

                if (domain) {
                    options.domain = domain;
                }

                try {
                    response.cookie(name, '', options);
                    expirationAttempts++;
                } catch (error) {
                    console.warn(`Failed to queue cookie expiration for ${name}`, error);
                }
            }
        }
    }

    return response.json({
        success: true,
        clearedCookieNames: cookieNames.size,
        expirationAttempts,
    });
});

app.get(CARD_SCRIPT_SANDBOX_PATH, requireLoginMiddleware, serveCardScriptSandbox);

// Static files. Neconyan is the full Neconyan runtime at the canonical root;
// the old server-rendered subset remains addressable only through redirects so
// saved links still land in the corresponding native workspace.
function redirectNeconyanView(request, response, view = '', extra = {}) {
    const incoming = new URL(request.originalUrl || request.url, 'http://neconyan.local');
    const search = new URLSearchParams(incoming.search);
    if (view) {
        search.set('neconyanView', view);
    }
    for (const [key, value] of Object.entries(extra)) {
        if (value !== undefined && value !== null && value !== '') {
            search.set(key, String(value));
        }
    }
    const query = search.toString();
    return response.redirect(307, `/${query ? `?${query}` : ''}`);
}

app.get('/legacy', cacheBuster.middleware, (request, response) => redirectNeconyanView(request, response));
app.get('/chat/:avatar', cacheBuster.middleware, (request, response) => redirectNeconyanView(request, response, 'conversation', {
    neconyanAvatar: request.params.avatar,
}));
app.get('/characters', cacheBuster.middleware, (request, response) => redirectNeconyanView(request, response, 'characters'));
app.get('/lorebooks', cacheBuster.middleware, (request, response) => redirectNeconyanView(request, response, 'world-info'));
app.get('/extensions', cacheBuster.middleware, (request, response) => redirectNeconyanView(request, response, 'extensions'));
app.get('/connections', cacheBuster.middleware, (request, response) => redirectNeconyanView(request, response, 'connections'));
app.get('/settings', cacheBuster.middleware, (request, response) => redirectNeconyanView(request, response, 'settings'));
app.get('/boxes-and-kitties', cacheBuster.middleware, (request, response) => redirectNeconyanView(request, response, 'boxes-and-kitties'));
app.get('/kamige-maker', cacheBuster.middleware, (request, response) => redirectNeconyanView(request, response, 'kamige-maker'));

app.get('/', cacheBuster.middleware, (request, response) => {
    if (shouldRedirectToLogin(request)) {
        const query = request.url.split('?')[1];
        return response.redirect(query ? `/login?${query}` : '/login');
    }

    response.type('html');
    response.set('Cache-Control', 'no-cache');
    // Stamp module and stylesheet URLs on every install, not only when a
    // production build is present. The labels let the browser keep them.
    return response.send(readRewrittenFrontendHtml(undefined, { enabled: shouldServeFrontendAssets() }));
});

// Callback endpoint for OAuth PKCE flows (e.g. OpenRouter)
app.get('/callback/:source?', (request, response) => {
    const incoming = new URL(request.originalUrl || request.url, 'http://neconyan.local');
    const source = request.params.source || '';
    const query = incoming.searchParams.toString();
    const search = new URLSearchParams();
    if (source) {
        search.set('source', source);
    }
    if (query) {
        search.set('query', query);
    }
    const targetQuery = search.toString();
    return response.redirect(307, `/${targetQuery ? `?${targetQuery}` : ''}`);
});

// Host login page
app.get('/login', loginPageMiddleware);
app.get('/docs/in-chat-agents-glossary.md', (_request, response) => {
    response.type('text/plain').sendFile(path.join(serverDirectory, 'docs/in-chat-agents-glossary.md'));
});
app.get('/docs/:slug', (request, response, next) => {
    try {
        const html = renderRegisteredDocsPage(serverDirectory, String(request.params.slug || ''), {
            userRoot: request.user?.directories?.root,
        });
        if (html === null) {
            return next();
        }
        response.set('Cache-Control', 'no-cache');
        return response.type('html').send(html);
    } catch (error) {
        return next(error);
    }
});

// Host frontend assets
const bundledMobileFrontend = process.env.NECONYAN_ANDROID_APP === '1' || process.env.NECONYAN_IOS_APP === '1';
// The APK and IPA already include both compiled bundles. Importing and running
// Webpack again on a fresh install costs startup time and memory on the device.
const webpack = bundledMobileFrontend ? null : await import('./middleware/webpack-serve.js');
const webpackMiddleware = webpack?.default();
const notesEditorMiddleware = webpack?.default({ bundle: 'notes-editor' });
const frontendAssetMiddleware = getFrontendAssetMiddleware();
app.use(blockServerOnlyFrontendFiles);
app.use(redirectLegacyFrontendAsset);
app.use(FRONTEND_ASSET_PREFIX, frontendAssetMiddleware.immutableAssets);
if (webpackMiddleware && notesEditorMiddleware) {
    app.use(webpackMiddleware);
    app.use(notesEditorMiddleware);
}
app.use(userCssMiddleware);
app.use((request, response, next) => {
    if (!bundledMobileFrontend && !shouldServeFrontendAssets()) {
        return next();
    }

    return frontendAssetMiddleware.publicAssets(request, response, next);
});
app.use(express.static(path.join(serverDirectory, 'public'), { setHeaders: setPublicAssetHeaders }));

// Public API
app.use('/api/users', usersPublicRouter);

// Browser sign-in: status, password sign-in and passkeys. POSTs here are still
// covered by the global CSRF protection above; passkey management enforces a
// valid browser session token inside the router.
app.use('/api/auth', authRouter);

// Everything below this line requires authentication
app.use(requireLoginMiddleware);
app.use('/api/device-sync/import', express.json({ limit: '60mb', inflate: false }));
app.use('/api/device-sync', express.json({ limit: '32kb', inflate: false }));
app.use('/api/shares', express.json({ limit: '40mb' }));
app.use('/api/in-chat-agents', express.json({ limit: AGENT_STORAGE_LIMITS.presetBytes }), express.urlencoded({ extended: false, limit: AGENT_STORAGE_LIMITS.presetBytes }));
// A job intent is bounded before the general parser so one account cannot feed
// the dispatcher a store-sized body that would later break the read limit.
app.use('/api/jobs', express.json({ limit: JOB_INTENT_LIMIT_BYTES }), express.urlencoded({ extended: false, limit: JOB_INTENT_LIMIT_BYTES }));
// A named Roleplay workflow carries one instruction, one Story or Guided prompt
// and the chat revisions it answers, so it stays far below the job intent size.
// Image recovery controls are bounded before the broad legacy parsers. Compression cannot bypass admission bounds.
app.use('/api/roleplay/images', (request, response, next) => {
    if (request.method === 'POST' && !request.is('application/json')) return response.status(415).json({ error: 'Image recovery requires JSON.' });
    if (request.get('content-encoding') && request.get('content-encoding') !== 'identity') return response.status(415).json({ error: 'Compressed image recovery requests are not supported.' });
    next();
});
app.use('/api/roleplay/images/materialise', express.json({ limit: '2mb', inflate: false }));
app.use('/api/roleplay/images', express.json({ limit: '64kb', inflate: false }));
app.use('/api/roleplay', express.json({ limit: '256kb' }), express.urlencoded({ extended: false, limit: '256kb' }));
app.use('/api/notebooks', express.json({ limit: '8mb' }), express.urlencoded({ extended: false, limit: '256kb' }));
app.use('/api/scratchpad', express.json({ limit: '4mb' }), express.urlencoded({ extended: false, limit: '256kb' }));
// A story file may be 8 MiB. The request that carries it needs a little more room than the file.
app.use('/api/story-studio/manuscripts/save', express.json({ limit: '9mb' }));
// A Story Bundle brings its lorebook and saved ideas along with the prose.
app.use('/api/story-studio/manuscripts/import', express.json({ limit: '16mb' }));
app.use('/api/story-studio', express.json({ limit: '4mb' }));
// Picture uploads (campaign art and Workshop faces) take 10 MiB, scenarios 512 KiB, the rest 256 KiB.
useBoxesAndKittiesBodyParsers(app);
app.use('/api/creator', express.json({ limit: '24mb' }));
app.use('/api/meower', express.json({ limit: '32kb' }), express.urlencoded({ extended: false, limit: '32kb' }));
app.use('/api/labs', express.json({ limit: '32mb' }), express.urlencoded({ extended: false, limit: '32mb' }));
app.use('/api/operations', express.json({ limit: '32mb' }), express.urlencoded({ extended: false, limit: '32mb' }));
// Quick Image Gen reaches CivitAI and Replicate through this same-origin relay,
// which parses its own bounded JSON body and contacts provider hosts only.
app.use('/api/plugins/quick-image-gen-relay', quickImageGenRelayRouter);
app.use(express.json({ limit: '500mb' }));
app.use(express.urlencoded({ extended: true, limit: '500mb' }));
app.post('/api/ping', (request, response) => {
    if (request.query.extend && request.session) {
        request.session.touch = Date.now();
    }

    response.sendStatus(204);
});

if (cliArgs.enableCorsProxy) {
    app.use('/proxy/:url(*)', corsProxyMiddleware);
} else {
    app.use('/proxy/:url(*)', async (_, res) => {
        const message = 'CORS proxy is disabled. Enable it in config.yaml or use the --corsProxy flag.';
        console.log(message);
        res.status(404).send(message);
    });
}

// File uploads
const uploadsPath = path.join(cliArgs.dataRoot, UPLOADS_DIRECTORY);
// Neconyan: avoid Bun's recursive mkdir bug on ReadOnly Windows directories.
const uploadStorage = createUploadStorage(uploadsPath);
const defaultUploadMiddleware = multer({
    storage: uploadStorage,
    limits: {
        fieldSize: 500 * 1024 * 1024,
        fileSize: 500 * 1024 * 1024,
        files: 1,
    },
}).single('avatar');
const accountImportUploadMiddleware = multer({
    storage: uploadStorage,
    limits: {
        fieldSize: 500 * 1024 * 1024,
        fileSize: Number.MAX_SAFE_INTEGER,
        files: 1,
    },
}).single('avatar');
app.use((req, res, next) => {
    const middleware = req.method === 'POST' && req.path === '/api/operations/import-input'
        ? accountImportUploadMiddleware
        : defaultUploadMiddleware;
    middleware(req, res, next);
});
app.use(multerMonkeyPatch);

app.get('/version', async function (_, response) {
    try {
        const data = await getVersion();
        response.send({
            ...data,
            serverBootId: getServerBootId(),
        });
    } catch (error) {
        console.warn('Could not read the server version:', error);
        response.sendStatus(500);
    }
});

app.get('/api/whats-new', async function (_, response) {
    try {
        const { pkgVersion, gitBranch } = await getVersion();
        response.set('Cache-Control', 'no-store');
        response.send(buildWhatsNew(readChangelog(serverDirectory), { version: pkgVersion, branch: gitBranch }));
    } catch (error) {
        console.warn('Could not read the changelog for What\'s new:', error);
        response.sendStatus(500);
    }
});

setupPrivateEndpoints(app);
app.use('/api/story-studio', storyStudioRouter);
app.use('/api/boxes-and-kitties', boxesAndKittiesRouter);

/**
 * Tasks that need to be run before the server starts listening.
 * @returns {Promise<void>}
 */
async function preSetupTasks() {
    const version = await getVersion();
    setCrashContext({ appVersion: { version: version.pkgVersion, branch: version.gitBranch, revision: version.gitRevision, commitDate: version.commitDate } });

    // Print formatted header
    console.log();
    console.log(`${APP_NAME} v${version.pkgVersion}`);
    if (version.gitBranch && version.commitDate) {
        const date = new Date(version.commitDate);
        const localDate = date.toLocaleString('en-US', { timeZoneName: 'short' });
        console.log(`Running '${version.gitBranch}' (${version.gitRevision}) - ${localDate}`);
        if (!version.isLatest && ['staging', 'release'].includes(version.gitBranch)) {
            console.log('INFO: Currently not on the latest commit.');
            console.log(`      Run 'git pull --ff-only' to update from the tracked upstream for '${version.gitBranch}'. If you have merge conflicts, resolve them before updating.`);
        }
    }
    console.log();

    startupDirectories = await getUserDirectoriesList();
    for (const directories of startupDirectories) {
        recoverFileWritesInDirectorySync(directories.characters);
    }
    await migrateGroupChatsMetadataFormat(startupDirectories);
    await migratePublicOverrides();
    await checkForNewContent(startupDirectories, PRESET_CONTENT_TYPES);
    syncErrorPages();
    migrateFlatSecrets(startupDirectories);
    cleanUploads();
    migrateAccessLog();

    await settingsInit();
    await statsInit();

    const pluginsDirectory = path.join(serverDirectory, 'plugins');
    const cleanupPlugins = await loadPlugins(app, pluginsDirectory);
    const consoleTitle = process.title;

    let isExiting = false;
    const exitProcess = async (exitCode = 0) => {
        if (isExiting) return;
        isExiting = true;
        // Release the listen ports first. An in-app restart relaunches
        // immediately, and process teardown alone can leave the port
        // encumbered long enough for the next boot to fail on EADDRINUSE.
        await closeListeningServers();
        await statsOnExit();
        if (typeof cleanupPlugins === 'function') {
            await cleanupPlugins();
        }
        diskCache.dispose();
        setWindowTitle(consoleTitle);
        process.exit(process.exitCode === 1 ? 1 : exitCode);
    };

    registerGracefulShutdown(exitProcess);

    // Set up event listeners for a graceful shutdown
    // Neconyan: signal handlers pass signal names, but process.exit needs numeric codes in Bun.
    process.on('SIGINT', () => exitProcess(0));
    process.on('SIGTERM', () => exitProcess(0));
    process.on('SIGHUP', () => exitProcess(0));
    if (process.platform === 'win32') {
        process.on('SIGBREAK', () => exitProcess(0));
    }
    if (process.env[SUPERVISED_ENV] === '1') {
        const exitAfterSupervisorDisconnect = () => {
            const forceExitTimer = setTimeout(() => process.exit(1), SUPERVISOR_FORCE_KILL_TIMEOUT_MS);
            forceExitTimer.unref?.();
            return exitProcess(0);
        };

        if (process.connected === false) {
            await exitAfterSupervisorDisconnect();
        } else {
            process.on('message', (message) => {
                if (message === SUPERVISOR_SHUTDOWN_MESSAGE) {
                    exitProcess(0);
                }
            });
            process.on('disconnect', exitAfterSupervisorDisconnect);
        }
    }
    // These handlers exist now, so the ones that covered startup in server.js step aside.
    clearStartupShutdown();
    setCrashContext({ shutdown: exitProcess });

    // Add private request filter.
    const requestFilterOptions = {
        listen: cliArgs.listen,
        enabled: !!getConfigValue('privateAddressWhitelist.enabled', false, 'boolean'),
        privateAddressWhitelist: getConfigValue('privateAddressWhitelist.allowedRanges', ['127.0.0.0/8', '::1/128']),
        logBlocked: !!getConfigValue('privateAddressWhitelist.log.blockedRequests', true, 'boolean'),
        logAllowed: !!getConfigValue('privateAddressWhitelist.log.allowedRequests', false, 'boolean'),
        allowUnresolvedHosts: !!getConfigValue('privateAddressWhitelist.allowUnresolvedHosts', false, 'boolean'),
        enableKeepAlive: cliArgs.enableKeepAlive,
    };
    initPrivateRequestFilter(requestFilterOptions);

    // Add request proxy.
    initRequestProxy({
        enabled: cliArgs.requestProxyEnabled,
        url: cliArgs.requestProxyUrl,
        bypass: cliArgs.requestProxyBypass,
        enableKeepAlive: cliArgs.enableKeepAlive,
        privateRequestFilterEnabled: requestFilterOptions.enabled,
    });

    if (bundledMobileFrontend) {
        validateBundledFrontend();
        return;
    }

    // Wait for frontend libs to compile
    await webpackMiddleware.runWebpackCompiler();
    // Notebooks load their editor as a separate bundle. Building it now, rather than when
    // Notebooks first open, spares that first open several seconds on a blank page.
    if (!shouldServeFrontendAssets()) {
        notesEditorMiddleware.runWebpackCompiler()
            .catch(error => console.warn('The Notebooks editor could not be built in advance.', error));
    }
}

async function runDeferredStartupTasks() {
    if (startupDirectories.length === 0) {
        return;
    }

    try {
        await diskCache.verify(startupDirectories);
    } catch (error) {
        console.error('Deferred startup maintenance failed.', error);
    }
}

/**
 * Tasks that need to be run after the server starts listening.
 * @param {import('./server-startup.js').ServerStartupResult} result The result of the server startup
 * @returns {Promise<void>}
 */
async function postSetupTasks(result) {
    const browserLaunchHostname = await cliArgs.getBrowserLaunchHostname(result);
    const browserLaunchUrl = cliArgs.getBrowserLaunchUrl(browserLaunchHostname);
    const browserLaunchApp = String(getConfigValue('browserLaunch.browser', 'default') ?? '');
    const skipBrowserAutoLaunch = process.env.NECONYAN_SKIP_BROWSER_AUTO_LAUNCH === '1';

    if (cliArgs.browserLaunchEnabled) {
        if (skipBrowserAutoLaunch) {
            console.log('Skipping browser auto-launch after restart to keep the existing session attached.');
        } else {
            try {
                // Load the browser launcher only when auto-open is enabled.
                const openModule = await import('open');
                const { default: open, apps } = openModule;

                const getBrowsers = () => {
                    const isAndroid = process.platform === 'android';
                    if (isAndroid) {
                        return {};
                    }
                    return {
                        'firefox': apps.firefox,
                        'chrome': apps.chrome,
                        'edge': apps.edge,
                        'brave': apps.brave,
                    };
                };

                const validBrowsers = getBrowsers();
                const appName = validBrowsers[browserLaunchApp.trim().toLowerCase()];
                const openOptions = appName ? { app: { name: appName } } : {};

                console.log(`Launching in a browser: ${browserLaunchApp}...`);
                await open(browserLaunchUrl.toString(), openOptions);
            } catch (error) {
                console.error('Failed to launch the browser. Open the URL manually.', error);
            }
        }
    }

    if (cliArgs.heartbeatInterval > 0) {
        // Convert seconds to milliseconds for the timer
        const intervalMs = cliArgs.heartbeatInterval * 1000;
        const heartbeatPath = path.join(globalThis.DATA_ROOT, 'heartbeat.json');

        console.log(`Heartbeat enabled. Updating ${color.green(heartbeatPath)} every ${cliArgs.heartbeatInterval} seconds`);

        const writeHeartbeat = () => {
            try {
                fs.writeFileSync(heartbeatPath, JSON.stringify({ timestamp: Date.now() }));
            } catch (err) {
                console.error(`Failed to write heartbeat file at ${color.green(heartbeatPath)}:`, err.message);
            }
        };

        // Write immediately
        writeHeartbeat();

        // Loop using the converted milliseconds
        setInterval(writeHeartbeat, intervalMs).unref();
    }

    setWindowTitle(`${APP_NAME} WebServer`);

    let logListen = `${APP_NAME} is listening on`;

    if (result.useIPv6 && !result.v6Failed) {
        logListen += color.green(
            ' IPv6: ' + cliArgs.getIPv6ListenUrl().host,
        );
    }

    if (result.useIPv4 && !result.v4Failed) {
        logListen += color.green(
            ' IPv4: ' + cliArgs.getIPv4ListenUrl().host,
        );
    }

    const goToLog = `Go to: ${color.blue(browserLaunchUrl)} to open ${APP_NAME}`;
    const plainGoToLog = removeColorFormatting(goToLog);

    console.log(logListen);
    if (cliArgs.listen) {
        console.log();
        console.log('To limit connections to internal localhost only ([::1] or 127.0.0.1), change the setting in config.yaml to "listen: false".');
        console.log('Check the "access.log" file in the data directory to inspect incoming connections:', color.green(getAccessLogPath()));
    }
    console.log('\n' + getSeparator(plainGoToLog.length) + '\n');
    console.log(goToLog);
    console.log('\n' + getSeparator(plainGoToLog.length) + '\n');

    setupLogLevel();
    startMemoryPressureMonitor();
    serverEvents.emit(EVENT_NAMES.SERVER_STARTED, { url: browserLaunchUrl });
    notifyServerStartup(getLoadedServerPlugins());
    // Safe start follows a crash: skip background maintenance and pause work
    // that would replay by itself, so the user can reach and back up their data.
    const safeStart = process.env.NECONYAN_SAFE_START === '1';
    if (safeStart) console.warn('Safe start: background maintenance is off and interrupted work is paused until the next normal start.');
    const { startMewmoryWorker, pauseInterruptedProcessing } = await import('./mewmory/worker.js');
    if (safeStart) {
        await pauseInterruptedProcessing(getUserDirectoriesList).catch(error => console.warn('Safe start could not pause Mewmory processing.', error));
    } else {
        void runDeferredStartupTasks();
        // Catching up many chats' memories kept small servers busy while the first page was loading.
        startMewmoryWorker(getUserDirectoriesList, undefined, { firstScanDelayMs: 30_000 });
    }
    await import('./generation/roleplay-execution.js');
    await import('./generation/sprite-jobs.js');
    await import('./generation/speech-jobs.js');
    await import('./generation/caption-jobs.js');
    await import('./generation/agent-jobs.js');
    await import('./generation/agent-draft-jobs.js');
    await import('./generation/pathfinder-tool-jobs.js');
    await import('./generation/pathfinder-notebook-jobs.js');
    await import('./generation/assistant-tool-jobs.js');
    await import('./generation/quick-image-gen-workflow.js');
    const { finalizeMeowerSubmission } = await import('./generation/meower-jobs.js');
    const { finalizeLabSubmission } = await import('./labs/store.js');
    const { finalizeOperation } = await import('./operations/store.js');
    const { finalizeBrowserWork } = await import('./operations/browser-work.js');
    const { finalizeScratchpadSubmission } = await import('./scratchpad/jobs.js');
    const { finalizeScratchpadImageSubmission } = await import('./scratchpad/images.js');
    await import('./operations/translation.js');
    await import('./operations/vectors.js');
    await import('./operations/vector-purge.js');
    await import('./operations/maintenance.js');
    await import('./operations/archive.js');
    await import('./operations/account-backup.js');
    await import('./operations/account-reset.js');
    await import('./operations/account-import.js');
    await import('./operations/backup-deletion.js');
    await import('./operations/custom-css.js');
    await import('./operations/litterbox-restore.js');
    await import('./operations/quiet-generation.js');
    await import('./operations/raw-generation.js');
    await import('./operations/time-machine.js');
    await import('./labs/jobs.js');
    await import('./boxes-and-kitties/generation-handler.js');
    const { recoverWaitingRoleplayWorkflow } = await import('./generation/roleplay-workflow.js');
    const { recoverWaitingRoleplayVectors } = await import('./generation/roleplay-vectors.js');
    const [{ startJobsRunner }, { getUserDirectories, getAllUserHandles }, { recoverJobApproval }] = await Promise.all([
        import('./jobs/runner.js'),
        import('./users.js'),
        import('./generation/job-approvals.js'),
    ]);
    startJobsRunner({
        directoriesFor: handle => getUserDirectories(handle),
        owners: () => getAllUserHandles(),
        recoverWaiting: async context => {
            recoverJobApproval(context);
            recoverWaitingRoleplayWorkflow(context);
            recoverWaitingRoleplayVectors(context);
            await finalizeMeowerSubmission(context);
            finalizeLabSubmission(context);
            finalizeOperation(context);
            finalizeBrowserWork(context);
            finalizeScratchpadSubmission(context);
            finalizeScratchpadImageSubmission(context);
        },
        holdRecovered: safeStart,
    });
    const { startConversationWorker } = await import('./generation/conversation-worker.js');
    startConversationWorker({
        directoriesFor: handle => getUserDirectories(handle),
        owners: () => getAllUserHandles(),
        autonomy: !safeStart,
    });
    if (!safeStart) {
        startLitterbox({ directoriesFor: handle => getUserDirectories(handle), owners: () => getAllUserHandles() });
    }
}

/**
 * Registers the not-found error response, which serves the not-found page (see src/error-pages.js).
 * Should only be called after all other middlewares have been registered.
 */
function apply404Middleware() {
    app.use((req, res) => {
        res.status(404).send(readNotFoundPage() ?? '');
    });
}

/**
 * Keep CSRF rejections recognisable to API retries even in production, where
 * Express otherwise replaces their message with a generic Forbidden page.
 * Browser navigations receive the themed HTML page instead.
 */
function applyHtmlErrorMiddleware() {
    app.use(apiBodyErrorMiddleware());
    app.use((error, request, response, next) => {
        if (response.headersSent) {
            return next(error);
        }
        const status = Number(error?.status || error?.statusCode) || 500;
        const message = String(error?.message || '');
        if (status !== 403 || !message.includes('Invalid CSRF token')) {
            return next(error);
        }
        if (String(request.path || '').startsWith('/api/')) {
            response.set({ 'Cache-Control': 'no-store' });
            return response.status(403).json({ error: 'Invalid CSRF token. Please refresh the page and try again.', code: 'INVALID_CSRF_TOKEN' });
        }
        if (!request.accepts?.('html')) return next(error);
        const page = readErrorPage('invalid-csrf.html') ?? '';
        response.set({ 'Cache-Control': 'no-store, no-cache, must-revalidate, private' });
        response.status(403).type('html').send(page);
    });
}

/**
 * Sets the DNS resolution order based on the command line arguments.
 */
function setDnsResolutionOrder() {
    try {
        if (cliArgs.dnsPreferIPv6) {
            dns.setDefaultResultOrder('ipv6first');
            console.log('Preferring IPv6 for DNS resolution');
        } else {
            dns.setDefaultResultOrder('ipv4first');
            console.log('Preferring IPv4 for DNS resolution');
        }
    } catch (error) {
        console.warn('Failed to set DNS resolution order. Possibly unsupported in this runtime.');
    }
}

async function migrateConversationOwnership() {
    const [{ migrateConversationAutomaticOwnership }, { getUserDirectories, getAllUserHandles }] = await Promise.all([
        import('./generation/conversation-worker.js'), import('./users.js'),
    ]);
    await migrateConversationAutomaticOwnership({ directoriesFor: getUserDirectories, owners: getAllUserHandles });
}

async function migrateLegacyAccountNames() {
    const { migrateLegacyNames } = await import('./legacy-name-migration.js');
    migrateLegacyNames(await getUserDirectoriesList());
}

async function initialiseRoleplayStorage() {
    for (const directories of await getUserDirectoriesList()) {
        const owner = path.basename(directories.root);
        try {
            if (!bootstrapRoleplayAccount({ owner: path.basename(directories.root), directories }, roleplayNativeHost)) continue;
        } catch (error) {
            // The unfinished record stays on disk, so this account keeps refusing protected writes; other accounts start.
            console.error(`Roleplay storage for ${owner} needs recovery; its protected writes stay refused.`, error);
            continue;
        }
        try {
            recoverLitterbox({ owner, directories });
        } catch (error) {
            console.error(`The Litterbox for ${owner} could not be checked. It is tried again when it is opened.`, error);
        }
    }
}

// User storage module needs to be initialized before starting the server
initUserStorage(globalThis.DATA_ROOT)
    .then(setDnsResolutionOrder)
    .then(ensurePublicDirectoriesExist)
    .then(migrateLegacyAccountNames)
    .then(initialiseRoleplayStorage)
    .then(migrateUserData)
    .then(migrateSystemPrompts)
    .then(verifySecuritySettings)
    .then(migrateConversationOwnership)
    .then(preSetupTasks)
    .then(applyHtmlErrorMiddleware)
    .then(apply404Middleware)
    .then(() => new ServerStartup(app, cliArgs).start())
    .then(postSetupTasks)
    .catch((error) => {
        console.error('A critical error has occurred while starting the server:', error);
        writeStartupNote(error);
        process.exit(1);
    });
