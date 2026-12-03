/** A device is identified by kind and label. Device IDs can change. */
export interface DeviceReference {
  readonly kind: MediaDeviceKind;
  readonly label: string;
}

export const matchesDevice = (
  reference: DeviceReference,
  device: MediaDeviceInfo
) => reference.kind === device.kind && reference.label === device.label;

// These devices are rarely the device that the user wants.
const isUnlikely = (device: MediaDeviceInfo) => {
  const label = device.label.toLowerCase();
  return label.includes("virtual") || label.includes("iphone microphone");
};

/**
 * The sequence in which the devices are tried: the preferred device, then
 * the other devices, then the deprioritized devices, then the virtual
 * devices. A deprioritized device goes after the other devices, also when it
 * is the preferred device. Devices of one group keep their sequence.
 */
export function sortByPriority(
  devices: ReadonlyArray<MediaDeviceInfo>,
  preferred: DeviceReference | undefined,
  deprioritized: ReadonlyArray<DeviceReference>
): ReadonlyArray<MediaDeviceInfo> {
  const rank = (device: MediaDeviceInfo) => {
    const isDeprioritized = deprioritized.some((item) =>
      matchesDevice(item, device)
    );
    if (
      !isDeprioritized &&
      preferred !== undefined &&
      matchesDevice(preferred, device)
    ) {
      return 0;
    }
    if (isUnlikely(device)) return 3;
    return isDeprioritized ? 2 : 1;
  };
  return devices
    .map((device, index) => ({ device, index, rank: rank(device) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ device }) => device);
}
