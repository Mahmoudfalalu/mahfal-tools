import { RemoteAgentRelayClient } from "./remote-client.js";
import { RemoteAgentBridgeWorker } from "./remote-worker.js";

async function main(): Promise<void> {
  const client = new RemoteAgentRelayClient();
  const worker = new RemoteAgentBridgeWorker(client);

  const shutdown = () => {
    void worker.stop();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  try {
    await worker.start();
  } finally {
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
  }
}

main().catch(error => {
  process.stderr.write(
    `Remote Agent Bridge: ${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exitCode = 1;
});
