export const MOONDROP_VENDOR_ID = 0x2fc6;
export const DAWN_PRO_PRODUCT_ID = 0xf06a;

const REQUEST_INDEX = 0x09a0;
const REQUEST_VALUE = 0x0000;
const REQUEST_ID_WRITE = 0xa0;
const REQUEST_ID_READ = 0xa1;
const PAYLOAD_LENGTH = 7;

const GET_ANY = new Uint8Array([0xc0, 0xa5, 0xa3]);
const GET_VOLUME = new Uint8Array([0xc0, 0xa5, 0xa2]);
const SET_FILTER = new Uint8Array([0xc0, 0xa5, 0x01]);
const SET_GAIN = new Uint8Array([0xc0, 0xa5, 0x02]);
const SET_VOLUME = new Uint8Array([0xc0, 0xa5, 0x04]);
const SET_INDICATOR_STATE = new Uint8Array([0xc0, 0xa5, 0x06]);

const VOLUME_MAX_PAYLOAD = 0x00;
const VOLUME_MIN_PAYLOAD = 0x70;

const CONTROL_OUT_SETUP: USBControlTransferParameters = {
  requestType: "vendor",
  recipient: "other",
  request: REQUEST_ID_WRITE,
  value: REQUEST_VALUE,
  index: REQUEST_INDEX,
};

const CONTROL_IN_SETUP: USBControlTransferParameters = {
  requestType: "vendor",
  recipient: "other",
  request: REQUEST_ID_READ,
  value: REQUEST_VALUE,
  index: REQUEST_INDEX,
};

export enum Filter {
  FastRollOffLowLatency = 0,
  FastRollOffPhaseCompensated = 1,
  SlowRollOffLowLatency = 2,
  SlowRollOffPhaseCompensated = 3,
  NonOversampling = 4,
}

export const FILTER_OPTIONS = [
  { value: Filter.FastRollOffLowLatency, label: "Fast roll-off, low-latency" },
  {
    value: Filter.FastRollOffPhaseCompensated,
    label: "Fast roll-off, phase-compensated",
  },
  { value: Filter.SlowRollOffLowLatency, label: "Slow roll-off, low-latency" },
  {
    value: Filter.SlowRollOffPhaseCompensated,
    label: "Slow roll-off, phase-compensated",
  },
  { value: Filter.NonOversampling, label: "Non-oversampling" },
] as const;

export enum Gain {
  Low = 0,
  High = 1,
}

export const GAIN_OPTIONS = [
  { value: Gain.Low, label: "Low" },
  { value: Gain.High, label: "High" },
] as const;

export enum IndicatorState {
  Enabled = 0,
  DisabledTemporarily = 1,
  Disabled = 2,
}

export const INDICATOR_OPTIONS = [
  { value: IndicatorState.Enabled, label: "Enabled" },
  {
    value: IndicatorState.DisabledTemporarily,
    label: "Temporarily disabled",
  },
  { value: IndicatorState.Disabled, label: "Disabled" },
] as const;

export interface DeviceState {
  productName: string;
  manufacturerName?: string;
  serialNumber?: string;
  vendorId: number;
  productId: number;
  volume: number;
  filter: Filter;
  gain: Gain;
  indicatorState: IndicatorState;
}

export type ProtocolErrorCode =
  | "invalid-device"
  | "invalid-value"
  | "invalid-payload"
  | "transfer-failed";

export class MoondropProtocolError extends Error {
  readonly code: ProtocolErrorCode;

  constructor(code: ProtocolErrorCode, message: string) {
    super(message);
    this.name = "MoondropProtocolError";
    this.code = code;
  }
}

export function volumeToPayload(volume: number): number {
  if (!Number.isInteger(volume) || volume < 0 || volume > 100) {
    throw new MoondropProtocolError(
      "invalid-value",
      "Volume must be an integer from 0 to 100.",
    );
  }

  const payload =
    VOLUME_MIN_PAYLOAD -
    Math.ceil((volume * VOLUME_MIN_PAYLOAD) / 100);
  return Math.min(
    VOLUME_MIN_PAYLOAD,
    Math.max(VOLUME_MAX_PAYLOAD, payload),
  );
}

export function volumeFromPayload(payload: number): number {
  const value = Math.min(
    VOLUME_MIN_PAYLOAD,
    Math.max(VOLUME_MAX_PAYLOAD, payload),
  );
  return Math.floor(
    ((VOLUME_MIN_PAYLOAD - value) * 100) / VOLUME_MIN_PAYLOAD,
  );
}

function assertEnumValue<T extends number>(
  value: number,
  validValues: readonly T[],
  label: string,
): T {
  if (!validValues.includes(value as T)) {
    throw new MoondropProtocolError(
      "invalid-payload",
      `Unknown ${label} payload value: ${value}.`,
    );
  }
  return value as T;
}

function makeCommand(prefix: Uint8Array, value: number): Uint8Array {
  return new Uint8Array([...prefix, value]);
}

function deviceName(device: USBDevice): string {
  if (device.productName) {
    return device.productName;
  }
  if (device.productId === DAWN_PRO_PRODUCT_ID) {
    return "MOONDROP Dawn Pro";
  }
  return "Unknown Moondrop device";
}

