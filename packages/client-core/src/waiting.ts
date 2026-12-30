export function requiresConfirmation(createdAt: number, now: number) {
  const age = now - createdAt;
  return !Number.isFinite(age) || age < 0 || age > 600_000;
}
