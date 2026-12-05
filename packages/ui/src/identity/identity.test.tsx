import { afterEach, describe, expect, it, mock } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import {
  AGENT_MARKS,
  AGENT_SCRIBBLES,
  agentScribbleFor,
  AvatarEditor,
  BotAvatar,
  randomScribbleImage,
  SCRIBBLE_PAPER,
  SCRIBBLE_PENS,
  scribbleFor,
  scribbleImage,
  SpaceIcon,
  SQUIRCLE_PATH,
} from "../index";

afterEach(() => cleanup());

describe("agents", () => {
  it("draws an agent as a sparkle in a pen on paper, the same for the same app", () => {
    const choice = agentScribbleFor("agent:claude");
    expect(AGENT_SCRIBBLES).toContain(choice.scribble);
    expect(SCRIBBLE_PENS).toContain(choice.pen);
    expect(agentScribbleFor("agent:claude")).toEqual(choice);

    const { container } = render(<BotAvatar seed="agent:claude" size={20} />);
    const [paper, ...strokes] = container.querySelectorAll("path");
    expect(paper?.getAttribute("fill")).toBe(SCRIBBLE_PAPER);
    expect(container.querySelector("g")?.getAttribute("stroke")).toBe(choice.pen);
    expect(strokes).toHaveLength(choice.scribble.strokes().length);
  });

  it("shows an agent's logo, and the person it worked for as a badge", () => {
    const { container } = render(
      <BotAvatar seed="agent:cursor" logo="https://x/cursor.png" behalf={{ seed: "maya" }} />,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe("https://x/cursor.png");
    expect(container.querySelectorAll("[data-avatar]")).toHaveLength(1);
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

describe("workspace pictures", () => {
  it("draws a doodle as a squircle picture when asked", () => {
    const choice = scribbleFor("Acme");
    const round = decodeURIComponent(scribbleImage(choice));
    const square = decodeURIComponent(scribbleImage(choice, "squircle"));
    expect(round).not.toContain(SQUIRCLE_PATH);
    expect(square).toContain(SQUIRCLE_PATH);
  });

  it("shows a place's picture cut to the squircle, else its doodle", () => {
    const { container, rerender } = render(<SpaceIcon seed="Acme" image="https://x/y.png" />);
    const image = container.querySelector("image");
    expect(image?.getAttribute("href")).toBe("https://x/y.png");
    const clip = container.querySelector("clipPath");
    expect(image?.getAttribute("clip-path")).toBe(`url(#${clip?.id})`);
    rerender(<SpaceIcon seed="Acme" image={null} />);
    expect(container.querySelector("image")).toBeNull();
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

  it("picks a random doodle for a new picture", () => {
    const image = decodeURIComponent(randomScribbleImage("squircle"));
    expect(image).toStartWith("data:image/svg+xml,<svg");
    expect(image).toContain(SQUIRCLE_PATH);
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
