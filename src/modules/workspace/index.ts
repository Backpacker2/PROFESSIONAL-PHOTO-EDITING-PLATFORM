/**
 * Public API of the workspace module: what the app's components, state and shared helpers use.
 * Components, state and src/lib import modules only through this file (enforced by ESLint);
 * modules and workers import each other's files directly, which keeps worker bundles small
 * and avoids import cycles between modules.
 */
export { BUILT_IN_WORKSPACES, DEFAULT_WORKSPACE_ID, PANELS, PANEL_IDS, WIDTH_MAX, WIDTH_MIN, hiddenPanels, normalizeWorkspace, placePanel, removePanel, sectionsOf, shiftPanel, togglePin, visiblePanels } from "./workspaces";
export type { Column, PanelId, Workspace } from "./workspaces";
