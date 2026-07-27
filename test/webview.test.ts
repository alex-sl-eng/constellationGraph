import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { test } from "node:test";

/**
 * End-to-end check of the webview bundle in a real browser.
 *
 * Two Chrome passes are needed: `--dump-dom` runs the page but never composites a frame (so GL
 * readback is always empty), while `--screenshot` composites but returns no DOM. The first pass
 * verifies behaviour (no errors, hover hit-testing, click → open message, panel construction), the
 * second verifies that the graph actually paints.
 *
 * Skipped unless KG_BROWSER_TEST=1 and a Chrome binary is present.
 */

const CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];

const root = process.cwd();
const chrome = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
const skip = !process.env.KG_BROWSER_TEST
  ? "set KG_BROWSER_TEST=1 to run (needs a local Chrome)"
  : chrome
    ? false
    : "Chrome not installed";

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".map": "application/json",
};

const WIDTH = 900;
const HEIGHT = 600;

async function serve(): Promise<{ port: number; close: () => void }> {
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const file = url.pathname === "/" ? "/test/harness/harness.html" : url.pathname;
    const target = path.join(root, file.replace(/^\/+/, ""));
    if (!target.startsWith(root)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const body = await fs.readFile(target);
      response.writeHead(200, { "Content-Type": MIME[path.extname(target)] ?? "text/plain" });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as { port: number }).port, close: () => server.close() };
}

function runChrome(
  args: string[],
  profile: string,
  options: { onStdout?: (all: string) => boolean; waitForFile?: string } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      chrome!,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu-sandbox",
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader",
        `--window-size=${WIDTH},${HEIGHT}`,
        "--virtual-time-budget=8000",
        "--run-all-compositor-stages-before-draw",
        `--user-data-dir=${profile}`,
        ...args,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let done = false;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      clearInterval(poll);
      child.kill("SIGKILL");
      settle();
    };
    // Chrome does not reliably exit after doing its work, so finish on the expected output.
    const deadline = setTimeout(
      () => finish(() => reject(new Error(`Chrome timed out:\n${out.slice(0, 600)}`))),
      45_000,
    );
    // `--screenshot` prints nothing, so watch for the file instead of waiting for an exit.
    const poll = setInterval(() => {
      if (!options.waitForFile) return;
      void fs
        .stat(options.waitForFile)
        .then((stat) => {
          if (stat.size > 1024) finish(() => resolve(out));
        })
        .catch(() => undefined);
    }, 250);
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (options.onStdout?.(out)) finish(() => resolve(out));
    });
    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", () => finish(() => resolve(out)));
  });
}

test("webview behaves correctly in a real browser", { skip, timeout: 120_000 }, async () => {
  const { port, close } = await serve();
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "cg-chrome-"));
  try {
    const dom = await runChrome(
      ["--dump-dom", `http://127.0.0.1:${port}/test/harness/harness.html`],
      profile,
      { onStdout: (all) => /<pre id="result">(?!pending)[\s\S]*?<\/pre>/.test(all) },
    );

    const match = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dom);
    assert.ok(match, `harness produced no result block:\n${dom.slice(0, 800)}`);
    const report = JSON.parse(decodeEntities(match[1])) as {
      errors: string[];
      webgl2: boolean;
      hover: boolean;
      opened: string | null;
      status: string;
      hint: string;
      settingsPanel: boolean;
      sliders: number;
    };

    assert.deepEqual(report.errors, [], "webview raised errors");
    assert.equal(report.webgl2, true, "WebGL 2 context was not created");
    assert.equal(report.hover, true, "hover hit-testing never matched a node");
    assert.match(report.opened ?? "", /^notes\/Note\d+\.md$/);
    assert.match(report.status, /400 \/ 400 nodes/);
    assert.equal(report.hint, "", "hint should clear once the graph arrives");
    assert.equal(report.settingsPanel, true, "settings panel was not created");
    assert.ok(report.sliders >= 8, `expected force/display sliders, got ${report.sliders}`);
  } finally {
    close();
    await fs.rm(profile, { recursive: true, force: true });
  }
});

test("webview paints the graph", { skip, timeout: 120_000 }, async () => {
  const { port, close } = await serve();
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "cg-chrome-"));
  const shot = path.join(profile, "graph.png");
  try {
    await runChrome(
      [`--screenshot=${shot}`, `http://127.0.0.1:${port}/test/harness/harness.html`],
      profile,
      { waitForFile: shot },
    );
    // Give Chrome a moment to finish flushing the PNG it just started writing.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const image = decodePng(await fs.readFile(shot));
    assert.equal(image.width, WIDTH);
    assert.equal(image.height, HEIGHT);

    // Regression guard: when every node starts stacked on the origin the canvas comes out blank.
    const background = pixelAt(image, 4, 4);
    let painted = 0;
    for (let y = 0; y < image.height; y += 2) {
      for (let x = 0; x < image.width; x += 2) {
        const pixel = pixelAt(image, x, y);
        if (
          Math.abs(pixel[0] - background[0]) +
            Math.abs(pixel[1] - background[1]) +
            Math.abs(pixel[2] - background[2]) >
          24
        ) {
          painted++;
        }
      }
    }
    assert.ok(painted > 2000, `graph did not paint (only ${painted} differing samples)`);

    // Painted content must be spread across the canvas, not a dot in one corner.
    const columns = new Set<number>();
    const rows = new Set<number>();
    for (let y = 0; y < image.height; y += 4) {
      for (let x = 0; x < image.width; x += 4) {
        const pixel = pixelAt(image, x, y);
        if (
          Math.abs(pixel[0] - background[0]) +
            Math.abs(pixel[1] - background[1]) +
            Math.abs(pixel[2] - background[2]) >
          24
        ) {
          columns.add(x >> 5);
          rows.add(y >> 5);
        }
      }
    }
    assert.ok(
      columns.size > 6 && rows.size > 6,
      `graph is not spread out (${columns.size}x${rows.size} blocks)`,
    );
  } finally {
    close();
    await fs.rm(profile, { recursive: true, force: true });
  }
});

interface Png {
  width: number;
  height: number;
  channels: number;
  data: Buffer;
}

function pixelAt(image: Png, x: number, y: number): [number, number, number] {
  const at = y * image.width * image.channels + x * image.channels;
  return [image.data[at], image.data[at + 1], image.data[at + 2]];
}

/** Minimal PNG reader: 8-bit truecolour, no interlacing — enough for Chrome screenshots. */
function decodePng(buffer: Buffer): Png {
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 4;
  const idat: Buffer[] = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const depth = body[8];
      const colorType = body[9];
      const interlace = body[12];
      assert.equal(depth, 8, "unsupported PNG bit depth");
      assert.equal(interlace, 0, "interlaced PNG not supported");
      channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
      assert.ok(channels > 0, `unsupported PNG colour type ${colorType}`);
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const target = y * stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? out[target + i - channels] : 0;
      const up = y > 0 ? out[target - stride + i] : 0;
      const upLeft = y > 0 && i >= channels ? out[target - stride + i - channels] : 0;
      let value = line[i];
      switch (filter) {
        case 1:
          value += left;
          break;
        case 2:
          value += up;
          break;
        case 3:
          value += (left + up) >> 1;
          break;
        case 4:
          value += paeth(left, up, upLeft);
          break;
        default:
          break;
      }
      out[target + i] = value & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
