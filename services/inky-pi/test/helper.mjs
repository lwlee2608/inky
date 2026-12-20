import { run } from "../src/command.ts";

// Both the expiry test and the Pi demo use disposable owner-only files.
await run(async () => null);
