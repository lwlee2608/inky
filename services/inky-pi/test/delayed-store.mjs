import { local } from "../src/local.ts";
import { profile } from "../src/profile.ts";
import { serve } from "../src/runtime.ts";

// Simulate an unlock prompt that never gets an answer. Never load a native store.
const origin = process.env.INKY_ORIGIN;
let password;
let reads = 0;
const open = async () => ({
  async setPassword(value) { password = value; },
  async getPassword() {
    // First read verifies the fixture write. Second is startup; third is /inky.
    if (++reads < Number(process.argv[2])) return password;
    process.send("waiting");
    await new Promise(() => {});
  },
});
const device = await profile(local(origin).dir, origin, undefined, open);
device.state.account = "42";
device.save();
serve(open).once("listening", () => process.send("ready"));
