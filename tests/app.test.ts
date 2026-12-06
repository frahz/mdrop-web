import { beforeEach, describe, expect, it, vi } from "vitest";
import { MdropApp } from "../src/lib/app";
import { FakeUsbManager, fakeUsbDevice } from "./helpers/fake-usb";

function appFixture(): HTMLElement {
  document.body.innerHTML = `
    <main id="app" data-state="booting">
      <div id="error-banner" hidden><span id="error-text"></span><button id="dismiss-error"></button></div>
      <section id="support-panel" hidden><p id="support-message"></p></section>
      <section id="connect-panel" hidden>
        <h1 id="connect-title"></h1>
        <p id="connect-message"></p>
        <button id="connect-button"></button>
      </section>
      <section id="connecting-panel" hidden><p id="connecting-message"></p></section>
      <section id="controller-panel" hidden>
        <h1 id="device-name"></h1>
        <p id="device-meta"></p>
        <button id="refresh-button"></button>
        <button id="disconnect-button"></button>
        <section data-control="volume">
          <input id="volume" type="range" />
          <output id="volume-output"></output>
        </section>
        <section data-control="filter"><select id="filter">
          <option value="0">0</option><option value="1">1</option>
          <option value="2">2</option><option value="3">3</option>
          <option value="4">4</option>
        </select></section>
        <fieldset data-control="gain">
          <input name="gain" type="radio" value="0" />
          <input name="gain" type="radio" value="1" />
        </fieldset>
        <fieldset data-control="indicator">
          <input name="indicator" type="radio" value="0" />
          <input name="indicator" type="radio" value="1" />
          <input name="indicator" type="radio" value="2" />
        </fieldset>
      </section>
      <p id="status-region"></p>
    </main>
  `;
  return document.querySelector("#app")!;
}

describe("MdropApp", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("shows a clear unsupported state without WebUSB", async () => {
    const root = appFixture();
    const app = new MdropApp(root, {
      usb: null,
      secureContext: true,
    });

    await app.start();

    expect(root.dataset.state).toBe("unsupported");
    expect(
      root.querySelector("#support-message")?.textContent,
    ).toContain("desktop Chrome");
  });

  it("restores one authorized device and renders its state", async () => {
    const fake = fakeUsbDevice();
    const usb = new FakeUsbManager([fake.device]);
    const root = appFixture();
    const app = new MdropApp(root, { usb, secureContext: true });

    await app.start();

    expect(root.dataset.state).toBe("connected");
    expect(root.querySelector("#device-name")?.textContent).toBe(
      "MOONDROP Dawn Pro",
    );
    expect(root.querySelector("#device-meta")?.textContent).toBe(
      "VID 2FC6 · PID F06A",
    );
    expect(
      (root.querySelector("#volume") as HTMLInputElement).value,
    ).toBe("50");
    expect(
      (
        root.querySelector(
          'input[name="indicator"][value="2"]',
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);
  });

  it("treats chooser cancellation as a normal disconnected state", async () => {
    const usb = new FakeUsbManager();
    const root = appFixture();
    const app = new MdropApp(root, { usb, secureContext: true });
    await app.start();

    root.querySelector<HTMLButtonElement>("#connect-button")!.click();

    await vi.waitFor(() => {
      expect(usb.requestCount).toBe(1);
      expect(root.dataset.state).toBe("disconnected");
      expect(root.querySelector("#connect-message")?.textContent).toContain(
        "No device was selected",
      );
    });
    expect(
      (root.querySelector("#error-banner") as HTMLElement).hidden,
    ).toBe(true);
  });

  it("clears the active controller on physical disconnect", async () => {
    const fake = fakeUsbDevice();
    const usb = new FakeUsbManager([fake.device]);
    const root = appFixture();
    const app = new MdropApp(root, { usb, secureContext: true });
    await app.start();

    usb.emit("disconnect", fake.device);

    expect(root.dataset.state).toBe("disconnected");
    expect(root.querySelector("#connect-message")?.textContent).toContain(
      "was disconnected",
    );
  });

  it("rolls a setting back after a failed write", async () => {
    const fake = fakeUsbDevice({ bytesWritten: 2 });
    const usb = new FakeUsbManager([fake.device]);
    const root = appFixture();
    const app = new MdropApp(root, { usb, secureContext: true });

    // Initial reads also use control writes, so allow those to succeed first.
    Object.defineProperty(fake.device, "controlTransferOut", {
      value: vi
        .fn()
        .mockImplementationOnce(
          async (_setup: USBControlTransferParameters, data: Uint8Array) => ({
            status: "ok",
            bytesWritten: data.byteLength,
          }),
        )
        .mockImplementationOnce(
          async (_setup: USBControlTransferParameters, data: Uint8Array) => ({
            status: "ok",
            bytesWritten: data.byteLength,
          }),
        )
        .mockResolvedValue({ status: "ok", bytesWritten: 2 }),
    });

    await app.start();
    const highGain = root.querySelector<HTMLInputElement>(
      'input[name="gain"][value="0"]',
    )!;
    highGain.checked = true;
    highGain.dispatchEvent(new Event("change"));

    await vi.waitFor(() => {
      expect(
        (
          root.querySelector(
            'input[name="gain"][value="1"]',
          ) as HTMLInputElement
        ).checked,
      ).toBe(true);
      expect(
        (root.querySelector("#error-banner") as HTMLElement).hidden,
      ).toBe(false);
    });
  });
});
