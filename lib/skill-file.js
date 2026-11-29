/**
 * Parsing and validation for DeepSeek Harness skill documents.
 *
 * A skill file is Markdown with a YAML frontmatter block:
 *
 *   ---
 *   name: my-skill
 *   description: What this skill does and when to use it.
 *   ---
 *   Instructions for the model...
 *
 * The discovery code inside the harness (`@deepseek-ai/dsh-skill-filesystem`)
 * uses the full `yaml` package. This module implements the subset that a
 * well-formed skill actually needs (top-level keys, quoted/plain/block
 * scalars, comments) so the manager has no runtime dependencies and can
 * explain exactly why a document will be ignored.
 *
 * @module dsh-skill-catalog/lib/skill-file
 */

import { lintSkill } from './skill-lint.js';

/** Skill names must stay kebab-case so the harness can address them. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Upper bound for one skill document, in bytes. */
export const MAX_SKILL_FILE_BYTES = 512 * 1024;

/** Upper bound for the total payload of a multi-file skill directory. */
export const MAX_SKILL_DIRECTORY_BYTES = 8 * 1024 * 1024;

/** Hard cap on the number of files inside one skill directory. */
export const MAX_SKILL_DIRECTORY_FILES = 200;

/** The filename the harness looks for inside a directory-style skill. */
export const SKILL_DOCUMENT_NAME = 'SKILL.md';

/** Files that must never be written by an upload, even inside the target dir. */
const FORBIDDEN_ENTRY_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/** Paths (relative to the skill root) the harness treats as loadable scripts. */
const SCRIPT_PATH_PATTERN = /^(?:scripts?|bin)\//i;

const LEGACY_INVOCATION_KEYS = ['disableModelInvocation', 'modelInvocable', 'userInvocable'];

const TRUE_VALUES = new Set(['true', 'yes', 'on', '1']);
const FALSE_VALUES = new Set(['false', 'no', 'off', '0']);

/**
 * Whether `value` is a legal skill name.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSkillName(value) {
	return typeof value === 'string' && SKILL_NAME_PATTERN.test(value);
}

/**
 * Parse the frontmatter block of a skill document.
 *
 * Mirrors the harness parser: the very first line must be `---`, the block
 * ends at the next line that is exactly `---`, and the remainder is the body.
 *
 * @param {string} source
 * @returns {{ ok: true, data: Record<string, unknown>, body: string } | { ok: false, reason: string, message?: string }}
 */
export function parseFrontmatter(source) {
	const text = String(source ?? '');
	const lines = text.split('\n');
	const first = lines[0];
	if (first === undefined || stripCarriageReturn(first) !== '---') {
		return { ok: false, reason: 'missing-frontmatter', message: 'the file must start with a "---" line' };
	}
	let closing = -1;
	for (let index = 1; index < lines.length; index += 1) {
		if (stripCarriageReturn(lines[index]) === '---') {
			closing = index;
			break;
		}
	}
	if (closing < 0) {
		return { ok: false, reason: 'missing-frontmatter', message: 'the frontmatter block is never closed by a "---" line' };
	}
	const parsed = parseYamlSubset(lines.slice(1, closing).join('\n'));
	if (!parsed.ok) {
		return parsed;
	}
	return { ok: true, data: parsed.data, body: lines.slice(closing + 1).join('\n') };
}

/**
 * Validate a skill document the same way discovery does, and return the
 * normalized metadata the UI needs for a preview.
 *
 * @param {unknown} source
 * @returns {{ ok: true, skill: { name: string, description: string, whenToUse?: string, invocation: { modelInvocable: boolean, userInvocable: boolean }, bodyBytes: number }, bytes: number }
 *   | { ok: false, reason: string, field?: string, message?: string }}
 */
