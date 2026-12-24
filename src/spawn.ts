import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export interface Service {
  process: ChildProcess;
  /** Resolves with the exit code, or the signal that ended it. */
  exited: Promise<number | string>;
  stop: (signal?: NodeJS.Signals) => Promise<void>;
}

/** Starts one service as its own process and waits until it says it is ready. Each gets only the settings it is given. */
export async function startService(entry: string, settings: Record<string, string>, onLine: (line: string) => void = () => {}): Promise<Service> {
  const child = spawn(process.execPath, [fileURLToPath(new URL(entry, import.meta.url))], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...settings },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit").then(([code, signal]) => (signal ?? code) as number | string);
  const lines = createInterface({ input: child.stdout! });
  await new Promise<void>((resolve, reject) => {
    lines.on("line", (line) => (line.endsWith(" ready") ? resolve() : onLine(line)));
    void exited.then((how) => reject(new Error(`${entry} ended before it was ready (${how})`)));
  });
  return {
    process: child,
    exited,
    stop: async (signal = "SIGTERM") => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
      await exited;
    },
  };
}
