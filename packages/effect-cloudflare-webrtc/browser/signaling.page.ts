import { contracts } from "../src/tests/signalingContracts";
import type { BrowserTestResult } from "./run";
window.runTests = async () => {
  const results: BrowserTestResult[] = [];
  for (const { name, run } of contracts) {
    try {
      await run(() => new RTCPeerConnection());
      results.push({ name, ok: true, detail: "", skipped: false });
    } catch (error) {
      results.push({ name, ok: false, detail: String(error), skipped: false });
    }
  }
  return results;
};
