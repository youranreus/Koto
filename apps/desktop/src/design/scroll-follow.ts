export const NEAR_BOTTOM_THRESHOLD_PX = 4;
export const USER_INPUT_WINDOW_MS = 250;
export const DRIFT_TOLERANCE_PX = 1;
export const SCROLL_BUTTON_DISTANCE_PX = 80;
export const AUTO_PIN_THRESHOLD_PX = SCROLL_BUTTON_DISTANCE_PX;

export function isNearBottom(distanceFromBottomPx: number): boolean {
  return distanceFromBottomPx <= NEAR_BOTTOM_THRESHOLD_PX;
}

export function isWithinAutoPinThreshold(distanceFromBottomPx: number): boolean {
  return distanceFromBottomPx <= AUTO_PIN_THRESHOLD_PX;
}

export function shouldPinOnSend(params: {
  distanceFromBottom: number;
  caughtUp: boolean;
}): boolean {
  return params.caughtUp || isWithinAutoPinThreshold(params.distanceFromBottom);
}

export function nextCaughtUpAfterScroll(params: {
  prevCaughtUp: boolean;
  prevScrollTop: number;
  scrollTop: number;
  distanceFromBottom: number;
  isUserScroll: boolean;
}): boolean {
  if (isNearBottom(params.distanceFromBottom)) return true;
  if (!isWithinAutoPinThreshold(params.distanceFromBottom)) return false;
  if (!params.isUserScroll) return params.prevCaughtUp;
  if (params.scrollTop < params.prevScrollTop) return false;
  if (params.scrollTop > params.prevScrollTop) return true;
  return params.prevCaughtUp;
}

export function shouldShowScrollToBottomButton(params: {
  distanceFromBottom: number;
  isPinnedToBottom: boolean;
  isObstructed: boolean;
  hasNewMessageBanner: boolean;
}): boolean {
  // Strictly > 80px (79 -> false, 80 -> false, 81 -> true)
  return (
    params.distanceFromBottom > SCROLL_BUTTON_DISTANCE_PX &&
    !params.isPinnedToBottom &&
    !params.isObstructed &&
    !params.hasNewMessageBanner
  );
}

export function shouldAutoFollow(params: {
  isGenerating: boolean;
  caughtUp: boolean;
  isAppendedPrompt: boolean;
  hasSettlingTail?: boolean | undefined;
}): boolean {
  return (
    (params.isGenerating || Boolean(params.hasSettlingTail)) &&
    params.caughtUp &&
    !params.isAppendedPrompt
  );
}

export function shouldUseSmoothFollow(deltaPx: number, viewportHeightPx: number): boolean {
  return deltaPx > DRIFT_TOLERANCE_PX && deltaPx <= viewportHeightPx;
}
