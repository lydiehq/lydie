import { describe, expect, test } from "bun:test";

import {
  attachmentRefusal,
  contentTypeOfFile,
  describeSkippedFiles,
  isAttachableContentType,
} from "./attachment-types.ts";

describe("isAttachableContentType", () => {
  test("the core's types, normalised", () => {
    expect(isAttachableContentType("image/png")).toBe(true);
    expect(isAttachableContentType("Image/HEIC; foo=bar")).toBe(true);
    expect(isAttachableContentType("application/octet-stream")).toBe(false);
    expect(isAttachableContentType("image/svg+xml")).toBe(false);
  });
});

describe("contentTypeOfFile", () => {
  test("the browser's type, else the extension's", () => {
    expect(contentTypeOfFile("a.bin", "image/png")).toBe("image/png");
    expect(contentTypeOfFile("IMG_1.HEIC", "")).toBe("image/heic");
    expect(contentTypeOfFile("Folder/notes.docx", "application/octet-stream")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(contentTypeOfFile("Worker.lnk", "")).toBe("application/octet-stream");
  });

  test("an extension followed by the query of the address it was saved from", () => {
    expect(contentTypeOfFile("photo.jpg?version=4", "")).toBe("image/jpeg");
    expect(contentTypeOfFile("photo.jpg%3Fversion%3D4", "")).toBe("image/jpeg");
    // As one arrived in production: the percent signs gone.
    expect(contentTypeOfFile("photo.jpg3fversion3d4", "application/octet-stream")).toBe(
      "image/jpeg",
    );
    expect(contentTypeOfFile("scan.PDF#page=2", "")).toBe("application/pdf");
    // Not a known extension in front of it, nor one hiding in an ordinary name.
    expect(contentTypeOfFile("archive.tar3fx", "")).toBe("application/octet-stream");
    expect(contentTypeOfFile("v1.3final", "")).toBe("application/octet-stream");
    expect(contentTypeOfFile("a.constructor", "")).toBe("application/octet-stream");
  });
});

describe("attachmentRefusal", () => {
  const hostedImport = { hosted: true, importing: true };
  test("the Windows folder from the report", () => {
    const of = (name: string) =>
      attachmentRefusal({ name, contentType: contentTypeOfFile(name) }, hostedImport);
    expect(of("Desktop/Worker.lnk")).toBe("not-imported");
    expect(of("Desktop/SetupStoragePreferences.ps1")).toBe("not-imported");
    expect(of("Desktop/desktop.ini")).toBe("system");
    expect(of("Desktop/Thumbs.db")).toBe("system");
    expect(of("Desktop/~$Report.docx")).toBe("system");
    expect(of("Desktop/data.bin")).toBe("type");
    expect(of("Desktop/IMG_1.heic")).toBeNull();
    expect(of("Desktop/Screenshot.png")).toBeNull();
  });

  test("a folder workspace keeps any type, but an import still leaves programs out", () => {
    const local = (name: string, importing: boolean) =>
      attachmentRefusal(
        { name, contentType: contentTypeOfFile(name) },
        { hosted: false, importing },
      );
    expect(local("data.bin", true)).toBeNull();
    expect(local("run.ps1", true)).toBe("not-imported");
    expect(local("run.ps1", false)).toBeNull();
  });
});

describe("describeSkippedFiles", () => {
  test("names a few, counts the rest", () => {
    expect(describeSkippedFiles([])).toBeNull();
    expect(describeSkippedFiles(["Worker.lnk", "SetupStoragePreferences.ps1"])).toBe(
      "Skipped 2 files Lydie can't attach: Worker.lnk, SetupStoragePreferences.ps1",
    );
    expect(describeSkippedFiles(["a", "b", "c", "d", "e"])).toBe(
      "Skipped 5 files Lydie can't attach: a, b, c and 2 more",
    );
  });
});
