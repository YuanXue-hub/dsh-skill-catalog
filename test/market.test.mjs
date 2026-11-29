import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';

import { MAX_ARCHIVE_ENTRIES, ZipError, decodeText, readZipArchive } from '../lib/zip-reader.js';
import { createSkillMarket, parseGithubSource, parseMarketSource } from '../lib/skill-market.js';
import { validateSkillDirectory } from '../lib/skill-file.js';
import { createSkillsStore } from '../lib/skills-store.js';

let passed = 0;
let failed = 0;
const failures = [];

function check(label, fn) {
	try {
		fn();
		passed += 1;
	} catch (error) {
		failed += 1;
		failures.push(`${label}: ${error.message}`);
	}
}

async function checkAsync(label, fn) {
	try {
		await fn();
		passed += 1;
	} catch (error) {
		failed += 1;
		failures.push(`${label}: ${error.message}`);
	}
}

// --- minimal zip writer (store + deflate) -----------------------------------
function buildZip(entries) {
	const locals = [];
	const centrals = [];
	let offset = 0;
	for (const entry of entries) {
		const name = Buffer.from(entry.name, 'utf8');
		const data = Buffer.from(entry.data);
		const method = entry.deflate === false ? 0 : 8;
		const body = method === 0 ? data : deflateRawSync(data);
		const crc = crc32(data);

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x0800, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(body.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(name.length, 26);
		local.writeUInt16LE(0, 28);
		locals.push(local, name, body);

		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0x0800, 8);
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(body.length, 20);
		central.writeUInt32LE(data.length, 24);
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, name);
		offset += 30 + name.length + body.length;
	}
	const centralBuffer = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(centralBuffer.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, centralBuffer, end]);
}

