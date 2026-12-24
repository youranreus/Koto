import { describe, expect, test } from "vitest";
import {
  AUTO_PIN_THRESHOLD_PX,
  DRIFT_TOLERANCE_PX,
  isNearBottom,
  isWithinAutoPinThreshold,
  NEAR_BOTTOM_THRESHOLD_PX,
  nextCaughtUpAfterScroll,
  SCROLL_BUTTON_DISTANCE_PX,
  shouldAutoFollow,
  shouldPinOnSend,
  shouldShowScrollToBottomButton,
  shouldUseSmoothFollow,
  USER_INPUT_WINDOW_MS,
} from "./scroll-follow.ts";

describe("scroll-follow: reading position, 80px auto-pin & button boundaries", () => {
  test("exports spec constants and aligns auto-pin threshold with scroll button distance", () => {
    expect(NEAR_BOTTOM_THRESHOLD_PX).toBe(4);
    expect(USER_INPUT_WINDOW_MS).toBe(250);
    expect(DRIFT_TOLERANCE_PX).toBe(1);
    expect(SCROLL_BUTTON_DISTANCE_PX).toBe(80);
    expect(AUTO_PIN_THRESHOLD_PX).toBe(80);

    expect(isNearBottom(0)).toBe(true);
    expect(isNearBottom(4)).toBe(true);
    expect(isNearBottom(5)).toBe(false);

    expect(isWithinAutoPinThreshold(0)).toBe(true);
    expect(isWithinAutoPinThreshold(80)).toBe(true);
    expect(isWithinAutoPinThreshold(81)).toBe(false);
  });

  test("re-pins on send when already caught up or within auto-pin threshold (no scroll button)", () => {
    expect(shouldPinOnSend({ distanceFromBottom: 0, caughtUp: true })).toBe(true);
    expect(shouldPinOnSend({ distanceFromBottom: 40, caughtUp: false })).toBe(true);
    expect(shouldPinOnSend({ distanceFromBottom: 80, caughtUp: false })).toBe(true);
    expect(shouldPinOnSend({ distanceFromBottom: 81, caughtUp: false })).toBe(false);
    expect(shouldPinOnSend({ distanceFromBottom: 240, caughtUp: false })).toBe(false);
    // Keep pinned if composer grew while user was already caught up
    expect(shouldPinOnSend({ distanceFromBottom: 140, caughtUp: true })).toBe(true);
  });

  test("unpins on active upward scroll and re-pins when scrolling down into <= 80px", () => {
    // Active upward scroll from bottom immediately pauses auto-follow even inside 5..80px
    expect(
      nextCaughtUpAfterScroll({
        prevCaughtUp: true,
        prevScrollTop: 1000,
        scrollTop: 980,
        distanceFromBottom: 20,
        isUserScroll: true,
      }),
    ).toBe(false);

    // Active downward scroll back into <= 80px (button hidden) immediately re-pins
    expect(
      nextCaughtUpAfterScroll({
        prevCaughtUp: false,
        prevScrollTop: 900,
        scrollTop: 920,
        distanceFromBottom: 80,
        isUserScroll: true,
      }),
    ).toBe(true);

    // Still > 80px stays unpinned even when scrolling downward
    expect(
      nextCaughtUpAfterScroll({
        prevCaughtUp: false,
        prevScrollTop: 800,
        scrollTop: 919,
        distanceFromBottom: 81,
        isUserScroll: true,
      }),
    ).toBe(false);

    // Reaching <= 4px always pins
    expect(
      nextCaughtUpAfterScroll({
        prevCaughtUp: false,
        prevScrollTop: 996,
        scrollTop: 996,
        distanceFromBottom: 4,
        isUserScroll: false,
      }),
    ).toBe(true);

    // Non-user layout shift inside 5..80px preserves prior caughtUp state
    expect(
      nextCaughtUpAfterScroll({
        prevCaughtUp: true,
        prevScrollTop: 1000,
        scrollTop: 1000,
        distanceFromBottom: 48,
        isUserScroll: false,
      }),
    ).toBe(true);
    expect(
      nextCaughtUpAfterScroll({
        prevCaughtUp: false,
        prevScrollTop: 952,
        scrollTop: 952,
        distanceFromBottom: 48,
        isUserScroll: false,
      }),
    ).toBe(false);
  });

  test("strictly checks 79/80/81px for scroll-to-bottom button visibility", () => {
    const base = { isPinnedToBottom: false, isObstructed: false, hasNewMessageBanner: false };
    expect(shouldShowScrollToBottomButton({ ...base, distanceFromBottom: 79 })).toBe(false);
    expect(shouldShowScrollToBottomButton({ ...base, distanceFromBottom: 80 })).toBe(false);
    expect(shouldShowScrollToBottomButton({ ...base, distanceFromBottom: 81 })).toBe(true);

    // Pinned, obstructed, or alternative new-message banner suppresses button even at 120px
    expect(
      shouldShowScrollToBottomButton({ ...base, distanceFromBottom: 120, isPinnedToBottom: true }),
    ).toBe(false);
    expect(
      shouldShowScrollToBottomButton({ ...base, distanceFromBottom: 120, isObstructed: true }),
    ).toBe(false);
    expect(
      shouldShowScrollToBottomButton({
        ...base,
        distanceFromBottom: 120,
        hasNewMessageBanner: true,
      }),
    ).toBe(false);
  });

  test("gates auto-follow and smooth scroll range correctly", () => {
    expect(shouldAutoFollow({ isGenerating: true, caughtUp: true, isAppendedPrompt: false })).toBe(
      true,
    );
    expect(shouldAutoFollow({ isGenerating: true, caughtUp: false, isAppendedPrompt: false })).toBe(
      false,
    );
    expect(shouldAutoFollow({ isGenerating: true, caughtUp: true, isAppendedPrompt: true })).toBe(
      false,
    );
    expect(
      shouldAutoFollow({
        isGenerating: false,
        caughtUp: true,
        isAppendedPrompt: false,
        hasSettlingTail: true,
      }),
    ).toBe(true);
    expect(
      shouldAutoFollow({
        isGenerating: false,
        caughtUp: false,
        isAppendedPrompt: false,
        hasSettlingTail: true,
      }),
    ).toBe(false);

    expect(shouldUseSmoothFollow(1, 600)).toBe(false);
    expect(shouldUseSmoothFollow(2, 600)).toBe(true);
    expect(shouldUseSmoothFollow(600, 600)).toBe(true);
    expect(shouldUseSmoothFollow(601, 600)).toBe(false);
  });
});
