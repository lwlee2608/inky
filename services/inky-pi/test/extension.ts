import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { registerInky } from "../src/index.ts";

export default function fixture(pi: ExtensionAPI) {
  pi.registerProvider("offline", {
    api: "offline", apiKey: "test-only",
    models: [{ id: "fixture", name: "Offline", baseUrl: "https://invalid.invalid", reasoning: false, input: ["text"],
      contextWindow: 128000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model) {
      const stream = createAssistantMessageEventStream();
      setTimeout(() => {
        stream.push({ type: "done", reason: "stop", message: {
          role: "assistant", content: [{ type: "text", text: "Done" }], api: model.api, provider: model.provider, model: model.id,
          timestamp: Date.now(), stopReason: "stop", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        } });
        stream.end();
      }, 2000);
      return stream;
    },
  });
  registerInky(pi, new URL("./helper.mjs", import.meta.url));
  pi.on("session_start", (_, ctx) => ctx.ui.setStatus("fixture", "Fixture ready"));
}
