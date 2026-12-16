import {
  AlertDialog,
  Button,
  CascadeMenu,
  type CascadeMenuItem,
  ContextMenu,
  Dialog,
  DropdownMenu,
  Icon,
  Input,
  Popover,
  SearchInput,
} from "@koto/design";
import { useMemo, useState } from "react";
import styles from "./design-system.module.css";

const MOCK_SESSIONS = [
  { id: "s1", title: "Koto 桌面交互预览", meta: "个人电脑 · Claude" },
  { id: "s2", title: "重构变更审阅页签", meta: "公司电脑 · Codex" },
  { id: "s3", title: "排查快捷键冲突", meta: "云主机 · Claude" },
  { id: "s4", title: "助理：本周发布计划", meta: "助理主对话" },
] as const;

export function OverlaysSection({
  onToast,
}: {
  onToast: (toast: {
    message: string;
    detail?: string | undefined;
    onUndo?: (() => void) | undefined;
  }) => void;
}) {
  const [overlayStatus, setOverlayStatus] = useState("可用鼠标或方向键 + Esc 测试所有浮层与菜单。");
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState("Claude Sonnet");
  const [selectedDepth, setSelectedDepth] = useState("中");

  // Search modal state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // High-risk confirmation state
  const [alertOpen, setAlertOpen] = useState(false);
  const [backgroundClicks, setBackgroundClicks] = useState(0);

  // Nested Dialog -> Popover -> DropdownMenu Esc stack state
  const [stackDialogOpen, setStackDialogOpen] = useState(false);
  const [stackPopoverOpen, setStackPopoverOpen] = useState(false);
  const [stackMenuOpen, setStackMenuOpen] = useState(false);

  const cascadeItems: readonly CascadeMenuItem[] = useMemo(
    () => [
      {
        id: "model",
        label: "选择模型",
        icon: "sparkles",
        detail: selectedModel,
        children: [
          {
            id: "claude-sonnet",
            label: "Claude Sonnet",
            mark: { kind: "radio", checked: selectedModel === "Claude Sonnet" },
            onSelect: () => {
              setSelectedModel("Claude Sonnet");
              setOverlayStatus("级联菜单已选择：Claude Sonnet");
            },
          },
          {
            id: "claude-opus",
            label: "Claude Opus",
            mark: { kind: "radio", checked: selectedModel === "Claude Opus" },
            onSelect: () => {
              setSelectedModel("Claude Opus");
              setOverlayStatus("级联菜单已选择：Claude Opus");
            },
          },
          {
            id: "codex",
            label: "Codex",
            mark: { kind: "radio", checked: selectedModel === "Codex" },
            onSelect: () => {
              setSelectedModel("Codex");
              setOverlayStatus("级联菜单已选择：Codex");
            },
          },
        ],
      },
      {
        id: "depth",
        label: "思考深度",
        icon: "sliders",
        detail: selectedDepth,
        children: [
          {
            id: "low",
            label: "低",
            mark: { kind: "radio", checked: selectedDepth === "低" },
            onSelect: () => {
              setSelectedDepth("低");
              setOverlayStatus("级联菜单已切换思考深度：低");
            },
          },
          {
            id: "medium",
            label: "中",
            mark: { kind: "radio", checked: selectedDepth === "中" },
            onSelect: () => {
              setSelectedDepth("中");
              setOverlayStatus("级联菜单已切换思考深度：中");
            },
          },
          {
            id: "high",
            label: "高",
            mark: { kind: "radio", checked: selectedDepth === "高" },
            onSelect: () => {
              setSelectedDepth("高");
              setOverlayStatus("级联菜单已切换思考深度：高");
            },
          },
        ],
      },
      {
        id: "reset",
        label: "恢复默认组合",
        icon: "rotate-ccw",
        onSelect: () => {
          setSelectedModel("Claude Sonnet");
          setSelectedDepth("中");
          setOverlayStatus("已恢复默认模型与思考深度");
        },
      },
    ],
    [selectedModel, selectedDepth],
  );

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return MOCK_SESSIONS;
    return MOCK_SESSIONS.filter(
      (item) => item.title.toLowerCase().includes(q) || item.meta.toLowerCase().includes(q),
    );
  }, [searchQuery]);

  return (
    <section id="overlays" className={styles.section} aria-labelledby="overlays-heading">
      <div className={styles.sectionHeader}>
        <div>
          <h2 id="overlays-heading" className={styles.sectionTitle}>
            三、菜单、浮层、边缘避让与逐层 Esc 栈
          </h2>
          <p className={styles.sectionDesc}>
            统一自绘下拉与右键菜单，支持多级子菜单、方向键导航、边缘避让、悬停跨菜单保留触发区、普通浮层外点穿透与模态背景阻断。
          </p>
        </div>
        <span className={styles.badge}>菜单轻移 150ms · 弹窗轻缩放 150ms</span>
      </div>

      <p className={styles.statusReadout} role="status" data-testid="overlay-status">
        {overlayStatus}
      </p>

      <div className={styles.gridWide}>
        {/* Dropdown & Submenu + CascadeMenu */}
        <div className={styles.card}>
          <h3 className={styles.cardTitle}>多级下拉菜单与级联选择器</h3>
          <p className={styles.cardMeta}>
            按 Enter / ArrowDown 打开菜单，ArrowRight 进入子菜单，逐层按 Esc 关闭并返回触发按钮。
          </p>

          <div className={styles.row}>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button variant="secondary" data-testid="submenu-dropdown-trigger">
                  <span>会话操作菜单</span>
                  <Icon name="chevron-down" size="xs" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="start">
                <DropdownMenu.Item onSelect={() => setOverlayStatus("已选择：重命名会话")}>
                  重命名会话
                </DropdownMenu.Item>
                <DropdownMenu.Sub>
                  <DropdownMenu.SubTrigger>导出内容</DropdownMenu.SubTrigger>
                  <DropdownMenu.SubContent>
                    <DropdownMenu.Item
                      onSelect={() => setOverlayStatus("已选择子菜单：导出 Markdown")}
                    >
                      导出 Markdown
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => setOverlayStatus("已选择子菜单：导出纯文本")}
                    >
                      导出纯文本
                    </DropdownMenu.Item>
                  </DropdownMenu.SubContent>
                </DropdownMenu.Sub>
                <DropdownMenu.Sub>
                  <DropdownMenu.SubTrigger>交接会话</DropdownMenu.SubTrigger>
                  <DropdownMenu.SubContent>
                    <DropdownMenu.Item
                      onSelect={() => setOverlayStatus("已选择子菜单：交接至公司电脑")}
                    >
                      公司电脑
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => setOverlayStatus("已选择子菜单：交接至云主机")}
                    >
                      云主机
                    </DropdownMenu.Item>
                  </DropdownMenu.SubContent>
                </DropdownMenu.Sub>
                <DropdownMenu.Separator />
                <DropdownMenu.Item disabled>已归档（禁用）</DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>

            <CascadeMenu
              label="模型与思考深度级联菜单"
              trigger={
                <>
                  <Icon name="sparkles" size="sm" />
                  <span>
                    {selectedModel} · {selectedDepth}
                  </span>
                  <Icon name="chevron-down" size="xs" />
                </>
              }
              items={cascadeItems}
            />
          </div>

          {/* Hover-only action strip proving data-menu-open retention across gap */}
          <div className={styles.hoverMessageCard} data-testid="hover-bridge-card">
            <div className={styles.rowBetween}>
              <span className={styles.fieldLabel}>悬停跨菜单保留触发区演示（data-menu-open）</span>
              <div
                className={styles.hoverActionStrip}
                data-menu-open={actionMenuOpen ? "true" : undefined}
                data-testid="hover-action-strip"
              >
                <Button
                  size="sm"
                  variant="ghost"
                  shape="square"
                  aria-label="快速复制消息"
                  onClick={() => setOverlayStatus("已点击悬停条：复制消息")}
                >
                  <Icon name="copy" size="sm" />
                </Button>
                <DropdownMenu.Root open={actionMenuOpen} onOpenChange={setActionMenuOpen}>
                  <DropdownMenu.Trigger asChild>
                    <Button
                      size="sm"
                      variant="ghost"
                      shape="square"
                      aria-label="消息更多菜单"
                      data-menu-open={actionMenuOpen ? "true" : undefined}
                      data-testid="hover-bridge-trigger"
                    >
                      <Icon name="more-horizontal" size="sm" />
                    </Button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    <DropdownMenu.Item
                      onSelect={() => setOverlayStatus("悬停跨菜单操作：复制原文")}
                    >
                      复制原文
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => setOverlayStatus("悬停跨菜单操作：引用到输入框")}
                    >
                      引用到输入框
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              </div>
            </div>
            <p className={styles.cardMeta}>
              鼠标悬停到卡片显示操作条，打开「消息更多菜单」后即使移出卡片跨入菜单，操作条依然保持可见。
            </p>
          </div>
        </div>

        {/* Context Menu + Edge Collision Avoidance */}
        <div className={styles.card}>
          <h3 className={styles.cardTitle}>右键子菜单与视口边缘避让</h3>
          <p className={styles.cardMeta}>
            在虚线区点击鼠标右键可展开自绘右键菜单及子菜单；右侧贴边按钮检验边缘避让不出视口。
          </p>

          <ContextMenu.Root>
            <ContextMenu.Trigger asChild>
              <div className={styles.contextZone} data-testid="context-menu-zone">
                在此区域右键点击，打开自绘右键菜单（含子菜单）
              </div>
            </ContextMenu.Trigger>
            <ContextMenu.Content>
              <ContextMenu.Item onSelect={() => setOverlayStatus("右键菜单：打开文件预览")}>
                打开文件预览
              </ContextMenu.Item>
              <ContextMenu.Sub>
                <ContextMenu.SubTrigger>复制到剪贴板</ContextMenu.SubTrigger>
                <ContextMenu.SubContent>
                  <ContextMenu.Item onSelect={() => setOverlayStatus("右键子菜单：复制相对路径")}>
                    复制相对路径
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    onSelect={() => setOverlayStatus("右键子菜单：复制 Markdown 引用")}
                  >
                    复制 Markdown 引用
                  </ContextMenu.Item>
                </ContextMenu.SubContent>
              </ContextMenu.Sub>
              <ContextMenu.Separator />
              <ContextMenu.Item onSelect={() => setOverlayStatus("右键菜单：关闭页签")}>
                关闭页签
              </ContextMenu.Item>
            </ContextMenu.Content>
          </ContextMenu.Root>

          <div className={styles.edgeBar}>
            <span className={styles.cardMeta}>贴近右边缘触发器，子菜单自动避让视口：</span>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button size="sm" variant="secondary" data-testid="edge-menu-trigger">
                  边缘避让菜单
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                <DropdownMenu.Item onSelect={() => setOverlayStatus("边缘菜单：查看详情")}>
                  查看详情
                </DropdownMenu.Item>
                <DropdownMenu.Sub>
                  <DropdownMenu.SubTrigger>向右展开自动折返</DropdownMenu.SubTrigger>
                  <DropdownMenu.SubContent>
                    <DropdownMenu.Item onSelect={() => setOverlayStatus("边缘子菜单：自动左折")}>
                      子菜单保持在视口内
                    </DropdownMenu.Item>
                    <DropdownMenu.Item onSelect={() => setOverlayStatus("边缘子菜单：留白 8px")}>
                      碰撞留白 8px
                    </DropdownMenu.Item>
                  </DropdownMenu.SubContent>
                </DropdownMenu.Sub>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          </div>
        </div>
      </div>

      {/* Popover, Centered Search Dialog, AlertDialog, and Multi-layer Esc Stack */}
      <div className={styles.card}>
        <div className={styles.rowBetween}>
          <h3 className={styles.cardTitle}>锚定浮层、居中搜索、模态阻断与多层 Esc 栈</h3>
          <span className={styles.mono} data-testid="bg-click-counter">
            背景按钮点击次数：{backgroundClicks}
          </span>
        </div>

        <div className={styles.row}>
          {/* Anchored Non-Modal Popover */}
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button variant="secondary" data-testid="popover-info-trigger">
                <Icon name="info" size="sm" />
                <span>会话信息浮层</span>
              </Button>
            </Popover.Trigger>
            <Popover.Content align="start">
              <div className={styles.stack} style={{ width: 240 }}>
                <strong>当前会话信息</strong>
                <span className={styles.cardMeta}>项目：Koto · 设备：个人 MacBook</span>
                <span className={styles.cardMeta}>分支：feat/koto-design-131</span>
                <span className={styles.cardMeta}>普通浮层支持外点关闭并穿透点击背景控件。</span>
              </div>
            </Popover.Content>
          </Popover.Root>

          {/* Centered Search Dialog */}
          <Dialog.Root open={searchOpen} onOpenChange={setSearchOpen}>
            <Dialog.Trigger asChild>
              <Button variant="secondary" data-testid="search-dialog-trigger">
                <Icon name="search" size="sm" />
                <span>居中搜索弹窗</span>
              </Button>
            </Dialog.Trigger>
            <Dialog.Content aria-label="搜索会话">
              <Dialog.Title>搜索历史会话</Dialog.Title>
              <Dialog.Description>输入关键词快速定位项目或助理会话。</Dialog.Description>
              <SearchInput
                aria-label="弹窗搜索输入"
                value={searchQuery}
                onValueChange={setSearchQuery}
                placeholder="搜索会话标题或设备…"
                autoFocus
              />
              <ul className={`${styles.searchList} koto-scroll-area`}>
                {filteredSessions.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={styles.searchResultBtn}
                      onClick={() => {
                        setOverlayStatus(`已通过居中搜索打开：「${item.title}」`);
                        setSearchOpen(false);
                      }}
                    >
                      <span>{item.title}</span>
                      <span className={styles.cardMeta}>{item.meta}</span>
                    </button>
                  </li>
                ))}
                {filteredSessions.length === 0 && (
                  <li className={styles.cardMeta}>没有匹配的会话</li>
                )}
              </ul>
              <div className={styles.row} style={{ marginTop: 12, justifyContent: "flex-end" }}>
                <Dialog.Close asChild>
                  <Button variant="secondary">关闭</Button>
                </Dialog.Close>
              </div>
            </Dialog.Content>
          </Dialog.Root>

          {/* High-Risk Confirmation AlertDialog (blocks outside click & background) */}
          <AlertDialog.Root open={alertOpen} onOpenChange={setAlertOpen}>
            <AlertDialog.Trigger asChild>
              <Button variant="danger" data-testid="alert-dialog-trigger">
                高风险确认弹窗
              </Button>
            </AlertDialog.Trigger>
            <AlertDialog.Content>
              <AlertDialog.Title>确认丢弃未提交更改？</AlertDialog.Title>
              <AlertDialog.Description>
                此操作会清空工作区中的模拟改动且不可撤销。模态弹窗开启时将阻断背景交互与外点关闭。
              </AlertDialog.Description>
              <div className={styles.row} style={{ justifyContent: "flex-end" }}>
                <AlertDialog.Cancel asChild>
                  <Button variant="secondary">取消</Button>
                </AlertDialog.Cancel>
                <AlertDialog.Action asChild>
                  <Button
                    variant="danger"
                    onClick={() => {
                      setOverlayStatus("已确认高风险操作：丢弃更改");
                      onToast({ message: "已执行模拟高风险操作" });
                    }}
                  >
                    确认丢弃
                  </Button>
                </AlertDialog.Action>
              </div>
            </AlertDialog.Content>
          </AlertDialog.Root>

          {/* Multi-layer Esc Stack: Dialog -> Popover -> DropdownMenu */}
          <Dialog.Root
            open={stackDialogOpen}
            onOpenChange={(next) => {
              setStackDialogOpen(next);
              if (!next) {
                setStackPopoverOpen(false);
                setStackMenuOpen(false);
              }
            }}
          >
            <Dialog.Trigger asChild>
              <Button variant="primary" data-testid="nested-stack-trigger">
                多层 Esc 栈测试
              </Button>
            </Dialog.Trigger>
            <Dialog.Content dismissOnOutside={false}>
              <Dialog.Title>第一层：居中设置弹窗</Dialog.Title>
              <Dialog.Description>
                依次打开内层浮层与下拉菜单，然后连续按 3 次 Esc，验证每次仅关闭最顶层并归还焦点。
              </Dialog.Description>
              <div className={styles.row}>
                <Popover.Root open={stackPopoverOpen} onOpenChange={setStackPopoverOpen}>
                  <Popover.Trigger asChild>
                    <Button variant="secondary" data-testid="stack-popover-trigger">
                      第二层：打开浮层
                    </Button>
                  </Popover.Trigger>
                  <Popover.Content align="start">
                    <div className={styles.stack} style={{ width: 220 }}>
                      <strong>第二层浮层</strong>
                      <DropdownMenu.Root open={stackMenuOpen} onOpenChange={setStackMenuOpen}>
                        <DropdownMenu.Trigger asChild>
                          <Button size="sm" variant="secondary" data-testid="stack-menu-trigger">
                            第三层：打开菜单
                          </Button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="start">
                          <DropdownMenu.Item
                            onSelect={() => setOverlayStatus("第三层菜单已执行：应用模板")}
                          >
                            应用默认模板
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            onSelect={() => setOverlayStatus("第三层菜单已执行：复制配置")}
                          >
                            复制配置
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Root>
                    </div>
                  </Popover.Content>
                </Popover.Root>
                <Dialog.Close asChild>
                  <Button variant="ghost">完成</Button>
                </Dialog.Close>
              </div>
            </Dialog.Content>
          </Dialog.Root>

          {/* Background target for testing outside-click pass-through vs modal blocking */}
          <Button
            variant="ghost"
            data-testid="bg-target-btn"
            onClick={() => {
              setBackgroundClicks((n) => n + 1);
              setOverlayStatus("背景按钮已收到点击（非模态浮层外点穿透成功）");
            }}
          >
            背景验证按钮
          </Button>
          <div style={{ width: 160 }}>
            <Input aria-label="背景验证输入" placeholder="外点穿透测试…" />
          </div>
        </div>
      </div>
    </section>
  );
}
