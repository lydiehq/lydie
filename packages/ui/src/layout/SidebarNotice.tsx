import { Children } from "react";
import type { ReactNode } from "react";

import { Button } from "../components/Button";
import { CloseRegular } from "../icons/mingcute";

// A small card at the bottom of the sidebar for something worth knowing that needs no room in
// the content: a title, a line or two, at most two actions, and a way to dismiss it.
export function SidebarNotice({
  title,
  children,
  actions,
  onDismiss,
  testId,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
  testId?: string;
}) {
  return (
    <div
      role="status"
      className="surface-depth flex items-start gap-1 rounded-lg bg-surface py-2 pr-1.5 pl-2.5 text-xs"
      data-testid={testId}
    >
      <div className="min-w-0 grow">
        <p className="font-medium text-gray-900">{title}</p>
        <p className="mt-0.5 text-gray-500">{children}</p>
        {actions && <div className="mt-2 mb-0.5 flex flex-wrap gap-1.5">{actions}</div>}
      </div>
      {onDismiss && (
        <Button
          variant="ghost"
          size="icon-2xs"
          aria-label="Dismiss"
          className="-mt-0.5 text-gray-500 hover:text-gray-700"
          onPress={onDismiss}
        >
          <CloseRegular />
        </Button>
      )}
    </div>
  );
}

// Each child's place in the stack. The first that renders something is the card in front; the
// next two are edges above it, without their content; the rest wait unseen. A child that renders
// nothing has no place.
const slot = [
  "empty:hidden",
  "not-[:nth-child(-n+3_of_:not(:empty))]:hidden",
  "[&:nth-child(1_of_:not(:empty))]:relative [&:nth-child(1_of_:not(:empty))]:z-20",
  "not-[:nth-child(1_of_:not(:empty))]:absolute not-[:nth-child(1_of_:not(:empty))]:inset-0",
  "not-[:nth-child(1_of_:not(:empty))]:rounded-lg not-[:nth-child(1_of_:not(:empty))]:bg-surface",
  "not-[:nth-child(1_of_:not(:empty))]:surface-depth not-[:nth-child(1_of_:not(:empty))]:*:invisible",
  "[&:nth-child(2_of_:not(:empty))]:z-10 [&:nth-child(2_of_:not(:empty))]:-translate-y-1.5 [&:nth-child(2_of_:not(:empty))]:scale-x-95",
  "[&:nth-child(3_of_:not(:empty))]:-translate-y-3 [&:nth-child(3_of_:not(:empty))]:scale-x-90",
].join(" ");

// The sidebar's notices as one stack, so that several take the room of one: dismissing the card
// in front brings the next forward.
export function SidebarNoticeStack({ children }: { children: ReactNode }) {
  return (
    <div
      className="relative mx-2 mb-2 shrink-0 [&:not(:has(>:not(:empty)))]:hidden has-[>:nth-child(2_of_:not(:empty))]:mt-1.5 has-[>:nth-child(3_of_:not(:empty))]:mt-3"
      data-testid="sidebar-notices"
    >
      {Children.map(children, (child) => (
        <div className={slot}>{child}</div>
      ))}
    </div>
  );
}
