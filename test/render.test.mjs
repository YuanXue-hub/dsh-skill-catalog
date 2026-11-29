import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const CLIENT = new URL('../client.js', import.meta.url);
const code = readFileSync(CLIENT, 'utf8');

// ---------------------------------------------------------------- fake DOM
const listeners = [];
const documentStub = {
	baseURI: 'http://127.0.0.1:52220/',
	addEventListener: (type, fn) => listeners.push([type, fn]),
	removeEventListener: () => {},
	createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
};

// ---------------------------------------------------------------- mini react
let hooks = new Map();
let cursor = 0;
let currentKey = 'root';
let dirty = false;
let effectQueue = [];
const ranEffects = new Set();

function store(key) {
	let entry = hooks.get(key);
	if (entry === undefined) {
		entry = { values: [] };
		hooks.set(key, entry);
	}
	return entry;
}
function useState(initial) {
	const entry = store(currentKey);
	const index = cursor++;
	if (!(index in entry.values)) {
		entry.values[index] = typeof initial === 'function' ? initial() : initial;
	}
	const set = (next) => {
		entry.values[index] = typeof next === 'function' ? next(entry.values[index]) : next;
		dirty = true;
	};
	return [entry.values[index], set];
}
function useEffect(fn) {
	const index = cursor++;
	const id = currentKey + '#' + index;
	if (!ranEffects.has(id)) {
		ranEffects.add(id);
		effectQueue.push(fn);
	}
}
function useRef(initial) {
	const entry = store(currentKey);
	const index = cursor++;
	if (!(index in entry.values)) {
		entry.values[index] = { current: initial };
	}
	return entry.values[index];
}
function useMemo(fn) {
	const entry = store(currentKey);
	const index = cursor++;
	if (!(index in entry.values)) {
		entry.values[index] = fn();
	}
	return entry.values[index];
}
function useCallback(fn) {
	cursor++;
	return fn;
}

function useReducer(reducer, initial) {
	const [state, setState] = useState(initial);
	return [state, (action) => setState((previous) => reducer(previous, action))];
}

const React = {
	createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
	useState,
	useEffect,
	useRef,
	useMemo,
	useCallback,
	useReducer,
	Fragment: 'Fragment',
};

// ---------------------------------------------------------------- translate
const dictionaries = new Map();
function makeTranslator(ns) {
	return (key, vars) => {
		const table = dictionaries.get(ns) ?? {};
		let value = table[key];
		if (typeof value !== 'string') {
			return key;
		}
		if (vars !== undefined) {
			value = value.replace(/\{(\w+)\}/g, (match, name) => (vars[name] === undefined ? match : String(vars[name])));
		}
		return value;
	};
}

