# P1 · 原生桥与签名载荷

[#99](https://github.com/youranreus/Koto/issues/99) 的部分复测，按 [#97](https://github.com/youranreus/Koto/issues/97) 和 [#89 逐项清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 区分命令行结果与桌面实操。2026-12-15，Apple Silicon，Xcode 27.3，冻结代码 2eb57c5 加本票改动。**未通过 P1 放行**。

## 重建和复测

在有同团队 Developer ID Application 签名身份的 Mac 上，从干净检出运行。签名身份通过环境变量指定。临时目录保存报告，复核后可以移走。测试包关闭时间戳，未公证，不能分发。

```sh
set -eo pipefail
: "${DEVELOPER_ID_APPLICATION:?需要 Developer ID Application 签名身份}"
out="$(mktemp -d)"
pnpm install --frozen-lockfile
pnpm --filter @koto/desktop typecheck
pnpm exec vitest run apps/desktop/src/native.test.ts
pnpm --filter @koto/desktop package:mac
pnpm --filter @koto/desktop smoke:package
MACOSX_DEPLOYMENT_TARGET=13.5 bash deploy/scripts/build-machine-payload.sh --output-dir "$out/payload"
bash deploy/scripts/sign-desktop.sh "$out/payload" 2>&1 | tee "$out/sign.log"
python3 apps/desktop/native/check-machine.py | tee "$out/machine.log"
```

构建模块使用当前 Node 的头文件，非标准安装可指定 NODE_INCLUDE_DIR。签名脚本只处理新打包的应用。重试需重新打包。首次复用 P0 载荷时发现启动器的最低系统版本默认跟随编译 SDK，实测 27.2。上面的命令显式指定目标，脚本检查主程序、框架、桥、Node 和启动器的最低版本。13.5 为本机 arm64 构建的候选下限，未在该系统实测，不能对外承诺支持。

## 审查前的开发构建

- Electron 45.7.0 的打包资源在独立测试宿主通过沙盒检查。实际签名包只做静态验签与独立载荷复测，没有打开同身份窗口。
- dev.koto.mac，koto 协议，dev.koto.machine 启动项。codesign 深度严格验证返回 valid on disk 和 satisfies its Designated Requirement。同团队 UT6A2M8G3J 在外层、4 个 Helper、4 个 Framework、桥、Node 和启动器均显示 0x10000(runtime)。第三方 Claude 可执行文件单独校验原签名。签名过程未使用 --deep 签名。
- 内嵌 Node 26.15.0 加载 Node-API 8 模块，NSWorkspace 实测枚举到 3 个去重后的浏览器标识。Main 的 10 项测试覆盖模块缺失、枚举失败、待批准、现有注册、未知状态、确认后归属变化、用户取消及重复注册拦截。探测异常显示未确定，浏览器列表降级为空；实际指定浏览器打开及默认浏览器回退待系统入口联验。
- 启动器单独复测。仅给子进程临时 HOME、KOTO_HOME 和同一 --base-dir，使用 --port 0、系统 PATH，禁止 shell 与工具探测。无 Hub 凭据。实测输出 `Machine 1.0.0 pid=38056 app-managed, duplicate=78, exit=0`。发现文件的启动器路径和 PID 与子进程一致，监听 127.0.0.1。第二实例被拒，首实例在运行且发现文件逐字节未变。只向本次创建的首实例发送 SIGTERM，退出后发现文件已移除。未调用停机 RPC。

| 文件 | minos | 本次签名构建 SHA-256 |
| --- | --- | --- |
| KotoMac | 13.0 | 9b9472b967b015074efd05cbf530603c8cd6aa0dc5e0a7edb6b08cb9ef2889f5 |
| Electron Framework | 13.0 | 1525d03ddf41f9dbd738b77bef0ea2e010a6578668ccb25234a6bce6198c90d4 |
| koto-native.node | 13.0 | 82bebb8991f91acea3bd86317b52d39905865163e91a51749065887c9e4cd879 |
| node | 13.5 | dc826a9cbd1b1603260d62eb748d4831274f18e930d8f05a03f154d1a0908e83 |
| koto-machine-launcher | 13.5 | 2c10ffcd096f58a2b3c7f10e42cadfef5aa85337e1e4aedf0a36ea9ee8259d3c |

## 集成与审查修复

- 集成提交 `620f539` 的报告、载荷和签名包保存在构建机 `~/Library/Application Support/KotoMigration/P1/20261215-3eb28ec/`。目录名指整合前基点，实际版本见 `revision`。在此目录运行 `shasum -a 256 -c SHA256SUMS`，19 项通过。签名 ZIP 的 SHA-256 为 `270c55279f54972d7c4778b3e54db21c60fb68b474dc01307f4e9afcbf11db9d`，解压复验通过。独立启动记录为 `Machine 1.0.0 pid=69498 app-managed, duplicate=78, exit=0`。
- 后续审查修复将打包和启动校验共用的要求收录在 `apps/desktop/native/signature.json`，新增启动环境和显式授权检查。上述两个旧包均不能验证修复。复测请用包含修复的新构建。
- Main 侧 25 项测试通过。启动前与用户确认后都检查当前进程和 launchd 的目录归属。仅接受账户默认主目录，拒绝自定义 `KOTO_HOME`，包括空串或纯空白。查询失败或授权前账户状态变化都会阻止操作。授权测试使用注入的替身，未向本机请求权限。

## 仅限隔离测试 Mac 的待验步骤

1. 使用没有日常安装的测试系统。/Applications 是系统共享目录，单独切换账户也不能覆盖现有应用。保留系统快照，确认当前账户无 .koto 目录、无外部服务、无启动注册和自定义 KOTO_HOME。不要删除旧数据以满足条件。
2. 安装到 /Applications/KotoMac.app，普通启动，记录实际状态和单实例窗口。普通启动只读探测，无注册动作。记录自动化、完全磁盘访问及浏览器数量。分别修改测试系统授权后重启复查，验证无弹窗探测及失败降级。
3. 在注册服务之前，保持系统「终端」已启动，完全退出 Koto。运行 `open /Applications/KotoMac.app --args --koto-test-automation`。先取消，确认没有系统授权弹窗。退出后重试，选择「请求授权」。Main 仅通过固定脚本查询终端窗口数，不在终端执行命令。确认系统请求者为 Koto，首次选择拒绝，再次普通启动并检查权限状态。若请求归属于其他应用、未弹出或探测未确定，记录失败并停止此项，不能记作通过。
4. 在系统设置的「隐私与安全性」中打开「自动化」，允许 Koto 控制终端。普通重启 Koto，核对静默读取结果。分别关闭和授予「完全磁盘访问权限」，每次完全退出再启动，记录探测结果及界面。以上操作只针对隔离测试系统，禁止重置日常账户权限。
5. 退出后在测试终端运行 `/Applications/KotoMac.app/Contents/MacOS/KotoMac --koto-test-register`，保留 Koto registration probe 一行。先取消，确认无服务。重试并明确同意，核对 enabled 或 requiresApproval。遇到 blocked、failed 或签名错误停止，不强制接管。
6. 用 `launchctl print gui/$(id -u)/dev.koto.machine` 在本地核对状态，只记录状态、路径和 PID，勿上传完整环境或发现文件。待批准时重复启动不得拉起新服务，批准后核对实际进程归属。退出窗口和应用后分别核对原 PID 仍存活，再次启动及重复传入参数均不得产生第二实例。恢复测试系统快照，保留脱敏记录。
