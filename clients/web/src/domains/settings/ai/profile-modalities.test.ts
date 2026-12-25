import { afterEach, describe, expect, test } from "bun:test";
import { cleanup } from "@testing-library/react";

import {
  defaultModality,
  modalityEnabled,
  modalitySupported,
  parseInputModalities,
  profileUsesFreeTextModel,
  serializeInputModalities,
} from "@/domains/settings/ai/profile-modalities";

afterEach(() => {
  cleanup();
});

describe("profileUsesFreeTextModel", () => {
  test("is true for empty-catalog providers once a model is set", () => {
    expect(profileUsesFreeTextModel("openai-compatible", "qwen2.5-vl")).toBe(
      true,
    );
    expect(profileUsesFreeTextModel("litellm", "gpt-4o")).toBe(true);
    expect(profileUsesFreeTextModel("opencode", "opencode/glm-5")).toBe(true);
  });

  test("is false until both provider and model are chosen", () => {
    expect(profileUsesFreeTextModel("openai-compatible", "")).toBe(false);
    expect(profileUsesFreeTextModel("", "qwen2.5-vl")).toBe(false);
  });

  test("is false for a cataloged Anthropic model", () => {
    expect(profileUsesFreeTextModel("anthropic", "claude-opus-4-8")).toBe(
      false,
    );
  });

  test("is true for a custom id on a catalog provider", () => {
    expect(profileUsesFreeTextModel("openrouter", "tencent/hy3")).toBe(true);
  });
});

describe("serializeInputModalities", () => {
  test("omits the free-text defaults", () => {
    expect(serializeInputModalities("openrouter", {})).toBeNull();
  });

  test("persists an enabled image that declares support", () => {
    expect(
      serializeInputModalities("openrouter", {
        image: { enabled: true, supported: true },
      }),
    ).toEqual({
      image: { enabled: true, supported: true },
    });
  });
});

describe("subscription models", () => {
  for (const provider of ["claude-agent-sdk", "chatgpt"]) {
    test(`${provider} starts with images on and saves only turning them off`, () => {
      expect(profileUsesFreeTextModel(provider, "any-model")).toBe(true);
      expect(modalityEnabled(provider, "image", undefined)).toBe(true);
      expect(modalityEnabled(provider, "audio", undefined)).toBe(false);
      expect(serializeInputModalities(provider, {})).toBeNull();
      expect(
        serializeInputModalities(provider, {
          image: { enabled: true, supported: true },
        }),
      ).toBeNull();
      expect(
        serializeInputModalities(provider, { image: { enabled: false } }),
      ).toEqual({ image: { enabled: false } });
    });
  }
});

describe("display helpers", () => {
  test("image and audio start off and unsupported", () => {
    expect(defaultModality("openrouter", "image")).toBe(false);
    expect(defaultModality("openrouter", "audio")).toBe(false);
    expect(modalityEnabled("openrouter", "image", undefined)).toBe(false);
    expect(modalityEnabled("openrouter", "audio", undefined)).toBe(false);
    expect(modalitySupported("openrouter", "image", undefined, false)).toBe(
      false,
    );
    expect(
      modalitySupported(
        "openrouter",
        "image",
        { enabled: true, supported: true },
        true,
      ),
    ).toBe(true);
  });
});

describe("parseInputModalities", () => {
  test("reads a stored override and ignores junk", () => {
    expect(
      parseInputModalities({
        image: { enabled: true, supported: true },
        extra: { enabled: true },
        audio: "yes",
      }),
    ).toEqual({
      image: { enabled: true, supported: true },
    });
  });
});
