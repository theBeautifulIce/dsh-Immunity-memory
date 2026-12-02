# dsh-memory-plugin

> Part of **dsh-Immunity-memory**. [简体中文](../../README.md) · [English](../../README.en.md)

DSH（DeepSeek Harness）长期记忆插件：八层记忆体系、七类记事本、混合检索（FTS5 + 向量 + 图谱）、
自动反思维护、自动记忆捕获、记忆固化、写入审计 Hook、踩坑笔记、变更 diff、注入 token 统计与用量账本，外加左侧栏「记忆」整页界面。

## 0.5.0-rc.8

脚本存入资产记忆，技能在 `assetKeys` 中填写资产键。使用 `inline_script` 保存完整正文，或使用 `repo_path` 登记项目内的文件。先审核资产，再审核技能。智能体用 `memory_context` 匹配技能，从返回的资产编号开始分段读取，直到 `nextOffset` 为空。首页可按编号查阅和更正记忆，导入预览列出条目及模板差异。[完整示例](https://github.com/theBeautifulIce/dsh-Immunity-memory/blob/v0.5.0-rc.8/docs/reference/memory-0.5.0-rc.8-review.md#技能与脚本)

## 0.5.0-rc.7

替换导入需要预览、确认和可恢复备份；维护页可选择旧快照校验并恢复。`enhancement.mode=scoped` 配合 `prompt.fullInject=false` 生成带 ID 的短摘要，按需取详情；工具试验另行开启。

## 0.5.0-rc.6

使用增强路由时，如果一句话命中多个项目，记忆上下文会列出候选名称、项目键和编号。选定编号后可读取该项目的目标和最近三条进展。准备回答时，插件会复用未变更记忆的分词结果。增强路由仍需手动开启。

## 0.5.0-rc.5

项目目录按当前配置与插件存储恢复上次打开的项目。查询证据能区分本轮复核和存档状态，记事本目录与捕获提醒按本轮可用能力呈现。

## 0.5.0-rc.4

在审核页可以批量处理候选记录，并查看每个条目的结果。旧工具调用仍可使用 `memory` 和 `daily` 分类参数。展开证据时，插件会按当前作用域核对来源和可验证的本地产物。增强路由继续作为可选模式。

## 0.5.0-rc.3

项目、技能、资产、踩坑、角色画像、事件观点和参考资料共用一份目录。打开旧踩坑笔记可查阅完整正文。结构化踩坑支持就地更新四个字段，自由格式的历史记录支持原文编辑。

## 0.5.0-rc.2

- 项目、技能和资产记事本支持结构化记录、审核与修订，也可打开既有四类笔记。
- `enhancement.mode` 默认使用 `legacy`。选择 `scoped` 启用按项目路由和严格录入。智能体通过原有写入工具提交带证据引用的记录。
- Go、Node SQLite 和 JSON 的新快照保存条目、来源、待办和提交回执。升级前备份数据。安装包内的新版 Go 侧车支持增强快照。
- Orchestra 继续使用原协议 1。候选版的生产推广须通过真实宿主恢复和成对任务回放验收。

## 安装

在 DSH 中让 agent 执行：

```
plugin_manager action=install_bundle target=<本包绝对路径>
```

安装后新开一个会话即可生效（替换已安装版本需要重启 DSH）。包内已带
`bin/win32-x64/memory-service.exe`（Go 服务）与 `native/win32-x64/memory-core.exe`（Rust 核心），
普通安装不需要构建链。

## 组成

| 文件 | 作用 |
| --- | --- |
| `index.js` | 宿主入口：注册 11 个工具、系统提示词段落、定时维护/自动备份/自动记忆回顾、挂载 HTTP 接口、管理原生组件 |
| `client.js` | 客户端界面：侧边栏 `memory` 整页 + `settings.section` 入口 |
| `lib/go-store.js` | Go 服务客户端：spawn、握手、增量同步、检索、备份、关闭 |
| `lib/storage.js` | 存储选择：Go 服务 → Node SQLite → JSON |
| `lib/engine.js` | 记忆引擎：条目 CRUD、实体键更新、版本取代、检索路由、冲突检测、维护任务、导出导入（全 async） |
| `lib/capture.js` | 自动记忆信号检测、回顾排队与记事本代码去重 |
| `lib/audit.js` | 写入审计 Hook：抓取本轮用户原话、写入参数与更新前的旧内容，按「依据 + 长期价值」交给独立子智能体裁决；失败放行并记录 token |
| `lib/write-hooks.js` | 通用写入生命周期 Hook：before/after 可改写、拦截与失败放行 |
| `lib/search.js` | Node 回退检索：倒排 BM25 + 余弦 + 图谱 + 融合 |
| `lib/sqlite.js` | Node 回退存储：迁移、向量表、备份 |
| `lib/native.js` | Rust 核心客户端（JSON lines over stdio，自动 JS 兜底） |
| `lib/settings.js` | 设置结构（schema）、八层与七类记事本定义、归一化与补丁合并 |
| `lib/api.js` | 设置页调用的 HTTP 接口（前缀 `/dsh-memory-plugin/api/v2`） |
| `lib/tools.js` | agent 工具注册 |
| `locale/*.json` | 插件列表里的标题与描述 |

## 数据

默认写入 **SQLite**：`%USERPROFILE%\.dsh\storages\dsh-memory-plugin\memory.sqlite3`
（可用 `DSH_HOME` 覆盖，也可在设置页「存储」分组里改目录/引擎）。库由 Go 服务持有：
WAL、版本化迁移、`memories` / `events` / `assets` / `relationships` / `changelog` / `config` /
`schema_migrations`，以及检索用的 `items_fts`（FTS5）、`memory_vectors`、`items_meta`。
备份在库同目录的 `backups/`，保留最近 10 份。

设置 `storage.engine = sqlite` 时退回宿主内置 `node:sqlite`（无 FTS5，检索降级），
`storage.engine = json` 时用单文件 `store.json`（临时文件 + rename，保留 `.bak-N`）。
Go 服务二进制缺失或启动失败时，`auto` 会自动回退并在日志/设置页标注。

## 设置项

设置页按「通用 / 存储 / 检索 / 写入 / 分层开关 / 提示词注入 / 维护 / 性能 / 隐私 / 模型工具 / 写入审计 Hook」分组，可改完即存、可一键恢复默认。其中：

- `layers.*`：逐层开关，关掉后该层不再被读写
- `retrieval.*`：语义/图谱开关、三路融合权重、图谱深度与种子数、缓存大小
- `write.*`：正文字数、去重阈值、默认重要度、新建建议保鲜期；写入层由智能体按内容在可修改层中选择，不再有设置里的默认层；可修改层写入与修改必须显式给 `ttlDays`，这是硬约束
- `prompt.*`：是否注入、内置/自定义模板、模板预算覆盖、条数与字数上限；每个模板按 L0/L1/L3 填写不可变记忆条目，切换模板只替换这些不可变层和预算，L2、L4-L7 共享复用
- `consolidation.*`：固化开关、信号阈值、观察窗口、目标层（auto / L1 / L3）、最低重要度、单轮候选上限、是否自动应用；固化结果永久有效，不再设置固化后 TTL
- `hook.*`：写入审计开关（默认关）、enforce（拒绝时阻止写入）、最低置信度、超时秒数、审计记录上限；needs_user 进入待确认队列，界面批准后补写
- `maintenance.*`：自动维护间隔、保鲜期、归档天数、轮转阈值、资源上限、反思提升阈值、冲突阈值、普通审计与变更历史保留条数（`auditKeep` / `diffKeep`）
- `storage.*`：引擎、目录、备份保留数、自动备份间隔
- `performance.nativeCore`：是否启用 Rust 原生核心
- `tools.enabled`：是否向模型暴露记忆工具
- `tools.progressive`：默认关闭，打开后重新加载插件。在支持的宿主用 `memory_discover({action:"list"})` 发现可加载项；`{action:"load",name:"memory_write"}` 只加载、不执行，下一推理步调用原工具。回合结束失效；本开关不扩大宿主权限。

## Orchestra 受控记忆写入

带受控写入迁移的 Go 侧车启动成功后，插件通过 Cordis 提供私有 `orchestraMemoryWriter` 服务（协议 1）。宿主完成批准检查后调用该服务。记忆条目和逐条回执使用同一个 SQLite 事务提交。恢复查询先在同一数据库永久封锁旧 attempt，再读取批次回执。

Node SQLite 和 JSON 回退层不会注册该服务。恢复需要使用原来的 Go 存储目录。迁移存储目录或从备份恢复前，应先处理待核对的批次。

## 许可

MIT
