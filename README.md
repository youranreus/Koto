# Koto
One mind across all your machines.

## 本地验证

使用 Node 26 和 pnpm 12.29.0，在仓库根目录执行 `pnpm install --frozen-lockfile`。首次运行浏览器测试前执行 `pnpm --filter @koto/desktop exec playwright install chromium`。

| 命令 | 适用场景 |
| --- | --- |
| `pnpm test` | 全仓 Vitest，包含桌面测试 |
| `pnpm test:desktop` | 仅运行 Desktop 包的 Vitest |
| `pnpm test:browser` | 依次运行 Desktop 和 Design 的 Chromium 交互测试 |
| `pnpm test:smoke` | 在图形桌面启动 Electron，检查窗口、IPC 与沙盒 |
| `pnpm test:all` | 依次执行类型检查、Lint、全仓 Vitest、浏览器交互和 Electron 冒烟，失败即停止 |

只改一个包时，可单独运行 `pnpm --filter @koto/desktop test:browser` 或 `pnpm --filter @koto/design test:browser`。默认无需模型、签名或发布凭证。参见 [M0 测试范围和复测记录](docs/migration/electron-m0.md)。
