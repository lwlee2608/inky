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
  const { Entry } = await import("@napi-rs/keyring");
  return new Entry("inky.device", id, { linux: { store: "secret-service" } });
}

export async function profile(dir: string, origin: string, resetAccount?: string) {
  const file = join(dir, createHash("sha256").update(origin).digest("hex") + ".json");
  let state: Profile;
  function save() {
    const tmp = file + randomUUID();
    writeFileSync(tmp, JSON.stringify(state), { flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, file);
  }
  let jwk: JsonWebKey;
  if (resetAccount === undefined && existsSync(file)) {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077) throw new Error();
    state = JSON.parse(readFileSync(file, "utf8"));
    // Never downgrade an existing keychain profile on a transient failure.
    jwk = state.entry ? JSON.parse((await keyring(state.entry)).getPassword()!) : state.local!;
  } else {
    const keys = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
    jwk = await crypto.subtle.exportKey("jwk", keys.privateKey);
    state = { computer: encode(await crypto.subtle.exportKey("raw", keys.publicKey)), account: resetAccount || undefined, pins: [] };
    // An isolated HOME (including the fixture) must not touch the login keychain.
    if (process.env.HOME === userInfo().homedir) {
      const id = randomUUID();
      try {
        (await keyring(id)).setPassword(JSON.stringify(jwk));
        state.entry = id;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "NoStorageAccess") throw error;
      }
    }
    if (!state.entry) state.local = jwk;
    save();
  }
  const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["sign"]);
  return {
    state, save,
    async sign(fields: string[]) {
      return encode(await crypto.subtle.sign(signing, key, Buffer.from(JSON.stringify(fields))));
    },
  };
}

export async function approved(phone: string, fields: string[], signature: string) {
  const key = await crypto.subtle.importKey("raw", Buffer.from(phone, "base64"), algorithm, false, ["verify"]);
  return crypto.subtle.verify(signing, key, Buffer.from(signature, "base64"), Buffer.from(JSON.stringify(fields)));
}
