# Orca 聊天/会话 UI 规范（BATON 照做版）

> 只读 D:/workspace/orca HEAD；路径前缀 `src/` 省略。每条 = Orca 做法（文件:行）+ BATON 照做 + 不建议照搬。

## 1. 运行中追加消息（queued / steering）

- **意图**：`queue-if-active`（排队）或默认 `steer`（尝试注入），目标 agent 不同强制 queue（`shared/agent-session/requests/structured-agent-session-send-delivery.ts:11-21,24-39`）；UI 默认 queue（`shared/native-chat/input/composer/native-chat-follow-up-behavior.ts:1-18`）。
- **模型**：卡含 `messageId/position/body/state:'waiting'|'returned'/steers?/queuePaused?/pausedReason?/returnedReason?`，列表带 `queuePause:{reason:'stopped'|'failed'|'restarted'}`、`nextQueuedMessageId`（`shared/agent-session/requests/agent-session-queued-message-wire.ts:13-22,78-105`）。没有 cancelled：删除=withdraw，Stop 撤回并 pause（同文件 :107-129；`main/native-chat/agent-session-wire/delivery/structured-agent-session-queued-stop.ts:1-2`）。发送记录是 journal submission `pending|accepted|rejected|unknown` + `handedOverAt`（`shared/agent-session/journal/agent-session-journal-types.ts:391-456`）；BATON 映射为 queued/sending/delivered/failed/cancelled。
- **送达**：drain 串行一次一卡、前卡提交才领下一张（`main/native-chat/agent-session-wire/delivery/structured-agent-session-queued-messages.ts:46-47,105-190`）；journal 输入变化、idle、turn 结束均触发（`.../queued-wiring.ts:97-114,160-167`）。turn 未结束且可注入时作为 steer 加入（`.../structured-agent-session-queued-gate.ts:58-77`），Claude 先把顶层子代理/命令转后台再插话（`main/claude/structured/launch/claude-structured-message-options.ts:222-250,263-308`），submission 记 `steer`（`journal-types.ts:378-389`）；否则等 turn 结束后按 position 逐条发。
- **Stop**：暂停自动发送直到 Resume 或新 turn，单卡 Send-now 只放行该卡（`queued-message-wire.ts:13-14`；`.../structured-agent-session-queued-send-pick.ts:47-75`）。
- **UI**：卡片在输入区 tray，不进 transcript，被 host 取走才成消息（`renderer/src/components/native-chat/queue/NativeChatQueuedMessageList.tsx:23`；`.../pane/actions/NativeChatStructuredComposerTabStrips.tsx:41`）。Header 显示 Queued/Paused、折叠计数、Send all/Resume/Clear（`.../queue/NativeChatQueueHeader.tsx:40-120`）；卡支持 Send now/编辑/删除/重排，pending 200ms 后才转 spinner（`.../queue/NativeChatPendingIcon.tsx:4-28`）；失败/撤回文案见 `.../queue/NativeChatQueuedMessageCard.tsx:58-99`；steer 中的卡在 transcript 乐观显示（`.../queue/structured-agent-session-sending-queued-cards.ts:106-120`）。

**BATON 照做：** 输入框上方 tray；离队入 transcript 才算发送；五态模型；默认排队可切 steer，不支持则降级；Stop 暂停自动发送，提供 Resume/Send now/Edit/Delete/Retry，串行可拖拽。
**不照搬：** 多端编辑 lease、跨 agent 切换卡、agent mail/unattended 等旗标。

## 2. 时间线默认折叠与摘要

- 已结束 turn 默认只留“答案 + 状态耗时行”，隐藏中间文本、reasoning、工具、结果；运行中展开；user、计划、任务/子代理卡、错误解释不折（`shared/native-chat/transcript/folding/native-chat-turn-fold.ts:1-3,295-338`）。答案=最后一个 assistant 正文或系统失败，steer/提问/下次回复前各成一段（同文件 :218-292）。
- 状态行 `Working/Worked for/Failed after/Interrupted after`，结束时点击展开 turn，展开按 tab 记忆（`shared/native-chat/transcript/turns/native-chat-turn-status.ts:14-32,39-75`；`renderer/.../conversation/turns/NativeChatWorkingStatus.tsx:47-147`；`.../disclosure/use-native-chat-expanded-turns.ts:10-23`）。
- thinking 默认关闭，标题 Reasoning/Thought/Thought for X（`.../messages/reasoning/NativeChatReasoningRow.tsx:47-49,61-91`；`shared/.../row-content/native-chat-reasoning-row.ts:51-82`）；流式 root thinking 收进 live 状态行不重复（同文件 :12-44）。
- 连续工具/已结束思考合成 work run（≥2 成员且含调用，`shared/.../folding/native-chat-work-run.ts:15-34,63-97`）；头句按分类计数如 “Read 2 files and ran 1 command”，单条已结束 shell 显命令（`shared/native-chat/tools/native-chat-tool-run-sentence.ts:117-141`）；失败/中断另计（`.../runs/NativeChatToolRunCallCounts.tsx:4-55`）；run 与工具行默认关闭（`.../runs/NativeChatToolRun.tsx:95-98`；`NativeChatStructuredSession.tsx:313`；`.../lines/NativeChatToolLine.tsx:75-89`）。
- result 与 call 按 id 配对并入行（`shared/native-chat/tools/native-chat-tool-fold.ts:19-23,108-145`），孤儿另起行（`native-chat-folded-tool-results.ts:24-120`）；输出默认截断，按需向 host 拉全文（`.../lines/NativeChatToolOutput.tsx:20-51,104`）。
- 去重：流式预览已被正式 assistant 文本空白归一包含则隐藏预览（`shared/.../streaming/native-chat-streaming.ts:159-178`；`collapsed-text-match.ts:134-144`）；中间文本不删只折。
- diff：`NativeChatDiffCard` 头=动词+文件+`+/-`+复制，默认折，reveal/initialOpen 才开，无正文不渲染展开器（`.../tools/diffs/NativeChatDiffCard.tsx:35-110`）；turn 尾按文件 rollup，展开后逐 patch（`.../tools/diffs/NativeChatTurnDiffRollup.tsx:29-45,47-105`）。

