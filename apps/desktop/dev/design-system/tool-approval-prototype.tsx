import { Button, FileIcon, Icon, SegmentedControl } from "@koto/design";
import { useState } from "react";
import dsStyles from "./design-system.module.css";
import styles from "./tool-approval-prototype.module.css";
import type { ToastCallback } from "./types.ts";

/**
 * Grok Build (Cursor 3.35.4) `Jr` / `Kr` shell command tokenizer.
 * Highlights commands, flags, strings, variables, and shell operators.
 */
const SHELL_TOKEN_RE =
  /"(?:[^"\\]|\\.)*"|'[^']*'|\$\{[^}]+\}|\$\w+|&&|\|\||>>|[|;><]|--?\w[\w-]*|\s+|\S+/g;

function stripShellWrapper(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(
    /^(?:\/(?:usr\/)?bin\/)?(?:zsh|bash|sh)\s+(?:-[a-z]*c[a-z]*)\s+(['"])([\s\S]*)\1$/,
  );
  return match?.[2] ? match[2].trim() : trimmed;
}

function HighlightedShellCommand({ command }: { command: string }) {
  const clean = stripShellWrapper(command);
  const rawTokens = clean.match(SHELL_TOKEN_RE) ?? [clean];
  let expectCommand = true;
  let offset = 0;
  const spans = rawTokens.map((tok) => {
    const start = offset;
    offset += tok.length;
    let cls: string | undefined;
    if (/^\s+$/.test(tok)) {
      cls = undefined;
    } else if (/^(?:&&|\|\||>>|[|;><])$/.test(tok)) {
      expectCommand = true;
      cls = styles.tokOp;
    } else if (expectCommand) {
      expectCommand = false;
      cls = styles.tokCommand;
    } else if (/^['"]/.test(tok)) {
      cls = styles.tokString;
    } else if (/^\$/.test(tok)) {
      cls = styles.tokVar;
    } else if (/^--?\w/.test(tok)) {
      cls = styles.tokFlag;
    } else {
      cls = styles.tokArg;
    }
    return { key: `${start}:${tok}`, tok, cls };
  });

  return (
    <div className={styles.shellCommandLine}>
      <span className={styles.shellPrompt} aria-hidden="true">
        $
      </span>
      <code className={styles.shellCode}>
        {spans.map((item) => (
          <span key={item.key} className={item.cls}>
            {item.tok}
          </span>
        ))}
      </code>
    </div>
  );
}

const SAMPLE_LONG_OUTPUT = [
  "Progress: resolved 142, reused 138, downloaded 4, added 4",
  "Packages: +4",
  "++++",
  "dependencies:",
  "+ @hono/node-server 1.14.1",
  "+ hono 4.7.6",
  "",
  "Done in 2.4s using pnpm v10.4.1",
  "✓ typecheck passed (0 errors, 14 files)",
  "✓ 28 tests passed in 640ms",
].join("\n");

const SAMPLE_MCP_ARGS = JSON.stringify(
  {
    owner: "youranreus",
    repo: "Koto",
    issue_number: 138,
    labels: ["M2", "desktop"],
    state: "open",
  },
  null,
  2,
);

const SAMPLE_MCP_OUTPUT = JSON.stringify(
  {
    id: 2948102,
    number: 138,
    title: "[Koto Desktop · M2/9] 首次真实编码",
    state: "open",
    updated_at: "2026-12-17T15:02:10Z",
  },
  null,
  2,
);

type ApprovalDecisionState = Record<string, string | null>;

export function ToolApprovalPrototypeSection({ onToast }: { onToast: ToastCallback }) {
  const [decisions, setDecisions] = useState<ApprovalDecisionState>({});
  const [autorunMode, setAutorunMode] = useState<"allowlist" | "ask" | "always">("allowlist");
  const [modeMenuOpen, setModeMenuOpen] = useState(false);

  // AskQuestion interactive state
  const [selectedOption, setSelectedOption] = useState<string>("pnpm");
  const [customAnswer, setCustomAnswer] = useState("");
  const [questionState, setQuestionState] = useState<"pending" | "answered" | "skipped">("pending");

  // Shell tool call states
  const [runningOpen, setRunningOpen] = useState(true);
  const [doneOpen, setDoneOpen] = useState(false);
  const [failedOpen, setFailedOpen] = useState(false);
  const [cardPreviewExpanded, setCardPreviewExpanded] = useState(false);

  // MCP completed tool call state
  const [mcpOpen, setMcpOpen] = useState(false);
  const [mcpShowArgs, setMcpShowArgs] = useState(true);

  // Turn lifecycle / spacing / collapse demo
  const [turnPhase, setTurnPhase] = useState<"generating" | "settled" | "historical">("generating");
  const [workGroupOpen, setWorkGroupOpen] = useState(true);
  const [activityGroupOpen, setActivityGroupOpen] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [peekPinnedOpen, setPeekPinnedOpen] = useState(false);

  const decide = (key: string, label: string) => {
    setDecisions((prev) => ({ ...prev, [key]: label }));
    onToast({ message: `审批操作：${label}` });
  };

  const resetDecision = (key: string) => {
    setDecisions((prev) => ({ ...prev, [key]: null }));
  };

  const resetAll = () => {
    setDecisions({});
    setQuestionState("pending");
    setModeMenuOpen(false);
    onToast({ message: "已重置所有审批卡片到等待审批状态" });
  };

  const modeLabels = {
    allowlist: "使用允许列表",
    ask: "每次询问",
    always: "自动运行",
  } as const;

  const isWorkGroupExpanded =
    turnPhase === "generating" ? true : turnPhase === "settled" ? workGroupOpen : false;

  return (
    <section
      id="tool-approval-prototype"
      className={dsStyles.section}
      aria-labelledby="tool-approval-prototype-heading"
    >
      <div className={dsStyles.sectionHeader}>
        <div>
          <h2 id="tool-approval-prototype-heading" className={dsStyles.sectionTitle}>
            五、工具调用与审批卡片原型（Grok Build 对照）
          </h2>
          <p className={dsStyles.sectionDesc}>
            1:1 对照 Grok Build（Cursor 3.35.4）提取的 5
            类审批卡片、命令行工具调用状态与执行结果，以及生成态收起/展开和紧密行距规则。
          </p>
        </div>
        <div className={styles.toolbarRow}>
          <Button size="sm" variant="secondary" onClick={resetAll}>
            重置全部审批态
          </Button>
        </div>
      </div>

      <div className={styles.prototypeStack}>
        {/* ===================== PART 1: 5 APPROVAL CARD TYPES ===================== */}
        <div className={dsStyles.card}>
          <div className={dsStyles.cardHeader}>
            <h3 className={dsStyles.cardTitle}>1. 全部 5 类审批卡片（统一 TranscriptCard 体系）</h3>
            <span className={dsStyles.badge}>
              8px 圆角 · 1px 主边框 · 无黄色横幅 · 底部无缝操作行
            </span>
          </div>

          <div className={styles.prototypeGrid}>
            {/* 1A: Shell Command Approval Card (Matches User Screenshot 2) */}
            <div className={styles.demoBlock}>
              <div className={styles.demoBlockHeader}>
                <h4 className={styles.demoBlockTitle}>① 命令行审批（ShellToolCall · isPending）</h4>
                <span className={styles.demoBlockMeta}>自动剥离 /bin/zsh -lc</span>
              </div>
              <p className={styles.demoBlockNote}>
                单层卡片：顶栏终端图标 + 意图 + 弱化命令词 + 1px
                分割线；主体仅展示语法高亮命令；底栏无缝操作。
              </p>

              {decisions.shell1 ? (
                <div className={styles.decisionBanner}>
                  <span>已执行：{decisions.shell1}</span>
                  <button
                    type="button"
                    className={styles.btnSkip}
                    onClick={() => resetDecision("shell1")}
                  >
                    恢复卡片
                  </button>
                </div>
              ) : (
                <div className={`${styles.transcriptCard} ${styles.transcriptCardPending}`}>
                  <div className={`${styles.cardHeader} ${styles.cardHeaderDivider}`}>
                    <span className={styles.shellIconSwap} aria-hidden="true">
                      <Icon name="terminal" size="sm" />
                    </span>
                    <div className={styles.cardHeaderTitleRow}>
                      <span className={styles.cardHeaderDesc}>列出工作区根目录内容</span>
                      <span className={styles.cardHeaderKeyword}>ls</span>
                    </div>
                  </div>
                  <div className={styles.cardContent}>
                    <HighlightedShellCommand command="/bin/zsh -lc 'ls -la'" />
                  </div>
                  <div className={styles.approvalFooter}>
                    <div className={styles.approvalFooterLeft}>
                      <button
                        type="button"
                        className={styles.modeTrigger}
                        onClick={() => setModeMenuOpen((v) => !v)}
                        aria-expanded={modeMenuOpen}
                      >
                        <span>{modeLabels[autorunMode]}</span>
                        <Icon name="chevron-down" size="xs" />
                      </button>
                      {modeMenuOpen && (
                        <div className={styles.modeMenu} role="menu">
                          {(["allowlist", "ask", "always"] as const).map((mode) => (
                            <button
                              key={mode}
                              type="button"
                              role="menuitemradio"
                              aria-checked={autorunMode === mode}
                              className={`${styles.modeMenuItem} ${
                                autorunMode === mode ? styles.modeMenuItemActive : ""
                              }`}
                              onClick={() => {
                                setAutorunMode(mode);
                                setModeMenuOpen(false);
                              }}
                            >
                              <span>{modeLabels[mode]}</span>
                              {autorunMode === mode && <Icon name="check" size="xs" />}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className={styles.approvalFooterRight}>
                      <button
                        type="button"
                        className={styles.btnSkip}
                        onClick={() => decide("shell1", "跳过 ls -la")}
                      >
                        跳过
                      </button>
                      <button
                        type="button"
                        className={styles.btnSecondary}
                        onClick={() => decide("shell1", "始终运行 ls")}
                      >
                        <span>始终运行</span>
                        <span className={styles.btnKbd}>⇧⏎</span>
                      </button>
                      <button
                        type="button"
                        className={styles.btnPrimary}
                        onClick={() => decide("shell1", "运行 ls -la")}
                      >
                        <span>运行</span>
                        <span className={styles.btnKbd}>⏎</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 1B: Shell Approval With Complex Command + Reason + Queued Count */}
            <div className={styles.demoBlock}>
              <div className={styles.demoBlockHeader}>
                <h4 className={styles.demoBlockTitle}>①b 复杂命令审批（含原因说明与排队提示）</h4>
                <span className={styles.demoBlockMeta}>对照图 1 改造后效果</span>
              </div>
              <p className={styles.demoBlockNote}>
                对比旧版：去掉黄色顶栏、去掉双层嵌套命令框、去掉原始 /bin/zsh -lc 与冗余绝对路径
                cwd。
              </p>

              {decisions.shell2 ? (
                <div className={styles.decisionBanner}>
                  <span>已执行：{decisions.shell2}</span>
                  <button
                    type="button"
                    className={styles.btnSkip}
                    onClick={() => resetDecision("shell2")}
                  >
                    恢复卡片
                  </button>
                </div>
              ) : (
                <div className={`${styles.transcriptCard} ${styles.transcriptCardPending}`}>
                  <div className={`${styles.cardHeader} ${styles.cardHeaderDivider}`}>
                    <span className={styles.shellIconSwap} aria-hidden="true">
                      <Icon name="terminal" size="sm" />
                    </span>
                    <div className={styles.cardHeaderTitleRow}>
                      <span className={styles.cardHeaderDesc}>安装 Hono 与 Node.js 适配器</span>
                      <span className={styles.cardHeaderKeyword}>pnpm</span>
                    </div>
                    <div className={styles.cardHeaderTrailing}>
                      <span className={styles.queuedHint}>还有 1 项</span>
                    </div>
                  </div>
                  <div className={styles.cardContent}>
                    <HighlightedShellCommand command="/bin/zsh -lc 'pnpm add hono @hono/node-server --fetch-retries=0'" />
                    <p className={styles.approvalReasonInline}>
                      需要访问包仓库并下载 Hono 与 Node.js 适配器依赖
                    </p>
                  </div>
                  <div className={styles.approvalFooter}>
                    <div className={styles.approvalFooterLeft}>
                      <span className={styles.queuedHint}>使用允许列表</span>
                    </div>
                    <div className={styles.approvalFooterRight}>
                      <button
                        type="button"
                        className={styles.btnSkip}
                        onClick={() => decide("shell2", "拒绝 pnpm add")}
                      >
                        跳过
                      </button>
                      <button
                        type="button"
                        className={styles.btnSecondary}
                        onClick={() => decide("shell2", "本会话允许 pnpm")}
                      >
                        <span>始终运行 pnpm</span>
                        <span className={styles.btnKbd}>⇧⏎</span>
                      </button>
                      <button
                        type="button"
                        className={styles.btnPrimary}
                        onClick={() => decide("shell2", "运行 pnpm add")}
                      >
                        <span>运行</span>
                        <span className={styles.btnKbd}>⏎</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 1C: MCP Tool Approval Card (VL ApprovalGate + Cn JSON args) */}
            <div className={styles.demoBlock}>
              <div className={styles.demoBlockHeader}>
                <h4 className={styles.demoBlockTitle}>② MCP 工具审批（VL Gate + JSON 参数块）</h4>
                <span className={styles.demoBlockMeta}>仅审批中展示参数 JSON</span>
              </div>
              <p className={styles.demoBlockNote}>
                无独立顶栏分割线：内容区首行展示工具名与服务名，紧跟可滚动 JSON
                参数块，底部无缝操作按钮。
              </p>

              {decisions.mcp ? (
                <div className={styles.decisionBanner}>
                  <span>已执行：{decisions.mcp}</span>
                  <button
                    type="button"
                    className={styles.btnSkip}
                    onClick={() => resetDecision("mcp")}
                  >
                    恢复卡片
                  </button>
                </div>
              ) : (
                <div className={`${styles.transcriptCard} ${styles.transcriptCardPending}`}>
                  <div className={styles.cardContent}>
                    <div className={styles.toolSummaryLine}>
                      <Icon name="server-rack" size="sm" />
                      <span>调用</span>
                      <span className={styles.toolStrong}>update_issue</span>
                      <span className={styles.toolMuted}>· github</span>
                    </div>
                    <pre className={styles.mcpArgsPre}>{SAMPLE_MCP_ARGS}</pre>
                  </div>
                  <div className={`${styles.approvalFooter} ${styles.approvalFooterEnd}`}>
                    <button
                      type="button"
                      className={styles.btnSkip}
                      onClick={() => decide("mcp", "跳过 MCP update_issue")}
                    >
                      跳过
                    </button>
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => decide("mcp", "始终允许 github/update_issue")}
                    >
                      始终允许
                    </button>
                    <button
                      type="button"
                      className={styles.btnPrimary}
                      onClick={() => decide("mcp", "运行 MCP update_issue")}
                    >
                      <span>运行</span>
                      <span className={styles.btnKbd}>⏎</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 1D: File Edit / Delete Approval Card (VL Gate + Dn + optional compact diff) */}
            <div className={styles.demoBlock}>
              <div className={styles.demoBlockHeader}>
                <h4 className={styles.demoBlockTitle}>③ 文件编辑 / 删除审批（VL Gate）</h4>
                <span className={styles.demoBlockMeta}>支持附带紧凑 Diff 预览</span>
              </div>
              <p className={styles.demoBlockNote}>
                单层卡片内直接展示文件图标、动作、路径与增删行统计，若 Codex 已下发 diff
                则附紧凑预览。
              </p>

              {decisions.edit ? (
                <div className={styles.decisionBanner}>
                  <span>已执行：{decisions.edit}</span>
                  <button
                    type="button"
                    className={styles.btnSkip}
                    onClick={() => resetDecision("edit")}
                  >
                    恢复卡片
                  </button>
                </div>
              ) : (
                <div className={`${styles.transcriptCard} ${styles.transcriptCardPending}`}>
                  <div className={styles.cardContent}>
                    <div className={styles.toolSummaryLine}>
                      <FileIcon path="apps/desktop/dev/desktop/approval-card.tsx" />
                      <span>编辑</span>
                      <span className={styles.toolStrong}>approval-card.tsx</span>
                      <span className={styles.diffStats}>
                        <span className={styles.statAdd}>+3</span>
                        <span className={styles.statDel}>-2</span>
                      </span>
                    </div>
                    <div className={styles.miniDiff}>
                      <div className={`${styles.miniDiffLine} ${styles.miniDiffDel}`}>
                        <span className={styles.miniDiffSign}>-</span>
                        <span>{'<div className="approvalCardHeader">等待审批</div>'}</span>
                      </div>
                      <div className={`${styles.miniDiffLine} ${styles.miniDiffAdd}`}>
                        <span className={styles.miniDiffSign}>+</span>
                        <span>{'<TranscriptCardHeader icon="terminal" title={desc} />'}</span>
                      </div>
                    </div>
                  </div>
                  <div className={`${styles.approvalFooter} ${styles.approvalFooterEnd}`}>
                    <button
                      type="button"
                      className={styles.btnSkip}
                      onClick={() => decide("edit", "跳过文件修改")}
                    >
                      跳过
                    </button>
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => decide("edit", "本会话允许修改工作区文件")}
                    >
                      本会话允许
                    </button>
                    <button
                      type="button"
                      className={styles.btnPrimary}
                      onClick={() => decide("edit", "允许修改 approval-card.tsx")}
                    >
                      <span>允许</span>
                      <span className={styles.btnKbd}>⏎</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 1E: Read / Subject Approval Card (VL Gate with approval.subject) */}
            <div className={styles.demoBlock}>
              <div className={styles.demoBlockHeader}>
                <h4 className={styles.demoBlockTitle}>④ 读取 / 外部目录 / 通用 Subject 审批</h4>
                <span className={styles.demoBlockMeta}>VL subject 变体</span>
              </div>
              <p className={styles.demoBlockNote}>
                工作区外文件读取、联网搜索或插件权限请求：上方弱化来源，主标题一句话说明意图，底栏无缝按钮。
              </p>

              {decisions.subject ? (
                <div className={styles.decisionBanner}>
                  <span>已执行：{decisions.subject}</span>
                  <button
                    type="button"
                    className={styles.btnSkip}
                    onClick={() => resetDecision("subject")}
                  >
                    恢复卡片
                  </button>
                </div>
              ) : (
                <div className={`${styles.transcriptCard} ${styles.transcriptCardPending}`}>
                  <div className={`${styles.cardHeader} ${styles.cardHeaderFlat}`}>
                    <span className={styles.cardHeaderSource}>工作区外读取</span>
                  </div>
                  <div className={`${styles.cardContent} ${styles.cardContentSubject}`}>
                    <p className={styles.subjectTitle}>读取 ~/.config/koto/profiles.json</p>
                  </div>
                  <div className={`${styles.approvalFooter} ${styles.approvalFooterEnd}`}>
                    <button
                      type="button"
                      className={styles.btnSkip}
                      onClick={() => decide("subject", "跳过外部文件读取")}
                    >
                      跳过
                    </button>
                    <button
                      type="button"
                      className={styles.btnPrimary}
                      onClick={() => decide("subject", "允许读取 ~/.config/koto/profiles.json")}
                    >
                      <span>允许</span>
                      <span className={styles.btnKbd}>⏎</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 1F: AskQuestion / Elicitation Interactive + Settled Card */}
            <div className={styles.demoBlock}>
              <div className={styles.demoBlockHeader}>
                <h4 className={styles.demoBlockTitle}>
                  ⑤ 交互提问卡片（AskQuestion / Elicitation）
                </h4>
                <span className={styles.demoBlockMeta}>可体验提交 / 跳过落定态</span>
              </div>
              <p className={styles.demoBlockNote}>
                轻量无框选项行 + 可选自由输入；提交后自动落定为紧凑 Q→A
                摘要卡片，跳过则折叠为弱化单行。
              </p>

              {questionState === "pending" && (
                <div className={`${styles.transcriptCard} ${styles.transcriptCardPending}`}>
                  <div className={styles.cardContent}>
                    <p className={styles.questionPrompt}>审批按钮文案更偏好哪套风格？</p>
                    <fieldset
                      className={styles.questionOptions}
                      aria-label="文案选择"
                      style={{ border: 0, margin: 0, padding: 0 }}
                    >
                      {[
                        {
                          id: "pnpm",
                          label: "对齐 Cursor 简洁动词（跳过 / 始终运行 / 运行）",
                          desc: "动作更短、贴合终端操作直觉",
                        },
                        {
                          id: "koto",
                          label: "沿用 Koto 规范文案（拒绝 / 本会话允许 / 允许本次）",
                          desc: "保持与现有 ui-copy.md 术语一致",
                        },
                      ].map((opt) => {
                        const active = selectedOption === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            aria-pressed={active}
                            className={`${styles.questionOptionRow} ${
                              active ? styles.questionOptionRowSelected : ""
                            }`}
                            onClick={() => setSelectedOption(opt.id)}
                          >
                            <span
                              className={`${styles.questionRadioDot} ${
                                active ? styles.questionRadioDotSelected : ""
                              }`}
                            >
                              {active && <span className={styles.questionRadioInner} />}
                            </span>
                            <span className={styles.questionOptionCopy}>
                              <span className={styles.questionOptionLabel}>{opt.label}</span>
                              <span className={styles.questionOptionDesc}>{opt.desc}</span>
                            </span>
                          </button>
                        );
                      })}
                    </fieldset>
                    <input
                      type="text"
                      className={styles.questionFreeform}
                      placeholder="或者输入其他偏好…"
                      value={customAnswer}
                      onChange={(e) => setCustomAnswer(e.target.value)}
                    />
                  </div>
                  <div className={`${styles.approvalFooter} ${styles.approvalFooterEnd}`}>
                    <button
                      type="button"
                      className={styles.btnSkip}
                      onClick={() => setQuestionState("skipped")}
                    >
                      跳过
                    </button>
                    <button
                      type="button"
                      className={styles.btnPrimary}
                      onClick={() => setQuestionState("answered")}
                    >
                      <span>提交</span>
                      <span className={styles.btnKbd}>⏎</span>
                    </button>
                  </div>
                </div>
              )}

              {questionState === "answered" && (
                <div className={styles.transcriptCard}>
                  <div className={styles.cardContent}>
                    <div className={styles.settledQaRow}>
                      <span className={styles.settledQaQ}>审批按钮文案更偏好哪套风格？</span>
                      <span className={styles.settledQaA}>
                        {customAnswer.trim() ||
                          (selectedOption === "pnpm"
                            ? "对齐 Cursor 简洁动词（跳过 / 始终运行 / 运行）"
                            : "沿用 Koto 规范文案（拒绝 / 本会话允许 / 允许本次）")}
                      </span>
                    </div>
                  </div>
                  <div className={`${styles.approvalFooter} ${styles.approvalFooterEnd}`}>
                    <button
                      type="button"
                      className={styles.btnSkip}
                      onClick={() => setQuestionState("pending")}
                    >
                      重新提问
                    </button>
                  </div>
                </div>
              )}

              {questionState === "skipped" && (
                <div className={styles.decisionBanner}>
                  <span className={styles.inlineToolDimmed}>已跳过 1 个问题</span>
                  <button
                    type="button"
                    className={styles.btnSkip}
                    onClick={() => setQuestionState("pending")}
                  >
                    恢复卡片
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ===================== PART 2: SHELL & MCP TOOL CALL STATES ===================== */}
        <div className={dsStyles.card}>
          <div className={dsStyles.cardHeader}>
            <h3 className={dsStyles.cardTitle}>
              2. 命令行与 MCP 工具调用样式及执行结果（点击体验展开/收起）
            </h3>
            <span className={dsStyles.badge}>
              紧凑折叠体 accordionBody · 5 行底部预览 + 顶部渐变遮罩
            </span>
          </div>

          <div className={styles.prototypeGrid}>
            {/* 2A: Compact Shell States (Default in Grok Build transcript) */}
            <div className={styles.demoBlock}>
              <div className={styles.demoBlockHeader}>
                <h4 className={styles.demoBlockTitle}>紧凑模式（compact: true，对话默认态）</h4>
                <span className={styles.demoBlockMeta}>cardChrome = false</span>
              </div>
              <p className={styles.demoBlockNote}>
                非审批态默认单行折叠；展开后仅一个干净滚动容器：无顶栏、无 cwd
                条，右上角悬停浮现复制与圆形停止按钮。
              </p>

              <div className={styles.transcriptColumn}>
                {/* Running shell */}
                <div className={styles.inlineToolRow}>
                  <button
                    type="button"
                    className={styles.inlineToolTrigger}
                    onClick={() => setRunningOpen((v) => !v)}
                    aria-expanded={runningOpen}
                  >
                    <span className={styles.shimmer}>正在运行</span>
                    <span className={styles.toolMuted}>pnpm test --run</span>
                    <span
                      className={`${styles.inlineChevron} ${runningOpen ? styles.inlineChevronOpen : ""}`}
                    >
                      <Icon name="chevron-right" size="xs" />
                    </span>
                  </button>
                  {runningOpen && (
                    <div className={styles.accordionBody}>
                      <div
                        className={`${styles.accordionFloatingActions} ${styles.accordionFloatingVisible}`}
                      >
                        <button
                          type="button"
                          className={styles.floatingIconBtn}
                          onClick={() => onToast({ message: "已复制命令" })}
                          title="复制命令"
                        >
                          <Icon name="copy" size="xs" />
                        </button>
                        <button
                          type="button"
                          className={styles.glassStopBtn}
                          onClick={() => onToast({ message: "已请求停止命令" })}
                          title="停止运行"
                        >
                          <Icon name="stop" size="xs" />
                        </button>
                      </div>
                      <div className={styles.accordionScroll}>
                        <HighlightedShellCommand command="pnpm --filter @koto/desktop test --run" />
                        <pre className={styles.shellOutputPre}>
                          {`RUN  v3.2.4 /Users/lin/Koto/apps/desktop\n ✓ dev/desktop/tool-activity.test.ts (11 tests) 18ms\n ❯ dev/design/conversation-engine.test.ts ...`}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>

                {/* Completed shell */}
                <div className={styles.inlineToolRow}>
                  <button
                    type="button"
                    className={styles.inlineToolTrigger}
                    onClick={() => setDoneOpen((v) => !v)}
                    aria-expanded={doneOpen}
                  >
                    <span>已运行</span>
                    <span className={styles.toolMuted}>安装依赖并验证类型</span>
                    <span
                      className={`${styles.inlineChevron} ${doneOpen ? styles.inlineChevronOpen : ""}`}
                    >
                      <Icon name="chevron-right" size="xs" />
                    </span>
                  </button>
                  {doneOpen && (
                    <div className={styles.accordionBody}>
                      <div className={styles.accordionFloatingActions}>
                        <button
                          type="button"
                          className={styles.floatingIconBtn}
                          onClick={() => onToast({ message: "已复制命令与输出" })}
                        >
                          <Icon name="copy" size="xs" />
                        </button>
                      </div>
                      <div className={styles.accordionScroll}>
                        <HighlightedShellCommand command="pnpm install && pnpm typecheck" />
                        <pre className={styles.shellOutputPre}>{SAMPLE_LONG_OUTPUT}</pre>
                      </div>
                    </div>
                  )}
                </div>

                {/* Failed shell (stays collapsed by default, user clicks to inspect stderr) */}
                <div className={styles.inlineToolRow}>
                  <button
                    type="button"
                    className={styles.inlineToolTrigger}
                    onClick={() => setFailedOpen((v) => !v)}
                    aria-expanded={failedOpen}
                  >
                    <span>已运行</span>
                    <span className={styles.toolMuted}>检查样式规范</span>
                    <span className={styles.exitTag}>退出码 1</span>
                    <span
                      className={`${styles.inlineChevron} ${failedOpen ? styles.inlineChevronOpen : ""}`}
                    >
                      <Icon name="chevron-right" size="xs" />
                    </span>
                  </button>
                  {failedOpen && (
                    <div className={styles.accordionBody}>
                      <div className={styles.accordionScroll}>
                        <HighlightedShellCommand command="pnpm lint" />
                        <pre className={styles.shellOutputPre}>
                          {`apps/desktop/dev/desktop/approval-card.tsx:78 lint/a11y/noStaticElementInteractions\nFound 1 error.`}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>

                {/* Simple ls inline-only (Grok Build yn(cmd): no card, no accordion) */}
                <div className={styles.inlineToolRow}>
                  <button type="button" className={styles.inlineToolTrigger} disabled>
                    <span>已运行</span>
                    <span className={styles.toolMuted}>ls -la</span>
                  </button>
                </div>

                {/* Skipped shell (Grok Build isDismissed: dimmed single line) */}
                <div className={styles.inlineToolRow}>
                  <button
                    type="button"
                    className={`${styles.inlineToolTrigger} ${styles.inlineToolDimmed}`}
                    disabled
                  >
                    <span>已跳过</span>
                    <span className={styles.toolMuted}>rm -rf dist</span>
                  </button>
                </div>

                {/* MCP completed tool call (Grok Build ko / Sn) */}
                <div className={styles.inlineToolRow}>
                  <button
                    type="button"
                    className={styles.inlineToolTrigger}
                    onClick={() => setMcpOpen((v) => !v)}
                    aria-expanded={mcpOpen}
                  >
                    <span>已调用</span>
                    <span className={styles.toolStrong}>get_issue</span>
                    <span className={styles.toolMuted}>· github</span>
                    <span
                      className={`${styles.inlineChevron} ${mcpOpen ? styles.inlineChevronOpen : ""}`}
                    >
                      <Icon name="chevron-right" size="xs" />
                    </span>
                  </button>
                  {mcpOpen && (
                    <div className={styles.accordionBody}>
                      <div
                        className={`${styles.accordionFloatingActions} ${styles.accordionFloatingVisible}`}
                      >
                        <button
                          type="button"
                          className={styles.floatingIconBtn}
                          onClick={() => setMcpShowArgs((v) => !v)}
                        >
                          {mcpShowArgs ? "仅结果" : "含参数"}
                        </button>
                        <button
                          type="button"
                          className={styles.floatingIconBtn}
                          onClick={() => onToast({ message: "已复制 MCP 输出" })}
                        >
                          <Icon name="copy" size="xs" />
                        </button>
                      </div>
                      <div className={styles.accordionScroll}>
                        <pre className={styles.shellOutputPre}>
                          {mcpShowArgs
                            ? `${SAMPLE_MCP_ARGS}\n\n${SAMPLE_MCP_OUTPUT}`
                            : SAMPLE_MCP_OUTPUT}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 2B: Detailed / CardChrome Shell with 5-line Bottom-Aligned Preview + Fade Mask */}
            <div className={styles.demoBlock}>
              <div className={styles.demoBlockHeader}>
                <h4 className={styles.demoBlockTitle}>卡片态（cardChrome: true，5 行底部预览）</h4>
                <span className={styles.demoBlockMeta}>
                  {cardPreviewExpanded ? "完整输出" : "最后 5 行 + 顶部淡出"}
                </span>
              </div>
              <p className={styles.demoBlockNote}>
                悬停顶栏时 &gt;_ 切换为折叠箭头；折叠态展示底部对齐的最后 5 行输出（带 16px
                顶部淡出），点击输出区直接展开完整日志。
              </p>

              <div className={styles.transcriptCard}>
                <button
                  type="button"
                  className={`${styles.cardHeader} ${styles.cardHeaderDivider} ${styles.cardHeaderClickable}`}
                  onClick={() => setCardPreviewExpanded((v) => !v)}
                  aria-expanded={cardPreviewExpanded}
                >
                  <span className={styles.shellIconSwap} aria-hidden="true">
                    <span className={styles.shellIconDefault}>
                      <Icon name="terminal" size="sm" />
                    </span>
                    <span className={styles.shellIconHover}>
                      <Icon
                        name={cardPreviewExpanded ? "chevron-down" : "chevron-right"}
                        size="sm"
                      />
                    </span>
                  </span>
                  <div className={styles.cardHeaderTitleRow}>
                    <span className={styles.cardHeaderDesc}>安装依赖并执行类型与单测校验</span>
                    <span className={styles.cardHeaderKeyword}>pnpm</span>
                  </div>
                </button>

                <div className={styles.cardContent}>
                  <HighlightedShellCommand command="pnpm add hono @hono/node-server && pnpm typecheck && pnpm test" />
                </div>

                {cardPreviewExpanded ? (
                  <div className={styles.outputFullScroll}>
                    <pre className={styles.shellOutputPre}>{SAMPLE_LONG_OUTPUT}</pre>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className={styles.outputPreviewButton}
                      onClick={() => setCardPreviewExpanded(true)}
                      title="点击展开完整输出"
                    >
                      <pre className={styles.shellOutputPre}>{SAMPLE_LONG_OUTPUT}</pre>
                    </button>
                    <span className={styles.outputExpandHint}>点击预览区域展开全部 10 行输出</span>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* ===================== PART 3: TURN SPACING & COLLAPSE RULES ===================== */}
        <div className={dsStyles.card}>
          <div className={dsStyles.cardHeader}>
            <h3 className={dsStyles.cardTitle}>3. 生成态排版、紧密行距与收起/展开规则演示</h3>
            <SegmentedControl
              aria-label="切换轮次阶段"
              value={turnPhase}
              onValueChange={(next) => {
                if (next === "generating" || next === "settled" || next === "historical") {
                  setTurnPhase(next);
                  setPeekPinnedOpen(false);
                }
              }}
              options={[
                { value: "generating", label: "生成中" },
                { value: "settled", label: "最新已完成" },
                { value: "historical", label: "历史轮次" },
              ]}
            />
          </div>

          <div className={styles.prototypeGrid}>
            <div className={styles.turnStream}>
              {turnPhase !== "generating" && (
                <button
                  type="button"
                  className={styles.inlineToolTrigger}
                  onClick={() => setWorkGroupOpen((v) => !v)}
                  aria-expanded={isWorkGroupExpanded}
                >
                  <span>已工作 用时 14 秒</span>
                  <span
                    className={`${styles.inlineChevron} ${
                      isWorkGroupExpanded ? styles.inlineChevronOpen : ""
                    }`}
                  >
                    <Icon name="chevron-right" size="xs" />
                  </span>
                </button>
              )}

              {isWorkGroupExpanded && (
                <div className={styles.transcriptColumn}>
                  {/* Thinking step */}
                  <div className={styles.inlineToolRow}>
                    <button
                      type="button"
                      className={styles.inlineToolTrigger}
                      onClick={() => setThinkingOpen((v) => !v)}
                      aria-expanded={thinkingOpen}
                    >
                      <span className={turnPhase === "generating" ? styles.shimmer : undefined}>
                        {turnPhase === "generating" ? "对比审批卡片布局结构" : "已思考 用时 3 秒"}
                      </span>
                      <span
                        className={`${styles.inlineChevron} ${
                          thinkingOpen ? styles.inlineChevronOpen : ""
                        }`}
                      >
                        <Icon name="chevron-right" size="xs" />
                      </span>
                    </button>
                    {thinkingOpen && (
                      <p className={styles.thinkingText}>
                        检查 Grok Build 的 TranscriptCard.Root 与
                        ShellToolCall.ApprovalRow：外层统一 8px 圆角 + 1px
                        边框，移除双层命令框与黄色标题栏，底部操作直接无缝贴底。
                      </p>
                    )}
                  </div>

                  {/* ActivityGroup: Generating uses 144px stepPeek with 32px top fade; Settled collapses */}
                  {turnPhase === "generating" && !peekPinnedOpen ? (
                    <button
                      type="button"
                      className={styles.stepPeekBox}
                      style={{
                        border: 0,
                        background: "transparent",
                        width: "100%",
                        textAlign: "left",
                      }}
                      onClick={() => setPeekPinnedOpen(true)}
                      title="点击钉住并展开全部过程步骤"
                    >
                      <div className={styles.toolSummaryLine}>
                        <span>已读取</span>
                        <span className={styles.toolMuted}>approval-card.tsx</span>
                      </div>
                      <div className={styles.toolSummaryLine}>
                        <span>已搜索</span>
                        <span className={styles.toolMuted}>TranscriptCard.Footer</span>
                      </div>
                      <div className={styles.toolSummaryLine}>
                        <span>已读取</span>
                        <span className={styles.toolMuted}>message-views.tsx</span>
                      </div>
                      <div className={styles.toolSummaryLine}>
                        <span className={styles.shimmer}>正在运行</span>
                        <span className={styles.toolMuted}>
                          pnpm --filter @koto/desktop typecheck
                        </span>
                      </div>
                    </button>
                  ) : (
                    <div className={styles.inlineToolRow}>
                      <button
                        type="button"
                        className={styles.inlineToolTrigger}
                        onClick={() => setActivityGroupOpen((v) => !v)}
                        aria-expanded={activityGroupOpen || peekPinnedOpen}
                      >
                        <span>已探索</span>
                        <span className={styles.toolMuted}>2 个文件、1 次搜索、1 条命令</span>
                        <span
                          className={`${styles.inlineChevron} ${
                            activityGroupOpen || peekPinnedOpen ? styles.inlineChevronOpen : ""
                          }`}
                        >
                          <Icon name="chevron-right" size="xs" />
                        </span>
                      </button>
                      {(activityGroupOpen || peekPinnedOpen) && (
                        <div className={styles.transcriptColumn}>
                          <div className={styles.toolSummaryLine}>
                            <span>已读取</span>
                            <span className={styles.toolMuted}>approval-card.tsx</span>
                          </div>
                          <div className={styles.toolSummaryLine}>
                            <span>已搜索</span>
                            <span className={styles.toolMuted}>TranscriptCard.Footer</span>
                          </div>
                          <div className={styles.toolSummaryLine}>
                            <span>已运行</span>
                            <span className={styles.toolMuted}>pnpm typecheck</span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {turnPhase === "generating" && (
                    <div className={styles.toolSummaryLine}>
                      <span className={styles.shimmer}>正在规划下一步…</span>
                    </div>
                  )}
                </div>
              )}

              {turnPhase !== "generating" && (
                <p className={styles.proseReply}>
                  已完成 5 类审批卡片与命令行执行结果原型的核对。过程行之间保持 6px
                  紧密间距，不再产生空句或双层边距。
                </p>
              )}
            </div>

            {/* Rules Reference Table */}
            <div className={styles.demoBlock}>
              <div className={styles.demoBlockHeader}>
                <h4 className={styles.demoBlockTitle}>Grok Build 精确收起 / 展开与间距对照表</h4>
              </div>
              <table className={styles.ruleTable}>
                <thead>
                  <tr>
                    <th>组件 / 场景</th>
                    <th>默认展开规则</th>
                    <th>视觉与间距要点</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>
                      <strong>全部审批卡片</strong>
                    </td>
                    <td>始终展开显示（阻断当前决策）</td>
                    <td>单层 8px 卡片 + 1px 主边框，无黄色顶栏、无灰底分割脚栏、跳过纯文字</td>
                  </tr>
                  <tr>
                    <td>
                      <strong>命令行（紧凑态）</strong>
                    </td>
                    <td>
                      默认单行折叠，点击展开 <code>accordionBody</code>
                    </td>
                    <td>
                      展开区无顶栏无 cwd；<code>$</code> 命令语法高亮直连输出；悬停浮现复制/停止
                    </td>
                  </tr>
                  <tr>
                    <td>
                      <strong>命令行（卡片态）</strong>
                    </td>
                    <td>默认展示最后 5 行输出预览，点击展开完整日志</td>
                    <td>
                      <code>flex-direction: column-reverse</code> + 16px 顶部淡出遮罩
                    </td>
                  </tr>
                  <tr>
                    <td>
                      <strong>简单 ls / 已跳过</strong>
                    </td>
                    <td>纯单行，不可展开</td>
                    <td>不套卡片、不进折叠体；已跳过整行弱化</td>
                  </tr>
                  <tr>
                    <td>
                      <strong>过程步骤间距</strong>
                    </td>
                    <td>生成中 144px 预览窗口，完成后自动折叠</td>
                    <td>步骤间距统一 6px，空字符串助手中间段绝不渲染空行</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
