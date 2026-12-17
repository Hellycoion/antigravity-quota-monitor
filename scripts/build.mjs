import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

fs.mkdirSync(distDir, { recursive: true });

// 1. Bundle frontend app JS into memory
const webResult = await esbuild.build({
  entryPoints: [path.join(rootDir, "src", "web", "app.js")],
  bundle: true,
  minify: true,
  format: "esm",
  target: ["es2022"],
  write: false,
});

const bundledJs = webResult.outputFiles[0].text;
const css = fs.readFileSync(path.join(rootDir, "src", "web", "styles.css"), "utf8");
const template = fs.readFileSync(path.join(rootDir, "src", "web", "index.html"), "utf8");

// Prevent accidental </script> sequence inside inline script
const safeJs = bundledJs.replace(/<\/script>/gi, "<\\/script>");
const finalHtml = template
  .replace("/*__INLINE_CSS__*/", () => css)
  .replace("/*__INLINE_JS__*/", () => safeJs);

const htmlOut = path.join(distDir, "dashboard.html");
fs.writeFileSync(htmlOut, finalHtml, "utf8");

// 2. Bundle MCP server into a standalone zero-node_modules CJS file
const serverOut = path.join(distDir, "server.cjs");
await esbuild.build({
  entryPoints: [path.join(rootDir, "src", "server.mjs")],
  bundle: true,
  minify: false,
  platform: "node",
  target: ["node20"],
  format: "cjs",
  outfile: serverOut,
  logLevel: "info",
});

// 3. On Windows, compile tiny GUI-subsystem ConPTY launcher to prevent console window flashes
let helperInfo = "";
if (process.platform === "win32") {
  const cscCandidates = [
    path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
  const csc = cscCandidates.find((p) => fs.existsSync(p));
  const csSrc = path.join(rootDir, "src", "win", "RunHidden.cs");
  const helperOut = path.join(distDir, "run-hidden.exe");
  if (csc && fs.existsSync(csSrc)) {
    execFileSync(
      csc,
      ["/nologo", "/target:winexe", "/optimize+", `/out:${helperOut}`, csSrc],
      { stdio: "inherit", windowsHide: true }
    );
    const helperKb = (fs.statSync(helperOut).size / 1024).toFixed(1);
    helperInfo = ` and dist/run-hidden.exe (${helperKb} KB)`;
  }
}

const htmlKb = (Buffer.byteLength(finalHtml, "utf8") / 1024).toFixed(1);
const serverKb = (fs.statSync(serverOut).size / 1024).toFixed(1);
console.log(`Built dist/dashboard.html (${htmlKb} KB), dist/server.cjs (${serverKb} KB)${helperInfo}`);