let table;
function crc32(buffer) {
	if (table === undefined) {
		table = new Uint32Array(256);
		for (let index = 0; index < 256; index += 1) {
			let value = index;
			for (let bit = 0; bit < 8; bit += 1) {
				value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
			}
			table[index] = value >>> 0;
		}
	}
	let crc = 0xffffffff;
	for (const byte of buffer) {
		crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

const SKILL_MD = `---
name: demo-skill
description: A demo skill for the market tests.
---
# Demo
Body text.
`;

// --- zip-reader -------------------------------------------------------------
const archive = readZipArchive(
	buildZip([
		{ name: 'repo-main/', data: '' },
		{ name: 'repo-main/skills/demo/SKILL.md', data: SKILL_MD },
		{ name: 'repo-main/skills/demo/notes.txt', data: 'hello' },
		{ name: 'repo-main/skills/demo/icon.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]) },
		{ name: 'repo-main/skills/plain/README.md', data: 'no skill here', deflate: false },
	]),
);

check('archive entry count', () => assert.equal(archive.entryCount, 5));
check('archive names', () => assert.ok(archive.names().includes('repo-main/skills/demo/SKILL.md')));
check('read text entry', () => assert.equal(archive.read('repo-main/skills/demo/notes.txt').toString('utf8'), 'hello'));
check('decodeText text', () => assert.deepEqual(decodeText(Buffer.from('hi')), { ok: true, text: 'hi' }));
check('decodeText binary', () => assert.equal(decodeText(Buffer.from([0xff, 0xfe]))?.ok, false));
check('missing entry throws ZipError', () =>
	assert.throws(() => archive.read('nope.txt'), (error) => error instanceof ZipError && error.code === 'missing-entry'),
);
check('bogus archive rejected', () =>
	assert.throws(() => readZipArchive(Buffer.alloc(64)), (error) => error instanceof ZipError),
);
check('entry cap is 4096', () => assert.equal(MAX_ARCHIVE_ENTRIES, 4096));

// --- parseGithubSource ------------------------------------------------------
check('source owner/repo', () => assert.deepEqual(parseGithubSource('anthropics/skills'), { owner: 'anthropics', repo: 'skills' }));
check('source with @ref', () =>
	assert.deepEqual(parseGithubSource('anthropics/skills@v1.2'), { owner: 'anthropics', repo: 'skills', ref: 'v1.2' }),
);
check('source with #ref', () =>
	assert.deepEqual(parseGithubSource('owner/repo#feature/x'), { owner: 'owner', repo: 'repo', ref: 'feature/x' }),
);
check('source from url', () =>
	assert.deepEqual(parseGithubSource('https://github.com/owner/repo/tree/dev'), { owner: 'owner', repo: 'repo', ref: 'dev' }),
);
check('source rejects junk', () => assert.equal(parseGithubSource('not a repo'), null));
check('source rejects traversal', () => assert.equal(parseGithubSource('../etc/passwd'), null));
check('source rejects empty', () => assert.equal(parseGithubSource(''), null));

// --- market over a fake fetch ----------------------------------------------
const repoZip = buildZip([
	{ name: 'skills-main/', data: '' },
	{ name: 'skills-main/skills/demo/SKILL.md', data: SKILL_MD },
	{ name: 'skills-main/skills/demo/notes.txt', data: 'hello' },
	{ name: 'skills-main/skills/demo/assets/icon.png', data: Buffer.from([0x00, 0x01, 0x02, 0xff]) },
	{ name: 'skills-main/skills/demo/examples/SKILL.md', data: SKILL_MD },
	{ name: 'skills-main/README.md', data: '# repo' },
]);

const fetchCalls = [];
const fakeFetch = async (url) => {
	fetchCalls.push(String(url));
	return {
		ok: true,
		status: 200,
		headers: { get: (name) => (name.toLowerCase() === 'content-length' ? String(repoZip.length) : null) },
		body: (async function* () {
			yield repoZip.subarray(0, 100);
			yield repoZip.subarray(100);
		})(),
		async arrayBuffer() {
			return repoZip;
		},
	};
};

const market = createSkillMarket({ fetchImpl: fakeFetch });

await checkAsync('market list finds one skill', async () => {
	const listing = await market.list('anthropics/skills');
	assert.equal(listing.skills.length, 1, JSON.stringify(listing.skills));
	assert.equal(listing.skills[0].name, 'demo-skill');
	assert.equal(listing.skills[0].path, 'skills/demo');
	assert.equal(listing.skills[0].valid, true);
	assert.equal(listing.skills[0].files, 4);
	assert.equal(listing.source.ref, 'main');
	assert.ok(!JSON.stringify(listing.skills).includes('examples'));
});

await checkAsync('market files split text and binary', async () => {
	const bundle = await market.files('anthropics/skills', 'skills/demo');
	const byPath = new Map(bundle.files.map((file) => [file.path, file]));
	assert.deepEqual([...byPath.keys()].sort(), ['SKILL.md', 'assets/icon.png', 'examples/SKILL.md', 'notes.txt']);
	assert.equal(byPath.get('notes.txt').content, 'hello');
	assert.equal(byPath.get('assets/icon.png').base64, Buffer.from([0x00, 0x01, 0x02, 0xff]).toString('base64'));
	assert.ok(bundle.totalBytes > 0);
});

await checkAsync('market reuses the cached archive', async () => {
	const before = fetchCalls.length;
	await market.list('anthropics/skills');
	assert.equal(fetchCalls.length, before);
});

await checkAsync('market unknown dir is not-found', async () => {
	await assert.rejects(() => market.files('anthropics/skills', 'skills/nope'), (error) => error.code === 'not-found');
});

await checkAsync('market rejects traversal path', async () => {
	await assert.rejects(() => market.files('anthropics/skills', '../etc'), (error) => error.code === 'invalid-path');
});

await checkAsync('market rejects bad source', async () => {
	await assert.rejects(() => market.list('nope'), (error) => error.code === 'invalid-source');
});

await checkAsync('market maps 404 to not-found', async () => {
	const missing = createSkillMarket({
		fetchImpl: async () => ({ ok: false, status: 404, headers: { get: () => null }, body: null }),
	});
	await assert.rejects(() => missing.list('owner/repo'), (error) => error.code === 'not-found');
});

await checkAsync('market caps oversized archive', async () => {
	const big = createSkillMarket({
		fetchImpl: async () => ({
			ok: true,
			status: 200,
			headers: { get: (name) => (name.toLowerCase() === 'content-length' ? String(999999) : null) },
			body: (async function* () {
				yield Buffer.alloc(10);
			})(),
		}),
		maxArchiveBytes: 1000,
	});
	await assert.rejects(() => big.list('owner/repo'), (error) => error.code === 'archive-too-large');
});

// --- ModelScope catalog -----------------------------------------------------
const msZip = buildZip([
	{ name: 'skills-demo-skill-master-0123456789abcdef0123456789abcdef01234567/', data: '' },
	{ name: 'skills-demo-skill-master-0123456789abcdef0123456789abcdef01234567/SKILL.md', data: SKILL_MD },
	{ name: 'skills-demo-skill-master-0123456789abcdef0123456789abcdef01234567/scripts/run.py', data: 'print(1)\n' },
	{ name: 'skills-demo-skill-master-0123456789abcdef0123456789abcdef01234567/logo.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
]);

const msListing = {
	success: true,
	data: {
		total: 89211,
		page_number: 1,
		page_size: 60,
		skills: [
			{ id: '@acme/demo-skill', display_name: 'Demo Skill', description: 'A demo.', category: 'developer-tools', downloads: 12 },
			{ id: 'acme/bad_name', display_name: '', description: '', category: 'other', downloads: 3 },
		],
	},
};

const msCalls = [];
const msFetch = async (url) => {
	msCalls.push(String(url));
	if (String(url).includes('/openapi/v1/skills')) {
		const body = Buffer.from(JSON.stringify(msListing));
		return {
			ok: true,
			status: 200,
			headers: { get: () => null },
			body: (async function* () {
				yield body;
			})(),
			async arrayBuffer() {
				return body;
			},
		};
	}
	return {
		ok: true,
		status: 200,
		headers: { get: () => null },
		body: (async function* () {
			yield msZip;
		})(),
		async arrayBuffer() {
			return msZip;
		},
	};
};
const msMarket = createSkillMarket({ fetchImpl: msFetch });

check('modelscope source keyword', () => assert.deepEqual(parseMarketSource('modelscope'), { kind: 'modelscope' }));
check('modelscope source url', () =>
	assert.deepEqual(parseMarketSource('https://www.modelscope.cn/skills'), { kind: 'modelscope' }));
check('github source through parseMarketSource', () =>
	assert.deepEqual(parseMarketSource('anthropics/skills'), { kind: 'github', owner: 'anthropics', repo: 'skills' }));
check('parseMarketSource rejects junk', () => assert.equal(parseMarketSource('nope nope'), null));

await checkAsync('modelscope list maps entries', async () => {
	const listing = await msMarket.list('modelscope');
	assert.equal(listing.source.kind, 'modelscope');
	assert.equal(listing.source.total, 89211);
	assert.equal(listing.archive, null);
	assert.equal(listing.skills.length, 2);
	assert.equal(listing.skills[0].name, 'Demo Skill');
	assert.equal(listing.skills[0].path, '@acme/demo-skill');
	assert.equal(listing.skills[0].valid, true);
	assert.equal(listing.skills[0].downloads, 12);
	assert.equal(listing.skills[1].name, 'bad_name');
	assert.equal(listing.skills[1].valid, false);
});

await checkAsync('modelscope list forwards the search term', async () => {
	msCalls.length = 0;
	await msMarket.list('modelscope', { search: 'demo skill' });
	const searchCall = msCalls.find((url) => url.includes('/openapi/v1/skills'));
	assert.ok(searchCall.includes('search=demo%20skill'), searchCall);
	assert.ok(searchCall.includes('page_size=60'), searchCall);
});

await checkAsync('modelscope files strip the wrapper directory', async () => {
	const bundle = await msMarket.files('modelscope', '@acme/demo-skill');
	const byPath = new Map(bundle.files.map((file) => [file.path, file]));
	assert.deepEqual([...byPath.keys()].sort(), ['SKILL.md', 'logo.png', 'scripts/run.py']);
	assert.equal(byPath.get('scripts/run.py').content, 'print(1)\n');
	assert.equal(byPath.get('logo.png').base64, Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'));
	assert.equal(bundle.source.kind, 'modelscope');
});

await checkAsync('modelscope archive url encodes the owner', async () => {
	msCalls.length = 0;
	await msMarket.files('modelscope', '@acme/demo-skill');
	const archiveCall = msCalls.find((url) => url.includes('/archive/zip/master'));
	assert.ok(archiveCall.includes('/skills/%40acme/demo-skill/archive/zip/master'), archiveCall);
});

await checkAsync('modelscope rejects a bad skill id', async () => {
	await assert.rejects(() => msMarket.files('modelscope', 'acme'), (error) => error.code === 'invalid-path');
});

await checkAsync('modelscope maps a missing archive to not-found', async () => {
	const missing = createSkillMarket({
		fetchImpl: async () => ({ ok: false, status: 404, headers: { get: () => null }, body: null }),
	});
	await assert.rejects(() => missing.files('modelscope', '@acme/demo-skill'), (error) => error.code === 'not-found');
});

await checkAsync('modelscope skill validates and installs', async () => {
	const bundle = await msMarket.files('modelscope', '@acme/demo-skill');
	const validation = validateSkillDirectory(bundle.files);
	assert.equal(validation.ok, true, JSON.stringify(validation));
	const home = await mkdtemp(join(tmpdir(), 'dsh-market-ms-'));
	const store = createSkillsStore({ dshHome: home, agentsHome: `${home}-agents` });
	const installed = await store.installDirectory({ files: validation.files });
	assert.equal(installed.ok, true, JSON.stringify(installed));
	const png = await readFile(join(home, 'skills', 'demo-skill', 'logo.png'));
	assert.deepEqual([...png], [0x89, 0x50, 0x4e, 0x47]);
	await rm(home, { recursive: true, force: true });
	await rm(`${home}-agents`, { recursive: true, force: true });
});

// --- binary install round-trip ---------------------------------------------
const home = await mkdtemp(join(tmpdir(), 'dsh-market-home-'));
const agents = await mkdtemp(join(tmpdir(), 'dsh-market-agents-'));

await checkAsync('installDirectory keeps binary bytes', async () => {
	const store = createSkillsStore({ dshHome: home, agentsHome: agents });
	const files = [
		{ path: 'SKILL.md', content: SKILL_MD },
		{ path: 'notes.txt', content: 'hello' },
		{ path: 'assets/icon.png', base64: Buffer.from([0x00, 0x01, 0x02, 0xff]).toString('base64') },
	];
	const validation = validateSkillDirectory(files);
	assert.equal(validation.ok, true, JSON.stringify(validation));
	const installed = await store.installDirectory({ files: validation.files });
	assert.equal(installed.ok, true, JSON.stringify(installed));
	const written = await readFile(join(home, 'skills', 'demo-skill', 'assets', 'icon.png'));
	assert.deepEqual([...written], [0x00, 0x01, 0x02, 0xff]);
	const text = await readFile(join(home, 'skills', 'demo-skill', 'notes.txt'), 'utf8');
	assert.equal(text, 'hello');
	const scanned = await store.scan();
	assert.equal(scanned.skills[0].name, 'demo-skill');
});

await checkAsync('validateSkillDirectory rejects bad base64', async () => {
	const result = validateSkillDirectory([{ path: 'SKILL.md', content: SKILL_MD }, { path: 'x.bin', base64: 'not base64!!' }]);
	assert.equal(result.ok, false);
	assert.equal(result.reason, 'invalid-entry');
});

await checkAsync('validateSkillDirectory rejects binary SKILL.md', async () => {
	const result = validateSkillDirectory([{ path: 'SKILL.md', base64: Buffer.from([0x00]).toString('base64') }]);
	assert.equal(result.ok, false);
	assert.equal(result.reason, 'invalid-entry');
});

await rm(home, { recursive: true, force: true });
await rm(agents, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
	console.log(failures.join('\n'));
	process.exitCode = 1;
}
