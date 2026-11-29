/**
 * Host half of the skills manager.
 *
 * Exposes a small same-origin JSON API on the harness web server so the
 * settings page can list, validate, install, read and delete user-level
 * agent skills. Every request passes the harness connection trust fence
 * (`ctx.connection.requestRejection`) before touching the filesystem.
 *
 * Routes (all under /dsh-skill-catalog):
 *   GET    /skills              → roots + skills + folded usage
 *   POST   /skills              → install { content } or { files }, overwrite?
 *   POST   /skills/validate     → dry-run validation, always 200
 *   GET    /skills/content      → read one document (?name=)
 *   DELETE /skills/<name>       → delete a per-user skill
 *   POST   /skills/<name>/state → enable/disable { enabled }, by moving the
 *                                 skill out of every scanned root
 *   POST   /skills/unpack       → unpack an uploaded .zip into { files } for
 *                                 preview, without writing anything
 *   GET    /market              → list skills in a GitHub catalog (?source=)
 *   POST   /market              → download and install one catalog skill
 *   GET    /usage               → load counts folded from session logs
 *
 * @module dsh-skill-catalog
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

import {
	MAX_SKILL_DIRECTORY_BYTES,
	MAX_SKILL_FILE_BYTES,
	frontmatterBody,
	validateSkillDirectory,
	validateSkillDocument,
} from './lib/skill-file.js';
import { lintSkill } from './lib/skill-lint.js';
import { MarketError, createSkillMarket, DEFAULT_MARKET_SOURCE } from './lib/skill-market.js';
import { createSkillsStore, displayPath, resolveConfiguredPath } from './lib/skills-store.js';
import { createUsageIndex } from './lib/skill-usage.js';
import { ZipError, decodeText, readZipArchive } from './lib/zip-reader.js';

export const name = 'skill-catalog';

export const inject = ['webServer', 'connection'];

const BASE_PATH = '/dsh-skill-catalog';
const SKILLS_PATH = `${BASE_PATH}/skills`;
const VALIDATE_PATH = `${BASE_PATH}/skills/validate`;
const CONTENT_PATH = `${BASE_PATH}/skills/content`;
const UNPACK_PATH = `${BASE_PATH}/skills/unpack`;
const MARKET_PATH = `${BASE_PATH}/market`;
const USAGE_PATH = `${BASE_PATH}/usage`;

/** JSON envelope limit: a 512 KiB document can double in size once escaped. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** Uploaded archives are capped before parsing; a skill may not exceed this. */
const MAX_UNPACK_BYTES = 16 * 1024 * 1024;

