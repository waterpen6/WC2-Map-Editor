const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const backend = path.resolve(root, "../ConqueringEditor-Tauri");
const output = path.join(root, "apps/desktop/bin");
if (process.platform === "win32") {
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
    path.join(backend, "scripts/windows-toolchain.ps1"), "map-bridge"], { cwd: backend, stdio: "inherit", windowsHide: true });
} else {
  execFileSync("cargo", ["build", "--release", "-p", "commands", "--bin", "wc2-map-bridge", "--bin", "wc2-image-preview"],
    { cwd: path.join(backend, "src-tauri"), stdio: "inherit" });
}
fs.mkdirSync(output, { recursive: true });
for (const binary of ['wc2-map-bridge', 'wc2-image-preview']) {
  const name = binary + (process.platform === 'win32' ? '.exe' : '');
  fs.copyFileSync(path.join(backend, 'src-tauri/target/release', name), path.join(output, name));
}
