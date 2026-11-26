/**
 * Genre Flip — shared helpers and Stability Audio-to-Audio client.
 * Official API: https://docs.stability.ai/api-reference/stable-audio/audio-to-audio
 */

export const STORAGE_KEY = "genreFlip.stabilityApiKey";
export const MAX_DURATION_SECONDS = 380;
export const MIN_DURATION_SECONDS = 6;
export const MAX_FILE_BYTES = 90 * 1024 * 1024; // stay under the API's 100 MB request cap
export const POLL_INTERVAL_MS = 10_000;
export const API_SUBMIT_URL = "https://api.stability.ai/v2beta/audio/stable-audio/audio-to-audio";
export const API_RESULTS_URL = "https://api.stability.ai/v2beta/audio/results/";

export const GENRES = [
  {
    id: "reggae",
    label: "Reggae",
    prompt:
      "A full reggae song arrangement with offbeat ska guitar skanks, deep dub bass, rimshot drums, warm organ, and a laid-back island groove",
  },
  {
    id: "lofi",
    label: "Lo-fi",
    prompt:
      "A mellow lo-fi hip hop instrumental with dusty vinyl crackle, warm Rhodes piano, relaxed boom-bap drums, and a cozy late-night study vibe",
  },
  {
    id: "jazz",
    label: "Jazz",
    prompt:
      "A live jazz quartet performance with walking bass, brushed drums, expressive saxophone and piano, and a smoky club atmosphere",
  },
  {
    id: "rock",
    label: "Rock",
    prompt:
      "An energetic rock band performance with overdriven electric guitars, punchy drums, driving bass, and arena rock energy",
  },
  {
    id: "edm",
    label: "EDM",
    prompt:
      "A high-energy EDM dance track with big sidechained synths, a four-on-the-floor kick, festival drops, and wide stereo electronic production",
  },
  {
    id: "acoustic",
    label: "Acoustic",
    prompt:
      "An intimate acoustic performance with fingerpicked guitar, soft natural vocals, light percussion, and a warm close-mic folk studio sound",
  },
  {
    id: "hiphop",
    label: "Hip-hop",
    prompt:
      "A modern hip-hop arrangement with punchy 808 bass, crisp snares, rhythmic hi-hats, and a groovy sampled texture",
  },
  {
    id: "afrobeats",
    label: "Afrobeats",
    prompt:
      "An upbeat Afrobeats track with syncopated percussion, a bright guitar ostinato, warm bass, and a danceable West African groove",
  },
  {
    id: "country",
    label: "Country",
    prompt:
      "A contemporary country song with a storyteller vocal, acoustic and electric guitars, pedal steel, and steady train-beat drums",
  },
  {
    id: "classical",
    label: "Classical",
    prompt:
      "A cinematic classical orchestral arrangement with lyrical strings and woodwinds, concert hall reverb, and dramatic dynamics",
  },
  { id: "custom", label: "Custom", prompt: "" },
];

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "Unknown length";
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isSupportedAudioFile(file) {
  if (!file || !file.name) return false;
  const name = file.name.toLowerCase();
  const type = (file.type || "").toLowerCase();
  if (name.endsWith(".mp3") || name.endsWith(".wav")) return true;
  return (
    type === "audio/mpeg" ||
    type === "audio/mp3" ||
    type === "audio/wav" ||
    type === "audio/x-wav" ||
    type === "audio/wave"
  );
}

/**
 * @param {{ name?: string, type?: string, size?: number, duration?: number }} file
 */
export function validateUpload(file) {
  if (!file) {
    return { ok: false, code: "missing", message: "Choose an MP3 or WAV file to remix." };
  }
  if (!isSupportedAudioFile(file)) {
    return {
      ok: false,
      code: "type",
      message: "Please upload an MP3 or WAV file. Other formats are not supported yet.",
    };
  }
  if (Number.isFinite(file.size) && file.size > MAX_FILE_BYTES) {
    return {
      ok: false,
      code: "size",
      message: `That file is ${formatBytes(file.size)}. Please keep uploads under about 90 MB.`,
    };
  }
  if (Number.isFinite(file.duration) && file.duration > MAX_DURATION_SECONDS) {
    return {
      ok: false,
      code: "too-long",
      message: `That track is ${formatDuration(file.duration)} long. The limit is ${formatDuration(MAX_DURATION_SECONDS)} (about 6 minutes 20 seconds).`,
    };
  }
  if (Number.isFinite(file.duration) && file.duration > 0 && file.duration < MIN_DURATION_SECONDS) {
    return {
      ok: true,
      needsPad: true,
      code: "too-short",
      message: `This clip is ${formatDuration(file.duration)}. The service needs at least 6 seconds, so I'll pad the end with silence.`,
    };
  }
  return { ok: true, needsPad: false };
}

export function buildPrompt(genreId, customPrompt) {
  const genre = GENRES.find((g) => g.id === genreId);
  if (!genre) return (customPrompt || "").trim();
  if (genre.id === "custom") return (customPrompt || "").trim();
  return genre.prompt;
}

export function clampStrength(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0.5;
  return Math.min(1, Math.max(0, n));
}

export function remixDurationSeconds(duration) {
  if (!Number.isFinite(duration) || duration <= 0) return MIN_DURATION_SECONDS;
  return Math.min(MAX_DURATION_SECONDS, Math.max(MIN_DURATION_SECONDS, duration));
}

