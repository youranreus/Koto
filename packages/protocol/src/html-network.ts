import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";

const blocked = new BlockList();
for (const [addr, len] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  blocked.addSubnet(addr, len, isIP(addr) === 6 ? "ipv6" : "ipv4");

export async function resolvePreviewAddress(
  url: URL,
  dns = async (host: string) => (await lookup(host, { all: true })).map((result) => result.address),
) {
  const host = url.hostname.replace(/^\[|\]$|\.$/g, "");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    (!isIP(host) &&
      (!host.includes(".") || /\.(localhost|local|internal|lan|home|arpa)$/i.test(host)))
  )
    throw Error("仅允许公网地址。");
  const addresses = isIP(host) ? [host] : await dns(host);
  const local = new BlockList();
  for (const entries of Object.values(networkInterfaces()))
    for (const entry of entries ?? [])
      local.addAddress(entry.address, entry.family === "IPv6" ? "ipv6" : "ipv4");
  for (const address of addresses) {
    const family = isIP(address) === 6 ? "ipv6" : "ipv4";
    if (
      !isIP(address) ||
      (family === "ipv6" && !/^[23][0-9a-f]{3}:/i.test(address)) ||
      blocked.check(address, family) ||
      local.check(address, family)
    )
      throw Error("页面不能访问本机或内网。");
  }
  if (!addresses[0]) throw Error("没有可用的公网地址。");
  return addresses[0];
}

import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";

async function dispatch(
  url: URL,
  ip: string,
  headers: Headers,
  method: string,
  signal: AbortSignal,
  body?: Buffer,
) {
  return new Promise<Response>((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    // Connect directly to the validated IP. Keep the original hostname for TLS and Host only.
    const req = client.request(
      {
        hostname: ip,
        port: url.port || undefined,
        path: url.pathname + url.search,
        agent: false,
        servername: isIP(url.hostname.replace(/^\[|\]$/g, "")) ? "" : url.hostname,
        method,
        signal,
        headers: { ...Object.fromEntries(headers), host: url.host, "accept-encoding": "identity" },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status > 599) {
          res.destroy();
          reject(Error("无效的网络响应。"));
          return;
        }
        const out = new Headers();
        for (const key of [
          "content-type",
          "content-length",
          "content-range",
          "accept-ranges",
          "location",
          "access-control-allow-origin",
          "access-control-allow-methods",
          "access-control-allow-headers",
        ]) {
          const value = res.headers[key];
          if (typeof value === "string") out.set(key, value);
        }
        const empty = method === "HEAD" || [204, 205, 304].includes(status);
        if (empty) res.resume();
        resolve(
          new Response(empty ? null : (Readable.toWeb(res) as Response["body"]), {
            status,
            headers: out,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

export async function fetchPreviewResource(request: Request, send = dispatch): Promise<Response> {
  let url = new URL(request.url);
  let method = request.method;
  if (!["GET", "HEAD", "POST", "OPTIONS"].includes(method)) throw Error("页面不支持此请求。");
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30000)]);
  const headers = new Headers();
  for (const key of [
    "accept",
    "range",
    "content-type",
    "access-control-request-method",
    "access-control-request-headers",
  ]) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  if (request.headers.has("origin")) headers.set("origin", "null");
  let body = method === "POST" ? Buffer.from(await request.arrayBuffer()) : undefined;
  for (let n = 0; n <= 5; n++) {
    signal.throwIfAborted();
    const ip = await resolvePreviewAddress(url);
    const response = await send(url, ip, headers, method, signal, body);
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    if (response.status === 303 || (method === "POST" && [301, 302].includes(response.status))) {
      method = "GET";
      body = undefined;
    }
    url = new URL(location, url);
  }
  throw Error("页面跳转次数过多。");
}
