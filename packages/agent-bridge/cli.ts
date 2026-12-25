import {
  getAgentBridgeStatus,
  requestAgentBridgeStop,
  runAgentBridgeService
} from "./service.js";

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === "run" || command === "start") {
    await runAgentBridgeService();
    return;
  }
  if (command === "status") {
    const status = getAgentBridgeStatus();
    if (status.running) {
      process.stdout.write(`Agent Bridge worker is running (PID ${status.pid}).\\n`);
    } else if (status.stale) {
      process.stdout.write(`Stale worker lock found: ${status.lockPath}\\n`);
      process.exitCode = 1;
    } else {
      process.stdout.write("Agent Bridge worker is stopped.\\n");
    }
    return;
  }
  if (command === "stop") {
    const signalled = requestAgentBridgeStop();
    process.stdout.write(signalled
      ? "Sent graceful stop signal to Agent Bridge worker.\\n"
      : "Agent Bridge worker is not running.\\n");
    return;
  }
  process.stderr.write("Usage: npm run agent:bridge -- <run|start|stop|status>\\n");
  process.exitCode = 2;
}

main().catch(error => {
  process.stderr.write(`Agent Bridge: ${error instanceof Error ? error.message : String(error)}\\n`);
  process.exitCode = 1;
});
