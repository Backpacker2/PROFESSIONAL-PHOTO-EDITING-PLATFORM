import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_RETOUCH_AREA, retouchArea } from "@/modules/develop/retouch";
import { defaultSettings, type DevelopSettings } from "@/modules/develop/settings";
import { useDevelop } from "./developStore";
import { addSpot, removeSpot, spotsNow, useRetouchEdit } from "./retouchEditStore";

/** Develop with an open edit but no photo: `apply` just stores the settings. */
function openEdit(): void {
  useDevelop.setState({
    settings: defaultSettings(),
    source: null,
    apply: async (next: DevelopSettings) => useDevelop.setState({ settings: next }),
  } as Partial<ReturnType<typeof useDevelop.getState>>);
}

describe("spot budget in the spot removal tool", () => {
  beforeEach(() => {
    openEdit();
    useRetouchEdit.setState({ active: true, selectedId: null, limit: false, tool: { kind: "clone", radius: 0.25, feather: 30, opacity: 100 } });
  });

  it("refuses a spot past the budget, then shows the limit until a spot fits again", async () => {
    const fit = Math.floor(MAX_RETOUCH_AREA / (Math.PI * 0.25 * 0.25));
    for (let i = 0; i < fit; i++) await addSpot(0.1 + i * 0.1, 0.5);
    expect(spotsNow()).toHaveLength(fit);
    expect(useRetouchEdit.getState().limit).toBe(false);

    await addSpot(0.9, 0.9);
    expect(spotsNow()).toHaveLength(fit);
    expect(useRetouchEdit.getState().limit).toBe(true);
    expect(retouchArea(spotsNow())).toBeLessThanOrEqual(MAX_RETOUCH_AREA);

    // A smaller tool fits: the message goes away.
    useRetouchEdit.getState().setTool({ radius: 0.02 });
    expect(useRetouchEdit.getState().limit).toBe(false);
    useRetouchEdit.getState().setTool({ radius: 0.25 });
    await addSpot(0.9, 0.9);
    expect(useRetouchEdit.getState().limit).toBe(true);

    // Deleting a spot makes room: the message goes away without another click.
    await removeSpot(spotsNow()[0].id);
    expect(useRetouchEdit.getState().limit).toBe(false);
  });
});
