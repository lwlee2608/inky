import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MessageBus } from "@homebridge/dbus-native";
import type { AsyncEntry } from "@napi-rs/keyring";

type Pin = { phone: string; invitation: string; account: string };
type Profile = { computer: string; entry?: string; retired?: string; local?: JsonWebKey; account?: string; pins: Pin[] };
const algorithm = { name: "ECDSA", namedCurve: "P-256" };
const signing = { name: "ECDSA", hash: "SHA-256" };
const encode = (data: ArrayBuffer) => Buffer.from(data).toString("base64");

// Ask the session bus about both running and startable providers. Never
// interpret an access error, failed handshake or timeout as an absent store.
export async function hasSecretService(bus: MessageBus) {
  const daemon = "org.freedesktop.DBus";
  const names = (member: string) => new Promise<boolean>((resolve, reject) => {
    bus.invoke({ destination: daemon, path: "/org/freedesktop/DBus", interface: daemon, member }, (error, list) => {
      if (error || !Array.isArray(list)) reject(error ?? new Error("Invalid bus response"));
      else resolve(list.includes("org.freedesktop.secrets"));
    });
  });
  const failure = new Promise<never>((_, reject) => {
    bus.connection.on("error", reject);
    bus.connection.stream.on("close", () => reject(new Error("D-Bus closed")));
    bus.connection.stream.setTimeout(3000, () => reject(new Error("D-Bus timeout")));
  });
  try {
    return await Promise.race([failure, names("ListActivatableNames")]) || await Promise.race([failure, names("ListNames")]);
  } finally { bus.connection.stream.destroy(); }
}

// Both the probe and the native keyring run in this private bridge.
export function sessionBusAddress(env: NodeJS.ProcessEnv, socket: string) {
  if (env.DBUS_SESSION_BUS_ADDRESS) return env.DBUS_SESSION_BUS_ADDRESS;
  if (!lstatSync(socket, { throwIfNoEntry: false })) return null;
  env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${socket}`;
  return env.DBUS_SESSION_BUS_ADDRESS;
}

export async function keyring(id: string) {
  if (process.platform === "linux") {
    const address = sessionBusAddress(process.env, `/run/user/${process.getuid?.()}/bus`);
    if (!address) return null;
    const match = /^unix:(path|abstract)=([^;,]+)(?:,guid=[a-f0-9]+)?$/i.exec(address);
    if (!match) throw new Error("Unsupported session bus");
    const path = (match[1] === "abstract" ? "\0" : "") + decodeURIComponent(match[2]);
    if (!path.startsWith("/") && !path.startsWith("\0")) throw new Error("Invalid session bus socket");
    const { sessionBus } = await import("@homebridge/dbus-native") as unknown as {
      sessionBus(options: { socket: string; authMethods: string[] }): MessageBus;
    };
    if (!await hasSecretService(sessionBus({ socket: path, authMethods: ["EXTERNAL"] }))) return null;
  }
  const { AsyncEntry } = await import("@napi-rs/keyring");
  return new AsyncEntry("inky.device", id, { linux: { store: "secret-service" } });
}

export type OpenStore = (id: string) => Promise<Pick<AsyncEntry, "getPassword" | "setPassword" | "deleteCredential"> | null>;

export const profilePath = (dir: string, origin: string) => join(dir, createHash("sha256").update(origin).digest("hex") + ".json");

export async function profile(dir: string, origin: string, replace: Profile | undefined, open: OpenStore) {
  const file = profilePath(dir, origin);
  let state: Profile;
  function save() {
    const tmp = file + randomUUID();
    writeFileSync(tmp, JSON.stringify(state), { flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, file);
    const fd = openSync(dir, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }
  let jwk: JsonWebKey;
  const existing = !replace && existsSync(file);
  if (existing) {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077) throw new Error();
    state = JSON.parse(readFileSync(file, "utf8"));
    // Never downgrade an existing keychain profile on a transient failure.
    if (state.entry) {
      const entry = await open(state.entry);
      const stored = await entry?.getPassword();
      if (!stored) throw new Error("Inky keychain entry unavailable");
      jwk = JSON.parse(stored);
    } else jwk = state.local!;
  } else {
    const keys = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
    jwk = await crypto.subtle.exportKey("jwk", keys.privateKey);
    state = { computer: encode(await crypto.subtle.exportKey("raw", keys.publicKey)), account: replace?.account, retired: replace?.entry, pins: [] };
  }
  const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["sign"]);
  if (!state.entry) {
    const id = randomUUID();
    const entry = await open(id);
    if (entry) {
      const value = JSON.stringify(jwk);
      await entry.setPassword(value);
      try {
        if (await entry.getPassword() !== value) throw new Error("Inky keychain write failed");
      } catch (error) {
        await entry.deleteCredential();
        throw error;
      }
      state.entry = id;
      delete state.local;
      save();
    } else if (state.retired) {
      throw new Error("Inky keychain unavailable during rotation");
    } else if (!existing) {
      state.local = jwk;
      save();
    }
  }
  // Save the replacement first. If interrupted, retry cleanup on next open.
  if (state.retired) {
    if (!state.entry || state.retired === state.entry) throw new Error("Invalid key rotation");
    const retired = await open(state.retired);
    if (!retired) throw new Error("Inky keychain unavailable during cleanup");
    await retired.deleteCredential();
    delete state.retired;
    save();
  }
  return {
    state, save,
    async sign(fields: string[]) {
      return encode(await crypto.subtle.sign(signing, key, Buffer.from(JSON.stringify(fields))));
    },
  };
}

export function recoverAccount(state: Profile, receipt: { account?: string; firstInvite?: string; revoked: boolean }) {
  if (receipt.account) {
    const expected = state.account ?? state.pins.find(pin => pin.invitation === receipt.firstInvite)?.account;
    if (expected !== receipt.account) throw new Error("Unexpected account binding");
    state.account = receipt.account;
  } else if (receipt.revoked) throw new Error("Missing account binding");
}

export async function approved(phone: string, fields: string[], signature: string) {
  const key = await crypto.subtle.importKey("raw", Buffer.from(phone, "base64"), algorithm, false, ["verify"]);
  return crypto.subtle.verify(signing, key, Buffer.from(signature, "base64"), Buffer.from(JSON.stringify(fields)));
}
