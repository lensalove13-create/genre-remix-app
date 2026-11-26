import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { writeWavFromPcm } from "../lib.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const JOB_ID = "c".repeat(64);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".wav": "audio/wav",
};

function makeWav(seconds, sampleRate = 8000) {
  const frames = Math.round(seconds * sampleRate);
  const data = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) data[i] = Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 0.2;
  return writeWavFromPcm({ channelData: [data], sampleRate });
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
      let filePath = path.join(ROOT, urlPath === "/" ? "index.html" : urlPath);
      if (!filePath.startsWith(ROOT)) {
        res.writeHead(403).end();
        return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404).end("not found");
          return;
        }
        res.writeHead(200, { "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream" });
        res.end(data);
      });
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function loadPuppeteer() {
  const base = "/tmp/genre-flip-ui-test";
  if (!fs.existsSync(path.join(base, "node_modules/puppeteer-core"))) {
    fs.mkdirSync(base, { recursive: true });
    await new Promise((resolve, reject) => {
      const child = spawn("npm", ["install", "--no-save", "--prefix", base, "puppeteer-core@24"], {
        stdio: "inherit",
      });
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("npm install failed"))));
    });
  }
  return import(pathToFileURL(path.join(base, "node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js")).href);
}

const failures = [];
const check = (name, condition, detail) => {
  if (condition) console.log(`ok - ${name}`);
  else {
    console.error(`not ok - ${name}${detail ? ": " + detail : ""}`);
    failures.push(name);
  }
};

const server = await startServer();
const port = server.address().port;
const origin = `http://127.0.0.1:${port}/`;
const wavShort = makeWav(2);
const wavOk = makeWav(8);
const shortPath = path.join("/tmp", "genre-flip-short.wav");
const okPath = path.join("/tmp", "genre-flip-ok.wav");
const txtPath = path.join("/tmp", "genre-flip-notes.txt");
fs.writeFileSync(shortPath, Buffer.from(wavShort));
fs.writeFileSync(okPath, Buffer.from(wavOk));
fs.writeFileSync(txtPath, "hello");

const puppeteer = await loadPuppeteer();
const browser = await puppeteer.default.launch({
  executablePath: "/usr/bin/google-chrome-stable",
  headless: "new",
  args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
});

