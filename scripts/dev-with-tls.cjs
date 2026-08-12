process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const { spawn } = require("child_process");
const path = require("path");

const child = spawn("npx", ["next", "dev"], {
  stdio: "inherit",
  shell: true,
  env: process.env,
  cwd: path.join(__dirname, ".."),
});

child.on("exit", (code) => process.exit(code ?? 0));
