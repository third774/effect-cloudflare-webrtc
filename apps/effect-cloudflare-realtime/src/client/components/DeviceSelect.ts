import type { Html } from "@effect/ui/html"
import type { MediaDevice } from "../media/Media.ts"

// A labelled list of the devices of one kind. Picking a device sends the
// message of `onPick`.
export const DeviceSelect = <M>(h: Html.H<M>, options: {
  readonly label: string
  readonly devices: ReadonlyArray<MediaDevice>
  readonly selected: string | null
  readonly onPick: (deviceId: string) => M
}) =>
  h.label.class("field").children(
    h.span.class("field-label").children(options.label),
    h.select.class("input")
      .disabled(options.devices.length === 0)
      .on("change", ({ value }) => options.onPick(value))
      .children(
        options.devices.length === 0
          ? h.option.attr("value", "").children("No devices found")
          : options.devices.map((device) =>
            h.option.key(device.deviceId)
              .attr("value", device.deviceId)
              .prop("selected", device.deviceId === options.selected)
              .children(device.label)
          )
      )
  )
