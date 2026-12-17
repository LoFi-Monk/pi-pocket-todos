// The drop-in's `@earendil-works/pi-ai`: pi-ai, plus TypeBox's `Type`, which pi-ai's main entry no longer exports.
// Pi Pocket's extension loader gives a drop-in the same shim (src/server/extension-pi-ai-compat.ts).
export * from "@earendil-works/pi-ai";
export { Type } from "typebox";