export function parseApiErrorPayload(payload, status) {
  if (payload && typeof payload === "object") {
    const name = payload.name || "";
    const errors = Array.isArray(payload.errors) ? payload.errors.filter(Boolean) : [];
    const joined = errors.join(" ");
    if (name === "copyrighted_content" || /copyrighted content/i.test(joined)) {
      return {
        code: "copyright",
        message:
          "This track looks copyrighted, so it was rejected and you were not billed. Please upload a song you made or have the rights to use.",
      };
    }
    if (status === 401 || /unauthorized|invalid api key|unauthenticated/i.test(joined + name)) {
      return {
        code: "auth",
        message: "That API key was not accepted. Open Settings and paste a new key from your Stability account.",
      };
    }
    if (status === 429 || name === "rate_limit_exceeded") {
      return {
        code: "rate-limit",
        message: "The service is asking us to slow down. Please wait a minute and try again.",
      };
    }
    if (status === 403 || name === "content_moderated") {
      return {
        code: "moderated",
        message: "This audio could not be processed under the service's content rules. Try a different track.",
      };
    }
    if (joined) {
      return { code: name || "error", message: joined };
    }
  }
  if (status === 401) {
    return {
      code: "auth",
      message: "That API key was not accepted. Open Settings and paste a new key from your Stability account.",
    };
  }
  if (status === 402) {
    return {
      code: "credits",
      message: "Your Stability account may be out of credits. Add credits at platform.stability.ai, then try again.",
    };
  }
  return {
    code: "error",
    message: status ? `Something went wrong (error ${status}). Please try again in a moment.` : "Something went wrong. Please try again.",
  };
}

async function readErrorResponse(response) {
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text ? { errors: [text] } : null;
  }
  const parsed = parseApiErrorPayload(payload, response.status);
  const err = new Error(parsed.message);
  err.code = parsed.code;
  err.status = response.status;
  err.payload = payload;
  return err;
}

export async function submitAudioToAudio({
  apiKey,
  audioFile,
  prompt,
  strength,
  duration,
  outputFormat = "mp3",
  fetchImpl = fetch,
}) {
  const key = (apiKey || "").trim();
  if (!key) {
    const err = new Error("Add your Stability API key in Settings before remixing.");
    err.code = "missing-key";
    throw err;
  }
  const cleanPrompt = (prompt || "").trim();
  if (!cleanPrompt) {
    const err = new Error("Choose a genre, or write a short description of the style you want.");
    err.code = "missing-prompt";
    throw err;
  }

  const body = new FormData();
  body.set("prompt", cleanPrompt);
  body.set("model", "stable-audio-3");
  body.set("output_format", outputFormat === "wav" ? "wav" : "mp3");
  body.set("strength", String(clampStrength(strength)));
  body.set("duration", String(remixDurationSeconds(duration)));
  body.set("audio", audioFile, audioFile.name || "input.mp3");

  const response = await fetchImpl(API_SUBMIT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: "application/json",
    },
    body,
  });

  if (response.status !== 202) {
    throw await readErrorResponse(response);
  }
  const data = await response.json();
  if (!data || !data.id) {
    const err = new Error("The remix started, but no job id came back. Please try again.");
    err.code = "missing-id";
    throw err;
  }
  return data.id;
}

export async function pollAudioResult({
  apiKey,
  generationId,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  intervalMs = POLL_INTERVAL_MS,
  shouldCancel,
  onTick,
  maxAttempts = 60,
}) {
  const key = (apiKey || "").trim();
  const url = `${API_RESULTS_URL}${generationId}`;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (shouldCancel && shouldCancel()) {
      const err = new Error("Remix canceled.");
      err.code = "canceled";
      throw err;
    }
    if (onTick) onTick({ attempt, generationId });

    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "audio/*",
      },
    });

    if (response.status === 202) {
      await sleep(intervalMs);
      continue;
    }
    if (response.status === 200) {
      const buffer = await response.arrayBuffer();
      const type = response.headers.get("content-type") || "audio/mpeg";
      return { buffer, type, generationId };
    }
    throw await readErrorResponse(response);
  }

  const err = new Error("This remix is taking longer than expected. Please try again in a little while.");
  err.code = "timeout";
  throw err;
}

export function writeWavFromPcm({ channelData, sampleRate }) {
  const channels = channelData.length;
  const length = channelData[0].length;
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeString = (offset, string) => {
    for (let i = 0; i < string.length; i += 1) view.setUint8(offset + i, string.charCodeAt(i));
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i += 1) {
    for (let c = 0; c < channels; c += 1) {
      const sample = Math.max(-1, Math.min(1, channelData[c][i] || 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return buffer;
}

export function padChannelData(channelData, sampleRate, minSeconds) {
  const current = channelData[0].length;
  const needed = Math.ceil(minSeconds * sampleRate);
  if (current >= needed) return channelData;
  return channelData.map((channel) => {
    const next = new Float32Array(needed);
    next.set(channel);
    return next;
  });
}

export function getPcmDuration(channelData, sampleRate) {
  if (!channelData || !channelData[0] || !sampleRate) return 0;
  return channelData[0].length / sampleRate;
}