export function validateSkillDocument(source) {
	if (typeof source !== 'string') {
		return { ok: false, reason: 'invalid-content', message: 'content must be a string' };
	}
	const bytes = Buffer.byteLength(source, 'utf8');
	if (bytes > MAX_SKILL_FILE_BYTES) {
		return {
			ok: false,
			reason: 'too-large',
			message: `the document is ${bytes} bytes, the limit is ${MAX_SKILL_FILE_BYTES}`,
		};
	}
	const frontmatter = parseFrontmatter(source);
	if (!frontmatter.ok) {
		return frontmatter;
	}
	const data = frontmatter.data ?? {};

	for (const key of LEGACY_INVOCATION_KEYS) {
		if (Object.hasOwn(data, key)) {
			return {
				ok: false,
				reason: 'legacy-field',
				field: key,
				message: `"${key}" is a retired field, use "disable-model-invocation" and "user-invocable" instead`,
			};
		}
	}

	const name = data.name;
	if (typeof name !== 'string' || name.trim() === '') {
		return { ok: false, reason: 'missing-name', field: 'name' };
	}
	if (!isSkillName(name)) {
		return {
			ok: false,
			reason: 'invalid-name',
			field: 'name',
			message: 'the name must be kebab-case: lowercase letters, digits and single hyphens',
		};
	}

	const description = data.description;
	if (typeof description !== 'string' || description.trim() === '') {
		return { ok: false, reason: 'missing-description', field: 'description' };
	}

	let disableModelInvocation;
	let userInvocable;
	try {
		disableModelInvocation = readBoolean(data['disable-model-invocation'], 'disable-model-invocation');
		userInvocable = readBoolean(data['user-invocable'], 'user-invocable');
	} catch (error) {
		return {
			ok: false,
			reason: 'invalid-invocation',
			field: /user-invocable/.test(String(error?.message)) ? 'user-invocable' : 'disable-model-invocation',
			message: error instanceof Error ? error.message : String(error),
		};
	}

	const whenToUse = typeof data.whenToUse === 'string' && data.whenToUse.trim() !== '' ? data.whenToUse.trim() : undefined;

	return {
		ok: true,
		bytes,
		skill: {
			name,
			description: description.trim(),
			...(whenToUse === undefined ? {} : { whenToUse }),
			invocation: {
				modelInvocable: disableModelInvocation === true ? false : true,
				userInvocable: userInvocable === false ? false : true,
			},
			bodyBytes: Buffer.byteLength(frontmatter.body, 'utf8'),
		},
	};
}

/**
 * One file inside an uploaded skill directory.
 *
 * Text files carry UTF-8 `content`; binary assets (fonts, PDFs, images) carry
 * `base64` so a JSON payload can transport them unchanged.
 *
 * @typedef {{ path: string, content: string } | { path: string, base64: string }} SkillFile
 */

/**
 * Validate a skill *directory* payload: a list of relative paths with their
 * UTF-8 content. The directory must contain exactly one `SKILL.md` at its
 * root (case-insensitive), all other paths must stay inside the skill root,
 * and the total payload must stay under the size limit.
 *
 * The `SKILL.md` is then run through `validateSkillDocument`, so every rule
 * that applies to a single-file skill applies here too.
 *
 * @param {unknown} files
 * @returns {{ ok: true, files: SkillFile[], document: SkillFile, bytes: number, skill: any, lint: any }
 *   | { ok: false, reason: string, field?: string, message?: string }}
 */
