// On a Bun without the linter, `bun lint` runs the "lint" script, which would call this file forever.
if (Bun.semver.order(Bun.version, "1.4.6") < 0) {
  console.error(
    `bun lint needs Bun 1.4.6 or newer, this is ${Bun.version}. Run: bun upgrade --canary`,
  );
  process.exit(1);
}

const { exitCode } = Bun.spawnSync(
  [process.execPath, "lint", "--type-aware", "--no-script", ...process.argv.slice(2)],
  { stdio: ["inherit", "inherit", "inherit"] },
);
process.exit(exitCode);
