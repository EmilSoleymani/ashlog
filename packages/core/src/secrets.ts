import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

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

/** Restricts a key file to the user running Ashlog; throws when it cannot. */
export type KeyFileLock = (path: string) => void;

/**
 * Windows ignores POSIX modes, so a new file gets its folder's inherited entries or,
 * failing those, the process's default ACL (SYSTEM and Administrators too). Replace
 * the whole ACL with a protected one that grants the current user alone full control.
 */
const LOCK_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$acl = New-Object System.Security.AccessControl.FileSecurity",
  "$acl.SetAccessRuleProtection($true, $false)",
  "$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
  "$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($me, 'FullControl', 'Allow')))",
  // .NET directly, not Set-Acl: launched from PowerShell 7, Windows PowerShell
  // inherits its PSModulePath and cannot load the cmdlet's module.
  "(New-Object System.IO.FileInfo $env:ASHLOG_KEY_FILE).SetAccessControl($acl)",
].join("; ");

export const lockKeyFileOnWindows: KeyFileLock = (path) => {
  execFileSync(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", LOCK_SCRIPT],
    { env: { ...process.env, ASHLOG_KEY_FILE: path }, stdio: "pipe", windowsHide: true },
  );
};

export interface KeyFileOptions {
  /** Defaults to process.platform. */
  platform?: NodeJS.Platform;
  /** How the file is locked down on Windows; defaults to lockKeyFileOnWindows. */
  lockOnWindows?: KeyFileLock;
}

/**
 * The key for channel secrets: ASHLOG_SECRET_KEY when set, otherwise the key
 * file, which is made (readable by its owner only) when missing.
 */
export function loadSecretKey(
  keyPath: string,
  env: Record<string, string | undefined>,
  options: KeyFileOptions = {},
): Buffer {
  const fromEnv = env.ASHLOG_SECRET_KEY;
  if (fromEnv) return decodeKey(fromEnv, "ASHLOG_SECRET_KEY");
  try {
    return decodeKey(readFileSync(keyPath, "utf8"), keyPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const key = randomBytes(KEY_BYTES);
  const text = `${key.toString("base64")}\n`;
  if ((options.platform ?? process.platform) !== "win32") {
    writeFileSync(keyPath, text, { mode: 0o600, flag: "wx" });
    return key;
  }
  // Lock the empty file down first, so the key is never written where others can read it.
  writeFileSync(keyPath, "", { flag: "wx" });
  try {
    (options.lockOnWindows ?? lockKeyFileOnWindows)(keyPath);
  } catch (err) {
    rmSync(keyPath, { force: true });
    // A failed child process carries its stderr; prefer it to the long command line.
    const stderr = (err as { stderr?: Buffer | string }).stderr?.toString().trim();
    const reason = stderr || (err instanceof Error ? err.message.trim() : String(err));
    throw new Error(
      `Could not make the secret key file ${keyPath} readable by the current user only, ` +
        `so Ashlog will not start with it (${reason}). Fix the folder's permissions, ` +
        "or set ASHLOG_SECRET_KEY (make one with: openssl rand -base64 32).",
    );
  }
  writeFileSync(keyPath, text, { flag: "r+" });
  return key;
}
