import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, sign, verify } from "node:crypto";
import type { BillArgs } from "./rules.ts";

/** A person's approval of one exact action. */
export interface Grant {
  operation_id: string;
  args_hash: string;
  approver: string;
  expires_at: string;
}

/** Same arguments, same text, whatever the key order. */
function canonical(value: object): string {
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))));
}

export const hashArgs = (args: BillArgs): string => createHash("sha256").update(canonical(args)).digest("hex");

export function signGrant(grant: Grant, privateKey: KeyObject): string {
  const body = Buffer.from(canonical(grant)).toString("base64url");
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString("base64url")}`;
}

export type GrantCheck = { ok: true; grant: Grant } | { ok: false; reason: string };

/** Answers whether this token approves these arguments, for this operation, now. */
export function verifyGrant(token: string, operationId: string, args: BillArgs, publicKey: KeyObject, now = new Date()): GrantCheck {
  const [body, signature, ...rest] = token.split(".");
  if (!body || !signature || rest.length) return { ok: false, reason: "malformed grant" };
  if (!verify(null, Buffer.from(body), publicKey, Buffer.from(signature, "base64url"))) return { ok: false, reason: "bad signature" };
  const grant = JSON.parse(Buffer.from(body, "base64url").toString()) as Grant;
  if (grant.operation_id !== operationId) return { ok: false, reason: "grant is for another operation" };
  if (grant.args_hash !== hashArgs(args)) return { ok: false, reason: "arguments are not the approved ones" };
  if (!(Date.parse(grant.expires_at) > now.getTime())) return { ok: false, reason: "grant expired" };
  return { ok: true, grant };
}

/** Keys travel between processes as base64 DER. */
export function newKeyPair(): { privateKey: string; publicKey: string } {
  const pair = generateKeyPairSync("ed25519");
  return {
    privateKey: pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    publicKey: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}
export const loadPrivateKey = (der: string): KeyObject => createPrivateKey({ key: Buffer.from(der, "base64"), type: "pkcs8", format: "der" });
export const loadPublicKey = (der: string): KeyObject => createPublicKey({ key: Buffer.from(der, "base64"), type: "spki", format: "der" });
