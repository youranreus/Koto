import type { Meta } from "@storybook/react-vite";
import { useState } from "react";
import {
  AlertDialog,
  Button,
  ChoiceGroup,
  ContextMenu,
  DesignProvider,
  Dialog,
  DropdownMenu,
  Icon,
  Input,
  Keycap,
  type PaneState,
  Popover,
  Select,
  SplitPane,
  Switch,
  Tabs,
  TextArea,
  Toolbar,
  Tooltip,
} from "../src/index.tsx";
import styles from "./sample.module.css";
export default { title: "Design", parameters: { layout: "fullscreen" } } satisfies Meta;

function LayoutExample() {
  const [value, setPane] = useState<PaneState>({ mode: "split", size: 320 });
  const [terminal, setTerminal] = useState<PaneState>({ mode: "split", size: 200 });
  const [sidebar, setSidebar] = useState<PaneState>({ mode: "split", size: 204 });
  const toggle = (mode: PaneState["mode"]) =>
    setPane({ ...value, mode: value.mode === mode ? "split" : mode });
  return (
    <DesignProvider>
      <div className={styles.window}>
        <SplitPane
          label="工作台"
          side="right"
          value={value}
          onChange={setPane}
          panel={
            <div className={styles.inset}>
              <div className={styles.heading}>
                <strong>工作台</strong>
                <Button size="sm" variant="quiet" onClick={() => toggle("maximized")}>
                  <Icon name={value.mode === "maximized" ? "minimize" : "maximize"} size="sm" />{" "}
                  {value.mode === "maximized" ? "还原" : "最大化"}
                </Button>
              </div>
              <Input aria-label="查找文件" placeholder="查找文件" />
              <ul className={styles.tree}>
                <li>
                  <Icon name="folder-open" /> src
                </li>
                <li>
                  <Icon name="folder" /> components
                </li>
                <li>
                  <Icon name="folder" /> styles
                </li>
              </ul>
            </div>
          }
        >
          <SplitPane
            label="侧栏"
            side="left"
            value={sidebar}
            onChange={setSidebar}
            minMain={240}
            panel={
              <div className={styles.inset}>
                <div className={styles.heading}>
                  <strong>Koto</strong>
                  <Icon name="sidebar" />
                </div>
                <ul className={styles.tree}>
                  <li>
                    <Icon name="folder-open" /> 项目
                  </li>
                  <li>
                    <Icon name="messages" /> 分栏布局
                  </li>
                </ul>
              </div>
            }
          >
            <SplitPane
              label="终端"
              side="bottom"
              value={terminal}
              onChange={setTerminal}
              panel={
                <div className={styles.inset}>
                  <div className={styles.heading}>
                    <strong>
                      <Icon name="terminal" /> 终端
                    </strong>
                    <Keycap>⌘1</Keycap>
                  </div>
                  <code>~/Koto %</code>
                </div>
              }
            >
              <div className={styles.inset}>
                <div className={styles.heading}>
                  <strong>分栏布局</strong>
                  <Button variant="quiet" size="sm" onClick={() => toggle("collapsed")}>
                    <Icon name="panel-right" size="sm" />{" "}
                    {value.mode === "collapsed" ? "展开" : "收起"}
                  </Button>
                </div>
                <p>拖动分隔线调整面板大小。选中分隔线后，也可以使用方向键。</p>
              </div>
            </SplitPane>
          </SplitPane>
        </SplitPane>
      </div>
    </DesignProvider>
  );
}
export const Layout = { render: () => <LayoutExample /> };
function LayersExample() {
  const [choice, choose] = useState("");
  const [panel, setPanel] = useState(false);
  return (
    <DesignProvider systemPanelOpen={panel}>
      <div className={styles.sample}>
        <div className={styles.strip}>
          <Input aria-label="搜索" placeholder="搜索会话" />
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button>更多</Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content>
              <DropdownMenu.Item onSelect={() => choose("打开")}>打开</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => choose("固定")}>固定</DropdownMenu.Item>
              <DropdownMenu.Item disabled>关闭</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button>信息</Button>
            </Popover.Trigger>
            <Popover.Content aria-label="会话信息">本次会话保存在本机</Popover.Content>
          </Popover.Root>
          <Dialog.Root>
            <Dialog.Trigger asChild>
              <Button>设置</Button>
            </Dialog.Trigger>
            <Dialog.Content dismissOnOutside={false}>
              <Dialog.Title>项目</Dialog.Title>
              <Dialog.Description>选择默认项目文件夹</Dialog.Description>
              <div className={styles.strip}>
                <Popover.Root>
                  <Popover.Trigger asChild>
                    <Button>选择项目</Button>
                  </Popover.Trigger>
                  <Popover.Content aria-label="项目">
                    <Popover.Close asChild>
                      <Button>Koto</Button>
                    </Popover.Close>
                  </Popover.Content>
                </Popover.Root>
                <label>
                  <input
                    type="checkbox"
                    checked={panel}
                    onChange={(e) => setPanel(e.target.checked)}
                  />
                  系统面板已打开
                </label>
                <Dialog.Close asChild>
                  <Button variant="primary">完成</Button>
                </Dialog.Close>
              </div>
            </Dialog.Content>
          </Dialog.Root>
          <AlertDialog.Root>
            <AlertDialog.Trigger asChild>
              <Button>移除</Button>
            </AlertDialog.Trigger>
            <AlertDialog.Content>
              <AlertDialog.Title>移除项目？</AlertDialog.Title>
              <AlertDialog.Description>仅从列表移除，不删除本地文件</AlertDialog.Description>
              <div className={styles.strip}>
                <AlertDialog.Cancel asChild>
                  <Button>取消</Button>
                </AlertDialog.Cancel>
                <AlertDialog.Action asChild>
                  <Button variant="primary">确认移除</Button>
                </AlertDialog.Action>
              </div>
            </AlertDialog.Content>
          </AlertDialog.Root>
        </div>
        {choice && <p>已选中{choice}</p>}
      </div>
    </DesignProvider>
  );
}

