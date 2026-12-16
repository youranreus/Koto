export interface ShowcaseToastAction {
  message: string;
  detail?: string | undefined;
  onUndo?: (() => void) | undefined;
}

export type ToastCallback = (toast: ShowcaseToastAction) => void;
