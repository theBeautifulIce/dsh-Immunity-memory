# 记忆插件 0.5.0-rc.8

2026 年 12 月 2 日。RC8 解决了三类日常问题：新会话能否找到已经记下的事实、技能能否取回完整脚本、导入前能否看清哪些东西会变。默认使用 `legacy`，增强路由和按需工具仍可单独试用。

## 技能与脚本

资产保存可复用的脚本或它在项目中的位置。技能保存触发条件、步骤、验收方式和依赖的资产键。脚本仅在显式读取时返回。用户可以在「记事本 → 资产」录入并审核资产，再到「技能」录入流程。

下面两条都是 `memory_write` 的 `record` 对象。把占位证据换成宿主签发的引用。示例脚本只输出传入的标签。

```json
{
  "schemaVersion": 2,
  "kind": "asset",
  "scope": "project",
  "key": "labels.script",
  "summary": "打印一个标签",
  "evidenceRefs": ["<宿主签发的证据引用>"],
  "payload": {
    "locatorKind": "inline_script",
    "locator": "label.mjs",
    "sourceText": "console.log(JSON.stringify({label:process.argv[2]}))\n",
    "usage": "node label.mjs <label>",
    "inputs": ["label"],
    "check": "输出 JSON 中的 label 等于传入的标签"
  }
}
```

```json
{
  "schemaVersion": 2,
  "kind": "skill",
  "scope": "project",
  "key": "labels.print",
  "summary": "打印并核对标签",
  "evidenceRefs": ["<宿主签发的证据引用>"],
  "payload": {
    "triggers": ["打印标签"],
    "excludes": ["仅解释标签"],
    "prerequisites": [],
    "steps": ["取回 labels.script 的完整脚本", "按资产用法传入 label"],
    "checks": ["核对输出 JSON 中的 label"],
    "assetKeys": ["labels.script"]
  }
}
```

1. 先采纳资产，再核对并采纳技能。嵌入脚本上限为 65,536 个 Unicode 字符。已有项目文件可将 `locatorKind` 设为 `repo_path`、将 `locator` 设为相对路径，并移除 `sourceText`。审核时会记录实际文件的 SHA-256，也可在 `versionHint` 中预填 `sha256:<64 位十六进制>`。完整文件读取支持当前项目内、至多 8 MiB 的 UTF-8 文本。
2. 新会话调用 `memory_context({"query":"打印标签","assetInputs":{"labels.script":{"label":"blue"}}})`。核对 `skills.selected` 和 `assets`。缺少必填输入、文件缺失或内容变化时，候选会带回阻碍原因。
3. 用返回的资产 `id`、`revision` 和 `hash` 调用 `memory_get`，第一段传 `assetOffset: 0`。结果在 `item.asset.source`。依次拼接 `text`，下次传上段的 `nextOffset` 和 `expectedFingerprint: fingerprint`，直到 `nextOffset` 为 `null`。偏移量按 UTF-8 字节计算。核对最终字节数和 SHA-256 后，按本次任务的宿主权限调用脚本。
4. 更新脚本时提交资产修订并重新审核。技能继续引用同一个键。已采纳但尚未记录文件指纹的旧路径资产，也可通过提交修订、重新审核来固定当前文件版本。历史自由文本笔记可按原编号打开，用户可以在审核页将已有资产整理成结构化记录。

## 导入、找回与界面

| 场景 | RC8 行为 |
| --- | --- |
| 合并同一导出文件 | 已有记录保留原编号。同编号的普通记忆内容不同时，默认保留本地版本，用户可以显式另存一份。相同结构化身份的内容冲突会在预览中列出。 |
| 替换导入 | 显示新增、替换、删除、受保护和冲突的编号。默认保留模板与设置，单独选择替换设置才会应用所展示的差异。原生快照经校验后才提交。各窗口可保有自己的预览，库或导入条件变化后需要重新预览。 |
| 在新会话再次提问 | 当前会话能访问的相关已核验事实进入提示，并附原记忆编号。`memory_context` 同时返回匹配的事实和来源。增强模式把同义词与字面命中共同排序，窄预算优先容纳本轮适用规则。 |
| 想知道 AI 用了哪条 | 首页支持编号和关键词查找，可以打开原条目更正。全库预估、宿主已准备的记录与已观察到发送的记录分别展示。影子对照和增强模式共用同一套提示组装逻辑。 |

## 复核

以下命令在仓库根目录运行。宿主脚本只使用合成内容。完整自检会识别 Windows 上标准安装的 DSH，其他安装位置可通过 `DSH_HOST_MODULES` 指定 `@deepseek-ai` 模块目录。

```text
node scripts/check.mjs
go -C go-service test -count=1 ./...
node scripts/test-host-evidence.mjs
node scripts/test-host-skill.mjs
node --test tests/lifecycle-rc8.test.mjs tests/paired-tool-surface.test.mjs
node scripts/test-library-copy.mjs <本机记忆库的SQLite文件>
```

在 DSH 0.2.2-rc.1 中，合成检验批次号在另一个会话的默认提示和增强精简提示中都带回了答案和编号。两种模式也都能在任务命中触发词时提示相关技能。技能经过登记、审核、关闭数据库和换会话后，从嵌入资产及仓库文件分别取回同一份 22,062 字节的脚本。每份分三段，含中文、表情、BOM 和 CRLF。宿主交给模型的工具消息也包含完整分页。两份均逐字节相等，执行后都输出预期标签。缺输入和项目文件变化会阻止技能选中，跨项目访问和读取已撤回资产均被拒绝。

真实库测试以只读方式打开源库，通过 SQLite 在线备份制作独立副本。在副本上执行重复合并、替换、恢复及重新打开的核对。可复跑脚本只报告汇总结果。

解压安装包后用独立 DSH 打开真实浏览器，验证了按编号打开更正入口、关键词查找、七类记事本、分页和批量审核重试。在使用 Go 存储的浏览器里，选择替换导入后可以展开查看本地模板差异。确认导入后，原有模板仍被选用，置顶条目保留，操作前原生备份已创建。

配对评测现会用真实宿主工具写入临时 SQLite 库，再从另一个会话重新打开核对回执。固定模型 MiniMax-M3.1-Flash 的路由未匹配，本次外部模型请求为零。工具声明大小和脚本化用例无法给出真实模型的成功率、费用或延迟。固定 Orchestra 消费者对写入冲突的分类继续由消费者项目跟踪。
