import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { MachineFormFactor } from "@koto/protocol";

export function macFormFactor(model: string): MachineFormFactor | undefined {
  if (/^MacBook/i.test(model)) return "laptop";
  if (/^Mac\s*(mini|Studio)/i.test(model)) return "mini";
  if (/^iMac/i.test(model)) return "all-in-one";
  if (/^Mac\s*Pro/i.test(model)) return "desktop";
  if (/^Xserve/i.test(model)) return "server";
  return undefined;
}

// SMBIOS Type 3 chassis codes. Virtual machines often report an unspecified chassis.
export function chassisFormFactor(
  code: number,
  vendor = "",
  product = "",
): MachineFormFactor | undefined {
  // Some cloud instances expose the generic desktop chassis (3).
  if (
    /^(Amazon EC2|Alibaba Cloud|Tencent Cloud|DigitalOcean|OpenStack Foundation)$/i.test(vendor) ||
    /^(Google Compute Engine|OpenStack Nova|Alibaba Cloud ECS|CVM)$/i.test(product)
  )
    return "server";
  if ([8, 9, 10, 14, 31, 32].includes(code)) return "laptop";
  if ([3, 4, 5, 6, 7].includes(code)) return "desktop";
  if (code === 13) return "all-in-one";
  if ([35, 36].includes(code)) return "mini";
  if ([17, 23, 28, 29].includes(code)) return "server";
  return undefined;
}

export async function detectFormFactor(): Promise<MachineFormFactor | undefined> {
  try {
    if (process.platform === "darwin") {
      // Recent hw.model identifiers (e.g. Mac15,6) don't encode the product family.
      const { stdout } = await promisify(execFile)(
        "/usr/sbin/system_profiler",
        ["SPHardwareDataType", "-json"],
        { timeout: 3000 },
      );
      return macFormFactor(JSON.parse(stdout).SPHardwareDataType[0].machine_name);
    }
    if (process.platform === "linux") {
      const [chassis, vendor, product] = await Promise.all(
        ["chassis_type", "sys_vendor", "product_name"].map(async (field) =>
          (await readFile(`/sys/class/dmi/id/${field}`, "utf8").catch(() => "")).trim(),
        ),
      );
      return chassisFormFactor(Number(chassis), vendor, product);
    }
  } catch {
    // Hardware metadata is optional, including on headless or restricted systems.
  }
  return undefined;
}
