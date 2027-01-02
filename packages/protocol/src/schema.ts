import { z } from "zod";
import {
  apnsActivityAggregateStateSchema,
  apnsActivityPhaseSchema,
  apnsActivityRowKindSchema,
  apnsActivityRowSchema,
  apnsActivitySnapshotResultSchema,
  apnsApprovalNotificationPayloadSchema,
  apnsDeviceRegisterParamsSchema,
  apnsDeviceRegisterResultSchema,
  apnsDeviceRegistrationSchema,
  apnsDeviceUnregisterParamsSchema,
  apnsDeviceUnregisterResultSchema,
  apnsEnvironmentSchema,
  apnsLiveActivityRegisterParamsSchema,
  apnsLiveActivityRegisterResultSchema,
  apnsLiveActivityUnregisterParamsSchema,
  apnsLiveActivityUnregisterResultSchema,
  apnsNotificationPreferencesSchema,
  apnsPushActionSchema,
  apnsTurnNotificationEventKindSchema,
  apnsTurnNotificationPayloadSchema,
  apnsTurnNotificationSessionKindSchema,
  approvalKindSchema,
  approvalQuickDeclineOutcomeSchema,
  approvalQuickDeclineRequestSchema,
  approvalQuickDeclineResponseSchema,
  approvalSnapshotResponseSchema,
  approvalSnapshotStatusSchema,
} from "./apns.ts";
import {
  attachmentErrorResponseSchema,
  attachmentKindSchema,
  attachmentMetadataSchema,
  attachmentSourceSchema,
  attachmentStatusSchema,
  attachmentUploadResponseSchema,
} from "./attachment.ts";
import {
  diffViewModeSchema,
  gitDiffFileSummarySchema,
  gitFileActionSchema,
  gitFileScopeSchema,
  sessionDiffChunkParamsSchema,
  sessionDiffChunkResultSchema,
  sessionDiffPatchParamsSchema,
  sessionDiffPatchResultSchema,
  sessionDiffSummaryParamsSchema,
  sessionDiffSummaryResultSchema,
  sessionGitCheckoutParamsSchema,
  sessionGitCheckoutResultSchema,
  sessionGitCommitPushParamsSchema,
  sessionGitCommitPushResultSchema,
  sessionGitFileActionParamsSchema,
  sessionGitFileActionResultSchema,
} from "./diff.ts";
import {
  auditEventTypeSchema,
  auditLogEntrySchema,
  auditOutcomeSchema,
  auditSideSchema,
  dispatchAuthorizationModeSchema,
  dispatchEventTypeSchema,
  dispatchPolicyUpdatedPayloadSchema,
  dispatchProposalActionSchema,
  dispatchProposalCreatedPayloadSchema,
  dispatchProposalDecisionSchema,
  dispatchProposalExpiredPayloadSchema,
  dispatchProposalGetParamsSchema,
  dispatchProposalGetResultSchema,
  dispatchProposalListParamsSchema,
  dispatchProposalListResultSchema,
  dispatchProposalResolvedPayloadSchema,
  dispatchProposalRespondParamsSchema,
  dispatchProposalRespondResultSchema,
  dispatchProposalSchema,
  dispatchProposalStatusSchema,
  dispatchProposalWorkspaceSchema,
  dispatchWorkspaceTargetSchema,
  machinePolicyUpdateParamsSchema,
  machinePolicyUpdateResultSchema,
  mindDispatchMetadataSchema,
  mindDispatchOutcomeStatusSchema,
  panicClearedPayloadSchema,
  panicClearParamsSchema,
  panicClearResultSchema,
  panicLockStateSchema,
  panicMachineInterruptionSummarySchema,
  panicScopeSchema,
  panicSourceSchema,
  panicStatusParamsSchema,
  panicStatusResultSchema,
  panicTriggeredPayloadSchema,
  panicTriggerParamsSchema,
  panicTriggerResultSchema,
  projectPolicyUpdateParamsSchema,
  projectPolicyUpdateResultSchema,
  rpcActorKindSchema,
} from "./dispatch.ts";
import { interactionModeSchema } from "./enums.ts";
import { kotoErrorCodeSchema, kotoErrorSchema } from "./errors.ts";
import {
  ephemeralFrameSchema,
  eventFrameSchema,
  helloAckFrameSchema,
  helloFrameSchema,
  PROTOCOL_VERSION,
  protocolRoleSchema,
  reqFrameSchema,
  resFrameSchema,
  subFrameSchema,
  unsubFrameSchema,
  wireFrameSchema,
} from "./frames.ts";
import {
  contextCombinationSchema,
  contextWindowOptionSchema,
  harnessAccountInfoSchema,
  harnessAuthCancelParamsSchema,
  harnessAuthCancelResultSchema,
  harnessAuthLogoutParamsSchema,
  harnessAuthLogoutResultSchema,
  harnessAuthPollParamsSchema,
  harnessAuthPollResultSchema,
  harnessAuthSourceSchema,
  harnessAuthStartParamsSchema,
  harnessAuthStartResultSchema,
  harnessAuthStatusSchema,
  harnessCapabilitiesSchema,
  harnessCatalogEntrySchema,
  harnessCatalogGetParamsSchema,
  harnessCatalogGetResultSchema,
  harnessCatalogRefreshParamsSchema,
  harnessCatalogRefreshResultSchema,
  harnessCatalogSnapshotSchema,
  harnessCatalogUpdatedPayloadSchema,
  harnessConfigPatchSchema,
  harnessConfigRecordSchema,
  harnessCustomModelSchema,
  harnessIdSchema,
  harnessModelInfoSchema,
  harnessProbeStatusSchema,
  harnessSkillEntrySchema,
  harnessSkillScopeSchema,
  harnessSkillsListParamsSchema,
  harnessSkillsListResultSchema,
  harnessThinkingOptionSchema,
  subscriptionUsageParamsSchema,
  subscriptionUsageSchema,
  subscriptionWindowSchema,
} from "./harness.ts";
import {
  deviceStatusSchema,
  hubDeviceEnrolledPayloadSchema,
  hubDeviceSummarySchema,
  hubDirectorySnapshotSchema,
  hubEnrollIssueMachineParamsSchema,
  hubEnrollIssueMachineResultSchema,
  hubEnrollRequestSchema,
  hubEnrollResponseSchema,
  hubEventsSubscribeParamsSchema,
  hubEventTypeSchema,
  hubHealthStatusSchema,
  hubMachineProxyParamsSchema,
  hubMachineSyncBatchParamsSchema,
  hubMachineSyncBatchResultSchema,
  hubMachineSyncHelloParamsSchema,
  hubMachineSyncHelloResultSchema,
  hubMachinesListParamsSchema,
  hubMachinesListResultSchema,
  hubProjectsListParamsSchema,
  hubProjectsListResultSchema,
  hubRepoGroupSchema,
  hubResyncRequiredPayloadSchema,
  hubSearchHitKindSchema,
  hubSearchHitSchema,
  hubSearchParamsSchema,
  hubSearchResultSchema,
  hubSearchScopeSchema,
  hubSessionDiffSummaryParamsSchema,
  hubSessionDiffSummaryRecordSchema,
  hubSessionDiffSummaryResultSchema,
  hubSessionHandoffParamsSchema,
  hubSessionHandoffPreviewParamsSchema,
  hubSessionHandoffPreviewResultSchema,
  hubSessionHandoffResultSchema,
  hubSessionsListParamsSchema,
  hubSessionsListResultSchema,
  hubSessionTranscriptParamsSchema,
  hubSessionTranscriptResultSchema,
  hubStateSchema,
  hubStatusChangedPayloadSchema,
  hubStatusResultSchema,
  hubStatusSchema,
  hubSubscribeAckResultSchema,
  hubSubscribeModeSchema,
  hubSyncBatchPrioritySchema,
  hubTranscriptEntrySchema,
} from "./hub.ts";
import { jsonValueSchema } from "./json.ts";
import {
  kanbanBoardColumnSchema,
  kanbanBoardGetParamsSchema,
  kanbanBoardGetResultSchema,
  kanbanBoardSnapshotSchema,
  kanbanEventTypeSchema,
  kanbanTaskCommentAddParamsSchema,
  kanbanTaskCommentAddResultSchema,
  kanbanTaskCommentSchema,
  kanbanTaskCreateParamsSchema,
  kanbanTaskCreateResultSchema,
  kanbanTaskDeletedPayloadSchema,
  kanbanTaskDeleteParamsSchema,
  kanbanTaskDeleteResultSchema,
  kanbanTaskEventPayloadSchema,
  kanbanTaskGetParamsSchema,
  kanbanTaskGetResultSchema,
  kanbanTaskOpenMindSessionParamsSchema,
  kanbanTaskOpenMindSessionResultSchema,
  kanbanTaskPrioritySchema,
  kanbanTaskScheduleParamsSchema,
  kanbanTaskScheduleResultSchema,
  kanbanTaskSchema,
  kanbanTaskStatusSchema,
  kanbanTaskTransitionParamsSchema,
  kanbanTaskTransitionResultSchema,
  kanbanTaskUpdateParamsSchema,
  kanbanTaskUpdateResultSchema,
} from "./kanban.ts";
import {
  authorizationLevelSchema,
  daemonDiscoveryInfoSchema,
  daemonManagedBySchema,
  machineConfigGetResultSchema,
  machineConfigUpdateParamsSchema,
  machineConfigUpdateResultSchema,
  machineConfigViewSchema,
  machineDirectorySnapshotSchema,
  machineDrainBeginParamsSchema,
  machineDrainCancelParamsSchema,
  machineDrainCommitParamsSchema,
  machineDrainParamsSchema,
  machineDrainPreflightParamsSchema,
  machineDrainPreflightSchema,
  machineDrainResultSchema,
  machineDrainStatusSchema,
  machineEnrollParamsSchema,
  machineEnrollResultSchema,
  machineEphemeralEventTypeSchema,
  machineEventTypeSchema,
  machineFormFactorSchema,
  machineMetricsSnapshotSchema,
  machineMetricsSubscribeParamsSchema,
  machineMetricsSubscribeResultSchema,
  machineMetricsUnsubscribeResultSchema,
  machineShutdownParamsSchema,
  machineShutdownResultSchema,
  machineStateSchema,
  machineStatusChangedPayloadSchema,
  machineStatusResultSchema,
  machineStatusSchema,
  machineSubscribeAckResultSchema,
  machineSubscribeModeSchema,
  projectDirectoryEntrySchema,
  projectDirectoryListParamsSchema,
  projectDirectoryListResultSchema,
  projectFileChunkParamsSchema,
  projectFileChunkResultSchema,
  projectFileReadParamsSchema,
  projectFileReadResultSchema,
  projectFileSearchEntrySchema,
  projectFilesSearchParamsSchema,
  projectFilesSearchResultSchema,
  projectGitStatusEntrySchema,
  projectGitStatusParamsSchema,
  projectGitStatusResultSchema,
  projectImageThumbnailParamsSchema,
  projectImageThumbnailResultSchema,
  projectListResultSchema,
  projectQuickScriptSchema,
  projectRegisteredPayloadSchema,
  projectRegisterParamsSchema,
  projectRegisterResultSchema,
  projectRemovedPayloadSchema,
  projectRemoveParamsSchema,
  projectRemoveResultSchema,
  projectSchema,
  projectScriptRunParamsSchema,
  projectScriptRunResultSchema,
  projectScriptsUpdateParamsSchema,
  projectScriptsUpdateResultSchema,
  projectSearchCancelParamsSchema,
  projectSearchMatchSchema,
  projectSearchParamsSchema,
  projectSearchResultSchema,
  projectUpdatedPayloadSchema,
  projectUpdateParamsSchema,
  projectUpdateResultSchema,
  resyncReasonSchema,
  resyncRequiredPayloadSchema,
  runtimeModeSchema,
} from "./machine.ts";
import {
  htmlSnapshotReferenceSchema,
  mindAdmissionStatusSchema,
  mindApprovalListResultSchema,
  mindContextReferenceInputSchema,
  mindContextReferenceKindSchema,
  mindEphemeralEventTypeSchema,
  mindMessageAssistantPayloadSchema,
  mindMessageDeltaPayloadSchema,
  mindMessageRoleSchema,
  mindMessageSchema,
  mindMessageUserPayloadSchema,
  mindPinnedFocusItemSchema,
  mindPromptResolveUnknownParamsSchema,
  mindPromptResolveUnknownResultSchema,
  mindQuestionDecisionSchema,
  mindQuestionResponseSchema,
  mindReasoningDeltaPayloadSchema,
  mindReferenceSourceSchema,
  mindResolvedReferenceSchema,
  mindSessionCreateParamsSchema,
  mindSessionCreateResultSchema,
  mindSessionDeletedPayloadSchema,
  mindSessionDeleteParamsSchema,
  mindSessionDeleteResultSchema,
  mindSessionEventTypeSchema,
  mindSessionGetParamsSchema,
  mindSessionGetResultSchema,
  mindSessionInterruptParamsSchema,
  mindSessionInterruptResultSchema,
  mindSessionListParamsSchema,
  mindSessionListResultSchema,
  mindSessionPinAddParamsSchema,
  mindSessionPinAddResultSchema,
  mindSessionPinListParamsSchema,
  mindSessionPinListResultSchema,
  mindSessionPinRemoveParamsSchema,
  mindSessionPinRemoveResultSchema,
  mindSessionPinSetParamsSchema,
  mindSessionPinSetResultSchema,
  mindSessionPinsUpdatedPayloadSchema,
  mindSessionReceiptParamsSchema,
  mindSessionReceiptResultSchema,
  mindSessionRenameParamsSchema,
  mindSessionRenameResultSchema,
  mindSessionSchema,
  mindSessionSendParamsSchema,
  mindSessionSendResultSchema,
  mindSessionStatusSchema,
  mindSessionUpdatedPayloadSchema,
  mindTaskLinkSchema,
  mindToolProgressPayloadSchema,
  mindTurnCompletedPayloadSchema,
  mindTurnStatusSchema,
  mindTurnUnknownPayloadSchema,
  mindUnknownTurnSchema,
} from "./mind.ts";
import {
  mindAvatarDesignSchema,
  mindAvatarSchema,
  mindAvatarUploadSchema,
  mindBindingDisconnectParamsSchema,
  mindBindingPairResultSchema,
  mindBindingStatusSchema,
  mindBindingUpdateParamsSchema,
  mindGrantSchema,
} from "./mind-binding.ts";
import {
  mindApprovalDecisionSchema,
  mindApprovalListParamsSchema,
  mindApprovalRespondParamsSchema,
  mindApprovalRespondResultSchema,
  mindApprovalSchema,
  mindApprovalStatusSchema,
  mindApprovalUpdatedPayloadSchema,
  mindSendModeSchema,
  mindSkillListParamsSchema,
  mindSkillListResultSchema,
  mindSkillSchema,
} from "./mind-chat.ts";
import {
  hubPtyAttachParamsSchema,
  hubPtySpawnParamsSchema,
  ptyAttachParamsSchema,
  ptyCloseParamsSchema,
  ptyCloseReasonSchema,
  ptyCloseResultSchema,
  ptyEventTypeSchema,
  ptyExitedPayloadSchema,
  ptyResizeParamsSchema,
  ptyResizeResultSchema,
  ptySpawnParamsSchema,
  ptySpawnResultSchema,
} from "./pty.ts";
import {
  codingSessionSchema,
  codingSessionStatusSchema,
  contextCompactionStatusSchema,
  contextCompactionTriggerSchema,
  diffFileStatusSchema,
  generationSpeedSchema,
  handoffBriefSchema,
  handoffSourceSummarySchema,
  handoffTranscriptEntrySchema,
  handoffTranscriptRoleSchema,
  handoffWorkspaceSummarySchema,
  planStepStatusSchema,
  promptDeliveryModeSchema,
  replyImageRefSchema,
  runtimeRequestDecisionSchema,
  runtimeRequestKindSchema,
  runtimeRequestOptionSchema,
  runtimeRequestSchema,
  runtimeRequestStatusSchema,
  sessionAssistantMessagePayloadSchema,
  sessionCancelParamsSchema,
  sessionCancelResultSchema,
  sessionCompactParamsSchema,
  sessionCompactResultSchema,
  sessionContextCompactionPayloadSchema,
  sessionCreatedPayloadSchema,
  sessionCreateParamsSchema,
  sessionCreateResultSchema,
  sessionCreationGetParamsSchema,
  sessionCreationGetResultSchema,
  sessionDeletedPayloadSchema,
  sessionDeleteParamsSchema,
  sessionDeleteResultSchema,
  sessionDiffFileSummarySchema,
  sessionDiffUpdatedPayloadSchema,
  sessionEphemeralEventTypeSchema,
  sessionEventsPageParamsSchema,
  sessionEventsPageResultSchema,
  sessionEventTypeSchema,
  sessionGetParamsSchema,
  sessionGetResultSchema,
  sessionHandoffParamsSchema,
  sessionHandoffPreviewParamsSchema,
  sessionHandoffPreviewResultSchema,
  sessionHandoffReceivedPayloadSchema,
  sessionHandoffReceiveParamsSchema,
  sessionHandoffResultSchema,
  sessionHarnessLifecyclePayloadSchema,
  sessionListParamsSchema,
  sessionListResultSchema,
  sessionOriginSchema,
  sessionPlanStepSchema,
  sessionPlanUpdatedPayloadSchema,
  sessionPromptParamsSchema,
  sessionPromptResultSchema,
  sessionQuotaTelemetrySchema,
  sessionRateLimitWindowSchema,
  sessionRenameParamsSchema,
  sessionRenameResultSchema,
  sessionReopenParamsSchema,
  sessionReopenResultSchema,
  sessionResyncRequiredPayloadSchema,
  sessionRuntimeRequestCreatedPayloadSchema,
  sessionRuntimeRequestListParamsSchema,
  sessionRuntimeRequestListResultSchema,
  sessionRuntimeRequestResolvedPayloadSchema,
  sessionRuntimeRequestRespondParamsSchema,
  sessionRuntimeRequestRespondResultSchema,
  sessionSettleParamsSchema,
  sessionSettleResultSchema,
  sessionSnapshotParamsSchema,
  sessionSnapshotSchema,
  sessionStrategyUpdatedPayloadSchema,
  sessionStrategyUpdateParamsSchema,
  sessionStrategyUpdateResultSchema,
  sessionSubscribeAckResultSchema,
  sessionTelemetryUpdatedPayloadSchema,
  sessionThinkingPayloadSchema,
  sessionTokenUsageSchema,
  sessionToolCallPayloadSchema,
  sessionTurnEndedPayloadSchema,
  sessionTurnQueuedPayloadSchema,
  sessionTurnSchema,
  sessionTurnStartedPayloadSchema,
  sessionTurnUpdatedPayloadSchema,
  sessionTurnUpdateParamsSchema,
  sessionTurnUpdateResultSchema,
  sessionUpdatedPayloadSchema,
  sessionUserMessagePayloadSchema,
  sideChatContext,
  sideChatOrigin,
  sideChatSchema,
  timelineMessageSchema,
  toolCallStatusSchema,
  toolCallSummarySchema,
  turnDraftSnapshotPayloadSchema,
  turnStatusSchema,
  turnStreamDeltaPayloadSchema,
  turnToolCallDeltaPayloadSchema,
} from "./session.ts";
import { enrollRoleSchema } from "./uri.ts";
import {
  gitBranchInfoSchema,
  managedWorktreeSchema,
  projectBranchesListParamsSchema,
  projectBranchesListResultSchema,
  sessionCreateWorktreeSpecSchema,
  worktreeCreatedPayloadSchema,
  worktreeCreateParamsSchema,
  worktreeCreateResultSchema,
  worktreeListParamsSchema,
  worktreeListResultSchema,
  worktreeRemovedPayloadSchema,
  worktreeRemoveParamsSchema,
  worktreeRemoveResultSchema,
  worktreeStatusSchema,
} from "./worktree.ts";

