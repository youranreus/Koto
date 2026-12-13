# 领域文档（Domain Docs）

说明工程技能在探索代码库时应如何读取与遵循本仓库的领域文档。

## 探索前先阅读以下文档

- 仓库根目录的 **`GLOSSARY.md`**；或
- 若根目录存在 **`GLOSSARY-MAP.md`**：它指向各个限界上下文的 `GLOSSARY.md`，请阅读与当前主题相关的词汇表。
- **`docs/adr/`**：阅读与你即将修改的区域相关的架构决策记录（ADR）。在多上下文仓库中，也应检查 `src/<context>/docs/adr/` 中的上下文级决策。

如果上述文件尚未存在，**静默跳过即可**。不要提醒它们缺失，也不要建议提前创建。`/domain-modeling` 技能（通过 `/grill-with-docs` 和 `/improve-codebase-architecture` 触发）会在术语或决策真正敲定时按需惰性创建。

## 文件结构

单上下文仓库（本仓库当前采用）：

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

多上下文仓库（根目录存在 `GLOSSARY-MAP.md` 时）：

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← 系统级决策
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← 上下文级决策
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## 遵循词汇表术语

在工程与架构输出中提及领域概念时（如代码命名、协议字段、Issue 标题、重构方案、ADR、测试名称），统一使用 `GLOSSARY.md` 中定义的术语，不要漂移到词汇表明确避免的同义词。面向用户的界面文案不直接照搬内部术语，而是遵循 [`docs/agents/ui-copy.md`](./ui-copy.md) 的产品文案映射。

如果需要的概念尚未出现在词汇表中，这说明你可能引入了项目未使用的表述（请重新审视），或者确实存在术语空白（记录下来留待 `/domain-modeling` 处理）。

## 显式标出 ADR 冲突

如果你的方案与现有 ADR 相矛盾，请明确指出，而不是默默覆盖：

> _与 ADR-0007（事件溯源订单）冲突，但值得重新讨论，因为……_
