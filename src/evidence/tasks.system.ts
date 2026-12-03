import { execFile } from "node:child_process";

import type { TasksRunner } from "./work.ts";

/**
 * Runs the operator's `tasks` CLI from PATH. A missing binary rejects, which
 * the caller reports as "no evidence" rather than a failed sync.
 */
export const runTasksCli: TasksRunner = (args) =>
  new Promise((resolve, reject) => {
    execFile(
      "tasks",
      args,
      { maxBuffer: 16 * 1024 * 1024, timeout: 60_000 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
