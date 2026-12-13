@preconcurrency import AVFoundation
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI
import UIKit

// MARK: - First-Launch Unpaired Onboarding View

struct KotoIOSOnboardingView: View {
    @Bindable var model: KotoIOSModel

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    VStack(alignment: .leading, spacing: 10) {
                        ZStack {
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                                .fill(KotoDesignTokens.accentColor.opacity(0.14))
                                .frame(width: 56, height: 56)
                            KotoIcon(.sparkles, size: KotoDesignTokens.Icon.Size.hero, color: KotoDesignTokens.accentColor)
                        }

                        Text("欢迎使用 Koto")
                            .font(.system(size: 26, weight: .bold))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                        Text("配对你的自建 Hub，随时随地与跨机个人大脑 Mind 对话、流转 Task 看板，并在移动端安全审批跨机派发。")
                            .font(KotoDesignTokens.Typography.body)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                    .padding(.top, 12)

                    KotoIOSPairingFormSection(model: model)

                    HStack(alignment: .top, spacing: 8) {
                        KotoIcon(.twoFactor, size: KotoDesignTokens.Icon.Size.sm, color: KotoDesignTokens.accentColor)
                            .padding(.top, 2)
                        Text("本设备凭证将独立存入本地 Keychain 并严格关闭 iCloud 钥匙串同步，可随时在 Hub 侧单独吊销。")
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                    .padding(12)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                    )
                }
                .padding(20)
            }
            .background(KotoDesignTokens.Colors.canvasBackground)
            .navigationBarHidden(true)
            .sheet(isPresented: $model.isQRScannerPresented) {
                KotoIOSQRCodeScannerSheet(
                    onScanned: { code in
                        model.handleScannedQRCode(code)
                    },
                    onCancel: {
                        model.isQRScannerPresented = false
                    }
                )
            }
        }
    }
}

// MARK: - Shared Hub Pairing Form (URI / Manual / Paste / QR Scan)

struct KotoIOSPairingFormSection: View {
    @Bindable var model: KotoIOSModel

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Picker("配对方式", selection: $model.pairingInputMode) {
                ForEach(KotoIOSPairingInputMode.allCases) { mode in
                    Text(mode.label).tag(mode)
                }
            }
            .pickerStyle(.segmented)

            if model.pairingInputMode == .uri {
                VStack(alignment: .leading, spacing: 8) {
                    Text("koto://enroll 深度链接")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    TextField(
                        "koto://enroll?hub=https://...&code=...&role=client",
                        text: $model.pairingURIDraft,
                        axis: .vertical
                    )
                    .font(.system(size: 13, design: .monospaced))
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .lineLimit(2...4)
                    .padding(10)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                            .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                    )

                    HStack(spacing: 10) {
                        Button {
                            if let clip = UIPasteboard.general.string {
                                model.pairingURIDraft = clip.trimmingCharacters(in: .whitespacesAndNewlines)
                                model.pairingErrorMessage = nil
                            }
                        } label: {
                            HStack(spacing: 5) {
                                KotoIcon(.clipboardPaste, size: KotoDesignTokens.Icon.Size.sm)
                                Text("从剪贴板粘贴")
                            }
                            .font(.system(size: 13, weight: .medium))
                        }
                        .buttonStyle(.bordered)

                        Button {
                            model.isQRScannerPresented = true
                        } label: {
                            HStack(spacing: 5) {
                                KotoIcon(.scanQr, size: KotoDesignTokens.Icon.Size.sm)
                                Text("扫码配对")
                            }
                            .font(.system(size: 13, weight: .medium))
                        }
                        .buttonStyle(.bordered)
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("自建 Hub 地址（HTTPS）")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        TextField("https://koto.example.com", text: $model.pairingHubURLDraft)
                            .font(.system(size: 14, design: .monospaced))
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .padding(10)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceElevated)
                            )
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        Text("一次性 Client 配对码（由 VPS `koto-hub` CLI 签发）")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        TextField("一次性配对码", text: $model.pairingCodeDraft)
                            .font(.system(size: 14, design: .monospaced))
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .padding(10)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceElevated)
                            )
                    }
                }
            }

            if let error = model.pairingErrorMessage, !error.isEmpty {
                HStack(spacing: 6) {
                    KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill, color: KotoDesignTokens.Colors.statusDanger)
                    Text(error)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                }
            }

            Button {
                model.enrollHubFromCurrentDraft()
            } label: {
                HStack(spacing: 8) {
                    if model.isEnrollingHub {
                        ProgressView()
                            .tint(.white)
                    }
                    Text(model.isEnrollingHub ? "正在配对 Hub…" : "配对并连接 Hub")
                        .font(.system(size: 15, weight: .semibold))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
            }
            .buttonStyle(.borderedProminent)
            .tint(KotoDesignTokens.accentColor)
            .disabled(model.isEnrollingHub)
        }
    }
}

