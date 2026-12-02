# Immunity · DSH 记忆插件

让 DSH 在新聊天里找回项目决定、踩坑经验和用过的脚本。打开左侧栏「记忆」，可以按编号或关键词查找、更正原文、查看变更和会话里收到的记忆。

## 安装与第一次使用

1. 将本文件所在的整个 `dsh-memory-plugin` 目录解压到本机。确认目录中有 `package.json`、`lib` 和 `assets`。
2. 在 DSH 里运行 `plugin_manager action=install_bundle target="D:/Downloads/dsh-memory-plugin"`，把路径换成这个目录的绝对路径。
3. 重新加载插件或重启 DSH。在项目里告诉智能体“记住，这轮验收批次是 ORCHID-17，有效 30 天”。在同一个项目开一个新聊天，问它这轮的批次，再从面板打开对应记忆。

## 复用技能和脚本

技能保存适用条件、输入、步骤与验收方式，资产保存脚本或登记项目内的文件。审核资产和技能之后，智能体可用资产键找到对应版本，按页取回全部正文。文件发生变化时需要重新核对。[录入与读取示例](https://github.com/theBeautifulIce/dsh-Immunity-memory/blob/main/docs/reference/memory-0.5.0-rc.8-review.md#技能与脚本)

记忆保存在本机。维护页显示实际存储后端，支持导出、导入预览与受支持后端的快照恢复。设置页可选择跟随宿主、浅色、深色或经典面板。

[项目介绍与界面实拍](https://github.com/theBeautifulIce/dsh-Immunity-memory#readme) · [English guide](https://github.com/theBeautifulIce/dsh-Immunity-memory/blob/main/README.en.md) · [下载](https://github.com/theBeautifulIce/dsh-Immunity-memory/releases/latest)
