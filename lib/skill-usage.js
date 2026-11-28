/**
 * Skill usage history, folded from the durable session logs.
 *
 * Every skill load is recorded in a session log twice: as a `tool/call` whose
 * name is `skill` and whose arguments name the skill, and (for a `/name`
 * gesture) as a `user/message` whose source kind is `skill-invocation`. The
 * harness never aggregates these for the user, so the panel cannot tell a
 * skill that earns its keep from one installed months ago and never loaded.
 *
 * This module reads those logs directly. The writer is `session-persistence-jsonl`
 * with `state: 'compressed'`, so each session file is a concatenation of
 * independently compressed zstd frames — a whole-file decompress yields only
 * the first frame. Frames are therefore split on their magic and decoded one
 * by one, and a failed frame simply extends the current slice to the next
 * boundary.
 *
 * Read-only, bounded, and mtime-cached: a scan reads only files whose mtime
 * moved since the previous call, and never more than `maxFiles` of them.
 *
 * @module dsh-skill-catalog/lib/skill-usage
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { zstdDecompressSync } from 'node:zlib';
import { join } from 'node:path';

const ZSTD_MAGIC = 0xfd2fb528;
const MAX_PARALLEL_FILES = 4;

/**
 * Whether the runtime exposes zstd decompression. Node added
 * `zstdDecompressSync` to `node:zlib` in v22.2.0; older runtimes (or some
 * Electron builds) leave it undefined. The caller needs a clear signal
 * instead of an empty scan.
 */
const HAS_ZSTD = typeof zstdDecompressSync === 'function';

/**
 * Split a concatenated zstd stream into decodable frames.
 *
 * @param {Buffer} buffer
 * @returns {{ text: string, decodedFrames: number, failedFrames: number }}
 */
export function decodeFrames(buffer) {
	if (!HAS_ZSTD) {
		throw new Error('zstdDecompressSync is not available in this Node runtime (need Node >= 22.2.0)');
	}
	const offsets = [];
	for (let index = 0; index + 3 < buffer.length; index += 1) {
		if (buffer.readUInt32LE(index) === ZSTD_MAGIC) {
			offsets.push(index);
		}
	}
	if (offsets.length === 0) {
		return { text: '', decodedFrames: 0, failedFrames: 0 };
	}
	offsets.push(buffer.length);

	let text = '';
	let decodedFrames = 0;
	let failedFrames = 0;
	let start = offsets[0];
	for (let index = 1; index < offsets.length; index += 1) {
		const slice = buffer.subarray(start, offsets[index]);
		try {
			text += zstdDecompressSync(slice).toString('utf8');
			decodedFrames += 1;
			start = offsets[index];
		} catch {
			failedFrames += 1;
			// A frame that failed on its own may be a truncated tail; keep the
			// slice open so the next boundary can swallow it.
		}
	}
	return { text, decodedFrames, failedFrames };
}

/**
 * Local calendar day key for one timestamp, so the activity strip matches the
 * dates the user sees on their own clock rather than UTC.
 *
 * @param {number} time epoch milliseconds
 * @returns {string} `YYYY-MM-DD`
 */
export function dayKey(time) {
	const date = new Date(time);
	if (Number.isNaN(date.getTime())) {
		return '';
	}
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, '0');
	const day = String(date.getDate()).padStart(2, '0');
	return `${year}-${month}-${day}`;
}

/**
 * @typedef {{ calls: number, lastTime: number, sessions: number, model: number, user: number }} SkillUsageDetailed
 * @typedef {{ usage: Map<string, SkillUsageDetailed>, timeline: Map<string, number>, lastTime: number }} SessionFold
 */

/**
 * Fold one session's records into per-skill usage, a per-day activity
 * timeline, and the split between the model choosing a skill and a person
 * typing `/name`. A skill load reaches the log either as a `skill` tool call
 * (the model chose it) or as a `skill-invocation` user message (the gesture
 * did) — the difference is the whole point of a hit-rate view, because a
 * never-loaded skill and a never-typed skill fail for opposite reasons.
 *
 * @param {string} text decoded JSONL
 * @returns {SessionFold}
 */
