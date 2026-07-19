import { describe, expect, it } from "vitest";
import {
  Filter,
  Gain,
  IndicatorState,
  MoondropProtocolError,
  MoondropTransport,
  volumeFromPayload,
  volumeToPayload,
} from "../src/lib/moondrop";
import { fakeUsbDevice } from "./helpers/fake-usb";

describe("volume conversion", () => {
  it.each([
    [0, 0x70],
    [50, 0x38],
    [100, 0x00],
  ])("maps %i%% to payload 0x%s", (volume, payload) => {
    expect(volumeToPayload(volume)).toBe(payload);
  });

  it("uses the Rust implementation's ceiling and floor behavior", () => {
    expect(volumeToPayload(1)).toBe(0x6e);
    expect(volumeFromPayload(0x6e)).toBe(1);
    expect(volumeFromPayload(0x38)).toBe(50);
  });

  it("clamps inbound values and rejects invalid outbound values", () => {
    expect(volumeFromPayload(0xff)).toBe(0);
    expect(volumeFromPayload(-10)).toBe(100);
    expect(() => volumeToPayload(101)).toThrow(MoondropProtocolError);
    expect(() => volumeToPayload(10.5)).toThrow(MoondropProtocolError);
  });
});

describe("MoondropTransport", () => {
  it("opens, configures, and reads the complete device state", async () => {
    const fake = fakeUsbDevice({ configured: false });
    const transport = new MoondropTransport(fake.device);

    await transport.open();
    const state = await transport.readState();

    expect(fake.selectedConfigurations).toEqual([1]);
    expect(state).toMatchObject({
      productName: "MOONDROP Dawn Pro",
      volume: 50,
      filter: Filter.SlowRollOffPhaseCompensated,
      gain: Gain.High,
      indicatorState: IndicatorState.Disabled,
    });
    expect(fake.outTransfers.map((transfer) => transfer.data)).toEqual([
      [0xc0, 0xa5, 0xa2],
      [0xc0, 0xa5, 0xa3],
    ]);
    expect(fake.outTransfers[0].setup).toEqual({
      requestType: "vendor",
      recipient: "other",
      request: 0xa0,
      value: 0,
      index: 0x09a0,
    });
    expect(fake.inTransfers).toEqual([
      {
        setup: {
          requestType: "vendor",
          recipient: "other",
          request: 0xa1,
          value: 0,
          index: 0x09a0,
        },
        length: 7,
      },
      {
        setup: {
          requestType: "vendor",
          recipient: "other",
          request: 0xa1,
          value: 0,
          index: 0x09a0,
        },
        length: 7,
      },
    ]);
  });

  it("writes exact setter payloads in call order", async () => {
    const fake = fakeUsbDevice();
    const transport = new MoondropTransport(fake.device);
    await transport.open();

    await Promise.all([
      transport.setGain(Gain.High),
      transport.setFilter(Filter.NonOversampling),
      transport.setIndicatorState(
        IndicatorState.DisabledTemporarily,
      ),
      transport.setVolume(81),
    ]);

    expect(fake.outTransfers.map((transfer) => transfer.data)).toEqual([
      [0xc0, 0xa5, 0x02, 0x01],
      [0xc0, 0xa5, 0x01, 0x04],
      [0xc0, 0xa5, 0x06, 0x01],
      [0xc0, 0xa5, 0x04, volumeToPayload(81)],
    ]);
  });

  it("rejects short and unknown read payloads", async () => {
    const short = fakeUsbDevice({ responses: [[0, 1, 2]] });
    const shortTransport = new MoondropTransport(short.device);
    await shortTransport.open();
    await expect(shortTransport.readState()).rejects.toMatchObject({
      code: "invalid-payload",
    });

    const unknown = fakeUsbDevice({
      responses: [
        [0, 0, 0, 0, 0x38, 0, 0],
        [0, 0, 0, 99, 0, 0, 0],
      ],
    });
    const unknownTransport = new MoondropTransport(unknown.device);
    await unknownTransport.open();
    await expect(unknownTransport.readState()).rejects.toThrow(
      "Unknown filter payload value: 99.",
    );
  });

  it("surfaces stalled and short write failures", async () => {
    const stalled = fakeUsbDevice({ outStatus: "stall" });
    const stalledTransport = new MoondropTransport(stalled.device);
    await stalledTransport.open();
    await expect(stalledTransport.setGain(Gain.Low)).rejects.toMatchObject({
      code: "transfer-failed",
    });

    const short = fakeUsbDevice({ bytesWritten: 2 });
    const shortTransport = new MoondropTransport(short.device);
    await shortTransport.open();
    await expect(shortTransport.setGain(Gain.Low)).rejects.toThrow(
      "USB write sent 2 of 4 bytes.",
    );
  });

  it("rejects non-Moondrop devices", () => {
    const fake = fakeUsbDevice();
    const wrongDevice = {
      ...fake.device,
      vendorId: 0x1234,
    } as USBDevice;
    expect(() => new MoondropTransport(wrongDevice)).toThrow(
      "The selected USB device is not a Moondrop device.",
    );
  });
});
