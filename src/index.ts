import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { VllmTokenSpeedController } from "./controller";
import { loadConfig } from "./config";

export default async function (pi: ExtensionAPI): Promise<void> {
  const controller = new VllmTokenSpeedController(loadConfig());
  controller.register(pi);
}
