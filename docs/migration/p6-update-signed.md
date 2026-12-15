# P6 · 两份签名样本的离线更新演练

2026-12-16，[#116](https://github.com/youranreus/Koto/issues/116) 按 [#97](https://github.com/youranreus/Koto/issues/97) 和 [#95](https://github.com/youranreus/Koto/issues/95#issuecomment-7729173736) 核对手动更新与恢复。**生产验收失败，禁止发布。** 两个应用与磁盘镜像经生产入口检查均被 Gatekeeper 拒绝。单独运行 `spctl --ignore-cache -vvv` 三次均为 `rejected`、`source=Unnotarized Developer ID`、退出码 3。未请求公证。

## 样本与验签

macOS 27.2.1（26B131）、arm64、Node 26.15.0、pnpm 12.29.0、Electron 45.7.0。基于 [3bc2f97](https://github.com/youranreus/Koto/tree/3bc2f9797444c7f72e5c575fbcfe3b973819a2c6)，分别改临时检出中的桌面包版本，独立构建和签名，共用同一份 Machine 1.0.0 载荷。版本号仅供测试。按 [P1](p1-native.md) 关闭时间戳。13.5 仅为构建候选下限。

| 版本 | 应用 CDHash | app.asar SHA-256 |
| --- | --- | --- |
| 0.0.1 | `df61d2f08aa9d85c46334f56f491693342c1c72b` | `5ef0b0bf197d06098b1423c4a7e594dca1a3139572d2b3240df62423a265a297` |
| 0.0.2 | `01452857f5d84a5367aad2c2855bc79b26f94e8b` | `4d1161640b3bc2d810bfb6431312e591538978b6ae01616f1b2ff7722bd85426` |

两包均满足 dev.koto.mac 的 Developer ID 要求和深度严格验签。每包核对 18 个 Mach-O 文件，包括 4 个 Helper、4 个框架、框架内工具和动态库、主程序、N-API 桥、Node、启动器与 Claude。均有 Hardened Runtime。Claude 保留供应商 Q6L2SF6YDW 签名，其余为 UT6A2M8G3J。内嵌 Node 加载原生桥成功。离线脚本独立比较服务文件、权限、链接、启动项及原生代码 CDHash，两份摘要相同。

## 操作、预期和实测

[演练脚本](../../tests/desktop-update-signed.ts) 的 `--offline` 只操作私有临时副本。与 `--production` 分开执行，未修改生产验签。下列各项符合表内预期。

| 输入 | 预期与实测 |
| --- | --- |
| 手动调用 downloadRelease，固定请求地址，由本地 Response 提供版本和真实签名 DMG | 拒绝下载只读一次元数据。确认后截断至 1024 字节，失败后目录为空。重试成功，前后 SHA-256 同为 `dc83ab9c0cef2d61507aeb8c4cd7403f160ab26f2d3cf323c3fbcbc444a226fe`，hdiutil verify 和严格验签通过 |
| 有候选包，无已安装版本 | installUpdate 提示停止并重新安装，未交换，未尝试 Swift |
| 破坏暂存副本的 app.asar | codesign 失败，未确认、未交换，原包复验通过 |
| 重新复制有效样本，拒绝安装 | 仅进入确认，未预检或交换 |
| 注入服务载荷变化和排空超时 | 确认后预检失败，未交换，保留原包 |
| 交换后模拟启动探测抛错 | 两次真实原子交换，恢复 0.0.1，调用恢复回调，未安排重启 |
| 确认安装兼容版本 | 无需停服，真实交换一次，模拟探测及重启安排完成。当前为 0.0.2，备份为 0.0.1 |

使用本机 Node 调用 exchangeBundles，按严格验签后的 CDHash 复核交换双方。各场景逐字节核对合成的会话、草稿与待确认记录。未挂载镜像，以免系统接管同身份应用。交换输入取自制镜时的源目录。下载源、用户确认、服务预检、启动与重启均为替身，未操作真实服务、会话数据库或安装路径。

另跑更新和服务设置的 5 份 Vitest 文件，48 项通过。[服务设置测试](../../apps/desktop/src/service-settings.test.ts) 在模拟连接上验证兼容更新无需连接、虚拟时钟 60 秒后取消排空且不注销、明确强停需单独确认。旧服务缺少预检能力的延期覆盖来自重置路径。未验证真实更新时旧服务延期、60 秒后恢复接单、强停、进程被杀或 PID 持续运行。仍需隔离 Mac 用公证包验收安装、权限与服务归属、手动界面和网络下载、禁止静默或 Hub 触发、真实重启与恢复及支持系统范围。

## 复跑和证据

本机临时证据在 `/private/tmp/koto116signed/.git/p6/`。查看 `revision`、`build.log`、`image.log`、`production.log`、`assess.log`、`offline.log`、`regression.log`。从该目录执行 `shasum -a 256 -c SHA256SUMS`。临时目录可能被系统回收。此次先逐步构建，之后将构建步骤整理为[脚本](../../deploy/scripts/build-update-fixtures.sh)，封装脚本仅检查了 Bash 语法。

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
node tests/desktop-update-signed.ts --production 2>&1 | tee .git/p6/production.log
```

末条命令独立调用 inspectBundle 和 verifyImage，任一拒绝均非零退出。本次退出码 1，离线结果不能放行。
