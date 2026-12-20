import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

type Pin = { phone: string; invitation: string; account: string };
type Profile = { computer: string; entry?: string; local?: JsonWebKey; account?: string; pins: Pin[] };
const algorithm = { name: "ECDSA", namedCurve: "P-256" };
const signing = { name: "ECDSA", hash: "SHA-256" };
const encode = (data: ArrayBuffer) => Buffer.from(data).toString("base64");

async function keyring(id: string) {
  // An isolated HOME (including the fixture) must not touch the login keychain.
  if (process.env.HOME !== userInfo().homedir) return null;
  if (process.platform === "linux" && !process.env.DBUS_SESSION_BUS_ADDRESS &&
      !existsSync(`/run/user/${process.getuid?.()}/bus`)) return null;
  const { Entry } = await import("@napi-rs/keyring");
  try {
    return new Entry("inky.device", id, { linux: { store: "secret-service" } });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "NoDefaultStore") return null;
    throw error;
  }
}

type OpenStore = (id: string) => Promise<{ getPassword(): string | null; setPassword(value: string): void } | null>;

export async function profile(dir: string, origin: string, resetAccount?: string, open: OpenStore = keyring) {
  const file = join(dir, createHash("sha256").update(origin).digest("hex") + ".json");
  let state: Profile;
  function save() {
    const tmp = file + randomUUID();
    writeFileSync(tmp, JSON.stringify(state), { flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, file);
  }
  let jwk: JsonWebKey;
  const existing = resetAccount === undefined && existsSync(file);
  if (existing) {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077) throw new Error();
    state = JSON.parse(readFileSync(file, "utf8"));
    // Never downgrade an existing keychain profile on a transient failure.
    if (state.entry) {
      const stored = (await open(state.entry))?.getPassword();
      if (!stored) throw new Error("Inky keychain entry unavailable");
      jwk = JSON.parse(stored);
    } else jwk = state.local!;
  } else {
    const keys = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
    jwk = await crypto.subtle.exportKey("jwk", keys.privateKey);
    state = { computer: encode(await crypto.subtle.exportKey("raw", keys.publicKey)), account: resetAccount || undefined, pins: [] };
  }
  const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["sign"]);
  if (!state.entry) {
    const id = randomUUID();
    const entry = await open(id);
    if (entry) {
      const value = JSON.stringify(jwk);
      entry.setPassword(value);
      if (entry.getPassword() !== value) throw new Error("Inky keychain write failed");
      state.entry = id;
      delete state.local;
      save();
    } else if (!existing) {
      state.local = jwk;
      save();
    }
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
