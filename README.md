# dsh-skill-catalog

在 DeepSeek Harness 左侧导航栏里给「技能」开一个面板：看得见装了哪些 skill、装新的、删旧的，并且用真实会话日志回答**「这些技能到底有没有被模型用上」**。

- **看见**：扫描所有用户级技能根，展示名称、描述、适用场景、调用权限、来源与真实路径；同名遮蔽会标出来。
- **安装**：顶部「安装」页里挑本地文件夹、拖入 `.zip` 压缩包，或直接从技能市场下载；**先校验再写入**，不符合 agentskills 规范就拒绝，不会留下半成品。
- **管理**：查看技能全文、删除自己安装的技能（只动 `~/.dsh/skills`，不碰只读目录）。
- **体检**：按 `description` 的静态问题给出提示——写太短、没写触发条件、超过 500 字符被截断、正文过薄。
- **计数**：从 `~/.dsh/sessions` 折叠出每个技能被真实加载的次数，分开呈现「模型主动选中」和「你手动 `/name`」。
- **跟随语言**：中文 / English 由 Harness 的 locale 服务切换。

## 技能放在哪里

Harness 的 skill-filesystem provider 会扫这些用户级根：

| 根 | 路径 | 本插件权限 |
| --- | --- | --- |
| `user-dsh` | `~/.dsh/skills`（`$DSH_HOME/skills`） | 可读、可写、可删 |
| `user-agents` | `~/.agents/skills`（`$DSH_AGENTS_HOME/skills`） | 只读展示 |
| `workspace-*` | `<工作区>/.dsh/skills`（每个已注册的工作区一份） | 只读展示 |

两种布局都能识别：目录包 `<root>/<name>/SKILL.md`，或扁平文件 `<root>/<name>.md`。上传的新技能一律写成目录包；如果同名扁平文件已存在，就在原文件上就地覆盖，避免出现两份互相遮蔽。

## 安装技能

技能也可以是一个**目录包**：根目录放 `SKILL.md`，旁边可以挂 `scripts/`、`templates/`、`assets/` 等子目录（包括字体、PDF 这类二进制资产）。在「安装」页点「上传文件夹」、选一个 `.zip`，或直接把文件夹/压缩包拖进页面，插件会：

1. 遍历整个目录树，收集所有文件；
2. 要求根目录必须有 `SKILL.md`（不区分大小写）；
3. 对 `SKILL.md` 跑完整的 agentskills 校验；
4. 拒绝逃逸出目录的路径（`..`、绝对路径、Windows 盘符）、重复路径、超过大小限制的文件；
5. 通过后整目录写入 `~/.dsh/skills/<name>/`，其中 `<name>` 取自 `SKILL.md` 的 frontmatter，与原文件夹名无关。

整个目录总大小 ≤ 8 MB，单文件 ≤ 512 KB，文件数 ≤ 200，`.zip` 上传包 ≤ 16 MB。`.DS_Store`、`__MACOSX/` 等系统垃圾会被自动忽略。

写入后 skill-filesystem 的 watcher 会刷新目录，**新会话**即可看到并使用该技能（已经开始的会话不会中途加载）。

## 技能市场

Harness 本身没有技能市场，公开技能集合最常见的发布形式是「GitHub 上按目录组织技能的仓库」或托管在技能中心，所以「安装」页的市场支持两种来源：

- **GitHub**：默认源 `anthropics/skills`（官方技能集），也可以填任意 `owner/repo`，支持 `@ref` / `#ref` / `https://github.com/owner/repo`。
- **ModelScope（魔搭）**：来源填 `modelscope`（也接受 `modelscope.cn` / `https://www.modelscope.cn/skills`），列表来自魔搭技能中心公开检索接口，支持服务端搜索（在过滤框按回车）。条目按 id 安装，如 `@acme/my-skill`。
- 插件下载 GitHub 生成的源码压缩包（`codeload.github.com`，不需要 token、不吃 API 限流），从中央目录里找出所有 `*/SKILL.md`：每个这样的目录就是一个可安装技能。
- 列表展示名称、描述、路径、文件数与体积（ModelScope 只展示下载量，体积要到安装时才下载）；二进制按 base64 传输，落盘后字节一致。
- 仓库压缩包 ≤ 32 MB；单个技能仍需满足 ≤ 8 MB / ≤ 200 文件，超限的条目标「体积过大」而不给安装按钮。
- 已解析的仓库缓存 10 分钟，列表后紧跟安装不会重复下载。

## 技能文件格式

```markdown
---
name: pdf-report
description: 把一组 Markdown 表格整理成排版良好的 PDF 报告。
whenToUse: 用户要求生成、合并或排版 PDF 报告时。
disable-model-invocation: false
user-invocable: true
---

# 步骤

1. …（正文即技能说明，按需补充脚本、模板与检查清单）
```

- `name`：必填，小写字母/数字/单个连字符，`^[a-z0-9]+(?:-[a-z0-9]+)*$`。技能以它命名，与文件名无关。
- `description`：必填，模型靠它判断何时该用这个技能。
- `whenToUse`：可选，补充触发条件。
- `disable-model-invocation` / `user-invocable`：可选布尔值，控制模型或用户能否调用。
- 旧字段名（`disableModelInvocation`、`modelInvocable`、`userInvocable`）会被拒绝并提示改写。

## 安装

插件是标准 Cordis bundle。用 profile 的插件管理器安装本地目录即可：

```bash
# 在 Harness 里（或让 agent 执行）
plugin_manager install_bundle /Users/Yuan/xy_workspace/2.projects/plugin/dsh-skill-catalog
```

也可以直接为调试而 link 到 profile：

