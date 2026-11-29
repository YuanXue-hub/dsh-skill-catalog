/**
 * Browse and download skills from a GitHub-hosted catalog.
 *
 * There is no DSH-native skill registry, so the catalog is defined as "a GitHub
 * repository that stores skills as folders": every directory with a `SKILL.md`
 * at its root is one installable skill. The official Anthropic repository
 * (`anthropics/skills`) is the default, and any `owner/repo` works — which is
 * how most public skill catalogs are published.
 *
 * The whole repository is fetched once as the source archive GitHub generates
 * (`codeload.github.com`), which needs no token and no API rate limit; listings
 * read that archive's central directory and installations read entries from the
 * same cached buffer. Archives are cached in memory for a short time so a list
 * followed by an install does not download twice.
 *
 * @module dsh-skill-catalog/lib/skill-market
 */

import { request as httpsRequest } from 'node:https';
import { basename } from 'node:path';

import { MAX_SKILL_DIRECTORY_BYTES, MAX_SKILL_DIRECTORY_FILES, isSkillName, peekSkillMetadata } from './skill-file.js';
import { ZipError, decodeText, readZipArchive } from './zip-reader.js';

/** The catalog used when the caller names no source. */
export const DEFAULT_MARKET_SOURCE = 'anthropics/skills';

/** ModelScope's skills center, addressed by the literal source `modelscope`. */
export const MODELSCOPE_SOURCE = 'modelscope';
const MODELSCOPE_SKILLS_URL = 'https://www.modelscope.cn/skills';
const MODELSCOPE_SEARCH_URL = 'https://www.modelscope.cn/openapi/v1/skills';

/** How many ModelScope entries one request loads (their maximum is 100). */
const MODELSCOPE_PAGE_SIZE = 60;

/** Branches tried, in order, when a source names no ref. */
const DEFAULT_BRANCHES = ['main', 'master'];

/** Inactivity timeout for one archive download. */
const REQUEST_TIMEOUT_MS = 60_000;

/** Upper bound for one repository archive download. */
export const MAX_ARCHIVE_DOWNLOAD_BYTES = 32 * 1024 * 1024;

/** Archive cache lifetime and size. */
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 4;

/** Files the store never writes, skipped on extraction. */
const FORBIDDEN_ENTRY_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

export class MarketError extends Error {
	/**
	 * @param {string} code
	 * @param {string} message
	 */
	constructor(code, message) {
		super(message);
		this.name = 'MarketError';
		this.code = code;
	}
}

/**
 * Accept `owner/repo`, `owner/repo@ref`, `owner/repo#ref` or a GitHub URL, and
 * return the parts the downloader needs. Returns null for anything else so the
 * route can answer 400 without attempting a network request.
 *
 * @param {unknown} input
 * @returns {{ owner: string, repo: string, ref?: string } | null}
 */
