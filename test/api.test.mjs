import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const INDEX = new URL('../index.js', import.meta.url);

const home = await mkdtemp(join(tmpdir(), 'dsh-api-'));
const agentsHome = join(home, 'agents');
await mkdir(join(agentsHome, 'skills', 'ro-skill'), { recursive: true });
await writeFile(
	join(agentsHome, 'skills', 'ro-skill', 'SKILL.md'),
	'---\nname: ro-skill\ndescription: A shared skill that the API must refuse to delete or disable.\n---\n\nShared body.\n',
	'utf8',
);
process.env.DSH_HOME = home;
process.env.DSH_AGENTS_HOME = agentsHome;

const mod = await import(INDEX.href);
const routes = new Map();
const ctx = {
	connection: { requestRejection: () => undefined },
	effect: (fn) => fn(),
	webServer: {
		register: (route) => {
			routes.set(route.kind + ':' + route.path, route);
			return () => {};
		},
	},
};
mod.apply(ctx);

function pickRoute(method, pathname) {
	if (routes.has('exact:' + pathname)) {
		return routes.get('exact:' + pathname);
	}
	for (const [key, route] of routes) {
		if (!key.startsWith('prefix:') || route.method !== undefined) {
			continue;
		}
		if (pathname.startsWith(route.path + '/') || pathname === route.path) {
			return route;
		}
	}
	return undefined;
}

function makeRequest(method, url, body, headers) {
	const payload = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
	const chunks = payload === '' ? [] : [Buffer.from(payload, 'utf8')];
	const finalHeaders = { ...headers };
	if (payload !== '' && finalHeaders['content-type'] === undefined) {
		finalHeaders['content-type'] = 'application/json';
	}
	const req = {
		method,
		url,
		headers: finalHeaders,
		resume() {},
		async *[Symbol.asyncIterator]() {
			for (const chunk of chunks) {
				yield chunk;
			}
		},
	};
	return req;
}

function makeResponse() {
	const out = { status: 0, headers: {}, body: '', ended: false };
	out.done = new Promise((resolve) => {
		out.resolve = resolve;
	});
	const res = {
		statusCode: 0,
		set statusCode(value) {
			out.status = value;
		},
		get statusCode() {
			return out.status;
		},
		get headersSent() {
			return out.ended;
		},
		setHeader(name, value) {
			out.headers[String(name).toLowerCase()] = value;
		},
		end(body) {
			out.body = body === undefined ? '' : String(body);
			out.ended = true;
			out.resolve();
		},
	};
	out.res = res;
	return out;
}

let failures = 0;
function check(label, condition, detail) {
	if (condition) {
		console.log('PASS ' + label);
	} else {
		failures += 1;
		console.log('FAIL ' + label + (detail === undefined ? '' : ' :: ' + JSON.stringify(detail)));
	}
}

async function call(method, target, body, headers) {
	const url = new URL('http://local' + target);
	const route = pickRoute(method, url.pathname);
	if (route === undefined) {
		return { status: 404, headers: {}, json: undefined, matched: false };
	}
	const req = makeRequest(method, url.pathname + url.search, body, headers);
	const out = makeResponse();
	route.handler(req, out.res, url);
	await Promise.race([
		out.done,
		new Promise((resolve) => setTimeout(resolve, 5000)),
	]);
	let json;
	try {
		json = out.body === '' ? undefined : JSON.parse(out.body);
	} catch {
		json = out.body;
	}
	return { status: out.status, headers: out.headers, json, matched: true };
}

const DOC =
	'---\nname: demo-skill\ndescription: A demo skill driven through the JSON API to prove the whole loop.\n---\n\n# Demo\n\nRun the demo when the API test starts.\n';
const BASE = '/dsh-skill-catalog';

// 1. list
let res = await call('GET', BASE + '/skills');
check('GET /skills is 200', res.status === 200, res.status);
check('GET /skills exposes roots, disabledRoot and limits', Array.isArray(res.json.roots) && typeof res.json.disabledRoot === 'string' && res.json.limits.bodyBytes > 0, Object.keys(res.json));
check('GET /skills starts with only the shared skill', res.json.skills.length === 1 && res.json.skills[0].name === 'ro-skill', res.json.skills.map((s) => s.name));

