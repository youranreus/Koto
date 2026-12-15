# P6 · 签名更新和恢复演练

**生产验收失败，禁止发布。** 2026-12-16 在 macOS 27.2.1（26B131）、arm64 上，按 [#116](https://github.com/youranreus/Koto/issues/116)、[#97](https://github.com/youranreus/Koto/issues/97) 和 [#95](https://github.com/youranreus/Koto/issues/95#issuecomment-7729173736) 复测 [3b6be1f](https://github.com/youranreus/Koto/tree/3b6be1fc74f8cad3c5267a3c1129e48a7efcce07)。生产门禁分别检查两份应用和磁盘镜像，三项均遭 Gatekeeper 拒绝，脚本退出 1。另用 `spctl --ignore-cache -vvv` 核对，三次均为 `rejected`、`source=Unnotarized Developer ID`、退出 3。未提交公证，未安装或启动同身份应用。

本次复测的签名样本和演练结果仅覆盖 `3b6be1f`。后续 [30c137d](https://github.com/youranreus/Koto/commit/30c137d1d12431b0169bc5a18152ccd2e4ac1dab) 补充了准备失败时复验原包和服务恢复提示的条件，不在本轮签名实测范围内。

## 复测样本

Xcode 27.3、Node 26.15.0、pnpm 12.29.0、Electron 45.7.0。[构建脚本](../../deploy/scripts/build-update-fixtures.sh) 在私有检出临时改桌面版本号，独立打包签名两次，共用同一份 Machine 1.0.0 载荷。版本号仅供测试。按 [P1](p1-native.md) 关闭时间戳。13.5 仅为构建候选下限。

| 版本 | 应用 CDHash | app.asar SHA-256 |
| --- | --- | --- |
| 0.0.1 | `1d0b84ae49bbce989ff47ec559463385f1478b51` | `a8a28ad45585ca5be9309b4557878c751c8fa4ead4aea3675b44f90b26087d10` |
| 0.0.2 | `02876536e2b035e916152e049c3f1ee659499c6c` | `35f57722c5c1a33078fed1f4ea2704a9bf2d2bc4853d933a0e52c73d56f035d6` |

两包均满足 dev.koto.mac 的 Developer ID 要求和深度严格验签。用 `file` 独立扫描全部常规文件，每包 18 个 Mach-O 路径与两种模式的签名检查日志完全一致。主程序、4 个 Helper、4 个框架、框架内工具和动态库、N-API 桥、Node、启动器和 Claude 均有 Hardened Runtime。Claude 保留供应商 Q6L2SF6YDW 签名，其余为 UT6A2M8G3J。内嵌 Node 加载原生桥成功。两份服务载荷摘要均为 `8b463f78b01948f427c1d2e8496edcde112609041831096fc8a3208a150ecaf6`。

## 离线操作、预期与结果

[演练脚本](../../tests/desktop-update-signed.ts) 在临时副本上运行 `--offline`。使用 [inspectLocalBundle](../../apps/desktop/src/update-macos.ts) 验签，用本机 Node 调用 exchangeBundles。单独运行的 `--production` 通过 bundleInspector 和 verifyImage 检查公证及系统放行。本机未挂载镜像，避免系统接管同身份应用。交换输入是制镜源中的应用副本。下载源、用户确认、服务预检、启动和重启使用替身。

| 操作和预期 | 实测 |
| --- | --- |
| 手动调用 downloadRelease，拒绝时不下载，中断后不留半包 | 本地 Response 返回固定发布元数据和签名 DMG。拒绝时仅请求一次元数据。确认后截断至 1024 字节，失败后目录为空。完整重试前后 SHA-256 均为 `440b0a598b5f6a6bb223d142ae446d38720bf9c9e3db6f0748b84118eb0625c8`，hdiutil verify 和严格验签通过 |
| 有候选包，缺少原应用，应停止修复 | installUpdate 提示重新安装，未交换，未尝试回切 Swift |
| 破坏暂存副本 app.asar，验签应失败 | codesign 失败，未确认、未交换，原包复验通过 |
| 重新复制有效样本，拒绝安装 | 仅进入确认，未预检或交换 |
| 注入服务载荷变化和排空超时，应保留原版 | 预检失败，未交换，服务替身恢复接单 |
| 注入交换失败，无法确认时应停下 | 提示保留两版并手动核验，未恢复服务或安排重启。两个位置均复验通过 |
| 模拟新服务不兼容，停止服务后启动探测失败 | 确认、排空、交换、探测、交换回旧版、恢复服务。原版为 0.0.1，替身恢复接单 |
| 相同服务载荷，交换后模拟启动探测失败 | 未排空，两次真实原子交换恢复 0.0.1，未安排重启 |
| 确认兼容更新，应保留服务和旧版 | 未排空，交换一次，探测和重启安排回调完成，当前为 0.0.2，备份为 0.0.1 |
| 模拟重启失败后手动恢复，须确认并检查服务空闲 | recoverUpdate 依次确认、检查空闲、交换，当前恢复为 0.0.1，另一位置保留 0.0.2。此次验证恢复事务，未运行针对安装目录的交互命令 |

[持久化样本](../../tests/desktop-update-data.ts) 使用临时 MachineStore 和 FileLocalStorage。每轮重新打开 SQLite，比较纪元、最新序号、项目、会话及排队轮次，并核对客户端记录中的草稿和待确认请求。删除数据库或损坏客户端记录的负对照能触发断言。未操作日常服务、应用或数据。

另跑更新和服务设置 6 个测试文件 69 项、持久化负对照 1 项及根 TypeScript 检查，均通过。[服务设置测试](../../apps/desktop/src/service-settings.test.ts) 在模拟连接上验证兼容更新无需连接、虚拟时钟 60 秒后取消排空且不注销、强停需单独确认。旧服务缺少预检能力的延期覆盖来自重置路径。[恢复测试](../../apps/desktop/src/update.test.ts) 另覆盖拒绝确认、服务仍在运行、备份被替换或无法验签等情形。

仍需在隔离 Mac 用公证包验证安装、权限、服务归属、手动界面和网络下载、禁止静默或 Hub 触发、进程被杀和真实重启后的[交互恢复](../release/desktop-update-recovery.md)，以及旧服务延期、60 秒排空超时后恢复接单、显式强停、兼容更新 PID 连续性与支持系统范围。

## 同机证据和初验范围

证据根目录为 `~/Library/Application Support/KotoMigration/P6/`，进入以下任一子目录执行 `shasum -a 256 -c SHA256SUMS`。两个目录内均保存本轮对应的 `1/KotoMac.zip`、`2/KotoMac.zip` 和 `KotoMac-arm64.dmg`，仅供本机验证。

- `20261216-3b6be1f/` 内 `revision`、`platform.log`、`build.log` 记录源码、环境和完整构建。两份 `macho.log` 位于版本子目录。两包 ZIP 解压后复验深层签名，ASAR 与制包原件逐字节相同，见 `archive.log`。查看 `production.log`、`assess.log` 确认生产阻断，查看 `offline.log`、`regression.log`、`store.log`、`typecheck.log` 核对演练与测试。
- `20261216-3bc2f97/` 为同日[初验](https://github.com/youranreus/Koto/tree/3bc2f9797444c7f72e5c575fbcfe3b973819a2c6)。当时逐步构建，筛选可执行文件和原生库验签，核对合成 JSON，另跑 48 项测试。已验证下载、无旧版、验签失败、取消、超时、交换后模拟启动失败恢复和兼容更新。未覆盖新版全量扫描、实际临时存储和独立恢复事务。两包 CDHash 分别为 `df61d2f08aa9d85c46334f56f491693342c1c72b`、`01452857f5d84a5367aad2c2855bc79b26f94e8b`，DMG 的 SHA-256 为 `dc83ab9c0cef2d61507aeb8c4cd7403f160ab26f2d3cf323c3fbcbc444a226fe`。生产检查同样因未公证被拒。以归档的旧脚本和日志为准。

## 复跑

从含脚本的源码根目录开始，使用已有的非交互式 Developer ID Application 签名身份。仅在新检出运行，确认本地缓存完整。不要安装、分发或启动这些样本。

```sh
set -eo pipefail
work="$(mktemp -d /private/tmp/koto-update.XXXXXXXX)"
git clone --no-hardlinks . "$work"
cd "$work"
pnpm install --offline --frozen-lockfile
npm_config_offline=true bash deploy/scripts/build-update-fixtures.sh 2>&1 | tee .git/build.log
node tests/desktop-update-signed.ts --offline 2>&1 | tee .git/p6/offline.log
pnpm exec vitest run apps/desktop/src/service-settings.test.ts apps/desktop/src/update*.test.ts
pnpm exec vitest run tests/desktop-update-data.test.ts
pnpm exec tsc --noEmit -p tsconfig.json
node tests/desktop-update-signed.ts --production 2>&1 | tee .git/p6/production.log
```

末条命令先调用 bundleInspector 和 verifyImage，任一拒绝均非零退出。本次退出码 1，离线结果不能放行。

## 附录 · b238abd 签名准备复验

2026-12-16，[b238abd](https://github.com/youranreus/Koto/commit/b238abd7de076631edfb73ed248b2e383adc091f) 仅补充[正式签名准备与拒绝检查](../release/desktop-signing.md)。本轮未复跑 `30c137d` 的更新和恢复事务，未执行正式时间戳签名、公证、安装或发布。[P6 判定](p6-release.md)不变，**禁止发布**。

- 从 `30c137d` 归档解出两份旧样本，均通过本地验签。每包在生产检查和详细复查中均被 Gatekeeper 拒绝，退出码均为 3，详细结果为 `source=Unnotarized Developer ID`。两次 `expectUnnotarized` 退出 0 表示准确识别了拒绝。原件 30 项及清单自身哈希前后一致。
- 另在私有检出离线重建 0.0.1 和 0.0.2。每包 18 个 Mach-O 均通过 arm64、签名和 Hardened Runtime 检查，仅 Claude 保留供应商时间戳。两包的 `signed` 检查均因主程序缺少时间戳退出 1。签名专项 11 项和根 TypeScript 检查通过。

本轮只归档脚本和日志，位于 `~/Library/Application Support/KotoMigration/P6/20261216-b238abd-signing/`。`SHA256SUMS` 的 25 项均匹配，清单自身 SHA-256 为 `e3e2f7bd8f751e771dd38208222df7c867d3fd8caa3485421230cd45cbbb998d`。
