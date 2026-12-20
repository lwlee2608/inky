import { openDB } from "idb";
import type { Session } from "./scan";

const text = new TextEncoder();
export const encode = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
export const decode = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const algorithm = { name: "ECDSA", namedCurve: "P-256" };
const signing = { name: "ECDSA", hash: "SHA-256" };
const bytes = (fields: string[]) => text.encode(JSON.stringify(fields));
const storage = () => openDB("inky", 1, { upgrade(db) { db.createObjectStore("devices"); } });

type Identity = { phone: string; key: CryptoKey };
type Device = { kind: "phone" | "computer"; public: string };
export type Link = { phone: string; computer: string; invitation: string; signature: string };
type Inventory = { devices: Device[]; links: Link[]; pending?: string[]; revoked: boolean; signedOut?: boolean };

export async function identity(account: string): Promise<Identity> {
  const db = await storage();
  try {
    const saved = await db.get("devices", account);
    if (saved) return saved;
    const keys = await crypto.subtle.generateKey(algorithm, false, ["sign", "verify"]);
    const phone = encode(await crypto.subtle.exportKey("raw", keys.publicKey));
    // Two tabs may have generated a key. Pick one in a single transaction.
    const tx = db.transaction("devices", "readwrite");
    if (!await tx.store.get(account)) await tx.store.add({ phone, key: keys.privateKey }, account);
    await tx.done;
    return await db.get("devices", account);
  } finally { db.close(); }
}

async function sign(key: CryptoKey, fields: string[]) {
  return encode(await crypto.subtle.sign(signing, key, bytes(fields)));
}

export async function approve(fields: string[]) {
  const db = await storage();
  try {
    const saved: Identity = await db.get("devices", fields[3]);
    if (saved?.phone !== fields[6]) throw new Error("Device changed");
    const signature = await sign(saved.key, fields);
    await db.put("devices", [...fields, signature], fields[2]);
    return signature;
  } finally { db.close(); }
}

// Read back the exact approval and prove the persisted private key still
// matches. Never create a replacement identity during confirmation.
export async function canConfirm(fields: string[], signature: string, check: string) {
  const db = await storage();
  try {
    const tx = db.transaction("devices");
    const [saved, pin] = await Promise.all([tx.store.get(fields[3]), tx.store.get(fields[2])]);
    if (saved?.phone !== fields[6] || JSON.stringify(pin) !== JSON.stringify([...fields, signature])) return false;
    const challenge = ["inky/confirm", check, ...fields];
    const proof = await sign(saved.key, challenge);
    const pub = await crypto.subtle.importKey("raw", decode(saved.phone), algorithm, false, ["verify"]);
    return crypto.subtle.verify(signing, pub, decode(proof), bytes(challenge));
  } finally { db.close(); }
}

// Browser proof is optional only for account management. A blocked database
// must not prevent removal, and a server denial must never trigger a retry.
async function optionalLocal<T>(read: () => Promise<T>) {
  let timer: number | undefined;
  try {
    return await Promise.race([read(), new Promise<undefined>(resolve => {
      timer = window.setTimeout(resolve, 3000);
    })]);
  } catch { return undefined; }
  finally { clearTimeout(timer); }
}

// Only a definite mismatch permits reset. Storage and crypto errors still
// leave the key untouched and the account controls available.
async function browserProof({ phone, key }: Identity, fields: string[]) {
  if (typeof phone !== "string" || phone.length !== 88 || !(key instanceof CryptoKey) || key.type !== "private" ||
      key.algorithm.name !== "ECDSA" || !key.usages.includes("sign")) return null;
  try {
    // Match the server's canonical Base64 and uncompressed P-256 format.
    const raw = decode(phone);
    if (raw.length !== 65 || raw[0] !== 4 || encode(raw.buffer) !== phone) return null;
    const pub = await crypto.subtle.importKey("raw", raw, algorithm, false, ["verify"]);
    const signature = await sign(key, fields);
    return await crypto.subtle.verify(signing, pub, decode(signature), bytes(fields)) ? { phone, signature } : null;
  } catch (error) {
    if (error instanceof DOMException && ["DataError", "InvalidCharacterError"].includes(error.name)) return null;
    throw error;
  }
}

// Invitations are one-use. Only consider records that already existed when
// the refresh began, never later approvals written by another tab.
async function approvals(account: string) {
  const db = await storage();
  try {
    const ids = new Map<string, string>();
    let cursor = await db.transaction("devices").store.openCursor();
    while (cursor) {
      const pin = cursor.value;
      if (Array.isArray(pin) && pin[0] === "inky/link" && pin[1] === location.origin &&
          pin[2] === cursor.key && pin[3] === account && /^[A-Z2-7]{26}$/.test(pin[2])) ids.set(pin[2], pin[6]);
      cursor = await cursor.continue();
    }
    return ids;
  } finally { db.close(); }
}

