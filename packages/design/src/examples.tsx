import { useState } from "react";
import styles from "./examples.module.css";
import {
  Button,
  ChoiceGroup,
  ContextMenu,
  DesignProvider,
  Icon,
  Input,
  Keycap,
  Select,
  Switch,
  Tabs,
  TextArea,
  type ThemeMode,
  Toolbar,
  Tooltip,
} from "./index.tsx";

const THINKING_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  auto: "默认",
};

export function ControlsShowcase({ showTitle = true }: { showTitle?: boolean }) {
  const [actionNotice, setActionNotice] = useState("可操作以下真实基础控件以核对状态与样式。");
  const [launchAtLogin, setLaunchAtLogin] = useState(false);
  const [mode, setMode] = useState("auto");
  const [thinking, setThinking] = useState("medium");

  return (
    <div className={styles.showcase}>
      {showTitle && <h1 className={styles.title}>基础控件</h1>}
      <div className={styles.section}>
        <div className={styles.strip}>
          <Button variant="primary" onClick={() => setActionNotice("已点击「新建会话」主按钮")}>
            新建会话
          </Button>
          <Button onClick={() => setActionNotice("已点击「添加项目」次级按钮")}>添加项目</Button>
          <Button variant="quiet" onClick={() => setActionNotice("已点击「取消」轻量按钮")}>
            取消
          </Button>
          <Button loading>发送中</Button>
          <Button disabled>移除项目</Button>
          <Keycap>⌘1</Keycap>
        </div>
        <p className={styles.status} role="status">
          {actionNotice}
        </p>
      </div>

      <div className={styles.section}>
        <h2 className={styles.subtitle}>偏好设置</h2>
        <div className={styles.strip}>
          <Switch
            aria-label="登录时启动"
            checked={launchAtLogin}
            onCheckedChange={(checked) => {
              setLaunchAtLogin(checked);
              setActionNotice(`登录时启动：${checked ? "已开启" : "已关闭"}`);
            }}
          />
          <Switch aria-label="允许通知" defaultChecked disabled />
          <Select.Root
            value={mode}
            onValueChange={(next) => {
              setMode(next);
              setActionNotice(`已切换模式：${next === "plan" ? "计划" : "默认"}`);
            }}
          >
            <Select.Trigger aria-label="模式">
              <Select.Value />
              <Select.Icon>
                <Icon name="chevron-down" size="sm" />
              </Select.Icon>
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="auto">默认</Select.Item>
              <Select.Item value="plan">计划</Select.Item>
            </Select.Content>
          </Select.Root>
          <ChoiceGroup.Root
            aria-label="思考深度"
            value={thinking}
            onValueChange={(next) => {
              setThinking(next);
              setActionNotice(`已切换思考深度：${THINKING_LABELS[next] ?? "其他档位"}`);
            }}
          >
            <ChoiceGroup.Item value="low">Low</ChoiceGroup.Item>
            <ChoiceGroup.Item value="medium">Medium</ChoiceGroup.Item>
            <ChoiceGroup.Item value="high">High</ChoiceGroup.Item>
            <ChoiceGroup.Item value="auto" disabled>
              默认
            </ChoiceGroup.Item>
          </ChoiceGroup.Root>
        </div>
      </div>

      <div className={styles.section}>
        <h2 className={styles.subtitle}>工具栏与页签</h2>
        <Toolbar.Root aria-label="常用操作">
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <Toolbar.Button asChild>
                <Button
                  aria-label="复制"
                  variant="quiet"
                  size="sm"
                  onClick={() => setActionNotice("已触发工具栏「复制」")}
                >
                  <Icon name="copy" />
                </Button>
              </Toolbar.Button>
            </Tooltip.Trigger>
            <Tooltip.Content>复制</Tooltip.Content>
          </Tooltip.Root>
          <Toolbar.Separator />
          <Toolbar.Button asChild>
            <Button disabled aria-label="复制链接" variant="quiet" size="sm">
              <Icon name="copy" size="sm" />
            </Button>
          </Toolbar.Button>
          <Toolbar.Button asChild>
            <Button
              aria-label="设置"
              variant="quiet"
              size="sm"
              onClick={() => setActionNotice("已触发工具栏「设置」")}
            >
              <Icon name="settings" />
            </Button>
          </Toolbar.Button>
        </Toolbar.Root>
        <Tabs.Root defaultValue="files">
          <Tabs.List aria-label="面板">
            <Tabs.Trigger value="files">文件</Tabs.Trigger>
            <Tabs.Trigger value="changes">变更</Tabs.Trigger>
            <Tabs.Trigger value="removed" disabled>
              终端
            </Tabs.Trigger>
          </Tabs.List>
          <ContextMenu.Root>
            <ContextMenu.Trigger asChild>
              <div>
                <Tabs.Content value="files">选择文件以预览</Tabs.Content>
                <Tabs.Content value="changes">工作区干净</Tabs.Content>
              </div>
            </ContextMenu.Trigger>
            <ContextMenu.Content>
              <ContextMenu.Item onSelect={() => setActionNotice("已选择右键菜单「关闭」")}>
                关闭
              </ContextMenu.Item>
            </ContextMenu.Content>
          </ContextMenu.Root>
        </Tabs.Root>
      </div>

      <div className={styles.section}>
        <h2 className={styles.subtitle}>输入框</h2>
        <div className={styles.strip}>
          <div className={styles.field}>
            <Input aria-label="项目" defaultValue="Koto" />
          </div>
          <div className={styles.field}>
            <Input disabled aria-label="分支" value="main" />
          </div>
          <TextArea aria-label="消息" placeholder="输入消息" />
        </div>
      </div>
    </div>
  );
}

export function ControlsExample({ theme }: { theme?: ThemeMode }) {
  return (
    <DesignProvider theme={theme}>
      <div className={styles.sample}>
        <ControlsShowcase />
      </div>
    </DesignProvider>
  );
}
