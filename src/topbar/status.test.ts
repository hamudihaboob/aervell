import { describe, expect, it } from "vitest";
import { volumeIcon, wifiIcon } from "./status";

describe("wifiIcon", () => {
  it("shows Wi-Fi when on, offline when off", () => {
    expect(wifiIcon({ wifi: true, ethernet: false })).toBe("wifi");
    expect(wifiIcon({ wifi: false, ethernet: false })).toBe("offline");
  });
  it("shows the cable on a PC without Wi-Fi", () => {
    expect(wifiIcon({ wifi: null, ethernet: true })).toBe("ethernet");
    expect(wifiIcon({ wifi: null, ethernet: false })).toBe("offline");
  });
  it("shows Wi-Fi before the state arrives", () => {
    expect(wifiIcon(null)).toBe("wifi");
  });
});

describe("volumeIcon", () => {
  it("is crossed out when muted or at zero", () => {
    expect(volumeIcon([40, false])).toBe("volume");
    expect(volumeIcon([40, true])).toBe("volume-off");
    expect(volumeIcon([0, false])).toBe("volume-off");
    expect(volumeIcon(null)).toBe("volume");
  });
});