**BATON 照做：** turn 结束折成“最终回复+耗时行”，点击展开；thinking/工具 run/输出默认关闭并按会话记忆；run 头用分类计数+失败数；输出截断+按需加载；流式预览做空白归一包含匹配；turn 尾按文件 diff rollup。
**不照搬：** bot/mail 折叠、隐藏行动画与高度估算。

## 3. 左栏「项目/工作区 → 会话」树

- 左栏两段：Projects/Workspaces 树（项目→worktree 卡）+ 独立 Threads 会话列表；Threads 扁平按 latestTimestamp 倒序，行内副标题“项目 · 工作区”（`renderer/.../sidebar/threads/sidebar-threads.ts:145-158`；`use-thread-order.ts:25-48`；`ThreadCard.tsx:72-97,151-198`）。
- 持久化：`collapsedGroups`、`lastActiveRepoId/lastActiveWorktreeId`、`groupBy`、`sortBy` 都在持久 UI 状态（`shared/orca-profiles/persisted-ui-state-types.ts:50-51,67-70,146`）；Threads 折叠 key `threads-section`，可拖拽、保存高度（`SidebarThreads.tsx:60,72-73,180`）；折叠祖先裁掉子行（`shared/sidebar-list/hosts/host-section-collapse.ts:46-117`）；Done/历史存 IndexedDB `orca-thread-history`，7 天无活动自动 Done（`thread-record.ts:21-68,152-165`）。
- 选中由 front tab 推导（`SidebarThreads.tsx:158-166`）；状态优先级 permission>failed>working>monitoring>unconfirmed>interrupted>done，对应问号/红点/灰点/绿点/旋转（`shared/worktree/row-display/worktree-status-rollup.ts:70-105`；`.../surface/StatusIndicator.tsx:41-131`）；未读加粗+时间戳（`ThreadCard.tsx:158-190`）。
- 新建：侧栏 header `+` 新建 workspace 与 Add project（`sidebar-header-actions.tsx:20-106`）；Threads header New thread + “New thread in…” 选目标（`SidebarThreads.tsx:306-312`；`ThreadDestinationPicker.tsx:49-76,101-165`）；启动带陈旧校验，折叠时自动展开（`start-thread.ts:36-140`；`SidebarThreads.tsx:181-212`）。
- 标题 `truncate`，hover 显示完整标题+位置+agent+状态（`ThreadCard.tsx:106-149,160-171`）；通用 `TruncatedSidebarLabel` 仅超宽才挂 tooltip（`renderer/src/components/ui/truncated-sidebar-label.tsx:6-22,44-116`）。>50 行虚拟化、选中行 reveal、Done 可折叠（`ThreadList.tsx:13-95`；`ui/virtualized-list.tsx:5-8`）。空态 “No workspaces found” + Clear Filters/New workspace（`worktree-list/listing/EmptyState.tsx:56-106`）；Threads 无专属空态。

**BATON 照做：** 持久化折叠组与最后选中；行显示标题、项目·工作区、agent、时间、状态点、未读加粗；状态单点按优先级；新建入口固定 header 并选目标，折叠自动展开；长标题仅截断时出 tooltip；>50 行虚拟化、Done/归档折叠、空态给新建 CTA。
**不照搬：** 多 host/多窗口/手动跨端排序；先固定两级结构。

## 4. 其他 5 个可照抄细节

1. **自动滚动**：跟随底部才自动滚，上滚即脱离，回到底部 4px 内重新跟随，程序滚动不算用户操作（`renderer/.../viewport/scroll/native-chat-autoscroll.ts:19-43,45-83`；`use-native-chat-transcript-scroll.ts:123-165`）；脱离时显示 Jump to latest（`.../scroll/NativeChatJumpToLatest.tsx:15-47`）。
2. **键盘/IME**：Enter 发、Shift+Enter 换行、Cmd/Ctrl+Enter 走另一种 queue/steer、Cmd/Ctrl+Shift+Enter steer 队首；IME composing 不提交；Esc 先取消引用再中断（`.../composer/editor/use-native-chat-composer-keydown.ts:88-93,146-190`）。
3. **审批/提问卡**：放输入区专属 slot，非普通时间线行；选项/自由文本/decline 带反馈/plan/URL 卡、submitting 锁与倒计时；普通工具审批收成安静行，计划/登录保持大卡（`.../prompts/NativeChatApprovalCard.tsx:34-130`；`.../prompts/NativeChatQuestionCard.tsx:43-89`）。
4. **复制**：Electron clipboard IPC，1.5s 内联打勾、无 toast，可选平台换行（`.../messages/actions/NativeChatCopyButton.tsx:8-70`）。
5. **失败/重试与 pending**：重试行显示 `Rate limited · retrying in 12s (1/3)`；失败发送保留为卡可 Send 重试；pending 按钮 200ms 后才转 spinner（`.../reasoning/NativeChatTurnActivityLine.tsx:44-150`；`.../queue/NativeChatQueuedMessageCard.tsx:58-99`；`.../queue/NativeChatPendingIcon.tsx:4-28`）。
