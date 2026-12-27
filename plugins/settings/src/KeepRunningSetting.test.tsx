import { afterEach, expect, test } from "bun:test";

import { HostProvider } from "@lydie/plugin-api";
import type { HostBridge, KeepRunning } from "@lydie/plugin-api";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { KeepRunningSection } from "./KeepRunningSetting.tsx";

afterEach(cleanup);

const LABEL = "Keep Lydie running when its windows are closed";

async function show(keepRunning?: KeepRunning) {
  const bridge = { app: { keepRunning } } as unknown as HostBridge;
  await act(async () => {
    render(
      <HostProvider host={bridge}>
        <KeepRunningSection />
      </HostProvider>,
    );
  });
}

function fake(options: { trayCertain: boolean; works?: boolean }) {
  const calls: boolean[] = [];
  const control: KeepRunning = {
    state: async () => ({ enabled: false, trayCertain: options.trayCertain }),
    setEnabled: async (enabled) => {
      calls.push(enabled);
      return options.works ?? true;
    },
  };
  return { control, calls };
}

const toggle = () => screen.getByRole<HTMLInputElement>("switch", { name: LABEL });

test("is not shown where the app has no such setting (macOS, the browser)", async () => {
  await show();
  expect(screen.queryByText(LABEL)).toBeNull();
});

test("is off until turned on, and mentions tray support only where it is uncertain", async () => {
  const windows = fake({ trayCertain: true });
  await show(windows.control);
  expect(toggle().checked).toBe(false);
  expect(screen.queryByText(/must support tray icons/)).toBeNull();
  await act(async () => void fireEvent.click(toggle()));
  expect(windows.calls).toEqual([true]);
  expect(toggle().checked).toBe(true);
  cleanup();

  await show(fake({ trayCertain: false }).control);
  expect(screen.getByText(/must support tray icons/)).toBeTruthy();
});

test("goes back to off and says so when no icon can be made", async () => {
  await show(fake({ trayCertain: false, works: false }).control);
  await act(async () => void fireEvent.click(toggle()));
  expect(toggle().checked).toBe(false);
  expect(screen.getByRole("alert").textContent).toBe("Could not change this setting.");
});

test("a second press while the first is on its way is refused, so a failure puts back the start", async () => {
  const calls: boolean[] = [];
  let answer!: (applied: boolean) => void;
  const control: KeepRunning = {
    state: async () => ({ enabled: false, trayCertain: true }),
    setEnabled: (enabled) => {
      calls.push(enabled);
      return new Promise((resolve) => (answer = resolve));
    },
  };
  await show(control);
  await act(async () => {
    fireEvent.click(toggle());
    fireEvent.click(toggle());
  });
  expect(calls).toEqual([true]);
  await act(async () => answer(false));
  expect(toggle().checked).toBe(false);
});
