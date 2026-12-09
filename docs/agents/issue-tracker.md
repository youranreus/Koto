# Issue 追踪器：GitHub

本仓库的 Issue 与 Spec 均托管在 GitHub Issues 中，所有操作统一使用 `gh` CLI。

## 操作约定

- **创建 Issue**：`gh issue create --title "..." --body "..."`。多行正文请使用 heredoc。
- **读取 Issue**：`gh issue view <number> --json number,title,body,labels,comments`。
- **列出 Issue**：`gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，按需配合 `--label` 与 `--state` 过滤。
- **关联为父 Issue 的子 Issue**：使用 `gh issue create --parent <parent> ...`，或事后执行 `gh issue edit <parent> --add-sub-issue <child>`（需 `gh` 2.94+）。旧版 `gh` 可调用 `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`（数据库 ID，获取方式见下方「阻塞关系」）。若未启用 sub-issues，则在子 Issue 正文顶部写 `Part of #<parent>`。
- **阻塞关系（Blocking）**：使用 GitHub 原生 Issue 依赖关系。添加依赖：`gh issue create --blocked-by <n>,<n> ...` 或 `gh issue edit <child> --add-blocked-by <blocker>`（需 `gh` 2.94+）。旧版 `gh` 可调用 `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`，其中 `<blocker-db-id>` 为阻塞方的数字**数据库 ID**（通过 `gh api repos/<owner>/<repo>/issues/<n> --jq .id` 获取，*不是* `#number` 或 `node_id`）。若依赖功能不可用，则退回在子 Issue 顶部写 `Blocked by: #<n>, #<n>`。当所有阻塞项均关闭时，任务解除阻塞。
- **统计未关闭的阻塞项**：`gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`（仅统计 open 状态；为 0 表示可开始）。`gh issue view <n> --json blockedBy` 会包含已关闭项，需过滤：`--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`。
- **评论 Issue**：`gh issue comment <number> --body "..."`。
- **增删标签**：`gh issue edit <number> --add-label "..."` / `--remove-label "..."`。
- **关闭 Issue**：先用 `gh issue comment <number> --body "..."` 发布说明，再执行 `gh issue close <number>`（对已关闭的 Issue 使用 `gh issue close --comment` 会静默丢弃评论且仍返回 0）。

仓库地址通过 `git remote -v` 自动推断；在克隆目录内运行 `gh` 时会自动识别。

仅在用户自己的仓库中创建 Issue。除非用户本人拥有 `mattpocock/skills`，否则绝不向该仓库提交 Issue。在 fork 仓库中，`gh` 可能默认指向上游父仓库，因此在每次会话首次执行 `gh issue create` 前，请先运行 `gh repo view --json nameWithOwner` 确认目标仓库，如非用户本人的仓库需先向用户确认。

## 将 PR 作为分诊入口（Pull requests as a triage surface）

**PRs as a request surface: no.** _（若希望本仓库将外部 PR 视作需求提案纳入 `/triage` 队列，可改为 `yes`。）_

当设置为 `yes` 时，PR 与 Issue 共用相同的标签与状态，使用对应的 `gh pr` 命令操作：

- **读取 PR**：先 `gh pr view <number>`，再 `gh pr view <number> --comments`（非 TTY 环境下 `--comments` 仅输出评论而不含正文），并用 `gh pr diff <number>` 查看 diff。
- **列出待分诊的外部 PR**：`gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`。
- **评论 / 打标 / 关闭**：`gh pr comment`、`gh pr edit --add-label`/`--remove-label`、`gh pr close`。

GitHub 的 Issue 与 PR 共用编号空间，裸编号 `#42` 可能是两者之一：可先尝试 `gh pr view 42`，失败再退回 `gh issue view 42`。

## 当技能要求「发布到 Issue 追踪器」时

创建一个 GitHub Issue。

## 当技能要求「拉取相关 Ticket」时

按上文**读取 Issue**的方式读取。

## Wayfinding 操作约定

供 `/wayfinder` 使用。**Map** 是一个单独的 Issue，各任务 ticket 作为其**子 Issue**。

- **Map**：带有 `wayfinder:map` 标签的单个 Issue，正文维护 Notes / Decisions-so-far / Fog：`gh issue create --label wayfinder:map`。
- **子 Ticket**：作为 GitHub sub-issue 挂载到 Map 下（见上文「关联为父 Issue 的子 Issue」）。若未启用 sub-issues，则在 Map 正文的任务列表中加入该子 Issue，并在子 Issue 顶部写 `Part of #<map>`。标签格式为 `wayfinder:<type>`（`research`/`prototype`/`grilling`/`task`）。认领后指派给负责开发者。
- **阻塞关系**：见上文「阻塞关系（Blocking）」。
- **前沿任务查询（Frontier query）**：按 Map 顺序列出未指派且无未关闭阻塞项的 open 子 Issue，取第一个：`gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`。若未启用 sub-issues，则从 Map 正文任务列表读取，并排除已指派或 `Blocked by` 中仍有未关闭项的条目。
- **认领（Claim）**：`gh issue edit <n> --add-assignee @me`，作为会话的第一次写操作。
- **解决（Resolve）**：`gh issue comment <n> --body "<answer>"`，然后 `gh issue close <n>`，最后在 Map 的 Decisions-so-far 中追加上下文指针（摘要 + 链接）。
