import { describe, expect, test } from "bun:test";

import {
  fileExtension,
  fileKind,
  fileTypeLabel,
  formatFileSize,
  mayNameFile,
  surelyFile,
} from "./files.ts";

describe("file targets", () => {
  test("a name with an extension may be a file; notes and bases are pages", () => {
    expect(fileExtension("spec.PDF")).toBe("pdf");
    expect(fileExtension("Folder/report.docx")).toBe("docx");
    expect(fileExtension("Budget.numbers")).toBe("numbers");
    expect(fileExtension("data.sqlite")).toBe("sqlite");
    expect(mayNameFile("Notes 1.2")).toBeTrue();
    expect(mayNameFile("Plan")).toBeFalse();
    expect(mayNameFile("Plan.md")).toBeFalse();
    expect(mayNameFile("Tasks.base")).toBeFalse();
  });

  test("only known file extensions are surely files", () => {
    expect(surelyFile("spec.pdf")).toBeTrue();
    expect(surelyFile("song.mp3")).toBeTrue();
    expect(surelyFile("Notes 1.2")).toBeFalse();
  });
});

describe("fileKind", () => {
  test("by content type", () => {
    expect(fileKind("application/pdf", "x")).toBe("pdf");
    expect(fileKind("audio/mpeg", "x.mp3")).toBe("audio");
    expect(fileKind("video/mp4; codecs=avc1", "x.mp4")).toBe("video");
    expect(fileKind("application/zip", "x.zip")).toBe("file");
  });

  test("by name when the type is generic", () => {
    expect(fileKind("application/octet-stream", "spec.pdf")).toBe("pdf");
    expect(fileKind("", "talk.m4a")).toBe("audio");
    expect(fileKind("", "clip.mov")).toBe("video");
    expect(fileKind("text/plain", "notes.pdf")).toBe("file");
  });
});

test("sizes and type labels for the card", () => {
  expect(formatFileSize(512)).toBe("512 B");
  expect(formatFileSize(12_800)).toBe("13 KB");
  expect(formatFileSize(3_500_000)).toBe("3.3 MB");
  expect(fileTypeLabel("application/pdf", "spec.pdf")).toBe("PDF");
  expect(fileTypeLabel("audio/mpeg", "recording")).toBe("Audio");
});