```jsonc
// ~/.dsh/profiles/<name>/package.json
"dependencies": { "dsh-skill-catalog": "link:/Users/Yuan/xy_workspace/2.projects/plugin/dsh-skill-catalog" }
```

安装后刷新 Web UI，左侧导航栏会多出「技能」图标（`sidebar.panellist` 的 `skill-catalog` 单元，对应 `main` 面板）。宿主侧路由在插件加载时注册，无需重启 Harness。

## 结构

```
package.json         # bundle 声明（dsh.bundle.patch + dsh.client）
cordis.patch.yml     # 把宿主插件插进 composition
index.js             # 宿主半：同源 JSON API，带连接信任栅栏
lib/skill-file.js    # frontmatter 解析 + agentskills 规范校验（无外部依赖）
lib/skills-store.js  # 扫盘、原子安装、删除、禁用；只允许写 user-dsh 根
lib/zip-reader.js    # 无依赖 zip 解析（store/deflate，含二进制资产）
lib/skill-market.js  # GitHub 技能目录：下载源码包、列技能、取文件
client.js            # 浏览器半：左侧栏图标 + main 面板「技能」（无 JSX、无构建）
locale/{en,zh}.json  # 插件元信息
icon.svg             # 插件图标
```

## 宿主 API

全部挂在 `/dsh-skill-catalog` 下，仅接受同源、通过 `connection.requestRejection` 信任检查的请求：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` | `/skills` | 扫描结果：两个根的状态 + 技能列表 |
| `POST` | `/skills` | 安装 `{ content, overwrite? }`（单文件）或 `{ files, overwrite? }`（目录）→ 201 / 409 / 422 / 413 |
| `POST` | `/skills/validate` | 只校验不落盘，始终 200（`{ ok, skill }` 或 `{ ok:false, reason }`）；接受 `content` 或 `files` |
| `GET` | `/skills/content?name=` | 读取技能原文，用于预览 |
| `GET` | `/usage` | 从会话日志折叠出的命中统计：总加载、模型/手势来源、按日时间线、从未加载的技能 |
| `DELETE` | `/skills/<name>` | 删除 `~/.dsh/skills` 内的技能 |
| `POST` | `/skills/<name>/state` | 启用 / 禁用 `{ enabled }`；禁用是把目录挪到 `~/.dsh/.skill-catalog/disabled/`，模型随即看不到它 |
| `POST` | `/skills/unpack` | 只解压不落盘：`application/zip` 原始体 → `{ ok, files, bytes, skill, lint }`，供安装前预览 |
| `GET` | `/market?source=&q=` | 列出某个 GitHub 仓库（默认 `anthropics/skills`）或 `modelscope` 技能中心里的技能；`q` 仅 ModelScope 生效 |
| `POST` | `/market` | 从市场安装 `{ source, path, overwrite? }` → 201 / 409 / 422 / 413 / 502 |

`GET /skills` 的每条技能都带 `lint`（模型可见性检查）和 `usage`（真实加载记录）。

约束：单文件 ≤ 512 KB，请求体 ≤ 2 MB（zip 解包体 ≤ 16 MB），目录总大小 ≤ 8 MB，目录文件数 ≤ 200；只写普通文件/目录，遇到同名符号链接或异常目标直接拒绝（`unsafe-target`）。

## 不做什么

- 不启用宿主层的 `skill-filesystem`：agent preset 已经各挂了一份，再启用会重复注册。
- 不管理内置技能（`Resources/runtime/office-skills` 等）与 preset 自带技能，它们随 Harness 更新，不走用户目录。
- 不做版本管理/回滚：删除就是删除，重要技能请自行保留源文件。
- 不自建技能市场：市场就是公开的 GitHub 仓库，插件只负责读懂它的目录结构。

## 健康度（lint + 遥测）

技能的命中率几乎完全由 `description` 决定：`dsh-tool-skill` 只把 `name` 和截断到 500 字符的 `description` 喂给模型，模型据此判断要不要加载。所以面板对每条技能做两件只读的事：

**静态检查**（`lib/skill-lint.js`，纯字符串判断，不阻塞安装）

| code | 含义 |
|---|---|
| `description-missing` | 描述为空，模型无从判断 |
| `description-short` | 少于 40 字符 |
| `description-no-trigger` | 没写触发条件（when / use / 当…时） |
| `description-truncated` | 超过 500 字符，模型只能看到前 497 |
| `when-to-use-missing` | 没有 `whenToUse` 行 |
| `body-thin` | 正文少于 200 字符 |

**真实加载记录**（`lib/skill-usage.js`）：读 `~/.dsh/sessions` 下的会话日志，折叠出每个技能被 `skill` 工具加载的次数、命中的会话数和最后时间。会话日志是逐帧压缩的 zstd 拼接流，整文件解压只会得到第一帧，因此按帧魔数切分逐帧解码；结果按 mtime 缓存，未变化的文件不会重读。

如果运行时缺少 zstd 支持（Node < 22.2.0）或某些会话文件解码失败，仪表盘顶部会显示一条诊断说明，而不是默默给出全零。

两条数据合起来回答一个以前无法回答的问题：**这个技能写了但没用，是写得不好，还是根本没人需要。**

### 仪表盘

面板顶部显示命中情况，数据全部来自会话日志，不是估算：

- **加载次数**：`skill` 工具的 `tool/call` 记录 + `/name` 手势的 `skill-invocation` 消息
- **模型主动选中**：来自 `tool/call` 的那部分，附带占比
- **你手动调用**：来自提示里打 `/name` 的那部分
- **从未加载**：已装但日志里一次都没有的技能
- **每日加载**：最近 21 个自然日的加载分布

模型选中的技能说明 description 写得能被理解；只有你手动调用过的技能，说明模型根本没认出来——这两个数字分开呈现，命中率问题才定位得到。
