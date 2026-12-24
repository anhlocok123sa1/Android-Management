import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DESKTOP_ROOT = path.resolve(__dirname, "..");
const SRC_PNG = path.resolve(DESKTOP_ROOT, "..", "docs", "assets", "sgl_agent_icon_512.png");
const BUILD_DIR = path.join(DESKTOP_ROOT, "build");
const OUT_PNG = path.join(BUILD_DIR, "icon.png");
const OUT_ICO = path.join(BUILD_DIR, "icon.ico");
const OUT_ICNS = path.join(BUILD_DIR, "icon.icns");

function main() {
  if (!fs.existsSync(SRC_PNG)) {
    throw new Error(`Không tìm thấy icon nguồn: ${SRC_PNG}`);
  }

  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const pngBuffer = fs.readFileSync(SRC_PNG);
  fs.writeFileSync(OUT_PNG, pngBuffer);

  const png2icons = require("png2icons");
  const icoBuffer = png2icons.createICO(pngBuffer, png2icons.BICUBIC2, 0, false, true);
  if (!icoBuffer || icoBuffer.length === 0) {
    throw new Error("Không thể tạo file icon.ico từ sgl_agent_icon_512.png");
  }
  fs.writeFileSync(OUT_ICO, icoBuffer);

  const icnsBuffer = png2icons.createICNS(pngBuffer, png2icons.BICUBIC2, 0);
  if (!icnsBuffer || icnsBuffer.length === 0) {
    throw new Error("Không thể tạo file icon.icns từ sgl_agent_icon_512.png");
  }
  fs.writeFileSync(OUT_ICNS, icnsBuffer);

  for (const outFile of [OUT_PNG, OUT_ICO, OUT_ICNS]) {
    const stat = fs.statSync(outFile);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(`File icon không hợp lệ hoặc rỗng: ${outFile}`);
    }
    console.log(`[prepare-assets] ${path.basename(outFile)}: ${stat.size} bytes`);
  }
}

main();
