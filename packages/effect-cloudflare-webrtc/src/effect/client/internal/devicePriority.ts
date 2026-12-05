export interface DeviceReference {
  readonly kind: MediaDeviceKind;
  readonly label: string;
  readonly deviceId?: string;
}

export interface DeviceFailure extends DeviceReference {
  readonly retryAt: number;
  readonly failures: number;
}

export function resolveDevice(
  devices: readonly MediaDeviceInfo[],
  ref: DeviceReference
) {
  const exact =
    ref.deviceId &&
    devices.find((d) => d.kind === ref.kind && d.deviceId === ref.deviceId);
  if (exact) return exact;
  if (!ref.label) return undefined;
  const matches = devices.filter(
    (d) => d.kind === ref.kind && d.label === ref.label
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function rankDevices(
  devices: readonly MediaDeviceInfo[],
  choices: readonly DeviceReference[],
  failures: readonly DeviceReference[],
  automatic?: DeviceReference
) {
  const selected = choices.map((ref) => resolveDevice(devices, ref));
  const failed = new Set(failures.map((ref) => resolveDevice(devices, ref)));
  const fallback = automatic && resolveDevice(devices, automatic);
  return devices
    .map((device) => {
      const index = selected.indexOf(device);
      const label = device.label.toLowerCase();
      const unlikely =
        label.includes("virtual") || label.includes("iphone microphone");
      if (failed.has(device))
        return {
          device,
          rank: choices.length + (unlikely ? 3 : 2),
          reason: "recent-failure"
        };
      if (index >= 0)
        return {
          device,
          rank: index,
          reason: index === 0 ? "preferred" : "previously-selected"
        };
      if (device === fallback)
        return { device, rank: choices.length, reason: "local-fallback" };
      return {
        device,
        rank: choices.length + (unlikely ? 3 : 1),
        reason: unlikely ? "unlikely" : "default"
      };
    })
    .sort((a, b) => a.rank - b.rank);
}

export function sortByPriority(
  devices: readonly MediaDeviceInfo[],
  preferred: DeviceReference | undefined,
  deprioritized: readonly DeviceReference[]
) {
  return rankDevices(devices, preferred ? [preferred] : [], deprioritized).map(
    (item) => item.device
  );
}
