// Starts `next dev` on port 5190 with the built-in simulator (NEXT_PUBLIC_MOCK=1). Dev only.
import { spawn } from "node:child_process";

const child = spawn("npx", ["next", "dev", "-p", "5190"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, NEXT_PUBLIC_MOCK: "1" },
});
child.on("exit", (code) => process.exit(code ?? 0));
