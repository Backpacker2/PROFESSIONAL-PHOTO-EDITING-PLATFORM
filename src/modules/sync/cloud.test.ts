import { afterEach, describe, expect, it, vi } from "vitest";
import { cloudClient, cloudConfig } from "./cloud";

afterEach(() => vi.unstubAllEnvs());

describe("cloud configuration", () => {
  const project = () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.example");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  };

  it("is off without a Supabase project", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(cloudConfig()).toBeNull();
  });

  it("uses the configured project in the web app", () => {
    project();
    expect(cloudConfig()).toEqual({ url: "https://project.supabase.example", anonKey: "anon" });
  });

  it("is off in the local-only app, even with a project configured", () => {
    project();
    vi.stubEnv("NEXT_PUBLIC_BUILD_TARGET", "local");
    expect(cloudConfig()).toBeNull();
    expect(cloudClient()).toBeNull();
  });
});
