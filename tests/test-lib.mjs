import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_DURATION_SECONDS,
  MAX_FILE_BYTES,
  MIN_DURATION_SECONDS,
  API_SUBMIT_URL,
  API_RESULTS_URL,
  formatDuration,
  validateUpload,
  isSupportedAudioFile,
  buildPrompt,
  clampStrength,
  remixDurationSeconds,
  parseApiErrorPayload,
  submitAudioToAudio,
  pollAudioResult,
  writeWavFromPcm,
  padChannelData,
  getPcmDuration,
} from "../lib.js";

test("formatDuration pads seconds", () => {
  assert.equal(formatDuration(0), "0:00");
  assert.equal(formatDuration(65), "1:05");
  assert.equal(formatDuration(380), "6:20");
});

test("file type checks", () => {
  assert.equal(isSupportedAudioFile({ name: "song.mp3", type: "" }), true);
  assert.equal(isSupportedAudioFile({ name: "song.wav", type: "audio/wav" }), true);
  assert.equal(isSupportedAudioFile({ name: "song.m4a", type: "audio/mp4" }), false);
});

test("validateUpload rejects missing, wrong type, oversized, and too long files", () => {
  assert.equal(validateUpload(null).ok, false);
  assert.equal(validateUpload({ name: "notes.txt", size: 10, duration: 10 }).code, "type");
  assert.equal(validateUpload({ name: "big.mp3", size: MAX_FILE_BYTES + 1, duration: 10 }).code, "size");
  assert.equal(
    validateUpload({ name: "long.mp3", size: 1000, duration: MAX_DURATION_SECONDS + 1 }).code,
    "too-long"
  );
});

test("validateUpload warns and asks to pad short clips", () => {
  const result = validateUpload({ name: "clip.wav", size: 1000, duration: 3.2 });
  assert.equal(result.ok, true);
  assert.equal(result.needsPad, true);
  assert.equal(result.code, "too-short");
});

test("validateUpload accepts a normal track", () => {
  const result = validateUpload({ name: "demo.mp3", size: 1_000_000, duration: 180 });
  assert.equal(result.ok, true);
  assert.equal(result.needsPad, false);
});

test("prompts and strength helpers", () => {
  assert.match(buildPrompt("reggae", ""), /reggae/i);
  assert.equal(buildPrompt("custom", "  dreamy bossa  "), "dreamy bossa");
  assert.equal(clampStrength(-1), 0);
  assert.equal(clampStrength(2), 1);
  assert.equal(clampStrength("0.5"), 0.5);
  assert.equal(remixDurationSeconds(3), MIN_DURATION_SECONDS);
  assert.equal(remixDurationSeconds(400), MAX_DURATION_SECONDS);
  assert.equal(remixDurationSeconds(42.2), 42.2);
});

test("copyright and auth errors are explained clearly", () => {
  const copy = parseApiErrorPayload(
    {
      name: "copyrighted_content",
      errors: ["Our system has detected the presence of copyrighted content in your audio."],
    },
    400
  );
  assert.equal(copy.code, "copyright");
  assert.match(copy.message, /not billed/i);

  const auth = parseApiErrorPayload({ name: "unauthorized", errors: ["invalid api key"] }, 401);
  assert.equal(auth.code, "auth");
});

test("writeWavFromPcm and padChannelData produce a longer buffer", () => {
  const sampleRate = 8000;
  const short = [new Float32Array(8000)]; // 1 second
  const padded = padChannelData(short, sampleRate, 6);
  assert.equal(getPcmDuration(padded, sampleRate), 6);
  const wav = writeWavFromPcm({ channelData: padded, sampleRate });
  assert.equal(wav.byteLength, 44 + 6 * 8000 * 2);
  const view = new DataView(wav);
  assert.equal(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)), "RIFF");
});

test("submitAudioToAudio posts official multipart fields and returns the job id", async () => {
  const calls = [];
  const file = new File([new Uint8Array([1, 2, 3])], "demo.mp3", { type: "audio/mpeg" });
  const id = "a".repeat(64);
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    assert.equal(url, API_SUBMIT_URL);
    assert.equal(options.headers.Authorization, "Bearer sk-test");
    assert.equal(options.headers.Accept, "application/json");
    const body = options.body;
    assert.equal(body.get("prompt").includes("reggae") || body.get("prompt").length > 0, true);
    assert.equal(body.get("model"), "stable-audio-3");
    assert.equal(body.get("output_format"), "mp3");
    assert.equal(body.get("strength"), "0.5");
    assert.equal(body.get("duration"), "12");
    assert.ok(body.get("audio"));
    return {
      status: 202,
      json: async () => ({ id }),
    };
  };

  const got = await submitAudioToAudio({
    apiKey: "sk-test",
    audioFile: file,
    prompt: "A full reggae song arrangement",
    strength: 0.5,
    duration: 12,
    fetchImpl,
  });
  assert.equal(got, id);
  assert.equal(calls.length, 1);
});

test("submitAudioToAudio maps a copyright rejection", async () => {
  const fetchImpl = async () => ({
    status: 400,
    text: async () =>
      JSON.stringify({
        id: "abc",
        name: "copyrighted_content",
        errors: ["Our system has detected the presence of copyrighted content in your audio."],
      }),
  });
  await assert.rejects(
    () =>
      submitAudioToAudio({
        apiKey: "sk-test",
        audioFile: new File([new Uint8Array([1])], "hit.mp3", { type: "audio/mpeg" }),
        prompt: "jazz",
        strength: 0.4,
        duration: 20,
        fetchImpl,
      }),
    (err) => err.code === "copyright" && /not billed/i.test(err.message)
  );
});

test("submitAudioToAudio refuses to run without a key or prompt", async () => {
  const file = new File([new Uint8Array([1])], "demo.mp3", { type: "audio/mpeg" });
  await assert.rejects(
    () => submitAudioToAudio({ apiKey: "", audioFile: file, prompt: "jazz", duration: 10, fetchImpl: async () => {} }),
    (err) => err.code === "missing-key"
  );
  await assert.rejects(
    () => submitAudioToAudio({ apiKey: "sk-test", audioFile: file, prompt: "  ", duration: 10, fetchImpl: async () => {} }),
    (err) => err.code === "missing-prompt"
  );
});

test("pollAudioResult waits through 202 then returns audio bytes", async () => {
  let gets = 0;
  const id = "b".repeat(64);
  const audioBytes = new Uint8Array([82, 73, 70, 70]).buffer;
  const fetchImpl = async (url) => {
    gets += 1;
    assert.equal(url, `${API_RESULTS_URL}${id}`);
    if (gets === 1) {
      return { status: 202, json: async () => ({ id, status: "in-progress" }) };
    }
    return {
      status: 200,
      arrayBuffer: async () => audioBytes,
      headers: { get: () => "audio/mpeg" },
    };
  };
  const sleeps = [];
  const result = await pollAudioResult({
    apiKey: "sk-test",
    generationId: id,
    fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    intervalMs: 10,
  });
  assert.equal(gets, 2);
  assert.deepEqual(sleeps, [10]);
  assert.equal(result.generationId, id);
  assert.equal(result.type, "audio/mpeg");
  assert.equal(result.buffer.byteLength, 4);
});
