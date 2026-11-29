/**
 * A deliberately small ZIP reader.
 *
 * Skills arrive either as a folder from the browser or as an archive: a local
 * `.zip` the user picked, or the source archive GitHub generates for a market
 * repository. Both need the same two things — the entry list, and the bytes of
 * one entry. Supporting exactly that keeps the manager dependency-free while
 * still handling the archives real skill repositories produce (stored and
 * deflated entries, `SKILL.md` plus scripts, fonts and small binaries).
 *
 * Deliberately unsupported: encryption, ZIP64, multi-disk archives and every
 * compression method other than store and deflate. Each is rejected with a
 * specific code instead of being misread.
 *
 * @module dsh-skill-catalog/lib/zip-reader
 */

import { inflateRawSync } from 'node:zlib';

/** End-of-central-directory record. */
const SIGNATURE_END = 0x06054b50;
/** One central directory file header. */
const SIGNATURE_CENTRAL = 0x02014b50;
/** One local file header. */
const SIGNATURE_LOCAL = 0x04034b50;

/** The EOCD record is 22 bytes plus an optional comment of at most 64 KiB. */
const END_MIN_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;

/** Hard caps that keep a hostile archive from exhausting memory. */
export const MAX_ARCHIVE_ENTRIES = 4096;
export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRY_BYTES = 16 * 1024 * 1024;

/** Compression methods this reader understands. */
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

export class ZipError extends Error {
	/**
	 * @param {string} code
	 * @param {string} message
	 */
	constructor(code, message) {
		super(message);
		this.name = 'ZipError';
		this.code = code;
	}
}

/**
 * Parse a ZIP archive into an entry index. Entry payloads stay in the source
 * buffer and are decompressed on demand.
 *
 * @param {Buffer | Uint8Array} source
 * @returns {ZipArchive}
 */
export function readZipArchive(source) {
	const buffer = Buffer.isBuffer(source) ? source : Buffer.from(source);
	if (buffer.length < END_MIN_BYTES + 4) {
		throw new ZipError('invalid-zip', 'the archive is too small to be a zip file');
	}
	const end = findEndRecord(buffer);
	const entryCount = buffer.readUInt16LE(end + 10);
	const directoryBytes = buffer.readUInt32LE(end + 12);
	const directoryOffset = buffer.readUInt32LE(end + 16);

	if (entryCount === 0xffff || directoryBytes === 0xffffffff || directoryOffset === 0xffffffff) {
		throw new ZipError('unsupported-zip64', 'zip64 archives are not supported');
	}
	if (entryCount > MAX_ARCHIVE_ENTRIES) {
		throw new ZipError('too-many-entries', `the archive has ${entryCount} entries, the limit is ${MAX_ARCHIVE_ENTRIES}`);
	}

	/** @type {ZipEntry[]} */
	const entries = [];
	let cursor = directoryOffset;
	for (let index = 0; index < entryCount; index += 1) {
		if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== SIGNATURE_CENTRAL) {
			throw new ZipError('invalid-zip', `central directory entry ${index} is malformed`);
		}
		const flags = buffer.readUInt16LE(cursor + 8);
		const method = buffer.readUInt16LE(cursor + 10);
		const compressedSize = buffer.readUInt32LE(cursor + 20);
		const size = buffer.readUInt32LE(cursor + 24);
		const nameLength = buffer.readUInt16LE(cursor + 28);
		const extraLength = buffer.readUInt16LE(cursor + 30);
		const commentLength = buffer.readUInt16LE(cursor + 32);
		const localOffset = buffer.readUInt32LE(cursor + 42);
		const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);

		if ((flags & 0x0001) !== 0) {
			throw new ZipError('encrypted-archive', 'encrypted archives are not supported');
		}
		if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
			throw new ZipError('unsupported-method', `"${name}" uses compression method ${method}`);
		}
		if (compressedSize === 0xffffffff || size === 0xffffffff) {
			throw new ZipError('unsupported-zip64', `"${name}" needs zip64 sizes`);
		}
		if (size > MAX_ENTRY_BYTES) {
			throw new ZipError('entry-too-large', `"${name}" is larger than ${MAX_ENTRY_BYTES} bytes`);
		}

		entries.push({
			name,
			method,
			compressedSize,
			size,
			localOffset,
			directory: name.endsWith('/'),
		});
		cursor += 46 + nameLength + extraLength + commentLength;
	}

	return new ZipArchive(buffer, entries);
}