// ---------------------------------------------------------------- module load
let mod;
const sandbox = {
	window: {
		__ModuleLoader__: {
			load: (definition) => {
				mod = definition.factory((name) => {
					if (name === 'react') {
						return React;
					}
					throw new Error('unexpected require: ' + name);
				});
			},
		},
		localStorage: {
			getItem: () => null,
			setItem: () => {},
		},
	},
	document: documentStub,
	URL,
	fetch: async () => {
		throw new Error('fetch should not be called during this render test');
	},
	console,
	setTimeout,
	clearTimeout,
	queueMicrotask,
	Promise,
	Date,
	Math,
	JSON,
	Object,
	Array,
	String,
	Number,
	Boolean,
	RegExp,
	Error,
	TypeError,
	Map,
	Set,
	Symbol,
	isFinite,
	isNaN,
	parseInt,
	parseFloat,
	encodeURIComponent,
	decodeURIComponent,
	Intl,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(code, sandbox);

if (mod === undefined) {
	console.error('module did not register');
	process.exit(1);
}

// ---------------------------------------------------------------- capture UI
let MainPanel;
let PanelLabel;
let SidebarComponent;
const ctx = {
	effect: (fn) => {
		fn();
	},
	locale: {
		register: (ns, tables) => {
			dictionaries.set(ns, tables.en);
		},
		bind: (ns) => makeTranslator(ns),
		subscribe: () => () => {},
	},
	slots: {
		inject: (slot, factory) => {
			const result = factory();
			if (slot === 'main') {
				MainPanel = result;
			}
		},
		register: (definition, component) => {
			if (definition.name === 'main') {
				MainPanel = component;
			}
			if (definition.name === 'sidebar.panellist') {
				PanelLabel = definition.label;
				SidebarComponent = component;
			}
			return component;
		},
	},
};
mod.apply(ctx);

if (typeof MainPanel !== 'function') {
	console.error('main panel was not registered');
	process.exit(1);
}

// ---------------------------------------------------------------- renderer
function renderNode(node, path) {
	if (node === null || node === undefined || node === false || node === true) {
		return null;
	}
	if (typeof node === 'string' || typeof node === 'number') {
		return { text: String(node) };
	}
	if (Array.isArray(node)) {
		return node.map((child, index) => renderNode(child, path + '[' + index + ']')).filter((child) => child !== null);
	}
	const type = node.type;
	const props = node.props ?? {};
	if (typeof type === 'function') {
		const previousKey = currentKey;
		const previousCursor = cursor;
		currentKey = (type.name || 'anonymous') + '@' + path;
		cursor = 0;
		const out = type(props);
		currentKey = previousKey;
		cursor = previousCursor;
		return renderNode(out, path + '>' + (type.name || 'anonymous'));
	}
	const children = renderNode(props.children ?? [], path + '>');
	return { tag: type, props, children };
}

function renderTree() {
	cursor = 0;
	currentKey = 'root';
	return renderNode(React.createElement(MainPanel), 'panel');
}

async function settle() {
	let tree;
	for (let pass = 0; pass < 40; pass += 1) {
		dirty = false;
		tree = renderTree();
		const effects = effectQueue.splice(0);
		for (const effect of effects) {
			effect();
		}
		await new Promise((resolve) => setTimeout(resolve, 5));
		if (!dirty && effectQueue.length === 0 && effects.length === 0) {
			// two consecutive quiet passes means async work has landed
			dirty = false;
			tree = renderTree();
			const trailing = effectQueue.splice(0);
			for (const effect of trailing) {
				effect();
			}
			await new Promise((resolve) => setTimeout(resolve, 5));
			if (!dirty) {
				return renderTree();
			}
		}
	}
	return tree;
}

function texts(node, out = []) {
	if (node === null || node === undefined) {
		return out;
	}
	if (Array.isArray(node)) {
		for (const child of node) {
			texts(child, out);
		}
		return out;
	}
	if (typeof node.text === 'string') {
		out.push(node.text);
		return out;
	}
	texts(node.children, out);
	return out;
}

function find(node, predicate, out = []) {
	if (node === null || node === undefined) {
		return out;
	}
	if (Array.isArray(node)) {
		for (const child of node) {
			find(child, predicate, out);
		}
		return out;
	}
	if (typeof node === 'object' && node.tag !== undefined && predicate(node)) {
		out.push(node);
	}
	if (typeof node === 'object' && node.children !== undefined) {
		find(node.children, predicate, out);
	}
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

const now = Date.now();
const skillsPayload = {
	ok: true,
	generatedAt: new Date(now).toISOString(),
	home: '/tmp/home',
	disabledRoot: '~/.dsh/.skill-catalog/disabled',
	roots: [
		{ id: 'user-dsh', display: '~/.dsh/skills', editable: true, exists: true },
		{ id: 'user-agents', display: '~/.agents/skills', editable: false, exists: true },
	],
	skills: [
		{
			name: 'demo-skill',
			description: 'A demo skill used to prove that the card grid renders every fact it should.',
			path: '/tmp/home/skills/demo-skill/SKILL.md',
			format: 'dir',
			source: 'user-dsh',
			editable: true,
			shadowed: false,
			lint: { hints: [{ code: 'body-thin', severity: 'warn' }], catalogLine: 'A demo skill', descriptionLength: 72, bodyLength: 120 },
			usage: { calls: 4, sessions: 2, model: 1, user: 3, lastTime: now - 86_400_000 },
		},
		{
			name: 'parked-skill',
			description: 'A skill the user parked, so it must render as disabled and be exempt from idle counts.',
			path: '/tmp/home/.skill-catalog/disabled/parked-skill/SKILL.md',
			format: 'dir',
			source: 'user-dsh',
			editable: true,
			disabled: true,
			shadowed: false,
			lint: { hints: [], catalogLine: 'Parked', descriptionLength: 60, bodyLength: 200 },
			usage: null,
		},
		{
			name: 'ro-skill',
			description: 'A shared skill living in the agents root that this machine cannot edit.',
			path: '/tmp/agents/skills/ro-skill/SKILL.md',
			format: 'flat',
			source: 'user-agents',
			editable: false,
			shadowed: false,
			lint: { hints: [], catalogLine: 'Shared', descriptionLength: 50, bodyLength: 40 },
			usage: null,
		},
	],
	usage: {
		scannedFiles: 15,
		skippedFiles: 0,
		truncated: false,
		failedFiles: 0,
		decodeError: null,
		hasZstd: true,
		totalCalls: 8,
		modelCalls: 6,
		userCalls: 2,
		sessionsWithSkills: 3,
		timeline: {},
		firstTime: now - 5 * 86_400_000,
		lastTime: now - 86_400_000,
		unused: ['parked-skill', 'ro-skill'],
	},
	limits: { skillBytes: 524288, bodyBytes: 2097152 },
};

const marketPayload = {
	ok: true,
	defaultSource: 'anthropics/skills',
	source: { kind: 'github', owner: 'anthropics', repo: 'skills', ref: 'main', url: 'https://github.com/anthropics/skills' },
	archive: { bytes: 1234567, entries: 544 },
	skills: [
		{ name: 'canvas-design', path: 'skills/canvas-design', description: 'Create visual art on canvas.', files: 83, bytes: 4096000, valid: true },
		{ name: 'theme-factory', path: 'skills/theme-factory', description: 'Theme assets for slides.', files: 5, bytes: 20480, valid: true },
		{ name: 'Broken_Name', path: 'skills/broken', files: 2, bytes: 100, valid: false },
	],
};

const seen = [];
function jsonResponse(body, status) {
	const payload = JSON.stringify(body);
	return {
		ok: (status ?? 200) < 400,
		status: status ?? 200,
		async text() {
			return payload;
		},
	};
}

sandbox.fetch = async (url, options) => {
	const href = String(url);
	const method = options?.method ?? 'GET';
	seen.push({ url: href, method, body: options?.body });
	if (href.includes('/dsh-skill-catalog/market')) {
		if (method === 'POST') {
			return jsonResponse({ ok: true, skill: { name: 'canvas-design' }, replaced: false }, 201);
		}
		return jsonResponse(marketPayload);
	}
	if (href.includes('/dsh-skill-catalog/skills')) {
		return jsonResponse(skillsPayload);
	}
	return jsonResponse({ ok: true, scannedFiles: 0 });
};

// ---------------------------------------------------------------- assertions
const event = () => ({ stopPropagation() {}, preventDefault() {} });

let tree = await settle();
let all = texts(tree).join(' | ');
check('panel renders without throwing', all.length > 0);
check('all three skills appear', all.includes('demo-skill') && all.includes('parked-skill') && all.includes('ro-skill'), all.slice(0, 200));
check('disabled badge renders', all.includes('Disabled'), all);
check('read-only badge renders', all.includes('Read-only'), all);
check('usage line renders', all.includes('Loaded 4×'), all.slice(0, 400));
check('count chip renders', all.includes('3 skills'), all);
check('tabs render', all.includes('Skills') && all.includes('Usage') && all.includes('Install'));
check('header keeps only the refresh action', find(tree, (node) => node.props?.className === 'dskm-headActions').map((node) => texts(node).join(' ')).join(' ').trim() === 'Refresh');
check('root foot renders', all.includes('Installed into'), all.slice(-200));
check('toggle switch exists per editable skill', find(tree, (node) => node.props?.role === 'switch').length === 2, find(tree, (node) => node.props?.role === 'switch').length);
check('search input exists', find(tree, (node) => node.tag === 'input' && node.props?.type === 'search').length === 1);
check('no button carries an icon', find(tree, (node) => node.tag === 'button').filter((node) => JSON.stringify(node.children).includes('"tag":"svg"')).length === 0);
check('toolbar filters exist', find(tree, (node) => node.props?.['aria-pressed'] !== undefined).length === 3);

// filter by "parked"
const search = find(tree, (node) => node.tag === 'input' && node.props?.type === 'search')[0];
search.props.onChange({ target: { value: 'parked' } });
tree = await settle();
all = texts(tree).join(' | ');
check('search narrows to one card', all.includes('parked-skill') && !all.includes('demo-skill') && !all.includes('ro-skill'), all.slice(0, 200));
check('filtered count shows 1 of 3', all.includes('1 of 3'), all);

// clear search via the clear button
const clear = find(tree, (node) => node.tag === 'button' && node.props?.['aria-label'] === 'Clear')[0];
check('clear button appears while searching', clear !== undefined);
clear.props.onClick(event());
tree = await settle();
all = texts(tree).join(' | ');
check('clearing the search restores all cards', all.includes('demo-skill') && all.includes('ro-skill'));

// disabled-only filter
const offFilter = find(tree, (node) => node.tag === 'button' && node.props?.children?.[0] === 'Disabled' && node.props?.['aria-pressed'] !== undefined)[0];
check('disabled filter button exists', offFilter !== undefined);
offFilter.props.onClick(event());
tree = await settle();
all = texts(tree).join(' | ');
check('disabled filter shows only the parked skill', all.includes('parked-skill') && !all.includes('demo-skill'), all.slice(0, 200));

// back to all, then switch to the monitor tab
const allFilter = find(tree, (node) => node.tag === 'button' && node.props?.['aria-pressed'] !== undefined && node.props.children?.[0] === 'All')[0];
allFilter.props.onClick(event());
tree = await settle();
const monitorTab = find(tree, (node) => node.props?.role === 'tab' && node.props.children?.[0] === 'Usage')[0];
check('monitor tab exists', monitorTab !== undefined);
monitorTab.props.onClick(event());
tree = await settle();
all = texts(tree).join(' | ');
check('monitor tab renders the dashboard', all.includes('Usage') && all.includes('loads') && all.includes('Never loaded'), all.slice(0, 300));
check('idle list skips the disabled skill', !all.includes('parked-skill'), all.slice(0, 300));
check('idle list keeps the never-loaded shared skill', all.includes('ro-skill'), all.slice(0, 300));
check('dashboard chart renders', find(tree, (node) => node.tag === 'span' && node.props?.className === 'dskm-baseline').length === 1);
check('dashboard table renders', find(tree, (node) => node.props?.className === 'dskm-tableRow').length >= 1);

// switch back to the skills tab
const skillTab = find(tree, (node) => node.props?.role === 'tab' && node.props.children?.[0] === 'Skills')[0];
check('skills tab exists on the dashboard', skillTab !== undefined);
skillTab.props.onClick(event());
tree = await settle();

// expand the model view for the first skill
const modelToggle = find(tree, (node) => node.tag === 'button' && node.props?.['aria-expanded'] !== undefined)[0];
check('model view toggle exists', modelToggle !== undefined);
modelToggle.props.onClick(event());
tree = await settle();
all = texts(tree).join(' | ');
check('model view expands on click', all.includes('A demo skill') && all.includes('72 of 500 characters'), all.slice(0, 300));

// arm the delete confirmation
const deleteLink = find(tree, (node) => node.tag === 'button' && String(node.props?.className).includes('dskm-link--danger'))[0];
check('delete link exists', deleteLink !== undefined);
deleteLink.props.onClick(event());
tree = await settle();
all = texts(tree).join(' | ');
check('delete asks for confirmation', all.includes('Confirm delete'), all.slice(0, 300));

// install tab: local install panel + catalog list
const installTab = find(tree, (node) => node.props?.role === 'tab' && node.props.children?.[0] === 'Install')[0];
check('install tab exists', installTab !== undefined);
installTab.props.onClick(event());
tree = await settle();
all = texts(tree).join(' | ');
check('install tab renders both panels', all.includes('Local install') && all.includes('Skill catalog'), all.slice(0, 300));
check('local install offers folder and zip pickers', all.includes('Upload folder') && all.includes('Upload .zip file'), all.slice(0, 300));
check('market is idle until loaded', all.includes('Load catalog') && !all.includes('canvas-design'), all.slice(0, 300));
const loadMarket = find(tree, (node) => node.tag === 'button' && node.props.children?.[0] === 'Load catalog')[0];
check('market load button exists', loadMarket !== undefined);
loadMarket.props.onClick(event());
tree = await settle();
all = texts(tree).join(' | ');
check('market lists skills after load', all.includes('canvas-design') && all.includes('theme-factory') && all.includes('Broken_Name'), all.slice(0, 400));
check('market count renders', all.includes('3 skills in this catalog'), all.slice(0, 400));
check('market shows the resolved source', all.includes('anthropics/skills@main'), all.slice(0, 400));
check('invalid market entry is flagged', all.includes('Invalid'), all.slice(0, 400));
check('market rows offer install', find(tree, (node) => node.tag === 'li' && node.props?.className === 'dskm-marketRow').length === 3);
const marketSearch = find(tree, (node) => node.tag === 'input' && node.props?.type === 'search')[0];
marketSearch.props.onChange({ target: { value: 'canvas' } });
tree = await settle();
all = texts(tree).join(' | ');
check('market filter narrows the list', all.includes('canvas-design') && !all.includes('theme-factory'), all.slice(0, 300));
check('market filtered count renders', all.includes('1 of 3'), all.slice(0, 300));
const installButtons = find(tree, (node) => node.tag === 'button' && node.props.children?.[0] === 'Install' && String(node.props?.className ?? '').includes('dskm-btn'));
check('market install button exists', installButtons.length === 1, installButtons.length);
installButtons[0].props.onClick(event());
tree = await settle();
const marketCall = seen.find((call) => call.method === 'POST' && call.url.includes('/dsh-skill-catalog/market'));
check('market install posts source and path', marketCall !== undefined && JSON.parse(marketCall.body).path === 'skills/canvas-design' && JSON.parse(marketCall.body).source === 'anthropics/skills@main', marketCall);

// enable switch posts to the state route
const backTab = find(tree, (node) => node.props?.role === 'tab' && node.props.children?.[0] === 'Skills')[0];
backTab.props.onClick(event());
tree = await settle();
const calls = [];
sandbox.fetch = async (url, options) => {
	calls.push({ url: String(url), method: options?.method, body: options?.body });
	const payload = JSON.stringify({ ok: true, name: 'parked-skill', disabled: false, changed: true });
	return { ok: true, status: 200, async text() { return payload; } };
};
const switchButton = find(tree, (node) => node.props?.role === 'switch' && String(node.props?.['aria-label']).includes('parked-skill'))[0];
check('disabled skill has an enable switch', switchButton !== undefined, find(tree, (node) => node.props?.role === 'switch').length);
switchButton.props.onClick(event());
tree = await settle();
const toggleCall = calls.find((call) => call.url.includes('/state'));
check('enable posts to /state with enabled:true', toggleCall !== undefined && toggleCall.method === 'POST' && JSON.parse(toggleCall.body).enabled === true, toggleCall);
check('sidebar label resolves', typeof PanelLabel === 'function' && PanelLabel() === 'Skills', typeof PanelLabel === 'function' ? PanelLabel() : undefined);
check('sidebar component renders an icon', typeof SidebarComponent === 'function' && (() => {
	currentKey = 'sidebar';
	const previous = currentKey;
	const rendered = SidebarComponent({});
	return rendered !== null && rendered !== undefined;
})());

console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