// MARK: - Settings Sheet (Hub Connection, Lifecycle Diagnostics, Pairing & Unpair)

struct KotoIOSSettingsSheet: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let hubSummary = KotoHubConnectionPresentation.summary(for: model.store.hubConnectionState)

        NavigationStack {
            List {
                if let pendingURI = model.pendingDeepLinkEnrollURI {
                    Section("收到新的配对深度链接") {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("目标 Hub：\(pendingURI.hubURL.absoluteString)")
                                .font(.system(size: 13, design: .monospaced))
                            Text("确认后将替换本机当前 Hub 凭证并重新连接。")
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            HStack(spacing: 10) {
                                Button("取消") {
                                    model.pendingDeepLinkEnrollURI = nil
                                }
                                .buttonStyle(.bordered)
                                Button("确认替换并配对") {
                                    model.enrollHub(using: pendingURI)
                                }
                                .buttonStyle(.borderedProminent)
                                .tint(KotoDesignTokens.accentColor)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }

                Section("Hub 连接与移动端生命周期") {
                    HStack {
                        Text("连接状态")
                        Spacer()
                        HStack(spacing: 6) {
                            Circle()
                                .fill(hubSummary.tint)
                                .frame(width: 8, height: 8)
                            Text(hubSummary.label)
                                .foregroundStyle(hubSummary.tint)
                                .fontWeight(.semibold)
                        }
                    }

                    if let netPath = model.lifecycleController.networkPath {
                        HStack {
                            Text("当前网络")
                            Spacer()
                            Text(netPath.interfaceDisplayLabel)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        }
                    }

                    HStack {
                        Text("同步游标")
                        Spacer()
                        Text("hubSeq \(model.store.lastHubSeq)")
                            .font(.system(size: 13, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }

                    HStack {
                        Text("后台排空策略")
                        Spacer()
                        Text("切后台 10s 排空断连 · 回前台/切网即刻重连")
                            .font(.system(size: 12))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }

                    if model.store.isHubConfigured {
                        Button {
                            model.lifecycleController.triggerManualReconnect()
                        } label: {
                            KotoIconLabel("立即重连并增量追平", icon: .sync, size: KotoDesignTokens.Icon.Size.sm)
                        }
                    }
                }

                Section {
                    Toggle(
                        "开启审批推送通知",
                        isOn: Binding(
                            get: { model.apnsCoordinator.isPushEnabledByUser },
                            set: { model.setPushNotificationsEnabled($0) }
                        )
                    )
                    .disabled(!model.store.isHubConfigured || model.apnsCoordinator.isMutatingPushPreference)

                    HStack {
                        Text("系统通知权限")
                        Spacer()
                        Text(model.apnsCoordinator.authorizationStatus.displayLabel)
                            .foregroundStyle(
                                model.apnsCoordinator.authorizationStatus.isGranted
                                    ? KotoDesignTokens.Colors.statusOnline
                                    : KotoDesignTokens.Colors.textSecondary
                            )
                    }

                    HStack {
                        Text("Hub APNs 注册")
                        Spacer()
                        Text(model.apnsCoordinator.registrationStatus.displayLabel)
                            .font(.system(size: 12.5))
                            .foregroundStyle(apnsRegistrationTint)
                            .multilineTextAlignment(.trailing)
                    }

                    if model.store.isHubConfigured && model.apnsCoordinator.isPushEnabledByUser {
                        if model.apnsCoordinator.authorizationStatus == .notDetermined {
                            Button {
                                model.requestPushNotificationPermission()
                            } label: {
                                KotoIconLabel("申请远程通知权限", icon: .bellDot, size: KotoDesignTokens.Icon.Size.sm)
                            }
                        } else if model.apnsCoordinator.authorizationStatus == .denied {
                            Button {
                                model.openSystemNotificationSettings()
                            } label: {
                                KotoIconLabel("前往系统设置开启通知", icon: .settings, size: KotoDesignTokens.Icon.Size.sm)
                            }
                        }
                    }
                } header: {
                    Text("推送通知（APNs）")
                } footer: {
                    Text("仅推送待决审批（Dispatch Proposal 与 Runtime Request）。严守安全红线：锁屏通知仅提供「打开审阅」与「拒绝（1-RTT）」，批准写操作必须解锁进入端内审批 Sheet；未开启权限或 Hub 未配置 .p8 时自动优雅降级为端内实时审批。")
                        .font(.system(size: 11.5))
                }

                if let cred = model.store.hubCredential {
                    Section("本机独立凭证（Keychain 非 iCloud 同步）") {
                        LabeledContent("Hub 地址", value: cred.hubUrl)
                        LabeledContent("Device ID", value: cred.deviceId)
                        LabeledContent("凭证存储", value: "仅本设备 Keychain（禁用 iCloud 同步）")

                        Button(role: .destructive) {
                            model.isConfirmingUnpair = true
                        } label: {
                            KotoIconLabel("解绑 Hub 并清除本地凭证与缓存", icon: .unlink, size: KotoDesignTokens.Icon.Size.sm)
                        }
                    }
                } else {
                    Section("配对自建 Hub") {
                        KotoIOSPairingFormSection(model: model)
                            .padding(.vertical, 6)
                    }
                }

                if !model.machinePostureItems.isEmpty {
                    Section("已接入 Machine (\(model.machinePostureItems.count))") {
                        ForEach(model.machinePostureItems) { machine in
                            HStack {
                                Circle()
                                    .fill(machine.isPanicLocked ? KotoDesignTokens.Colors.statusDanger : machine.statusTint)
                                    .frame(width: 8, height: 8)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(machine.name)
                                        .font(.system(size: 14, weight: .medium))
                                    Text("\(machine.platformArchLabel) · 上限 \(machine.localCeilingLabel)")
                                        .font(.system(size: 11.5))
                                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                }
                                Spacer()
                                Text(machine.isPanicLocked ? "已熔断" : machine.statusLabel)
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(machine.isPanicLocked ? KotoDesignTokens.Colors.statusDanger : machine.statusTint)
                            }
                        }
                    }
                }
            }
            .navigationTitle("连接与设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("完成") { dismiss() }
                }
            }
            .alert("解绑自建 Hub", isPresented: $model.isConfirmingUnpair) {
                Button("取消", role: .cancel) {}
                Button("确认解绑", role: .destructive) {
                    model.unpairHub()
                }
            } message: {
                Text("将断开 Hub 连接、删除本机 Keychain 凭证并清空本地只读缓存。")
            }
            .sheet(isPresented: $model.isQRScannerPresented) {
                KotoIOSQRCodeScannerSheet(
                    onScanned: { code in
                        model.handleScannedQRCode(code)
                    },
                    onCancel: {
                        model.isQRScannerPresented = false
                    }
                )
            }
        }
    }

    private var apnsRegistrationTint: Color {
        switch model.apnsCoordinator.registrationStatus {
        case .registered(let apnsEnabledOnHub, _, _):
            return apnsEnabledOnHub ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusAttention
        case .registering:
            return KotoDesignTokens.accentColor
        case .permissionDenied, .degraded:
            return KotoDesignTokens.Colors.statusAttention
        case .unpaired, .disabledByUser, .permissionNotDetermined:
            return KotoDesignTokens.Colors.textSecondary
        }
    }
}

