<p align="center">
  <img src="packages/memory-plugin/icon.svg" width="96" height="96" alt="dsh-Immunity-memory icon" />
</p>

<h1 align="center">dsh-Immunity-memory</h1>

<p align="center"><strong>给 DeepSeek Harness 的跨会话长期记忆层。</strong></p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <img alt="version" src="https://img.shields.io/badge/version-0.5.0--rc.8-4f46e5?style=flat-square" />
  <img alt="license" src="https://img.shields.io/badge/license-MIT-2da44e?style=flat-square" />
  <img alt="DSH plugin" src="https://img.shields.io/badge/DSH-plugin-0ea5e9?style=flat-square" />
  <img alt="local first" src="https://img.shields.io/badge/local--first-yes-8250df?style=flat-square" />
  <img alt="platform" src="https://img.shields.io/badge/Windows%20x64-prebuilt-0078d4?style=flat-square" />
  <img alt="GitHub stars" src="https://img.shields.io/github/stars/theBeautifulIce/dsh-Immunity-memory?style=flat-square" />
</p>

> 技术插件 id 仍为 **`dsh-memory-plugin`**，仓库与项目名为 **`dsh-Immunity-memory`**。改名只影响项目品牌，不影响已有安装、配置路径或工具名。

### 0.5.0-rc.8 候选版

