import type { UsbManager } from "../../src/lib/app";
import { MOONDROP_VENDOR_ID } from "../../src/lib/moondrop";

interface FakeDeviceOptions {
  configured?: boolean;
  productId?: number;
  productName?: string;
  responses?: number[][];
  outStatus?: USBTransferStatus;
  inStatus?: USBTransferStatus;
  bytesWritten?: number;
}

export interface CapturedTransfer {
  setup: USBControlTransferParameters;
  data: number[];
}

export interface FakeUsbDevice {
  device: USBDevice;
  outTransfers: CapturedTransfer[];
  inTransfers: Array<{
    setup: USBControlTransferParameters;
    length: number;
  }>;
  selectedConfigurations: number[];
  closeCount(): number;
}

function bufferBytes(source?: BufferSource): number[] {
  if (!source) {
    return [];
  }
  if (source instanceof ArrayBuffer) {
    return Array.from(new Uint8Array(source));
  }
  return Array.from(
    new Uint8Array(source.buffer, source.byteOffset, source.byteLength),
  );
}

export function fakeUsbDevice(
  options: FakeDeviceOptions = {},
): FakeUsbDevice {
  let opened = false;
  let configuration: USBConfiguration | null =
    options.configured === false
      ? null
      : ({ configurationValue: 1 } as USBConfiguration);
  let closes = 0;
  const selectedConfigurations: number[] = [];
  const outTransfers: CapturedTransfer[] = [];
  const inTransfers: Array<{
    setup: USBControlTransferParameters;
    length: number;
  }> = [];
  const responses = [
    ...(options.responses ?? [
      [0, 0, 0, 0, 0x38, 0, 0],
      [0, 0, 0, 3, 1, 2, 0],
    ]),
  ];

  const device = {
    vendorId: MOONDROP_VENDOR_ID,
    productId: options.productId ?? 0xf06a,
    productName: options.productName ?? "MOONDROP Dawn Pro",
    manufacturerName: "MOONDROP",
    serialNumber: "DAWN-TEST-01",
    get opened() {
      return opened;
    },
    get configuration() {
      return configuration;
    },
    configurations: [
      { configurationValue: 1 } as USBConfiguration,
    ],
    async open() {
      opened = true;
    },
    async close() {
      opened = false;
      closes += 1;
    },
    async selectConfiguration(value: number) {
      selectedConfigurations.push(value);
      configuration = { configurationValue: value } as USBConfiguration;
    },
    async controlTransferOut(
      setup: USBControlTransferParameters,
      data?: BufferSource,
    ) {
      const bytes = bufferBytes(data);
      outTransfers.push({ setup: { ...setup }, data: bytes });
      return {
        status: options.outStatus ?? "ok",
        bytesWritten: options.bytesWritten ?? bytes.length,
      } as USBOutTransferResult;
    },
    async controlTransferIn(
      setup: USBControlTransferParameters,
      length: number,
    ) {
      inTransfers.push({ setup: { ...setup }, length });
      const bytes = new Uint8Array(responses.shift() ?? []);
      return {
        status: options.inStatus ?? "ok",
        data: new DataView(
          bytes.buffer,
          bytes.byteOffset,
          bytes.byteLength,
        ),
      } as USBInTransferResult;
    },
  } as USBDevice;

  return {
    device,
    outTransfers,
    inTransfers,
    selectedConfigurations,
    closeCount: () => closes,
  };
}

export class FakeUsbManager implements UsbManager {
  private readonly listeners = new Map<
    "connect" | "disconnect",
    Set<EventListener>
  >();
  devices: USBDevice[];
  requestResult: USBDevice | Error;
  requestCount = 0;

  constructor(devices: USBDevice[] = []) {
    this.devices = devices;
    this.requestResult =
      devices[0] ??
      new DOMException("No device was selected.", "NotFoundError");
  }

  async getDevices(): Promise<USBDevice[]> {
    return this.devices;
  }

  async requestDevice(
    _options: USBDeviceRequestOptions,
  ): Promise<USBDevice> {
    this.requestCount += 1;
    if (this.requestResult instanceof Error) {
      throw this.requestResult;
    }
    return this.requestResult;
  }

  addEventListener(
    type: "connect" | "disconnect",
    listener: EventListener,
  ): void {
    const listeners = this.listeners.get(type) ?? new Set<EventListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(
    type: "connect" | "disconnect",
    listener: EventListener,
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: "connect" | "disconnect", device: USBDevice): void {
    const event = new Event(type);
    Object.defineProperty(event, "device", { value: device });
    this.listeners.get(type)?.forEach((listener) => listener(event));
  }
}
