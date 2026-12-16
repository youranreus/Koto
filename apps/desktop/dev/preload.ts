import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge, View } from "../src/access.ts";
import type { SystemEvent } from "../src/system-types.ts";
import type { TerminalFrame } from "../src/terminal-access.ts";
import { type DevMockControl, devChannels } from "./dev-ipc.ts";
import { MOCK_SCENARIOS, type MockScenarioId, type MockScenarioState } from "./mock-scenarios.ts";

contextBridge.exposeInMainWorld("koto", {
  local: (intent) => ipcRenderer.invoke(devChannels.local, intent),
  listen: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, view: View) => listener(view);
    ipcRenderer.on(devChannels.updates, handler);
    return () => {
      ipcRenderer.off(devChannels.updates, handler);
    };
  },
  readStatus: () => ipcRenderer.invoke(devChannels.status),
  files: (request) => ipcRenderer.invoke(devChannels.files, request),
  diff: (request) => ipcRenderer.invoke(devChannels.diff, request),
  complete: (query) => ipcRenderer.invoke(devChannels.complete, query),
  system: (intent) => ipcRenderer.invoke(devChannels.system, intent),
  terminal: (request) => ipcRenderer.invoke(devChannels.terminal, request),
  onSystem: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, event: SystemEvent) => listener(event);
    ipcRenderer.on(devChannels.systemEvent, handler);
    return () => {
      ipcRenderer.off(devChannels.systemEvent, handler);
    };
  },
  onTerminal: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, frame: TerminalFrame) => {
      void listener(frame);
    };
    ipcRenderer.on(devChannels.terminalData, handler);
    void ipcRenderer.invoke(devChannels.terminalSync).catch(() => {});
    return () => {
      ipcRenderer.off(devChannels.terminalData, handler);
    };
  },
} satisfies DesktopBridge);

contextBridge.exposeInMainWorld("kotoDevMock", {
  getState: () => ipcRenderer.invoke(devChannels.scenarioGet),
  listScenarios: async () => MOCK_SCENARIOS,
  selectScenario: (id: MockScenarioId) => ipcRenderer.invoke(devChannels.scenarioSelect, id),
  reset: () => ipcRenderer.invoke(devChannels.scenarioReset),
  replay: () => ipcRenderer.invoke(devChannels.scenarioReplay),
  onState: (listener: (state: MockScenarioState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: MockScenarioState) =>
      listener(state);
    ipcRenderer.on(devChannels.scenarioState, handler);
    return () => {
      ipcRenderer.off(devChannels.scenarioState, handler);
    };
  },
} satisfies DevMockControl);
