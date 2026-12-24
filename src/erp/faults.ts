/**
 * Faults the ERP can play on request, one invoice number at a time.
 * They exist only when ONEBILL_FAULTS=1.
 */
export type FaultMode =
  | "drop_request" // connection dies, nothing saved
  | "drop_response" // saved, then the connection dies
  | "hold_before_save" // waits for a release, then saves
  | "hold_after_save" // saves, then waits for a release
  | "unavailable"; // answers 503

export interface Fault {
  invoice_number: string;
  mode: FaultMode;
  /** How many requests it affects. */
  times?: number;
  /** Plays an ERP that ignores the caller's reference. */
  no_unique_key?: boolean;
}

interface Armed extends Fault {
  left: number;
  reached: number;
  released: Promise<boolean>;
  release: (save: boolean) => void;
}

export class Faults {
  #armed = new Map<string, Armed>();

  arm(fault: Fault): void {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.#armed.set(fault.invoice_number, { ...fault, left: fault.times ?? 1, reached: 0, released: promise, release: resolve });
  }

  /** The fault for this request, if one is armed. Each call uses up one. */
  take(invoiceNumber: string): Armed | undefined {
    const fault = this.#armed.get(invoiceNumber);
    if (!fault || fault.left === 0) return undefined;
    fault.left -= 1;
    return fault;
  }

  hasUniqueKey = (invoiceNumber: string): boolean => !this.#armed.get(invoiceNumber)?.no_unique_key;
  reached = (invoiceNumber: string): number => this.#armed.get(invoiceNumber)?.reached ?? 0;
  release = (invoiceNumber: string, save: boolean): void => this.#armed.get(invoiceNumber)?.release(save);
}
