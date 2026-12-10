# TypeScript Hub、全栈单仓工程结构与协议代码生成链路

Koto **Hub** 与 **Machine** 守护进程统一采用 TypeScript，运行时锁定 **Node.js 26 Active LTS（`>=26.0.0`）+ pnpm 12.x**，以全栈单仓 Monorepo 承载 `apps/`（`hub`、`machine`）、`packages/`（`@koto/protocol`、`@koto/transport`、`@koto/diff-web`）、`apple/`（双端 SwiftUI **Client**）与 `hermes/`（`hermes-version.lock`、托管配置模板与零 Fork `koto-context` 插件）；共享 TS 包均为 `private: true` 的内部 workspace 包并在应用发布时内联打包；线协议以 **Zod v4**（原生 `z.toJSONSchema()`）为单一事实源，经仓内轻量确定性脚本生成 Swift 6 `Codable/Sendable` 模型进 `KotoProtocol`，与 `KotoDiffWeb` 离线构建产物一同提交进 Git 并由 CI 强制校验零漂移。

## Considered Options

- **Hub 采用 Go / Rust 单二进制实现**：可获得更低的常驻内存基线与单文件分发体验，但无法直接消费 TS 侧线协议 schema，会把协议演进变成「TS → JSON Schema → Go/Rust + Swift」三端生成维护，且单人长期维护 TypeScript / Swift / Go(或 Rust) / Python 插件四栈心智成本过高；**Hub** 本身属 I/O 密集型中枢（WS 路由、SQLite FTS5、`StreamMux`、MCP Server、子进程监管），故统一采用 TypeScript 将核心栈收敛为 TS + Swift。
- **Hub 采用 Python 与内嵌 Hermes 同语言栈**：ADR-0003 已明确禁止与 Hermes 的 Python 3.14 环境同进程混编，独立 Python 环境既无法共享 Hermes 依赖，又丧失与 **Machine** 共享协议与传输层的优势，故放弃。
- **TS 运行时押注 Bun 全家桶**：自带 TS 直跑、`bun:sqlite` 与 `bun build --compile` 单二进制打包，但 `@anthropic-ai/claude-agent-sdk`、官方 MCP SDK 及原生模块均以 Node.js 为一等兼容目标，单人项目在 Bun 边缘兼容性上的排障风险高于收益；改为锁定 Node.js 26 Active LTS + pnpm 12.x，单文件/容器封装交由部署运维决策落实。
- **将 `apple/` 拆分为独立仓库或在 Xcode 构建期动态调用 Node 生成代码**：拆仓会破坏线协议与 `KotoProtocol` 的单仓原子变更；Xcode Build Phase 调用 Node 会在本地环境、沙盒与归档时引入脆弱的工具链耦合。改为单仓管理且将生成的 JSON Schema、Swift 源码与 `KotoDiffWeb` 静态资源同步入库，使 `apple/` 保持零 Node 依赖即可直接编译。
- **使用 `quicktype` 等通用工具生成 Swift `Codable`**：通用生成器对 Swift 6 严格并发（`Sendable`）与按 `type` 判别的 discriminated union 枚举支持不佳、输出冗长；在仓内可控的 JSON Schema 子集上维护轻量确定性 TS 生成脚本更干净可控。
- **将内部共享包 `@koto/protocol` / `@koto/transport` 单独发布到 npm**：会引入多包版本联动与发布顺序维护成本；单人单仓下全部保持 `private: true` workspace 引用，发布 `apps/hub` / `apps/machine` 产物时通过 bundler（如 `tsdown` / `esbuild`）内联打包即可。

## Consequences

- **顶层目录与包边界**：
  - `apps/hub/`：SQLite + FTS5 上下文索引、Hermes Sidecar 监管、**Hub** MCP Server、**Dispatch Proposal** 状态机与连接路由；
  - `apps/machine/`：`HarnessAdapter` 双轨适配、Worktree 编排、`localCeiling` 硬上限校验与本地回环守护进程；
  - `packages/protocol/`（`@koto/protocol`）：Zod v4 线协议与实体 schema、错误码、`koto://` URI 解析与 Swift 6 代码生成脚本（零 I/O 依赖）；
  - `packages/transport/`（`@koto/transport`）：`StreamMux` 帧编解码与多路复用、WS 适配契约、心跳/`seq` 游标与安全装饰器扩展位（仅依赖 `@koto/protocol`）；
  - `packages/diff-web/`（`@koto/diff-web`）：基于 `@pierre/diffs` 的离线 Diff 审阅前端微应用，构建输出同步至 `apple/Packages/KotoDiffWeb/Resources/`；
  - `apple/`：单一 Xcode workspace + 本地 SwiftPM（`KotoProtocol` / `KotoCore` / `KotoDesign` / `KotoDiffWeb`）+ macOS / iOS App target；
  - `hermes/`：`hermes-version.lock`、`HERMES_MANAGED_DIR` 只读配置模板与零 Fork `koto-context` 插件源码。
- **依赖纪律**：严格单向依赖，不预建 `@koto/shared` / `@koto/utils` 杂项工具包；后续仅在确实出现跨 `hub` 与 `machine` 复用的纯基础设施（如只追加审计日志写入器）时按需评估增设极薄共享模块。
- **三路 CI 门禁**：
  1. **TS & Codegen（Linux，每次 PR 必跑）**：`pnpm install --frozen-lockfile` → `typecheck` / `lint` / `test` → 运行 `pnpm protocol:codegen` 与 `pnpm diff-web:build` → `git diff --exit-code` 校验 `packages/protocol/generated/schema.json`、`apple/Packages/KotoProtocol/Sources/.../Generated/` 与 `apple/Packages/KotoDiffWeb/Resources/` 零漂移；
  2. **Apple（macOS，路径触发 `apple/`、`packages/protocol/`、`packages/diff-web/`）**：零 Node 依赖直接执行 `swift test` 与双端 target 编译；
  3. **Hermes（Linux，路径触发 `hermes/`）**：执行 `hermes plugins validate` 与上游契约 diff 检查（衔接 ADR-0003）。
- **版本锁与演进**：仓库根目录通过 `engines.node >= 26.0.0` 与 `packageManager: "pnpm@12.x"` 锁定基线；即便未来将 `machine` 以单包 CLI 形式发布到 npm，内部 `packages/*` 仍保持私有内联打包，不对外暴露内部包契约。
