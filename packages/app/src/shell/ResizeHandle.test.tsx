import { afterEach, expect, spyOn, test } from "bun:test";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ResizeHandle } from "./ResizeHandle.tsx";

afterEach(cleanup);

test("the last move of a drag is applied before the drag ends, never after", () => {
  // Frames do not run by themselves here: what is applied is applied by the handle.
  const frames: FrameRequestCallback[] = [];
  const raf = spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  const cancel = spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
    frames[id - 1] = () => {};
  });
  const calls: string[] = [];
  render(
    <ResizeHandle
      orientation="vertical"
      label="Resize panes"
      onDragStart={() => calls.push("start")}
      onDrag={(delta) => calls.push(`drag ${delta}`)}
      onDragEnd={() => calls.push("end")}
    />,
  );
  const handle = screen.getByRole("separator", { name: "Resize panes" });
  handle.setPointerCapture = () => {};
  handle.releasePointerCapture = () => {};

  fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 });
  fireEvent.pointerMove(handle, { clientX: 130, pointerId: 1 });
  fireEvent.pointerMove(handle, { clientX: 160, pointerId: 1 });
  // Released before the frame of the last move has run.
  fireEvent.pointerUp(handle, { clientX: 160, pointerId: 1 });
  for (const frame of frames) frame(0);

  expect(calls).toEqual(["start", "drag 60", "end"]);
  raf.mockRestore();
  cancel.mockRestore();
});
