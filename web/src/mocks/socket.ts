/** Dev-only object with the subset of the WebSocket interface the live store uses. */
import { mockEngine } from "./engine";

export class MockSocket {
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  private unsubscribe: (() => void) | null = null;
  private closed = false;

  constructor() {
    setTimeout(() => {
      if (this.closed) return;
      this.onopen?.();
      this.unsubscribe = mockEngine().subscribe((msg) => this.onmessage?.({ data: JSON.stringify(msg) }));
    }, 250);
  }

  close() {
    this.closed = true;
    this.unsubscribe?.();
    this.onclose?.();
  }
}
