import { describe, expect, it } from "vitest";
import {
  extractInlineKotoReferenceUris,
  formatKotoUri,
  KotoUriError,
  kotoUriStringSchema,
  parseKotoUri,
  parseMindContextReferenceUri,
  safeParseKotoUri,
  safeParseMindContextReferenceUri,
} from "./index.ts";

describe("@koto/protocol koto:// URI parser and serializer", () => {
  it("parses and formats cross-machine machine, project, and session URIs", () => {
    const machineUri = "koto://machine/mac-studio";
    const parsedMachine = parseKotoUri(machineUri);
    expect(parsedMachine).toEqual({
      kind: "machine",
      machineId: "mac-studio",
    });
    expect(formatKotoUri(parsedMachine)).toBe(machineUri);

    const projectUri = "koto://machine/mac-studio/project/proj_koto";
    const parsedProject = parseKotoUri(projectUri);
    expect(parsedProject).toEqual({
      kind: "project",
      machineId: "mac-studio",
      projectId: "proj_koto",
    });
    expect(formatKotoUri(parsedProject)).toBe(projectUri);

    const sessionUri = "koto://machine/mac-studio/project/proj_koto/session/sess-01";
    const parsedSession = parseKotoUri(sessionUri);
    expect(parsedSession).toEqual({
      kind: "session",
      machineId: "mac-studio",
      projectId: "proj_koto",
      sessionId: "sess-01",
    });
    expect(formatKotoUri(parsedSession)).toBe(sessionUri);
  });

  it("parses and formats Mind kanban task URIs", () => {
    const uri = "koto://kanban/task-42";
    const parsed = parseKotoUri(uri);
    expect(parsed).toEqual({
      kind: "kanban",
      taskId: "task-42",
    });
    expect(formatKotoUri(parsed)).toBe(uri);
  });

  it("parses and formats device enrollment URIs for client and machine roles", () => {
    const clientEnroll =
      "koto://enroll?hub=https%3A%2F%2Fhub.koto.example%3A443&code=OTC-987654&role=client";
    const parsedClient = parseKotoUri(clientEnroll);
    expect(parsedClient).toEqual({
      kind: "enroll",
      hub: "https://hub.koto.example:443",
      code: "OTC-987654",
      role: "client",
    });
    expect(formatKotoUri(parsedClient)).toBe(clientEnroll);

    const machineEnroll = parseKotoUri(
      "KOTO://enroll?role=machine&code=one-time-code&hub=http://127.0.0.1:8443",
    );
    expect(machineEnroll).toEqual({
      kind: "enroll",
      hub: "http://127.0.0.1:8443",
      code: "one-time-code",
      role: "machine",
    });
    expect(formatKotoUri(machineEnroll)).toBe(
      "koto://enroll?hub=http%3A%2F%2F127.0.0.1%3A8443&code=one-time-code&role=machine",
    );
  });

  it("round-trips percent-encoded identifiers cleanly", () => {
    const encoded = formatKotoUri({
      kind: "session",
      machineId: "mac@home",
      projectId: "proj+1",
      sessionId: "sess:2026",
    });
    expect(parseKotoUri(encoded)).toEqual({
      kind: "session",
      machineId: "mac@home",
      projectId: "proj+1",
      sessionId: "sess:2026",
    });
  });

  it("validates strings via kotoUriStringSchema and safeParseKotoUri", () => {
    expect(kotoUriStringSchema.parse("koto://kanban/task-1")).toBe("koto://kanban/task-1");
    expect(() => kotoUriStringSchema.parse("https://example.com")).toThrow();

    const ok = safeParseKotoUri("koto://kanban/task-1");
    expect(ok).toEqual({ ok: true, value: { kind: "kanban", taskId: "task-1" } });

    const err = safeParseKotoUri("koto://invalid/path");
    expect(err.ok).toBe(false);
  });

  it("rejects malformed, ambiguous, or unsafe URIs", () => {
    const invalidUris = [
      "",
      "not-a-uri",
      "https://machine/m1/project/p1",
      "koto://unknown/123",
      "koto://machine/",
      "koto://machine/m1/project/",
      "koto://machine//project/p1",
      "koto://machine/m1/project/p1/session/",
      "koto://machine/m1/project/p1/session/s1/extra",
      "koto://machine/m1/other/p1",
      "koto://kanban/",
      "koto://kanban/t1/extra",
      "koto://kanban/..",
      "koto://kanban/.",
      "koto://kanban/a%2Fb",
      "koto://kanban/task-1?unexpected=1",
      "koto://kanban/task-1#fragment",
      "koto://enroll/extra?hub=https://hub.example&code=abc&role=client",
      "koto://enroll?code=abc&role=client",
      "koto://enroll?hub=https://hub.example&role=client",
      "koto://enroll?hub=https://hub.example&code=abc",
      "koto://enroll?hub=https://hub.example&code=abc&role=hub",
      "koto://enroll?hub=ftp://hub.example&code=abc&role=client",
      "koto://enroll?hub=not-a-url&code=abc&role=client",
      "koto://enroll?hub=https://hub.example&code=abc&role=client&extra=1",
      "koto://enroll?hub=https://hub.example&code=abc&role=client&role=machine",
      "koto://enroll?hub=https://hub.example&code=abc&role=client#frag",
    ];

    for (const uri of invalidUris) {
      expect(() => parseKotoUri(uri), `Expected invalid URI to throw: ${uri}`).toThrow(
        KotoUriError,
      );
    }
  });

  it("rejects invalid programmatic inputs in formatKotoUri", () => {
    expect(() =>
      formatKotoUri({
        kind: "kanban",
        taskId: "",
      }),
    ).toThrow(KotoUriError);

    expect(() =>
      formatKotoUri({
        kind: "kanban",
        taskId: "a/b",
      }),
    ).toThrow(KotoUriError);

    expect(() =>
      formatKotoUri({
        kind: "enroll",
        hub: "ftp://bad.example",
        code: "123",
        role: "client",
      }),
    ).toThrow(KotoUriError);
  });

  it("parses canonical and shorthand @koto:// Mind context reference URIs and rejects enroll/malformed URIs", () => {
    expect(parseMindContextReferenceUri("@koto://machine/mac-studio")).toEqual({
      kind: "machine",
      uri: "koto://machine/mac-studio",
      machineId: "mac-studio",
    });
    expect(parseMindContextReferenceUri("koto://machine/mac-studio/project/proj-1")).toEqual({
      kind: "project",
      uri: "koto://machine/mac-studio/project/proj-1",
      machineId: "mac-studio",
      projectId: "proj-1",
    });
    expect(parseMindContextReferenceUri("@koto://project/mac-studio/proj-1")).toEqual({
      kind: "project",
      uri: "koto://machine/mac-studio/project/proj-1",
      machineId: "mac-studio",
      projectId: "proj-1",
    });
    expect(parseMindContextReferenceUri("koto://project/proj-1")).toEqual({
      kind: "project",
      uri: "koto://project/proj-1",
      projectId: "proj-1",
    });
    expect(
      parseMindContextReferenceUri("@koto://machine/mac-studio/project/proj-1/session/sess-9"),
    ).toEqual({
      kind: "session",
      uri: "koto://machine/mac-studio/project/proj-1/session/sess-9",
      machineId: "mac-studio",
      projectId: "proj-1",
      sessionId: "sess-9",
    });
    expect(parseMindContextReferenceUri("@koto://session/sess-9")).toEqual({
      kind: "session",
      uri: "koto://session/sess-9",
      sessionId: "sess-9",
    });
    expect(parseMindContextReferenceUri("@koto://kanban/task-42")).toEqual({
      kind: "kanban",
      uri: "koto://kanban/task-42",
      taskId: "task-42",
    });

    expect(
      safeParseMindContextReferenceUri(
        "koto://enroll?hub=https://hub.example&code=secret&role=client",
      ).ok,
    ).toBe(false);
    expect(safeParseMindContextReferenceUri("@koto://session/../etc").ok).toBe(false);
    expect(safeParseMindContextReferenceUri("@koto://project/").ok).toBe(false);
    expect(safeParseMindContextReferenceUri("@koto://project/a/b/c").ok).toBe(false);
  });

  it("extracts deduplicated inline @koto:// reference URIs from prompt text", () => {
    const prompt = [
      "Please compare @koto://session/sess-1, @koto://project/mac-1/proj-a and",
      "(@koto://kanban/task-99). Also inspect @koto://machine/mac-1 and duplicate @koto://session/sess-1!",
      "Ignore invalid @koto://enroll?hub=https://x&code=1&role=client and @koto://unknown/foo.",
    ].join(" ");

    expect(extractInlineKotoReferenceUris(prompt)).toEqual([
      "koto://session/sess-1",
      "koto://machine/mac-1/project/proj-a",
      "koto://kanban/task-99",
      "koto://machine/mac-1",
    ]);
  });
});