// MARK: - Panic Stop Emergency Kill-Switch Sheet

struct KotoIOSPanicStopSheet: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 8) {
                            KotoIcon(.shieldAlert, size: KotoDesignTokens.Icon.Size.lg, variant: .fill, color: KotoDesignTokens.Colors.statusDanger)
                            Text(model.store.isGlobalPanicActive ? "全局 Panic Stop 已激活" : "全局紧急熔断（Panic Stop）")
                                .font(.headline)
                        }

                        Text("触发后立即将所有已接入 Machine 锁回 `read-only`、批量作废全部待批 Dispatch Proposal，并强制中断所有由 Mind 发起的活跃 Coding Session。")
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                        if !model.store.isGlobalPanicActive {
                            TextField("熔断原因（可选）", text: $model.globalPanicReasonDraft)
                                .textFieldStyle(.roundedBorder)
                                .disabled(!model.store.isHubConnected || model.isMutatingGlobalPanic)

                            Button(role: .destructive) {
                                model.triggerGlobalPanicStop()
                            } label: {
                                HStack {
                                    if model.isMutatingGlobalPanic { ProgressView().tint(.white) }
                                    Text("立即触发全局 Panic Stop")
                                        .fontWeight(.semibold)
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(KotoDesignTokens.Colors.statusDanger)
                            .disabled(!model.store.isHubConnected || model.isMutatingGlobalPanic)
                        } else {
                            Button {
                                model.clearGlobalPanicStop()
                            } label: {
                                HStack {
                                    if model.isMutatingGlobalPanic { ProgressView() }
                                    Text("解除全局 Panic Stop 锁定")
                                        .fontWeight(.semibold)
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 6)
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(KotoDesignTokens.accentColor)
                            .disabled(!model.store.isHubConnected || model.isMutatingGlobalPanic)
                        }

                        if let error = model.panicActionErrorMessage, !error.isEmpty {
                            Text(error)
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        }
                    }
                    .padding(.vertical, 6)
                }

                if !model.machinePostureItems.isEmpty {
                    Section("单机熔断控制") {
                        ForEach(model.machinePostureItems) { machine in
                            let isBusy = model.inFlightPanicMachineIds.contains(machine.machineId)
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(machine.name)
                                        .font(.system(size: 14, weight: .semibold))
                                    Text(machine.isPanicLocked ? "已熔断锁定" : machine.statusLabel)
                                        .font(.system(size: 11.5))
                                        .foregroundStyle(machine.isPanicLocked ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.textSecondary)
                                }
                                Spacer()
                                if machine.isPanicLocked {
                                    Button("解除") {
                                        model.clearMachinePanicStop(machineId: machine.machineId)
                                    }
                                    .buttonStyle(.bordered)
                                    .disabled(!model.store.isHubConnected || isBusy || model.store.isGlobalPanicActive)
                                } else {
                                    Button("熔断", role: .destructive) {
                                        model.triggerMachinePanicStop(machineId: machine.machineId)
                                    }
                                    .buttonStyle(.bordered)
                                    .disabled(!model.store.isHubConnected || isBusy)
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Panic Stop")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
            }
        }
    }
}

