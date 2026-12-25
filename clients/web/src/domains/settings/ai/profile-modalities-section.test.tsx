import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ProfileModalitiesSection } from "@/domains/settings/ai/profile-modalities-section";

afterEach(() => {
  cleanup();
});

describe("ProfileModalitiesSection", () => {
  test("keeps the support switch disabled until the modality is enabled", () => {
    const changes: unknown[] = [];
    render(
      <ProfileModalitiesSection
        provider="openrouter"
        value={{}}
        onChange={(next) => changes.push(next)}
        expanded
        collapsible={false}
      />,
    );

    const supportImage = screen.getByRole("switch", {
      name: "Model supports Image",
    });
    expect(supportImage).toHaveProperty("disabled", true);

    fireEvent.click(screen.getByRole("switch", { name: "Enable Image" }));
    expect(changes[0]).toEqual({
      image: { enabled: true, supported: false },
    });
  });

  test("turning images off on a subscription records it", () => {
    const changes: unknown[] = [];
    render(
      <ProfileModalitiesSection
        provider="claude-agent-sdk"
        value={{}}
        onChange={(next) => changes.push(next)}
        expanded
        collapsible={false}
      />,
    );

    const enableImage = screen.getByRole("switch", { name: "Enable Image" });
    expect(enableImage.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(enableImage);
    expect(changes[0]).toEqual({ image: { enabled: false } });
  });

  test("collapsible trigger starts closed", () => {
    render(
      <ProfileModalitiesSection
        provider="openrouter"
        value={{}}
        onChange={() => {}}
        expanded={false}
        collapsible
      />,
    );

    const trigger = screen.getByRole("button", { name: "Modalities" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("switch", { name: "Enable Image" })).toBeNull();
  });
});
