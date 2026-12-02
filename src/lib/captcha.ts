import { randomInt } from "crypto";
import { nanoid } from "nanoid";

// Store for captcha verification (in-memory, will reset on server restart)
const captchaStore = new Map<string, { code: string; expiresAt: number }>();
const CAPTCHA_EXPIRY = 5 * 60 * 1000; // 5 minutes
const CAPTCHA_LENGTH = 4;
const MAX_CAPTCHA_STORE_SIZE = 5000;

// Generate random captcha code using CSPRNG
function generateCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  let code = "";
  for (let i = 0; i < CAPTCHA_LENGTH; i++) {
    code += chars.charAt(randomInt(chars.length));
  }
  return code;
}

// Generate SVG image for captcha
function generateSVG(code: string): string {
  const width = 120;
  const height = 40;
  const fontSize = 24;
  const chars = code.split("");

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`;

  // Background
  svg += `<rect width="100%" height="100%" fill="#f0f0f0"/>`;

  // Noise lines
  for (let i = 0; i < 5; i++) {
    const x1 = randomInt(width);
    const y1 = randomInt(height);
    const x2 = randomInt(width);
    const y2 = randomInt(height);
    const color = `rgb(${randomInt(200)},${randomInt(200)},${randomInt(200)})`;
    svg += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="1"/>`;
  }

  // Noise dots
  for (let i = 0; i < 30; i++) {
    const x = randomInt(width);
    const y = randomInt(height);
    const color = `rgb(${randomInt(200)},${randomInt(200)},${randomInt(200)})`;
    svg += `<circle cx="${x}" cy="${y}" r="1" fill="${color}"/>`;
  }

  // Text
  chars.forEach((char, index) => {
    const x = 20 + index * 25;
    const y = 28 + randomInt(-5, 6);
    const rotate = randomInt(-15, 16);
    const color = `rgb(${randomInt(100)},${randomInt(100)},${randomInt(100)})`;
    svg += `<text x="${x}" y="${y}" font-family="Arial" font-size="${fontSize}" fill="${color}" transform="rotate(${rotate}, ${x}, ${y})">${char}</text>`;
  });

  svg += `</svg>`;
  return svg;
}

export interface CaptchaResult {
  captchaId: string;
  svg: string;
}

// Generate new captcha
export function generateCaptcha(): CaptchaResult {
  cleanupExpiredCaptchas();

  while (captchaStore.size >= MAX_CAPTCHA_STORE_SIZE) {
    const oldestKey = captchaStore.keys().next().value;
    if (oldestKey === undefined) break;
    captchaStore.delete(oldestKey);
  }

  const captchaId = nanoid(16);
  const code = generateCode();
  const svg = generateSVG(code);

  captchaStore.set(captchaId, {
    code,
    expiresAt: Date.now() + CAPTCHA_EXPIRY,
  });

  return { captchaId, svg: Buffer.from(svg).toString("base64") };
}

// Verify captcha
export function verifyCaptcha(captchaId: unknown, inputCode: unknown): boolean {
  if (typeof captchaId !== "string" || typeof inputCode !== "string") {
    return false;
  }

  const normalizedId = captchaId.trim();
  const normalizedInput = inputCode.trim();
  if (!normalizedId || !normalizedInput) {
    return false;
  }

  const captcha = captchaStore.get(normalizedId);
  if (!captcha) {
    return false;
  }

  // Delete captcha after lookup (one-time use)
  captchaStore.delete(normalizedId);

  // Check expiry
  if (Date.now() > captcha.expiresAt) {
    return false;
  }

  // Verify code (case-insensitive)
  return captcha.code.toLowerCase() === normalizedInput.toLowerCase();
}

// Clean up expired captchas
function cleanupExpiredCaptchas(): void {
  const now = Date.now();
  captchaStore.forEach((captcha, id) => {
    if (now > captcha.expiresAt) {
      captchaStore.delete(id);
    }
  });
}
