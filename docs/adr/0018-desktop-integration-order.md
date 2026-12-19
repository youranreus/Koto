# 新版 Electron 通过日常使用验收后再退出 Swift 桌面端

> 更新：[ADR 0019](0019-local-checks-and-desktop-release.md) 取代本文的远端 CI 要求。

[原迁移计划](https://github.com/youranreus/Koto/issues/100) 把移除 KotoMac 排在首轮真实编码之前。为保留可用的日常客户端，开发期间让两端隔离共存，先在 Electron 验证真实编码与日常使用，用户亲验通过后再安排替换。此决策调整 [ADR 0016](0016-electron-macos-client.md) 的退出顺序，保留其签名、CI、iOS 独立验证和移除前二次确认要求。

新版桌面交互以 [Koto Design](https://github.com/youranreus/Koto/issues/130) 为准。复用验收通过的 React 组件和现有桌面业务能力，旧 Electron 界面仅供过渡期回退与行为核对，避免长期维护两套产品界面。
