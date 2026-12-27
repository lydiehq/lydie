import { describe, expect, test } from "bun:test";

import { setupKey } from "./TwoFactorDialog.tsx";

describe("two-step verification", () => {
  test("the setup key is the URI's secret in groups of four", () => {
    expect(setupKey("otpauth://totp/Lydie:ada%40x.dev?secret=ABCDEFGHIJKLMN&issuer=Lydie")).toBe(
      "ABCD EFGH IJKL MN",
    );
  });
});
