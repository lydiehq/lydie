import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import {
  BoldRegular,
  Button,
  ConfirmDialog,
  formatTimelineTime,
  SyncIndicator,
  WithTooltip,
} from "./index";

afterEach(() => cleanup());

describe("@lydie/ui", () => {
  it("ConfirmDialog resolves from its buttons and Escape, and closes when the request goes", async () => {
    const onResolve = mock((_confirmed: boolean) => {});
    const request = { message: "Delete it?", detail: "Gone for good.", confirmLabel: "Delete" };
    const { rerender } = render(<ConfirmDialog request={request} onResolve={onResolve} />);
    const dialog = screen.getByRole("alertdialog", { name: "Delete it?" });
    expect(dialog.textContent).toContain("Gone for good.");
    // The dialog takes focus (no button shows a focus ring); Enter there confirms.
    await waitFor(() => expect(document.activeElement === dialog).toBe(true));
    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(onResolve).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onResolve).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onResolve).toHaveBeenLastCalledWith(false);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onResolve).toHaveBeenLastCalledWith(false);
    expect(onResolve).toHaveBeenCalledTimes(4);

    rerender(<ConfirmDialog request={null} onResolve={onResolve} />);
    // happy-dom runs no exit animation, so the dialog is gone at once; in a browser the last
    // request stays rendered (and inert to presses) until it has animated out.
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onResolve).toHaveBeenCalledTimes(4);
  });

  // react-aria shows a tooltip at once on keyboard focus (no hover delay to wait out).
  async function focusByKeyboard(element: HTMLElement) {
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => element.focus());
    fireEvent.keyUp(document.body, { key: "Tab" });
    return screen.findByRole("tooltip");
  }

  it("Button shows a tooltip only for icon sizes, unless given one or told not to", async () => {
    render(
      <>
        <Button aria-label="Labelled">Save</Button>
        <Button size="icon-sm" aria-label="Quiet" tooltip={false}>
          <BoldRegular />
        </Button>
        <Button size="icon-sm" aria-label="New tab">
          <BoldRegular />
        </Button>
        <Button tooltip="Saves the page">Save now</Button>
      </>,
    );
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => screen.getByRole("button", { name: "Labelled" }).focus());
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => screen.getByRole("button", { name: "Quiet" }).focus());
    expect(screen.queryByRole("tooltip")).toBeNull();
    const iconTip = await focusByKeyboard(screen.getByRole("button", { name: "New tab" }));
    expect(iconTip.textContent).toBe("New tab");
    await focusByKeyboard(screen.getByRole("button", { name: /Save now/ }));
    await waitFor(() => expect(screen.getByRole("tooltip").textContent).toBe("Saves the page"));
  });

  it("the compact sync status takes focus for its tooltip without a warning", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      render(<SyncIndicator state="offline" compact />);
      const icon = within(screen.getByRole("status")).getByRole("img", { name: /^Sync status/ });
      expect((await focusByKeyboard(icon)).textContent).toContain("Offline");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("WithTooltip labels a plain button and leaves its props alone", async () => {
    const onClick = mock();
    render(
      <WithTooltip label="Close tab">
        <button type="button" tabIndex={-1} aria-label="Close tab" onClick={onClick}>
          <BoldRegular />
        </button>
      </WithTooltip>,
    );
    const button = screen.getByRole("button", { name: "Close tab" });
    expect(button.tabIndex).toBe(-1);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect((await focusByKeyboard(button)).textContent).toBe("Close tab");
  });

  it("formatTimelineTime reads relative, time-only and dated", () => {
    const now = new Date(2026, 10, 15, 12, 0);
    const format = (at: Date, as: "relative" | "time" | "date") =>
      formatTimelineTime(at.toISOString(), as, now, "en-GB");
    expect(format(new Date(2026, 10, 15, 11, 59, 40), "relative")).toBe("Just now");
    expect(format(new Date(2026, 10, 15, 9, 0), "relative")).toBe("3 hours ago");
    expect(format(new Date(2026, 10, 12, 9, 0), "relative")).toBe("12 Nov");
    expect(format(new Date(2026, 10, 12, 9, 5), "time")).toBe("09:05");
    expect(format(new Date(2025, 0, 2), "date")).toBe("2 Jan 2025");
    expect(formatTimelineTime("nope", "date", now, "en-GB")).toBe("");
  });
});
