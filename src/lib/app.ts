import {
  Gain,
  IndicatorState,
  MOONDROP_VENDOR_ID,
  MoondropTransport,
  type DeviceState,
  type Filter,
} from "./moondrop";

type ConnectionEventName = "connect" | "disconnect";

export interface UsbManager {
  getDevices(): Promise<USBDevice[]>;
  requestDevice(options: USBDeviceRequestOptions): Promise<USBDevice>;
  addEventListener(type: ConnectionEventName, listener: EventListener): void;
  removeEventListener(type: ConnectionEventName, listener: EventListener): void;
}

export interface MdropAppOptions {
  usb?: UsbManager | null;
  secureContext?: boolean;
}

type AppState =
  | "booting"
  | "unsupported"
  | "disconnected"
  | "connecting"
  | "connected";

type SettingName = "volume" | "filter" | "gain" | "indicator";

function requiredElement<T extends Element>(
  root: ParentNode,
  selector: string,
): T {
  const element = root.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Required app element is missing: ${selector}`);
  }
  return element;
}

function defaultUsbManager(): UsbManager | null {
  if (typeof navigator === "undefined" || !("usb" in navigator)) {
    return null;
  }
  return navigator.usb as unknown as UsbManager;
}

function isChooserCancellation(error: unknown): boolean {
  return error instanceof DOMException && error.name === "NotFoundError";
}

function errorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "SecurityError") {
      return "USB access was blocked. Use a secure page in a supported Chromium browser.";
    }
    if (error.name === "NetworkError") {
      return "The dongle could not be opened. On Linux, verify the Moondrop udev rule and close other USB-control apps.";
    }
    if (error.name === "NotFoundError") {
      return "The dongle is no longer available.";
    }
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "An unexpected USB error occurred.";
}

function hexId(value: number): string {
  return value.toString(16).padStart(4, "0").toUpperCase();
}

export class MdropApp {
  private readonly root: HTMLElement;
  private readonly usb: UsbManager | null;
  private readonly secureContext: boolean;
  private transport: MoondropTransport | null = null;
  private activeDevice: USBDevice | null = null;
  private deviceState: DeviceState | null = null;

  private readonly supportPanel: HTMLElement;
  private readonly supportMessage: HTMLElement;
  private readonly connectPanel: HTMLElement;
  private readonly connectTitle: HTMLElement;
  private readonly connectMessage: HTMLElement;
  private readonly connectButton: HTMLButtonElement;
  private readonly connectingPanel: HTMLElement;
  private readonly connectingMessage: HTMLElement;
  private readonly controllerPanel: HTMLElement;
  private readonly errorBanner: HTMLElement;
  private readonly errorText: HTMLElement;
  private readonly dismissErrorButton: HTMLButtonElement;
  private readonly deviceName: HTMLElement;
  private readonly deviceMeta: HTMLElement;
  private readonly deviceSerial: HTMLElement;
  private readonly volumeInput: HTMLInputElement;
  private readonly volumeOutput: HTMLOutputElement;
  private readonly filterSelect: HTMLSelectElement;
  private readonly refreshButton: HTMLButtonElement;
  private readonly disconnectButton: HTMLButtonElement;
  private readonly statusRegion: HTMLElement;

  private readonly onUsbConnect = (event: Event): void => {
    const device = (event as USBConnectionEvent).device;
    if (
      !this.activeDevice &&
      device.vendorId === MOONDROP_VENDOR_ID &&
      this.root.dataset.state !== "unsupported"
    ) {
      void this.connectDevice(device);
    }
  };

  private readonly onUsbDisconnect = (event: Event): void => {
    const device = (event as USBConnectionEvent).device;
    if (this.activeDevice && this.isActiveDevice(device)) {
      this.transport = null;
      this.activeDevice = null;
      this.deviceState = null;
      this.showDisconnected(
        "The dongle was disconnected. Reattach it or choose another device.",
      );
      this.announce("Moondrop dongle disconnected.");
    }
  };

  constructor(root: HTMLElement, options: MdropAppOptions = {}) {
    this.root = root;
    this.usb =
      options.usb === undefined ? defaultUsbManager() : options.usb;
    this.secureContext =
      options.secureContext ??
      (typeof window !== "undefined" && window.isSecureContext);

    this.supportPanel = requiredElement(root, "#support-panel");
    this.supportMessage = requiredElement(root, "#support-message");
    this.connectPanel = requiredElement(root, "#connect-panel");
    this.connectTitle = requiredElement(root, "#connect-title");
    this.connectMessage = requiredElement(root, "#connect-message");
    this.connectButton = requiredElement(root, "#connect-button");
    this.connectingPanel = requiredElement(root, "#connecting-panel");
    this.connectingMessage = requiredElement(root, "#connecting-message");
    this.controllerPanel = requiredElement(root, "#controller-panel");
    this.errorBanner = requiredElement(root, "#error-banner");
    this.errorText = requiredElement(root, "#error-text");
    this.dismissErrorButton = requiredElement(root, "#dismiss-error");
    this.deviceName = requiredElement(root, "#device-name");
    this.deviceMeta = requiredElement(root, "#device-meta");
    this.deviceSerial = requiredElement(root, "#device-serial");
    this.volumeInput = requiredElement(root, "#volume");
    this.volumeOutput = requiredElement(root, "#volume-output");
    this.filterSelect = requiredElement(root, "#filter");
    this.refreshButton = requiredElement(root, "#refresh-button");
    this.disconnectButton = requiredElement(root, "#disconnect-button");
    this.statusRegion = requiredElement(root, "#status-region");

    this.bindControls();
  }

  async start(): Promise<void> {
    if (!this.secureContext) {
      this.showUnsupported(
        "WebUSB requires HTTPS. For local development, open this app from localhost.",
      );
      return;
    }
    if (!this.usb) {
      this.showUnsupported(
        "WebUSB is not available in this browser. Use desktop Chrome, Edge, or another Chromium-based browser.",
      );
      return;
    }

    this.usb.addEventListener("connect", this.onUsbConnect);
    this.usb.addEventListener("disconnect", this.onUsbDisconnect);

    try {
      const authorizedDevices = (await this.usb.getDevices()).filter(
        (device) => device.vendorId === MOONDROP_VENDOR_ID,
      );
      if (authorizedDevices.length === 1) {
        await this.connectDevice(authorizedDevices[0]);
      } else if (authorizedDevices.length > 1) {
        this.showDisconnected(
          "Several authorized Moondrop dongles are available. Choose the one you want to control.",
        );
      } else {
        this.showDisconnected(
          "Attach a Moondrop dongle, then grant this page permission to control it.",
        );
      }
    } catch (error) {
      this.showDisconnected(
        "Could not inspect previously authorized USB devices.",
      );
      this.showError(errorMessage(error));
    }
  }

  destroy(): void {
    this.usb?.removeEventListener("connect", this.onUsbConnect);
    this.usb?.removeEventListener("disconnect", this.onUsbDisconnect);
  }

  private bindControls(): void {
    this.connectButton.addEventListener("click", () => {
      void this.chooseDevice();
    });
    this.dismissErrorButton.addEventListener("click", () => {
      this.clearError();
    });
    this.refreshButton.addEventListener("click", () => {
      void this.refresh();
    });
    this.disconnectButton.addEventListener("click", () => {
      void this.disconnect();
    });

    this.volumeInput.addEventListener("input", () => {
      this.renderVolume(Number(this.volumeInput.value));
    });
    this.volumeInput.addEventListener("change", () => {
      void this.commitVolume(Number(this.volumeInput.value));
    });
    this.filterSelect.addEventListener("change", () => {
      void this.commitFilter(Number(this.filterSelect.value) as Filter);
    });

    this.root
      .querySelectorAll<HTMLInputElement>('input[name="gain"]')
      .forEach((input) => {
        input.addEventListener("change", () => {
          if (input.checked) {
            void this.commitGain(Number(input.value) as Gain);
          }
        });
      });

    this.root
      .querySelectorAll<HTMLInputElement>('input[name="indicator"]')
      .forEach((input) => {
        input.addEventListener("change", () => {
          if (input.checked) {
            void this.commitIndicator(
              Number(input.value) as IndicatorState,
            );
          }
        });
      });
  }

  private async chooseDevice(): Promise<void> {
    if (!this.usb) {
      return;
    }

    this.clearError();
    this.showConnecting("Waiting for a device selection…");
    try {
      const device = await this.usb.requestDevice({
        filters: [{ vendorId: MOONDROP_VENDOR_ID }],
      });
      await this.connectDevice(device);
    } catch (error) {
      if (isChooserCancellation(error)) {
        this.showDisconnected(
          "No device was selected. Attach a dongle and try again when ready.",
        );
        return;
      }
      this.showDisconnected("The selected dongle could not be opened.");
      this.showError(errorMessage(error));
    }
  }

  private async connectDevice(device: USBDevice): Promise<void> {
    this.clearError();
    this.showConnecting(`Opening ${device.productName || "Moondrop dongle"}…`);

    let transport: MoondropTransport;
    try {
      transport = new MoondropTransport(device);
      await transport.open();
      const state = await transport.readState();
      this.transport = transport;
      this.activeDevice = device;
      this.deviceState = state;
      this.renderConnected(state);
      this.announce(`${state.productName} connected.`);
    } catch (error) {
      if (device.opened) {
        try {
          await device.close();
        } catch {
          // Preserve the original connection error.
        }
      }
      this.transport = null;
      this.activeDevice = null;
      this.deviceState = null;
      this.showDisconnected("The dongle could not be initialized.");
      this.showError(errorMessage(error));
    }
  }

  private async refresh(): Promise<void> {
    if (!this.transport) {
      return;
    }

    this.clearError();
    this.setAllControlsBusy(true);
    try {
      const state = await this.transport.readState();
      this.deviceState = state;
      this.renderConnected(state);
      this.announce("Device settings refreshed.");
    } catch (error) {
      this.showError(`Refresh failed. ${errorMessage(error)}`);
    } finally {
      this.setAllControlsBusy(false);
    }
  }

  private async disconnect(): Promise<void> {
    const transport = this.transport;
    this.setAllControlsBusy(true);
    this.transport = null;
    this.activeDevice = null;
    this.deviceState = null;
    try {
      await transport?.close();
    } catch (error) {
      this.showError(`Disconnect failed. ${errorMessage(error)}`);
    } finally {
      this.showDisconnected(
        "The dongle is disconnected from this page. You can reconnect at any time.",
      );
      this.announce("Moondrop dongle disconnected.");
    }
  }

  private async commitVolume(volume: number): Promise<void> {
    const previous = this.deviceState?.volume;
    if (!this.transport || previous === undefined || volume === previous) {
      return;
    }
    await this.commitSetting(
      "volume",
      () => this.transport!.setVolume(volume),
      () => {
        this.deviceState = { ...this.deviceState!, volume };
      },
      () => this.renderVolume(previous),
      `Volume set to ${volume} percent.`,
    );
  }

  private async commitFilter(filter: Filter): Promise<void> {
    const previous = this.deviceState?.filter;
    if (!this.transport || previous === undefined || filter === previous) {
      return;
    }
    await this.commitSetting(
      "filter",
      () => this.transport!.setFilter(filter),
      () => {
        this.deviceState = { ...this.deviceState!, filter };
      },
      () => {
        this.filterSelect.value = String(previous);
      },
      "Audio filter updated.",
    );
  }

  private async commitGain(gain: Gain): Promise<void> {
    const previous = this.deviceState?.gain;
    if (!this.transport || previous === undefined || gain === previous) {
      return;
    }
    await this.commitSetting(
      "gain",
      () => this.transport!.setGain(gain),
      () => {
        this.deviceState = { ...this.deviceState!, gain };
      },
      () => this.checkRadio("gain", previous),
      `Gain set to ${gain === Gain.High ? "high" : "low"}.`,
    );
  }

  private async commitIndicator(
    indicatorState: IndicatorState,
  ): Promise<void> {
    const previous = this.deviceState?.indicatorState;
    if (
      !this.transport ||
      previous === undefined ||
      indicatorState === previous
    ) {
      return;
    }
    await this.commitSetting(
      "indicator",
      () => this.transport!.setIndicatorState(indicatorState),
      () => {
        this.deviceState = { ...this.deviceState!, indicatorState };
      },
      () => this.checkRadio("indicator", previous),
      "Indicator setting updated.",
    );
  }

  private async commitSetting(
    setting: SettingName,
    write: () => Promise<void>,
    apply: () => void,
    rollback: () => void,
    successMessage: string,
  ): Promise<void> {
    this.clearError();
    this.setSettingBusy(setting, true);
    try {
      await write();
      apply();
      this.announce(successMessage);
    } catch (error) {
      rollback();
      this.showError(`Setting update failed. ${errorMessage(error)}`);
    } finally {
      this.setSettingBusy(setting, false);
    }
  }

  private renderConnected(state: DeviceState): void {
    this.setState("connected");
    this.deviceName.textContent = state.productName;
    this.deviceMeta.textContent = `VID ${hexId(state.vendorId)} · PID ${hexId(state.productId)}`;
    this.deviceSerial.textContent = state.serialNumber
      ? `Serial ${state.serialNumber}`
      : "Serial number unavailable";
    this.renderVolume(state.volume);
    this.filterSelect.value = String(state.filter);
    this.checkRadio("gain", state.gain);
    this.checkRadio("indicator", state.indicatorState);
    this.setAllControlsBusy(false);
  }

  private renderVolume(volume: number): void {
    this.volumeInput.value = String(volume);
    this.volumeOutput.value = `${volume}%`;
    this.volumeInput.style.setProperty("--range-progress", `${volume}%`);
  }

  private checkRadio(name: "gain" | "indicator", value: number): void {
    const input = this.root.querySelector<HTMLInputElement>(
      `input[name="${name}"][value="${value}"]`,
    );
    if (input) {
      input.checked = true;
    }
  }

  private setSettingBusy(setting: SettingName, busy: boolean): void {
    const group = this.root.querySelector<HTMLElement>(
      `[data-control="${setting}"]`,
    );
    group?.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
      "input, select",
    ).forEach((control) => {
      control.disabled = busy;
    });
    group?.toggleAttribute("aria-busy", busy);
  }

  private setAllControlsBusy(busy: boolean): void {
    this.controllerPanel
      .querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
        "input, select, button",
      )
      .forEach((control) => {
        control.disabled = busy;
      });
    this.controllerPanel.toggleAttribute("aria-busy", busy);
  }

  private showUnsupported(message: string): void {
    this.supportMessage.textContent = message;
    this.setState("unsupported");
  }

  private showDisconnected(message: string): void {
    this.connectTitle.textContent = "Connect your dongle";
    this.connectMessage.textContent = message;
    this.connectButton.textContent = "Connect device";
    this.setState("disconnected");
  }

  private showConnecting(message: string): void {
    this.connectingMessage.textContent = message;
    this.setState("connecting");
  }

  private setState(state: AppState): void {
    this.root.dataset.state = state;
    this.supportPanel.hidden = state !== "unsupported";
    this.connectPanel.hidden = state !== "disconnected";
    this.connectingPanel.hidden = state !== "connecting";
    this.controllerPanel.hidden = state !== "connected";
  }

  private showError(message: string): void {
    this.errorText.textContent = message;
    this.errorBanner.hidden = false;
  }

  private clearError(): void {
    this.errorBanner.hidden = true;
    this.errorText.textContent = "";
  }

  private announce(message: string): void {
    this.statusRegion.textContent = "";
    window.setTimeout(() => {
      this.statusRegion.textContent = message;
    }, 0);
  }

  private isActiveDevice(device: USBDevice): boolean {
    if (device === this.activeDevice) {
      return true;
    }
    return Boolean(
      device.serialNumber &&
        this.activeDevice?.serialNumber &&
        device.vendorId === this.activeDevice.vendorId &&
        device.productId === this.activeDevice.productId &&
        device.serialNumber === this.activeDevice.serialNumber,
    );
  }
}
