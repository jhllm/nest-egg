<img src="icon.svg" width="72" height="72" alt="">

# 家底 · nest-egg

在 Claude 桌面应用的 Code 标签页查看上下文占用、5 小时和每周限额、缓存倒计时与费用估算。界面支持简体中文和英语。

[中文使用说明](nest-egg/README.zh-CN.md) · [English guide](nest-egg/README.md) · [MIT](LICENSE)

> [!IMPORTANT]
> **0.11.0 默认开启自动保温。** 对符合条件的 1 小时缓存，每个会话在一段空闲期内最多成功续期 5 次。每次续期都由 Claude Code 向当前模型重发上次主请求的上下文，可能消耗订阅额度或产生费用。多个会话的用量会叠加。
>
> 只想查看统计时，安装后先运行 `/nest-egg 保温 自动 关`。本机记录默认选「仅实时」，该设置只控制统计读取文件的范围。
>
> **Automatic keep-warm is on by default.** It resends context to the model and can use quota or incur charges. Run `/nest-egg warm auto off` for statistics only.

## 安装

从 0.11.0 起，插件源和插件都叫 `nest-egg`。如果已经安装过 0.10.x，请先按[旧版迁移说明](nest-egg/README.zh-CN.md#从旧版迁移)移除旧安装，避免两个版本同时保温。

将仓库克隆或解压到打算长期保留的目录。进入含有本说明和 [插件源清单](.claude-plugin/marketplace.json) 的根目录，用 Claude Code 命令行执行以下两条命令。第一条末尾的斜杠需要保留。

```sh
claude plugin marketplace add ./
claude plugin install nest-egg@nest-egg
```

在 Claude 桌面应用的 Code 标签页新建本机会话，输入 `/nest-egg` 查看详情。插件由社区维护，使用前请确认自己的套餐和组织允许自动请求。

## 常用操作

| 想做什么 | 命令 |
| --- | --- |
| 查看详情和费用估算 | `/nest-egg` |
| 选择统计范围、调整提醒和界面 | `/nest-egg 设置` |
| 查看保温状态和预计下次时间 | `/nest-egg 保温 自动` |
| 停止自动保温和定时测试，清除所有会话的开启例外 | `/nest-egg 保温 自动 关` |
| 重新开启或每段空闲只续一次 | `/nest-egg 保温 自动 开` 或 `/nest-egg 保温 自动 1` |
| 查看全部命令 | `/nest-egg 帮助` |

同一插件源内升级时会保留已保存的关闭选择。更换插件源后请重新核对保温状态。关闭无法撤销已经产生的用量。手动保温和自动测都能独立发起请求。

## 数据范围

- **仅实时** 使用引擎读数，不扫描本机对话文件。统计本身不调用模型。
- **当前会话** 在本机读取当前会话、子代理和后台调用记录，显示回复统计和请求明细。消息首行可能出现在面板中。
- **全部项目** 还会读取其他项目记录，以估算占比并绘制 7 天或 30 天用量图。
- `/nest-egg 清理统计 确认` 切回仅实时并清除历史图和占比缓存。原始会话记录保持不变。

查看[存储内容与保温行为](nest-egg/README.zh-CN.md)了解更多。

## 开发与验证

在根目录运行隔离测试。

```sh
python3 -I -B tools/verify.py
```

脚本默认寻找 macOS 上已有的 Claude Code 引擎，也可以在命令后追加本地 CLI 的可执行文件路径。每个引擎在临时主目录和配置目录中校验插件源、插件和安装示例，运行[测试](nest-egg/tests)，再从临时副本试装并核对安装标识与版本。脚本不会修改日常使用的插件配置或启动桌面应用。

测试使用模拟时钟、会话、文件、额度和模型响应。验证范围不包括线上缓存命中、实际计费、桌面布局或账号风控。
