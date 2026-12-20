// Use the authenticated device from the HTTP upgrade or upload request.
// The untrusted hello.deviceId is optional and cannot select a rollout cohort.
export function syncEnabled(feature: "REPLICA" | "RESUME" | "UPLOAD", deviceId: string): boolean {
  const devices = process.env[`KOTO_HUB_SYNC_${feature}_DEVICES`]?.trim();
  if (devices === undefined || devices === "*") return true;
  return devices.split(",").some((value) => value.trim() === deviceId);
}