export function foldSessionRecords(text) {
	/** @type {Map<string, SkillUsageDetailed>} */
	const usage = new Map();
	/** @type {Map<string, number>} */
	const timeline = new Map();
	let lastTime = 0;
	let previousSeq = -1;
	const seqs = new Set();

	for (const line of text.split('\n')) {
		if (line === '') {
			continue;
		}
		let record;
		try {
			record = JSON.parse(line);
		} catch {
			continue;
		}
		if (typeof record !== 'object' || record === null) {
			continue;
		}

		/** @type {string | undefined} */
		let name;
		/** @type {'model' | 'user'} */
		let origin = 'model';
		if (record.type === 'tool/call' && record.data?.name === 'skill') {
			name = parseSkillName(record.data.arguments);
			origin = 'model';
		} else if (record.type === 'user/message' && record.data?.source?.kind === 'skill-invocation') {
			name = typeof record.data.source.name === 'string' ? record.data.source.name : undefined;
			origin = 'user';
		}
		if (name === undefined) {
			continue;
		}

		const time = typeof record.time === 'number' ? record.time : 0;
		const current = usage.get(name) ?? { calls: 0, lastTime: 0, sessions: 0, model: 0, user: 0 };
		current.calls += 1;
		current.lastTime = Math.max(current.lastTime, time);
		if (origin === 'model') {
			current.model += 1;
		} else {
			current.user += 1;
		}
		usage.set(name, current);

		const key = dayKey(time);
		if (key !== '') {
			timeline.set(key, (timeline.get(key) ?? 0) + 1);
		}
		lastTime = Math.max(lastTime, time);
		if (typeof record.seq === 'number') {
			seqs.add(record.seq);
		}
	}

	// Session identity is not on every record; a file that contributed anything
	// counts once, which is a lower bound rather than an overcount.
	for (const entry of usage.values()) {
		if (entry.calls > 0 && entry.sessions === 0) {
			entry.sessions = 1;
		}
	}
	return { usage, timeline, lastTime };
}

/**
 * @param {unknown} argumentsText
 * @returns {string | undefined}
 */