// MARK: - QR Code Scanner Sheet (Proper Camera Permission & Simulator Fallback)

struct KotoIOSQRCodeScannerSheet: View {
    let onScanned: (String) -> Void
    let onCancel: () -> Void

    @State private var authorizationStatus: AVAuthorizationStatus = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var isRequestingPermission: Bool = false

    private var hasCameraHardware: Bool {
        AVCaptureDevice.default(for: .video) != nil
    }

    var body: some View {
        NavigationStack {
            Group {
                if !hasCameraHardware {
                    cameraStatusPlaceholder(
                        icon: .cameraOff,
                        title: "当前设备无可用相机",
                        message: "在 iOS 模拟器或无相机环境中，请返回使用「从剪贴板粘贴」或「手动输入」完成 Hub 配对。",
                        actionTitle: nil,
                        action: nil
                    )
                } else {
                    switch authorizationStatus {
                    case .authorized:
                        KotoIOSCameraQRPreview(onScanned: onScanned)
                            .ignoresSafeArea(edges: .bottom)

                    case .notDetermined:
                        VStack(spacing: 14) {
                            if isRequestingPermission {
                                ProgressView()
                                    .controlSize(.large)
                                Text("正在请求相机权限…")
                                    .font(KotoDesignTokens.Typography.bodyCompact)
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            } else {
                                cameraStatusPlaceholder(
                                    icon: .scan,
                                    title: "需要相机权限以扫描二维码",
                                    message: "授权后仅用于识别自建 Hub 签发的 koto://enroll 配对二维码。",
                                    actionTitle: "允许使用相机",
                                    action: {
                                        Task { await requestCameraAccessIfNeeded() }
                                    }
                                )
                            }
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(KotoDesignTokens.Colors.canvasBackground)

                    case .denied:
                        cameraStatusPlaceholder(
                            icon: .camera,
                            title: "未开启相机权限",
                            message: "请在系统「设置 → Koto → 相机」中开启权限后再扫码，或返回使用「从剪贴板粘贴」/「手动输入」完成配对。",
                            actionTitle: "前往系统设置开启权限",
                            action: openAppSettings
                        )

                    case .restricted:
                        cameraStatusPlaceholder(
                            icon: .shieldLock,
                            title: "相机访问受系统限制",
                            message: "当前设备受家长控制或设备管理策略限制，无法调用相机。请返回使用「从剪贴板粘贴」或「手动输入」完成配对。",
                            actionTitle: nil,
                            action: nil
                        )

                    @unknown default:
                        cameraStatusPlaceholder(
                            icon: .cameraOff,
                            title: "无法访问相机",
                            message: "请返回使用「从剪贴板粘贴」或「手动输入」完成 Hub 配对。",
                            actionTitle: nil,
                            action: nil
                        )
                    }
                }
            }
            .navigationTitle("扫描配对二维码")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("取消") { onCancel() }
                }
            }
            .task {
                await requestCameraAccessIfNeeded()
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in
                authorizationStatus = AVCaptureDevice.authorizationStatus(for: .video)
            }
        }
    }

    @MainActor
    private func requestCameraAccessIfNeeded() async {
        let current = AVCaptureDevice.authorizationStatus(for: .video)
        authorizationStatus = current
        guard hasCameraHardware, current == .notDetermined, !isRequestingPermission else { return }
        isRequestingPermission = true
        defer { isRequestingPermission = false }
        let granted = await AVCaptureDevice.requestAccess(for: .video)
        authorizationStatus = granted ? .authorized : AVCaptureDevice.authorizationStatus(for: .video)
    }

    private func openAppSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }

    private func cameraStatusPlaceholder(
        icon: KotoIconName,
        title: String,
        message: String,
        actionTitle: String?,
        action: (() -> Void)?
    ) -> some View {
        VStack(spacing: 14) {
            KotoIcon(icon, size: KotoDesignTokens.Icon.Size.hero, color: KotoDesignTokens.Colors.textTertiary)
            Text(title)
                .font(.headline)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            Text(message)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 28)
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .buttonStyle(.borderedProminent)
                    .tint(KotoDesignTokens.accentColor)
                    .padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(KotoDesignTokens.Colors.canvasBackground)
    }
}

