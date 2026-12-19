/**
 * The office world: built from the layout table (layout/officeLayout.ts, docs/OFFICE.md §3.7).
 * Every tile, piece of furniture, seat, team, door, aisle and light is data there; this module
 * only builds the engine's `WorldDef` from it and, in development, checks the table when the
 * engine loads (the unit tests check it too: tests/unit/renderer/engine/layout.test.ts).
 */
import { worldFromLayout } from './layout/build';
import { OFFICE_LAYOUT } from './layout/officeLayout';
import { formatLayoutIssues, validateLayout } from './layout/validate';
import type { WorldDef } from './types';

export { OFFICE_LAYOUT };

export const OFFICE_COLS = OFFICE_LAYOUT.cols;
export const OFFICE_ROWS = OFFICE_LAYOUT.rows;

if (import.meta.env?.DEV) {
  const issues = validateLayout(OFFICE_LAYOUT);
  if (issues.length > 0) console.error(`[office] the layout table has ${issues.length} problem(s):\n${formatLayoutIssues(issues)}`);
}

export const OFFICE_WORLD: WorldDef = worldFromLayout(OFFICE_LAYOUT);
