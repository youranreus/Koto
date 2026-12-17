import {
  Button,
  Checkbox,
  FieldError,
  Icon,
  Input,
  Keycap,
  RadioGroup,
  SearchInput,
  SegmentedControl,
  Select,
  Slider,
  Switch,
  TextArea,
} from "@koto/design";
import { useState } from "react";
import styles from "./design-system.module.css";
import type { ToastCallback } from "./types.ts";

interface FormDraft {
  alias: string;
  note: string;
  model: string;
  density: string;
  sendMode: string;
  autoPreview: boolean;
  notifyOnFinish: boolean;
  scalePercent: number;
}

const INITIAL_FORM: FormDraft = {
  alias: "设计系统验收",
  note: "在独立展示页完成填写、选择、确认、取消与撤销。",
  model: "claude-sonnet",
  density: "standard",
  sendMode: "enter",
  autoPreview: true,
  notifyOnFinish: true,
  scalePercent: 100,
};

export function ControlsSection({ onToast }: { onToast: ToastCallback }) {
  const [buttonFeedback, setButtonFeedback] = useState(
    "点击任意按钮查看反馈，Tab 键可核对焦点环。",
  );
  const [isGenerating, setIsGenerating] = useState(false);

  // Standalone state matrix controls
  const [searchValue, setSearchValue] = useState("设置");
  const [forceInvalid, setForceInvalid] = useState(true);
  const [selectedModel, setSelectedModel] = useState("claude-sonnet");
  const [checkItems, setCheckItems] = useState({ a: true, b: false });
  const [requiredAgreed, setRequiredAgreed] = useState(false);
  const [radioValue, setRadioValue] = useState("auto");
  const [errorRadioValue, setErrorRadioValue] = useState("");
  const [switchOn, setSwitchOn] = useState(true);
  const [sliderValue, setSliderValue] = useState(72);
  const [segmentValue, setSegmentValue] = useState("preview");

  // Full realistic form flow (fill -> select -> confirm -> cancel -> undo)
  const [savedForm, setSavedForm] = useState<FormDraft>(INITIAL_FORM);
  const [draft, setDraft] = useState<FormDraft>(INITIAL_FORM);
  const [aliasError, setAliasError] = useState<string | null>(null);

  const allChecked = checkItems.a && checkItems.b;
  const someChecked = checkItems.a || checkItems.b;
  const parentCheckState: boolean | "indeterminate" = allChecked
    ? true
    : someChecked
      ? "indeterminate"
      : false;

  const handleSaveForm = (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft.alias.trim()) {
      setAliasError("请填写会话名称后再保存");
      return;
    }
    setAliasError(null);
    const previous = savedForm;
    const next = { ...draft, alias: draft.alias.trim() };
    setSavedForm(next);
    setDraft(next);
    onToast({
      message: `已保存「${next.alias}」配置`,
      detail: `模型：${next.model} · 发送键：${next.sendMode === "enter" ? "Enter" : "⌘Enter"}`,
      onUndo: () => {
        setSavedForm(previous);
        setDraft(previous);
      },
    });
  };

  const handleCancelForm = () => {
    setDraft(savedForm);
    setAliasError(null);
    onToast({ message: "已取消未保存的修改" });
  };

  return (
    <section id="controls" className={styles.section} aria-labelledby="controls-heading">
      <div className={styles.sectionHeader}>
        <div>
          <h2 id="controls-heading" className={styles.sectionTitle}>
            二、基础控件与全状态矩阵
          </h2>
          <p className={styles.sectionDesc}>
            覆盖按钮、输入、搜索、下拉、复选（含半选）、单选、开关、滑块与分段选择器的默认、悬停、按下、焦点、禁用与错误态。
          </p>
        </div>
        <span className={styles.badge}>控件尺寸随界面字号联动</span>
      </div>

      {/* Buttons */}
      <div className={styles.card}>
        <div className={styles.rowBetween}>
          <h3 className={styles.cardTitle}>按钮与图标按钮</h3>
          <span className={styles.cardMeta}>
            文字按钮圆角矩形（8px）；主要按钮黑白高对比；发送与停止采用圆形图标按钮
          </span>
        </div>

        <div className={styles.row}>
          <Button
            variant="primary"
            data-testid="btn-primary"
            onClick={() => setButtonFeedback("已触发：主要按钮（黑白高对比）")}
          >
            主要操作
          </Button>
          <Button
            variant="secondary"
            data-testid="btn-secondary"
            onClick={() => setButtonFeedback("已触发：次要按钮（柔和底色）")}
          >
            次要操作
          </Button>
          <Button
            variant="ghost"
            data-testid="btn-ghost"
            onClick={() => setButtonFeedback("已触发：幽灵按钮（悬停显底）")}
          >
            幽灵按钮
          </Button>
          <Button
            variant="danger"
            data-testid="btn-danger"
            onClick={() => setButtonFeedback("已触发：危险操作按钮（红色）")}
          >
            移除项目
          </Button>
          <Button variant="primary" disabled>
            禁用主按钮
          </Button>
          <Button variant="secondary" loading>
            处理中
          </Button>
        </div>

        <div className={styles.row}>
          <span className={styles.fieldLabel}>尺寸对比：</span>
          <Button size="sm" variant="secondary">
            紧凑按钮
          </Button>
          <Button size="md" variant="secondary">
            默认按钮
          </Button>
          <Button size="lg" variant="secondary">
            大号按钮
          </Button>
          <span className={styles.fieldLabel}>图标按钮：</span>
          <Button
            shape="square"
            variant="secondary"
            aria-label="新建文件夹"
            onClick={() => setButtonFeedback("已触发：圆角方形图标按钮")}
          >
            <Icon name="folder-plus" size="base" />
          </Button>
          <Button
            shape="square"
            variant="ghost"
            aria-label="刷新状态"
            onClick={() => setButtonFeedback("已触发：幽灵方形图标按钮")}
          >
            <Icon name="rotate-cw" size="base" />
          </Button>
          <Button
            shape="circle"
            variant={isGenerating ? "danger" : "primary"}
            aria-label={isGenerating ? "停止生成" : "发送消息"}
            data-testid="btn-send-stop"
            onClick={() => {
              setIsGenerating((prev) => !prev);
              setButtonFeedback(isGenerating ? "已停止模拟生成" : "已切换为圆形停止按钮");
            }}
          >
            <Icon name={isGenerating ? "stop" : "arrow-up"} size="base" />
          </Button>
          <Button shape="circle" variant="secondary" aria-label="添加附件">
            <Icon name="plus" size="base" />
          </Button>
          <Keycap>⌘K</Keycap>
        </div>

        <p className={styles.statusReadout} role="status" data-testid="button-feedback">
          {buttonFeedback}
        </p>
      </div>

      {/* Inputs & Selectors Matrix */}
      <div className={styles.gridWide}>
        <div className={styles.card}>
          <div className={styles.rowBetween}>
            <h3 className={styles.cardTitle}>输入、多行文本与搜索控件</h3>
            <Switch
              aria-label="展示输入错误态"
              checked={forceInvalid}
              onCheckedChange={setForceInvalid}
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="demo-input-normal" className={styles.fieldLabel}>
              常规输入框
            </label>
            <Input id="demo-input-normal" defaultValue="公司电脑 · Koto 仓库" />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="demo-input-error" className={styles.fieldLabel}>
              错误态输入框（就地错误提示）
            </label>
            <Input
              id="demo-input-error"
              invalid={forceInvalid}
              aria-describedby={forceInvalid ? "demo-input-error-msg" : undefined}
              defaultValue=""
              placeholder="请输入有效的项目路径"
            />
            {forceInvalid && (
              <FieldError id="demo-input-error-msg">
                项目路径不能为空，请填写或重新选择目录
              </FieldError>
            )}
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="demo-input-disabled" className={styles.fieldLabel}>
              禁用输入框
            </label>
            <Input id="demo-input-disabled" disabled value="只读分支：main" />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="demo-search" className={styles.fieldLabel}>
              搜索框（支持清空按钮与 Esc 清空）
            </label>
            <SearchInput
              id="demo-search"
              aria-label="示例搜索"
              value={searchValue}
              onValueChange={setSearchValue}
              placeholder="输入关键字过滤…"
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="demo-textarea" className={styles.fieldLabel}>
              多行说明输入（错误态含就地提示）
            </label>
            <TextArea
              id="demo-textarea"
              rows={2}
              invalid={forceInvalid}
              aria-describedby={forceInvalid ? "demo-textarea-error-msg" : undefined}
              placeholder="输入补充说明…"
              defaultValue="支持中文输入与多行扩展。"
            />
            {forceInvalid && (
              <FieldError id="demo-textarea-error-msg">补充说明过短，请至少填写两句说明</FieldError>
            )}
          </div>
        </div>

        <div className={styles.card}>
          <h3 className={styles.cardTitle}>选择、开关、滑块与分段控制</h3>

          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>下拉选择器（常规 / 错误 / 禁用）</span>
            <div className={styles.row}>
              <Select.Root value={selectedModel} onValueChange={setSelectedModel}>
                <Select.Trigger aria-label="选择模型">
                  <Select.Value />
                  <Select.Icon />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="claude-sonnet">Claude Sonnet</Select.Item>
                  <Select.Item value="claude-opus">Claude Opus</Select.Item>
                  <Select.Item value="codex">Codex</Select.Item>
                </Select.Content>
              </Select.Root>

              <Select.Root defaultValue="unset">
                <Select.Trigger
                  aria-label="错误态下拉选择"
                  invalid={forceInvalid}
                  aria-describedby={forceInvalid ? "demo-select-error-msg" : undefined}
                >
                  <Select.Value />
                  <Select.Icon />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="unset">尚未选择目标设备</Select.Item>
                  <Select.Item value="mac">个人 MacBook</Select.Item>
                </Select.Content>
              </Select.Root>

              <Select.Root defaultValue="locked" disabled>
                <Select.Trigger aria-label="禁用下拉选择">
                  <Select.Value />
                  <Select.Icon />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="locked">已锁定配置</Select.Item>
                </Select.Content>
              </Select.Root>
            </div>
            {forceInvalid && (
              <FieldError id="demo-select-error-msg">请选择一台在线设备后再继续</FieldError>
            )}
          </div>

          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>
              多选框（含半选、错误与禁用态）{" "}
              <span
                className={`${styles.badge} ${styles.badgeDiff}`}
                title="对照 Build 3.35.4（Checkbox 13/14/15px、Radio 13/14/15px、Switch 26×16–38×24px），Koto 桌面端统一采用 16×16px 勾选与 38×22px 开关"
              >
                已知差异 · 桌面统一 16px / 38×22px
              </span>
            </span>
            <div className={styles.stack}>
              <Checkbox
                label="同步全部界面偏好（父级半选联动）"
                checked={parentCheckState}
                onCheckedChange={(next) => setCheckItems({ a: next, b: next })}
              />
              <div className={styles.row} style={{ paddingLeft: 24 }}>
                <Checkbox
                  label="字体与行高"
                  checked={checkItems.a}
                  onCheckedChange={(next) => setCheckItems((p) => ({ ...p, a: next }))}
                />
                <Checkbox
                  label="工作台布局"
                  checked={checkItems.b}
                  onCheckedChange={(next) => setCheckItems((p) => ({ ...p, b: next }))}
                />
              </div>
              <div className={styles.row}>
                <Checkbox
                  label="必选确认项（错误态）"
                  checked={requiredAgreed}
                  onCheckedChange={setRequiredAgreed}
                  invalid={forceInvalid && !requiredAgreed}
                  aria-describedby={
                    forceInvalid && !requiredAgreed ? "demo-checkbox-error-msg" : undefined
                  }
                />
                <Checkbox label="禁用已勾选" checked={true} disabled />
              </div>
              {forceInvalid && !requiredAgreed && (
                <FieldError id="demo-checkbox-error-msg">
                  请先勾选此项以确认本地模拟操作范围
                </FieldError>
              )}
            </div>
          </div>

          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>单选组（常规与错误态）</span>
            <RadioGroup.Root
              aria-label="连接策略"
              orientation="horizontal"
              value={radioValue}
              onValueChange={setRadioValue}
            >
              <RadioGroup.Item value="auto" label="自动重连" />
              <RadioGroup.Item value="manual" label="仅手动连接" />
              <RadioGroup.Item value="disabled" label="只读模式（禁用）" disabled />
            </RadioGroup.Root>
            <RadioGroup.Root
              aria-label="必选权限级别"
              orientation="horizontal"
              value={errorRadioValue}
              onValueChange={setErrorRadioValue}
              aria-describedby={
                forceInvalid && !errorRadioValue ? "demo-radio-error-msg" : undefined
              }
            >
              <RadioGroup.Item
                value="approve"
                label="需审批"
                invalid={forceInvalid && !errorRadioValue}
              />
              <RadioGroup.Item
                value="auto-edit"
                label="自动改文件"
                invalid={forceInvalid && !errorRadioValue}
              />
            </RadioGroup.Root>
            {forceInvalid && !errorRadioValue && (
              <FieldError id="demo-radio-error-msg">请先选择一个默认执行权限</FieldError>
            )}
          </div>

          <div className={styles.rowBetween}>
            <div className={styles.row}>
              <Switch aria-label="开启实时预览" checked={switchOn} onCheckedChange={setSwitchOn} />
              <span>实时预览：{switchOn ? "已开启" : "已关闭"}</span>
            </div>
            <div className={styles.row}>
              <Switch aria-label="禁用开关" defaultChecked disabled />
              <span className={styles.cardMeta}>禁用态</span>
            </div>
          </div>

          <Slider
            label="阅读区最大宽度比例"
            min={40}
            max={100}
            step={2}
            value={sliderValue}
            formatValue={(v) => `${v}%`}
            onValueChange={setSliderValue}
          />
          <Slider
            label="禁用滑块"
            min={0}
            max={100}
            value={50}
            disabled
            formatValue={(v) => `${v}%`}
          />

          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>分段选择器（带滑动选中滑块，支持方向键）</span>
            <SegmentedControl
              aria-label="文件视图切换"
              value={segmentValue}
              onValueChange={setSegmentValue}
              options={[
                { value: "preview", label: "预览" },
                { value: "source", label: "源码" },
                { value: "diff", label: "变更" },
                { value: "locked", label: "禁用项", disabled: true },
              ]}
            />
          </div>
        </div>
      </div>

      {/* End-to-End Interactive Form Flow: Fill -> Select -> Confirm -> Cancel -> Undo */}
      <form className={styles.card} onSubmit={handleSaveForm} noValidate>
        <div className={styles.rowBetween}>
          <div>
            <h3 className={styles.cardTitle}>完整控件闭环：填写、选择、确认、取消与撤销</h3>
            <p className={styles.cardMeta}>
              当前已保存：{savedForm.alias} · {savedForm.model} ·{" "}
              {savedForm.sendMode === "enter" ? "Enter 发送" : "⌘Enter 发送"} · 缩放{" "}
              {savedForm.scalePercent}%
            </p>
          </div>
          <span className={styles.badge} data-testid="saved-form-summary">
            已保存：{savedForm.alias}
          </span>
        </div>

        <div className={styles.grid}>
          <div className={styles.fieldGroup}>
            <label htmlFor="flow-alias" className={styles.fieldLabel}>
              配置名称（留空提交可触发错误校验）
            </label>
            <Input
              id="flow-alias"
              value={draft.alias}
              invalid={Boolean(aliasError)}
              aria-describedby={aliasError ? "flow-alias-err" : undefined}
              onChange={(event) => {
                setDraft((p) => ({ ...p, alias: event.target.value }));
                if (aliasError) setAliasError(null);
              }}
            />
            {aliasError && <FieldError id="flow-alias-err">{aliasError}</FieldError>}
          </div>

          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>默认模型</span>
            <Select.Root
              value={draft.model}
              onValueChange={(next) => setDraft((p) => ({ ...p, model: next }))}
            >
              <Select.Trigger aria-label="表单默认模型">
                <Select.Value />
                <Select.Icon />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="claude-sonnet">Claude Sonnet</Select.Item>
                <Select.Item value="claude-opus">Claude Opus</Select.Item>
                <Select.Item value="codex">Codex</Select.Item>
              </Select.Content>
            </Select.Root>
          </div>

          <div className={styles.fieldGroup}>
            <span className={styles.fieldLabel}>发送快捷键</span>
            <SegmentedControl
              aria-label="发送快捷键方式"
              value={draft.sendMode}
              onValueChange={(next) => setDraft((p) => ({ ...p, sendMode: next }))}
              options={[
                { value: "enter", label: "Enter 发送" },
                { value: "mod-enter", label: "⌘Enter 发送" },
              ]}
            />
          </div>
        </div>

        <div className={styles.grid}>
          <Slider
            label="界面缩放"
            min={80}
            max={120}
            step={5}
            value={draft.scalePercent}
            formatValue={(v) => `${v}%`}
            onValueChange={(next) => setDraft((p) => ({ ...p, scalePercent: next }))}
          />
          <div className={styles.row}>
            <Checkbox
              label="完成后发送提醒"
              checked={draft.notifyOnFinish}
              onCheckedChange={(next) => setDraft((p) => ({ ...p, notifyOnFinish: next }))}
            />
            <Switch
              aria-label="表单自动预览开关"
              checked={draft.autoPreview}
              onCheckedChange={(next) => setDraft((p) => ({ ...p, autoPreview: next }))}
            />
            <span>自动预览</span>
          </div>
        </div>

        <div className={styles.row}>
          <Button type="submit" variant="primary">
            保存配置
          </Button>
          <Button type="button" variant="secondary" onClick={handleCancelForm}>
            取消修改
          </Button>
        </div>
      </form>
    </section>
  );
}
