import { describe, expect, it, vi } from "vitest";
import { ownOriginOnly } from "./ownOriginOnly";

describe("ownOriginOnly", () => {
  function scope() {
    const fetch = vi.fn(async () => new Response("ok"));
    const s = { fetch: fetch as unknown as typeof globalThis.fetch, location: { href: "https://app.example.test/_next/static/worker.js" } };
    ownOriginOnly(s);
    return { s, fetch };
  }

  it("lets requests to the worker's own origin through", async () => {
    const { s, fetch } = scope();
    await s.fetch("/models/deeplab_v3.tflite");
    await s.fetch("https://app.example.test/vendor/mediapipe/vision_wasm_internal.wasm");
    await s.fetch(new Request("https://app.example.test/models/x"));
    await s.fetch("data:application/octet-stream;base64,AAAA");
    await s.fetch("blob:https://app.example.test/0a1b2c3d");
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(fetch.mock.calls[0]).toEqual(["/models/deeplab_v3.tflite", undefined]);
  });

  it("refuses MediaPipe's metrics upload and any other origin without sending it", async () => {
    const { s, fetch } = scope();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(s.fetch("https://odml.pa.googleapis.com/v1/log", { method: "POST" })).rejects.toThrow("does not contact other servers (odml.pa.googleapis.com)");
    await expect(s.fetch(new Request("http://app.example.test/x"))).rejects.toThrow(TypeError);
    await expect(s.fetch("https://app.example.test:8443/x")).rejects.toThrow(TypeError);
    await expect(s.fetch("http://[bad")).rejects.toThrow(TypeError); // malformed: rejects, does not throw
    expect(fetch).not.toHaveBeenCalled();
    await expect(s.fetch("https://odml.pa.googleapis.com/v1/log")).rejects.toThrow(TypeError);
    expect(warn.mock.calls).toEqual([
      ["Refused a request to odml.pa.googleapis.com: the on-device AI contacts no other server."],
      ["Refused a request to app.example.test: the on-device AI contacts no other server."],
      ["Refused a request to app.example.test:8443: the on-device AI contacts no other server."],
    ]);
    warn.mockRestore();
  });
});
