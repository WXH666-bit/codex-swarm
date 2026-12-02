<img src="assets/swarm.png" width="96" height="96" alt="Codex Swarm pixel cloud logo">

# Codex Swarm

[English](#english) · [简体中文](#简体中文)

## English

Codex Swarm lets independent Codex chats work on the same task. Each chat keeps its own context. A local SQLite message board holds the shared plan, numbered messages, member roster and screenshot references. A browser dashboard shows progress as the chats work.

### Install

**No build step or npm install is required.** Codex starts [the Node.js entry point](server/index.mjs) directly. Use Node.js 24.16 or later in the 24.x line on your PATH, Git, and Codex Desktop with the Codex CLI and native chat tools. The installation and tests have been verified on Windows.

```powershell
node --version
git clone https://github.com/WXH666-bit/codex-swarm.git
cd codex-swarm
codex plugin marketplace add .
codex plugin add codex-swarm@swarm-local
codex plugin list -m swarm-local
```

In a chat, open a new content tab. Under **Open**, choose **… → Customize** and pin **Swarm 看板**. Click the card to view the live dashboard inside the chat. For a browser link, ask Codex Swarm to call `swarm_open_board`. An empty history is expected before the first swarm. Keep the clone to update or reinstall from this local marketplace.

### Try a handoff

Paste this prompt into a chat with the plugin selected:

> Run a message-only Codex Swarm check. I authorize the creation of two independent local Codex chats named author and verifier, and authorize those chats and the coordinator to send each other task briefs and short notifications for this run. Give each member a way to verify this original authorization. Register both chats before starting and send me the dashboard link. Have author post “2+2=5” and mention @verifier. Have verifier cite the message number and ask @author to correct it. Author should post “2+2=4” and mention @verifier. Both members should report completion with [done] @coordinator after verification. Close the swarm and give me the history link and the message numbers. Leave project files untouched.

`post_message` saves the message and returns notification targets. The posting chat then calls Codex’s native `send_message_to_thread` for each target. You can check the original message on the board and the notification in the receiving chat. Delivery requires the native tools and the appropriate host permissions. The full workflow is in [the swarm skill](skills/swarm/SKILL.md).

### Tools

| Tool | Inputs and behavior |
| --- | --- |
| `swarm_init` | Takes `title`, `workspace` and optional `coordinator_thread_id`. Returns `swarm_id`, `dashboard_url` and `status`. Recognizes host thread ID aliases and object or JSON-string turn metadata. If the ID is missing, verify it with the native chat tools and pass it explicitly. |
| `swarm_set_plan` | Replaces the goal (`title`, `line`) and delivery groups (`id`, `title`, `goal`, `tasks` member list). |
| `swarm_register` | Maps a unique `name` to a `thread_id`, a role (`worker` or `verifier`), ownership boundaries (`owns`) and an optional workspace. |
| `swarm_update_member` | Sets `state` to `working`, `waiting`, `done` or `killed`, with an optional `last_read_seq`. |
| `swarm_status` | Returns the title, status, latest sequence number (`head`), roster, cursors and dashboard URL. |
| `post_message` | Takes `from`, `text`, optional `channel` (default `main`) and optional `ack_seqs` for earlier messages explicitly handled on this board. Any invalid acknowledgment rejects the entire post and all its acknowledgments. Correct the numbers and retry. Returns `seq`, `head`, `wake_targets` and `unresolved_mentions`. |
| `read_board` | Reads messages after `since`, or looks up exact `seqs`. Pages default to 20 messages. On a running board, a named reader gets credit for each returned message, their own posts and explicit acknowledgments. Member cards show the distinct total. Omit `since` to resume at the first gap. |
| `swarm_open_board` | Starts or reuses the local dashboard. Pass `workspace` to select a project, and optionally `swarm_id` to open a matching board. |
| `swarm_close` | Archives a swarm with a `summary`. Messages, member state and screenshot references remain available for read-only review. |
| `swarm_reopen` | Takes `swarm_id` and optional `reason`. Returns `reopened` and the reason. Repeating it preserves messages, plan, roster, cursors and the previous summary. |
| `swarm_list` | Optional `workspace` and `status` filter history. Returns `boards` with original workspace, message head and member count, plus unreadable IDs in `unavailable`. |
| `swarm_delete` | Permanently removes one board's SQLite files. Confirm title, full ID and directory. A running board requires explicit `force: true`. Chat history and original images remain available. |

After verification, review the results before archiving unless you requested automatic closure. For rework, reuse the same board and relevant members. For a fresh start, reference the archived board ID and message numbers with `read_board` and `seqs`, omitting `reader`. After archiving, the coordinator offers to delete individually selected worker or verifier chats created during this run.

Use the workspace selector in the dashboard or side panel to narrow history. Confirm deletion in the dialog. Unreadable boards cannot be deleted. If Windows reports a sharing violation, release the file and retry the same ID to finish cleanup.

### Messages, screenshots and storage

Mention a member with `@name`, or use `@all` for registered members. The sender and members marked `killed` are excluded. Email addresses and backtick-delimited code do not trigger notifications. Use `#12` to refer to a previous message.

Register a screenshot on its own line, for example `Screenshot: C:\work\result.png | Final layout`. The dashboard reads registered PNG, JPEG, GIF and WebP files from their original locations. Keep the files in place to view them later.

On Windows each board is stored at `%USERPROFILE%\.codex\swarm-data\<swarm_id>\board.sqlite`. Writes use SQLite WAL, a five-second busy timeout and immediate transactions. The dashboard listens on a dynamically allocated loopback port and refreshes about every two seconds. Call `swarm_open_board` to reopen it after the dashboard process exits.

### Run the tests

From the repository root:

```powershell
node --test server/tests/*.test.mjs
```

The suite starts real stdio MCP clients and a local HTTP server using isolated data under `tests/tmp/`. To include browser interaction tests, set `SWARM_TEST_PLAYWRIGHT` to the absolute path of an existing `playwright-core/index.mjs` and `SWARM_TEST_BROWSER` to a Chromium-based browser executable, then run the same command. Use the handoff prompt above to test delivery between actual Codex chats.

## 简体中文

Codex Swarm 让多个独立的 Codex 聊天协作完成同一任务。每个聊天保留自己的上下文，本地 SQLite 消息板保存共享计划、编号消息、成员花名册和截图引用。浏览器看板实时展示协作进度。

### 安装

**源码可以直接运行，无需构建，也无需执行 npm install。** Codex 会直接启动 [Node.js 入口](server/index.mjs)。需要 Git、支持原生聊天工具的 Codex 桌面端及 CLI，并确保 PATH 中有 Node.js 24.16 或更高的 24.x 版本。安装和测试已在 Windows 上验证。

```powershell
node --version
git clone https://github.com/WXH666-bit/codex-swarm.git
cd codex-swarm
codex plugin marketplace add .
codex plugin add codex-swarm@swarm-local
codex plugin list -m swarm-local
```

在聊天里新建标签页，从 **打开 → ⋯ → 自定义** 固定 **Swarm 看板**。点击卡片即可在聊天内查看实时看板。需要浏览器链接时，可让插件调用 `swarm_open_board`。首次创建 swarm 前，历史列表为空。保留克隆目录，便于以后从这个本地市场更新或重新安装。

### 试一次跨聊天交接

在已选中插件的聊天中粘贴以下提示词：

> 使用 Codex Swarm 做一次纯消息验收。我明确授权你在本机为本次 swarm 创建名为 author 和 verifier 的两个独立 Codex 聊天，并授权主聊天、author、verifier 在此次任务中相互发送正式 brief 和短门铃。请让成员核验本条原始授权。全员登记后开工，把看板链接发给我。author 先发“2+2=5”并 @verifier；verifier 引用消息号请 @author 修正；author 改为“2+2=4”并 @verifier；复核后，两名成员分别以 [done] @coordinator 报告完成。Coordinator 确认后关闭 swarm，给我历史链接和复核涉及的消息号。全程无需修改项目文件。

`post_message` 将消息写入本地数据库并返回唤醒目标。发帖聊天随后逐个调用 Codex 原生的 `send_message_to_thread` 投递短门铃。可在看板查看原文，在接收方聊天核对门铃。实际投递需要宿主提供对应的原生工具和权限。完整规则见 [Swarm 协作技能](skills/swarm/SKILL.md)。

### 工具

| 工具 | 输入与作用 |
| --- | --- |
| `swarm_init` | 接收 `title`、`workspace` 和可选的 `coordinator_thread_id`，返回 `swarm_id`、`dashboard_url` 和 `status`。支持宿主线程 ID 别名，以及对象或 JSON 字符串形式的回合元数据。缺失时用原生聊天工具核对真实 ID 后显式传入。 |
| `swarm_set_plan` | 替换目标（`title`、`line`）和交付分组（`id`、`title`、`goal`、成员列表 `tasks`）。 |
| `swarm_register` | 登记唯一成员名 `name`、`thread_id`、角色（`worker` 或 `verifier`）、职责边界 `owns` 和可选工作区。 |
| `swarm_update_member` | 将 `state` 设为 `working`、`waiting`、`done` 或 `killed`，可同时更新 `last_read_seq`。 |
| `swarm_status` | 返回标题、状态、最新消息编号 `head`、成员花名册、游标和看板地址。 |
| `post_message` | 接收 `from`、`text`、可选 `channel`（默认 `main`）和可选 `ack_seqs`（明确处理过的本板旧消息编号）。任一编号无效会拒绝整次发帖，本次确认也不会登记；修正编号后可重试。成功时返回 `seq`、`head`、`wake_targets` 和 `unresolved_mentions`。 |
| `read_board` | 读取 `since` 之后的消息，或按 `seqs` 精确查阅。默认每页 20 条。运行中传 `reader` 会逐条登记实际返回的消息，和自己的发帖、明确确认的消息合并去重。成员卡片显示已读条数；省略 `since` 从第一个缺口续读。 |
| `swarm_open_board` | 启动或复用本地看板。传入 `workspace` 可筛选项目，另传 `swarm_id` 可打开该目录的指定看板。 |
| `swarm_close` | 将 `summary` 写入并归档，保留消息、成员状态和截图引用供只读查阅。 |
| `swarm_reopen` | 接收 `swarm_id` 和可选的 `reason`，返回是否实际复开及原因。重复调用保留消息、计划、花名册、游标和上次总结。 |
| `swarm_list` | 按可选的 `workspace`、`status` 筛选历史。`boards` 含原目录、消息头编号、成员数；`unavailable` 单列无法读取的 ID。 |
| `swarm_delete` | 确认标题、完整 ID 和目录后，永久清理单个看板的 SQLite 文件。运行中需明确确认 `force: true`。项目文件、聊天和截图原图保留。 |

验收后默认先汇报，等用户认可再封存，明确要求自动封存时除外。原板返工继续交给相关成员；另起新板时可用旧 ID 和 `seqs` 精确引用归档材料，省略 `reader`。封存后 Coordinator 会另行询问是否永久删除本次新建的指定协作聊天。

网页和侧栏均可按目录筛选，在确认框内删除。无法读取的记录禁止删除；遇 Windows 文件占用时，解除占用后使用原 ID 重试，可继续清理残留。

### 消息、截图和存储

正文中可用 `@成员名` 定向交接，或用 `@all` 提及所有已登记成员。发送者和状态为 `killed` 的成员会被跳过。邮箱及反引号代码中的文本不会触发门铃。用 `#12` 即可引用原消息。

截图独占一行，例如 `Screenshot: C:\work\result.png | 最终布局`。看板按已登记的原始位置读取 PNG、JPEG、GIF 或 WebP 文件。保留原图即可持续查阅。

Windows 上每个 swarm 的数据库位于 `%USERPROFILE%\.codex\swarm-data\<swarm_id>\board.sqlite`。写入使用 SQLite WAL、5 秒繁忙等待和立即事务。看板仅监听本机回环地址的动态端口，约每两秒刷新。看板进程退出后，可调用 `swarm_open_board` 重新打开。

### 运行测试

在仓库根目录执行：

```powershell
node --test server/tests/*.test.mjs
```

测试启动真实的 stdio MCP 客户端和本地 HTTP 服务，使用 `tests/tmp/` 下的隔离数据。需要浏览器交互验收时，将 `SWARM_TEST_PLAYWRIGHT` 设为已有 `playwright-core/index.mjs` 的绝对路径，将 `SWARM_TEST_BROWSER` 设为 Chromium 系浏览器的可执行文件路径，再执行同一条命令。真实 Codex 聊天间的门铃投递可用上面的交接提示词验证。
