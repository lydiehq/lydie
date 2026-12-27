import { z } from "zod";

import { definitionSchema } from "../src/definition/schema";
import { standardDefinition } from "../src/index";

export const documents = (): Record<string, unknown> => ({
  "standard.json": standardDefinition(),
  "schema.json": z.toJSONSchema(definitionSchema, { unrepresentable: "any", reused: "ref" }),
});
