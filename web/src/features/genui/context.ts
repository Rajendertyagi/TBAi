/** Reasoning-panel flag for GenUI fences. Tiny on purpose: imported by the
 * reasoning renderer, so it must not pull the GenUI stack into the startup chunk. */
import { createContext } from "react";

/** True inside a reasoning panel: spec fences render as plain code. */
export const GenUIReasoningContext = createContext(false);
