import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import type { AttachmentPolicy } from "@cardsystem/shared";
import type { AppConfig } from "./config";

/**
 * StorageProvider abstraction.
 *
 * Attachments are stored behind this interface so the backend can be swapped
 * (local disk today, S3/VPC storage later) without touching route code. No
 * network calls are made by the local provider, so tests stay hermetic.
 */

/** Conservative default allow-list of attachment types. */
export const DEFAULT_ALLOWED_MIME_TYPES = [
  "application/pdf",
  "text/plain",
  "text/csv",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/zip",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
];

export class AttachmentValidationError extends Error {
  constructor(
    readonly code: "unsupported_type" | "too_large" | "empty" | "invalid_key",
    message: string,
  ) {
    super(message);
    this.name = "AttachmentValidationError";
  }
}

export interface StoredObject {
  key: string;
  sizeBytes: number;
  checksumSha256: string;
}

export interface SaveInput {
  cardId: string;
  fileName: string;
  contentType: string;
  data: Buffer;
}

export interface StorageProvider {
  readonly kind: AttachmentPolicy["storageProvider"];
  save(input: SaveInput): Promise<StoredObject>;
  read(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
  policy(): AttachmentPolicy;
}

/**
 * Make a user-supplied filename safe: strip any directory component (defeating
 * `../` traversal), drop control characters and quotes, and refuse leading dots
 * so nothing can be hidden or treated as a relative path.
 */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/["'`$\\]/g, "")
    .trim();
  const withoutLeadingDots = cleaned.replace(/^[.\s]+/, "");
  const safe = withoutLeadingDots.length > 0 ? withoutLeadingDots : "file";
  return safe.slice(0, 180);
}

/** Lowercased extension (including the dot) or an empty string. */
function safeExtension(fileName: string): string {
  const ext = extname(fileName).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : "";
}

export class LocalStorageProvider implements StorageProvider {
  readonly kind = "local" as const;

  constructor(
    private readonly root: string,
    private readonly limits: { maxBytes: number; allowedMimeTypes: string[] },
  ) {}

  policy(): AttachmentPolicy {
    return {
      storageProvider: "local",
      maxBytes: this.limits.maxBytes,
      allowedMimeTypes: this.limits.allowedMimeTypes,
    };
  }

  /** Absolute path for a key, guaranteed to stay inside the storage root. */
  private resolveSafe(key: string): string {
    const root = resolve(this.root);
    const absolute = resolve(root, key);
    if (absolute !== root && !absolute.startsWith(root + sep)) {
      throw new AttachmentValidationError("invalid_key", "storage key escapes the storage root");
    }
    return absolute;
  }

  private validate(input: SaveInput): void {
    if (input.data.length === 0) {
      throw new AttachmentValidationError("empty", "empty files are not accepted");
    }
    if (input.data.length > this.limits.maxBytes) {
      throw new AttachmentValidationError("too_large", "file exceeds the maximum allowed size");
    }
    if (!this.limits.allowedMimeTypes.includes(input.contentType)) {
      throw new AttachmentValidationError("unsupported_type", "file type is not allowed");
    }
  }

  async save(input: SaveInput): Promise<StoredObject> {
    this.validate(input);

    const safeName = sanitizeFileName(input.fileName);
    // The key never derives from user input beyond a validated extension.
    const key = `${input.cardId}/${randomUUID()}${safeExtension(safeName)}`;
    const target = this.resolveSafe(key);

    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, input.data, { flag: "wx" });

    return {
      key,
      sizeBytes: input.data.length,
      checksumSha256: createHash("sha256").update(input.data).digest("hex"),
    };
  }

  async read(key: string): Promise<Buffer> {
    return readFile(this.resolveSafe(key));
  }

  async remove(key: string): Promise<void> {
    await rm(this.resolveSafe(key), { force: true });
  }
}

/**
 * Provider factory.
 *
 * `local` is the only implemented backend. Selecting `s3` fails fast rather
 * than silently writing to the wrong place; add the S3/VPC implementation here
 * and it becomes a config switch.
 */
export function createStorageProvider(config: AppConfig): StorageProvider {
  if (config.STORAGE_PROVIDER === "s3") {
    throw new Error(
      "STORAGE_PROVIDER=s3 is not implemented yet; add an S3StorageProvider in storage.ts",
    );
  }
  return new LocalStorageProvider(config.LOCAL_STORAGE_PATH, {
    maxBytes: config.MAX_UPLOAD_BYTES,
    allowedMimeTypes: config.ALLOWED_UPLOAD_MIME_TYPES,
  });
}

/**
 * Best-effort removal of a batch of stored objects.
 *
 * Used when a card/list/board is permanently deleted so its attachment bytes do
 * not linger on disk as orphans. Each removal is independent and never throws,
 * so one missing file cannot abort a deletion; the removed count is returned.
 */
export async function removeStoredObjects(
  storage: StorageProvider,
  keys: string[],
): Promise<number> {
  let removed = 0;
  for (const key of keys) {
    try {
      await storage.remove(key);
      removed += 1;
    } catch {
      // Ignore: the object may already be gone; the DB row is being removed anyway.
    }
  }
  return removed;
}