export function validateSkillDirectory(files) {
	if (!Array.isArray(files)) {
		return { ok: false, reason: 'invalid-payload', field: 'files', message: 'files must be an array' };
	}
	if (files.length === 0) {
		return { ok: false, reason: 'empty-directory', field: 'files', message: 'the directory has no files' };
	}
	if (files.length > MAX_SKILL_DIRECTORY_FILES) {
		return {
			ok: false,
			reason: 'too-many-files',
			field: 'files',
			message: `the directory has ${files.length} files, the limit is ${MAX_SKILL_DIRECTORY_FILES}`,
		};
	}

	/** @type {SkillFile[]} */
	const normalized = [];
	let totalBytes = 0;
	/** @type {SkillFile | undefined} */
	let document;
	const seen = new Set();

	for (const entry of files) {
		if (entry === null || typeof entry !== 'object') {
			return { ok: false, reason: 'invalid-entry', field: 'files', message: 'each entry must be an object' };
		}
		const rawPath = entry.path;
		const content = entry.content;
		const base64 = entry.base64;
		if (typeof rawPath !== 'string' || rawPath.trim() === '') {
			return { ok: false, reason: 'invalid-entry', field: 'path', message: 'every file needs a relative path' };
		}
		if (typeof content !== 'string' && typeof base64 !== 'string') {
			return {
				ok: false,
				reason: 'invalid-entry',
				field: 'content',
				message: 'file content must be a string or base64 bytes',
			};
		}
		const path = normalizeSkillPath(rawPath);
		if (path === null) {
			return {
				ok: false,
				reason: 'invalid-path',
				field: 'path',
				message: `"${rawPath}" escapes the skill directory or is absolute`,
			};
		}
		const base = path.split('/').pop();
		if (base !== undefined && FORBIDDEN_ENTRY_NAMES.has(base)) {
			// Skip noise files the OS adds; they are never part of a skill.
			continue;
		}
		if (seen.has(path)) {
			return { ok: false, reason: 'duplicate-path', field: 'path', message: `"${path}" appears more than once` };
		}
		seen.add(path);
		/** @type {SkillFile} */
		let file;
		let bytes;
		if (typeof content === 'string') {
			bytes = Buffer.byteLength(content, 'utf8');
			file = { path, content };
		} else {
			const buffer = decodeBase64(base64);
			if (buffer === null) {
				return {
					ok: false,
					reason: 'invalid-entry',
					field: 'content',
					message: `"${path}" is not valid base64 data`,
				};
			}
			bytes = buffer.length;
			file = { path, base64 };
		}
		if (bytes > MAX_SKILL_FILE_BYTES) {
			return {
				ok: false,
				reason: 'file-too-large',
				field: 'path',
				message: `"${path}" is ${bytes} bytes, the per-file limit is ${MAX_SKILL_FILE_BYTES}`,
			};
		}
		totalBytes += bytes;
		if (totalBytes > MAX_SKILL_DIRECTORY_BYTES) {
			return {
				ok: false,
				reason: 'directory-too-large',
				message: `the directory is larger than ${MAX_SKILL_DIRECTORY_BYTES} bytes`,
			};
		}
		normalized.push(file);
		// Only a SKILL.md directly at the root counts as the skill document,
		// and it must be text: the catalog parses its frontmatter.
		if (base !== undefined && path === base && base.toLowerCase() === SKILL_DOCUMENT_NAME.toLowerCase()) {
			if (file.content === undefined) {
				return {
					ok: false,
					reason: 'invalid-entry',
					field: 'content',
					message: `${SKILL_DOCUMENT_NAME} must be UTF-8 text, not binary data`,
				};
			}
			document = file;
		}
	}

	if (document === undefined) {
		return {
			ok: false,
			reason: 'missing-skill-md',
			message: `the directory must contain a ${SKILL_DOCUMENT_NAME} at its root`,
		};
	}

	const result = validateSkillDocument(document.content);
	if (!result.ok) {
		return result;
	}

	const lint = lintSkill({
		name: result.skill.name,
		description: result.skill.description,
		...(result.skill.whenToUse === undefined ? {} : { whenToUse: result.skill.whenToUse }),
		content: frontmatterBody(document.content),
	});

	return {
		ok: true,
		files: normalized,
		document,
		bytes: totalBytes,
		skill: result.skill,
		lint,
	};
}

/**
 * Decode a base64 payload, rejecting anything that is not canonical base64.
 * `Buffer.from` happily ignores junk characters, so text accidentally sent as
 * base64 would otherwise install as truncated bytes.
 *
 * @param {string} value
 * @returns {Buffer | null}
 */