export function buildProtocolJsonSchema(): Record<string, unknown> {
  const registry = z.registry<{ id: string }>();

  registry.add(jsonValueSchema, { id: "JsonValue" });
  registry.add(protocolRoleSchema, { id: "ProtocolRole" });
  registry.add(enrollRoleSchema, { id: "EnrollRole" });
  registry.add(authorizationLevelSchema, { id: "AuthorizationLevel" });
  registry.add(runtimeModeSchema, { id: "RuntimeMode" });
  registry.add(machineStatusSchema, { id: "MachineStatus" });
  registry.add(machineSubscribeModeSchema, { id: "MachineSubscribeMode" });
  registry.add(resyncReasonSchema, { id: "ResyncReason" });
  registry.add(machineEventTypeSchema, { id: "MachineEventType" });
  registry.add(machineEphemeralEventTypeSchema, { id: "MachineEphemeralEventType" });
  registry.add(projectQuickScriptSchema, { id: "ProjectQuickScript" });
  registry.add(kotoErrorCodeSchema, { id: "KotoErrorCode" });
  registry.add(kotoErrorSchema, { id: "KotoError" });
  registry.add(helloFrameSchema, { id: "HelloFrame" });
  registry.add(helloAckFrameSchema, { id: "HelloAckFrame" });
  registry.add(reqFrameSchema, { id: "ReqFrame" });
  registry.add(resFrameSchema, { id: "ResFrame" });
  registry.add(subFrameSchema, { id: "SubFrame" });
  registry.add(unsubFrameSchema, { id: "UnsubFrame" });
  registry.add(eventFrameSchema, { id: "EventFrame" });
  registry.add(ephemeralFrameSchema, { id: "EphemeralFrame" });
  registry.add(wireFrameSchema, { id: "WireFrame" });
  registry.add(machineFormFactorSchema, { id: "MachineFormFactor" });
  registry.add(machineStateSchema, { id: "MachineState" });
  registry.add(projectSchema, { id: "Project" });
  registry.add(machineDirectorySnapshotSchema, { id: "MachineDirectorySnapshot" });
  registry.add(resyncRequiredPayloadSchema, { id: "ResyncRequiredPayload" });
  registry.add(daemonManagedBySchema, { id: "DaemonManagedBy" });
  registry.add(daemonDiscoveryInfoSchema, { id: "DaemonDiscoveryInfo" });
  registry.add(machineEnrollParamsSchema, { id: "MachineEnrollParams" });
  registry.add(machineEnrollResultSchema, { id: "MachineEnrollResult" });
  registry.add(machineDrainBeginParamsSchema, { id: "MachineDrainBeginParams" });
  registry.add(machineDrainCancelParamsSchema, { id: "MachineDrainCancelParams" });
  registry.add(machineDrainCommitParamsSchema, { id: "MachineDrainCommitParams" });
  registry.add(machineDrainParamsSchema, { id: "MachineDrainParams" });
  registry.add(machineDrainPreflightParamsSchema, { id: "MachineDrainPreflightParams" });
  registry.add(machineDrainPreflightSchema, { id: "MachineDrainPreflight" });
  registry.add(machineDrainResultSchema, { id: "MachineDrainResult" });
  registry.add(machineDrainStatusSchema, { id: "MachineDrainStatus" });
  registry.add(machineShutdownParamsSchema, { id: "MachineShutdownParams" });
  registry.add(machineShutdownResultSchema, { id: "MachineShutdownResult" });
  registry.add(projectRegisteredPayloadSchema, { id: "ProjectRegisteredPayload" });
  registry.add(projectUpdatedPayloadSchema, { id: "ProjectUpdatedPayload" });
  registry.add(projectRemovedPayloadSchema, { id: "ProjectRemovedPayload" });
  registry.add(machineStatusChangedPayloadSchema, { id: "MachineStatusChangedPayload" });
  registry.add(projectRegisterParamsSchema, { id: "ProjectRegisterParams" });
  registry.add(projectRegisterResultSchema, { id: "ProjectRegisterResult" });
  registry.add(projectUpdateParamsSchema, { id: "ProjectUpdateParams" });
  registry.add(projectUpdateResultSchema, { id: "ProjectUpdateResult" });
  registry.add(projectListResultSchema, { id: "ProjectListResult" });
  registry.add(projectRemoveParamsSchema, { id: "ProjectRemoveParams" });
  registry.add(projectRemoveResultSchema, { id: "ProjectRemoveResult" });
  registry.add(machineStatusResultSchema, { id: "MachineStatusResult" });
  registry.add(machineConfigViewSchema, { id: "MachineConfigView" });
  registry.add(machineConfigGetResultSchema, { id: "MachineConfigGetResult" });
  registry.add(machineConfigUpdateParamsSchema, { id: "MachineConfigUpdateParams" });
  registry.add(machineConfigUpdateResultSchema, { id: "MachineConfigUpdateResult" });
  registry.add(machineSubscribeAckResultSchema, { id: "MachineSubscribeAckResult" });
  registry.add(projectScriptsUpdateParamsSchema, { id: "ProjectScriptsUpdateParams" });
  registry.add(projectScriptsUpdateResultSchema, { id: "ProjectScriptsUpdateResult" });
  registry.add(projectScriptRunParamsSchema, { id: "ProjectScriptRunParams" });
  registry.add(projectScriptRunResultSchema, { id: "ProjectScriptRunResult" });
  registry.add(machineMetricsSnapshotSchema, { id: "MachineMetricsSnapshot" });
  registry.add(machineMetricsSubscribeParamsSchema, { id: "MachineMetricsSubscribeParams" });
  registry.add(machineMetricsSubscribeResultSchema, { id: "MachineMetricsSubscribeResult" });
  registry.add(machineMetricsUnsubscribeResultSchema, { id: "MachineMetricsUnsubscribeResult" });
  registry.add(projectDirectoryEntrySchema, { id: "ProjectDirectoryEntry" });
  registry.add(projectSearchCancelParamsSchema, { id: "ProjectSearchCancelParams" });
  registry.add(projectSearchParamsSchema, { id: "ProjectSearchParams" });
  registry.add(projectSearchMatchSchema, { id: "ProjectSearchMatch" });
  registry.add(projectSearchResultSchema, { id: "ProjectSearchResult" });
  registry.add(projectDirectoryListParamsSchema, { id: "ProjectDirectoryListParams" });
  registry.add(projectDirectoryListResultSchema, { id: "ProjectDirectoryListResult" });
  registry.add(projectFileChunkParamsSchema, { id: "ProjectFileChunkParams" });
  registry.add(projectFileChunkResultSchema, { id: "ProjectFileChunkResult" });
  registry.add(projectFileReadParamsSchema, { id: "ProjectFileReadParams" });
  registry.add(projectFileReadResultSchema, { id: "ProjectFileReadResult" });
  registry.add(projectFileSearchEntrySchema, { id: "ProjectFileSearchEntry" });
  registry.add(projectFilesSearchParamsSchema, { id: "ProjectFilesSearchParams" });
  registry.add(projectFilesSearchResultSchema, { id: "ProjectFilesSearchResult" });
  registry.add(projectImageThumbnailParamsSchema, { id: "ProjectImageThumbnailParams" });
  registry.add(projectImageThumbnailResultSchema, { id: "ProjectImageThumbnailResult" });
  registry.add(projectGitStatusEntrySchema, { id: "ProjectGitStatusEntry" });
  registry.add(projectGitStatusParamsSchema, { id: "ProjectGitStatusParams" });
  registry.add(projectGitStatusResultSchema, { id: "ProjectGitStatusResult" });
  registry.add(interactionModeSchema, { id: "InteractionMode" });
  registry.add(harnessIdSchema, { id: "HarnessId" });
  registry.add(harnessProbeStatusSchema, { id: "HarnessProbeStatus" });
  registry.add(harnessAuthSourceSchema, { id: "HarnessAuthSource" });
  registry.add(harnessAuthStatusSchema, { id: "HarnessAuthStatus" });
  registry.add(harnessAuthStartParamsSchema, { id: "HarnessAuthStartParams" });
  registry.add(harnessAuthStartResultSchema, { id: "HarnessAuthStartResult" });
  registry.add(harnessAuthPollParamsSchema, { id: "HarnessAuthPollParams" });
  registry.add(harnessAuthPollResultSchema, { id: "HarnessAuthPollResult" });
  registry.add(harnessAuthCancelParamsSchema, { id: "HarnessAuthCancelParams" });
  registry.add(harnessAuthCancelResultSchema, { id: "HarnessAuthCancelResult" });
  registry.add(harnessAuthLogoutParamsSchema, { id: "HarnessAuthLogoutParams" });
  registry.add(harnessAuthLogoutResultSchema, { id: "HarnessAuthLogoutResult" });
  registry.add(contextCombinationSchema, { id: "ContextCombination" });
  registry.add(contextWindowOptionSchema, { id: "ContextWindowOption" });
  registry.add(harnessThinkingOptionSchema, { id: "HarnessThinkingOption" });
  registry.add(harnessModelInfoSchema, { id: "HarnessModelInfo" });
  registry.add(harnessAccountInfoSchema, { id: "HarnessAccountInfo" });
  registry.add(harnessCustomModelSchema, { id: "HarnessCustomModel" });
  registry.add(harnessConfigRecordSchema, { id: "HarnessConfigRecord" });
  registry.add(harnessConfigPatchSchema, { id: "HarnessConfigPatch" });
  registry.add(harnessCatalogEntrySchema, { id: "HarnessCatalogEntry" });
  registry.add(harnessCatalogSnapshotSchema, { id: "HarnessCatalogSnapshot" });
  registry.add(harnessCatalogUpdatedPayloadSchema, { id: "HarnessCatalogUpdatedPayload" });
  registry.add(harnessCatalogGetParamsSchema, { id: "HarnessCatalogGetParams" });
  registry.add(harnessCatalogGetResultSchema, { id: "HarnessCatalogGetResult" });
  registry.add(harnessCatalogRefreshParamsSchema, { id: "HarnessCatalogRefreshParams" });
  registry.add(harnessCatalogRefreshResultSchema, { id: "HarnessCatalogRefreshResult" });
  registry.add(harnessSkillScopeSchema, { id: "HarnessSkillScope" });
  registry.add(harnessSkillEntrySchema, { id: "HarnessSkillEntry" });
  registry.add(harnessSkillsListParamsSchema, { id: "HarnessSkillsListParams" });
  registry.add(harnessSkillsListResultSchema, { id: "HarnessSkillsListResult" });
  registry.add(subscriptionUsageParamsSchema, { id: "SubscriptionUsageParams" });
  registry.add(subscriptionWindowSchema, { id: "SubscriptionWindow" });
  registry.add(subscriptionUsageSchema, { id: "SubscriptionUsage" });
  registry.add(sideChatContext, { id: "SideChatContext" });
  registry.add(sideChatOrigin, { id: "SideChatOrigin" });
  registry.add(sideChatSchema, { id: "SideChat" });
  registry.add(sessionOriginSchema, { id: "SessionOrigin" });
  registry.add(codingSessionStatusSchema, { id: "CodingSessionStatus" });
  registry.add(turnStatusSchema, { id: "TurnStatus" });
  registry.add(toolCallStatusSchema, { id: "ToolCallStatus" });
  registry.add(runtimeRequestKindSchema, { id: "RuntimeRequestKind" });
  registry.add(runtimeRequestStatusSchema, { id: "RuntimeRequestStatus" });
  registry.add(runtimeRequestDecisionSchema, { id: "RuntimeRequestDecision" });
  registry.add(sessionEventTypeSchema, { id: "SessionEventType" });
  registry.add(planStepStatusSchema, { id: "PlanStepStatus" });
  registry.add(contextCompactionStatusSchema, { id: "ContextCompactionStatus" });
  registry.add(contextCompactionTriggerSchema, { id: "ContextCompactionTrigger" });
  registry.add(promptDeliveryModeSchema, { id: "PromptDeliveryMode" });
  registry.add(diffFileStatusSchema, { id: "DiffFileStatus" });
  registry.add(handoffTranscriptRoleSchema, { id: "HandoffTranscriptRole" });
  registry.add(sessionEphemeralEventTypeSchema, { id: "SessionEphemeralEventType" });
  registry.add(harnessCapabilitiesSchema, { id: "HarnessCapabilities" });
  registry.add(handoffSourceSummarySchema, { id: "HandoffSourceSummary" });
  registry.add(codingSessionSchema, { id: "CodingSession" });
  registry.add(sessionTurnSchema, { id: "SessionTurn" });
  registry.add(toolCallSummarySchema, { id: "ToolCallSummary" });
  registry.add(runtimeRequestOptionSchema, { id: "RuntimeRequestOption" });
  registry.add(runtimeRequestSchema, { id: "RuntimeRequest" });
  registry.add(timelineMessageSchema, { id: "TimelineMessage" });
  registry.add(turnDraftSnapshotPayloadSchema, { id: "TurnDraftSnapshotPayload" });
  registry.add(turnStreamDeltaPayloadSchema, { id: "TurnStreamDeltaPayload" });
  registry.add(turnToolCallDeltaPayloadSchema, { id: "TurnToolCallDeltaPayload" });
  registry.add(sessionCreatedPayloadSchema, { id: "SessionCreatedPayload" });
  registry.add(sessionUpdatedPayloadSchema, { id: "SessionUpdatedPayload" });
  registry.add(sessionDeletedPayloadSchema, { id: "SessionDeletedPayload" });
  registry.add(sessionTurnQueuedPayloadSchema, { id: "SessionTurnQueuedPayload" });
  registry.add(sessionTurnUpdatedPayloadSchema, { id: "SessionTurnUpdatedPayload" });
  registry.add(sessionTurnStartedPayloadSchema, { id: "SessionTurnStartedPayload" });
  registry.add(sessionUserMessagePayloadSchema, { id: "SessionUserMessagePayload" });
  registry.add(replyImageRefSchema, { id: "ReplyImageRef" });
  registry.add(sessionAssistantMessagePayloadSchema, { id: "SessionAssistantMessagePayload" });
  registry.add(sessionThinkingPayloadSchema, { id: "SessionThinkingPayload" });
  registry.add(sessionToolCallPayloadSchema, { id: "SessionToolCallPayload" });
  registry.add(sessionPlanStepSchema, { id: "SessionPlanStep" });
  registry.add(sessionPlanUpdatedPayloadSchema, { id: "SessionPlanUpdatedPayload" });
  registry.add(sessionContextCompactionPayloadSchema, { id: "SessionContextCompactionPayload" });
  registry.add(sessionTokenUsageSchema, { id: "SessionTokenUsage" });
  registry.add(sessionRateLimitWindowSchema, { id: "SessionRateLimitWindow" });
  registry.add(generationSpeedSchema, { id: "GenerationSpeed" });
  registry.add(sessionQuotaTelemetrySchema, { id: "SessionQuotaTelemetry" });
  registry.add(sessionTelemetryUpdatedPayloadSchema, { id: "SessionTelemetryUpdatedPayload" });
  registry.add(sessionDiffFileSummarySchema, { id: "SessionDiffFileSummary" });
  registry.add(sessionDiffUpdatedPayloadSchema, { id: "SessionDiffUpdatedPayload" });
  registry.add(handoffWorkspaceSummarySchema, { id: "HandoffWorkspaceSummary" });
  registry.add(handoffTranscriptEntrySchema, { id: "HandoffTranscriptEntry" });
  registry.add(handoffBriefSchema, { id: "HandoffBrief" });
  registry.add(sessionHandoffReceivedPayloadSchema, { id: "SessionHandoffReceivedPayload" });
  registry.add(sessionRuntimeRequestCreatedPayloadSchema, {
    id: "SessionRuntimeRequestCreatedPayload",
  });
  registry.add(sessionRuntimeRequestResolvedPayloadSchema, {
    id: "SessionRuntimeRequestResolvedPayload",
  });
  registry.add(sessionStrategyUpdatedPayloadSchema, { id: "SessionStrategyUpdatedPayload" });
  registry.add(sessionTurnEndedPayloadSchema, { id: "SessionTurnEndedPayload" });
  registry.add(sessionHarnessLifecyclePayloadSchema, { id: "SessionHarnessLifecyclePayload" });
  registry.add(sessionSnapshotSchema, { id: "SessionSnapshot" });
  registry.add(sessionResyncRequiredPayloadSchema, { id: "SessionResyncRequiredPayload" });
  registry.add(sessionSubscribeAckResultSchema, { id: "SessionSubscribeAckResult" });
  registry.add(sessionCreateParamsSchema, { id: "SessionCreateParams" });
  registry.add(sessionCreationGetParamsSchema, { id: "SessionCreationGetParams" });
  registry.add(sessionCreationGetResultSchema, { id: "SessionCreationGetResult" });
  registry.add(sessionCreateResultSchema, { id: "SessionCreateResult" });
  registry.add(sessionListParamsSchema, { id: "SessionListParams" });
  registry.add(sessionListResultSchema, { id: "SessionListResult" });
  registry.add(sessionGetParamsSchema, { id: "SessionGetParams" });
  registry.add(sessionGetResultSchema, { id: "SessionGetResult" });
  registry.add(sessionPromptParamsSchema, { id: "SessionPromptParams" });
  registry.add(sessionPromptResultSchema, { id: "SessionPromptResult" });
  registry.add(sessionTurnUpdateParamsSchema, { id: "SessionTurnUpdateParams" });
  registry.add(sessionTurnUpdateResultSchema, { id: "SessionTurnUpdateResult" });
  registry.add(sessionCancelParamsSchema, { id: "SessionCancelParams" });
  registry.add(sessionCompactParamsSchema, { id: "SessionCompactParams" });
  registry.add(sessionCompactResultSchema, { id: "SessionCompactResult" });
  registry.add(sessionCancelResultSchema, { id: "SessionCancelResult" });
  registry.add(sessionSnapshotParamsSchema, { id: "SessionSnapshotParams" });
  registry.add(sessionEventsPageParamsSchema, { id: "SessionEventsPageParams" });
  registry.add(sessionEventsPageResultSchema, { id: "SessionEventsPageResult" });
  registry.add(sessionRuntimeRequestRespondParamsSchema, {
    id: "SessionRuntimeRequestRespondParams",
  });
  registry.add(sessionRuntimeRequestRespondResultSchema, {
    id: "SessionRuntimeRequestRespondResult",
  });
  registry.add(sessionRuntimeRequestListParamsSchema, {
    id: "SessionRuntimeRequestListParams",
  });
  registry.add(sessionRuntimeRequestListResultSchema, {
    id: "SessionRuntimeRequestListResult",
  });
  registry.add(sessionStrategyUpdateParamsSchema, { id: "SessionStrategyUpdateParams" });
  registry.add(sessionStrategyUpdateResultSchema, { id: "SessionStrategyUpdateResult" });
  registry.add(sessionHandoffPreviewParamsSchema, { id: "SessionHandoffPreviewParams" });
  registry.add(sessionHandoffPreviewResultSchema, { id: "SessionHandoffPreviewResult" });
  registry.add(sessionHandoffParamsSchema, { id: "SessionHandoffParams" });
  registry.add(sessionHandoffResultSchema, { id: "SessionHandoffResult" });
  registry.add(sessionHandoffReceiveParamsSchema, { id: "SessionHandoffReceiveParams" });
  registry.add(sessionSettleParamsSchema, { id: "SessionSettleParams" });
  registry.add(sessionSettleResultSchema, { id: "SessionSettleResult" });
  registry.add(sessionReopenParamsSchema, { id: "SessionReopenParams" });
  registry.add(sessionReopenResultSchema, { id: "SessionReopenResult" });
  registry.add(sessionDeleteParamsSchema, { id: "SessionDeleteParams" });
  registry.add(sessionDeleteResultSchema, { id: "SessionDeleteResult" });
  registry.add(sessionRenameParamsSchema, { id: "SessionRenameParams" });
  registry.add(sessionRenameResultSchema, { id: "SessionRenameResult" });
  registry.add(worktreeStatusSchema, { id: "WorktreeStatus" });
  registry.add(gitBranchInfoSchema, { id: "GitBranchInfo" });
  registry.add(managedWorktreeSchema, { id: "ManagedWorktree" });
  registry.add(worktreeCreatedPayloadSchema, { id: "WorktreeCreatedPayload" });
  registry.add(worktreeRemovedPayloadSchema, { id: "WorktreeRemovedPayload" });
  registry.add(projectBranchesListParamsSchema, { id: "ProjectBranchesListParams" });
  registry.add(projectBranchesListResultSchema, { id: "ProjectBranchesListResult" });
  registry.add(worktreeListParamsSchema, { id: "WorktreeListParams" });
  registry.add(worktreeListResultSchema, { id: "WorktreeListResult" });
  registry.add(worktreeCreateParamsSchema, { id: "WorktreeCreateParams" });
  registry.add(worktreeCreateResultSchema, { id: "WorktreeCreateResult" });
  registry.add(worktreeRemoveParamsSchema, { id: "WorktreeRemoveParams" });
  registry.add(worktreeRemoveResultSchema, { id: "WorktreeRemoveResult" });
  registry.add(sessionCreateWorktreeSpecSchema, { id: "SessionCreateWorktreeSpec" });
  registry.add(gitFileScopeSchema, { id: "GitFileScope" });
  registry.add(gitFileActionSchema, { id: "GitFileAction" });
  registry.add(diffViewModeSchema, { id: "DiffViewMode" });
  registry.add(gitDiffFileSummarySchema, { id: "GitDiffFileSummary" });
  registry.add(sessionDiffSummaryParamsSchema, { id: "SessionDiffSummaryParams" });
  registry.add(sessionDiffSummaryResultSchema, { id: "SessionDiffSummaryResult" });
  registry.add(sessionDiffChunkParamsSchema, { id: "SessionDiffChunkParams" });
  registry.add(sessionDiffChunkResultSchema, { id: "SessionDiffChunkResult" });
  registry.add(sessionDiffPatchParamsSchema, { id: "SessionDiffPatchParams" });
  registry.add(sessionDiffPatchResultSchema, { id: "SessionDiffPatchResult" });
  registry.add(sessionGitFileActionParamsSchema, { id: "SessionGitFileActionParams" });
  registry.add(sessionGitFileActionResultSchema, { id: "SessionGitFileActionResult" });
  registry.add(sessionGitCommitPushParamsSchema, { id: "SessionGitCommitPushParams" });
  registry.add(sessionGitCommitPushResultSchema, { id: "SessionGitCommitPushResult" });
  registry.add(sessionGitCheckoutParamsSchema, { id: "SessionGitCheckoutParams" });
  registry.add(sessionGitCheckoutResultSchema, { id: "SessionGitCheckoutResult" });
  registry.add(ptyEventTypeSchema, { id: "PtyEventType" });
  registry.add(ptyCloseReasonSchema, { id: "PtyCloseReason" });
  registry.add(ptyAttachParamsSchema, { id: "PtyAttachParams" });
  registry.add(hubPtyAttachParamsSchema, { id: "HubPtyAttachParams" });
  registry.add(hubPtySpawnParamsSchema, { id: "HubPtySpawnParams" });
  registry.add(ptySpawnParamsSchema, { id: "PtySpawnParams" });
  registry.add(ptySpawnResultSchema, { id: "PtySpawnResult" });
  registry.add(ptyResizeParamsSchema, { id: "PtyResizeParams" });
  registry.add(ptyResizeResultSchema, { id: "PtyResizeResult" });
  registry.add(ptyCloseParamsSchema, { id: "PtyCloseParams" });
  registry.add(ptyCloseResultSchema, { id: "PtyCloseResult" });
  registry.add(ptyExitedPayloadSchema, { id: "PtyExitedPayload" });
  registry.add(attachmentKindSchema, { id: "AttachmentKind" });
  registry.add(attachmentStatusSchema, { id: "AttachmentStatus" });
  registry.add(attachmentSourceSchema, { id: "AttachmentSource" });
  registry.add(attachmentMetadataSchema, { id: "AttachmentMetadata" });
  registry.add(attachmentUploadResponseSchema, { id: "AttachmentUploadResponse" });
  registry.add(attachmentErrorResponseSchema, { id: "AttachmentErrorResponse" });
  registry.add(hubStatusSchema, { id: "HubStatus" });
  registry.add(hubHealthStatusSchema, { id: "HubHealthStatus" });
  registry.add(hubSubscribeModeSchema, { id: "HubSubscribeMode" });
  registry.add(deviceStatusSchema, { id: "DeviceStatus" });
  registry.add(hubEventTypeSchema, { id: "HubEventType" });
  registry.add(hubStateSchema, { id: "HubState" });
  registry.add(hubStatusResultSchema, { id: "HubStatusResult" });
  registry.add(hubStatusChangedPayloadSchema, { id: "HubStatusChangedPayload" });
  registry.add(hubDeviceSummarySchema, { id: "HubDeviceSummary" });
  registry.add(hubDeviceEnrolledPayloadSchema, { id: "HubDeviceEnrolledPayload" });
  registry.add(hubDirectorySnapshotSchema, { id: "HubDirectorySnapshot" });
  registry.add(hubEventsSubscribeParamsSchema, { id: "HubEventsSubscribeParams" });
  registry.add(hubSubscribeAckResultSchema, { id: "HubSubscribeAckResult" });
  registry.add(hubResyncRequiredPayloadSchema, { id: "HubResyncRequiredPayload" });
  registry.add(hubEnrollRequestSchema, { id: "HubEnrollRequest" });
  registry.add(hubEnrollResponseSchema, { id: "HubEnrollResponse" });
  registry.add(hubEnrollIssueMachineParamsSchema, { id: "HubEnrollIssueMachineParams" });
  registry.add(hubEnrollIssueMachineResultSchema, { id: "HubEnrollIssueMachineResult" });
  registry.add(hubSyncBatchPrioritySchema, { id: "HubSyncBatchPriority" });
  registry.add(hubSearchScopeSchema, { id: "HubSearchScope" });
  registry.add(hubSearchHitKindSchema, { id: "HubSearchHitKind" });
  registry.add(hubSessionDiffSummaryRecordSchema, { id: "HubSessionDiffSummaryRecord" });
  registry.add(hubMachineSyncHelloParamsSchema, { id: "HubMachineSyncHelloParams" });
  registry.add(hubMachineSyncHelloResultSchema, { id: "HubMachineSyncHelloResult" });
  registry.add(hubMachineSyncBatchParamsSchema, { id: "HubMachineSyncBatchParams" });
  registry.add(hubMachineSyncBatchResultSchema, { id: "HubMachineSyncBatchResult" });
  registry.add(hubMachinesListParamsSchema, { id: "HubMachinesListParams" });
  registry.add(hubMachinesListResultSchema, { id: "HubMachinesListResult" });
  registry.add(hubRepoGroupSchema, { id: "HubRepoGroup" });
  registry.add(hubProjectsListParamsSchema, { id: "HubProjectsListParams" });
  registry.add(hubProjectsListResultSchema, { id: "HubProjectsListResult" });
  registry.add(hubSessionsListParamsSchema, { id: "HubSessionsListParams" });
  registry.add(hubSessionsListResultSchema, { id: "HubSessionsListResult" });
  registry.add(hubSearchParamsSchema, { id: "HubSearchParams" });
  registry.add(hubSearchHitSchema, { id: "HubSearchHit" });
  registry.add(hubSearchResultSchema, { id: "HubSearchResult" });
  registry.add(hubTranscriptEntrySchema, { id: "HubTranscriptEntry" });
  registry.add(hubSessionTranscriptParamsSchema, { id: "HubSessionTranscriptParams" });
  registry.add(hubSessionTranscriptResultSchema, { id: "HubSessionTranscriptResult" });
  registry.add(hubSessionDiffSummaryParamsSchema, { id: "HubSessionDiffSummaryParams" });
  registry.add(hubSessionDiffSummaryResultSchema, { id: "HubSessionDiffSummaryResult" });
  registry.add(hubMachineProxyParamsSchema, { id: "HubMachineProxyParams" });
  registry.add(hubSessionHandoffPreviewParamsSchema, { id: "HubSessionHandoffPreviewParams" });
  registry.add(hubSessionHandoffPreviewResultSchema, { id: "HubSessionHandoffPreviewResult" });
  registry.add(hubSessionHandoffParamsSchema, { id: "HubSessionHandoffParams" });
  registry.add(hubSessionHandoffResultSchema, { id: "HubSessionHandoffResult" });
  registry.add(mindApprovalDecisionSchema, { id: "MindApprovalDecision" });
  registry.add(mindApprovalStatusSchema, { id: "MindApprovalStatus" });
  registry.add(mindApprovalSchema, { id: "MindApproval" });
  registry.add(mindApprovalRespondParamsSchema, { id: "MindApprovalRespondParams" });
  registry.add(mindApprovalRespondResultSchema, { id: "MindApprovalRespondResult" });
  registry.add(mindApprovalUpdatedPayloadSchema, { id: "MindApprovalUpdatedPayload" });
  registry.add(mindApprovalListParamsSchema, { id: "MindApprovalListParams" });
  registry.add(mindSendModeSchema, { id: "MindSendMode" });
  registry.add(mindSkillSchema, { id: "MindSkill" });
  registry.add(mindSkillListParamsSchema, { id: "MindSkillListParams" });
  registry.add(mindSkillListResultSchema, { id: "MindSkillListResult" });
  registry.add(mindApprovalListResultSchema, { id: "MindApprovalListResult" });
  registry.add(mindMessageAssistantPayloadSchema, { id: "MindMessageAssistantPayload" });
  registry.add(mindMessageUserPayloadSchema, { id: "MindMessageUserPayload" });
  registry.add(mindSessionStatusSchema, { id: "MindSessionStatus" });
  registry.add(mindMessageRoleSchema, { id: "MindMessageRole" });
  registry.add(mindTurnStatusSchema, { id: "MindTurnStatus" });
  registry.add(mindAdmissionStatusSchema, { id: "MindAdmissionStatus" });
  registry.add(mindSessionEventTypeSchema, { id: "MindSessionEventType" });
  registry.add(mindContextReferenceKindSchema, { id: "MindContextReferenceKind" });
  registry.add(mindReferenceSourceSchema, { id: "MindReferenceSource" });
  registry.add(mindContextReferenceInputSchema, { id: "MindContextReferenceInput" });
  registry.add(mindPinnedFocusItemSchema, { id: "MindPinnedFocusItem" });
  registry.add(mindResolvedReferenceSchema, { id: "MindResolvedReference" });
  registry.add(mindEphemeralEventTypeSchema, { id: "MindEphemeralEventType" });
  registry.add(mindUnknownTurnSchema, { id: "MindUnknownTurn" });
  registry.add(mindQuestionDecisionSchema, { id: "MindQuestionDecision" });
  registry.add(mindQuestionResponseSchema, { id: "MindQuestionResponse" });
  registry.add(htmlSnapshotReferenceSchema, { id: "HtmlSnapshotReference" });
  registry.add(mindMessageSchema, { id: "MindMessage" });
  registry.add(mindTaskLinkSchema, { id: "MindTaskLink" });
  registry.add(mindSessionSchema, { id: "MindSession" });
  registry.add(mindSessionCreateParamsSchema, { id: "MindSessionCreateParams" });
  registry.add(mindSessionCreateResultSchema, { id: "MindSessionCreateResult" });
  registry.add(mindSessionListParamsSchema, { id: "MindSessionListParams" });
  registry.add(mindSessionListResultSchema, { id: "MindSessionListResult" });
  registry.add(mindSessionGetParamsSchema, { id: "MindSessionGetParams" });
  registry.add(mindSessionGetResultSchema, { id: "MindSessionGetResult" });
  registry.add(mindSessionReceiptParamsSchema, { id: "MindSessionReceiptParams" });
  registry.add(mindSessionReceiptResultSchema, { id: "MindSessionReceiptResult" });
  registry.add(mindSessionSendParamsSchema, { id: "MindSessionSendParams" });
  registry.add(mindSessionSendResultSchema, { id: "MindSessionSendResult" });
  registry.add(mindSessionPinListParamsSchema, { id: "MindSessionPinListParams" });
  registry.add(mindSessionPinListResultSchema, { id: "MindSessionPinListResult" });
  registry.add(mindSessionPinAddParamsSchema, { id: "MindSessionPinAddParams" });
  registry.add(mindSessionPinAddResultSchema, { id: "MindSessionPinAddResult" });
  registry.add(mindSessionPinRemoveParamsSchema, { id: "MindSessionPinRemoveParams" });
  registry.add(mindSessionPinRemoveResultSchema, { id: "MindSessionPinRemoveResult" });
  registry.add(mindSessionPinSetParamsSchema, { id: "MindSessionPinSetParams" });
  registry.add(mindSessionPinSetResultSchema, { id: "MindSessionPinSetResult" });
  registry.add(mindSessionPinsUpdatedPayloadSchema, { id: "MindSessionPinsUpdatedPayload" });
  registry.add(mindSessionInterruptParamsSchema, { id: "MindSessionInterruptParams" });
  registry.add(mindSessionInterruptResultSchema, { id: "MindSessionInterruptResult" });
  registry.add(mindSessionDeleteParamsSchema, { id: "MindSessionDeleteParams" });
  registry.add(mindSessionDeleteResultSchema, { id: "MindSessionDeleteResult" });
  registry.add(mindSessionRenameParamsSchema, { id: "MindSessionRenameParams" });
  registry.add(mindSessionRenameResultSchema, { id: "MindSessionRenameResult" });
  registry.add(mindPromptResolveUnknownParamsSchema, { id: "MindPromptResolveUnknownParams" });
  registry.add(mindPromptResolveUnknownResultSchema, { id: "MindPromptResolveUnknownResult" });
  registry.add(mindMessageDeltaPayloadSchema, { id: "MindMessageDeltaPayload" });
  registry.add(mindReasoningDeltaPayloadSchema, { id: "MindReasoningDeltaPayload" });
  registry.add(mindToolProgressPayloadSchema, { id: "MindToolProgressPayload" });
  registry.add(mindSessionUpdatedPayloadSchema, { id: "MindSessionUpdatedPayload" });
  registry.add(mindSessionDeletedPayloadSchema, { id: "MindSessionDeletedPayload" });
  registry.add(mindTurnCompletedPayloadSchema, { id: "MindTurnCompletedPayload" });
  registry.add(mindTurnUnknownPayloadSchema, { id: "MindTurnUnknownPayload" });
  registry.add(mindGrantSchema, { id: "MindGrant" });
  registry.add(mindAvatarDesignSchema, { id: "MindAvatarDesign" });
  registry.add(mindAvatarUploadSchema, { id: "MindAvatarUpload" });
  registry.add(mindAvatarSchema, { id: "MindAvatar" });
  registry.add(mindBindingStatusSchema, { id: "MindBindingStatus" });
  registry.add(mindBindingPairResultSchema, { id: "MindBindingPairResult" });
  registry.add(mindBindingUpdateParamsSchema, { id: "MindBindingUpdateParams" });
  registry.add(mindBindingDisconnectParamsSchema, { id: "MindBindingDisconnectParams" });
  registry.add(kanbanTaskStatusSchema, { id: "KanbanTaskStatus" });
  registry.add(kanbanTaskPrioritySchema, { id: "KanbanTaskPriority" });
  registry.add(kanbanEventTypeSchema, { id: "KanbanEventType" });
  registry.add(kanbanTaskCommentSchema, { id: "KanbanTaskComment" });
  registry.add(kanbanTaskSchema, { id: "KanbanTask" });
  registry.add(kanbanBoardColumnSchema, { id: "KanbanBoardColumn" });
  registry.add(kanbanBoardSnapshotSchema, { id: "KanbanBoardSnapshot" });
  registry.add(kanbanBoardGetParamsSchema, { id: "KanbanBoardGetParams" });
  registry.add(kanbanBoardGetResultSchema, { id: "KanbanBoardGetResult" });
  registry.add(kanbanTaskGetParamsSchema, { id: "KanbanTaskGetParams" });
  registry.add(kanbanTaskGetResultSchema, { id: "KanbanTaskGetResult" });
  registry.add(kanbanTaskCreateParamsSchema, { id: "KanbanTaskCreateParams" });
  registry.add(kanbanTaskCreateResultSchema, { id: "KanbanTaskCreateResult" });
  registry.add(kanbanTaskUpdateParamsSchema, { id: "KanbanTaskUpdateParams" });
  registry.add(kanbanTaskUpdateResultSchema, { id: "KanbanTaskUpdateResult" });
  registry.add(kanbanTaskTransitionParamsSchema, { id: "KanbanTaskTransitionParams" });
  registry.add(kanbanTaskTransitionResultSchema, { id: "KanbanTaskTransitionResult" });
  registry.add(kanbanTaskScheduleParamsSchema, { id: "KanbanTaskScheduleParams" });
  registry.add(kanbanTaskScheduleResultSchema, { id: "KanbanTaskScheduleResult" });
  registry.add(kanbanTaskCommentAddParamsSchema, { id: "KanbanTaskCommentAddParams" });
  registry.add(kanbanTaskCommentAddResultSchema, { id: "KanbanTaskCommentAddResult" });
  registry.add(kanbanTaskDeleteParamsSchema, { id: "KanbanTaskDeleteParams" });
  registry.add(kanbanTaskDeleteResultSchema, { id: "KanbanTaskDeleteResult" });
  registry.add(kanbanTaskOpenMindSessionParamsSchema, { id: "KanbanTaskOpenMindSessionParams" });
  registry.add(kanbanTaskOpenMindSessionResultSchema, { id: "KanbanTaskOpenMindSessionResult" });
  registry.add(kanbanTaskEventPayloadSchema, { id: "KanbanTaskEventPayload" });
  registry.add(kanbanTaskDeletedPayloadSchema, { id: "KanbanTaskDeletedPayload" });
  registry.add(rpcActorKindSchema, { id: "RpcActorKind" });
  registry.add(dispatchAuthorizationModeSchema, { id: "DispatchAuthorizationMode" });
  registry.add(mindDispatchMetadataSchema, { id: "MindDispatchMetadata" });
  registry.add(dispatchProposalStatusSchema, { id: "DispatchProposalStatus" });
  registry.add(dispatchProposalActionSchema, { id: "DispatchProposalAction" });
  registry.add(dispatchProposalDecisionSchema, { id: "DispatchProposalDecision" });
  registry.add(dispatchWorkspaceTargetSchema, { id: "DispatchWorkspaceTarget" });
  registry.add(mindDispatchOutcomeStatusSchema, { id: "MindDispatchOutcomeStatus" });
  registry.add(dispatchEventTypeSchema, { id: "DispatchEventType" });
  registry.add(dispatchProposalWorkspaceSchema, { id: "DispatchProposalWorkspace" });
  registry.add(dispatchProposalSchema, { id: "DispatchProposal" });
  registry.add(dispatchProposalListParamsSchema, { id: "DispatchProposalListParams" });
  registry.add(dispatchProposalListResultSchema, { id: "DispatchProposalListResult" });
  registry.add(dispatchProposalGetParamsSchema, { id: "DispatchProposalGetParams" });
  registry.add(dispatchProposalGetResultSchema, { id: "DispatchProposalGetResult" });
  registry.add(dispatchProposalRespondParamsSchema, { id: "DispatchProposalRespondParams" });
  registry.add(dispatchProposalRespondResultSchema, { id: "DispatchProposalRespondResult" });
  registry.add(machinePolicyUpdateParamsSchema, { id: "MachinePolicyUpdateParams" });
  registry.add(machinePolicyUpdateResultSchema, { id: "MachinePolicyUpdateResult" });
  registry.add(projectPolicyUpdateParamsSchema, { id: "ProjectPolicyUpdateParams" });
  registry.add(projectPolicyUpdateResultSchema, { id: "ProjectPolicyUpdateResult" });
  registry.add(dispatchProposalCreatedPayloadSchema, { id: "DispatchProposalCreatedPayload" });
  registry.add(dispatchProposalResolvedPayloadSchema, { id: "DispatchProposalResolvedPayload" });
  registry.add(dispatchProposalExpiredPayloadSchema, { id: "DispatchProposalExpiredPayload" });
  registry.add(dispatchPolicyUpdatedPayloadSchema, { id: "DispatchPolicyUpdatedPayload" });
  registry.add(panicScopeSchema, { id: "PanicScope" });
  registry.add(panicSourceSchema, { id: "PanicSource" });
  registry.add(panicLockStateSchema, { id: "PanicLockState" });
  registry.add(panicMachineInterruptionSummarySchema, { id: "PanicMachineInterruptionSummary" });
  registry.add(panicTriggerParamsSchema, { id: "PanicTriggerParams" });
  registry.add(panicTriggerResultSchema, { id: "PanicTriggerResult" });
  registry.add(panicStatusParamsSchema, { id: "PanicStatusParams" });
  registry.add(panicStatusResultSchema, { id: "PanicStatusResult" });
  registry.add(panicClearParamsSchema, { id: "PanicClearParams" });
  registry.add(panicClearResultSchema, { id: "PanicClearResult" });
  registry.add(panicTriggeredPayloadSchema, { id: "PanicTriggeredPayload" });
  registry.add(panicClearedPayloadSchema, { id: "PanicClearedPayload" });
  registry.add(auditSideSchema, { id: "AuditSide" });
  registry.add(auditOutcomeSchema, { id: "AuditOutcome" });
  registry.add(auditEventTypeSchema, { id: "AuditEventType" });
  registry.add(auditLogEntrySchema, { id: "AuditLogEntry" });
  registry.add(apnsEnvironmentSchema, { id: "ApnsEnvironment" });
  registry.add(apnsActivityPhaseSchema, { id: "ApnsActivityPhase" });
  registry.add(apnsActivityRowKindSchema, { id: "ApnsActivityRowKind" });
  registry.add(apnsTurnNotificationEventKindSchema, { id: "ApnsTurnNotificationEventKind" });
  registry.add(apnsTurnNotificationSessionKindSchema, { id: "ApnsTurnNotificationSessionKind" });
  registry.add(approvalKindSchema, { id: "ApprovalKind" });
  registry.add(apnsPushActionSchema, { id: "ApnsPushAction" });
  registry.add(approvalQuickDeclineOutcomeSchema, { id: "ApprovalQuickDeclineOutcome" });
  registry.add(approvalSnapshotStatusSchema, { id: "ApprovalSnapshotStatus" });
  registry.add(apnsNotificationPreferencesSchema, { id: "ApnsNotificationPreferences" });
  registry.add(apnsDeviceRegisterParamsSchema, { id: "ApnsDeviceRegisterParams" });
  registry.add(apnsDeviceRegistrationSchema, { id: "ApnsDeviceRegistration" });
  registry.add(apnsDeviceRegisterResultSchema, { id: "ApnsDeviceRegisterResult" });
  registry.add(apnsDeviceUnregisterParamsSchema, { id: "ApnsDeviceUnregisterParams" });
  registry.add(apnsDeviceUnregisterResultSchema, { id: "ApnsDeviceUnregisterResult" });
  registry.add(apnsLiveActivityRegisterParamsSchema, { id: "ApnsLiveActivityRegisterParams" });
  registry.add(apnsLiveActivityRegisterResultSchema, { id: "ApnsLiveActivityRegisterResult" });
  registry.add(apnsLiveActivityUnregisterParamsSchema, { id: "ApnsLiveActivityUnregisterParams" });
  registry.add(apnsLiveActivityUnregisterResultSchema, { id: "ApnsLiveActivityUnregisterResult" });
  registry.add(apnsActivityRowSchema, { id: "ApnsActivityRow" });
  registry.add(apnsActivityAggregateStateSchema, { id: "ApnsActivityAggregateState" });
  registry.add(apnsActivitySnapshotResultSchema, { id: "ApnsActivitySnapshotResult" });
  registry.add(apnsApprovalNotificationPayloadSchema, { id: "ApnsApprovalNotificationPayload" });
  registry.add(apnsTurnNotificationPayloadSchema, { id: "ApnsTurnNotificationPayload" });
  registry.add(approvalQuickDeclineRequestSchema, { id: "ApprovalQuickDeclineRequest" });
  registry.add(approvalQuickDeclineResponseSchema, { id: "ApprovalQuickDeclineResponse" });
  registry.add(approvalSnapshotResponseSchema, { id: "ApprovalSnapshotResponse" });

  const exported = z.toJSONSchema(registry, {
    uri: (id) => `#/$defs/${id}`,
  });

  const defs: Record<string, unknown> = {};
  for (const [id, rawSchema] of Object.entries(exported.schemas)) {
    const { $schema: _ignored, ...rest } = rawSchema as Record<string, unknown>;
    defs[id] = rest;
  }

  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "KotoProtocol",
    protocolVersion: PROTOCOL_VERSION,
    $ref: "#/$defs/WireFrame",
    $defs: defs,
  };
}
