// 生成两张形状/颜色明显不同的测试图，用于验证“文字→图片→文字”的粘贴顺序。
// 不依赖第三方库，直接写 PNG。
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const ASSETS_DIR = path.resolve(__dirname, "..", "assets");
const ALLOWED_FILES = new Set(["test-image-1.png", "test-image-2.png"]);

const digits = {
  "1": [
    "00100",
    "01100",
    "00100",
    "00100",
    "00100",
    "00100",
    "01110",
  ],
  "2": [
    "01110",
    "10001",
    "00001",
    "00010",
    "00100",
    "01000",
    "11111",
  ],
};

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    rows[y * (stride + 1)] = 0;
    rgba.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function fill(rgba, color) {
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = color[0];
    rgba[i + 1] = color[1];
    rgba[i + 2] = color[2];
    rgba[i + 3] = 255;
  }
}

function drawDigit(rgba, digit, originX, originY, scale, width, height) {
  const rows = digits[digit];
  for (let y = 0; y < rows.length; y += 1) {
    for (let x = 0; x < rows[y].length; x += 1) {
      if (rows[y][x] !== "1") continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const px = originX + x * scale + dx;
          const py = originY + y * scale + dy;
          if (px < 0 || py < 0 || px >= width || py >= height) continue;
          const offset = (py * width + px) * 4;
          rgba[offset] = 255;
          rgba[offset + 1] = 255;
          rgba[offset + 2] = 255;
          rgba[offset + 3] = 255;
        }
      }
    }
  }
}

function outputPath(file) {
  if (!ALLOWED_FILES.has(file)) {
    throw new Error(`unexpected test image: ${file}`);
  }
  const target = path.resolve(ASSETS_DIR, file);
  if (!target.startsWith(ASSETS_DIR + path.sep)) {
    throw new Error(`test image outside assets dir: ${file}`);
  }
  return target;
}

function make(color, digit, file, width, height) {
  const rgba = Buffer.alloc(width * height * 4);
  fill(rgba, color);
  const scale = 24;
  const digitWidth = 5 * scale;
  const digitHeight = 7 * scale;
  drawDigit(
    rgba,
    digit,
    Math.floor((width - digitWidth) / 2),
    Math.floor((height - digitHeight) / 2),
    scale,
    width,
    height,
  );
  fs.writeFileSync(outputPath(file), encodePng(width, height, rgba));
  console.log(`${file}: ${width}x${height}`);
}

make([37, 99, 235], "1", "test-image-1.png", 480, 240);
make([234, 88, 12], "2", "test-image-2.png", 400, 200);
