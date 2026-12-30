import { afterEach, describe, expect, it, mock } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import {
  AGENT_MARKS,
  AGENT_SCRIBBLES,
  agentScribbleFor,
  Avatar,
  AvatarEditor,
  BotAvatar,
  ImageLoaderContext,
  notebookImage,
  parseNotebookImage,
  SCRIBBLE_PAPER,
  SCRIBBLE_PENS,
  scribbleFor,
  scribbleImage,
  SpaceIcon,
  SQUIRCLE_PATH,
} from "../index";
import type { ImageLoader } from "../index";

afterEach(() => cleanup());

describe("agents", () => {
  it("draws an agent as a sparkle in a pen, the same for the same app", () => {
    const choice = agentScribbleFor("agent:claude");
    expect(AGENT_SCRIBBLES).toContain(choice.scribble);
    expect(SCRIBBLE_PENS).toContain(choice.pen);
    expect(agentScribbleFor("agent:claude")).toEqual(choice);
  });

  it("draws a known app's mark in its colour on the paper instead of the sparkle", () => {
    const { container } = render(<BotAvatar seed="agent:claude-code" mark="claude" size={20} />);
    const [paper, mark] = container.querySelectorAll("path");
    expect(container.querySelector("[data-agent-mark]")?.getAttribute("data-agent-mark")).toBe(
      "claude",
    );
    expect(paper?.getAttribute("fill")).toBe(SCRIBBLE_PAPER);
    expect(mark?.getAttribute("fill")).toBe(AGENT_MARKS.claude.color);
    expect(container.querySelector("g")).toBeNull();
  });

  it("draws a known app's mark in its colour on the paper instead of the sparkle", () => {
    const { container } = render(<BotAvatar seed="agent:claude-code" mark="claude" size={20} />);
    const [paper, mark] = container.querySelectorAll("path");
    expect(container.querySelector("[data-agent-mark]")?.getAttribute("data-agent-mark")).toBe(
      "claude",
    );
    expect(paper?.getAttribute("fill")).toBe(SCRIBBLE_PAPER);
    expect(mark?.getAttribute("fill")).toBe(AGENT_MARKS.claude.color);
    expect(container.querySelector("g")).toBeNull();
  });
});

describe("people", () => {
  it("shows blank paper, not a doodle, while a person's picture loads", () => {
    let deliver: (url: string | null) => void = () => {};
    const loader: ImageLoader = {
      peek: () => undefined,
      load: (_src, onUrl) => {
        deliver = onUrl;
        return () => {};
      },
    };
    const { container } = render(
      <ImageLoaderContext value={loader}>
        <Avatar seed="user-1" image="https://x/face.png" />
      </ImageLoaderContext>,
    );
    expect(container.querySelectorAll("path")).toHaveLength(1);
    expect(container.querySelector("g")).toBeNull();
    act(() => deliver("blob:face"));
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:face");
  });
});

describe("workspace pictures", () => {
  it("draws a doodle as a squircle picture when asked", () => {
    const choice = scribbleFor("Acme");
    const round = decodeURIComponent(scribbleImage(choice));
    const square = decodeURIComponent(scribbleImage(choice, "squircle"));
    expect(round).not.toContain(SQUIRCLE_PATH);
    expect(square).toContain(SQUIRCLE_PATH);
  });

  it("shows a place's picture cut to the squircle, else a notebook", () => {
    const { container, rerender } = render(<SpaceIcon seed="Acme" image="https://x/y.png" />);
    const image = container.querySelector("image");
    expect(image?.getAttribute("href")).toBe("https://x/y.png");
    const clip = container.querySelector("clipPath");
    expect(image?.getAttribute("clip-path")).toBe(`url(#${clip?.id})`);
    rerender(<SpaceIcon seed="Acme" image={null} />);
    expect(container.querySelector("image")).toBeNull();
  });

  it("reads back the look a saved notebook was made from", () => {
    const look = { cover: "oxblood", band: "cream", emblem: "mingcute:pizza" };
    const image = notebookImage(look, '<path d="M1 1h22v22H1z"/>');
    expect(image.startsWith("data:image/svg+xml,")).toBe(true);
    expect(parseNotebookImage(image)).toEqual(look);
    expect(parseNotebookImage(scribbleImage(scribbleFor("Acme"), "squircle"))).toBeNull();
  });

  it("saves a picked doodle", async () => {
    const onSave = mock(async (_image: string) => {});
    render(
      <AvatarEditor
        seed="Acme"
        image="https://x/y.png"
        shape="squircle"
        title="Picture"
        description="Shown beside its name."
        onSave={onSave}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Choose a doodle" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(decodeURIComponent(onSave.mock.calls[0]![0])).toContain(SQUIRCLE_PATH);
  });

  it("shows the picture without buttons when read-only", () => {
    render(
      <AvatarEditor
        seed="Acme"
        image={null}
        shape="squircle"
        title="Picture"
        description="Owners and admins can change it."
        onSave={async () => {}}
        readOnly
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});
