import crypto from "node:crypto"

const ALGO = "aes-256-gcm"
const IV_LEN = 12

function encryptionKey(): Buffer {
  const raw =
    process.env.DATAFLOW_ENCRYPTION_KEY?.trim() ||
    process.env.META_DB_CONNECTION_STRING?.trim() ||
    "dataflow-dev-key-change-in-production"
  return crypto.createHash("sha256").update(raw, "utf8").digest()
}

export function encryptDataflowSecret(plain: string): string {
  const key = encryptionKey()
  const iv = crypto.randomBytes(IV_LEN)
  const cipher = crypto.createCipheriv(ALGO, key, iv)
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return [
    iv.toString("base64url"),
    tag.toString("base64url"),
    enc.toString("base64url"),
  ].join(".")
}

export function decryptDataflowSecret(payload: string): string {
  const parts = payload.split(".")
  if (parts.length !== 3) throw new Error("Invalid encrypted secret.")
  const [ivB64, tagB64, dataB64] = parts
  const key = encryptionKey()
  const iv = Buffer.from(ivB64!, "base64url")
  const tag = Buffer.from(tagB64!, "base64url")
  const data = Buffer.from(dataB64!, "base64url")
  const decipher = crypto.createDecipheriv(ALGO, key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8")
}
