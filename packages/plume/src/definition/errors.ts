export type Issue = { path: string; message: string };

// A definition that cannot be used, with every problem found and where: `commands.bold[0].mark`.
export class PlumeDefinitionError extends Error {
  constructor(readonly issues: readonly Issue[]) {
    super(
      `plume: not a valid definition\n${issues
        .map(({ path, message }) => `  ${path || "(the document)"}: ${message}`)
        .join("\n")}`,
    );
    this.name = "PlumeDefinitionError";
  }
}
