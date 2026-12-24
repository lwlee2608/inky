import { serve } from "../src/runtime.ts";

// Both the expiry test and the Pi demo use disposable owner-only files.
serve(async () => null).once("listening", () => process.send?.("ready"));
