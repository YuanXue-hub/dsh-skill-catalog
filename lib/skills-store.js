/**
 * Filesystem view over the skill directories a Harness user can manage.
 *
 * The harness discovers skills from user-level roots:
 *   - `<dshHome>/skills`         (per-user, highest priority, editable here)
 *   - `<agentsHome>/skills`      (shared between agents, read-only)
 *   - `<workspace>/.dsh/skills`  (per-workspace, one per registered workspace)
 *
 * Each root holds either `<root>/<name>/SKILL.md` directories or flat
 * `<root>/<name>.md` files, one level deep. This module reads all roots,
 * installs new skills into the per-user root atomically, and deletes only
 * skills that live there.
 *
 * @module dsh-skill-catalog/lib/skills-store
 */

import { randomUUID } from 'node:crypto';
import { access, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

import { frontmatterBody, isSkillName, validateSkillDocument, validateSkillDirectory } from './skill-file.js';
import { lintSkill } from './skill-lint.js';

export const USER_ROOT_ID = 'user-dsh';
export const SHARED_ROOT_ID = 'user-agents';
export const WORKSPACE_ROOT_PREFIX = 'workspace-';

/** Refuse to load absurdly large files into the preview dialog. */
const MAX_CONTENT_BYTES = 2 * 1024 * 1024;

/**
 * Expand `~` and resolve a configured path.
 *
 * @param {string | undefined} value
 * @param {string} fallback
 * @returns {string}
 */
export function resolveConfiguredPath(value, fallback) {
	const candidate = typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
	if (candidate === '~') {
		return homedir();
	}
	if (candidate.startsWith('~/') || candidate.startsWith('~\\')) {
		return resolve(join(homedir(), candidate.slice(2)));
	}
	return isAbsolute(candidate) ? resolve(candidate) : resolve(process.cwd(), candidate);
}

/**
 * @param {string} path
 * @returns {string} the path with the home directory abbreviated to `~`
 */
export function displayPath(path) {
	const home = homedir();
	if (path === home) {
		return '~';
	}
	if (path.startsWith(`${home}/`)) {
		return `~/${path.slice(home.length + 1)}`;
	}
	return path;
}

/**
 * @typedef {{ id: string, path: string, display: string, editable: boolean, exists: boolean, label?: string }} SkillRoot
 * @typedef {{ name: string, description: string, whenToUse?: string,
 *   invocation: { modelInvocable: boolean, userInvocable: boolean },
 *   path: string, root: string, displayRoot: string, source: string,
 *   editable: boolean, format: 'dir' | 'flat', size: number, mtime: string,
 *   invalid?: boolean, reason?: string, field?: string, shadowed?: boolean }} SkillRecord
 */

/**
 * Read registered workspace paths from the harness workspace registry.
 *
 * The registry is a JSON file at `<dshHome>/storages/workspace.json` that
 * lists every workspace the user has opened. Each workspace may carry its
 * own `.dsh/skills` directory, which the harness's skill filesystem provider
 * also scans. Missing or unreadable registries yield an empty list rather
 * than failing the whole scan.
 *
 * @param {string} dshHome
 * @returns {Promise<{ path: string, title: string }[]>}
 */
async function listWorkspaces(dshHome) {
	const registryPath = join(dshHome, 'storages', 'workspace.json');
	let raw;
	try {
		raw = await readFile(registryPath, 'utf8');
	} catch {
		return [];
	}
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}
	const workspaces = parsed?.tables?.workspaces;
	if (workspaces === null || typeof workspaces !== 'object') {
		return [];
	}
	/** @type {{ path: string, title: string }[]} */
	const out = [];
	for (const entry of Object.values(workspaces)) {
		const path = entry?.path;
		if (typeof path !== 'string' || path === '') {
			continue;
		}
		const title = typeof entry?.title === 'string' && entry.title !== '' ? entry.title : basename(path);
		out.push({ path, title });
	}
	return out;
}

/**
 * Derive a stable root id from a workspace path so the UI can label it.
 *
 * @param {string} workspacePath
 * @returns {string}
 */
function workspaceRootId(workspacePath) {
	return `${WORKSPACE_ROOT_PREFIX}${basename(workspacePath)}`;
}

