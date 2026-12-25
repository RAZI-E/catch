import { spawnSync } from "node:child_process";

process.env.BUILD_TARGET = "desktop";
const res = spawnSync("npx", ["next", "build"], {
  stdio: "inherit",
  shell: true,
  env: process.env,
});
process.exit(res.status ?? 0);
