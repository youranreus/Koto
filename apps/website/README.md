# Koto 官网

从仓库根目录执行 `pnpm install --frozen-lockfile`。运行 `pnpm --filter @koto/website dev` 开发。静态预览使用以下命令。

```sh
pnpm --filter @koto/website build
pnpm --filter @koto/website preview
```

访问 http://127.0.0.1:4178/ 。预览使用 Python 3。保留目录索引以及 Next 生成的 .txt 文件。无需 Node 服务、Hub 凭据或 API。Caddyfile 仅用于独立托管。

## 腾讯云 EdgeOne 发布

生产项目为 [koto-app](https://console.cloud.tencent.com/edgeone/pages/project/makers-xkn0vqxujksg)，加速区域为全球（含中国大陆），自定义域名为 koto-app.imouto.tech。采用直接上传，Git 推送不会触发发布。阿里云管理 DNS。

从仓库根目录执行构建后，确认 EdgeOne 国内站登录状态及目标工作空间。在发布时仅上传静态产物，压缩包根目录应直接包含 index.html。

```sh
pnpm dlx edgeone@1.7.15 whoami
archive_dir="$(mktemp -d)"
(cd apps/website/out && zip -qr "$archive_dir/koto-app.zip" . -x '*.DS_Store') &&
  pnpm dlx edgeone@1.7.15 makers deploy "$archive_dir/koto-app.zip" -n koto-app -a global -e production
```

## 维护内容

在 content 添加 MDX，在 app/library.js 登记栏目和文件名。二级标题使用唯一的纯文本，供目录定位。首页版本、更新日志和版本搜索共用 `public/updates/latest.json`。新版本由[桌面发布流程](../../docs/release/desktop.md)同步。独立上传官网前核对清单版本与 GitHub 最新正式版一致，防止整站部署覆盖新清单。

首页和指南的图片直接截自 Koto Dev 的 Electron 窗口。独立开发实例使用测试智能体和 Luma 示例项目，渲染视口为 1320 × 800，像素密度为 2 倍。default 展开变更审阅，approval 展示写入文件的权限请求，分别截取浅色和深色。暂不展示手机图片。更新图片时同步检查 assets/share.png。

截图统一位于 assets，首页、更新日志和 MDX 使用 Shot 组件。静态导入令图片网址随内容变化，避免新版本继续命中旧图缓存。

tools 截取 Koto Dev 编码工具设置，assistant 使用独立开发实例的示例会话数据展示跨项目进展。两者都由 Electron 渲染，分别提供浅色和深色截图。