技能记忆写明何时使用、需要什么输入、步骤和验收方式。脚本放在资产记忆里，技能用稳定的资产键引用。小脚本可随记忆保存，仓库内脚本可登记相对路径。新会话按需读取完整正文，文件发生变化时需要重新核对。[技能与脚本录入示例](docs/reference/memory-0.5.0-rc.8-review.md#技能与脚本)

跨会话提问可找回相关的已核验事实及其编号。首页可粘贴编号查阅和更正，也可查看宿主为最近会话准备或已确认发送的记忆。合并自己的导出文件会识别已有条目，替换导入默认保留本地模板，选择导入设置后可查看逐项差异。[下载 RC8 安装包](https://github.com/theBeautifulIce/dsh-Immunity-memory/releases/tag/v0.5.0-rc.8)

### 0.5.0-rc.7 源码候选版

替换导入须先预览并确认，且需要可恢复的原生备份。维护页可选择并校验指定快照。要试用有界记忆摘要，设置 `enhancement.mode=scoped` 和 `prompt.fullInject=false`；要试用工具按需加载，另开 `tools.progressive` 并重新加载插件。两项试验均不改变旧默认。

### 0.5.0-rc.6 候选版

增强路由遇到多个匹配的项目时会列出候选名称和编号，选定后再带入项目进展。记忆排序会复用未变更条目的分词结果。增强路由继续试用。[本轮验证](docs/reference/memory-0.5.0-rc.6-review.md)

### 0.5.0-rc.5 候选版

RC5 支持批量审核与逐条重试、宿主原文和产物证据复核，以及重启后继续上次打开的项目。增强路由保持试用。[完整验收结果](docs/reference/memory-0.5.0-rc.5-review.md)

### 0.5.0-rc.3 候选版

记事本统一为项目、技能、资产、踩坑、角色画像、事件观点和参考资料七类。踩坑笔记保留项目归属，在分类中只列一次。旧笔记保留编号、来源和正文，自由格式的踩坑记录支持原文编辑。

先运行 `node scripts/migrate-notebooks.mjs <memory.sqlite3> --reviewed <review.json>` 预览归类。关闭写入进程后，追加 `--apply --backup <全新备份路径>`，脚本会建立并核对备份，再提交迁移。[迁移与验收说明](docs/reference/memory-0.5.0-rc.3-review.md)

> **v0.4.0 新增**：自动记忆触发（用户纠错 / 让记住 / 满意或不满 / 智能体自省）、小时与每日回顾队列、`memory_capture` 工具、记事本代码去重；写什么、写哪一层、TTL 多长仍由智能体判断。详见 [Release v0.4.0](https://github.com/theBeautifulIce/dsh-Immunity-memory/releases/tag/v0.4.0)。

---

## 为什么叫 Immunity

上下文窗口会被清空，会话会被切换，模型会忘记昨天做过什么。**Immunity** 指的不是“记住所有东西”，而是让 agent 对以下问题产生免疫力：

- **失忆**：跨会话保留目标、偏好、决策、踩坑与项目事实；
- **污染**：用分层、去重、冲突检测、保鲜期和固化审计，阻止过期或重复记忆进入提示词；
- **黑盒**：每条记忆的写入、修改、删除、固化和注入都有记录，可在界面里查 diff、看用量、做备份；
- **锁定**：数据保存在本机 SQLite，不依赖云端记忆服务；Go / Rust 组件缺失时自动降级，而不是直接罢工。

它不是“把聊天记录塞进一个 JSON 文件”，也不是“只包一层向量数据库”。它是一个完整的本地记忆子系统：**Node 控制层 + Go 持久化/检索服务 + Rust 原生计算核心 + 可视化界面**。

## 记得的，是一个人

人本来记不全所有事。真正一直留在心里的，只有「我是个什么样的人」：脾气、在乎谁、守什么规矩、答应过什么。至于哪天做了什么、哪个路径怎么配、当初又踩了什么坑，多半是等用得上的时候再翻——翻得到、翻得准，就够了。

这套记忆也照这个来：

- **本色常驻**：身份、边界、偏好、长期目标用一小块上下文一直留在提示词里，跨会话不丢，让它始终是同一个人；
- **细节按需**：具体结论、过程、教训留在库里，用得上再检索、再核对，用过就更新；
- **该改就改**：本质不变，判断会跟着新事实走——旧结论可以被取代，但要留依据、留痕迹。

换句话说，它花掉的那点上下文，买的是「一致性」：换了会话、换了模型，它还是那个它。

## 它解决什么问题

| 问题 | 传统做法 | Immunity 的做法 |
| --- | --- | --- |
| 会话结束后忘光 | 手动复制聊天记录 | 11 个 agent 工具自动写入、检索、更新、捕获、固化 |
| 记忆越堆越乱 | 全部塞进一个列表 | 八层记忆 + 七类记事本 + 类型/层/标签过滤 |
| 检索只靠关键词 | `LIKE` 或单路向量 | FTS5 bm25 + 384 维向量 + 图谱 BFS，三路融合 |
| 旧记忆污染上下文 | 永久保留 | 保鲜期硬约束、过期归档、冲突检测、固化审计 |
| 不知道注入了什么 | 黑盒 prompt | 注入预览、逐层 token 统计、用量账本、变更 diff |
| 数据在云端 | SaaS 记忆服务 | 本地 SQLite、备份/恢复、导出/导入、离线可用 |
| 换模型/换宿主就丢 | 绑定单一产品 | DSH 插件协议 + 标准 HTTP/JSON + 可迁移数据 |

## 核心能力

| 能力 | 说明 |
| --- | --- |
| **八层记忆** | L0 灵魂层、L1 思想核心、L2 思想流动、L3 本能行为、L4 学习行为、L5 待办事项、L6 轮转记忆、L7 情境感知；L0/L1/L3 默认不可改写，L2/L4-L7 由智能体按内容选择 |
| **七类记事本** | 项目、技能、资产、踩坑、角色画像、事件观点和参考资料。踩坑支持记录现象、根因、解决办法和预防措施。 |
| **索引模式** | L4/L5 等条目可只留一行要点，细节放进记事本并用 `refs` 关联；注入时只给一行加指针「详见：《记事标题》（id）」，细节按需用 `memory_get` 取 |
| **渐进式加载** | 记事本条目不常驻注入：提示词末尾只挂「每本多少条」的分类目录，标题清单用 `memory_notes` 按本 / 关键词拉，再用 `memory_get(id)` 取正文 |
| **混合检索** | FTS5 bm25 全文 + 384 维哈希向量余弦 + 关系图谱 BFS；默认权重 0.4 / 0.4 / 0.2，自动归一化，可按设置调整 |
| **写入保护** | 最小正文长度、Jaccard 去重、不可变层对智能体只读（你本人在面板里始终可改可删）、L2 冲突检测；可修改层写入和修改必须显式填写 `ttlDays`，绝不默认永久 |
| **冲突解决** | L2 冲突可显式「保留一侧」或「合并正文/标签」；败者归档并写取代关系，全程审计 |
| **遗忘曲线** | 按最后访问时间做指数衰减，半衰期与分数地板可调；只影响检索排序，不改写 importance |
| **项目空间** | 条目可绑定 `workspace`；写入默认当前工作目录，检索默认当前项目 + 全局，`"*"` 可跨项目 |
| **写入 Hook** | `createItem` / `updateItem` / 导入 / 冲突解决支持 before/after 生命周期 Hook，可改写、可拦截、失败放行 |
| **自动记忆** | 检测用户纠错、让记住、明显满意/不满与智能体自省；按小时/每日入队提醒。插件只发提醒，写什么、写哪层、TTL 多长由智能体调用 `memory_capture` 决定；记事本按同本归一化正文去重 |
| **诊断** | 记忆健康分、维护历史、慢查询、注入命中率，统一在维护面板和 `diagnostics` API 展示 |
| **记忆模板** | 每个模板按 L0/L1/L3 逐条配置不可变记忆，可新增多套并热切换；L2 与 L4-L7 始终共享，不会因切换模板被复制或删除 |
| **写入审计** | 每次 `memory_write` / `memory_update` 前由无工具权限的独立子智能体对照用户原话审计；可开关、可影子运行，失败/超时放行；待确认候选在界面批准后才落库，审计 token 计入账本 |
| **固化机制** | 反复写入、更新或命中的记忆进入候选；经 `memory_consolidate` 审计或界面确认后永久固化到 L1/L3，全程写审计 |
| **提示词注入** | 每轮把最相关的记忆拼进系统提示词：排序用「当轮上下文」（最近几条用户消息 + 工具报错，只在内存、半小时过期），打分是 BM25（少见词权重更高、长条目打折）＋虚词过滤＋伪相关反馈＋少量同义扩展（问「多大」也会找写着出生年份的那条），最终分里相关度占 0.75、新近度只占 0.03（老事实不会被最近的闲聊挤掉，同分时才取新的那条）；只有明显最相关的那一条（至少对上两个查询词、且高于第二名 1.5 倍）才带 `·命中` 标记，无关提问不会乱标；正文按相关度分层给（命中条给全文，其余只留一行线索）；条目还可带一句「能回答什么问题」（`questions`），按与标题同样的权重参与召回、不占注入 token；页面显示注入 token 总量，展开可看逐层消耗；可预览、可关闭 |
| **用量账本** | 记录每次检索的查询 token、结果 token，按工具/类型拆分；记事本视图统计含记事本结果的查询 |
| **变更 diff** | 创建/更新/删除/批量/固化都有前后快照；界面用 git 风格红绿差异展示，正文按行 LCS，智能体拿到无损 JSON |
| **自动维护** | 资源上限、过期清理、轮转归档、去重、反思提升、固化扫描、审计与变更历史压缩；支持定时与手动触发 |
| **数据安全** | WAL、版本化迁移、完整性校验、定时/手动备份、备份恢复、导出/导入 |
| **可视界面** | 左侧栏「记忆」整页：记忆、记事本、踩坑、变更、用量、固化、审计、设置、维护；支持中文/英文界面切换 |
| **本地优先** | 运行期零 npm 依赖；数据在本机 SQLite；Go/Rust 二进制缺失时自动回退并明确标注 |

## 架构

```mermaid
flowchart TB
  A["DSH Agent / 对话"] -->|"13 个记忆工具"| B["Node 控制层<br/>工具 · 注入 · HTTP API · 维护编排"]
  B -->|"回环 HTTP + JSON + 随机 token"| C["Go 记忆服务<br/>SQLite · FTS5 · 图谱 · 备份"]
  B -->|"JSON lines over stdio"| D["Rust 计算核心<br/>批量余弦 · 重要性 · 去重"]
  C --> E[("memory.sqlite3<br/>WAL + FTS5 + vectors + graph")]
  B --> F["Web UI<br/>侧边栏整页 + 设置页"]
  G["DSH 宿主"] -->|"React / 插件协议"| B
  G -->|"渲染"| F
```

| 层 | 语言 / 产物 | 职责 |
| --- | --- | --- |
| 控制层 | Node.js（宿主进程） | 插件入口 `apply(ctx)`、13 个工具、提示词注入、界面 HTTP 接口、维护与备份编排、原生组件缺失时的降级 |
| 服务层 | Go → `packages/memory-plugin/bin/<platform>-<arch>/memory-service` | SQLite 持久化、FTS5（bm25）、向量余弦、关系图谱 BFS、审计、备份、完整性校验、优雅退出 |
| 计算核心 | Rust → `packages/memory-plugin/native/<platform>-<arch>/memory-core` | 批量余弦、重要性评分、去重/相似度（JSON lines over stdio） |
| 界面层 | 浏览器端 JS（无构建） | 侧边栏整页 + `settings.section`；列表、搜索、编辑器、模板、用量、固化、diff、维护 |

为什么这样切：

- 插件宿主入口与浏览器端组件必须是 JS（cordis 契约），但计算和持久化没有这个限制。
- Node 自带 `node:sqlite` 没有 FTS5；Go 的 `modernc.org/sqlite` 是纯 Go、免 cgo，FTS5 开箱可用。
- 设计中的 gRPC 用**回环 HTTP + JSON + 随机 token** 替代：Node 侧零额外依赖，安装不联网，跨平台不需要 `.proto` 编译链。
- Go/Rust 二进制缺失或启动失败时自动退回 Node 内置实现（无 FTS5，检索能力降级），并在日志和设置页明确标注，不静默降级。

## 记忆模型

### 八层

| 层 | 名称 | 定位 | 典型内容 |
| --- | --- | --- | --- |
| L0 | 灵魂层 | 不可变，身份与底线 | 价值观、原则、不可协商的约束 |
| L1 | 思想核心 | 长期核心认知 | 稳定结论、方法论、重要决策 |
| L2 | 思想流动 | 可改写，冲突检测 | 正在形成的想法、假设、待验证结论 |
| L3 | 本能行为 | 不可变，行为习惯 | 固定工作流、反应模式、操作规范 |
| L4 | 学习行为 | 可改写 | 项目事实、经验、踩坑、技术细节 |
| L5 | 待办事项 | 可改写 | 近期要做的事、进行中的计划 |
| L6 | 轮转记忆 | 可改写，强保鲜期 | 临时上下文、短期状态、会话残留 |
| L7 | 情境感知 | 可改写 | 当前环境、设备、偏好、场景信息 |

L0/L1/L3 通过模板配置，切换模板只替换这三层；L2/L4-L7 是全局共享的可改写记忆，不会因模板切换而复制或删除。

### 索引模式：记忆只留一行，细节放记事本

人不会随时记住所有事情，随时记住的只是「自己是个什么样的人」。所以一条学习类记忆真正该留在注入里的，往往只有一句结论；来龙去脉放进记事本，需要的时候再取。

条目打开「索引模式」之后：

- 注入时正文只渲染一行要点（最长 160 字），后面跟指针 `（详见：《记事标题》（id））`；
- 平时不占上下文，需要细节时智能体先用 `memory_notes` 列出记事索引（被引用的条目标 `referenced`），再用 `memory_get(条目 id)` 取全文。

`refs` 记录关联的记事本条目 id，写入时校验：只认确实存在的记事本条目，去重、不能指向自己，最多 12 个。

### 记事本按需加载

记事本条目本身不进系统提示词——几十条标题堆在提示词末尾，恰恰是在记忆最该被用上的时候把它挤掉了。提示词里只留一份分类目录：

```
### 记事本目录（3 类，共 66 条）
记事本不常驻注入，细节都在本地：先用 memory_notes 按分类或关键词列索引，拿到 id 后用 memory_get(id) 取全文。
- pitfall 踩坑笔记（42 条）
- event 事件观点（16 条）
- asset 资产记事本（8 条）
```

要哪条细节，智能体先调 `memory_notes`（可按本或关键词筛，返回 id、标题、一行摘要），再调 `memory_get(id)` 取正文。清单本身不进上下文，真正读到的只有被选中那一条。

### 保鲜期是硬约束

除不可改写的 L0/L1/L3 外，写入和修改可修改层必须给出 `ttlDays`；缺省会返回 `TTL_REQUIRED`。到期后由维护任务归档为 `expired`，不会静默续期。只有在固化审计通过、永久进入 L1/L3 后，才会去掉 TTL。

### 模板

模板解决的是一组“不可变配置”的复用，而不是复制整个记忆库：

```json
{
  "id": "tpl_example",
  "name": "项目 A",
  "header": "你正在协助项目 A。",
  "topN": 8,
  "maxChars": 4000,
  "layers": {
    "L0": [{ "title": "原则", "content": "先验证，再下结论。" }],
    "L1": [{ "title": "架构", "content": "Node 控制层 / Go 服务 / Rust 核心。" }],
    "L3": [{ "title": "习惯", "content": "改代码后先跑 node scripts/check.mjs。" }]
  }
}
```

## 快速开始

### 环境要求

| 组件 | 版本 | 是否必需 |
| --- | --- | --- |
| DeepSeek Harness（DSH） | 支持 `plugin_manager` 的桌面版 | 必需 |
| Node.js | 22+（推荐 24） | 必需 |
| Go | 1.26+ | 仅从源码构建 Go 服务时需要 |
| Rust | stable | 仅从源码构建原生核心时需要 |

仓库自带 **Windows x64** 的 `memory-service.exe` 与 `memory-core.exe`，普通安装不需要 Go/Rust 工具链。Linux/macOS 用户请用构建脚本生成对应平台目录。

### 安装

```pwsh
git clone https://github.com/theBeautifulIce/dsh-Immunity-memory.git
cd dsh-Immunity-memory

# 可选：先跑自检
node scripts/check.mjs
```

在 DSH 中让 agent 执行（把路径换成你本机的仓库路径）：

```text
plugin_manager action=install_bundle target=<repo>/packages/memory-plugin
```

安装后新开一个会话；如果替换的是已安装版本，重启 DSH 或重新加载插件。刷新页面，点击左侧栏「记忆」图标即可打开整页。

### 从源码构建原生组件

```pwsh
node scripts/build-go.mjs       # 需要 Go；产出 bin/<platform>-<arch>/memory-service
node scripts/build-native.mjs   # 需要 Rust；产出 native/<platform>-<arch>/memory-core
node scripts/check.mjs
```

### 数据位置

默认：

```text
%USERPROFILE%\.dsh\storages\dsh-memory-plugin\memory.sqlite3
```

可用 `DSH_HOME` 或设置页「存储 → 数据目录」修改。主要表：

`memories` / `events` / `assets` / `relationships` / `changelog` / `config` / `schema_migrations` / `service_migrations`，以及检索用的 `items_fts`（FTS5）、`memory_vectors`、`items_meta`。

Go 服务二进制在启动时复制到 `<库目录>\service\<platform>-<arch>\` 再运行，避免安装目录（尤其是 `link:` 开发安装）被宿主沙箱或只读策略限制。

## 给智能体的 13 个工具

| 工具 | 作用 |
| --- | --- |
| `memory_write` | 写入记忆或记事本条目；必须显式选择可修改层并给出 `ttlDays`；可带实体键 `key`、来源原话 `quote`、被取代 id `supersedes`、能回答什么问题 `questions`（最多 4 句，按标题权重参与召回） |
| `memory_capture` | 自动记忆捕获：智能体提交事实与记事本条目，显式选择层级/TTL；记事本按同本归一化正文去重；可传 `pendingId` 清除已处理的提醒 |
| `memory_search` | 混合检索；返回评分拆解、层级、标签、命中原因 |
| `memory_get` | 按 id 读取完整正文、实体键与来源原话 |
| `memory_notes` | 列记事本索引：按本 / 关键词筛，只给 id、标题与一行摘要（不返回长正文）；拿到 id 再用 `memory_get` 取全文 |
| `memory_update` | 修改标题、正文、标签、能回答什么问题、重要度、层、保鲜期；版本号递增；支持实体键与 `supersedes` |
| `memory_forget` | 删除条目并清理冲突引用 |
| `memory_stats` | 条目数、分层/类型分布、存储与健康状态 |
| `memory_usage` | 查询 token 用量账本，按工具/类型拆分 |
| `memory_consolidate` | 列出固化候选、审计并固化到 L1/L3 |
| `memory_pitfall` | 踩坑记录 / 检索 / 查重（record / search / check） |
| `memory_link` | 人工关联：查看某条目的关联（list）、连接两条按字面建不出来的同一条线（link）、解除判错的关联（unlink）；人工边不会被自动重建冲掉，写入进审计 |
| `memory_diff` | 按时间、实体、层、条目、操作筛选结构化变更历史 |

所有工具返回**无损 JSON**；面向人的格式化只发生在界面层。

## 界面

左侧栏「记忆」打开整页，包含：

- **记忆**：分层列表、搜索、过滤器、编辑器、批量归档/置顶/升降层；
- **记事本**支持在统一的七类目录中查阅和编辑条目。
- **踩坑**：按四段式记录，支持查重与检索；
- **变更**：git 风格红绿 diff，支持时间段/实体/层/操作筛选；
- **用量**：查询 token 与结果 token 账本；
- **固化**：候选列表、审计、批准/拒绝；
- **审计**：写入审计开关、累计 token、待确认候选、批准/拒绝与最近运行；
- **设置**：通用、存储、检索、写入、分层开关、提示词注入、维护、性能、隐私、模型工具；
- **维护**：资源上限、过期清理、轮转、去重、反思提升、备份与恢复；
- **语言**：界面支持中文 / English 切换（`ui.language = auto | zh | en`）。

## 配置要点

设置页按分组保存，改完即存，可一键恢复默认。最常调整的项：

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| `storage.engine` | `auto` | `auto` / `go` / `sqlite` / `json`；`auto` 优先 Go 服务，缺失时回退 Node SQLite |
| `retrieval.weights` | `0.4 / 0.4 / 0.2` | 全文 / 语义 / 图谱融合权重，自动归一化 |
| `retrieval.graphDepth` | `2` | 图谱 BFS 深度 |
| `retrieval.graphMinWeight` | `0.5` | 图谱边的最小权重 |
| `retrieval.forgetting` | 开 / 90 天 / 0.25 | 遗忘曲线：半衰期与分数地板；只影响排序，不改 importance |
| `write.dedupeThreshold` | `0.9` | Jaccard 去重阈值 |
| `write.defaultTtlDays` | `30` | 新建可修改条目的建议保鲜期；仍要求显式传入 |
| `prompt.inject` | `true` | 是否把记忆注入系统提示词 |
| `prompt.topN` / `maxChars` | 模板决定 | 注入条数与字数上限 |
| `consolidation.autoApply` | `false` | 默认只列候选，必须审计后固化 |
| `hook.enabled` | `false` | 写入审计 Hook 开关；默认关闭 |
| `hook.enforce` | `true` | 拒绝时阻止写入；关闭则只记录影子审计 |
| `hook.minConfidence` | `0.7` | 低于该置信度的 reject 不拦截；needs_user 始终进入候选 |
| `hook.timeoutSeconds` | `45` | 子智能体审计超时；超时按失败放行 |
| `autoCapture.enabled` / `immediate` | 开 | 自动记忆总开关与即时信号开关；只入队提醒，不直接写库 |
| `autoCapture.smallIntervalHours` / `smallWindowHours` | `4` / `4` | 每 X 小时回顾前 X 小时的小定时 |
| `autoCapture.largeAt` / `largeLookbackDays` | `04:00` / `7` | 每日回顾时刻与回看天数 |
| `autoCapture.noteDedupe` | `0.92` | 记事本同本相似度去重阈值 |
| `maintenance.*` | 见设置页 | 自动维护间隔、归档天数、资源上限、审计保留条数、慢查询阈值/上限、维护历史上限 |
| `workspace`（条目） | 空 = 全局 | 写入默认当前工作目录；检索默认当前项目 + 全局；`"*"` 跨项目 |
| `storage.backupKeep` | `3` | 轮转备份保留份数 |
| `performance.nativeCore` | `true` | 是否启用 Rust 原生核心 |
| `tools.enabled` | `true` | 是否向模型暴露记忆工具 |
| `tools.progressive` | `false` | 试验开关，重新加载插件后生效。支持条件注册的宿主常驻四个查询工具和 `memory_discover`；可用 `list`、`load`、`unload` 为当前回合加载或卸载已获准工具。加载不会执行工具，下一推理步起可调用。旧宿主仅保留查询。 |

完整 schema 在 `packages/memory-plugin/lib/settings.js`，界面会自动渲染。

## 数据、隐私与边界

- **本地优先**：记忆库、备份、审计都在本机；插件不调用云端记忆 API，不需要额外密钥。
- **提示词边界**：只有被检索/注入的条目会进入模型上下文；“本地存储”不等于“模型看不到”。敏感内容请用分层开关、`tools.enabled` 或隐私设置控制。
- **审计**：写入、修改、删除、固化、维护都有记录；开启写入审计 Hook 后，审计子智能体的 token 消耗也会累计显示。可关闭 `privacy.auditLog`，但变更 diff 也会随之关闭。
- **备份**：支持定时/手动备份、备份恢复、导出/导入；备份文件同样包含敏感内容，请按数据文件保护。
- **删除**：`memory_forget` 删除条目并清理冲突引用；删除后不进入注入。需要保留审计时，删除动作本身仍会出现在变更历史中。
- **降级**：Go 服务不可用时退回 Node SQLite（无 FTS5）或 JSON；设置页会显示实际引擎，避免“以为在用高性能路径”。

## 性能

本机 Windows x64、2000 条记忆的参考数字（详见 [`docs/性能报告.md`](docs/性能报告.md)）：

| 场景 | 结果 |
| --- | --- |
| 批量导入 | ~2060 条/秒 |
| 单条写入 | 12.6 ms |
| 混合检索 | 6.5 ms（p95 8.8 ms） |
| 图谱 BFS | 0.49 ms |
| Rust 批量余弦 | ~30900 对/秒 |

数字随硬件、数据分布、是否启用原生核心而变化；仓库提供 `scripts/benchmark.mjs` 可复现。

## 项目结构

```text
.
├─ docs/
│  ├─ design/                 # 需求与实现设计
│  ├─ reference/              # 参考实现（Go / Rust / gRPC 方案）
│  ├─ 开发说明.md             # 架构、数据模型、检索、构建、测试、发布
│  └─ 性能报告.md             # benchmark 结果
├─ go-service/                # Go 服务：text / store / search / api
├─ native/memory-core/        # Rust 计算核心（cargo 工程）
├─ packages/memory-plugin/
│  ├─ index.js                # 宿主入口：工具 / 注入 / 定时器 / API / 生命周期
│  ├─ client.js               # 侧边栏整页 + 设置页（React.createElement，无构建）
│  ├─ lib/
│  │  ├─ engine.js            # 记忆引擎：CRUD、检索路由、冲突、维护、导出
│  │  ├─ audit.js             # 写入审计 Hook：抓取用户原话、子智能体裁决、候选队列、token 汇总
│  │  ├─ write-hooks.js       # 写入/更新/导入/冲突解决的 before/after 生命周期 Hook
│  │  ├─ go-store.js          # Go 服务客户端：spawn、握手、增量同步、检索、备份
│  │  ├─ storage.js           # 存储选择：Go → Node SQLite → JSON
│  │  ├─ search.js            # Node 回退检索：BM25 + 余弦 + 图谱 + 融合
│  │  ├─ sqlite.js            # Node 回退存储：迁移、向量表、备份
│  │  ├─ native.js            # Rust 核心客户端（自动 JS 兜底）
│  │  ├─ settings.js / api.js / tools.js
│  │  └─ text.js / embeddings.js / fallback-math.js
│  ├─ bin/<platform>-<arch>/  # 打包进插件的 Go 服务
│  ├─ native/<platform>-<arch>/# 打包进插件的 Rust 核心
│  └─ locale/                 # 中英文插件元数据
├─ scripts/                   # build / check / benchmark / bench-retrieval / questions-ab / inspect / probe
├─ tests/                     # audit / engine / engine-go / tools / search / sqlite / native / api / render
├─ CHANGELOG.md
├─ ROADMAP.md
├─ CONTRIBUTING.md
└─ SECURITY.md
```

## 开发与测试

```pwsh
node scripts/check.mjs        # 全部测试：语法、审计、引擎、工具、存储、检索、原生、Go、接口、渲染
node tests/engine.test.mjs    # 单独跑引擎
node tests/go-service.test.mjs
node scripts/benchmark.mjs --items 2000 --queries 100 --graph 50 --out docs/性能报告.md
node scripts/bench-retrieval.mjs  # 公开题库的检索层评测（需先 BENCH_DIR 指向 chat-memory-benchmark 克隆）
node scripts/recall-eval.mjs      # 自带的 20 题召回自检
node scripts/questions-ab.mjs sample 50   # 按原文抽轮次写问法（不打印题面）
node scripts/questions-ab.mjs eval        # 同一批题对比「有/无 questions」
node scripts/backfill-questions.mjs map.json --dry    # 给库里已有条目补 questions（先干跑）
node scripts/backfill-questions.mjs map.json --apply  # 真正写库，会先做一致性备份
node scripts/inspect-db.mjs   # 只读查看当前记忆库
```

- 运行期**零 npm 依赖**；React 由 DSH 宿主提供。
- 原生组件缺失时测试会自动走 JS 回退路径。
- 代码风格、数据模型、检索公式与迁移策略见 [`docs/开发说明.md`](docs/开发说明.md)。
- 提交前必须让 `node scripts/check.mjs` 全绿。

## 长期维护

这个仓库按长期项目维护，而不是一次性脚本：

- **语义化版本**：`0.x` 阶段允许接口调整，但会写入 [`CHANGELOG.md`](CHANGELOG.md)；
- **分支策略**：`main` 保持可安装，功能分支 + PR，合并前跑全量自检；
- **发布流程**：更新版本号 → 更新 CHANGELOG → 重新构建 Windows 二进制 → 打 tag → 附件上传；
- **问题管理**：使用 Issue 模板区分 bug / feature；路线图见 [`ROADMAP.md`](ROADMAP.md)；
- **安全**：敏感问题请按 [`SECURITY.md`](SECURITY.md) 私下报告，不要在公开 Issue 贴 token 或记忆库；
- **贡献**：开发环境、测试要求、PR 规范见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。

## 路线图

v0.4.0 已交付：

- **自动记忆**：即时信号检测、小时/每日回顾队列、`memory_capture` 工具与记事本代码去重；事实的层级、TTL 与是否值得写由智能体判断；
- **记忆质量**：冲突合并 / 保留策略、遗忘曲线、按项目隔离的记忆空间；
- **可观测性**：维护任务历史、慢查询、注入命中率与记忆健康分；
- **写入 Hook**：`createItem` / `updateItem` / 导入 / 冲突解决的 before/after 生命周期 Hook，可拦截、可改写、失败放行。

其他 Cordis 插件可以通过 `ctx.get('memoryWriteHooks')` 获取注册表并注册处理器：

```js
const hooks = ctx.get('memoryWriteHooks')
hooks.onBeforeWrite((event) => {
  if (event.action !== 'create') return
  return { patch: { tags: [...(event.input.tags ?? []), 'auto'] } }
})
```

Hook 只负责拦截 / 改写 / 放行；自动记忆则由插件检测信号、智能体调用 `memory_capture` 显式提交，二者都不替模型决定事实内容。

近期优先级：

1. **跨平台发布**：补齐 Linux/macOS 预编译二进制与发布流水线；
2. **检索质量**：可插拔 embedding、真实语义模型适配、检索评估集；
3. **生态**：从 GitHub 直接安装、版本升级/回滚、示例模板包。

详见 [`ROADMAP.md`](ROADMAP.md)。

## 贡献与许可

欢迎 Issue、PR、模板和踩坑记录。开始之前请读 [`CONTRIBUTING.md`](CONTRIBUTING.md)。

本项目使用 [MIT License](LICENSE)。
