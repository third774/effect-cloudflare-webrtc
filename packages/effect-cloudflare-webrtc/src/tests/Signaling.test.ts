import { it } from "vitest";
import { FakePeerConnection } from "./fakes/FakeWebRtc";
import { contracts } from "./signalingContracts";
for (const { name, run } of contracts)
  it(name, () => run(() => new FakePeerConnection({})));