function decodeBase64(value) {
	const text = value.trim();
	if (text === '' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) {
		return null;
	}
	return Buffer.from(text, 'base64');
}

/**
 * Normalize a relative path supplied by the browser. Returns null for
 * absolute paths, Windows drive letters, paths that escape the skill root
 * (`..`), paths with backslashes that are not plain separators, and empty
 * segments.
 *
 * @param {string} raw
 * @returns {string | null}
 */
function normalizeSkillPath(raw) {
	let path = raw.replace(/\\/g, '/');
	// Reject absolute paths outright instead of silently dropping the root.
	if (path.startsWith('/')) {
		return null;
	}
	// Strip a leading "./".
	path = path.replace(/^\.\//, '');
	if (path === '') {
		return null;
	}
	// Reject Windows drive letters like "C:/...".
	if (/^[A-Za-z]:\//.test(path)) {
		return null;
	}
	const parts = path.split('/');
	const cleaned = [];
	for (const part of parts) {
		if (part === '' || part === '.') {
			continue;
		}
		if (part === '..') {
			return null;
		}
		// Reject control characters and anything that could confuse the writer.
		if (/[\x00-\x1f]/.test(part)) {
			return null;
		}
		cleaned.push(part);
	}
	if (cleaned.length === 0) {
		return null;
	}
	return cleaned.join('/');
}

/**
 * Best-effort metadata for a document that failed validation, used to label
 * broken entries in the list instead of hiding them.
 *
 * @param {string} source
 * @returns {{ name?: string, description?: string, whenToUse?: string }}
 */
export function peekSkillMetadata(source) {
	const frontmatter = parseFrontmatter(String(source ?? ''));
	if (!frontmatter.ok) {
		return {};
	}
	const data = frontmatter.data ?? {};
	const metadata = {};
	if (typeof data.name === 'string') {
		metadata.name = data.name;
	}
	if (typeof data.description === 'string') {
		metadata.description = data.description.trim();
	}
	if (typeof data.whenToUse === 'string' && data.whenToUse.trim() !== '') {
		metadata.whenToUse = data.whenToUse.trim();
	}
	return metadata;
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {boolean | undefined}
 */
function readBoolean(value, field) {
	if (value === undefined || value === null || value === '') {
		return undefined;
	}
	if (typeof value === 'boolean') {
		return value;
	}
	if (typeof value === 'number') {
		if (value === 1) return true;
		if (value === 0) return false;
	}
	if (typeof value === 'string') {
		const normalized = value.trim().toLowerCase();
		if (TRUE_VALUES.has(normalized)) return true;
		if (FALSE_VALUES.has(normalized)) return false;
	}
	throw new TypeError(`"${field}" must be a boolean`);
}

/**
 * Minimal YAML reader for the top level of a frontmatter block.
 *
 * Supported: `key: value`, quoted scalars, block scalars (`|`, `>` with an
 * optional chomping indicator), comments, blank lines and nested mappings
 * (kept as raw text under their key, since skills only use `metadata` there).
 * Unsupported constructs fail loudly so the author gets a useful message
 * instead of a silently ignored skill.
 *
 * @param {string} source
 * @returns {{ ok: true, data: Record<string, unknown> } | { ok: false, reason: string, message?: string }}
 */
function parseYamlSubset(source) {
	const lines = source.split('\n');
	/** @type {Record<string, unknown>} */
	const data = {};
	let index = 0;
	while (index < lines.length) {
		const rawLine = stripCarriageReturn(lines[index]);
		if (rawLine.trim() === '' || /^\s*#/.test(rawLine)) {
			index += 1;
			continue;
		}
		if (/^\s/.test(rawLine)) {
			// Stray indentation: belongs to a block the parser did not claim.
			index += 1;
			continue;
		}
		const match = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(rawLine);
		if (match === null) {
			return {
				ok: false,
				reason: 'invalid-yaml',
				message: `line ${index + 1}: expected "key: value"`,
			};
		}
		const key = match[1];
		const rawValue = match[2].trim();

		if (/^[|>][1-9]?[+-]?$/.test(rawValue)) {
			const block = readBlockScalar(lines, index + 1);
			const folded = rawValue.startsWith('>');
			const chomping = rawValue.includes('-') ? 'strip' : rawValue.includes('+') ? 'keep' : 'clip';
			let value = folded ? foldBlock(block.lines) : block.lines.join('\n');
			if (chomping === 'strip') {
				value = value.replace(/\n+$/, '');
			} else if (chomping === 'clip') {
				value = value.replace(/\n+$/, '');
				if (value !== '') {
					value += '\n';
				}
			}
			data[key] = value;
			index = block.next;
			continue;
		}

		data[key] = readInlineScalar(rawValue);
		if (data[key] === INVALID) {
			return { ok: false, reason: 'invalid-yaml', message: `line ${index + 1}: malformed value for "${key}"` };
		}
		index += 1;
	}
	return { ok: true, data };
}

/** Sentinel for a scalar the reader could not parse. */
const INVALID = Symbol('invalid-yaml-scalar');

/**
 * @param {string} rawValue
 * @returns {unknown}
 */
function readInlineScalar(rawValue) {
	if (rawValue === '') {
		return null;
	}
	if (rawValue.startsWith('"')) {
		if (rawValue.length < 2 || !rawValue.endsWith('"')) {
			return INVALID;
		}
		try {
			return JSON.parse(rawValue);
		} catch {
			return INVALID;
		}
	}
	if (rawValue.startsWith("'")) {
		if (rawValue.length < 2 || !rawValue.endsWith("'")) {
			return INVALID;
		}
		return rawValue.slice(1, -1).replace(/''/g, "'");
	}
	if (rawValue.startsWith('[') || rawValue.startsWith('{')) {
		// Flow collections: keep the raw text, skills do not consume them.
		if (!rawValue.endsWith(']') && !rawValue.endsWith('}')) {
			return INVALID;
		}
		return rawValue;
	}
	const commentStart = rawValue.search(/\s#/);
	const scalar = (commentStart >= 0 ? rawValue.slice(0, commentStart) : rawValue).trim();
	if (scalar === '' || scalar === '~' || scalar.toLowerCase() === 'null') {
		return null;
	}
	return scalar;
}

/**
 * @param {string[]} lines
 * @param {number} start
 * @returns {{ lines: string[], next: number }}
 */
function readBlockScalar(lines, start) {
	const collected = [];
	let next = start;
	let indent = -1;
	while (next < lines.length) {
		const line = stripCarriageReturn(lines[next]);
		if (line.trim() === '') {
			collected.push('');
			next += 1;
			continue;
		}
		const leading = /^\s*/.exec(line)[0].length;
		if (leading === 0) {
			break;
		}
		if (indent === -1) {
			indent = leading;
		}
		collected.push(line.slice(Math.min(leading, indent)));
		next += 1;
	}
	return { lines: collected, next };
}

/**
 * YAML folded-scalar folding: single newlines become spaces, blank lines
 * become newlines.
 *
 * @param {string[]} lines
 * @returns {string}
 */
function foldBlock(lines) {
	let out = '';
	let previousBlank = false;
	for (const line of lines) {
		if (line === '') {
			out += '\n';
			previousBlank = true;
			continue;
		}
		if (out !== '' && !previousBlank && !out.endsWith('\n')) {
			out += ' ';
		}
		out += line;
		previousBlank = false;
	}
	return out;
}

/**
 * @param {string} line
 * @returns {string}
 */
function stripCarriageReturn(line) {
	return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/**
 * The instruction body of a skill document, with its frontmatter removed.
 *
 * @param {string} source
 * @returns {string}
 */
export function frontmatterBody(source) {
	const parsed = parseFrontmatter(String(source ?? ''));
	return parsed.ok ? parsed.body.trim() : '';
}