export function apply(ctx) {
	const dshHome = resolveConfiguredPath(process.env.DSH_HOME, join(homedir(), '.dsh'));
	const store = createSkillsStore({
		dshHome,
		agentsHome: resolveConfiguredPath(process.env.DSH_AGENTS_HOME, join(homedir(), '.agents')),
	});
	const usageIndex = createUsageIndex({ sessionsRoot: join(dshHome, 'sessions') });
	const market = createSkillMarket();

	/**
	 * The trust fence, resolved lazily so a missing service fails closed.
	 *
	 * @param {import('node:http').IncomingMessage} req
	 * @returns {number | undefined}
	 */
	function requestRejection(req) {
		const connection = Reflect.get(ctx, 'connection');
		if (connection === undefined || typeof connection.requestRejection !== 'function') {
			return 403;
		}
		return connection.requestRejection(req);
	}

	/**
	 * @param {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void> | void} handler
	 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void}
	 */
	function route(handler) {
		return (req, res) => {
			const rejection = requestRejection(req);
			if (rejection !== undefined) {
				res.statusCode = rejection;
				res.setHeader('cache-control', 'no-store');
				res.end();
				return;
			}
			Promise.resolve()
				.then(() => handler(req, res))
				.catch((error) => {
					ctx.logger?.warn?.(error);
					if (!res.headersSent) {
						sendJson(res, 500, { ok: false, code: 'internal', message: error instanceof Error ? error.message : String(error) });
						return;
					}
					res.end();
				});
		};
	}

	ctx.effect(
		() =>
			ctx.webServer.register({
				kind: 'exact',
				path: SKILLS_PATH,
				handler: route(async (req, res) => {
					if (req.method === 'GET') {
						const [snapshot, usage] = await Promise.all([store.scan(), usageIndex.aggregate()]);
						sendJson(res, 200, {
							ok: true,
							generatedAt: new Date().toISOString(),
							home: store.home,
							disabledRoot: displayPath(store.disabledRoot),
							roots: snapshot.roots,
							skills: snapshot.skills.map((skill) => ({
								...skill,
								usage: usage.usage[skill.name] ?? null,
							})),
							usage: {
								scannedFiles: usage.scannedFiles,
								skippedFiles: usage.skippedFiles,
								truncated: usage.truncated,
								failedFiles: usage.failedFiles,
								decodeError: usage.decodeError,
								hasZstd: usageIndex.hasZstd,
								totalCalls: usage.totalCalls,
								modelCalls: usage.modelCalls,
								userCalls: usage.userCalls,
								sessionsWithSkills: usage.sessionsWithSkills,
								timeline: usage.timeline,
								firstTime: usage.firstTime,
								lastTime: usage.lastTime,
								unused: unusedNames(snapshot.skills, usage.usage),
							},
							limits: { skillBytes: MAX_SKILL_FILE_BYTES, bodyBytes: MAX_BODY_BYTES },
						});
						return;
					}
					if (req.method === 'POST') {
						await handleInstall(req, res);
						return;
					}
					sendMethodNotAllowed(res, 'GET, POST');
				}),
			}),
		'skill-catalog: GET/POST /skills',
	);

	ctx.effect(
		() =>
			ctx.webServer.register({
				kind: 'exact',
				path: VALIDATE_PATH,
				handler: route(async (req, res) => {
					if (req.method !== 'POST') {
						sendMethodNotAllowed(res, 'POST');
						return;
					}
					const body = await readJsonBody(req);
					if (!body.ok) {
						sendJson(res, body.status, { ok: false, code: body.code, message: body.message });
						return;
					}
					const content = body.value?.content;
					const files = body.value?.files;
					if (Array.isArray(files)) {
						const result = validateSkillDirectory(files);
						if (!result.ok) {
							sendJson(res, 200, {
								ok: false,
								reason: result.reason,
								...(result.field === undefined ? {} : { field: result.field }),
								...(result.message === undefined ? {} : { message: result.message }),
							});
							return;
						}
						sendJson(res, 200, {
							ok: true,
							skill: result.skill,
							bytes: result.bytes,
							files: result.files.length,
							lint: lintResultBody(result.lint),
						});
						return;
					}
					if (typeof content !== 'string') {
						sendJson(res, 400, { ok: false, code: 'invalid-payload', field: 'content' });
						return;
					}
					const result = validateSkillDocument(content);
					if (!result.ok) {
						sendJson(res, 200, {
							ok: false,
							reason: result.reason,
							...(result.field === undefined ? {} : { field: result.field }),
							...(result.message === undefined ? {} : { message: result.message }),
						});
						return;
					}
					const lint = lintSkill({
						name: result.skill.name,
						description: result.skill.description,
						...(result.skill.whenToUse === undefined ? {} : { whenToUse: result.skill.whenToUse }),
						content: frontmatterBody(content),
					});
					sendJson(res, 200, { ok: true, skill: result.skill, bytes: result.bytes, lint: lintResultBody(lint) });
				}),
			}),
		'skill-catalog: POST /skills/validate',
	);

	ctx.effect(
		() =>
			ctx.webServer.register({
				kind: 'exact',
				path: CONTENT_PATH,
				handler: route(async (req, res) => {
					if (req.method !== 'GET') {
						sendMethodNotAllowed(res, 'GET');
						return;
					}
					const url = new URL(req.url ?? '/', 'http://localhost');
					const requested = url.searchParams.get('name');
					if (requested === null || requested === '') {
						sendJson(res, 400, { ok: false, code: 'invalid-payload', field: 'name' });
						return;
					}
					const result = await store.read(requested);
					if (!result.ok) {
						sendJson(res, result.code === 'not-found' ? 404 : result.code === 'too-large' ? 413 : 500, { ok: false, code: result.code });
						return;
					}
					sendJson(res, 200, { ok: true, name: result.name, path: result.path, content: result.content, size: result.size });
				}),
			}),
		'skill-catalog: GET /skills/content',
	);

	ctx.effect(
		() =>
			ctx.webServer.register({
				kind: 'prefix',
				path: SKILLS_PATH,
				handler: route(async (req, res) => {
					const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
					const suffix = pathname.slice(`${SKILLS_PATH}/`.length);
					if (req.method === 'POST' && suffix.endsWith('/state')) {
						const raw = suffix.slice(0, -'/state'.length);
						if (raw === '' || raw.includes('/')) {
							sendJson(res, 400, { ok: false, code: 'invalid-payload', field: 'name' });
							return;
						}
						let requestedState;
						try {
							requestedState = decodeURIComponent(raw);
						} catch {
							sendJson(res, 400, { ok: false, code: 'invalid-payload', field: 'name' });
							return;
						}
						const body = await readJsonBody(req);
						if (!body.ok) {
							sendJson(res, body.status, { ok: false, code: body.code, message: body.message });
							return;
						}
						const enabled = body.value?.enabled;
						if (typeof enabled !== 'boolean') {
							sendJson(res, 400, { ok: false, code: 'invalid-payload', field: 'enabled' });
							return;
						}
						const toggled = await store.setEnabled(requestedState, enabled);
						if (!toggled.ok) {
							const status =
								toggled.code === 'not-found'
									? 404
									: toggled.code === 'not-editable' || toggled.code === 'unsafe-target' || toggled.code === 'exists'
										? 409
										: toggled.code === 'invalid-name'
											? 400
											: 500;
							sendJson(res, status, {
								ok: false,
								code: toggled.code,
								...(toggled.message === undefined ? {} : { message: toggled.message }),
							});
							return;
						}
						sendJson(res, 200, {
							ok: true,
							name: toggled.name,
							disabled: toggled.disabled,
							changed: toggled.changed,
							format: toggled.format,
							path: toggled.path,
						});
						return;
					}
					if (req.method !== 'DELETE') {
						sendMethodNotAllowed(res, 'DELETE, POST');
						return;
					}
					if (suffix === '' || suffix.includes('/')) {
						sendJson(res, 400, { ok: false, code: 'invalid-payload', field: 'name' });
						return;
					}
					let requested;
					try {
						requested = decodeURIComponent(suffix);
					} catch {
						sendJson(res, 400, { ok: false, code: 'invalid-payload', field: 'name' });
						return;
					}
					const result = await store.remove(requested);
					if (!result.ok) {
						const status =
							result.code === 'not-found'
								? 404
								: result.code === 'not-editable' || result.code === 'unsafe-target'
									? 409
									: result.code === 'invalid-name'
										? 400
										: 500;
						sendJson(res, status, { ok: false, code: result.code });
						return;
					}
					sendJson(res, 200, { ok: true, name: result.name, format: result.format, path: result.path, shadows: result.shadows });
				}),
			}),
		'skill-catalog: DELETE /skills/:name',
	);

	ctx.effect(
		() =>
			ctx.webServer.register({
				kind: 'exact',
				path: USAGE_PATH,
				handler: route(async (req, res) => {
					if (req.method !== 'GET') {
						sendMethodNotAllowed(res, 'GET');
						return;
					}
					const [result, snapshot] = await Promise.all([usageIndex.aggregate(), store.scan()]);
					sendJson(res, 200, {
						ok: true,
						sessionsRoot: usageIndex.sessionsRoot,
						usage: result.usage,
						timeline: result.timeline,
						scannedFiles: result.scannedFiles,
						skippedFiles: result.skippedFiles,
						truncated: result.truncated,
						failedFiles: result.failedFiles,
						decodeError: result.decodeError,
						hasZstd: usageIndex.hasZstd,
						totalCalls: result.totalCalls,
						modelCalls: result.modelCalls,
						userCalls: result.userCalls,
						sessionsWithSkills: result.sessionsWithSkills,
						firstTime: result.firstTime,
						lastTime: result.lastTime,
						unused: unusedNames(snapshot.skills, result.usage),
					});
				}),
			}),
		'skill-catalog: GET /usage',
	);

	ctx.effect(
		() =>
			ctx.webServer.register({
				kind: 'exact',
				path: UNPACK_PATH,
				handler: route(async (req, res) => {
					if (req.method !== 'POST') {
						sendMethodNotAllowed(res, 'POST');
						return;
					}
					const body = await readBinaryBody(req, MAX_UNPACK_BYTES);
					if (!body.ok) {
						sendJson(res, body.status, { ok: false, code: body.code, message: body.message });
						return;
					}
					let archive;
					try {
						archive = readZipArchive(body.value);
					} catch (error) {
						sendJson(res, error instanceof ZipError ? 422 : 500, {
							ok: false,
							code: error instanceof ZipError ? error.code : 'invalid-zip',
							message: error instanceof Error ? error.message : String(error),
						});
						return;
					}
					const unpacked = unpackFiles(archive);
					if (!unpacked.ok) {
						sendJson(res, unpacked.status, { ok: false, code: unpacked.code, message: unpacked.message });
						return;
					}
					const result = validateSkillDirectory(unpacked.files);
					if (!result.ok) {
						sendJson(res, 200, {
							ok: false,
							reason: result.reason,
							...(result.field === undefined ? {} : { field: result.field }),
							...(result.message === undefined ? {} : { message: result.message }),
						});
						return;
					}
					sendJson(res, 200, {
						ok: true,
						files: result.files,
						bytes: result.bytes,
						skill: result.skill,
						lint: lintResultBody(result.lint),
					});
				}),
			}),
		'skill-catalog: POST /skills/unpack',
	);

	ctx.effect(
		() =>
			ctx.webServer.register({
				kind: 'exact',
				path: MARKET_PATH,
				handler: route(async (req, res) => {
					if (req.method === 'GET') {
						const url = new URL(req.url ?? '/', 'http://localhost');
						const source = url.searchParams.get('source') ?? DEFAULT_MARKET_SOURCE;
						const search = url.searchParams.get('q') ?? '';
						try {
							const listing = await market.list(source, { search });
							sendJson(res, 200, { ok: true, defaultSource: DEFAULT_MARKET_SOURCE, ...listing });
						} catch (error) {
							sendMarketError(res, error);
						}
						return;
					}
					if (req.method === 'POST') {
						const body = await readJsonBody(req);
						if (!body.ok) {
							sendJson(res, body.status, { ok: false, code: body.code, message: body.message });
							return;
						}
						const source = body.value?.source ?? DEFAULT_MARKET_SOURCE;
						const path = body.value?.path;
						const overwrite = body.value?.overwrite === true;
						try {
							const bundle = await market.files(source, path);
							const validation = validateSkillDirectory(bundle.files);
							if (!validation.ok) {
								sendJson(res, 422, { ok: false, code: 'invalid-skill', ...validation });
								return;
							}
							const installed = await store.installDirectory({ files: validation.files, overwrite });
							if (!installed.ok) {
								const status = installed.code === 'exists' || installed.code === 'unsafe-target' ? 409 : 500;
								sendJson(res, status, { ok: false, ...installed });
								return;
							}
							sendJson(res, 201, {
								ok: true,
								skill: installed.skill,
								replaced: installed.replaced,
								shadows: installed.shadows,
								source: bundle.source,
								path: bundle.path,
							});
						} catch (error) {
							sendMarketError(res, error);
						}
						return;
					}
					sendMethodNotAllowed(res, 'GET, POST');
				}),
			}),
		'skill-catalog: GET/POST /market',
	);

	/**
	 * @param {import('node:http').IncomingMessage} req
	 * @param {import('node:http').ServerResponse} res
	 */
	async function handleInstall(req, res) {
		const body = await readJsonBody(req);
		if (!body.ok) {
			sendJson(res, body.status, { ok: false, code: body.code, message: body.message });
			return;
		}
		const content = body.value?.content;
		const files = body.value?.files;
		const overwrite = body.value?.overwrite === true;

		let result;
		if (Array.isArray(files)) {
			result = await store.installDirectory({ files, overwrite });
		} else {
			if (typeof content !== 'string') {
				sendJson(res, 400, { ok: false, code: 'invalid-payload', field: 'content' });
				return;
			}
			result = await store.install({ content, overwrite });
		}

		if (result.ok) {
			sendJson(res, 201, { ok: true, skill: result.skill, replaced: result.replaced, shadows: result.shadows });
			return;
		}
		const status =
			result.code === 'exists'
				? 409
				: result.code === 'unsafe-target'
					? 409
					: result.code === 'invalid-skill'
						? result.reason === 'too-large'
							? 413
							: 422
						: 500;
		sendJson(res, status, { ok: false, ...result });
	}
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(res, status, payload) {
	const body = JSON.stringify(payload);
	res.statusCode = status;
	res.setHeader('content-type', 'application/json; charset=utf-8');
	res.setHeader('cache-control', 'no-store');
	res.setHeader('content-length', Buffer.byteLength(body));
	res.end(body);
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {string} allow
 */
function sendMethodNotAllowed(res, allow) {
	res.statusCode = 405;
	res.setHeader('allow', allow);
	res.setHeader('cache-control', 'no-store');
	res.end();
}

/**
 * Read a bounded JSON body. Oversized bodies are drained rather than
 * destroyed so the 413 response can still reach the browser.
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<{ ok: true, value: any } | { ok: false, status: number, code: string, message?: string }>}
 */
async function readJsonBody(req) {
	const contentType = String(req.headers['content-type'] ?? '')
		.split(';')[0]
		.trim()
		.toLowerCase();
	if (contentType !== 'application/json') {
		return { ok: false, status: 415, code: 'unsupported-media-type', message: 'content-type must be application/json' };
	}
	const declared = Number(req.headers['content-length'] ?? '');
	if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
		drain(req);
		return { ok: false, status: 413, code: 'body-too-large' };
	}

	const chunks = [];
	let size = 0;
	let overflow = false;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > MAX_BODY_BYTES) {
			overflow = true;
			chunks.length = 0;
			continue;
		}
		if (!overflow) {
			chunks.push(chunk);
		}
	}
	if (overflow) {
		return { ok: false, status: 413, code: 'body-too-large' };
	}
	const text = Buffer.concat(chunks).toString('utf8');
	if (text.trim() === '') {
		return { ok: false, status: 400, code: 'empty-body' };
	}
	try {
		return { ok: true, value: JSON.parse(text) };
	} catch {
		return { ok: false, status: 400, code: 'invalid-json' };
	}
}

