import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// `会话` (`多机实时监看`) tab skeleton for Issue #56 (full interactive Coding Session view,
/// Unified Diff, Session Settings sheet, and Handoff arrive in Issue #57).
/// Displays live synced / GRDB-cached Machine posture and Coding Sessions cleanly on solid surfaces.
struct KotoIOSSessionsTabView: View {
    @Bindable var model: KotoIOSModel

    var body: some View {
        let machines = model.machinePostureItems
        let sessions = model.store.sessions

        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                // Machines summary strip
                if !machines.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("已接入 Machine")
                            .font(KotoDesignTokens.Typography.sectionLabel)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(machines) { item in
                                    HStack(spacing: 7) {
                                        Circle()
                                            .fill(item.isPanicLocked ? KotoDesignTokens.Colors.statusDanger : item.statusTint)
                                            .frame(width: 7, height: 7)
                                        VStack(alignment: .leading, spacing: 1) {
                                            Text(item.name)
                                                .font(.system(size: 13, weight: .semibold))
                                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                            Text("\(item.statusLabel) · \(item.activeCodingSessionCount) 活跃会话")
                                                .font(.system(size: 11))
                                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                        }
                                    }
                                    .padding(.horizontal, 11)
                                    .padding(.vertical, 8)
                                    .background(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                            .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                                    )
                                }
                            }
                        }
                    }
                }

                // Coding Sessions directory
                VStack(alignment: .leading, spacing: 8) {
                    Text("跨机 Coding Sessions (\(sessions.count))")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    if sessions.isEmpty {
                        VStack(spacing: 8) {
                            Image(systemName: "laptopcomputer.and.iphone")
                                .font(.system(size: 28))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            Text("暂无跨机 Coding Session")
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text("在已接入 Hub 的 Machine 上创建会话后，此处将实时同步进度与状态。")
                                .font(KotoDesignTokens.Typography.bodyCompact)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 36)
                        .padding(.horizontal, 20)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                        )
                    } else {
                        LazyVStack(spacing: 0) {
                            ForEach(Array(sessions.enumerated()), id: \.element.sessionId) { idx, session in
                                sessionRow(session)
                                if idx < sessions.count - 1 {
                                    Divider()
                                        .overlay(KotoDesignTokens.Colors.borderSubtle)
                                        .padding(.leading, 14)
                                }
                            }
                        }
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                        )
                    }
                }
            }
            .padding(.top, model.store.isGlobalPanicActive || !model.store.isHubConnected ? 104 : 60)
            .padding(.horizontal, 16)
            .padding(.bottom, 20)
        }
        .refreshable {
            model.store.refreshDirectory()
        }
    }

    private func sessionRow(_ session: KotoCodingSession) -> some View {
        let isHighlighted = (model.highlightedSessionId == session.sessionId)
        let projectName = model.store.projectsById[session.projectId]?.name ?? session.projectId
        let machineName = model.store.machinesById[session.machineId]?.name ?? session.machineId

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                KotoHarnessBadge(harnessId: session.harnessId, showsLabel: false, iconSize: 16)
                Text(session.title)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                KotoSessionStatusBadge(
                    status: session.status,
                    pendingRuntimeRequestCount: session.pendingRuntimeRequestCount
                )
            }

            HStack(spacing: 6) {
                Text("\(projectName) · \(machineName)")
                    .font(.system(size: 12))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(1)

                if let branch = session.branch, !branch.isEmpty {
                    Text(branch)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                KotoSessionOriginBadge(origin: session.origin)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .background(isHighlighted ? KotoDesignTokens.accentColor.opacity(0.08) : Color.clear)
        .contentShape(Rectangle())
        .onTapGesture {
            model.highlightedSessionId = session.sessionId
            // Stage @koto:// reference shortcut for quick Mind follow-up
            let uri = KotoURIFormatter.session(
                machineId: session.machineId,
                projectId: session.projectId,
                sessionId: session.sessionId
            )
            model.showFeedback("已定位会话 \(uri)（详情与 Diff 监看将在下一切片提供）")
        }
    }
}