/**
 * Locate the end-of-central-directory record, scanning back over the optional
 * archive comment.
 *
 * @param {Buffer} buffer
 * @returns {number}
 */
function findEndRecord(buffer) {
	const latest = buffer.length - END_MIN_BYTES;
	const earliest = Math.max(0, latest - MAX_COMMENT_BYTES);
	for (let offset = latest; offset >= earliest; offset -= 1) {
		if (buffer.readUInt32LE(offset) !== SIGNATURE_END) {
			continue;
		}
		const commentLength = buffer.readUInt16LE(offset + 20);
		if (offset + END_MIN_BYTES + commentLength <= buffer.length) {
			return offset;
		}
	}
	throw new ZipError('invalid-zip', 'the central directory record was not found');
}

/**
 * An immutable index over one archive buffer.
 */
export class ZipArchive {
	/**
	 * @param {Buffer} buffer
	 * @param {ZipEntry[]} entries
	 */
	constructor(buffer, entries) {
		this.buffer = buffer;
		/** @type {ZipEntry[]} */
		this.entries = entries;
		/** @type {Map<string, ZipEntry>} */
		this.byName = new Map(entries.map((entry) => [entry.name, entry]));
	}

	/** @returns {number} */
	get entryCount() {
		return this.entries.length;
	}

	/** @returns {string[]} */
	names() {
		return this.entries.map((entry) => entry.name);
	}

	/**
	 * @param {string} name
	 * @returns {ZipEntry | undefined}
	 */
	entry(name) {
		return this.byName.get(name);
	}

	/**
	 * Read one entry's uncompressed bytes.
	 *
	 * @param {string} name
	 * @returns {Buffer}
	 */
	read(name) {
		const entry = this.byName.get(name);
		if (entry === undefined) {
			throw new ZipError('missing-entry', `"${name}" is not in the archive`);
		}
		if (entry.directory) {
			throw new ZipError('invalid-entry', `"${name}" is a directory`);
		}
		const local = entry.localOffset;
		if (local + 30 > this.buffer.length || this.buffer.readUInt32LE(local) !== SIGNATURE_LOCAL) {
			throw new ZipError('invalid-zip', `"${name}" has a malformed local header`);
		}
		const nameLength = this.buffer.readUInt16LE(local + 26);
		const extraLength = this.buffer.readUInt16LE(local + 28);
		const start = local + 30 + nameLength + extraLength;
		const end = start + entry.compressedSize;
		if (end > this.buffer.length) {
			throw new ZipError('invalid-zip', `"${name}" runs past the end of the archive`);
		}
		const raw = this.buffer.subarray(start, end);
		if (entry.method === METHOD_STORE) {
			return Buffer.from(raw);
		}
		try {
			return inflateRawSync(raw, { maxOutputLength: Math.max(entry.size, 1) });
		} catch (error) {
			throw new ZipError('invalid-zip', `"${name}" could not be inflated: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}

/**
 * Decode UTF-8 strictly so callers can tell text apart from binaries instead of
 * silently writing replacement characters into a skill directory.
 *
 * @param {Buffer} buffer
 * @returns {{ ok: true, text: string } | { ok: false }}
 */
export function decodeText(buffer) {
	try {
		const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
		// A NUL byte is legal UTF-8 but never belongs in a skill's text file.
		if (text.includes('\u0000')) {
			return { ok: false };
		}
		return { ok: true, text };
	} catch {
		return { ok: false };
	}
}

/**
 * @typedef {object} ZipEntry
 * @property {string} name
 * @property {number} method
 * @property {number} compressedSize
 * @property {number} size
 * @property {number} localOffset
 * @property {boolean} directory
 */