/**
 * @param {import('node:http').IncomingMessage} req
 */
function drain(req) {
	req.resume();
}

/**
 * Wire shape for one skill's lint result.
 *
 * @param {{ hints: any[], catalogLine: string, descriptionLength: number, bodyLength: number }} lint
 * @returns {{ hints: any[], catalogLine: string, descriptionLength: number, bodyLength: number }}
 */
function lintResultBody(lint) {
	return {
		hints: lint.hints,
		catalogLine: lint.catalogLine,
		descriptionLength: lint.descriptionLength,
		bodyLength: lint.bodyLength,
	};
}

/**
 * Installed skills with no recorded load. Bundled and read-only entries are
 * included: "never loaded" is a fact about the catalog, not about ownership.
 *
 * @param {{ name: string, invalid?: boolean }[]} skills
 * @param {Record<string, { calls: number }>} usage
 * @returns {string[]}
 */
function unusedNames(skills, usage) {
	const out = [];
	for (const skill of skills) {
		if (skill.invalid === true || skill.disabled === true) {
			continue;
		}
		const entry = usage[skill.name];
		if (entry === undefined || entry.calls <= 0) {
			out.push(skill.name);
		}
	}
	return out;
}

/** Archive entries that are never part of a skill. */
const UNPACK_SKIP_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '__MACOSX']);

