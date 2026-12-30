// The parts of the built-in commands a host that runs a preset in its own editor calls by
// itself. Each takes the names of a definition's nodes first (`namesIn`).
export { namesIn } from "../definition/load";
export type { Names } from "../names";
export { closedEnds } from "./caret-below";
export { insertReferences } from "./files";
export { imageText, isImageTarget } from "./images";
export { headingAsLine } from "./paste";
export { parseReference, referenceLabel, referenceSource } from "./references";
export type { Reference } from "./references";
export {
  canTurnInto,
  canTurnRangeInto,
  turnInto,
  TURN_INTO_TYPES,
  turnIntoTargets,
  turnIntoTypeOf,
} from "./turn-into";
export type { TurnIntoType } from "./turn-into";
