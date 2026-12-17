// Stands in for a package runner such as `npx pkg`: it starts the real server
// in a child of its own and, like npm, exits on SIGTERM without stopping it.
// It also starts a long-lived helper that ignores stdin, as firebase-tools'
// own children do, and writes both pids to the file named in argv[2].
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const [pidFile, ...server] = process.argv.slice(2);
const child = spawn(server[0], server.slice(1), { stdio: "inherit" });
const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync(pidFile, JSON.stringify({ child: child.pid, helper: helper.pid }));
process.on("SIGTERM", () => process.exit(0));
child.on("exit", (code) => process.exit(code ?? 0));