/**
 * Flatten a zip archive into the `{ path, content | base64 }` shape the store
 * installs, stripping the single top-level folder GitHub-style archives wrap
 * everything in.
 *
 * @param {import('./lib/zip-reader.js').ZipArchive} archive
 * @returns {{ ok: true, files: { path: string, content?: string, base64?: string }[] }
 *   | { ok: false, status: number, code: string, message: string }}
 */
function unpackFiles(archive) {
	const entries = archive.entries.filter((entry) => !entry.directory);
	if (entries.length === 0) {
		return { ok: false, status: 422, code: 'empty-archive', message: 'the archive contains no files' };
	}
	const prefix = archiveRootPrefix(entries);
	/** @type {{ path: string, content?: string, base64?: string }[]} */
	const files = [];
	let total = 0;
	for (const entry of entries) {
		const stripped = prefix !== '' && entry.name.startsWith(prefix) ? entry.name.slice(prefix.length) : entry.name;
		const path = stripped.replace(/\\/g, '/').replace(/^\/+/, '');
		if (path === '') {
			continue;
		}
		const segments = path.split('/');
		if (segments.includes('..') || segments.some((segment) => segment === '' || segment === '.')) {
			return { ok: false, status: 422, code: 'invalid-zip', message: `"${path}" escapes the archive root` };
		}
		const base = segments[segments.length - 1] ?? '';
		if (UNPACK_SKIP_NAMES.has(base) || segments.some((segment) => segment === '__MACOSX')) {
			continue;
		}
		let buffer;
		try {
			buffer = archive.read(entry.name);
		} catch (error) {
			return {
				ok: false,
				status: 422,
				code: error instanceof ZipError ? error.code : 'invalid-zip',
				message: error instanceof Error ? error.message : String(error),
			};
		}
		total += buffer.length;
		if (total > MAX_SKILL_DIRECTORY_BYTES) {
			return {
				ok: false,
				status: 413,
				code: 'directory-too-large',
				message: `the archive expands past ${MAX_SKILL_DIRECTORY_BYTES} bytes`,
			};
		}
		const decoded = decodeText(buffer);
		files.push(decoded.ok ? { path, content: decoded.text } : { path, base64: buffer.toString('base64') });
	}
	if (files.length === 0) {
		return { ok: false, status: 422, code: 'empty-archive', message: 'the archive contains no usable files' };
	}
	return { ok: true, files };
}

