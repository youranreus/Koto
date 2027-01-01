import { expect, it } from "vitest";
import { resolvePreviewAddress } from "./html-network.ts";

it("pins public addresses and rejects mixed private DNS, local names and embedded private addresses", async () => {
  const dns = async () => ["93.184.216.34"];
  expect(await resolvePreviewAddress(new URL("https://cdn.example/a"), dns)).toBe("93.184.216.34");
  for (const host of [
    "localhost",
    "127.1",
    "[::ffff:127.0.0.1]",
    "[fc00::1]",
    "10.1.2.3",
    "169.254.169.254",
    "[2002:7f00::]",
    "printer.local",
    "[::1]",
    "192.168.2.1",
    "172.16.1.1",
  ]) {
    await expect(resolvePreviewAddress(new URL("http://" + host), dns)).rejects.toThrow();
  }
  await expect(
    resolvePreviewAddress(new URL("https://cdn.example"), async () => ["93.184.216.34", "::1"]),
  ).rejects.toThrow();
});

import { fetchPreviewResource } from "./html-network.ts";

it("rechecks redirects before dispatching another request and strips credentials", async () => {
  const sent: string[] = [];
  await expect(
    fetchPreviewResource(
      new Request("https://93.184.216.34/", {
        headers: { Cookie: "secret", Authorization: "secret" },
      }),
      async (url, ip, headers) => {
        sent.push(ip);
        expect(headers.has("Cookie")).toBe(false);
        expect(headers.has("Authorization")).toBe(false);
        return Response.redirect("http://127.0.0.1/", 302);
      },
    ),
  ).rejects.toThrow("本机");
  expect(sent).toEqual(["93.184.216.34"]);
});