// 2. install
res = await call('POST', BASE + '/skills', { content: DOC });
check('POST /skills installs with 201', res.status === 201 && res.json.ok === true, { status: res.status, json: res.json });
const installedPath = res.json?.skill?.path;

// 3. list again
res = await call('GET', BASE + '/skills');
const demo = res.json.skills.find((skill) => skill.name === 'demo-skill');
check('installed skill is listed as editable', demo?.editable === true && demo?.disabled !== true, demo && { editable: demo.editable, disabled: demo.disabled });

// 4. disable via the new state route
res = await call('POST', BASE + '/skills/demo-skill/state', { enabled: false });
check('POST state disables', res.status === 200 && res.json.disabled === true && res.json.changed === true, { status: res.status, json: res.json });

// 5. disabled record is visible and flagged
res = await call('GET', BASE + '/skills');
const parked = res.json.skills.filter((skill) => skill.name === 'demo-skill');
check('disabled skill still listed once', parked.length === 1 && parked[0].disabled === true, parked.map((s) => s.disabled));
check('disabled skill is excluded from unused', res.json.usage.unused.includes('demo-skill') === false, res.json.usage.unused);

// 6. content still readable while parked
res = await call('GET', BASE + '/skills/content?name=demo-skill');
check('content readable while disabled', res.status === 200 && res.json.content === DOC, { status: res.status, code: res.json?.code });

// 7. enable again
res = await call('POST', BASE + '/skills/demo-skill/state', { enabled: true });
check('POST state enables', res.status === 200 && res.json.disabled === false && res.json.changed === true, res.json);

// 8. validation errors
res = await call('POST', BASE + '/skills/demo-skill/state', { enabled: 'yes' });
check('non-boolean enabled is 400 invalid-payload', res.status === 400 && res.json.code === 'invalid-payload', res.json);
res = await call('POST', BASE + '/skills/does-not-exist/state', { enabled: false });
check('unknown name is 404', res.status === 404 && res.json.code === 'not-found', res.json);
res = await call('POST', BASE + '/skills/ro-skill/state', { enabled: false });
check('shared root disable is 409 not-editable', res.status === 409 && res.json.code === 'not-editable', res.json);

// 9. dry-run validate
res = await call('POST', BASE + '/skills/validate', { content: '---\nname: Bad Name\n---\nbody\n' });
check('validate returns 200 with ok:false', res.status === 200 && res.json.ok === false && typeof res.json.reason === 'string', res.json);

// 10. media type fence
res = await call('POST', BASE + '/skills', { content: DOC }, { 'content-type': 'text/plain' });
check('wrong content-type is 415', res.status === 415 && res.json.code === 'unsupported-media-type', res.json);

// 11. delete
res = await call('DELETE', BASE + '/skills/ro-skill');
check('delete on shared root is 409 not-editable', res.status === 409, res.json);
res = await call('DELETE', BASE + '/skills/demo-skill');
check('delete removes the skill', res.status === 200 && res.json.ok === true, res.json);
res = await call('DELETE', BASE + '/skills/demo-skill');
check('second delete is 404', res.status === 404, res.json);

// 12. method fences
res = await call('PUT', BASE + '/skills');
check('PUT /skills is 405 with allow header', res.status === 405 && res.headers.allow === 'GET, POST', { status: res.status, allow: res.headers.allow });

// 13. usage route
res = await call('GET', BASE + '/usage');
check('GET /usage is 200', res.status === 200 && res.json.ok === true, res.status);

// 14. untouched filesystem
check('install left a real document', typeof installedPath === 'string' && installedPath.endsWith('/skills/demo-skill/SKILL.md'), installedPath);
check('shared skill never moved', await (async () => (await import('node:fs/promises')).access(join(agentsHome, 'skills', 'ro-skill', 'SKILL.md')).then(() => true, () => false))() === true);

await rm(home, { recursive: true, force: true });
console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
