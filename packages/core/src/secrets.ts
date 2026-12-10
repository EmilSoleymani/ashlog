import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

// Channel secrets are sealed with AES-256-GCM under a key that is never stored in
// the database (ADR 0005): ASHLOG_SECRET_KEY if set, otherwise a key file made on
// first start in the data folder.

const KEY_BYTES = 32;
const IV_BYTES = 12;
const VERSION = "v1";
/** Binds sealed values to their use, so they cannot be swapped with other ciphertext. */
const AAD = Buffer.from("ashlog:channel-secret");

/** Seals and opens channel secrets with one key. */
export interface SecretBox {
  seal(plaintext: string): string;
  open(sealed: string): string;
}

export function secretBox(key: Buffer): SecretBox {
  if (key.length !== KEY_BYTES) throw new Error(`A secret key must be ${KEY_BYTES} bytes.`);
  return {
    seal(plaintext) {
      const iv = randomBytes(IV_BYTES); // fresh for every value
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(AAD);
      const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const parts = [iv, cipher.getAuthTag(), body].map((b) => b.toString("base64url"));
      return [VERSION, ...parts].join(".");
    },
    open(sealed) {
      const [version, iv, tag, body] = sealed.split(".");
      if (version !== VERSION || !iv || !tag || body === undefined) {
        throw new Error("Not a sealed channel secret.");
      }
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
      decipher.setAAD(AAD);
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(body, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}

/** A box with a random key that lives as long as the process: tests and in-memory databases. */
export function ephemeralSecretBox(): SecretBox {
  return secretBox(randomBytes(KEY_BYTES));
}

function decodeKey(text: string, where: string): Buffer {
  const trimmed = text.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, "hex")
    : Buffer.from(trimmed, "base64");
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `${where} must hold a ${KEY_BYTES}-byte key as base64 or 64 hex digits ` +
        "(make one with: openssl rand -base64 32).",
    );
  }
  return key;
}

/**
 * The key for channel secrets: ASHLOG_SECRET_KEY when set, otherwise the key
 * file, which is made (readable by its owner only) when missing.
 */
export function loadSecretKey(keyPath: string, env: Record<string, string | undefined>): Buffer {
  const fromEnv = env.ASHLOG_SECRET_KEY;
  if (fromEnv) return decodeKey(fromEnv, "ASHLOG_SECRET_KEY");
  try {
    return decodeKey(readFileSync(keyPath, "utf8"), keyPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const key = randomBytes(KEY_BYTES);
  writeFileSync(keyPath, `${key.toString("base64")}\n`, { mode: 0o600, flag: "wx" });
  return key;
}