/**
 * Strip the `<repo>-<branch>/` wrapper GitHub adds, but never strip a folder
 * when the archive already has a SKILL.md at its root.
 *
 * @param {import('./lib/zip-reader.js').ZipEntry[]} entries
 * @returns {string}
 */
function archiveRootPrefix(entries) {
	if (entries.some((entry) => entry.name.toLowerCase() === 'skill.md')) {
		return '';
	}
	const first = entries[0]?.name ?? '';
	const slash = first.indexOf('/');
	if (slash <= 0) {
		return '';
	}
	const prefix = first.slice(0, slash + 1);
	return entries.every((entry) => entry.name.startsWith(prefix)) ? prefix : '';
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {unknown} error
 */
function sendMarketError(res, error) {
	if (!(error instanceof MarketError)) {
		sendJson(res, 500, {
			ok: false,
			code: 'internal',
			message: error instanceof Error ? error.message : String(error),
		});
		return;
	}
	const status =
		error.code === 'invalid-source' || error.code === 'invalid-path'
			? 400
			: error.code === 'not-found'
				? 404
				: error.code === 'archive-too-large' || error.code === 'directory-too-large'
					? 413
					: error.code === 'network-error' || error.code === 'unavailable'
						? 502
						: 422;
	sendJson(res, status, { ok: false, code: error.code, message: error.message });
}

/**
 * Read a raw zip upload. Only zip content types are accepted, and the body is
 * drained on overflow so the 413 response still reaches the browser.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {number} limit
 * @returns {Promise<{ ok: true, value: Buffer } | { ok: false, status: number, code: string, message?: string }>}
 */
async function readBinaryBody(req, limit) {
	const contentType = String(req.headers['content-type'] ?? '')
		.split(';')[0]
		.trim()
		.toLowerCase();
	if (!['application/zip', 'application/x-zip-compressed', 'application/octet-stream'].includes(contentType)) {
		return { ok: false, status: 415, code: 'unsupported-media-type', message: 'content-type must be application/zip' };
	}
	/** @type {Buffer[]} */
	const chunks = [];
	let size = 0;
	let overflow = false;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > limit) {
			overflow = true;
			chunks.length = 0;
			continue;
		}
		if (!overflow) {
			chunks.push(chunk);
		}
	}
	if (overflow) {
		return { ok: false, status: 413, code: 'body-too-large', message: `the archive is larger than ${limit} bytes` };
	}
	if (size === 0) {
		return { ok: false, status: 400, code: 'empty-body' };
	}
	return { ok: true, value: Buffer.concat(chunks, size) };
}
