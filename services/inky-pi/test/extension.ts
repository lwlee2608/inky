import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerInky } from "../src/index.ts";

export default function fixture(pi: ExtensionAPI) {
  registerInky(pi, new URL("./helper.mjs", import.meta.url));
}