/**
 * Create a store bound to one DSH home and one agents home.
 *
 * @param {{ dshHome: string, agentsHome: string }} options
 */
export function createSkillsStore(options) {
	const dshHome = options.dshHome;
	const agentsHome = options.agentsHome;
	/**
	 * Where a disabled skill is parked. Deliberately outside every scanned
	 * root: the harness only reads skill roots, so a skill that moves here
	 * stops being visible to the assistant while staying on disk verbatim.
	 */
	const disabledRoot = join(dshHome, '.skill-catalog', 'disabled');

	/**
	 * Resolve the full set of skill roots, including per-workspace directories.
	 * Called lazily on every scan so newly registered workspaces appear without
	 * reloading the plugin.
	 *
	 * @returns {Promise<{ id: string, dir: string, editable: boolean, label?: string }[]>}
	 */
	async function resolveRoots() {
		/** @type {{ id: string, dir: string, editable: boolean, label?: string }[]} */
		const roots = [
			{ id: USER_ROOT_ID, dir: join(dshHome, 'skills'), editable: true },
			{ id: SHARED_ROOT_ID, dir: join(agentsHome, 'skills'), editable: false },
		];
		const workspaces = await listWorkspaces(dshHome);
		for (const workspace of workspaces) {
			roots.push({
				id: workspaceRootId(workspace.path),
				dir: join(workspace.path, '.dsh', 'skills'),
				editable: false,
				label: workspace.title,
			});
		}
		return roots;
	}

	/**
	 * @returns {Promise<{ roots: SkillRoot[], skills: SkillRecord[] }>}
	 */
	async function scan() {
		/** @type {SkillRoot[]} */
		const rootInfo = [];
		/** @type {SkillRecord[]} */
		const skills = [];
		const seen = new Map();
		const disabledSkills = await readDisabled();

		const roots = await resolveRoots();
		for (const root of roots) {
			const rootStat = await stat(root.dir).catch(() => undefined);
			const exists = rootStat !== undefined && rootStat.isDirectory();
			rootInfo.push({
				id: root.id,
				path: root.dir,
				display: displayPath(root.dir),
				editable: root.editable,
				exists,
				...(root.label === undefined ? {} : { label: root.label }),
			});
			if (!exists) {
				continue;
			}
			const entries = await readdir(root.dir, { withFileTypes: true }).catch(() => []);
			entries.sort((left, right) => left.name.localeCompare(right.name));

			for (const entry of entries) {
				if (entry.name.startsWith('.')) {
					continue;
				}
				const record = await readEntry(root, entry);
				if (record === undefined) {
					continue;
				}
				const existing = seen.get(record.name);
				if (existing !== undefined) {
					record.shadowed = true;
					record.shadowedBy = existing.path;
				} else {
					seen.set(record.name, record);
				}
				skills.push(record);
			}
		}

		for (const record of disabledSkills) {
			const existing = seen.get(record.name);
			if (existing !== undefined) {
				record.shadowed = true;
				record.shadowedBy = existing.path;
			}
			skills.push(record);
		}

		skills.sort((left, right) => left.name.localeCompare(right.name) || Number(left.shadowed === true) - Number(right.shadowed === true));
		return { roots: rootInfo, skills };
	}

	/**
	 * @param {{ id: string, dir: string, editable: boolean }} root
	 * @param {import('node:fs').Dirent} entry
	 * @returns {Promise<SkillRecord | undefined>}
	 */
	async function readEntry(root, entry) {
		const target = join(root.dir, entry.name);
		let format;
		let path;
		if (entry.isDirectory()) {
			format = 'dir';
			path = join(target, 'SKILL.md');
		} else if (entry.isFile()) {
			if (!entry.name.endsWith('.md')) {
				return undefined;
			}
			format = 'flat';
			path = target;
		} else {
			const followed = await stat(target).catch(() => undefined);
			if (followed === undefined) {
				return undefined;
			}
			if (followed.isDirectory()) {
				format = 'dir';
				path = join(target, 'SKILL.md');
			} else if (followed.isFile() && entry.name.endsWith('.md')) {
				format = 'flat';
				path = target;
			} else {
				return undefined;
			}
		}

		const fileStat = await stat(path).catch(() => undefined);
		if (fileStat === undefined || !fileStat.isFile()) {
			return undefined;
		}

		const fallbackName = format === 'dir' ? entry.name : entry.name.slice(0, -'.md'.length);
		/** @type {SkillRecord} */
		const base = {
			name: fallbackName,
			description: '',
			invocation: { modelInvocable: true, userInvocable: true },
			path,
			root: root.dir,
			displayRoot: displayPath(root.dir),
			source: root.id,
			editable: root.editable,
			format,
			size: fileStat.size,
			mtime: fileStat.mtime.toISOString(),
		};

		const raw = await readFile(path, 'utf8').catch(() => undefined);
		if (raw === undefined) {
			return { ...base, invalid: true, reason: 'unreadable' };
		}
		const validation = validateSkillDocument(raw);
		if (!validation.ok) {
			return { ...base, invalid: true, reason: validation.reason, ...(validation.field ? { field: validation.field } : {}) };
		}
		const lint = lintSkill({
			name: validation.skill.name,
			description: validation.skill.description,
			...(validation.skill.whenToUse === undefined ? {} : { whenToUse: validation.skill.whenToUse }),
			content: frontmatterBody(raw),
		});
		return {
			...base,
			name: validation.skill.name,
			description: validation.skill.description,
			...(validation.skill.whenToUse === undefined ? {} : { whenToUse: validation.skill.whenToUse }),
			invocation: validation.skill.invocation,
			lint: {
				hints: lint.hints,
				catalogLine: lint.catalogLine,
				descriptionLength: lint.descriptionLength,
				bodyLength: lint.bodyLength,
			},
		};
	}

	/**
	 * Skills parked by `setEnabled`. Parsed the same way as a live root, so a
	 * disabled skill still previews, lints, and can be deleted for real.
	 *
	 * @returns {Promise<SkillRecord[]>}
	 */
	async function readDisabled() {
		const entries = await readdir(disabledRoot, { withFileTypes: true }).catch(() => []);
		entries.sort((left, right) => left.name.localeCompare(right.name));
		const root = { id: USER_ROOT_ID, dir: disabledRoot, editable: true };
		/** @type {SkillRecord[]} */
		const out = [];
		for (const entry of entries) {
			if (entry.name.startsWith('.')) {
				continue;
			}
			const record = await readEntry(root, entry);
			if (record === undefined) {
				continue;
			}
			out.push({ ...record, disabled: true });
		}
		return out;
	}

	/**
	 * The file-system entry a record points at: the skill directory for a
	 * directory skill, the document itself for a flat one.
	 *
	 * @param {SkillRecord} skill
	 * @returns {string}
	 */
	function entryPath(skill) {
		return skill.format === 'dir' ? dirname(skill.path) : skill.path;
	}

	/**
	 * Enable or disable one editable skill by moving it between the per-user
	 * root and the disabled parking directory. A move is atomic on one
	 * filesystem and never rewrites the document, so enabling restores the
	 * skill byte for byte.
	 *
	 * @param {string} name
	 * @param {boolean} enabled
	 * @returns {Promise<{ ok: true, name: string, disabled: boolean, changed: boolean, format: 'dir' | 'flat', path: string }
	 *   | { ok: false, code: string, message?: string }>}
	 */
	async function setEnabled(name, enabled) {
		if (!isSkillName(name)) {
			return { ok: false, code: 'invalid-name' };
		}
		const skill = await find(name);
		if (skill === undefined) {
			return { ok: false, code: 'not-found' };
		}
		const wantDisabled = enabled !== true;
		const isDisabled = skill.disabled === true;
		if (isDisabled === wantDisabled) {
			return { ok: true, name, disabled: isDisabled, changed: false, format: skill.format, path: skill.path };
		}
		if (wantDisabled && skill.editable !== true) {
			return { ok: false, code: 'not-editable' };
		}
		const source = entryPath(skill);
		const sourceStat = await lstat(source).catch(() => undefined);
		if (sourceStat === undefined) {
			return { ok: false, code: 'not-found' };
		}
		if (sourceStat.isSymbolicLink()) {
			return { ok: false, code: 'unsafe-target' };
		}
		if (skill.format === 'dir' ? !sourceStat.isDirectory() : !sourceStat.isFile()) {
			return { ok: false, code: 'unsafe-target' };
		}

		const allRoots = await resolveRoots();
		const userRoot = allRoots[0];
		const target = wantDisabled ? join(disabledRoot, basename(source)) : join(userRoot.dir, basename(source));
		const targetStat = await lstat(target).catch(() => undefined);
		if (targetStat !== undefined) {
			return { ok: false, code: 'exists' };
		}
		try {
			await mkdir(wantDisabled ? disabledRoot : userRoot.dir, { recursive: true });
			await rename(source, target);
		} catch (error) {
			return { ok: false, code: 'io-error', message: error instanceof Error ? error.message : String(error) };
		}
		return { ok: true, name, disabled: wantDisabled, changed: true, format: skill.format, path: target };
	}

	/**
	 * @param {string} name
	 * @returns {Promise<SkillRecord | undefined>}
	 */
	async function find(name) {
		if (!isSkillName(name)) {
			return undefined;
		}
		const { skills } = await scan();
		return skills.find((skill) => skill.name === name && skill.shadowed !== true) ?? skills.find((skill) => skill.name === name);
	}

	/**
	 * Install (or overwrite) a skill in the per-user root.
	 *
	 * @param {{ content: string, overwrite?: boolean }} request
	 * @returns {Promise<{ ok: true, skill: SkillRecord, replaced: boolean, shadows: boolean }
	 *   | { ok: false, code: string, reason?: string, field?: string, message?: string, name?: string, format?: string, path?: string }>}
	 */
	async function install(request) {
		const validation = validateSkillDocument(request?.content);
		if (!validation.ok) {
			return {
				ok: false,
				code: 'invalid-skill',
				reason: validation.reason,
				...(validation.field ? { field: validation.field } : {}),
				...(validation.message ? { message: validation.message } : {}),
			};
		}
		const { name } = validation.skill;
		const allRoots = await resolveRoots();
		const userRoot = allRoots[0];
		const sharedRoot = allRoots[1];
		const dirTarget = join(userRoot.dir, name);
		const flatTarget = join(userRoot.dir, `${name}.md`);

		const dirStat = await lstat(dirTarget).catch(() => undefined);
		const flatStat = dirStat === undefined ? await lstat(flatTarget).catch(() => undefined) : undefined;

		let format = 'dir';
		let path = join(dirTarget, 'SKILL.md');
		let exists = false;

		if (dirStat !== undefined) {
			if (!dirStat.isDirectory()) {
				return { ok: false, code: 'unsafe-target', name, path: dirTarget };
			}
			exists = true;
			format = 'dir';
			path = join(dirTarget, 'SKILL.md');
		} else if (flatStat !== undefined) {
			if (!flatStat.isFile()) {
				return { ok: false, code: 'unsafe-target', name, path: flatTarget };
			}
			exists = true;
			format = 'flat';
			path = flatTarget;
		}

		if (exists && request?.overwrite !== true) {
			return { ok: false, code: 'exists', name, format, path };
		}

		// A disabled copy of the same name lives in the parking directory. It
		// still counts as a conflict, and installing over it replaces it so the
		// catalog never ends up with two entries for one name.
		if (!exists) {
			const parked = (await readDisabled()).find((record) => record.name === name);
			if (parked !== undefined) {
				if (request?.overwrite !== true) {
					return { ok: false, code: 'exists', name, format: parked.format, path: parked.path };
				}
				try {
					await rm(entryPath(parked), { recursive: parked.format === 'dir', force: false });
				} catch (error) {
					return { ok: false, code: 'io-error', message: error instanceof Error ? error.message : String(error) };
				}
			}
		}

		try {
			await mkdir(userRoot.dir, { recursive: true });
			if (format === 'dir') {
				await mkdir(dirTarget, { recursive: true });
				await writeAtomic(path, request.content);
			} else {
				await writeAtomic(flatTarget, request.content);
			}
		} catch (error) {
			return { ok: false, code: 'io-error', message: error instanceof Error ? error.message : String(error) };
		}

		const skill = await find(name);
		if (skill === undefined) {
			return { ok: false, code: 'io-error', message: 'the skill was written but could not be read back' };
		}

		const sharedDir = await stat(join(sharedRoot.dir, name)).catch(() => undefined);
		const sharedFlat = sharedDir === undefined ? await stat(join(sharedRoot.dir, `${name}.md`)).catch(() => undefined) : undefined;
		return { ok: true, skill, replaced: exists, shadows: sharedDir !== undefined || sharedFlat !== undefined };
	}

	/**
	 * Install (or overwrite) a multi-file skill directory in the per-user root.
	 *
	 * The payload is `{ files, overwrite }` where `files` is the array of
	 * `{ path, content }` entries produced by the browser from a dropped
	 * folder. The whole directory is validated first; only `SKILL.md` and its
	 * siblings are written, into `<userRoot>/<name>/...`. A stale flat file of
	 * the same name is removed first so the directory layout wins.
	 *
	 * @param {{ files: unknown[], overwrite?: boolean }} request
	 * @returns {Promise<{ ok: true, skill: SkillRecord, replaced: boolean, shadows: boolean }
	 *   | { ok: false, code: string, reason?: string, field?: string, message?: string, name?: string, format?: string, path?: string }>}
	 */
	async function installDirectory(request) {
		const validation = validateSkillDirectory(request?.files);
		if (!validation.ok) {
			return {
				ok: false,
				code: 'invalid-skill',
				reason: validation.reason,
				...(validation.field ? { field: validation.field } : {}),
				...(validation.message ? { message: validation.message } : {}),
			};
		}
		const { name } = validation.skill;
		const allRoots = await resolveRoots();
		const userRoot = allRoots[0];
		const sharedRoot = allRoots[1];
		const dirTarget = join(userRoot.dir, name);
		const flatTarget = join(userRoot.dir, `${name}.md`);

		const dirStat = await lstat(dirTarget).catch(() => undefined);
		const flatStat = dirStat === undefined ? await lstat(flatTarget).catch(() => undefined) : undefined;

		let exists = false;
		if (dirStat !== undefined) {
			if (!dirStat.isDirectory()) {
				return { ok: false, code: 'unsafe-target', name, path: dirTarget };
			}
			exists = true;
		} else if (flatStat !== undefined) {
			if (!flatStat.isFile()) {
				return { ok: false, code: 'unsafe-target', name, path: flatTarget };
			}
			exists = true;
		}

		if (exists && request?.overwrite !== true) {
			return { ok: false, code: 'exists', name, format: 'dir', path: dirTarget };
		}

		if (!exists) {
			const parked = (await readDisabled()).find((record) => record.name === name);
			if (parked !== undefined) {
				if (request?.overwrite !== true) {
					return { ok: false, code: 'exists', name, format: parked.format, path: parked.path };
				}
				try {
					await rm(entryPath(parked), { recursive: parked.format === 'dir', force: false });
				} catch (error) {
					return { ok: false, code: 'io-error', message: error instanceof Error ? error.message : String(error) };
				}
			}
		}

		try {
			await mkdir(userRoot.dir, { recursive: true });
			if (flatStat !== undefined) {
				// A flat `<name>.md` is being replaced by a directory: remove
				// the file first so the directory can be created at the same
				// base name.
				await rm(flatTarget, { force: false });
			}
			if (dirStat !== undefined && dirStat.isDirectory() && request?.overwrite === true) {
				// Replace the whole directory so removed files do not linger.
				await rm(dirTarget, { recursive: true, force: false });
			}
			await mkdir(dirTarget, { recursive: true });

			for (const file of validation.files) {
				const target = join(dirTarget, file.path);
				// Defense in depth: re-check the resolved path stays inside
				// the skill directory before writing.
				const resolved = resolve(target);
				if (!resolved.startsWith(resolve(dirTarget) + sep)) {
					return { ok: false, code: 'unsafe-target', name, path: file.path };
				}
				await mkdir(dirname(resolved), { recursive: true });
				await writeAtomic(resolved, file.content ?? Buffer.from(file.base64, 'base64'));
			}
		} catch (error) {
			return { ok: false, code: 'io-error', message: error instanceof Error ? error.message : String(error) };
		}

		const skill = await find(name);
		if (skill === undefined) {
			return { ok: false, code: 'io-error', message: 'the skill was written but could not be read back' };
		}

		const sharedDir = await stat(join(sharedRoot.dir, name)).catch(() => undefined);
		const sharedFlat = sharedDir === undefined ? await stat(join(sharedRoot.dir, `${name}.md`)).catch(() => undefined) : undefined;
		return { ok: true, skill, replaced: exists, shadows: sharedDir !== undefined || sharedFlat !== undefined };
	}

	/**
	 * Read one skill document for the preview dialog.
	 *
	 * @param {string} name
	 * @returns {Promise<{ ok: true, name: string, path: string, content: string, size: number } | { ok: false, code: string }>}
	 */
	async function read(name) {
		const skill = await find(name);
		if (skill === undefined) {
			return { ok: false, code: 'not-found' };
		}
		const fileStat = await stat(skill.path).catch(() => undefined);
		if (fileStat === undefined || !fileStat.isFile()) {
			return { ok: false, code: 'not-found' };
		}
		if (fileStat.size > MAX_CONTENT_BYTES) {
			return { ok: false, code: 'too-large' };
		}
		const content = await readFile(skill.path, 'utf8').catch(() => undefined);
		if (content === undefined) {
			return { ok: false, code: 'io-error' };
		}
		return { ok: true, name: skill.name, path: skill.path, content, size: fileStat.size };
	}

	/**
	 * Delete a skill from the per-user root.
	 *
	 * @param {string} name
	 * @returns {Promise<{ ok: true, name: string, format: 'dir' | 'flat', path: string, shadows: boolean } | { ok: false, code: string }>}
	 */
	async function remove(name) {
		if (!isSkillName(name)) {
			return { ok: false, code: 'invalid-name' };
		}
		const skill = await find(name);
		if (skill === undefined) {
			return { ok: false, code: 'not-found' };
		}
		if (skill.editable !== true) {
			return { ok: false, code: 'not-editable' };
		}
		const target = skill.format === 'dir' ? dirname(skill.path) : skill.path;
		const targetStat = await lstat(target).catch(() => undefined);
		if (targetStat === undefined) {
			return { ok: false, code: 'not-found' };
		}
		if (targetStat.isSymbolicLink()) {
			return { ok: false, code: 'unsafe-target' };
		}
		if (skill.format === 'dir' ? !targetStat.isDirectory() : !targetStat.isFile()) {
			return { ok: false, code: 'unsafe-target' };
		}
		try {
			await rm(target, { recursive: skill.format === 'dir', force: false });
		} catch (error) {
			return { ok: false, code: 'io-error', message: error instanceof Error ? error.message : String(error) };
		}
		const allRoots = await resolveRoots();
		const sharedRoot = allRoots[1];
		const sharedDir = await stat(join(sharedRoot.dir, name)).catch(() => undefined);
		const sharedFlat = sharedDir === undefined ? await stat(join(sharedRoot.dir, `${name}.md`)).catch(() => undefined) : undefined;
		return { ok: true, name, format: skill.format, path: target, shadows: sharedDir !== undefined || sharedFlat !== undefined };
	}

	return {
		home: { dshHome, agentsHome },
		disabledRoot,
		rootPaths: async () => (await resolveRoots()).map((root) => ({ ...root, display: displayPath(root.dir) })),
		scan,
		find,
		install,
		installDirectory,
		read,
		remove,
		setEnabled,
	};
}

/**
 * Write a file atomically: a hidden sibling temp file plus a rename, so a
 * concurrent watcher never observes a half-written SKILL.md.
 *
 * @param {string} target
 * @param {string | Buffer} content
 */
async function writeAtomic(target, content) {
	const directory = dirname(target);
	const temp = join(directory, `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
	try {
		await writeFile(temp, content, { mode: 0o644, flag: 'wx' });
		await rename(temp, target);
	} catch (error) {
		await rm(temp, { force: true }).catch(() => {});
		throw error;
	}
}

/**
 * Whether a directory is writable, used by the UI to explain a failure
 * before the user types anything.
 *
 * @param {string} path
 * @returns {Promise<boolean>}
 */
export async function isWritableDirectory(path) {
	const info = await stat(path).catch(() => undefined);
	if (info === undefined || !info.isDirectory()) {
		return false;
	}
	return access(path, fsConstants.W_OK).then(() => true, () => false);
}