function parseSkillName(argumentsText) {
	if (typeof argumentsText !== 'string') {
		return undefined;
	}
	try {
		const parsed = JSON.parse(argumentsText);
		return typeof parsed?.name === 'string' && parsed.name !== '' ? parsed.name : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Create a usage index over one harness sessions root.
 *
 * @param {{ sessionsRoot: string, maxFiles?: number, includeBundled?: boolean }} options
 */
export function createUsageIndex(options) {
	const sessionsRoot = options.sessionsRoot;
	const maxFiles = options.maxFiles ?? 400;

	/** @type {Map<string, { mtimeMs: number, fold: SessionFold }>} */
	const fileCache = new Map();

	/**
	 * @returns {Promise<{ files: string[], skippedFiles: number, truncated: boolean }>}
	 */
	async function listSessionFiles() {
		/** @type {{ path: string, mtimeMs: number }[]} */
		const found = [];
		/** @type {string[]} */
		const pending = [sessionsRoot];
		while (pending.length > 0) {
			const directory = pending.pop();
			let entries;
			try {
				entries = await readdir(directory, { withFileTypes: true });
			} catch {
				continue;
			}
			for (const entry of entries) {
				const path = join(directory, entry.name);
				if (entry.isDirectory()) {
					pending.push(path);
					continue;
				}
				if (!/^session\.v\d+\.jsonl\.zstd$/.test(entry.name)) {
					continue;
				}
				const info = await stat(path).catch(() => undefined);
				if (info !== undefined) {
					found.push({ path, mtimeMs: info.mtimeMs });
				}
			}
		}
		found.sort((left, right) => right.mtimeMs - left.mtimeMs);
		return {
			files: found.slice(0, maxFiles).map((entry) => entry.path),
			skippedFiles: Math.max(0, found.length - maxFiles),
			truncated: found.length > maxFiles,
			all: found,
		};
	}

	/**
	 * Aggregate usage across every session log.
	 *
	 * @returns {Promise<{ usage: Record<string, SkillUsageDetailed>, timeline: Record<string, number>, scannedFiles: number, skippedFiles: number, truncated: boolean, failedFiles: number, decodeError: string | null, totalCalls: number, modelCalls: number, userCalls: number, sessionsWithSkills: number, firstTime: number, lastTime: number }>}
	 */
	async function aggregate() {
		const listing = await listSessionFiles();
		/** @type {Record<string, SkillUsageDetailed>} */
		const usage = {};
		/** @type {Record<string, number>} */
		const timeline = {};
		let scannedFiles = 0;
		let failedFiles = 0;
		let totalCalls = 0;
		let modelCalls = 0;
		let userCalls = 0;
		let sessionsWithSkills = 0;
		let firstTime = 0;
		let lastTime = 0;
		/** @type {string | null} */
		let decodeError = null;

		const known = new Set(listing.files);
		for (const cached of fileCache.keys()) {
			if (!known.has(cached)) {
				fileCache.delete(cached);
			}
		}

		for (let index = 0; index < listing.files.length; index += MAX_PARALLEL_FILES) {
			const batch = listing.files.slice(index, index + MAX_PARALLEL_FILES);
			const results = await Promise.all(
				batch.map(async (path) => {
					const info = stat(path).catch(() => undefined);
					const current = await info;
					const cached = fileCache.get(path);
					if (cached !== undefined && current !== undefined && cached.mtimeMs === current.mtimeMs) {
						return { ok: true, fold: cached.fold, reused: true };
					}
					const buffer = await readFile(path).catch(() => undefined);
					if (buffer === undefined) {
						return { ok: false, fold: undefined, reused: false };
					}
					let decoded;
					try {
						decoded = decodeFrames(buffer);
					} catch (error) {
						// Capture the first decode failure so the UI can explain
						// why the dashboard is empty. The most common cause is a
						// runtime without zstd support in node:zlib.
						if (decodeError === null) {
							decodeError = error instanceof Error ? error.message : String(error);
						}
						return { ok: false, fold: undefined, reused: false };
					}
					const fold = foldSessionRecords(decoded.text);
					fileCache.set(path, {
						mtimeMs: current === undefined ? 0 : current.mtimeMs,
						fold,
					});
					return { ok: true, fold, reused: false };
				}),
			);
			for (const result of results) {
				if (!result.ok || result.fold === undefined) {
					failedFiles += 1;
					continue;
				}
				if (!result.reused) {
					scannedFiles += 1;
				}
				const fold = result.fold;
				if (fold.usage.size > 0) {
					sessionsWithSkills += 1;
				}
				for (const [name, entry] of fold.usage) {
					const current = usage[name] ?? { calls: 0, lastTime: 0, sessions: 0, model: 0, user: 0 };
					current.calls += entry.calls;
					current.lastTime = Math.max(current.lastTime, entry.lastTime);
					current.sessions += entry.sessions;
					current.model += entry.model;
					current.user += entry.user;
					usage[name] = current;
					totalCalls += entry.calls;
					modelCalls += entry.model;
					userCalls += entry.user;
				}
				for (const [day, count] of fold.timeline) {
					timeline[day] = (timeline[day] ?? 0) + count;
				}
				if (fold.lastTime > 0) {
					if (lastTime === 0 || fold.lastTime > lastTime) {
						lastTime = fold.lastTime;
					}
					if (firstTime === 0 || fold.lastTime < firstTime) {
						firstTime = fold.lastTime;
					}
				}
			}
		}

		return {
			usage,
			timeline,
			scannedFiles,
			skippedFiles: listing.skippedFiles,
			truncated: listing.truncated,
			failedFiles,
			decodeError,
			totalCalls,
			modelCalls,
			userCalls,
			sessionsWithSkills,
			firstTime,
			lastTime,
		};
	}

	return { sessionsRoot, aggregate, listSessionFiles, hasZstd: HAS_ZSTD };
}
