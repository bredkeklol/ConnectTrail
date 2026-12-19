export const PHONE_CODE_TTL_MS = 5 * 60_000;
export const PHONE_RESEND_COOLDOWN_MS = 60_000;
export const PHONE_MAX_ATTEMPTS = 5;

export function normalizeTurkishMobile(value: string): string | null {
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D/g, "");
  let national = "";
  if (trimmed.startsWith("+")) {
    if (!digits.startsWith("90")) return null;
    national = digits.slice(2);
  } else if (digits.length === 12 && digits.startsWith("90")) {
    national = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith("0")) {
    national = digits.slice(1);
  } else if (digits.length === 10) {
    national = digits;
  } else {
    return null;
  }
  return /^5\d{9}$/.test(national) ? `+90${national}` : null;
}

export function normalizeInternationalMobile(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith("+")) return normalizeTurkishMobile(trimmed);
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  if (digits.startsWith("90")) {
    const national = digits.slice(2);
    return national.length === 10 && /^5\d{9}$/.test(national) ? `+90${national}` : null;
  }
  return `+${digits}`;
}

export function generateOtpCode(): string {
  const value = crypto.getRandomValues(new Uint32Array(1))[0] % 900_000;
  return String(100_000 + value);
}

export async function hashOtpCode(code: string, salt: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${code}`));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}
