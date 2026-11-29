/**
 * Browser half of the skills manager: a "Skills" panel in the left sidebar.
 *
 * The sidebar entry and the central panel share one id (`PANEL_ID`): the
 * sidebar owns the icon button, the shell dispatches that id to `main`.
 *
 * Lists the agent skills the harness can see from the two user-level roots,
 * lets the user upload `<name>.md` / `SKILL.md` documents (validated on the
 * host before anything is written), previews a document, and deletes the
 * skills this plugin installed. All host access goes through the same-origin
 * JSON API registered by `index.js`.
 *
 * Written without JSX: the client bundle is loaded by the harness module
 * loader, which evaluates this file as-is.
 */

window.__ModuleLoader__.load({
	id: 'dsh-skill-catalog',
	factory(require) {
		const React = require('react');
		const h = React.createElement;
		const { useCallback, useEffect, useRef, useState } = React;

		const NS = 'skill-catalog';
		const API_ROOT = 'dsh-skill-catalog';
		const MAX_SKILL_BYTES = 512 * 1024;
		/** Mirror of the host's MAX_SKILL_DIRECTORY_BYTES, for pre-flight checks. */
		const MAX_SKILL_DIRECTORY_BYTES = 8 * 1024 * 1024;
		/** Mirror of the host's MAX_UNPACK_BYTES: the largest .zip we upload. */
		const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
		/** Catalog used when the source field is left empty; mirrors the host. */
		const DEFAULT_MARKET_SOURCE = 'anthropics/skills';
		const MODELSCOPE_SOURCE = 'modelscope';
		/** Mirror of the host's MAX_SKILL_DIRECTORY_FILES. */
		const MAX_SKILL_DIRECTORY_FILES = 200;
		/** The document the harness looks for inside a directory-style skill. */
		const SKILL_DOCUMENT_NAME = 'SKILL.md';

		/** Sidebar cell id and the `main` key the shell dispatches for it. */
		const PANEL_ID = 'skill-catalog';
		/** Position among the sidebar panel icons (scratchpad is 30). */
		const PANEL_ORDER = 40;

		/** localStorage key for the dashboard span choice. */
		const SPAN_KEY = 'dsh.skill-catalog.span';

		/** @type {Record<string, string>} */
		const EN = {
			nav: 'Skills',
			tabSkills: 'Skills',
			tabMonitor: 'Usage',
			tabInstall: 'Install',
			searchPlaceholder: 'Search by name or description',
			searchClear: 'Clear',
			countLabel: '{count} skills',
			countOne: '1 skill',
			countFiltered: '{shown} of {total}',
			filterAll: 'All',
			filterOn: 'Enabled',
			filterOff: 'Disabled',
			badgeDisabled: 'Disabled',
			actionDisable: 'Disable',
			actionEnable: 'Enable',
			toggleLabelDisable: 'Disable {name}',
			toggleLabelEnable: 'Enable {name}',
			disabledNotice: 'Disabled "{name}".',
			enabledNotice: 'Enabled "{name}".',
			toggleFailed: 'Could not change this skill.',
			emptyMatchTitle: 'No skills match',
			emptyMatchBody: 'Try another search term, or clear the filters.',
			title: 'Skills',
			subtitle: 'Skills this machine offers the assistant — with real load counts from session logs.',
			refresh: 'Refresh',
			uploadBtn: 'Upload skill',
			uploadFolderBtn: 'Upload folder',
			uploadZipBtn: 'Upload .zip file',
			loadingLabel: 'Loading skills…',
			emptyTitle: 'No skills installed yet',
			emptyBody: 'Install a skill folder or a .zip package, or pick one from the catalog.',
			emptyInstall: 'Choose a folder',
			retry: 'Try again',
			loadError: 'Could not load skills.',
			installRoot: 'Installed into {path}',
			badgeReadonly: 'Read-only',
			badgeModelOff: 'Model cannot invoke',
			badgeUserOff: 'Not user invocable',
			badgeShadowed: 'Shadowed',
			deleteSkill: 'Delete',
			confirmDelete: 'Confirm delete',
			cancel: 'Cancel',
			removing: 'Deleting…',
			deletedNotice: 'Deleted "{name}".',
			installedNotice: 'Installed "{name}".',
			replacedNotice: 'Replaced "{name}".',
			installFailed: 'Install failed.',
			deleteFailed: 'Delete failed.',
			previewClose: 'Close',
			previewLoading: 'Loading…',
			previewFailed: 'Could not read this document.',
			uploadTitle: 'Upload a skill',
			uploadHint: 'A Markdown file with a YAML frontmatter block. The file name does not matter: the skill is stored under the name inside it.',
			uploadFolderTitle: 'Upload a skill folder',
			uploadFolderHint: 'A folder containing SKILL.md at its root and any scripts, templates or assets it needs. The folder name does not matter: the skill is stored under the name inside SKILL.md.',
			uploadParsing: 'Checking the file…',
			uploadFolderParsing: 'Checking the folder…',
			uploadZipTitle: 'Install from a .zip package',
			uploadZipHint: 'A .zip whose root contains SKILL.md, plus any scripts or assets it needs. Nested one folder deep is fine: the wrapper folder is stripped.',
			uploadZipParsing: 'Unpacking the archive…',
			uploadZipRejected: 'This archive cannot be installed yet.',
			uploadRejected: 'This file cannot be installed yet.',
			uploadFolderRejected: 'This folder cannot be installed yet.',
			filesLabel: 'Files',
			fileCount: '{count} file(s)',
			directoryLabel: 'Folder',
			fieldName: 'Name',
			fieldDescription: 'Description',
			fieldWhenToUse: 'When to use',
			fieldModel: 'Model invocation',
			fieldUser: 'User invocation',
			fieldBody: 'Document size',
			modelOn: 'allowed',
			modelOff: 'disabled',
			userOn: 'allowed',
			userOff: 'disabled',
			conflictTitle: 'A skill named "{name}" already exists',
			conflictBody: 'Installing replaces the existing file.',
			conflictOverwrite: 'Replace the existing skill',
			shadowsTitle: 'This hides "{name}"',
			shadowsBody: 'A read-only skill with the same name already exists; yours takes priority for new sessions.',
			doInstall: 'Install',
			installing: 'Installing…',
			dropHere: 'Drop the skill folder or .zip to install',
			errNotZip: 'Choose a .zip file, or drop a skill folder.',
			errZipTooLarge: 'That archive is larger than {limit}.',
			installLocalTitle: 'Local install',
			installLocalHint: 'Install a skill from this machine: pick its folder, or an archive that contains it.',
			installLocalDropHint: 'You can also drop a folder or a .zip anywhere on this page.',
			marketTitle: 'Skill catalog',
			marketHint: 'A GitHub repository (every folder with a SKILL.md at its root is one entry), or the literal "modelscope" for the ModelScope skills center. Installs the whole folder; press Enter in the filter to search ModelScope server-side.',
			marketSourceLabel: 'Source',
			marketLoad: 'Load catalog',
			marketReload: 'Reload catalog',
			marketLoading: 'Loading…',
			marketFailed: 'Could not load this catalog.',
			marketSearchPlaceholder: 'Filter by name or path — Enter to search',
			marketCount: '{count} skills in this catalog',
			marketEmpty: 'No skill in this catalog matches the filter.',
			marketInvalid: 'Invalid',
			marketTotal: '{count} skills',
			marketDownloads: '{count} downloads',
			marketTooLarge: 'Too large',
			marketInstall: 'Install',
			marketOverwrite: 'Replace',
			marketConflictNote: 'A skill named "{name}" is already installed.',
			errNetwork: 'Cannot reach the local host service. Try reloading the page.',
			errHttp: 'The host answered with status {status}.',
			errFileTooLarge: 'That file is larger than {limit}.',
			errFolderTooLarge: 'That folder is larger than {limit}.',
			errNotMarkdown: 'Choose a .md file.',
			errReadFile: 'Could not read that file.',
			errNoSkillMd: 'The folder must contain a SKILL.md at its root.',
			errReadFolder: 'Could not read that folder.',
			errEmptyFolder: 'The folder is empty.',
			errGeneric: 'Something went wrong.',
			reasonMissingFrontmatter: 'The file must start with a "---" frontmatter block.',
			reasonInvalidYaml: 'The frontmatter is not valid YAML.',
			reasonMissingName: 'The frontmatter needs a "name".',
			reasonInvalidName: 'The name must be lowercase letters, digits and single hyphens (e.g. "pdf-report").',
			reasonMissingDescription: 'The frontmatter needs a "description".',
			reasonInvalidInvocation: 'The invocation flags must be booleans.',
			reasonLegacyField: 'Use "disable-model-invocation" / "user-invocable" instead of the old field names.',
			reasonTooLarge: 'The document is too large.',
			reasonUnreadable: 'The file could not be read.',
			reasonInvalidContent: 'The file content is not text.',
			reasonMissing: 'The skill is invalid.',
			reasonEmptyDirectory: 'The folder has no files.',
			reasonTooManyFiles: 'The folder has too many files.',
			reasonInvalidEntry: 'A file entry is missing a path or content.',
			reasonInvalidPath: 'A file path escapes the skill folder or is absolute.',
			reasonDuplicatePath: 'The same file path appears more than once.',
			reasonFileTooLarge: 'A file inside the folder is too large.',
			reasonDirectoryTooLarge: 'The folder is too large.',
			reasonMissingSkillMd: 'The folder must contain a SKILL.md at its root.',
			sourceUserDsh: 'Personal',
			sourceUserAgents: 'Shared agents',
			sourceBundled: 'Bundled',
			sourceCustom: 'Custom',
			sourceWorkspace: 'Workspace: {name}',
			catalogHeading: 'Model view',
			previewSource: 'Source',
			budgetUsed: '{used} of 500 characters',
			modelReady: 'Nothing to fix here.',
			usageLine: '{calls}, {when}',
			dashboardHeading: 'Skill usage',
			figureLoads: 'Loads',
			figureModel: 'Chosen by model',
			figureGesture: 'Typed by you',
			figureIdle: 'Never loaded',
			figureNoLoads: 'nothing recorded yet',
			figureShare: '{percent}% of all loads',
			figureGestureNote: 'from /name in a prompt',
			figureIdleNote: 'installed but never used',
			figureIdleClean: 'every skill has been used',
			activityRange: 'back to {from}',
			activityAria: '{count} skill loads recorded on this machine',
			activityDay: '{day}: {count}',
			spanLabel: 'Chart span',
			spanSeven: '7 days',
			spanThirty: '30 days',
			spanNinety: '90 days',
			figureActiveDays: '{count} active days',
			chartDensity: '{active} of {total} days had a load',
			columnSkill: 'Skill',
			columnLoads: 'Loads',
			columnModel: 'Model',
			columnGesture: 'Typed',
			columnLast: 'Last',
			tableNoLoads: 'No skill has been loaded yet. Ask for a task a skill covers, and check whether the model reaches for it.',
			idleLine: 'Never loaded: {names}',
			usageNever: 'Never loaded',
			usageCalls: 'Loaded {count}×',
			usageCallsOne: 'Loaded once',
			usageToday: 'today',
			usageYesterday: 'yesterday',
			usageDaysAgo: '{count} days ago',
			usageUnknown: 'No session history',
			hintDescriptionMissing: 'Description is empty — the model cannot tell when to use it.',
			hintDescriptionShort: 'Only {count} characters. Name a concrete situation.',
			hintDescriptionNoTrigger: 'No trigger condition. Say when it applies.',
			hintDescriptionTruncated: '{count} characters — the model sees only the first 497.',
			hintWhenToUseMissing: 'No whenToUse line; adding one sharpens the trigger.',
			hintBodyThin: 'Only {count} characters of instructions.',
			closeCatalog: 'Close',
			diagTitle: 'Session log scan issue',
			diagNoZstd: 'This runtime cannot read the compressed session logs (zstd support is missing). Statistics stay empty until the host runs on Node ≥ 22.2.0.',
			diagDecodeError: 'A session log could not be decoded: {error}',
			diagFailedFiles: '{count} session file(s) could not be read and were skipped.',
		};

		/** @type {Record<string, string>} */
		const ZH = {
			nav: '技能',
			tabSkills: '技能',
			tabMonitor: '监控',
			tabInstall: '安装',
			searchPlaceholder: '搜索名称或描述',
			searchClear: '清除',
			countLabel: '{count} 个技能',
			countOne: '1 个技能',
			countFiltered: '{shown} / {total}',
			filterAll: '全部',
			filterOn: '已启用',
			filterOff: '已禁用',
			badgeDisabled: '已禁用',
			actionDisable: '禁用',
			actionEnable: '启用',
			toggleLabelDisable: '禁用「{name}」',
			toggleLabelEnable: '启用「{name}」',
			disabledNotice: '已禁用「{name}」。',
			enabledNotice: '已启用「{name}」。',
			toggleFailed: '切换失败。',
			emptyMatchTitle: '没有匹配的技能',
			emptyMatchBody: '换个关键词，或清除筛选。',
			title: '技能',
			subtitle: '本机提供给助手的全部技能，附带会话日志里的真实加载次数。拖入 SKILL.md 即可添加。',
			refresh: '刷新',
			uploadBtn: '上传技能',
			uploadFolderBtn: '上传文件夹',
			uploadZipBtn: '上传 .zip 压缩包',
			loadingLabel: '正在加载技能…',
			emptyTitle: '还没有安装技能',
			emptyBody: '安装一个技能文件夹或 .zip 压缩包，也可以从市场里挑一个。',
			emptyInstall: '选择文件夹',
			retry: '重试',
			loadError: '加载技能失败。',
			installRoot: '安装位置：{path}',
			badgeReadonly: '只读',
			badgeModelOff: '模型不可调用',
			badgeUserOff: '用户不可调用',
			badgeShadowed: '被同名技能覆盖',
			deleteSkill: '删除',
			confirmDelete: '确认删除',
			cancel: '取消',
			removing: '正在删除…',
			deletedNotice: '已删除「{name}」。',
			installedNotice: '已安装「{name}」。',
			replacedNotice: '已替换「{name}」。',
			installFailed: '安装失败。',
			deleteFailed: '删除失败。',
			previewClose: '关闭',
			previewLoading: '加载中…',
			previewFailed: '无法读取这个文件。',
			uploadTitle: '上传技能',
			uploadHint: '带 YAML frontmatter 的 Markdown 文件。文件名不重要，技能会以文件里写的 name 保存。',
			uploadFolderTitle: '上传技能文件夹',
			uploadFolderHint: '一个根目录下包含 SKILL.md 的文件夹，以及它需要的脚本、模板或资源。文件夹名不重要，技能会以 SKILL.md 里写的 name 保存。',
			uploadParsing: '正在检查文件…',
			uploadFolderParsing: '正在检查文件夹…',
			uploadZipTitle: '从 .zip 压缩包安装',
			uploadZipHint: '压缩包根目录里要有 SKILL.md，以及它需要的脚本和资源。多套一层文件夹也可以，外层目录会自动去掉。',
			uploadZipParsing: '正在解压…',
			uploadZipRejected: '这个压缩包暂时不能安装。',
			uploadRejected: '这个文件还不能安装。',
			uploadFolderRejected: '这个文件夹还不能安装。',
			filesLabel: '文件',
			fileCount: '{count} 个文件',
			directoryLabel: '文件夹',
			fieldName: '名称',
			fieldDescription: '描述',
			fieldWhenToUse: '使用时机',
			fieldModel: '模型调用',
			fieldUser: '用户调用',
			fieldBody: '文件大小',
			modelOn: '允许',
			modelOff: '已关闭',
			userOn: '允许',
			userOff: '已关闭',
			conflictTitle: '已存在名为「{name}」的技能',
			conflictBody: '安装会覆盖已有的那个文件。',
			conflictOverwrite: '覆盖已有技能',
			shadowsTitle: '会遮蔽「{name}」',
			shadowsBody: '只读目录里已有同名技能，新会话会优先使用你的这个。',
			doInstall: '安装',
			installing: '正在安装…',
			dropHere: '松开即可安装技能文件夹或 .zip',
			errNotZip: '请选择 .zip 压缩包，或拖入技能文件夹。',
			errZipTooLarge: '这个压缩包大于 {limit}。',
			installLocalTitle: '本地安装',
			installLocalHint: '从这台机器安装技能：选择它的文件夹，或选择包含它的压缩包。',
			installLocalDropHint: '也可以把文件夹或 .zip 拖到页面任意位置。',
			marketTitle: '技能市场',
			marketHint: '填 GitHub 仓库（根目录带 SKILL.md 的文件夹即一个条目），或填 modelscope 接入魔搭技能中心；安装时下载整个文件夹。ModelScope 下在过滤框按回车可服务端搜索。',
			marketSourceLabel: '来源',
			marketLoad: '加载市场',
			marketReload: '刷新市场',
			marketLoading: '正在加载…',
			marketFailed: '这个市场加载失败。',
			marketSearchPlaceholder: '按名称或路径过滤，回车搜索',
			marketCount: '市场里共 {count} 个技能',
			marketEmpty: '没有匹配这个过滤条件的技能。',
			marketInvalid: '不合法',
			marketTotal: '{count} 个技能',
			marketDownloads: '下载 {count}',
			marketTooLarge: '体积过大',
			marketInstall: '安装',
			marketOverwrite: '覆盖',
			marketConflictNote: '已经安装了同名技能「{name}」。',
			errNetwork: '无法连接本机服务，请刷新页面后重试。',
			errHttp: '本机服务返回状态 {status}。',
			errFileTooLarge: '文件超过 {limit}。',
			errFolderTooLarge: '文件夹超过 {limit}。',
			errNotMarkdown: '请选择 .md 文件。',
			errReadFile: '无法读取这个文件。',
			errNoSkillMd: '文件夹根目录必须包含 SKILL.md。',
			errReadFolder: '无法读取这个文件夹。',
			errEmptyFolder: '文件夹是空的。',
			errGeneric: '出现了问题。',
			reasonMissingFrontmatter: '文件必须以 "---" 开头的 frontmatter 块开始。',
			reasonInvalidYaml: 'frontmatter 不是合法的 YAML。',
			reasonMissingName: 'frontmatter 里缺少 name。',
			reasonInvalidName: 'name 只能用小写字母、数字和单个连字符（例如 "pdf-report"）。',
			reasonMissingDescription: 'frontmatter 里缺少 description。',
			reasonInvalidInvocation: '调用开关必须是布尔值。',
			reasonLegacyField: '请改用 "disable-model-invocation" / "user-invocable"，旧的字段名已不再支持。',
			reasonTooLarge: '文件太大了。',
			reasonUnreadable: '无法读取这个文件。',
			reasonInvalidContent: '文件内容不是文本。',
			reasonMissing: '技能内容不合法。',
			reasonEmptyDirectory: '文件夹里没有文件。',
			reasonTooManyFiles: '文件夹里文件太多。',
			reasonInvalidEntry: '某个文件缺少路径或内容。',
			reasonInvalidPath: '某个文件路径逃逸出了技能目录或是绝对路径。',
			reasonDuplicatePath: '同一个文件路径出现了多次。',
			reasonFileTooLarge: '文件夹里某个文件太大。',
			reasonDirectoryTooLarge: '文件夹太大。',
			reasonMissingSkillMd: '文件夹根目录必须包含 SKILL.md。',
			sourceUserDsh: '个人',
			sourceUserAgents: '共享 agents',
			sourceBundled: '内置',
			sourceCustom: '自定义',
			sourceWorkspace: '工作区：{name}',
			catalogHeading: '模型视角',
			previewSource: '原文',
			budgetUsed: '已用 {used} / 500 字符',
			modelReady: '这项没有需要修复的地方。',
			usageLine: '{calls}，{when}',
			dashboardHeading: '技能命中',
			figureLoads: '加载次数',
			figureModel: '模型主动选中',
			figureGesture: '你手动调用',
			figureIdle: '从未加载',
			figureNoLoads: '还没有记录',
			figureShare: '占全部加载 {percent}%',
			figureGestureNote: '来自提示里的 /name',
			figureIdleNote: '已安装但没被用过',
			figureIdleClean: '每个技能都被用过',
			activityRange: '回溯到{from}',
			activityAria: '本机记录的 {count} 次技能加载',
			activityDay: '{day}：{count}',
			spanLabel: '统计区间',
			spanSeven: '7 天',
			spanThirty: '30 天',
			spanNinety: '90 天',
			figureActiveDays: '{count} 天有加载',
			chartDensity: '{total} 天里有 {active} 天有加载',
			columnSkill: '技能',
			columnLoads: '加载',
			columnModel: '模型',
			columnGesture: '手动',
			columnLast: '最近',
			tableNoLoads: '还没有任何技能被加载。用一个技能覆盖的任务试试，看看模型会不会主动选它。',
			idleLine: '从未加载：{names}',
			usageNever: '从未加载',
			usageCalls: '已加载 {count} 次',
			usageCallsOne: '已加载 1 次',
			usageToday: '今天',
			usageYesterday: '昨天',
			usageDaysAgo: '{count} 天前',
			usageUnknown: '无会话记录',
			hintDescriptionMissing: '描述为空——模型无法判断何时使用它。',
			hintDescriptionShort: '只有 {count} 个字符。请写明具体使用场景。',
			hintDescriptionNoTrigger: '没有触发条件。请说明什么情况下使用。',
			hintDescriptionTruncated: '{count} 个字符——模型只能看到前 497 个。',
			hintWhenToUseMissing: '没有 whenToUse，补充后能提高命中率。',
			hintBodyThin: '指令只有 {count} 个字符。',
			closeCatalog: '关闭',
			diagTitle: '会话日志扫描异常',
			diagNoZstd: '当前运行时无法读取压缩的会话日志（缺少 zstd 支持）。在宿主进程升级到 Node ≥ 22.2.0 之前，统计数据将一直为空。',
			diagDecodeError: '某个会话日志无法解码：{error}',
			diagFailedFiles: '有 {count} 个会话文件无法读取，已跳过。',
		};

		/** Filled in by `apply`; kept outside React so helpers can translate too. */
		const bridge = {
			/** @type {(key: string) => string} */
			translate: (key) => key,
			/** @type {(listener: () => void) => (() => void) | undefined} */
			subscribe: () => undefined,
		};

		/**
		 * @param {string} key
		 * @param {Record<string, string | number>} [vars]
		 * @returns {string}
		 */
		function t(key, vars) {
			let value;
			try {
				value = bridge.translate(key);
			} catch {
				value = key;
			}
			const text = typeof value === 'string' && value !== '' ? value : key;
			if (vars === undefined) {
				return text;
			}
			return text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
		}

		/** Re-render this subtree whenever the active locale changes. */
		function useLocale() {
			const [, bump] = React.useReducer((count) => count + 1, 0);
			useEffect(() => {
				const unsubscribe = bridge.subscribe(bump);
				return typeof unsubscribe === 'function' ? unsubscribe : undefined;
			}, []);
		}

		/**
		 * @param {string} path
		 * @returns {string}
		 */
		function endpoint(path) {
			return new URL(`${API_ROOT}/${path}`, document.baseURI).href;
		}

		/**
		 * @param {'GET' | 'POST' | 'DELETE'} method
		 * @param {string} path
		 * @param {unknown} [payload]
		 * @returns {Promise<{ ok: boolean, status: number, data?: any, code?: string, message?: string }>}
		 */
		async function api(method, path, payload) {
			/** @type {RequestInit} */
			const init = { method, credentials: 'same-origin', cache: 'no-store', headers: {} };
			if (payload !== undefined) {
				init.headers = { 'content-type': 'application/json' };
				init.body = JSON.stringify(payload);
			}
			let response;
			try {
				response = await fetch(endpoint(path), init);
			} catch (error) {
				return { ok: false, status: 0, code: 'network', message: error instanceof Error ? error.message : String(error) };
			}
			const text = await response.text().catch(() => '');
			let data;
			if (text !== '') {
				try {
					data = JSON.parse(text);
				} catch {
					data = undefined;
				}
			}
			if (data !== undefined && data !== null && typeof data === 'object') {
				return {
					ok: response.ok && data.ok !== false,
					status: response.status,
					data,
					code: typeof data.code === 'string' ? data.code : undefined,
					message: typeof data.message === 'string' ? data.message : undefined,
				};
			}
			return { ok: response.ok, status: response.status, code: response.ok ? 'unexpected' : `http-${response.status}` };
		}

		/**
		 * @param {{ status: number, code?: string, message?: string }} result
		 * @returns {string}
		 */
		function describe(result) {
			if (result.code === 'network') {
				return t('errNetwork');
			}
			if (result.message !== undefined && result.message !== '') {
				return result.message;
			}
			if (result.status > 0) {
				return t('errHttp', { status: result.status });
			}
			return t('errGeneric');
		}

		/**
		 * Size of one uploaded file, whether it travels as text or base64.
		 *
		 * @param {{ content?: string, base64?: string }} file
		 * @returns {number}
		 */
		function fileBytes(file) {
			if (typeof file.content === 'string') {
				return new Blob([file.content]).size;
			}
			if (typeof file.base64 === 'string') {
				return Math.floor((file.base64.length * 3) / 4);
			}
			return 0;
		}

		/**
		 * @param {number} bytes
		 * @returns {string}
		 */
		function formatBytes(bytes) {
			if (!Number.isFinite(bytes) || bytes < 0) {
				return '—';
			}
			if (bytes < 1024) {
				return `${bytes} B`;
			}
			if (bytes < 1024 * 1024) {
				return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
			}
			return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
		}

		/**
		 * Walk every file reachable from a dropped DataTransferItem or an
		 * `<input webkitdirectory>`. Returns a flat list of `{ path, file }`
		 * where `path` is relative to the dropped folder root.
		 *
		 * Uses the File System Access API (`webkitGetAsEntry`) when available so
		 * nested directories are traversed; falls back to the flat `FileList`
		 * from a directory input otherwise.
		 *
		 * @param {DataTransferItemList | FileList | null} items
		 * @returns {Promise<{ path: string, file: File }[]>}
		 */
		async function collectDroppedFiles(items) {
			if (items === null || items === undefined) {
				return [];
			}
			/** @type {{ path: string, file: File }[]} */
			const out = [];
			/** @type {Promise<void>[]} */
			const tasks = [];

			/** @param {FileSystemEntry} entry @param {string} prefix */
			function traverse(entry, prefix) {
				return new Promise((resolve) => {
					if (entry.isFile) {
						/** @type {FileSystemFileEntry} */ (entry).file(
							(file) => {
								out.push({ path: prefix + entry.name, file });
								resolve();
							},
							() => resolve(),
						);
						return;
					}
					if (entry.isDirectory) {
						const reader = /** @type {FileSystemDirectoryEntry} */ (entry).createReader();
						const readBatch = () => {
							reader.readEntries(
								(entries) => {
									if (entries.length === 0) {
										resolve();
										return;
									}
									Promise.all(entries.map((child) => traverse(child, prefix + entry.name + '/'))).then(readBatch);
								},
								() => resolve(),
							);
						};
						readBatch();
					}
				});
			}

			const isItemList = typeof DataTransferItemList !== 'undefined' && items instanceof DataTransferItemList;
			if (isItemList) {
				for (let i = 0; i < items.length; i += 1) {
					const item = /** @type {DataTransferItemList} */ (items)[i];
					const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
					if (entry !== null) {
						tasks.push(traverse(entry, ''));
					} else if (item.kind === 'file') {
						const file = item.getAsFile();
						if (file !== null) {
							out.push({ path: file.webkitRelativePath || file.name, file });
						}
					}
				}
			} else {
				const list = /** @type {FileList} */ (items);
				for (let i = 0; i < list.length; i += 1) {
					const file = list[i];
					out.push({ path: file.webkitRelativePath || file.name, file });
				}
			}

			await Promise.all(tasks);
			return out;
		}

		/**
		 * Read a list of dropped files into the `{ path, content }` shape the
		 * host expects. Rejects files above the per-file limit and stops if the
		 * cumulative directory size exceeds the cap.
		 *
		 * @param {{ path: string, file: File }[]} files
		 * @returns {Promise<{ ok: true, files: { path: string, content: string }[], totalBytes: number }
		 *   | { ok: false, reason: string }>}
		 */
		async function readDirectoryFiles(files) {
			if (files.length === 0) {
				return { ok: false, reason: 'empty-directory' };
			}
			if (files.length > MAX_SKILL_DIRECTORY_FILES) {
				return { ok: false, reason: 'too-many-files' };
			}
			/** @type {{ path: string, content: string }[]} */
			const out = [];
			let total = 0;
			for (const { path, file } of files) {
				if (file.size > MAX_SKILL_BYTES) {
					return { ok: false, reason: 'file-too-large' };
				}
				total += file.size;
				if (total > MAX_SKILL_DIRECTORY_BYTES) {
					return { ok: false, reason: 'directory-too-large' };
				}
				let content;
				try {
					content = await file.text();
				} catch {
					return { ok: false, reason: 'unreadable' };
				}
				out.push({ path, content });
			}
			return { ok: true, files: out, totalBytes: total };
		}

		/**
		 * The relative path of a dropped file, with the folder root stripped so
		 * `SKILL.md` at the root of the dropped folder maps to `SKILL.md`.
		 *
		 * @param {string} rawPath
		 * @returns {string}
		 */
		function relativeSkillPath(rawPath) {
			const parts = rawPath.replace(/\\/g, '/').split('/').filter((part) => part !== '');
			if (parts.length <= 1) {
				return parts.join('/');
			}
			return parts.slice(1).join('/');
		}

		/**
		 * @param {string | undefined} source
		 * @returns {string}
		 */
		function sourceLabel(source) {
			if (typeof source === 'string' && source.startsWith('workspace-')) {
				return t('sourceWorkspace', { name: source.slice('workspace-'.length) });
			}
			switch (source) {
				case 'user-dsh':
					return t('sourceUserDsh');
				case 'user-agents':
					return t('sourceUserAgents');
				case 'bundled':
					return t('sourceBundled');
				case 'custom':
					return t('sourceCustom');
				default:
					return source ?? '';
			}
		}

		/**
		 * @param {string | undefined} reason
		 * @returns {string}
		 */
		function reasonLabel(reason) {
			const keys = {
				'missing-frontmatter': 'reasonMissingFrontmatter',
				'invalid-yaml': 'reasonInvalidYaml',
				'missing-name': 'reasonMissingName',
				'invalid-name': 'reasonInvalidName',
				'missing-description': 'reasonMissingDescription',
				'invalid-invocation': 'reasonInvalidInvocation',
				'legacy-field': 'reasonLegacyField',
				'too-large': 'reasonTooLarge',
				unreadable: 'reasonUnreadable',
				'invalid-content': 'reasonInvalidContent',
				'empty-directory': 'reasonEmptyDirectory',
				'too-many-files': 'reasonTooManyFiles',
				'invalid-entry': 'reasonInvalidEntry',
				'invalid-path': 'reasonInvalidPath',
				'duplicate-path': 'reasonDuplicatePath',
				'file-too-large': 'reasonFileTooLarge',
				'directory-too-large': 'reasonDirectoryTooLarge',
				'missing-skill-md': 'reasonMissingSkillMd',
			};
			const key = reason === undefined ? undefined : keys[reason];
			return key === undefined ? t('reasonMissing') : t(key);
		}

		/**
		 * Localized text for one lint hint from the host.
		 *
		 * @param {{ code: string, severity: string, count?: number }} hint
		 * @returns {string}
		 */
		function hintLabel(hint) {
			switch (hint.code) {
				case 'description-missing':
					return t('hintDescriptionMissing');
				case 'description-short':
					return t('hintDescriptionShort', { count: hint.count ?? 0 });
				case 'description-no-trigger':
					return t('hintDescriptionNoTrigger');
				case 'description-truncated':
					return t('hintDescriptionTruncated', { count: hint.count ?? 0 });
				case 'when-to-use-missing':
					return t('hintWhenToUseMissing');
				case 'body-thin':
					return t('hintBodyThin', { count: hint.count ?? 0 });
				default:
					return hint.code;
			}
		}

		/**
		 * Relative day label for a last-loaded timestamp.
		 *
		 * @param {number} lastTime epoch milliseconds
		 * @returns {string}
		 */
		function relativeWhen(lastTime) {
			if (!Number.isFinite(lastTime) || lastTime <= 0) {
				return t('usageUnknown');
			}
			const elapsedDays = Math.floor((Date.now() - lastTime) / 86_400_000);
			if (elapsedDays <= 0) {
				return t('usageToday');
			}
			if (elapsedDays === 1) {
				return t('usageYesterday');
			}
			return t('usageDaysAgo', { count: elapsedDays });
		}

		/**
		 * How often a skill has actually been loaded, in words rather than a
		 * metadata string, so it reads as a fact instead of a field row.
		 *
		 * @param {{ calls: number, lastTime: number } | null | undefined} usage
		 * @returns {string}
		 */
		function usageLabel(usage) {
			if (usage === null || usage === undefined || !Number.isFinite(usage.calls) || usage.calls <= 0) {
				return t('usageNever');
			}
			const calls = usage.calls === 1 ? t('usageCallsOne') : t('usageCalls', { count: usage.calls });
			return t('usageLine', { calls, when: relativeWhen(usage.lastTime) });
		}

		// ---------------------------------------------------------------- icons

		/** @param {{ size?: number }} props */
		function IconUpload(props) {
			const size = props.size ?? 16;
			return h(
				'svg',
				{ width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
				h('path', { d: 'M8 10.5V2.5m0 0L4.8 5.7M8 2.5l3.2 3.2', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }),
				h('path', { d: 'M2.75 10v2.25c0 .55.45 1 1 1h8.5c.55 0 1-.45 1-1V10', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
			);
		}

		/** A magnifier for the catalog filter. */
		/** @param {{ size?: number }} props */
		function IconSearch(props) {
			const size = props.size ?? 16;
			return h(
				'svg',
				{ width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
				h('circle', { cx: 7, cy: 7, r: 4.3, stroke: 'currentColor', strokeWidth: 1.5 }),
				h('path', { d: 'M10.2 10.2 13.4 13.4', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
			);
		}

		/** @param {{ size?: number }} props */
		function IconLoad(props) {
			const size = props.size ?? 16;
			return h(
				'svg',
				{ width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
				h('path', { d: 'M8 1.9v7.2', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
				h('path', { d: 'M4.9 6.2 8 9.3l3.1-3.1', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }),
				h('path', { d: 'M2.6 11.6v1.2c0 .5.4.9.9.9h9c.5 0 .9-.4.9-.9v-1.2', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
			);
		}

		/** The model chose the skill: a small spark, matching the catalog's voice. */
		/** @param {{ size?: number }} props */
		function IconModelSpark(props) {
			const size = props.size ?? 16;
			return h(
				'svg',
				{ width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
				h('path', { d: 'M8 1.9l1.4 3.6 3.6 1.4-3.6 1.4L8 12l-1.4-3.7L3 6.9l3.6-1.4L8 1.9z', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }),
			);
		}

		/** A person typed `/name`. */
		/** @param {{ size?: number }} props */
		function IconGesture(props) {
			const size = props.size ?? 16;
			return h(
				'svg',
				{ width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
				h('path', { d: 'M2.4 3.6h11.2c.5 0 .9.4.9.9v6.6c0 .5-.4.9-.9.9H6.6L3.4 13.4v-2H2.4c-.5 0-.9-.4-.9-.9V4.5c0-.5.4-.9.9-.9z', stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round' }),
				h('path', { d: 'M6.5 7.1l1.5 1.4-1.5 1.4', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }),
				h('path', { d: 'M9.6 9.9h2.1', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
			);
		}

		/** Installed, never loaded. */
		/** @param {{ size?: number }} props */
		function IconIdle(props) {
			const size = props.size ?? 16;
			return h(
				'svg',
				{ width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
				h('circle', { cx: 8, cy: 8, r: 5.6, stroke: 'currentColor', strokeWidth: 1.4 }),
				h('path', { d: 'M8 4.9V8l2.1 1.6', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
			);
		}

		// ------------------------------------------------------------------ ui

		/**
		 * Sidebar cell icon: the same stacked layers as `icon.svg`.
		 *
		 * @param {{ size?: number, active?: boolean }} props
		 */
		function SidebarIcon(props) {
			const size = typeof props.size === 'number' && props.size > 0 ? props.size : 18;
			return h(
				'svg',
				{
					width: size,
					height: size,
					viewBox: '0 0 24 24',
					fill: 'none',
					stroke: 'currentColor',
					strokeWidth: 1.7,
					strokeLinecap: 'round',
					strokeLinejoin: 'round',
					'aria-hidden': 'true',
					focusable: 'false',
					style: { display: 'block' },
				},
				h('path', { d: 'M12 3.4 20.2 7.4 12 11.4 3.8 7.4z' }),
				h('path', { d: 'M4.6 11.4 12 15.1l7.4-3.7' }),
				h('path', { d: 'M4.6 15.2 12 18.9l7.4-3.7' }),
			);
		}

		/**
		 * @param {{ title: string, onClose: () => void, children?: React.ReactNode, footer?: React.ReactNode }} props
		 */
		function Modal(props) {
			useEffect(() => {
				const onKeyDown = (event) => {
					if (event.key === 'Escape') {
						event.stopPropagation();
						props.onClose();
					}
				};
				document.addEventListener('keydown', onKeyDown);
				return () => document.removeEventListener('keydown', onKeyDown);
			}, [props.onClose]);

			return h(
				'div',
				{
					className: 'dskm-overlay',
					role: 'presentation',
					onMouseDown: (event) => {
						if (event.target === event.currentTarget) {
							props.onClose();
						}
					},
				},
				h(
					'div',
					{ className: 'dskm-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': props.title },
					h(
						'div',
						{ className: 'dskm-modalHead' },
						h('h3', { className: 'dskm-modalTitle' }, props.title),
						h('button', { type: 'button', className: 'dskm-btn dskm-btn--ghost dskm-btn--sm', onClick: props.onClose }, t('previewClose')),

					),
					h('div', { className: 'dskm-modalBody' }, props.children),
					props.footer === undefined ? null : h('div', { className: 'dskm-modalFoot' }, props.footer),
				),
			);
		}

		/**
		 * @param {{ label: string, value: string }} props
		 */
		function Field(props) {
			return h(
				'div',
				{ className: 'dskm-field' },
				h('span', { className: 'dskm-fieldLabel' }, props.label),
				h('span', { className: 'dskm-fieldValue' }, props.value),
			);
		}

		// --------------------------------------------------------------- panel

		/**
		 * The expanded model view under one ledger row.
		 *
		 * The description is the retrieval key: the harness hands the model one
		 * line — `- `name`: description`, capped at 500 characters — and that
		 * line alone decides whether the skill is ever loaded. Showing it back
		 * verbatim, with the character budget it eats, is the one piece of
		 * feedback this registry can give that a file listing cannot.
		 *
		 * @param {{ skill: any, hints: any[] }} props
		 */
		function ModelView(props) {
			const catalogLine = typeof props.skill.lint?.catalogLine === 'string' ? props.skill.lint.catalogLine : '';
			const descriptionLength = typeof props.skill.lint?.descriptionLength === 'number' ? props.skill.lint.descriptionLength : 0;
			const ratio = Math.min(1, descriptionLength / 500);
			return h(
				'div',
				{ className: 'dskm-model' },
				catalogLine === ''
					? null
					: h(
							'div',
							{ className: 'dskm-catalog' },
							h('code', { className: 'dskm-catalogLine' }, catalogLine),
							h(
								'div',
								{ className: 'dskm-budget' },
								h('span', { className: 'dskm-budgetTrack', 'aria-hidden': 'true' }, h('span', { className: 'dskm-budgetFill', style: { width: `${ratio * 100}%` } })),
								h('span', { className: 'dskm-budgetText' }, t('budgetUsed', { used: descriptionLength })),
							),
						),
				props.hints.length === 0
					? h('p', { className: 'dskm-modelNote' }, t('modelReady'))
					: h(
							'ul',
							{ className: 'dskm-hints' },
							props.hints.map((hint, index) =>
								h('li', { key: `${hint.code}:${index}`, className: `dskm-hint dskm-hint--${hint.severity}` }, hintLabel(hint)),
							),
						),
			);
		}

		/**
		 * Hit-rate dashboard above the ledger.
		 *
		 * Follows the shape of a usage page: icon-marked figures, a span
		 * switcher, a chart with a real baseline, and a breakdown table. Every
		 * number comes from the session logs; nothing here is estimated.
		 *
		 * @param {{ skills: any[], usage: any | null }} props
		 */
		function Dashboard(props) {
			const skills = Array.isArray(props.skills) ? props.skills : [];
			const usage = props.usage ?? {};
			const [span, setSpan] = useSpanSwitch();

			const total = typeof usage.totalCalls === 'number' ? usage.totalCalls : 0;
			const model = typeof usage.modelCalls === 'number' ? usage.modelCalls : 0;
			const byUser = typeof usage.userCalls === 'number' ? usage.userCalls : 0;
			const timeline = usage.timeline !== null && typeof usage.timeline === 'object' ? usage.timeline : {};
			const days = activityDays(timeline, span);
			const peak = Math.max(1, ...days.map((day) => day.count));
			const spanTotal = days.reduce((sum, day) => sum + day.count, 0);
			const activeDays = days.filter((day) => day.count > 0).length;
			// Disabled skills are parked, not installable by the agent, so they would
			// only inflate the "never loaded" figure and the idle list.
			const enabledSkills = skills.filter((skill) => skill.disabled !== true);
			const disabledNames = new Set(skills.filter((skill) => skill.disabled === true).map((skill) => skill.name));
			const unusedCount = Array.isArray(usage.unused)
				? usage.unused.filter((name) => !disabledNames.has(name)).length
				: enabledSkills.filter((skill) => skill.invalid !== true && (skill.usage === null || skill.usage === undefined || skill.usage.calls <= 0)).length;

			/** @type {{ icon: any, label: string, value: string, note?: string, tone?: string }[]} */
			const figures = [
				{
					icon: IconLoad,
					label: t('figureLoads'),
					value: String(spanTotal),
					note: activeDays > 0 ? t('figureActiveDays', { count: activeDays }) : t('figureNoLoads'),
				},
				{
					icon: IconModelSpark,
					label: t('figureModel'),
					value: String(model),
					note: total > 0 ? t('figureShare', { percent: Math.round((model / total) * 100) }) : undefined,
				},
				{
					icon: IconGesture,
					label: t('figureGesture'),
					value: String(byUser),
					note: t('figureGestureNote'),
				},
				{
					icon: IconIdle,
					label: t('figureIdle'),
					value: String(unusedCount),
					note: unusedCount > 0 ? t('figureIdleNote') : t('figureIdleClean'),
					tone: unusedCount > 0 ? 'warn' : undefined,
				},
			];

			const ranked = skills
				.filter((skill) => {
					const calls = skill.usage?.calls ?? 0;
					return calls > 0;
				})
				.slice()
				.sort((left, right) => (right.usage?.calls ?? 0) - (left.usage?.calls ?? 0) || left.name.localeCompare(right.name));
			const idle = enabledSkills.filter((skill) => skill.invalid !== true && (skill.usage?.calls ?? 0) <= 0).map((skill) => skill.name);

			return h(
				'section',
				{ className: 'dskm-dash', 'aria-label': t('dashboardHeading') },
				h(
					'div',
					{ className: 'dskm-dashHead' },
					h('h3', { className: 'dskm-dashTitle' }, t('dashboardHeading')),
					h(
						'div',
						{ className: 'dskm-spans', role: 'group', 'aria-label': t('spanLabel') },
						SPANS.map((option) =>
							h(
								'button',
								{
									key: option.days,
									type: 'button',
									className: 'dskm-span' + (option.days === span ? ' dskm-span--on' : ''),
									'aria-pressed': option.days === span,
									onClick: () => setSpan(option.days),
								},
								t(option.label),
							),
						),
					),
				),
				h(
					'div',
					{ className: 'dskm-figures' },
					figures.map((figure, index) =>
						h(
							'div',
							{ key: index, className: `dskm-figure${figure.tone === 'warn' ? ' dskm-figure--warn' : ''}` },
							h('span', { className: 'dskm-figureIcon', 'aria-hidden': 'true' }, h(figure.icon, { size: 16 })),
							h(
								'div',
								{ className: 'dskm-figureBody' },
								h('span', { className: 'dskm-figureValue' }, figure.value),
								h('span', { className: 'dskm-figureLabel' }, figure.label),
								figure.note === undefined ? null : h('span', { className: 'dskm-figureNote' }, figure.note),
							),
						),
					),
				),
				h(
					'div',
					{ className: 'dskm-chart' },
					h(
						'div',
						{ className: 'dskm-chartPlot' },
						h(
							'div',
							{ className: 'dskm-chartAxis', 'aria-hidden': 'true' },
							[peak, Math.round(peak / 2), 0].map((tick, index) => h('span', { key: index, className: 'dskm-tick' }, String(tick))),
						),
						h(
							'div',
							{ className: 'dskm-chartArea' },
							h('span', { className: 'dskm-gridline', style: { top: '0%' }, 'aria-hidden': 'true' }),
							h('span', { className: 'dskm-gridline', style: { top: '50%' }, 'aria-hidden': 'true' }),
							h(
								'div',
								{ className: 'dskm-bars', role: 'img', 'aria-label': t('activityAria', { count: spanTotal }) },
								days.map((day) =>
									h(
										'div',
										{
											key: day.key,
											className: 'dskm-barSlot',
											title: day.count > 0 ? t('activityDay', { day: day.key, count: day.count }) : day.key,
										},
										h('span', {
											className: 'dskm-bar' + (day.count > 0 ? ' dskm-bar--on' : ''),
											style: { height: `${day.count === 0 ? 0 : Math.max(3, Math.round((day.count / peak) * 100))}%` },
										}),
									),
								),
							),
							h('span', { className: 'dskm-baseline', 'aria-hidden': 'true' }),
						),
					),
					h(
						'div',
						{ className: 'dskm-chartFoot' },
						h('span', null, t('activityRange', { from: relativeWhen(startOfDayTime(days[0].key)) })),
						h('span', null, t('chartDensity', { active: activeDays, total: days.length })),
					),
				),
				h(
					'div',
					{ className: 'dskm-table' },
					h(
						'div',
						{ className: 'dskm-tableHead' },
						h('span', { className: 'dskm-colName' }, t('columnSkill')),
						h('span', { className: 'dskm-colNum' }, t('columnLoads')),
						h('span', { className: 'dskm-colNum' }, t('columnModel')),
						h('span', { className: 'dskm-colNum' }, t('columnGesture')),
						h('span', { className: 'dskm-colLast' }, t('columnLast')),
					),
					ranked.length === 0
						? h('p', { className: 'dskm-tableEmpty' }, t('tableNoLoads'))
						: ranked.map((skill) =>
								h(
									'div',
									{ key: skill.name, className: 'dskm-tableRow' },
									h('span', { className: 'dskm-colName' }, h('span', { className: 'dskm-tableName', title: skill.name }, skill.name)),
									h('span', { className: 'dskm-colNum dskm-colNum--lead' }, String(skill.usage.calls)),
									h('span', { className: 'dskm-colNum' }, String(skill.usage.model ?? 0)),
									h('span', { className: 'dskm-colNum' }, String(skill.usage.user ?? 0)),
									h('span', { className: 'dskm-colLast' }, relativeWhen(skill.usage.lastTime)),
								),
							),
				),
				idle.length === 0
					? null
					: h(
							'p',
							{ className: 'dskm-idle' },
							h(IconIdle, { size: 14 }),
							h('span', null, t('idleLine', { names: idle.join('、') })),
						),
				renderScannerDiagnostics(usage),
			);
		}

		/**
		 * Show why the dashboard might be empty: a runtime without zstd support
		 * cannot read the compressed session logs, and failed files mean some
		 * sessions were skipped. Without this, the user sees zeros and assumes
		 * the feature is broken.
		 *
		 * @param {any} usage
		 * @returns {React.ReactNode}
		 */
		function renderScannerDiagnostics(usage) {
			const hasZstd = usage?.hasZstd !== false;
			const decodeError = typeof usage?.decodeError === 'string' ? usage.decodeError : null;
			const failedFiles = typeof usage?.failedFiles === 'number' ? usage.failedFiles : 0;
			if (hasZstd && decodeError === null && failedFiles === 0) {
				return null;
			}
			/** @type {string[]} */
			const reasons = [];
			if (!hasZstd) {
				reasons.push(t('diagNoZstd'));
			}
			if (decodeError !== null) {
				reasons.push(t('diagDecodeError', { error: decodeError }));
			}
			if (failedFiles > 0) {
				reasons.push(t('diagFailedFiles', { count: failedFiles }));
			}
			return h(
				'div',
				{ className: 'dskm-diag' },
				h('strong', { className: 'dskm-diagTitle' }, t('diagTitle')),
				reasons.map((reason, index) => h('p', { key: index, className: 'dskm-diagText' }, reason)),
			);
		}

		/** Span options for the dashboard switcher. */
		const SPANS = [
			{ days: 7, label: 'spanSeven' },
			{ days: 30, label: 'spanThirty' },
			{ days: 90, label: 'spanNinety' },
		];

		/** localStorage key for the active tab. */
		const VIEW_KEY = 'dsh.skill-catalog.view';

		/**
		 * The active tab, persisted so the panel reopens where the user left
		 * it instead of snapping back to the catalog.
		 *
		 * @returns {['skills' | 'monitor', (next: 'skills' | 'monitor') => void]}
		 */
		function usePanelView() {
			const [view, setView] = useState(() => {
				try {
					return window.localStorage.getItem(VIEW_KEY) === 'monitor' ? 'monitor' : 'skills';
				} catch {
					return 'skills';
				}
			});
			const choose = useCallback((next) => {
				setView(next);
				try {
					window.localStorage.setItem(VIEW_KEY, next);
				} catch {
					// Storage is optional; the tab still works this session.
				}
			}, []);
			return [view, choose];
		}

		/**
		 * The selected span, persisted in localStorage so reopening the panel
		 * keeps the view the user chose rather than resetting to the default.
		 *
		 * @returns {[number, (next: number) => void]}
		 */
		function useSpanSwitch() {
			const [span, setSpan] = useState(() => {
				try {
					const stored = Number(window.localStorage.getItem(SPAN_KEY));
					return SPANS.some((option) => option.days === stored) ? stored : 30;
				} catch {
					return 30;
				}
			});
			const choose = useCallback((next) => {
				setSpan(next);
				try {
					window.localStorage.setItem(SPAN_KEY, String(next));
				} catch {
					// Storage is optional; the switcher still works this session.
				}
			}, []);
			return [span, choose];
		}

		/**
		 * Epoch milliseconds at local midnight for a `YYYY-MM-DD` key.
		 *
		 * @param {string} key
		 * @returns {number}
		 */
		function startOfDayTime(key) {
			const parts = key.split('-').map(Number);
			if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
				return 0;
			}
			return new Date(parts[0], parts[1] - 1, parts[2]).getTime();
		}

		/**
		 * The last `length` calendar days, oldest first, each with its load count.
		 *
		 * @param {Record<string, number>} timeline
		 * @param {number} length
		 * @returns {{ key: string, count: number }[]}
		 */
		function activityDays(timeline, length) {
			const days = [];
			const today = new Date();
			today.setHours(0, 0, 0, 0);
			for (let offset = length - 1; offset >= 0; offset -= 1) {
				const date = new Date(today.getTime() - offset * 86_400_000);
				const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
				const raw = timeline !== null && Object.hasOwn(timeline, key) ? timeline[key] : 0;
				days.push({ key, count: typeof raw === 'number' && raw > 0 ? raw : 0 });
			}
			return days;
		}

		/**
		 * A pill switch that flips one editable skill between enabled (the
		 * assistant can see it) and disabled (parked on disk).
		 *
		 * @param {{ checked: boolean, busy?: boolean, label: string, onChange: () => void }} props
		 */
		function Switch(props) {
			return h(
				'button',
				{
					type: 'button',
					role: 'switch',
					className: 'dskm-switch' + (props.checked ? ' dskm-switch--on' : '') + (props.busy === true ? ' dskm-switch--busy' : ''),
					'aria-checked': props.checked,
					'aria-label': props.label,
					title: props.label,
					disabled: props.busy === true,
					onClick: (event) => {
						event.stopPropagation();
						props.onChange();
					},
				},
				h('span', { className: 'dskm-switchKnob', 'aria-hidden': 'true' }),
			);
		}

		/**
		 * One skill as a card: name, the enable switch, the description the
		 * model actually reads, provenance chips, and the card's own actions.
		 *
		 * @param {{
		 *   skill: any,
		 *   expanded: boolean,
		 *   confirming: boolean,
		 *   deleting: boolean,
		 *   busy: boolean,
		 *   onToggleModel: () => void,
		 *   onPreview: () => void,
		 *   onAskDelete: () => void,
		 *   onCancelDelete: () => void,
		 *   onConfirmDelete: () => void,
		 *   onToggleEnabled: () => void,
		 * }} props
		 */
		function SkillCard(props) {
			const skill = props.skill;
			const invalid = skill.invalid === true;
			const editable = skill.editable === true;
			const disabled = skill.disabled === true;
			const hints = Array.isArray(skill.lint?.hints) ? skill.lint.hints : [];
			const warning = hints.some((hint) => hint.severity !== 'info');
			const neverUsed = !invalid && !disabled && (skill.usage === null || skill.usage === undefined || skill.usage.calls <= 0);

			const className = ['dskm-card', invalid ? 'dskm-card--invalid' : '', disabled ? 'dskm-card--off' : '', skill.shadowed === true ? 'dskm-card--shadowed' : '', props.expanded ? 'dskm-card--open' : '']
				.filter((part) => part !== '')
				.join(' ');

			return h(
				'li',
				{ className },
				h(
					'div',
					{ className: 'dskm-cardTop' },
					h(
						'span',
						{ className: 'dskm-cardTitle' },
						h('span', { className: 'dskm-cardName', title: skill.name }, skill.name ?? '—'),
						warning ? h('span', { className: 'dskm-cardWarn', title: hintLabel(hints.find((hint) => hint.severity !== 'info')), 'aria-hidden': 'true' }) : null,
					),
					editable && !invalid
						? h(Switch, {
								checked: !disabled,
								busy: props.busy,
								label: t(disabled ? 'toggleLabelEnable' : 'toggleLabelDisable', { name: skill.name }),
								onChange: props.onToggleEnabled,
							})
						: null,
				),
				h('p', { className: 'dskm-cardDesc' + (invalid ? ' dskm-cardDesc--invalid' : '') }, invalid ? reasonLabel(skill.reason) : skill.description ?? ''),
				props.expanded ? h(ModelView, { skill, hints }) : null,
				h(
					'div',
					{ className: 'dskm-cardTags' },
					h('span', { className: 'dskm-chip' }, sourceLabel(skill.source)),
					disabled ? h('span', { className: 'dskm-chip dskm-chip--muted' }, t('badgeDisabled')) : null,
					editable ? null : h('span', { className: 'dskm-chip dskm-chip--muted' }, t('badgeReadonly')),
					skill.shadowed === true ? h('span', { className: 'dskm-chip dskm-chip--warn' }, t('badgeShadowed')) : null,
					h('span', { className: 'dskm-cardUsage' + (neverUsed ? ' dskm-cardUsage--never' : '') }, usageLabel(skill.usage)),
				),
				h(
					'div',
					{ className: 'dskm-cardFoot' },
					invalid || disabled
						? null
						: h(
								'button',
								{ type: 'button', className: 'dskm-link', 'aria-expanded': props.expanded, onClick: props.onToggleModel },
								props.expanded ? t('closeCatalog') : t('catalogHeading'),
							),
					h('button', { type: 'button', className: 'dskm-link', onClick: props.onPreview }, t('previewSource')),
					editable
						? props.confirming
							? h(
									'span',
									{ className: 'dskm-confirm dskm-push' },
									h(
										'button',
										{ type: 'button', className: 'dskm-btn dskm-btn--danger dskm-btn--sm', disabled: props.deleting, onClick: props.onConfirmDelete },
										props.deleting ? t('removing') : t('confirmDelete'),
									),
									h('button', { type: 'button', className: 'dskm-link', onClick: props.onCancelDelete }, t('cancel')),
								)
							: h('button', { type: 'button', className: 'dskm-link dskm-link--danger dskm-push', onClick: props.onAskDelete }, t('deleteSkill'))
						: null,
				),
			);
		}

		function SkillsPanel() {
			useLocale();

			const [phase, setPhase] = useState('loading');
			const [snapshot, setSnapshot] = useState(/** @type {any} */ (null));
			const [errorText, setErrorText] = useState('');
			const [notice, setNotice] = useState(/** @type {{ tone: string, text: string } | null} */ (null));
			const [draft, setDraft] = useState(
				/** @type {null | { kind: 'folder' | 'zip', filename: string, files: { path: string, content?: string, base64?: string }[], totalBytes?: number, checking: boolean, overwrite: boolean, validation: any }} */ (null),
			);
			const [installing, setInstalling] = useState(false);
			const [preview, setPreview] = useState(/** @type {null | { name: string, loading: boolean, content?: string, path?: string, error?: string }} */ (null));
			const [confirming, setConfirming] = useState(/** @type {string | null} */ (null));
			const [deleting, setDeleting] = useState(/** @type {string | null} */ (null));
			const [expandedModel, setExpandedModel] = useState(/** @type {string | null} */ (null));
			const [view, setView] = usePanelView();
			const [query, setQuery] = useState('');
			const [filter, setFilter] = useState(/** @type {'all' | 'on' | 'off'} */ ('all'));
			const [pending, setPending] = useState(/** @type {string | null} */ (null));
			const [dragging, setDragging] = useState(false);
			const dragDepth = useRef(0);
			const folderInput = useRef(/** @type {HTMLInputElement | null} */ (null));
			const zipInput = useRef(/** @type {HTMLInputElement | null} */ (null));

			const [marketSource, setMarketSource] = useState(DEFAULT_MARKET_SOURCE);
			const [marketPhase, setMarketPhase] = useState(/** @type {'idle' | 'loading' | 'ready' | 'error'} */ ('idle'));
			const [marketError, setMarketError] = useState('');
			const [marketSkills, setMarketSkills] = useState(/** @type {any[]} */ ([]));
			const [marketMeta, setMarketMeta] = useState(/** @type {null | { source: any, archive: any }} */ (null));
			const [marketQuery, setMarketQuery] = useState('');
			const [marketBusy, setMarketBusy] = useState(/** @type {string | null} */ (null));
			const [marketConflict, setMarketConflict] = useState(/** @type {string | null} */ (null));

			const load = useCallback(async () => {
				setPhase((current) => (current === 'ready' ? current : 'loading'));
				const result = await api('GET', 'skills');
				if (result.ok && result.data !== undefined) {
					setSnapshot(result.data);
					setPhase('ready');
					setErrorText('');
					return;
				}
				setPhase('error');
				setErrorText(describe(result));
				// eslint-disable-next-line react-hooks/exhaustive-deps
			}, []);

			useEffect(() => {
				void load();
			}, [load]);

			useEffect(() => {
				if (notice === null) {
					return undefined;
				}
				const timer = setTimeout(() => setNotice(null), 5200);
				return () => clearTimeout(timer);
			}, [notice]);

			const openFolderPicker = useCallback(() => {
				folderInput.current?.click();
			}, []);

			const openZipPicker = useCallback(() => {
				zipInput.current?.click();
			}, []);

			const acceptFolder = useCallback(
				async (items, fallbackName) => {
					/** @type {{ path: string, file: File }[]} */
					let collected;
					try {
						collected = await collectDroppedFiles(items);
					} catch {
						setNotice({ tone: 'error', text: t('errReadFolder') });
						return;
					}
					if (collected.length === 0) {
						setNotice({ tone: 'error', text: t('errEmptyFolder') });
						return;
					}
					// Strip the dropped folder's own name so SKILL.md at its root
					// maps to SKILL.md. webkitRelativePath already includes it, and
					// dropped entry names do too.
					const relative = collected.map(({ path, file }) => ({ path: relativeSkillPath(path), file }));
					const hasSkillMd = relative.some(({ path }) => path.split('/').pop()?.toLowerCase() === SKILL_DOCUMENT_NAME.toLowerCase());
					if (!hasSkillMd) {
						setNotice({ tone: 'error', text: t('errNoSkillMd') });
						return;
					}
					const read = await readDirectoryFiles(relative);
					if (!read.ok) {
						const message =
							read.reason === 'directory-too-large'
								? t('errFolderTooLarge', { limit: formatBytes(MAX_SKILL_DIRECTORY_BYTES) })
								: read.reason === 'file-too-large'
									? t('errFileTooLarge', { limit: formatBytes(MAX_SKILL_BYTES) })
									: read.reason === 'unreadable'
										? t('errReadFile')
										: read.reason === 'too-many-files'
											? reasonLabel('too-many-files')
											: t('errEmptyFolder');
						setNotice({ tone: 'error', text: message });
						return;
					}
					const filename = typeof fallbackName === 'string' && fallbackName !== '' ? fallbackName : collected[0].path.split('/')[0] || 'skill';
					setDraft({
						kind: 'folder',
						filename,
						files: read.files,
						totalBytes: read.totalBytes,
						checking: true,
						overwrite: false,
						validation: null,
					});
					const result = await api('POST', 'skills/validate', { files: read.files });
					setDraft((current) => {
						if (current === null || current.kind !== 'folder' || current.files !== read.files) {
							return current;
						}
						const validation =
							result.ok && result.data !== undefined
								? { ok: true, skill: result.data.skill, bytes: result.data.bytes, files: result.data.files }
								: { ok: false, reason: result.data?.reason ?? result.code, field: result.data?.field, message: result.data?.message };
						return { ...current, checking: false, validation };
					});
				},
				[],
			);

			const acceptZip = useCallback(async (file) => {
				if (!file) {
					return;
				}
				if (!/\.zip$/i.test(file.name)) {
					setNotice({ tone: 'error', text: t('errNotZip') });
					return;
				}
				if (file.size > MAX_ARCHIVE_BYTES) {
					setNotice({ tone: 'error', text: t('errZipTooLarge', { limit: formatBytes(MAX_ARCHIVE_BYTES) }) });
					return;
				}
				let buffer;
				try {
					buffer = await file.arrayBuffer();
				} catch {
					setNotice({ tone: 'error', text: t('errReadFile') });
					return;
				}
				setDraft({
					kind: 'zip',
					filename: file.name,
					files: [],
					totalBytes: buffer.byteLength,
					checking: true,
					overwrite: false,
					validation: null,
				});
				let response;
				try {
					response = await fetch(endpoint('skills/unpack'), {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/zip' },
						body: buffer,
					});
				} catch (error) {
					setDraft((current) => (current === null ? current : { ...current, checking: false, validation: { ok: false, reason: 'network-error', message: String(error) } }));
					return;
				}
				const text = await response.text().catch(() => '');
				let data;
				try {
					data = text === '' ? undefined : JSON.parse(text);
				} catch {
					data = undefined;
				}
				const unpacked = response.ok && data?.ok === true;
				setDraft((current) => {
					if (current === null || current.kind !== 'zip' || current.filename !== file.name) {
						return current;
					}
					if (!unpacked) {
						return {
							...current,
							checking: false,
							validation: {
								ok: false,
								reason: data?.reason ?? data?.code ?? `http-${response.status}`,
								field: data?.field,
								message: data?.message,
							},
						};
					}
					const unpackedFiles = Array.isArray(data.files) ? data.files : [];
					return {
						...current,
						checking: false,
						files: unpackedFiles,
						totalBytes: typeof data.bytes === 'number' ? data.bytes : current.totalBytes,
						validation: { ok: true, skill: data.skill, bytes: data.bytes, files: unpackedFiles },
					};
				});
			}, []);

			const install = useCallback(async () => {
				if (draft === null || draft.validation?.ok !== true) {
					return;
				}
				setInstalling(true);
				const result = await api('POST', 'skills', { files: draft.files, overwrite: draft.overwrite === true });
				setInstalling(false);
				if (result.ok && result.data !== undefined) {
					const name = result.data.skill?.name ?? draft.validation.skill.name;
					setNotice({ tone: 'ok', text: t(result.data.replaced === true ? 'replacedNotice' : 'installedNotice', { name }) });
					setDraft(null);
					await load();
					return;
				}
				if (result.code === 'exists') {
					setDraft((current) => (current === null ? current : { ...current, overwrite: true }));
					setNotice({ tone: 'error', text: t('conflictBody') });
					return;
				}
				setNotice({ tone: 'error', text: `${t('installFailed')} ${describe(result)}` });
			}, [draft, load]);

			const remove = useCallback(
				async (name) => {
					setDeleting(name);
					const result = await api('DELETE', `skills/${encodeURIComponent(name)}`);
					setDeleting(null);
					setConfirming(null);
					if (result.ok) {
						setNotice({ tone: 'ok', text: t('deletedNotice', { name }) });
						await load();
						return;
					}
					setNotice({ tone: 'error', text: `${t('deleteFailed')} ${describe(result)}` });
				},
				[load],
			);

			const toggleEnabled = useCallback(
				async (skill) => {
					const nextEnabled = skill.disabled === true;
					setPending(skill.name);
					const result = await api('POST', `skills/${encodeURIComponent(skill.name)}/state`, { enabled: nextEnabled });
					setPending(null);
					if (result.ok) {
						setNotice({ tone: 'ok', text: t(nextEnabled ? 'enabledNotice' : 'disabledNotice', { name: skill.name }) });
						await load();
						return;
					}
					setNotice({ tone: 'error', text: `${t('toggleFailed')} ${describe(result)}` });
				},
				[load],
			);

			const openPreview = useCallback(async (name) => {
				setPreview({ name, loading: true });
				const result = await api('GET', `skills/content?name=${encodeURIComponent(name)}`);
				setPreview((current) => {
					if (current === null || current.name !== name) {
						return current;
					}
					if (result.ok && result.data !== undefined) {
						return { name, loading: false, content: result.data.content, path: result.data.path };
					}
					return { name, loading: false, error: describe(result) };
				});
			}, []);

			const loadMarket = useCallback(
				async (sourceInput, searchInput) => {
					const source = (typeof sourceInput === 'string' && sourceInput.trim() !== '' ? sourceInput : marketSource).trim() || DEFAULT_MARKET_SOURCE;
					const search = typeof searchInput === 'string' ? searchInput.trim() : '';
					setMarketPhase('loading');
					setMarketError('');
					setMarketConflict(null);
					const query = search === '' ? '' : `&q=${encodeURIComponent(search)}`;
					const result = await api('GET', `market?source=${encodeURIComponent(source)}${query}`);
					if (result.ok && result.data !== undefined) {
						setMarketSkills(Array.isArray(result.data.skills) ? result.data.skills : []);
						setMarketMeta({ source: result.data.source, archive: result.data.archive });
						setMarketPhase('ready');
						return;
					}
					setMarketPhase('error');
					setMarketError(describe(result));
				},
				[marketSource],
			);

			const installFromMarket = useCallback(
				async (skill, overwrite) => {
					const source = marketMeta?.source;
					const sourceText =
						source === undefined || source === null
							? marketSource
							: source.kind === 'modelscope'
								? MODELSCOPE_SOURCE
								: `${source.owner}/${source.repo}` + (typeof source.ref === 'string' ? `@${source.ref}` : '');
					setMarketBusy(skill.path);
					const result = await api('POST', 'market', { source: sourceText, path: skill.path, overwrite: overwrite === true });
					setMarketBusy(null);
					if (result.ok && result.data !== undefined) {
						setMarketConflict(null);
						const name = result.data.skill?.name ?? skill.name;
						setNotice({ tone: 'ok', text: t(result.data.replaced === true ? 'replacedNotice' : 'installedNotice', { name }) });
						await load();
						return;
					}
					if (result.code === 'exists') {
						setMarketConflict(skill.path);
						setNotice({ tone: 'error', text: t('marketConflictNote', { name: skill.name }) });
						return;
					}
					setNotice({ tone: 'error', text: `${t('installFailed')} ${describe(result)}` });
				},
				[load, marketMeta, marketSource],
			);

			const skills = Array.isArray(snapshot?.skills) ? snapshot.skills : [];
			const installRoot = Array.isArray(snapshot?.roots) ? snapshot.roots.find((root) => root.editable === true)?.display ?? '~/.dsh/skills' : '~/.dsh/skills';
			const conflictName =
				draft !== null && draft.validation?.ok === true
					? skills.find((skill) => skill.editable === true && skill.name === draft.validation.skill.name)?.name
					: undefined;
			const shadowedName =
				draft !== null && draft.validation?.ok === true
					? skills.find((skill) => skill.shadowed === true && skill.name === draft.validation.skill.name)?.name
					: undefined;

			const needle = query.trim().toLowerCase();
			const visible = skills.filter((skill) => {
				if (filter === 'on' && skill.disabled === true) {
					return false;
				}
				if (filter === 'off' && skill.disabled !== true) {
					return false;
				}
				if (needle === '') {
					return true;
				}
				const haystack = [skill.name, skill.description, skill.whenToUse].filter((part) => typeof part === 'string').join(' ').toLowerCase();
				return haystack.includes(needle);
			});
			const narrowed = needle !== '' || filter !== 'all';

			const marketNeedle = marketQuery.trim().toLowerCase();
			const marketVisible = marketSkills.filter((skill) => {
				if (marketNeedle === '') {
					return true;
				}
				const haystack = [skill.name, skill.path, skill.description].filter((part) => typeof part === 'string').join(' ').toLowerCase();
				return haystack.includes(marketNeedle);
			});
			const marketLabel =
				marketMeta === null || marketMeta.source === null || marketMeta.source === undefined
					? ''
					: marketMeta.source.kind === 'modelscope'
						? `ModelScope · ${t('marketTotal', { count: marketMeta.source.total ?? marketSkills.length })}`
						: `${marketMeta.source.owner}/${marketMeta.source.repo}` + (typeof marketMeta.source.ref === 'string' ? `@${marketMeta.source.ref}` : '');

			/** @type {React.ReactNode[]} */
			const headerActions = [
				h(
					'button',
					{ key: 'refresh', type: 'button', className: 'dskm-btn dskm-btn--ghost', onClick: () => void load(), disabled: phase === 'loading' },
					h('span', null, t('refresh')),
				),
			];

			const TABS = [
				{ id: 'skills', label: t('tabSkills') },
				{ id: 'monitor', label: t('tabMonitor') },
				{ id: 'install', label: t('tabInstall') },
			];

			const marketSection = h(
				'section',
				{ className: 'dskm-panel' },
				h('div', { className: 'dskm-panelHead' },
					h('h3', { className: 'dskm-panelTitle' }, t('marketTitle')),
					marketLabel === ''
						? null
						: h('span', { className: 'dskm-panelMeta' }, marketLabel),
				),
				h('p', { className: 'dskm-panelHint' }, t('marketHint')),
				h(
					'div',
					{ className: 'dskm-marketBar' },
					h(
						'label',
						{ className: 'dskm-marketField' },
						h('span', { className: 'dskm-marketFieldLabel' }, t('marketSourceLabel')),
						h('input', {
							className: 'dskm-marketInput',
							type: 'text',
							value: marketSource,
							placeholder: DEFAULT_MARKET_SOURCE,
							spellCheck: false,
							onChange: (event) => setMarketSource(event.target.value),
							onKeyDown: (event) => {
								if (event.key === 'Enter') {
									event.preventDefault();
									void loadMarket();
								}
							},
						}),
					),
					h(
						'button',
						{ type: 'button', className: 'dskm-btn dskm-btn--primary', onClick: () => void loadMarket(), disabled: marketPhase === 'loading' },
						marketPhase === 'loading' ? t('marketLoading') : marketPhase === 'ready' ? t('marketReload') : t('marketLoad'),
					),
				),
				marketPhase === 'error'
					? h(
							'div',
							{ className: 'dskm-errorBox' },
							h('p', { className: 'dskm-errorText' }, `${t('marketFailed')} ${marketError}`),
							h('button', { type: 'button', className: 'dskm-btn dskm-btn--ghost', onClick: () => void loadMarket() }, t('retry')),
						)
					: null,
				marketPhase === 'ready'
					? [
							h(
								'div',
								{ className: 'dskm-marketTools' },
								h(
									'label',
									{ className: 'dskm-search' },
									h('span', { className: 'dskm-searchIcon', 'aria-hidden': 'true' }, h(IconSearch, { size: 14 })),
									h('input', {
										className: 'dskm-searchInput',
										type: 'search',
										value: marketQuery,
										placeholder: t('marketSearchPlaceholder'),
										'aria-label': t('marketSearchPlaceholder'),
										onChange: (event) => setMarketQuery(event.target.value),
										onKeyDown: (event) => {
											if (event.key === 'Enter' && marketMeta?.source?.kind === 'modelscope') {
												event.preventDefault();
												void loadMarket(undefined, event.target.value);
											}
										},
									}),
									marketQuery === ''
										? null
										: h(
												'button',
												{ type: 'button', className: 'dskm-searchClear', onClick: () => setMarketQuery(''), 'aria-label': t('searchClear') },
												t('searchClear'),
											),
								),
								h(
									'span',
									{ className: 'dskm-count' },
									marketNeedle === ''
										? t('marketCount', { count: marketSkills.length })
										: t('countFiltered', { shown: marketVisible.length, total: marketSkills.length }),
								),
							),
							marketVisible.length === 0
								? h('p', { className: 'dskm-panelHint' }, t('marketEmpty'))
								: h(
										'ul',
										{ className: 'dskm-marketList' },
										marketVisible.map((skill) =>
											h(
												'li',
												{ key: skill.path, className: 'dskm-marketRow' },
												h(
													'div',
													{ className: 'dskm-marketMain' },
													h('div', { className: 'dskm-marketName' }, skill.name),
													typeof skill.description === 'string' && skill.description !== ''
														? h('p', { className: 'dskm-marketDesc' }, skill.description)
														: null,
													h(
														'div',
														{ className: 'dskm-marketTags' },
														h('span', { className: 'dskm-chip' }, skill.path),
														typeof skill.files === 'number'
															? h('span', { className: 'dskm-chip dskm-chip--muted' }, t('fileCount', { count: skill.files }))
															: null,
														typeof skill.bytes === 'number'
															? h('span', { className: 'dskm-chip dskm-chip--muted' }, formatBytes(skill.bytes))
															: null,
														typeof skill.downloads === 'number'
															? h('span', { className: 'dskm-chip dskm-chip--muted' }, t('marketDownloads', { count: skill.downloads }))
															: null,
													),
												),
												h(
													'div',
													{ className: 'dskm-marketSide' },
													skill.valid === false
														? h('span', { className: 'dskm-chip dskm-chip--warn' }, t('marketInvalid'))
														: skill.oversized === true
															? h('span', { className: 'dskm-chip dskm-chip--warn' }, t('marketTooLarge'))
															: marketConflict === skill.path
															? [
																	h(
																		'button',
																		{
																			key: 'overwrite',
																			type: 'button',
																			className: 'dskm-btn dskm-btn--primary dskm-btn--sm',
																			disabled: marketBusy !== null,
																			onClick: () => void installFromMarket(skill, true),
																		},
																		marketBusy === skill.path ? t('installing') : t('marketOverwrite'),
																	),
																	h(
																		'button',
																		{ key: 'cancel', type: 'button', className: 'dskm-btn dskm-btn--ghost dskm-btn--sm', onClick: () => setMarketConflict(null) },
																		t('cancel'),
																	),
																]
															: h(
																	'button',
																	{
																		type: 'button',
																		className: 'dskm-btn dskm-btn--ghost dskm-btn--sm',
																		disabled: marketBusy !== null,
																		onClick: () => void installFromMarket(skill, false),
																	},
																	marketBusy === skill.path ? t('installing') : t('marketInstall'),
																),
												),
											),
										),
									),
						]
					: null,
			);

			return h(
				'div',
				{
					className: 'dskm-root',
					onDragEnter: (event) => {
						if (event.dataTransfer === null) {
							return;
						}
						event.preventDefault();
						dragDepth.current += 1;
						setDragging(true);
					},
					onDragOver: (event) => {
						event.preventDefault();
						if (event.dataTransfer !== null) {
							event.dataTransfer.dropEffect = 'copy';
						}
					},
					onDragLeave: (event) => {
						event.preventDefault();
						dragDepth.current = Math.max(0, dragDepth.current - 1);
						if (dragDepth.current === 0) {
							setDragging(false);
						}
					},
					onDrop: (event) => {
						event.preventDefault();
						dragDepth.current = 0;
						setDragging(false);
						const items = event.dataTransfer?.items;
						const firstEntry = items && items.length > 0 && typeof items[0].webkitGetAsEntry === 'function' ? items[0].webkitGetAsEntry() : null;
						if (firstEntry !== null && firstEntry.isDirectory) {
							void acceptFolder(items, firstEntry.name);
							return;
						}
						const file = event.dataTransfer?.files?.[0];
						if (file === undefined || file === null) {
							return;
						}
						if (/\.zip$/i.test(file.name)) {
							void acceptZip(file);
							return;
						}
						setNotice({ tone: 'error', text: t('errNotZip') });
					},
				},
				h('style', null, CSS),
				h(
					'div',
					{ className: 'dskm-page' },
					h(
						'div',
						{ className: 'dskm-head' },
						h(
							'div',
							{ className: 'dskm-tabs', role: 'tablist', 'aria-label': t('nav') },
							TABS.map((tab) =>
								h(
									'button',
									{
										key: tab.id,
										type: 'button',
										role: 'tab',
										className: 'dskm-tab' + (view === tab.id ? ' dskm-tab--on' : ''),
										'aria-selected': view === tab.id,
										onClick: () => setView(tab.id),
									},
									tab.label,
								),
							),
						),
						h('div', { className: 'dskm-headActions' }, headerActions),
					),
					view === 'skills'
						? h(
								'div',
								{ className: 'dskm-toolbar' },
								h(
									'label',
									{ className: 'dskm-search' },
									h('span', { className: 'dskm-searchIcon', 'aria-hidden': 'true' }, h(IconSearch, { size: 14 })),
									h('input', {
										className: 'dskm-searchInput',
										type: 'search',
										value: query,
										placeholder: t('searchPlaceholder'),
										'aria-label': t('searchPlaceholder'),
										onChange: (event) => setQuery(event.target.value),
									}),
									query === ''
										? null
										: h(
												'button',
												{
													type: 'button',
													className: 'dskm-searchClear',
													onClick: () => setQuery(''),
													'aria-label': t('searchClear'),
												},
												t('searchClear'),
											),
								),
								h(
									'div',
									{ className: 'dskm-filter', role: 'group' },
									[
										{ id: 'all', label: t('filterAll') },
										{ id: 'on', label: t('filterOn') },
										{ id: 'off', label: t('filterOff') },
									].map((option) =>
										h(
											'button',
											{
												key: option.id,
												type: 'button',
												className: 'dskm-filterBtn' + (filter === option.id ? ' dskm-filterBtn--on' : ''),
												'aria-pressed': filter === option.id,
												onClick: () => setFilter(option.id),
											},
											option.label,
										),
									),
								),
								h(
									'span',
									{ className: 'dskm-count' },
									narrowed
										? t('countFiltered', { shown: visible.length, total: skills.length })
										: skills.length === 1
											? t('countOne')
											: t('countLabel', { count: skills.length }),
								),
							)
						: null,
					view === 'monitor' && phase === 'ready' ? h(Dashboard, { skills, usage: snapshot?.usage ?? null }) : null,
					view === 'install'
						? h(
								'div',
								{ className: 'dskm-install' },
								h(
									'section',
									{ className: 'dskm-panel' },
									h('div', { className: 'dskm-panelHead' }, h('h3', { className: 'dskm-panelTitle' }, t('installLocalTitle'))),
									h('p', { className: 'dskm-panelHint' }, t('installLocalHint')),
									h(
										'div',
										{ className: 'dskm-installActions' },
										h('button', { type: 'button', className: 'dskm-btn dskm-btn--primary', onClick: openFolderPicker }, t('uploadFolderBtn')),
										h('button', { type: 'button', className: 'dskm-btn dskm-btn--ghost', onClick: openZipPicker }, t('uploadZipBtn')),
										h('span', { className: 'dskm-installHint' }, t('installLocalDropHint')),
									),
								),
								marketSection,
							)
						: null,
					notice === null ? null : h('div', { className: `dskm-notice dskm-notice--${notice.tone}`, role: 'status' }, notice.text),
					phase === 'loading' ? h('div', { className: 'dskm-loading' }, t('loadingLabel')) : null,
					phase === 'error'
						? h(
								'div',
								{ className: 'dskm-errorBox' },
								h('p', { className: 'dskm-errorText' }, `${t('loadError')} ${errorText}`),
								h('button', { type: 'button', className: 'dskm-btn dskm-btn--ghost', onClick: () => void load() }, t('retry')),
							)
						: null,
					view === 'skills' && phase === 'ready' && skills.length === 0
						? h(
								'div',
								{ className: 'dskm-empty' },
								h(
									'div',
									{ className: 'dskm-emptyText' },
									h('h3', { className: 'dskm-emptyTitle' }, t('emptyTitle')),
									h('p', { className: 'dskm-emptyBody' }, t('emptyBody')),
								),
								h('button', { type: 'button', className: 'dskm-btn dskm-btn--primary', onClick: openFolderPicker }, t('emptyInstall')),
							)
						: null,
					view === 'skills' && phase === 'ready' && skills.length > 0 && visible.length === 0
						? h(
								'div',
								{ className: 'dskm-empty' },
								h(
									'div',
									{ className: 'dskm-emptyText' },
									h('h3', { className: 'dskm-emptyTitle' }, t('emptyMatchTitle')),
									h('p', { className: 'dskm-emptyBody' }, t('emptyMatchBody')),
								),
								h(
									'button',
									{
										type: 'button',
										className: 'dskm-btn dskm-btn--ghost',
										onClick: () => {
											setQuery('');
											setFilter('all');
										},
									},
									t('filterAll'),
								),
							)
						: null,
					view === 'skills' && phase === 'ready' && visible.length > 0
						? h(
								'ul',
								{ className: 'dskm-grid' },
								visible.map((skill) =>
									h(SkillCard, {
										key: `${skill.path}:${skill.name}`,
										skill,
										expanded: expandedModel === skill.name,
										confirming: confirming === skill.name,
										deleting: deleting === skill.name,
										busy: pending === skill.name,
										onToggleModel: () => setExpandedModel(expandedModel === skill.name ? null : skill.name),
										onPreview: () => void openPreview(skill.name),
										onAskDelete: () => setConfirming(skill.name),
										onCancelDelete: () => setConfirming(null),
										onConfirmDelete: () => void remove(skill.name),
										onToggleEnabled: () => void toggleEnabled(skill),
									}),
								),
							)
						: null,
				),
				h('p', { className: 'dskm-foot' }, t('installRoot', { path: installRoot })),
				dragging ? h('div', { className: 'dskm-dropzone' }, h(IconUpload, { size: 26 }), h('span', null, t('dropHere'))) : null,
				h('input', {
					ref: folderInput,
					type: 'file',
					// @ts-ignore webkitdirectory is a non-standard attribute
					webkitdirectory: '',
					directory: '',
					multiple: true,
					className: 'dskm-hiddenInput',
					onChange: (event) => {
						const files = event.target.files;
						event.target.value = '';
						if (files === null || files === undefined || files.length === 0) {
							return;
						}
						const root = files[0].webkitRelativePath.split('/')[0] || 'skill';
						void acceptFolder(files, root);
					},
				}),
				h('input', {
					ref: zipInput,
					type: 'file',
					accept: '.zip,application/zip',
					className: 'dskm-hiddenInput',
					onChange: (event) => {
						const file = event.target.files?.[0];
						event.target.value = '';
						void acceptZip(file);
					},
				}),
				draft === null
					? null
					: h(
							Modal,
							{
								title: draft.kind === 'folder' ? t('uploadFolderTitle') : t('uploadZipTitle'),
								onClose: () => (installing ? undefined : setDraft(null)),
							},
							h('p', { className: 'dskm-modalHint' }, draft.kind === 'folder' ? t('uploadFolderHint') : t('uploadZipHint')),
							h(
								'div',
								{ className: 'dskm-fileRow' },
								h('span', { className: 'dskm-fileName' }, draft.filename),
								h(
									'span',
									{ className: 'dskm-fileSize' },
									`${formatBytes(draft.totalBytes ?? 0)} · ${t('fileCount', { count: draft.files?.length ?? 0 })}`,
								),
							),
							draft.checking
								? h('p', { className: 'dskm-modalHint' }, draft.kind === 'folder' ? t('uploadFolderParsing') : t('uploadZipParsing'))
								: draft.validation?.ok === true
									? h(
											'div',
											{ className: 'dskm-previewBox' },
											h(Field, { label: t('fieldName'), value: draft.validation.skill.name }),
											h(Field, { label: t('fieldDescription'), value: draft.validation.skill.description }),
											draft.validation.skill.whenToUse === undefined
												? null
												: h(Field, { label: t('fieldWhenToUse'), value: draft.validation.skill.whenToUse }),
											h(Field, {
												label: t('fieldModel'),
												value: draft.validation.skill.invocation.modelInvocable ? t('modelOn') : t('modelOff'),
											}),
											h(Field, {
												label: t('fieldUser'),
												value: draft.validation.skill.invocation.userInvocable ? t('userOn') : t('userOff'),
											}),
											h(Field, { label: t('fieldBody'), value: formatBytes(draft.validation.bytes ?? 0) }),
											h(
												'div',
												{ className: 'dskm-fileList' },
												h('div', { className: 'dskm-fileListHead' }, t('filesLabel')),
												(draft.files ?? [])
													.slice()
													.sort((a, b) => a.path.localeCompare(b.path))
													.map((file) =>
														h(
															'div',
															{ key: file.path, className: 'dskm-fileListItem' },
															h('span', { className: 'dskm-fileListName' }, file.path),
															h('span', { className: 'dskm-fileListSize' }, formatBytes(fileBytes(file))),
														),
													),
											),
										)
									: h(
											'div',
											{ className: 'dskm-rejectBox' },
											h('strong', { className: 'dskm-rejectTitle' }, t('uploadZipRejected')),
											h('p', { className: 'dskm-rejectText' }, reasonLabel(draft.validation?.reason)),
											draft.validation?.message === undefined
												? null
												: h('p', { className: 'dskm-rejectHint' }, draft.validation.message),
										),
							conflictName === undefined
								? null
								: h(
										'div',
										{ className: 'dskm-warnBox' },
										h('strong', null, t('conflictTitle', { name: conflictName })),
										h('p', { className: 'dskm-warnText' }, t('conflictBody')),
										h(
											'label',
											{ className: 'dskm-check' },
											h('input', {
												type: 'checkbox',
												checked: draft.overwrite === true,
												onChange: (event) => {
													const checked = event.target.checked;
													setDraft((current) => (current === null ? current : { ...current, overwrite: checked }));
												},
											}),
											h('span', null, t('conflictOverwrite')),
										),
									),
							shadowedName === undefined
								? null
								: h(
										'div',
										{ className: 'dskm-infoBox' },
										h('strong', null, t('shadowsTitle', { name: shadowedName })),
										h('p', { className: 'dskm-warnText' }, t('shadowsBody')),
									),
							h(
								'div',
								{ className: 'dskm-modalActions' },
								h('button', { type: 'button', className: 'dskm-btn dskm-btn--ghost', onClick: () => setDraft(null), disabled: installing }, t('cancel')),
								h(
									'button',
									{
										type: 'button',
										className: 'dskm-btn dskm-btn--primary',
										disabled: installing || draft.checking || draft.validation?.ok !== true || (conflictName !== undefined && draft.overwrite !== true),
										onClick: () => void install(),
									},
									installing ? t('installing') : draft.validation?.ok === true ? t('doInstall') : t('uploadZipRejected'),
								),
							),
						),
				preview === null
					? null
					: h(
							Modal,
							{ title: preview.name, onClose: () => setPreview(null) },
							preview.loading
								? h('p', { className: 'dskm-modalHint' }, t('previewLoading'))
								: preview.error !== undefined
									? h('p', { className: 'dskm-rejectText' }, `${t('previewFailed')} ${preview.error}`)
									: h('div', { className: 'dskm-doc' }, h('code', { className: 'dskm-path' }, preview.path ?? ''), h('pre', { className: 'dskm-pre' }, preview.content ?? '')),
						),
			);
		}

		// ------------------------------------------------------------------ css

		const CSS = `
.dskm-root { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary, #1f2328); -webkit-font-smoothing: antialiased; }
.dskm-page { display: flex; flex-direction: column; gap: 13px; height: 100%; min-height: 0; padding: 14px 16px 18px; box-sizing: border-box; overflow-y: auto; overscroll-behavior: contain; }

/* Head: section tabs on the left, page actions on the right. */
.dskm-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.dskm-headActions { display: inline-flex; align-items: center; gap: 8px; }
.dskm-tabs { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border-radius: 9px; background: var(--dsw-alias-bg-layer-2, #f4f5f7); }
.dskm-tab { appearance: none; border: none; background: transparent; font: inherit; font-size: 12.5px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary, #6b7280); padding: 5px 14px; border-radius: 7px; cursor: pointer; transition: background-color .14s ease, color .14s ease, box-shadow .14s ease; }
.dskm-tab:hover { color: var(--dsw-alias-label-primary, #1f2328); }
.dskm-tab--on { background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #1f2328); box-shadow: 0 1px 2px rgba(16, 24, 40, .08), 0 0 0 1px rgba(16, 24, 40, .05); }
.dskm-tab:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4f6ef7); outline-offset: 2px; }

/* Toolbar: search, state filter, count. */
.dskm-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dskm-search { position: relative; display: flex; align-items: center; gap: 7px; flex: 1 1 200px; max-width: 320px; height: 32px; padding: 0 9px 0 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-tertiary, #8b93a1); transition: border-color .14s ease, box-shadow .14s ease; }
.dskm-search:focus-within { border-color: var(--dsw-alias-brand-primary, #4f6ef7); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 13%, transparent); }
.dskm-searchIcon { display: inline-flex; align-items: center; flex: none; }
.dskm-searchInput { flex: 1 1 auto; min-width: 0; border: none; outline: none; background: transparent; font: inherit; font-size: 12.5px; line-height: 18px; color: var(--dsw-alias-label-primary, #1f2328); }
.dskm-searchInput::placeholder { color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-searchInput::-webkit-search-cancel-button { display: none; }
.dskm-searchClear { display: inline-flex; align-items: center; flex: none; height: 20px; padding: 0 8px; border: none; border-radius: 999px; background: transparent; color: var(--dsw-alias-label-tertiary, #8b93a1); font: inherit; font-size: 11.5px; line-height: 1; cursor: pointer; }
.dskm-searchClear:hover { background: var(--dsw-alias-bg-layer-2, #f4f5f7); color: var(--dsw-alias-label-primary, #1f2328); }
.dskm-filter { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2, #f4f5f7); }
.dskm-filterBtn { appearance: none; border: none; background: transparent; font: inherit; font-size: 12px; line-height: 17px; padding: 4px 10px; border-radius: 6px; color: var(--dsw-alias-label-secondary, #6b7280); cursor: pointer; transition: background-color .14s ease, color .14s ease; }
.dskm-filterBtn:hover { color: var(--dsw-alias-label-primary, #1f2328); }
.dskm-filterBtn--on { background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #1f2328); box-shadow: 0 1px 2px rgba(16, 24, 40, .1); }
.dskm-filterBtn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4f6ef7); outline-offset: 1px; }
.dskm-count { margin-left: auto; font-size: 11.5px; line-height: 17px; color: var(--dsw-alias-label-tertiary, #8b93a1); font-variant-numeric: tabular-nums; white-space: nowrap; }

/* Card grid. */
.dskm-grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(248px, 1fr)); gap: 10px; align-content: start; }
.dskm-card { display: flex; flex-direction: column; gap: 7px; min-width: 0; padding: 12px 13px 10px; border-radius: 11px; border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); background: var(--dsw-alias-bg-layer-1, #fff); transition: border-color .14s ease, box-shadow .14s ease, background-color .14s ease; }
.dskm-card:hover { border-color: color-mix(in srgb, var(--dsw-alias-border-l2, #e5e7eb) 40%, var(--dsw-alias-label-tertiary, #8b93a1)); box-shadow: 0 1px 3px rgba(16, 24, 40, .07); }
.dskm-card--off { background: color-mix(in srgb, var(--dsw-alias-bg-layer-2, #f4f5f7) 55%, var(--dsw-alias-bg-layer-1, #fff)); }
.dskm-card--off .dskm-cardName { color: var(--dsw-alias-label-secondary, #6b7280); }
.dskm-card--off .dskm-cardDesc { color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-card--invalid { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 38%, var(--dsw-alias-border-l2, #e5e7eb)); }
.dskm-card--shadowed { border-style: dashed; }
.dskm-card--open { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 42%, var(--dsw-alias-border-l2, #e5e7eb)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 9%, transparent); }
.dskm-cardTop { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dskm-cardTitle { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; }
.dskm-cardName { font-family: var(--ds-font-family-code, ui-monospace, Menlo, Consolas, monospace); font-size: 12.5px; line-height: 18px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dskm-cardWarn { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-warn-primary, #b45309); }
.dskm-cardDesc { margin: 0; font-size: 12.5px; line-height: 18px; color: var(--dsw-alias-label-secondary, #6b7280); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.dskm-cardDesc--invalid { color: var(--dsw-alias-state-error-primary, #dc2626); }
.dskm-cardTags { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-height: 19px; }
.dskm-chip { display: inline-flex; align-items: center; height: 19px; padding: 0 7px; border-radius: 5px; background: var(--dsw-alias-bg-layer-2, #f4f5f7); color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11px; line-height: 19px; white-space: nowrap; }
.dskm-chip--muted { color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-chip--warn { color: var(--dsw-alias-state-warn-primary, #b45309); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b45309) 10%, transparent); }
.dskm-cardUsage { margin-left: auto; font-size: 11px; line-height: 17px; color: var(--dsw-alias-label-secondary, #6b7280); white-space: nowrap; font-variant-numeric: tabular-nums; }
.dskm-cardUsage--never { color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-cardFoot { display: flex; align-items: center; gap: 12px; margin-top: 1px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }

/* Switch: the enable/disable control. */
.dskm-switch { position: relative; flex: none; width: 30px; height: 18px; padding: 0; border: none; border-radius: 999px; background: color-mix(in srgb, var(--dsw-alias-label-tertiary, #8b93a1) 45%, var(--dsw-alias-bg-layer-2, #f4f5f7)); cursor: pointer; transition: background-color .16s ease, opacity .16s ease; }
.dskm-switch--on { background: var(--dsw-alias-brand-primary, #4f6ef7); }
.dskm-switch--busy { opacity: .55; cursor: progress; }
.dskm-switch:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4f6ef7); outline-offset: 2px; }
.dskm-switchKnob { position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(16, 24, 40, .3); transition: transform .16s ease; }
.dskm-switch--on .dskm-switchKnob { transform: translateX(12px); }

/* Text links and buttons. */
.dskm-link { appearance: none; border: none; background: none; padding: 0; font: inherit; font-size: 11.5px; line-height: 17px; color: var(--dsw-alias-label-secondary, #6b7280); cursor: pointer; text-decoration: none; }
.dskm-link:hover { color: var(--dsw-alias-label-primary, #1f2328); text-decoration: underline; text-underline-offset: 2px; }
.dskm-link:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4f6ef7); outline-offset: 2px; border-radius: 3px; }
.dskm-link--danger { color: var(--dsw-alias-state-error-primary, #dc2626); }
.dskm-link--danger:hover { color: var(--dsw-alias-state-error-primary, #dc2626); }
.dskm-push { margin-left: auto; }
.dskm-confirm { display: inline-flex; align-items: center; gap: 8px; }
.dskm-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 30px; padding: 0 13px; border-radius: 7px; border: 1px solid transparent; font: inherit; font-size: 12.5px; line-height: 18px; cursor: pointer; white-space: nowrap; transition: background-color .14s ease, border-color .14s ease, opacity .14s ease; }
.dskm-btn:disabled { cursor: default; opacity: .5; }
.dskm-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4f6ef7); outline-offset: 2px; }
.dskm-btn--primary { background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #4f6ef7)); color: var(--dsw-alias-label-primary-foreground, #fff); }
.dskm-btn--primary:hover:not(:disabled) { filter: brightness(1.07); }
.dskm-btn--ghost { background: transparent; color: var(--dsw-alias-label-primary, #1f2328); border-color: var(--dsw-alias-border-l2, #e5e7eb); }
.dskm-btn--ghost:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, .06)); }
.dskm-btn--danger { background: transparent; color: var(--dsw-alias-state-error-primary, #dc2626); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 40%, transparent); }
.dskm-btn--danger:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 9%, transparent); }
.dskm-btn--sm { height: 26px; padding: 0 10px; font-size: 12px; }

/* The expanded model-view panel inside a card. */
.dskm-model { display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2, #f4f5f7); }
.dskm-catalog { display: flex; flex-direction: column; gap: 4px; }
.dskm-catalogLine { margin: 0; font-size: 11.5px; line-height: 17px; color: var(--dsw-alias-label-secondary, #6b7280); overflow-wrap: anywhere; }
.dskm-budget { display: flex; flex-direction: column; gap: 4px; }
.dskm-budgetTrack { height: 4px; border-radius: 2px; background: color-mix(in srgb, var(--dsw-alias-label-tertiary, #8b93a1) 22%, transparent); overflow: hidden; }
.dskm-budgetFill { height: 100%; border-radius: 2px; background: var(--dsw-alias-brand-primary, #4f6ef7); }
.dskm-budgetText { margin: 0; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-hints { display: flex; flex-direction: column; gap: 3px; margin: 0; padding: 0; list-style: none; }
.dskm-hint { position: relative; padding-left: 12px; font-size: 11.5px; line-height: 17px; color: var(--dsw-alias-label-secondary, #6b7280); overflow-wrap: anywhere; }
.dskm-hint::before { content: ""; position: absolute; left: 2px; top: 7px; width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
.dskm-hint--error { color: var(--dsw-alias-state-error-primary, #dc2626); }
.dskm-hint--warn { color: var(--dsw-alias-state-warn-primary, #b45309); }
.dskm-hint--info { color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-modelNote { margin: 0; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #8b93a1); }

/* Status lines. */
.dskm-notice { padding: 7px 11px; border-radius: 8px; font-size: 12px; line-height: 18px; }
.dskm-notice--ok { background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #067647) 9%, transparent); color: var(--dsw-alias-state-success-primary, #067647); }
.dskm-notice--error { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 8%, transparent); color: var(--dsw-alias-state-error-primary, #dc2626); }
.dskm-notice--warn { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b45309) 10%, transparent); color: var(--dsw-alias-state-warn-primary, #b45309); }
.dskm-loading { padding: 14px 0; font-size: 12.5px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dskm-errorBox { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 12px; border-radius: 9px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 7%, transparent); }
.dskm-errorText { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary, #dc2626); overflow-wrap: anywhere; }
.dskm-empty { display: flex; align-items: center; gap: 16px; padding: 26px 20px; border-radius: 11px; border: 1px dashed var(--dsw-alias-border-l2, #e5e7eb); background: var(--dsw-alias-bg-layer-2, #f4f5f7); }
.dskm-emptyText { display: flex; flex-direction: column; gap: 3px; flex: 1 1 auto; }
.dskm-emptyTitle { margin: 0; font-size: 13px; line-height: 19px; font-weight: 600; }
.dskm-emptyBody { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, #6b7280); overflow-wrap: anywhere; }
.dskm-foot { margin: 2px 0 0; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #8b93a1); overflow-wrap: anywhere; }

/* Install page: local install panel + catalog list. */
.dskm-install { display: flex; flex-direction: column; gap: 12px; }
.dskm-panel { display: flex; flex-direction: column; gap: 9px; padding: 14px 15px; border-radius: 11px; border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); background: var(--dsw-alias-bg-layer-1, #fff); }
.dskm-panelHead { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.dskm-panelTitle { margin: 0; font-size: 13px; line-height: 19px; font-weight: 600; }
.dskm-panelMeta { font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #8b93a1); font-family: var(--ds-font-family-code, ui-monospace, Menlo, Consolas, monospace); overflow-wrap: anywhere; }
.dskm-panelHint { margin: 0; font-size: 12px; line-height: 17px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dskm-installActions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dskm-installHint { font-size: 11.5px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-marketBar { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; }
.dskm-marketField { display: flex; flex-direction: column; gap: 4px; flex: 1 1 220px; min-width: 0; }
.dskm-marketFieldLabel { font-size: 11px; line-height: 15px; color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-marketInput { height: 30px; padding: 0 9px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); background: var(--dsw-alias-bg-layer-1, #fff); font: inherit; font-size: 12.5px; line-height: 18px; font-family: var(--ds-font-family-code, ui-monospace, Menlo, Consolas, monospace); color: var(--dsw-alias-label-primary, #1f2328); outline: none; transition: border-color .14s ease, box-shadow .14s ease; }
.dskm-marketInput:focus { border-color: var(--dsw-alias-brand-primary, #4f6ef7); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 13%, transparent); }
.dskm-marketTools { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dskm-marketList { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; max-height: 420px; overflow-y: auto; border-radius: 9px; border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
.dskm-marketRow { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 10px 12px; border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
.dskm-marketRow:first-child { border-top: none; }
.dskm-marketMain { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.dskm-marketName { font-family: var(--ds-font-family-code, ui-monospace, Menlo, Consolas, monospace); font-size: 12.5px; line-height: 18px; font-weight: 600; overflow-wrap: anywhere; }
.dskm-marketDesc { margin: 0; font-size: 12px; line-height: 17px; color: var(--dsw-alias-label-secondary, #6b7280); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.dskm-marketTags { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 2px; }
.dskm-marketSide { display: flex; align-items: center; gap: 6px; flex: none; }

/* Drop zone + hidden inputs. */
.dskm-dropzone { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 26px 18px; border-radius: 11px; border: 1.5px dashed color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 40%, var(--dsw-alias-border-l2, #e5e7eb)); background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 5%, transparent); text-align: center; }
.dskm-hiddenInput { display: none; }

/* Modal. */
.dskm-overlay { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; padding: 24px; background: rgba(17, 24, 39, .42); }
.dskm-modal { display: flex; flex-direction: column; width: min(620px, 100%); max-height: min(78vh, 720px); border-radius: 13px; background: var(--dsw-alias-bg-layer-1, #fff); box-shadow: 0 20px 48px rgba(16, 24, 40, .24), 0 0 0 1px rgba(16, 24, 40, .06); overflow: hidden; }
.dskm-modalHead { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; border-bottom: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
.dskm-modalTitle { margin: 0; font-size: 13.5px; line-height: 20px; font-weight: 600; }
.dskm-modalBody { display: flex; flex-direction: column; gap: 12px; padding: 15px 16px; overflow-y: auto; }
.dskm-modalFoot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 12px 16px; border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
.dskm-modalActions { display: flex; align-items: center; gap: 8px; }
.dskm-modalHint { margin: 0; font-size: 11.5px; line-height: 17px; color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-field { display: flex; align-items: baseline; gap: 8px; font-size: 12px; line-height: 18px; }
.dskm-fieldLabel { flex: none; color: var(--dsw-alias-label-secondary, #6b7280); }
.dskm-fieldValue { color: var(--dsw-alias-label-primary, #1f2328); overflow-wrap: anywhere; }
.dskm-fileList { display: flex; flex-direction: column; gap: 0; max-height: 220px; overflow-y: auto; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); }
.dskm-fileListHead { display: flex; justify-content: space-between; gap: 10px; padding: 7px 10px; background: var(--dsw-alias-bg-layer-2, #f4f5f7); font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-fileListName { overflow-wrap: anywhere; }
.dskm-fileListSize { flex: none; font-variant-numeric: tabular-nums; }
.dskm-fileListItem, .dskm-fileRow { display: flex; justify-content: space-between; gap: 10px; padding: 6px 10px; border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); font-size: 12px; line-height: 18px; }
.dskm-fileName { overflow-wrap: anywhere; font-family: var(--ds-font-family-code, ui-monospace, Menlo, Consolas, monospace); font-size: 11.5px; }
.dskm-fileSize { flex: none; color: var(--dsw-alias-label-tertiary, #8b93a1); font-variant-numeric: tabular-nums; }
.dskm-infoBox, .dskm-warnBox, .dskm-rejectBox { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; border-radius: 8px; }
.dskm-infoBox { background: var(--dsw-alias-bg-layer-2, #f4f5f7); }
.dskm-warnBox { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b45309) 9%, transparent); }
.dskm-rejectBox { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 7%, transparent); }
.dskm-warnText, .dskm-rejectText { margin: 0; font-size: 12px; line-height: 18px; }
.dskm-warnText { color: var(--dsw-alias-state-warn-primary, #b45309); }
.dskm-rejectTitle { margin: 0; font-size: 12.5px; line-height: 18px; font-weight: 600; color: var(--dsw-alias-state-error-primary, #dc2626); }
.dskm-rejectText { color: var(--dsw-alias-label-primary, #1f2328); overflow-wrap: anywhere; }
.dskm-rejectHint { margin: 0; font-size: 11.5px; line-height: 17px; color: var(--dsw-alias-label-tertiary, #8b93a1); overflow-wrap: anywhere; }
.dskm-check { display: flex; align-items: baseline; gap: 6px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, #6b7280); overflow-wrap: anywhere; }
.dskm-previewBox { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.dskm-doc { display: flex; flex-direction: column; gap: 6px; min-height: 0; }
.dskm-path { display: block; font-family: var(--ds-font-family-code, ui-monospace, Menlo, Consolas, monospace); font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #8b93a1); overflow-wrap: anywhere; }
.dskm-pre { margin: 0; padding: 12px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2, #f4f5f7); font-family: var(--ds-font-family-code, ui-monospace, Menlo, Consolas, monospace); font-size: 11.5px; line-height: 17px; color: var(--dsw-alias-label-primary, #1f2328); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 46vh; overflow-y: auto; }

/* Dashboard: a usage surface, not a list. */
.dskm-dash { display: flex; flex-direction: column; gap: 18px; padding: 4px 0 6px; }
.dskm-dashHead { display: flex; align-items: baseline; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.dskm-dashTitle { margin: 0; font-size: 13px; line-height: 20px; font-weight: 600; color: var(--dsw-alias-label-primary, #1f2328); }
.dskm-spans { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 7px; background: var(--dsw-alias-bg-layer-2, #f4f5f7); }
.dskm-span { appearance: none; border: none; background: transparent; font: inherit; font-size: 11.5px; line-height: 16px; padding: 4px 9px; border-radius: 5px; color: var(--dsw-alias-label-secondary, #6b7280); cursor: pointer; }
.dskm-span--on { background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #1f2328); box-shadow: 0 1px 2px rgba(16, 24, 40, .1); }
.dskm-figures { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
.dskm-figure { display: flex; flex-direction: column; gap: 5px; padding: 12px 13px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); background: var(--dsw-alias-bg-layer-1, #fff); }
.dskm-figure--warn { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b45309) 30%, var(--dsw-alias-border-l2, #e5e7eb)); }
.dskm-figureBody { display: flex; align-items: baseline; gap: 8px; }
.dskm-figureIcon { display: inline-flex; align-items: center; color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-figureValue { font-size: 23px; line-height: 27px; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: -.01em; }
.dskm-figureLabel { font-size: 11.5px; line-height: 17px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dskm-figureNote { margin: 0; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-chart { display: flex; flex-direction: column; gap: 6px; }
.dskm-chartPlot { position: relative; height: 118px; padding-left: 26px; }
.dskm-chartAxis { position: absolute; top: 0; bottom: 0; left: 0; width: 26px; display: flex; flex-direction: column; justify-content: space-between; text-align: right; }
.dskm-tick { font-size: 10px; line-height: 12px; color: var(--dsw-alias-label-tertiary, #8b93a1); font-variant-numeric: tabular-nums; padding-right: 5px; }
.dskm-chartArea { position: absolute; inset: 0 0 0 26px; }
.dskm-gridline { position: absolute; left: 0; right: 0; height: 1px; background: var(--dsw-alias-border-l2, #e5e7eb); }
.dskm-baseline { position: absolute; left: 0; right: 0; bottom: 0; height: 1px; background: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-bars { position: absolute; inset: 0 0 1px 0; display: flex; align-items: flex-end; gap: 2px; }
.dskm-barSlot { flex: 1 1 0; min-width: 0; display: flex; align-items: flex-end; height: 100%; }
.dskm-bar { width: 100%; min-height: 1px; border-radius: 2px 2px 0 0; background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 32%, transparent); }
.dskm-bar--on { background: var(--dsw-alias-brand-primary, #4f6ef7); }
.dskm-chartFoot { display: flex; justify-content: space-between; gap: 10px; padding-left: 26px; font-size: 10.5px; line-height: 15px; color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-table { display: flex; flex-direction: column; border-radius: 9px; border: 1px solid var(--dsw-alias-border-l2, #e5e7eb); overflow: hidden; }
.dskm-tableHead, .dskm-tableRow { display: grid; grid-template-columns: minmax(0, 1.5fr) 64px 64px 64px 72px; gap: 8px; align-items: center; padding: 7px 11px; }
.dskm-tableHead { background: var(--dsw-alias-bg-layer-2, #f4f5f7); font-size: 10.5px; line-height: 15px; text-transform: uppercase; letter-spacing: .04em; color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-tableRow { border-top: 1px solid var(--dsw-alias-border-l2, #e5e7eb); font-size: 12px; line-height: 18px; }
.dskm-tableName { overflow-wrap: anywhere; font-family: var(--ds-font-family-code, ui-monospace, Menlo, Consolas, monospace); font-size: 11.5px; }
.dskm-colName { min-width: 0; }
.dskm-colNum { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary, #6b7280); }
.dskm-colNum--lead { color: var(--dsw-alias-label-primary, #1f2328); font-weight: 600; }
.dskm-colLast { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-tertiary, #8b93a1); font-size: 11px; }
.dskm-tableEmpty { margin: 0; padding: 12px; font-size: 12px; color: var(--dsw-alias-label-tertiary, #8b93a1); }
.dskm-idle { display: flex; align-items: baseline; gap: 7px; margin: 0; font-size: 11.5px; line-height: 17px; color: var(--dsw-alias-label-tertiary, #8b93a1); overflow-wrap: anywhere; }
.dskm-diag { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2, #f4f5f7); }
.dskm-diagTitle { margin: 0; font-size: 11px; line-height: 16px; font-weight: 600; color: var(--dsw-alias-label-secondary, #6b7280); }
.dskm-diagText { margin: 0; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary, #8b93a1); overflow-wrap: anywhere; }

@media (max-width: 560px) {
.dskm-headActions { width: 100%; }
.dskm-toolbar { gap: 8px; }
.dskm-search { max-width: none; flex-basis: 100%; }
.dskm-count { margin-left: 0; }
.dskm-grid { grid-template-columns: 1fr; }
.dskm-empty { flex-direction: column; align-items: flex-start; }
.dskm-tableHead, .dskm-tableRow { grid-template-columns: minmax(0, 1fr) 48px 48px 60px; }
.dskm-marketRow { flex-direction: column; align-items: stretch; }
.dskm-marketSide { justify-content: flex-end; }
}
@media (prefers-reduced-motion: reduce) {
.dskm-btn, .dskm-tab, .dskm-filterBtn, .dskm-switch, .dskm-switchKnob, .dskm-card { transition: none; }
}

`;

		// --------------------------------------------------------------- apply

		/**
		 * @param {any} ctx
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'skill-catalog: dictionaries');

			const translate = ctx.locale.bind(NS);
			bridge.translate = (key) => {
				const value = translate(key);
				return typeof value === 'string' ? value : key;
			};
			bridge.subscribe = (listener) => {
				if (typeof ctx.locale.subscribe !== 'function') {
					return undefined;
				}
				const unsubscribe = ctx.locale.subscribe(listener);
				return typeof unsubscribe === 'function' ? unsubscribe : undefined;
			};

			ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, SkillsPanel));

			ctx.slots.inject('sidebar.panellist', () =>
				ctx.slots.register(
					{
						name: 'sidebar.panellist',
						id: PANEL_ID,
						order: PANEL_ORDER,
						label: () => t('nav'),
					},
					SidebarIcon,
				),
			);
		}

		return { inject: ['slots', 'locale'], apply };
	},
});
