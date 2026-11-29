import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STORE = new URL('../lib/skills-store.js', import.meta.url);
const { createSkillsStore } = await import(STORE.href);

const home = await mkdtemp(join(tmpdir(), 'dsh-toggle-'));
const agentsHome = join(home, 'agents');
await mkdir(join(agentsHome, 'skills', 'ro-skill'), { recursive: true });
await writeFile(
	join(agentsHome, 'skills', 'ro-skill', 'SKILL.md'),
	'---\nname: ro-skill\ndescription: A shared skill that must never be moved by the toggle.\n---\n\nShared body.\n',
	'utf8',
);

const store = createSkillsStore({ dshHome: home, agentsHome });
let failures = 0;
function check(label, condition, detail) {
	if (condition) {
		console.log('PASS ' + label);
	} else {
		failures += 1;
		console.log('FAIL ' + label + (detail === undefined ? '' : ' :: ' + JSON.stringify(detail)));
	}
}

const DOC = '---\nname: demo-skill\ndescription: A demo skill used to prove that parking and restoring keeps the document intact.\n---\n\n# Demo\n\nRun the demo when the toggle test starts.\n';

// 1. clean baseline
let snapshot = await store.scan();
check('baseline has no demo-skill', snapshot.skills.every((skill) => skill.name !== 'demo-skill'), snapshot.skills.map((s) => s.name));
check('baseline has the two user roots', snapshot.roots.length === 2 && snapshot.roots[0].id === 'user-dsh' && snapshot.roots[1].id === 'user-agents', snapshot.roots.map((r) => r.id));

// 2. install
let result = await store.install({ content: DOC });
check('install ok', result.ok === true && result.skill.name === 'demo-skill', result);
const original = result.ok ? result.skill.path : null;

// 3. scan sees it live
snapshot = await store.scan();
check('scan sees demo-skill live', snapshot.skills.some((skill) => skill.name === 'demo-skill' && skill.disabled !== true), snapshot.skills.map((s) => [s.name, s.disabled]));

// 4. disable
result = await store.setEnabled('demo-skill', false);
check('disable ok and changed', result.ok === true && result.changed === true && result.disabled === true, result);
check('disable parks under .skill-catalog/disabled', typeof result.path === 'string' && result.path.includes('/.skill-catalog/disabled/'), result.path);

// 5. scan: exactly one record, flagged disabled
snapshot = await store.scan();
const demoRecords = snapshot.skills.filter((skill) => skill.name === 'demo-skill');
check('scan has exactly one demo-skill', demoRecords.length === 1, demoRecords.length);
check('parked record is disabled', demoRecords[0]?.disabled === true, demoRecords[0]);

// 6. preview still works while parked
const preview = await store.read('demo-skill');
check('read while parked returns the original bytes', preview.ok === true && preview.content === DOC, { ok: preview.ok, code: preview.code });

// 7. find prefers parked when nothing live
const found = await store.find('demo-skill');
check('find returns the parked record', found?.disabled === true && found?.editable === true, found);

// 8. idempotent
result = await store.setEnabled('demo-skill', false);
check('re-disable reports changed=false', result.ok === true && result.changed === false, result);

// 9. install over a parked copy is a conflict unless overwrite
result = await store.install({ content: DOC });
check('install without overwrite reports exists', result.ok === false && result.code === 'exists', result);
result = await store.install({ content: DOC, overwrite: true });
check('install with overwrite replaces the parked copy', result.ok === true, result);
const parkedEntries = await readdir(join(home, '.skill-catalog', 'disabled')).catch(() => []);
check('parking directory is empty after overwrite install', parkedEntries.length === 0, parkedEntries);
check('document survived the round trip', (await readFile(original, 'utf8')) === DOC);

// 10. directory skills round-trip too
result = await store.installDirectory({
	files: [
		{ path: 'SKILL.md', content: '---\nname: demo-pack\ndescription: A directory skill used to prove the packed round trip.\n---\n\nPack body.\n' },
		{ path: 'notes/README.md', content: 'extra file\n' },
	],
});
check('installDirectory ok', result.ok === true && result.skill.format === 'dir', result);
result = await store.setEnabled('demo-pack', false);
check('disable directory skill ok', result.ok === true && result.changed === true, result);
check('directory skill previews while parked', (await store.read('demo-pack')).ok === true);
result = await store.setEnabled('demo-pack', true);
check('re-enable directory skill ok', result.ok === true && result.changed === true && result.disabled === false, result);
const packNote = await readFile(join(home, 'skills', 'demo-pack', 'notes', 'README.md'), 'utf8').catch(() => '');
check('nested file restored', packNote === 'extra file\n', packNote);

// 11. error codes
check('unknown name -> not-found', (await store.setEnabled('nope-nope', false)).code === 'not-found');
check('bad name -> invalid-name', (await store.setEnabled('Bad_Name', false)).code === 'invalid-name');
check('shared root -> not-editable', (await store.setEnabled('ro-skill', false)).code === 'not-editable');

// 12. remove still works on a parked skill
await store.setEnabled('demo-skill', false);
result = await store.remove('demo-skill');
check('remove works on a parked skill', result.ok === true, result);
snapshot = await store.scan();
check('scan no longer lists demo-skill', snapshot.skills.every((skill) => skill.name !== 'demo-skill'));

await rm(home, { recursive: true, force: true });
console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