export function parseGithubSource(input) {
	if (typeof input !== 'string') {
		return null;
	}
	let text = input.trim();
	if (text === '') {
		return null;
	}
	// Accept a full GitHub URL, with or without `/tree/<ref>`.
	const url = /^https?:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)(?:\/tree\/([^/?#]+))?\/?(?:[?#].*)?$/i.exec(text);
	if (url !== null) {
		text = `${url[1]}/${url[2]}` + (url[3] === undefined ? '' : `@${url[3]}`);
	}
	text = text.replace(/\.git$/i, '');
	const match = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]{1,100})(?:[@#]([A-Za-z0-9._/-]{1,100}))?$/.exec(text);
	if (match === null) {
		return null;
	}
	const owner = match[1];
	const repo = match[2];
	const ref = match[3];
	if (owner === '' || repo === '' || repo === '.' || repo === '..') {
		return null;
	}
	return ref === undefined ? { owner, repo } : { owner, repo, ref };
}

/**
 * Decide which catalog a source string names.
 *
 * `modelscope` (or a link to `modelscope.cn/skills`) selects ModelScope's skills
 * center; anything else is parsed as a GitHub repository.
 *
 * @param {unknown} input
 * @returns {{ kind: 'github', owner: string, repo: string, ref?: string } | { kind: 'modelscope' } | null}
 */
export function parseMarketSource(input) {
	if (typeof input !== 'string') {
		return null;
	}
	const text = input.trim();
	if (text === '') {
		return null;
	}
	if (/^(?:https?:\/\/)?(?:www\.)?modelscope\.(?:cn|com)(?:\/skills)?\/?$/i.test(text) || /^modelscope(?:\.cn)?$/i.test(text)) {
		return { kind: 'modelscope' };
	}
	const github = parseGithubSource(text);
	return github === null ? null : { kind: 'github', ...github };
}

/**
 * Build a market client over one cache.
 *
 * @param {{ fetchImpl?: typeof fetch, maxArchiveBytes?: number, cacheTtlMs?: number, cacheMaxEntries?: number }} [options]
 * @returns {{ list: (source: unknown) => Promise<MarketListing>, files: (source: unknown, dir: unknown) => Promise<MarketSkillFiles> }}
 */
export function createSkillMarket(options = {}) {
	const fetchImpl = options.fetchImpl;
	const downloadImpl = options.downloadImpl;
	const maxArchiveBytes = options.maxArchiveBytes ?? MAX_ARCHIVE_DOWNLOAD_BYTES;
	const cacheTtlMs = options.cacheTtlMs ?? CACHE_TTL_MS;
	const cacheMaxEntries = options.cacheMaxEntries ?? CACHE_MAX_ENTRIES;

	/** @type {Map<string, MarketArchive>} */
	const cache = new Map();

	/**
	 * @param {unknown} input
	 * @returns {{ owner: string, repo: string, ref?: string }}
	 */
	function requireMarketSource(input) {
		const parsed = parseMarketSource(input);
		if (parsed === null) {
			throw new MarketError('invalid-source', 'expected "owner/repo", "modelscope", or a GitHub/ModelScope URL');
		}
		return parsed;
	}

	function requireGithubSource(input) {
		const parsed = parseGithubSource(input);
		if (parsed === null) {
			throw new MarketError('invalid-source', 'expected "owner/repo", optionally "@ref" or "#ref"');
		}
		return parsed;
	}

	/**
	 * Download (or reuse) the repository archive.
	 *
	 * @param {{ owner: string, repo: string, ref?: string }} source
	 * @returns {Promise<MarketArchive>}
	 */
	/**
	 * Fetch one URL as a capped buffer.
	 *
	 * A caller-supplied `fetchImpl` keeps the tests hermetic; otherwise the
	 * native client is used because it can pin IPv4 (see `downloadNative`).
	 *
	 * @param {string} url
	 * @returns {Promise<{ status: number, ok: boolean, buffer: Buffer }>}
	 */
	async function download(url) {
		if (downloadImpl !== undefined) {
			return downloadImpl(url, maxArchiveBytes);
		}
		if (fetchImpl !== undefined) {
			const response = await fetchImpl(url, {
				redirect: 'follow',
				headers: { 'user-agent': 'dsh-skill-catalog', accept: 'application/zip' },
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
			if (!response.ok) {
				return { status: response.status, ok: false, buffer: Buffer.alloc(0) };
			}
			return { status: response.status, ok: true, buffer: await readCapped(response, maxArchiveBytes) };
		}
		if (typeof httpsRequest !== 'function') {
			throw new MarketError('unavailable', 'this runtime cannot download archives');
		}
		return downloadNative(url, maxArchiveBytes, REQUEST_TIMEOUT_MS);
	}

	async function loadArchive(source) {
		const branches = source.ref === undefined ? DEFAULT_BRANCHES : [source.ref];
		let lastError;
		for (const ref of branches) {
			const key = `${source.owner}/${source.repo}@${ref}`;
			const hit = cache.get(key);
			if (hit !== undefined && Date.now() - hit.fetchedAt < cacheTtlMs) {
				return hit;
			}
			const url = `https://codeload.github.com/${source.owner}/${source.repo}/zip/refs/heads/${encodeURIComponent(ref)}`;
			let result;
			try {
				result = await download(url);
			} catch (error) {
				lastError = error instanceof MarketError ? error : new MarketError('network-error', `could not reach GitHub: ${error instanceof Error ? error.message : String(error)}`);
				continue;
			}
			if (result.status === 404) {
				lastError = new MarketError('not-found', `"${source.owner}/${source.repo}" has no branch "${ref}"`);
				continue;
			}
			if (!result.ok) {
				lastError = new MarketError('network-error', `GitHub answered ${result.status}`);
				continue;
			}
			const buffer = result.buffer;
			/** @type {import('./zip-reader.js').ZipArchive} */
			let archive;
			try {
				archive = readZipArchive(buffer);
			} catch (error) {
				lastError =
					error instanceof ZipError
						? new MarketError(error.code, error.message)
						: new MarketError('invalid-zip', error instanceof Error ? error.message : String(error));
				continue;
			}
			/** @type {MarketArchive} */
			const record = {
				owner: source.owner,
				repo: source.repo,
				ref,
				url: `https://github.com/${source.owner}/${source.repo}`,
				bytes: buffer.length,
				archive,
				fetchedAt: Date.now(),
			};
			// Keep the most recent downloads only; the cache is a convenience,
			// never a correctness requirement.
			cache.set(key, record);
			while (cache.size > cacheMaxEntries) {
				const oldest = cache.keys().next().value;
				if (oldest === undefined) {
					break;
				}
				cache.delete(oldest);
			}
			return record;
		}
		throw lastError ?? new MarketError('not-found', `"${source.owner}/${source.repo}" could not be downloaded`);
	}

	/**
	 * @param {unknown} sourceInput
	 * @returns {Promise<MarketListing>}
	 */
	async function list(sourceInput, options = {}) {
		const source = requireMarketSource(sourceInput);
		if (source.kind === 'modelscope') {
			return listModelscope(options);
		}
		return listGithub(source);
	}

	async function listGithub(source) {
		const record = await loadArchive(source);
		const files = archiveFiles(record.archive);
		const prefix = rootPrefix(files);

		/** @type {SkillCandidate[]} */
		const candidates = [];
		for (const entry of files) {
			if (!entry.name.toLowerCase().endsWith('/skill.md')) {
				continue;
			}
			const dir = entry.name.slice(prefix.length).split('/').slice(0, -1).join('/');
			if (dir === '') {
				continue;
			}
			candidates.push({ dir, document: entry.name });
		}
		// A SKILL.md nested inside another skill (examples/, tests/) is part of
		// the outer skill, not a catalog entry of its own.
		candidates.sort((left, right) => left.dir.split('/').length - right.dir.split('/').length || left.dir.localeCompare(right.dir));
		const roots = [];
		for (const candidate of candidates) {
			if (roots.some((root) => candidate.dir === root || candidate.dir.startsWith(`${root}/`))) {
				continue;
			}
			roots.push(candidate.dir);
		}

		/** @type {MarketSkill[]} */
		const skills = [];
		for (const dir of roots) {
			const base = `${prefix}${dir}/`;
			const members = files.filter((entry) => entry.name.startsWith(base));
			let bytes = 0;
			for (const member of members) {
				bytes += member.size;
			}
			const documentName = members.find((entry) => entry.name.toLowerCase() === `${base}skill.md`.toLowerCase())?.name;
			let skillName = dir.split('/').pop() ?? dir;
			let description;
			let valid = isSkillName(skillName);
			if (documentName !== undefined) {
				try {
					const decoded = decodeText(record.archive.read(documentName));
					if (decoded.ok) {
						const meta = peekSkillMetadata(decoded.text);
						if (meta.name !== undefined && isSkillName(meta.name)) {
							skillName = meta.name;
							valid = true;
						}
						description = meta.description;
					}
				} catch {
					valid = false;
				}
			} else {
				valid = false;
			}
			if (members.length > MAX_SKILL_DIRECTORY_FILES) {
				valid = false;
			}
			skills.push({
				name: skillName,
				path: dir,
				...(description === undefined ? {} : { description }),
				files: members.length,
				bytes,
				valid,
				oversized: bytes > MAX_SKILL_DIRECTORY_BYTES,
			});
		}
		skills.sort((left, right) => left.name.localeCompare(right.name));

		return {
			source: { kind: 'github', owner: record.owner, repo: record.repo, ref: record.ref, url: record.url },
			archive: { bytes: record.bytes, entries: record.archive.entryCount },
			skills,
		};
	}

	/**
	 * Read one skill directory out of the (cached) repository archive.
	 *
	 * @param {unknown} sourceInput
	 * @param {unknown} dirInput
	 * @returns {Promise<MarketSkillFiles>}
	 */
	async function files(sourceInput, dirInput) {
		const source = requireMarketSource(sourceInput);
		if (source.kind === 'modelscope') {
			return filesModelscope(dirInput);
		}
		return filesGithub(source, dirInput);
	}

	async function filesGithub(source, dirInput) {
		const dir = typeof dirInput === 'string' ? dirInput.trim().replace(/^\/+|\/+$/g, '') : '';
		if (dir === '' || dir.split('/').includes('..')) {
			throw new MarketError('invalid-path', 'a skill path such as "skills/my-skill" is required');
		}
		const record = await loadArchive(source);
		const all = archiveFiles(record.archive);
		const prefix = rootPrefix(all);
		const base = `${prefix}${dir}/`;
		const members = all.filter((entry) => entry.name.startsWith(base));
		if (members.length === 0) {
			throw new MarketError('not-found', `"${dir}" is not in this repository`);
		}

		const collected = collectFiles(record.archive, base);
		if (collected.files.length === 0) {
			throw new MarketError('not-found', `"${dir}" has no files`);
		}
		return {
			source: { kind: 'github', owner: record.owner, repo: record.repo, ref: record.ref, url: record.url },
			path: dir,
			files: collected.files,
			totalBytes: collected.totalBytes,
		};
	}

	/**
	 * Read one directory of an archive as skill files.
	 *
	 * @param {import('./zip-reader.js').ZipArchive} archive
	 * @param {string} base prefix every member of the directory starts with
	 * @returns {{ files: { path: string, content?: string, base64?: string }[], totalBytes: number }}
	 */
	function collectFiles(archive, base) {
		/** @type {{ path: string, content?: string, base64?: string }[]} */
		const out = [];
		let total = 0;
		for (const member of archiveFiles(archive)) {
			if (!member.name.startsWith(base)) {
				continue;
			}
			const path = member.name.slice(base.length);
			const name = path.split('/').pop() ?? '';
			if (path === '' || name === '' || FORBIDDEN_ENTRY_NAMES.has(name)) {
				continue;
			}
			// `..` can never appear in an accepted zip entry, but an archive from
			// elsewhere is still untrusted input.
			if (path.split('/').includes('..')) {
				throw new MarketError('invalid-path', `"${path}" escapes the skill directory`);
			}
			let bytes;
			try {
				bytes = archive.read(member.name);
			} catch (error) {
				throw error instanceof ZipError ? new MarketError(error.code, error.message) : new MarketError('invalid-zip', String(error));
			}
			total += bytes.length;
			if (total > MAX_SKILL_DIRECTORY_BYTES) {
				throw new MarketError('directory-too-large', `the skill is larger than ${MAX_SKILL_DIRECTORY_BYTES} bytes`);
			}
			const decoded = decodeText(bytes);
			out.push(decoded.ok ? { path, content: decoded.text } : { path, base64: bytes.toString('base64') });
		}
		return { files: out, totalBytes: total };
	}

	/**
	 * List the ModelScope skills center. Public entries need no token; the
	 * listing carries metadata only, so file counts and sizes appear after the
	 * archive is downloaded during installation.
	 *
	 * @param {{ search?: string, pageSize?: number }} [options]
	 * @returns {Promise<MarketListing>}
	 */
	async function listModelscope(options = {}) {
		const search = typeof options.search === 'string' ? options.search.trim() : '';
		const size = Math.min(Math.max(Number(options.pageSize) || MODELSCOPE_PAGE_SIZE, 1), 100);
		const url = `${MODELSCOPE_SEARCH_URL}?page_number=1&page_size=${size}` + (search === '' ? '' : `&search=${encodeURIComponent(search)}`);
		const result = await download(url);
		if (!result.ok) {
			throw new MarketError(result.status === 404 ? 'not-found' : 'network-error', `ModelScope answered ${result.status}`);
		}
		/** @type {any} */
		let payload;
		try {
			payload = JSON.parse(result.buffer.toString('utf8'));
		} catch {
			throw new MarketError('invalid-response', 'ModelScope returned malformed JSON');
		}
		const rows = Array.isArray(payload?.data?.skills) ? payload.data.skills : [];
		/** @type {MarketSkill[]} */
		const skills = [];
		for (const row of rows) {
			const id = typeof row?.id === 'string' ? row.id.trim() : '';
			const segment = id.split('/').pop() ?? '';
			if (id === '' || segment === '') {
				continue;
			}
			const label = typeof row?.display_name === 'string' && row.display_name !== '' ? row.display_name : segment;
			skills.push({
				name: label,
				path: id,
				...(typeof row?.description === 'string' && row.description !== '' ? { description: row.description } : {}),
				...(typeof row?.category === 'string' && row.category !== '' ? { category: row.category } : {}),
				...(typeof row?.downloads === 'number' ? { downloads: row.downloads } : {}),
				valid: isSkillName(segment),
				oversized: false,
			});
		}
		return {
			source: {
				kind: 'modelscope',
				url: MODELSCOPE_SKILLS_URL,
				search,
				total: typeof payload?.data?.total === 'number' ? payload.data.total : skills.length,
			},
			archive: null,
			skills,
		};
	}

	/**
	 * Download one ModelScope skill as a zip and read its files.
	 *
	 * @param {unknown} dirInput
	 * @returns {Promise<MarketSkillFiles>}
	 */
	async function filesModelscope(dirInput) {
		const id = typeof dirInput === 'string' ? dirInput.trim().replace(/^\/+|\/+$/g, '') : '';
		const segments = id.split('/');
		if (
			segments.length !== 2 ||
			!/^@?[A-Za-z0-9._-]{1,100}$/.test(segments[0]) ||
			!/^[A-Za-z0-9._-]{1,100}$/.test(segments[1])
		) {
			throw new MarketError('invalid-path', 'a skill id such as "@owner/name" is required');
		}
		const url = `${MODELSCOPE_SKILLS_URL}/${segments.map((segment) => encodeURIComponent(segment)).join('/')}/archive/zip/master`;
		const result = await download(url);
		if (result.status === 404) {
			throw new MarketError('not-found', `"${id}" is not in the ModelScope skills center`);
		}
		if (!result.ok) {
			throw new MarketError('network-error', `ModelScope answered ${result.status}`);
		}
		/** @type {import('./zip-reader.js').ZipArchive} */
		let archive;
		try {
			archive = readZipArchive(result.buffer);
		} catch (error) {
			throw error instanceof ZipError ? new MarketError(error.code, error.message) : new MarketError('invalid-zip', error instanceof Error ? error.message : String(error));
		}
		const prefix = rootPrefix(archiveFiles(archive));
		const collected = collectFiles(archive, prefix);
		if (collected.files.length === 0) {
			throw new MarketError('not-found', `"${id}" has no files`);
		}
		return {
			source: { kind: 'modelscope', url: `${MODELSCOPE_SKILLS_URL}/${id}` },
			path: id,
			files: collected.files,
			totalBytes: collected.totalBytes,
		};
	}

	return { list, files };
}

/**
 * Read a response body with a hard cap so a hostile or mistaken source cannot
 * exhaust memory before the zip reader even sees the bytes.
 *
 * @param {Response} response
 * @param {number} limit
 * @returns {Promise<Buffer>}
 */
/**
 * Download a URL over a native HTTPS connection pinned to IPv4.
 *
 * Node's built-in fetch (undici) prefers whichever address family connects
 * first; on networks where IPv6 is reachable but slow this stalls multi-megabyte
 * archives for minutes. Pinning IPv4 is what makes the default catalog usable.
 *
 * @param {string} url
 * @param {number} limit
 * @param {number} timeoutMs
 * @returns {Promise<{ status: number, ok: boolean, buffer: Buffer }>}
 */
function downloadNative(url, limit, timeoutMs, redirects = 0) {
	return new Promise((resolve, reject) => {
		const request = httpsRequest(
			url,
			{ family: 4, headers: { 'user-agent': 'dsh-skill-catalog', accept: 'application/zip' } },
			(response) => {
				const status = response.statusCode ?? 0;
				const location = response.headers.location;
				if (status >= 300 && status < 400 && typeof location === 'string' && redirects < 3) {
					response.resume();
					downloadNative(new URL(location, url).toString(), limit, timeoutMs, redirects + 1).then(resolve, reject);
					return;
				}
				const declared = Number(response.headers['content-length'] ?? '');
				if (Number.isFinite(declared) && declared > limit) {
					response.destroy();
					reject(new MarketError('archive-too-large', `the archive is larger than ${limit} bytes`));
					return;
				}
				/** @type {Buffer[]} */
				const chunks = [];
				let size = 0;
				response.on('data', (chunk) => {
					size += chunk.length;
					if (size > limit) {
						response.destroy();
						reject(new MarketError('archive-too-large', `the archive is larger than ${limit} bytes`));
						return;
					}
					chunks.push(Buffer.from(chunk));
				});
				response.on('end', () => resolve({ status, ok: status >= 200 && status < 300, buffer: Buffer.concat(chunks, size) }));
				response.on('error', reject);
			},
		);
		request.setTimeout(timeoutMs, () => request.destroy(new Error('timed out')));
		request.on('error', reject);
		request.end();
	});
}

async function readCapped(response, limit) {
	const declared = Number(response.headers.get('content-length') ?? '');
	if (Number.isFinite(declared) && declared > limit) {
		throw new MarketError('archive-too-large', `the archive is larger than ${limit} bytes`);
	}
	if (response.body === null) {
		const buffer = Buffer.from(await response.arrayBuffer());
		if (buffer.length > limit) {
			throw new MarketError('archive-too-large', `the archive is larger than ${limit} bytes`);
		}
		return buffer;
	}
	/** @type {Buffer[]} */
	const chunks = [];
	let size = 0;
	for await (const chunk of response.body) {
		size += chunk.length;
		if (size > limit) {
			throw new MarketError('archive-too-large', `the archive is larger than ${limit} bytes`);
		}
		chunks.push(Buffer.from(chunk));
	}
	return Buffer.concat(chunks, size);
}

/**
 * @param {import('./zip-reader.js').ZipArchive} archive
 * @returns {import('./zip-reader.js').ZipEntry[]}
 */
function archiveFiles(archive) {
	return archive.entries.filter((entry) => !entry.directory);
}

/**
 * GitHub wraps every archive in `<repo>-<branch>/`; local archives may not.
 * Strip that wrapper only when every file shares it.
 *
 * @param {import('./zip-reader.js').ZipEntry[]} files
 * @returns {string}
 */
function rootPrefix(files) {
	const first = files[0]?.name;
	if (first === undefined) {
		return '';
	}
	const slash = first.indexOf('/');
	if (slash <= 0) {
		return '';
	}
	const prefix = first.slice(0, slash + 1);
	return files.every((entry) => entry.name.startsWith(prefix)) ? prefix : '';
}

/**
 * @typedef {object} SkillCandidate
 * @property {string} dir
 * @property {string} document
 */

/**
 * @typedef {object} MarketSkill
 * @property {string} name
 * @property {string} path
 * @property {string} [description]
 * @property {number} files
 * @property {number} bytes
 * @property {boolean} valid
 */

/**
 * @typedef {object} MarketListing
 * @property {{ kind: 'github', owner: string, repo: string, ref: string, url: string }} source
 * @property {{ bytes: number, entries: number }} archive
 * @property {MarketSkill[]} skills
 */

/**
 * @typedef {object} MarketSkillFiles
 * @property {{ kind: 'github', owner: string, repo: string, ref: string, url: string }} source
 * @property {string} path
 * @property {{ path: string, content?: string, base64?: string }[]} files
 * @property {number} totalBytes
 */

/**
 * @typedef {object} MarketArchive
 * @property {string} owner
 * @property {string} repo
 * @property {string} ref
 * @property {string} url
 * @property {number} bytes
 * @property {import('./zip-reader.js').ZipArchive} archive
 * @property {number} fetchedAt
 */