private struct KotoIOSCameraQRPreview: UIViewControllerRepresentable {
    let onScanned: (String) -> Void

    func makeUIViewController(context: Context) -> QRScannerViewController {
        let vc = QRScannerViewController()
        vc.onScanned = onScanned
        return vc
    }

    func updateUIViewController(_ uiViewController: QRScannerViewController, context: Context) {}

    final class QRScannerViewController: UIViewController {
        var onScanned: ((String) -> Void)?
        private let captureSession = AVCaptureSession()
        private var previewLayer: AVCaptureVideoPreviewLayer?
        private let delegateProxy = MetadataDelegateProxy()
        private var hasDelivered = false

        private final class MetadataDelegateProxy: NSObject, AVCaptureMetadataOutputObjectsDelegate, @unchecked Sendable {
            var onCode: (@Sendable (String) -> Void)?

            func metadataOutput(
                _ output: AVCaptureMetadataOutput,
                didOutput metadataObjects: [AVMetadataObject],
                from connection: AVCaptureConnection
            ) {
                guard let readable = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
                      let value = readable.stringValue,
                      !value.isEmpty else {
                    return
                }
                onCode?(value)
            }
        }

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black

            guard let videoDevice = AVCaptureDevice.default(for: .video),
                  let videoInput = try? AVCaptureDeviceInput(device: videoDevice),
                  captureSession.canAddInput(videoInput) else {
                return
            }
            captureSession.addInput(videoInput)

            let metadataOutput = AVCaptureMetadataOutput()
            guard captureSession.canAddOutput(metadataOutput) else { return }
            captureSession.addOutput(metadataOutput)

            delegateProxy.onCode = { [weak self] value in
                Task { @MainActor [weak self] in
                    self?.handleDetectedCode(value)
                }
            }
            metadataOutput.setMetadataObjectsDelegate(delegateProxy, queue: .main)
            metadataOutput.metadataObjectTypes = [.qr]

            let layer = AVCaptureVideoPreviewLayer(session: captureSession)
            layer.videoGravity = .resizeAspectFill
            layer.frame = view.bounds
            view.layer.addSublayer(layer)
            self.previewLayer = layer
        }

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            previewLayer?.frame = view.bounds
        }

        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            let session = captureSession
            DispatchQueue.global(qos: .userInitiated).async {
                if !session.isRunning {
                    session.startRunning()
                }
            }
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            let session = captureSession
            DispatchQueue.global(qos: .userInitiated).async {
                if session.isRunning {
                    session.stopRunning()
                }
            }
        }

        private func handleDetectedCode(_ value: String) {
            guard !hasDelivered else { return }
            hasDelivered = true
            let session = captureSession
            DispatchQueue.global(qos: .userInitiated).async {
                session.stopRunning()
            }
            onScanned?(value)
        }
    }
}
