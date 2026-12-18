import { describe, expect, test } from "vitest";
import {
  DRIFT_TOLERANCE_PX,
  isNearBottom,
  NEAR_BOTTOM_THRESHOLD_PX,
  SCROLL_BUTTON_DISTANCE_PX,
  shouldAutoFollow,
  shouldShowScrollToBottomButton,
  shouldUseSmoothFollow,
  USER_INPUT_WINDOW_MS,
} from "./scroll-follow.ts";

describe("scroll-follow: reading position & 79/80/81px boundaries (Appendix C)", () => {
  test("exports exact spec constants and checks near-bottom <= 4px", () => {
    expect(NEAR_BOTTOM_THRESHOLD_PX).toBe(4);
    expect(USER_INPUT_WINDOW_MS).toBe(250);
    expect(DRIFT_TOLERANCE_PX).toBe(1);
    expect(SCROLL_BUTTON_DISTANCE_PX).toBe(80);

    expect(isNearBottom(0)).toBe(true);
    expect(isNearBottom(4)).toBe(true);
    expect(isNearBottom(5)).toBe(false);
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