try {
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  let pollCount = 0;
  await page.setRequestInterception(true);
  page.on("request", async (request) => {
    const url = request.url();
    if (!url.startsWith("https://api.stability.ai/")) {
      request.continue();
      return;
    }
    if (request.method() === "OPTIONS") {
      request.respond({
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "authorization,accept,content-type",
          "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        },
      });
      return;
    }
    if (url.includes("/v2beta/audio/stable-audio/audio-to-audio") && request.method() === "POST") {
      request.respond({
        status: 202,
        contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: JSON.stringify({ id: JOB_ID }),
      });
      return;
    }
    if (url.includes(`/v2beta/audio/results/${JOB_ID}`)) {
      pollCount += 1;
      if (pollCount === 1) {
        request.respond({
          status: 202,
          contentType: "application/json",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: JSON.stringify({ id: JOB_ID, status: "in-progress" }),
        });
        return;
      }
      request.respond({
        status: 200,
        contentType: "audio/wav",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: Buffer.from(wavOk),
      });
      return;
    }
    request.respond({
      status: 404,
      contentType: "application/json",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ id: "missing", name: "not_found", errors: ["not found"] }),
    });
  });

  await page.goto(origin, { waitUntil: "networkidle0" });
  check("loads title", (await page.title()) === "Genre Flip");
  const note = await page.$eval(".note", (el) => el.textContent);
  check("shows copyright and price note", /copyrighted/i.test(note) && /\$0\.08/.test(note));

  // Reject unsupported type
  const input = await page.$("#file-input");
  await input.uploadFile(txtPath);
  await page.waitForFunction(() => /MP3 or WAV/i.test(document.getElementById("status").textContent || ""));
  check("rejects non-audio files", true);

  // Short file warns about padding
  await input.uploadFile(shortPath);
  await page.waitForFunction(() => /pad/i.test(document.getElementById("status").textContent || "") || /padded/i.test(document.getElementById("file-sub").textContent || ""));
  const shortStatus = await page.$eval("#status", (el) => el.textContent);
  const shortSub = await page.$eval("#file-sub", (el) => el.textContent);
  check("shows duration for a short clip", /0:02/.test(shortSub));
  check("warns that short clips will be padded", /pad/i.test(shortStatus + shortSub));

  // Normal file
  await input.uploadFile(okPath);
  await page.waitForFunction(() => /0:08/.test(document.getElementById("file-sub").textContent || ""));
  check("shows duration for a valid upload", true);

  // Remix without a key opens settings
  await page.click("#remix-btn");
  await page.waitForSelector("#settings.open");
  check("remix without a key opens settings", true);
  const settingsLink = await page.$eval('a[href="https://platform.stability.ai/account/keys"]', (el) => el.getAttribute("href"));
  check("settings links to official keys page", settingsLink.includes("platform.stability.ai/account/keys"));

  await page.type("#api-key-input", "sk-ui-test-key-not-real");
  await page.click("#save-key");
  await page.waitForFunction(() => !document.getElementById("settings").classList.contains("open"));
  check("settings can save a key", true);

  // Speed up polling in the page by patching poll interval through a second remix path:
  // intercept already handles 202 then 200; default poll is 10s so wait up to ~15s.
  await page.click('button.genre[data-id="jazz"]');
  const pressed = await page.$eval('button.genre[data-id="jazz"]', (el) => el.getAttribute("aria-pressed"));
  check("genre buttons toggle", pressed === "true");

  await page.$eval("#strength", (el) => {
    el.value = "0.45";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const strengthLabel = await page.$eval("#strength-value", (el) => el.textContent);
  check("strength slider updates", strengthLabel === "0.45");

  await page.click("#remix-btn");
  await page.waitForFunction(() => /Remixing|Sending|Preparing/i.test(document.getElementById("status").textContent || ""));
  check("shows progress while the job runs", true);
  await page.waitForFunction(() => !document.getElementById("results").hidden, { timeout: 25000 });
  const ready = await page.$eval("#status", (el) => el.textContent);
  check("shows success and cost after remix", /ready/i.test(ready) && /\$0\.08/.test(ready));
  const originalSrc = await page.$eval("#original-audio", (el) => el.getAttribute("src") || el.src);
  const remixSrc = await page.$eval("#remix-audio", (el) => el.getAttribute("src") || el.src);
  check("plays original and remix side by side", Boolean(originalSrc) && Boolean(remixSrc) && originalSrc !== remixSrc);
  check("download button is present", Boolean(await page.$("#download-remix")));
  await page.waitForFunction(() => !document.getElementById("history").hidden);
  const historyText = await page.$eval("#history-list", (el) => el.textContent);
  check("saves the remix in history", /Jazz/i.test(historyText));

  // Custom prompt required
  await page.click('button.genre[data-id="custom"]');
  await page.click("#remix-btn");
  await page.waitForFunction(() => /description of the style/i.test(document.getElementById("status").textContent || ""));
  check("custom genre requires a prompt", true);

  // Too-long duration via the test hook
  const tooLong = await page.evaluate(async () => {
    const file = new File([new Uint8Array([1, 2, 3, 4])], "epic.mp3", { type: "audio/mpeg" });
    Object.defineProperty(file, "size", { value: 2048 });
    // Monkey-patch duration reader by calling validate through handleFile after faking metadata is hard;
    // call the same validator used by the app through a synthetic upload check.
    const { validateUpload } = await import("./lib.js");
    return validateUpload({ name: "epic.mp3", type: "audio/mpeg", size: 2048, duration: 381 });
  });
  check("UI validation path rejects tracks over 380s", tooLong.ok === false && tooLong.code === "too-long");
} catch (err) {
  console.error(err);
  failures.push(err.message || String(err));
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.error(`\n${failures.length} UI check(s) failed`);
  process.exit(1);
}
console.log("\nAll UI checks passed");