export const Layers = { render: () => <LayersExample /> };

function ControlsExample() {
  return (
    <DesignProvider>
      <div className={styles.sample}>
        <h1>基础控件</h1>
        <div className={styles.strip}>
          <Button variant="primary">新建会话</Button>
          <Button>添加项目</Button>
          <Button variant="quiet">取消</Button>
          <Button loading>发送中</Button>
          <Button disabled>移除项目</Button>
          <Keycap>⌘1</Keycap>
        </div>
        <h2>偏好设置</h2>
        <div className={styles.strip}>
          <Switch aria-label="登录时启动" />
          <Switch aria-label="允许通知" defaultChecked disabled />
          <Select.Root defaultValue="auto">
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
          <ChoiceGroup.Root aria-label="思考深度" defaultValue="medium">
            <ChoiceGroup.Item value="low">低</ChoiceGroup.Item>
            <ChoiceGroup.Item value="medium">中</ChoiceGroup.Item>
            <ChoiceGroup.Item value="high">高</ChoiceGroup.Item>
            <ChoiceGroup.Item value="auto" disabled>
              默认
            </ChoiceGroup.Item>
          </ChoiceGroup.Root>
        </div>
        <h2>工具栏与页签</h2>
        <Toolbar.Root aria-label="常用操作">
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <Toolbar.Button asChild>
                <Button aria-label="复制" variant="quiet" size="sm">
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
            <Button aria-label="设置" variant="quiet" size="sm">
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
              <ContextMenu.Item>关闭</ContextMenu.Item>
            </ContextMenu.Content>
          </ContextMenu.Root>
        </Tabs.Root>
        <h2>输入框</h2>
        <div className={styles.strip}>
          <Input aria-label="项目" defaultValue="Koto" />
          <Input disabled aria-label="分支" value="main" />
          <TextArea aria-label="消息" placeholder="输入消息" />
        </div>
      </div>
    </DesignProvider>
  );
}
export const Controls = { render: () => <ControlsExample /> };