function bytesFromDataView(view: DataView): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

export class MoondropTransport {
  readonly device: USBDevice;
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(device: USBDevice) {
    if (device.vendorId !== MOONDROP_VENDOR_ID) {
      throw new MoondropProtocolError(
        "invalid-device",
        "The selected USB device is not a Moondrop device.",
      );
    }
    this.device = device;
  }

  open(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.device.opened) {
        await this.device.open();
      }

      if (this.device.configuration === null) {
        const configuration = this.device.configurations[0];
        if (!configuration) {
          throw new MoondropProtocolError(
            "invalid-device",
            "The USB device exposes no selectable configuration.",
          );
        }
        await this.device.selectConfiguration(
          configuration.configurationValue,
        );
      }
    });
  }

  readState(): Promise<DeviceState> {
    return this.enqueue(async () => {
      this.assertReady();
      const volumePayload = await this.read(GET_VOLUME);
      const settingsPayload = await this.read(GET_ANY);

      return {
        productName: deviceName(this.device),
        ...(this.device.manufacturerName
          ? { manufacturerName: this.device.manufacturerName }
          : {}),
        ...(this.device.serialNumber
          ? { serialNumber: this.device.serialNumber }
          : {}),
        vendorId: this.device.vendorId,
        productId: this.device.productId,
        volume: volumeFromPayload(volumePayload[4]),
        filter: assertEnumValue(
          settingsPayload[3],
          [
            Filter.FastRollOffLowLatency,
            Filter.FastRollOffPhaseCompensated,
            Filter.SlowRollOffLowLatency,
            Filter.SlowRollOffPhaseCompensated,
            Filter.NonOversampling,
          ],
          "filter",
        ),
        gain: assertEnumValue(
          settingsPayload[4],
          [Gain.Low, Gain.High],
          "gain",
        ),
        indicatorState: assertEnumValue(
          settingsPayload[5],
          [
            IndicatorState.Enabled,
            IndicatorState.DisabledTemporarily,
            IndicatorState.Disabled,
          ],
          "indicator state",
        ),
      };
    });
  }

  setVolume(volume: number): Promise<void> {
    return this.enqueue(async () => {
      this.assertReady();
      await this.write(
        makeCommand(SET_VOLUME, volumeToPayload(volume)),
      );
    });
  }

  setFilter(filter: Filter): Promise<void> {
    return this.enqueue(async () => {
      this.assertReady();
      const value = assertEnumValue(
        filter,
        [
          Filter.FastRollOffLowLatency,
          Filter.FastRollOffPhaseCompensated,
          Filter.SlowRollOffLowLatency,
          Filter.SlowRollOffPhaseCompensated,
          Filter.NonOversampling,
        ],
        "filter",
      );
      await this.write(makeCommand(SET_FILTER, value));
    });
  }

  setGain(gain: Gain): Promise<void> {
    return this.enqueue(async () => {
      this.assertReady();
      const value = assertEnumValue(gain, [Gain.Low, Gain.High], "gain");
      await this.write(makeCommand(SET_GAIN, value));
    });
  }

  setIndicatorState(indicatorState: IndicatorState): Promise<void> {
    return this.enqueue(async () => {
      this.assertReady();
      const value = assertEnumValue(
        indicatorState,
        [
          IndicatorState.Enabled,
          IndicatorState.DisabledTemporarily,
          IndicatorState.Disabled,
        ],
        "indicator state",
      );
      await this.write(makeCommand(SET_INDICATOR_STATE, value));
    });
  }

  close(): Promise<void> {
    return this.enqueue(async () => {
      if (this.device.opened) {
        await this.device.close();
      }
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.operationQueue.then(operation, operation);
    this.operationQueue = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  private assertReady(): void {
    if (!this.device.opened || this.device.configuration === null) {
      throw new MoondropProtocolError(
        "invalid-device",
        "The Moondrop device is not open and configured.",
      );
    }
  }

  private async read(command: Uint8Array): Promise<Uint8Array> {
    await this.write(command);
    const result = await this.device.controlTransferIn(
      CONTROL_IN_SETUP,
      PAYLOAD_LENGTH,
    );

    if (result.status !== "ok") {
      throw new MoondropProtocolError(
        "transfer-failed",
        `USB read ${result.status}.`,
      );
    }
    if (!result.data || result.data.byteLength < PAYLOAD_LENGTH) {
      throw new MoondropProtocolError(
        "invalid-payload",
        `USB response must contain at least ${PAYLOAD_LENGTH} bytes.`,
      );
    }
    return bytesFromDataView(result.data);
  }

  private async write(command: Uint8Array): Promise<void> {
    const transferData = new Uint8Array(command.byteLength);
    transferData.set(command);
    const result = await this.device.controlTransferOut(
      CONTROL_OUT_SETUP,
      transferData,
    );

    if (result.status !== "ok") {
      throw new MoondropProtocolError(
        "transfer-failed",
        `USB write ${result.status}.`,
      );
    }
    if (result.bytesWritten !== command.byteLength) {
      throw new MoondropProtocolError(
        "transfer-failed",
        `USB write sent ${result.bytesWritten} of ${command.byteLength} bytes.`,
      );
    }
  }
}