async function prune(account: string, phone: string, ids?: Map<string, string>, keep?: Set<string>, retire = false) {
  const db = await storage();
  try {
    const tx = db.transaction("devices", "readwrite");
    if ((await tx.store.get(account))?.phone === phone) {
      for (const [id, owner] of ids ?? []) {
        if (keep ? !keep.has(id) : owner === phone) await tx.store.delete(id);
      }
      if (retire) await tx.store.delete(account);
    }
    await tx.done;
  } finally { db.close(); }
}

export async function resetIdentity({ account, view }: Session) {
  const db = await storage();
  try {
    const saved = await db.get("devices", account);
    if (!saved || await browserProof(saved, ["inky/reset", location.origin, account, view])) throw new Error();
    const ids = await optionalLocal(() => approvals(account));
    const response = await fetch("/api/v1/auth/logout", {
      method: "POST", headers: { "X-Inky-View": view }, signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error();
    try {
      await prune(account, saved.phone, ids, undefined, true);
    } finally { location.replace("/login?error=device"); }
  } finally { db.close(); }
}

export async function inventory(session: Session, signal: AbortSignal, remove = "") {
  const { account, view } = session;
  const proof = await optionalLocal(async () => browserProof(await identity(account),
    ["inky/devices", location.origin, account, view, remove]));
  const ids = proof ? await optionalLocal(() => approvals(account)) : undefined;
  const response = await fetch("/api/v1/pair/devices", {
    method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ view, ...proof, remove }),
  });
  if (response.status === 409) location.replace("/login?error=device");
  if (response.status === 401) location.replace("/login");
  if (!response.ok) throw new Error();
  const result: Inventory = await response.json();
  if (result.signedOut) {
    if (proof && remove === proof.phone) await optionalLocal(() => prune(account, proof.phone, ids, undefined, true));
    location.replace("/login");
    throw new Error("Signed out");
  }
  const linked = proof && await optionalLocal(() => verifiedLinks(account, proof.phone, result));
  if (proof && linked && Array.isArray(result.pending) && !signal.aborted) {
    const keep = new Set([...result.pending, ...result.links.map(link => link.invitation)]);
    if (ids?.size || result.revoked) await optionalLocal(() => prune(account, proof.phone, ids, keep, result.revoked));
  }
  // Only a committed inventory can establish removal. A temporary local
  // verification failure hides access but must not erase the unsent draft.
  const invitations = new Set(result.links.map(link => link.invitation));
  return { devices: result.devices, linked: linked ?? new Map<string, Link>(), invitations,
    phone: linked && proof?.phone, canReset: proof === null };
}

async function verifiedLinks(account: string, phone: string, result: Inventory) {
  const db = await storage();
  const linked = new Map<string, Link>();
  try {
    for (const link of result.links) {
      if (link.phone !== phone) continue;
      const pin = await db.get("devices", link.invitation);
      if (await verifiedPin(account, link, pin)) linked.set(link.computer, link);
    }
  } finally { db.close(); }
  return linked;
}

async function verifiedPin(account: string, link: Link, pin: string[]) {
  if (!Array.isArray(pin) || pin.length !== 8 || pin[0] !== "inky/link" || pin[1] !== location.origin ||
      pin[2] !== link.invitation || pin[3] !== account || pin[5] !== link.computer || pin[6] !== link.phone) return false;
  const peer = await crypto.subtle.importKey("raw", decode(link.computer), algorithm, false, ["verify"]);
  return crypto.subtle.verify(signing, peer, decode(link.signature), bytes(pin));
}

export async function remoteProof(account: string, link: Link, fields: string[], signature: string, exchange: string) {
  const db = await storage();
  try {
    const tx = db.transaction("devices");
    const [saved, pin] = await Promise.all([tx.store.get(account), tx.store.get(link.invitation)]);
    if (saved?.phone !== link.phone || !await verifiedPin(account, link, pin)) throw new Error();
    const peer = await crypto.subtle.importKey("raw", decode(link.computer), algorithm, false, ["verify"]);
    if (!await crypto.subtle.verify(signing, peer, decode(signature), bytes(["inky/remote/computer", ...fields]))) throw new Error();
    return sign(saved.key, ["inky/remote/phone", ...fields, exchange]);
  } finally { db.close(); }
}
