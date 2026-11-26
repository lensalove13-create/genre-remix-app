import {
  STORAGE_KEY,
  GENRES,
  MIN_DURATION_SECONDS,
  formatDuration,
  formatBytes,
  validateUpload,
  buildPrompt,
  clampStrength,
  remixDurationSeconds,
  submitAudioToAudio,
  pollAudioResult,
  writeWavFromPcm,
  padChannelData,
} from "./lib.js";
import { listRemixes, saveRemix, deleteRemix } from "./db.js";

const $ = (id) => document.getElementById(id);

const state = {
  file: null,
  duration: 0,
  needsPad: false,
  genreId: "reggae",
  strength: 0.5,
  remixing: false,
  canceled: false,
  originalUrl: null,
  remixUrl: null,
  remixBlob: null,
  historyUrls: [],
};

function getApiKey() {
  try {
    return (localStorage.getItem(STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

function setApiKey(value) {
  try {
    const next = (value || "").trim();
    if (next) localStorage.setItem(STORAGE_KEY, next);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private mode may block storage */
  }
  renderKeyState();
}

function maskKey(key) {
  if (!key) return "";
  if (key.length <= 4) return "••••";
  return `••••${key.slice(-4)}`;
}

function renderKeyState() {
  const key = getApiKey();
  const el = $("key-state");
  if (!el) return;
  el.textContent = key
    ? `A key ending in ${maskKey(key).replace("••••", "")} is saved on this device only.`
    : "No key saved yet. Remixing needs a Stability API key.";
}

function setStatus(message, kind = "") {
  const el = $("status");
  el.hidden = !message;
  el.className = `status${kind ? " " + kind : ""}`;
  el.textContent = message || "";
}

function revoke(url) {
  if (url) URL.revokeObjectURL(url);
}

async function getAudioDuration(file) {
  const url = URL.createObjectURL(file);
  try {
    const duration = await new Promise((resolve, reject) => {
      const audio = document.createElement("audio");
      audio.preload = "metadata";
      audio.onloadedmetadata = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) resolve(audio.duration);
        else reject(new Error("Could not read the length of this file."));
      };
      audio.onerror = () => reject(new Error("This file could not be read as audio."));
      audio.src = url;
    });
    return duration;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function padFileIfNeeded(file, duration) {
  if (!(duration > 0 && duration < MIN_DURATION_SECONDS)) return { file, duration };
  const ctx = new AudioContext();
  try {
    const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
    const channels = [];
    for (let i = 0; i < buffer.numberOfChannels; i += 1) {
      channels.push(buffer.getChannelData(i));
    }
    const padded = padChannelData(channels, buffer.sampleRate, MIN_DURATION_SECONDS);
    const wav = writeWavFromPcm({ channelData: padded, sampleRate: buffer.sampleRate });
    const next = new File([wav], file.name.replace(/\.[^.]+$/, "") + "-padded.wav", { type: "audio/wav" });
    return { file: next, duration: MIN_DURATION_SECONDS };
  } finally {
    await ctx.close();
  }
}

function renderFileCard() {
  const card = $("file-card");
  if (!state.file) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  $("file-name").textContent = state.file.name;
  const bits = [formatDuration(state.duration), formatBytes(state.file.size)];
  if (state.needsPad) bits.push("will be padded to 6 seconds");
  $("file-sub").textContent = bits.filter(Boolean).join(" · ");
}

function renderGenres() {
  const root = $("genres");
  root.innerHTML = "";
  for (const genre of GENRES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "genre";
    btn.dataset.id = genre.id;
    btn.textContent = genre.label;
    btn.setAttribute("aria-pressed", String(genre.id === state.genreId));
    btn.addEventListener("click", () => {
      state.genreId = genre.id;
      renderGenres();
      $("custom-wrap").hidden = genre.id !== "custom";
      if (genre.id === "custom") $("custom-prompt").focus();
    });
    root.appendChild(btn);
  }
  $("custom-wrap").hidden = state.genreId !== "custom";
}

function updateStrengthLabel() {
  $("strength-value").textContent = Number(state.strength).toFixed(2);
}

async function handleFile(file) {
  if (!file) return;
  const durationProbe = { name: file.name, type: file.type, size: file.size };
  const early = validateUpload(durationProbe);
  if (!early.ok) {
    setStatus(early.message, "error");
    return;
  }
  let duration;
  try {
    duration = await getAudioDuration(file);
  } catch (err) {
    setStatus(err.message || "This file could not be read as audio.", "error");
    return;
  }
  const result = validateUpload({ ...durationProbe, duration });
  if (!result.ok) {
    setStatus(result.message, "error");
    return;
  }
  state.file = file;
  state.duration = duration;
  state.needsPad = Boolean(result.needsPad);
  renderFileCard();
  setStatus(result.needsPad ? result.message : "", result.needsPad ? "" : "");
}

function currentPrompt() {
  return buildPrompt(state.genreId, $("custom-prompt").value);
}

function genreLabel() {
  return (GENRES.find((g) => g.id === state.genreId) || { label: "Custom" }).label;
}

function showResults(originalFile, remixBlob, meta) {
  revoke(state.originalUrl);
  revoke(state.remixUrl);
  state.originalUrl = URL.createObjectURL(originalFile);
  state.remixUrl = URL.createObjectURL(remixBlob);
  state.remixBlob = remixBlob;
  $("results").hidden = false;
  $("original-audio").src = state.originalUrl;
  $("remix-audio").src = state.remixUrl;
  $("original-caption").textContent = `${originalFile.name} · ${formatDuration(meta.duration)}`;
  $("remix-caption").textContent = `${meta.genreLabel} · strength ${Number(meta.strength).toFixed(2)}`;
  const ext = (remixBlob.type || "").includes("wav") ? "wav" : "mp3";
  const base = (originalFile.name || "song").replace(/\.[^.]+$/, "");
  $("download-remix").dataset.filename = `genre-flip-${meta.genreId || "remix"}-${base}.${ext}`;
}

async function refreshHistory() {
  const root = $("history-list");
  for (const url of state.historyUrls) revoke(url);
  state.historyUrls = [];
  const items = await listRemixes();
  $("history").hidden = items.length === 0;
  root.innerHTML = "";
  for (const item of items) {
    const wrap = document.createElement("article");
    wrap.className = "history-item";
    const row = document.createElement("div");
    row.className = "history-row";
    const title = document.createElement("strong");
    title.textContent = `${item.genreLabel || "Remix"} · ${item.originalName || "Untitled"}`;
    const when = document.createElement("span");
    when.textContent = item.createdAt ? new Date(item.createdAt).toLocaleString() : "";
    row.append(title, when);
    const sub = document.createElement("div");
    sub.className = "sub";
    sub.textContent = `${formatDuration(item.duration)} · strength ${Number(item.strength).toFixed(2)}`;
    wrap.append(row, sub);
    if (item.remixBlob) {
      const audio = document.createElement("audio");
      audio.controls = true;
      const url = URL.createObjectURL(item.remixBlob);
      state.historyUrls.push(url);
      audio.src = url;
      wrap.append(audio);
      const dl = document.createElement("button");
      dl.type = "button";
      dl.textContent = "Download this remix";
      dl.addEventListener("click", () => downloadBlob(item.remixBlob, item.filename || "genre-flip-remix.mp3"));
      wrap.append(dl);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove from history";
    remove.addEventListener("click", async () => {
      await deleteRemix(item.id);
      await refreshHistory();
    });
    wrap.append(remove);
    root.append(wrap);
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function remix() {
  if (state.remixing) return;
  if (!state.file) {
    setStatus("Choose an MP3 or WAV file first.", "error");
    return;
  }
  const key = getApiKey();
  if (!key) {
    setStatus("Add your Stability API key in Settings first. It stays on this device.", "error");
    openSettings();
    return;
  }
  const prompt = currentPrompt();
  if (!prompt) {
    setStatus("Choose a genre, or write a short description of the style you want.", "error");
    return;
  }

  state.remixing = true;
  state.canceled = false;
  $("remix-btn").disabled = true;
  const started = Date.now();
  const tick = (label) => {
    const seconds = Math.floor((Date.now() - started) / 1000);
    setStatus(`${label} ${seconds}s so far. This often takes about a minute.`, "busy");
  };

  try {
    tick("Preparing your track…");
    const prepared = await padFileIfNeeded(state.file, state.duration);
    tick("Sending your track…");
    const id = await submitAudioToAudio({
      apiKey: key,
      audioFile: prepared.file,
      prompt,
      strength: state.strength,
      duration: remixDurationSeconds(prepared.duration),
      outputFormat: "mp3",
    });
    tick("Remixing…");
    const result = await pollAudioResult({
      apiKey: key,
      generationId: id,
      onTick: () => tick("Remixing… still working,"),
      shouldCancel: () => state.canceled,
    });
    const remixBlob = new Blob([result.buffer], { type: result.type || "audio/mpeg" });
    const meta = {
      duration: prepared.duration,
      genreLabel: genreLabel(),
      genreId: state.genreId,
      strength: state.strength,
    };
    showResults(state.file, remixBlob, meta);
    const ext = (remixBlob.type || "").includes("wav") ? "wav" : "mp3";
    const filename = `genre-flip-${state.genreId}-${(state.file.name || "song").replace(/\.[^.]+$/, "")}.${ext}`;
    try {
      await saveRemix({
        id: result.generationId || `${Date.now()}`,
        createdAt: Date.now(),
        originalName: state.file.name,
        genreId: state.genreId,
        genreLabel: genreLabel(),
        prompt,
        strength: state.strength,
        duration: prepared.duration,
        remixBlob,
        filename,
      });
      await refreshHistory();
    } catch {
      /* quota issues shouldn't fail the remix itself */
    }
    setStatus("Your remix is ready. This one cost about $0.08 in Stability credits.", "ok");
  } catch (err) {
    setStatus(err.message || "Remix failed. Please try again.", "error");
  } finally {
    state.remixing = false;
    $("remix-btn").disabled = false;
  }
}

function openSettings() {
  $("settings").classList.add("open");
  $("api-key-input").value = getApiKey();
  renderKeyState();
  $("api-key-input").focus();
}

function closeSettings() {
  $("settings").classList.remove("open");
  $("api-key-input").value = "";
}

function bindUi() {
  renderGenres();
  renderKeyState();
  updateStrengthLabel();

  $("file-input").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    handleFile(file);
  });

  const drop = $("dropzone");
  drop.addEventListener("dragover", (event) => {
    event.preventDefault();
    drop.classList.add("drag");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("drag"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("drag");
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    handleFile(file);
  });
  $("choose-file").addEventListener("click", () => $("file-input").click());
  $("clear-file").addEventListener("click", () => {
    state.file = null;
    state.duration = 0;
    state.needsPad = false;
    $("file-input").value = "";
    renderFileCard();
  });

  $("strength").addEventListener("input", (event) => {
    state.strength = clampStrength(event.target.value);
    updateStrengthLabel();
  });

  $("remix-btn").addEventListener("click", remix);
  $("open-settings").addEventListener("click", openSettings);
  $("close-settings").addEventListener("click", closeSettings);
  $("settings").addEventListener("click", (event) => {
    if (event.target === $("settings")) closeSettings();
  });
  $("save-key").addEventListener("click", () => {
    setApiKey($("api-key-input").value);
    closeSettings();
    setStatus("Your API key is saved on this device only. It was not uploaded to GitHub or this app's files.", "ok");
  });
  $("remove-key").addEventListener("click", () => {
    setApiKey("");
    $("api-key-input").value = "";
    setStatus("The saved key was removed from this device.", "ok");
  });
  $("toggle-key").addEventListener("click", () => {
    const input = $("api-key-input");
    const hidden = input.type === "password";
    input.type = hidden ? "text" : "password";
    $("toggle-key").textContent = hidden ? "Hide" : "Show";
  });
  $("download-remix").addEventListener("click", () => {
    if (!state.remixBlob) return;
    downloadBlob(state.remixBlob, $("download-remix").dataset.filename || "genre-flip-remix.mp3");
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    $("install-hint").classList.add("show");
    $("install-hint").hidden = false;
    $("install-btn").onclick = async () => {
      event.prompt();
      $("install-hint").classList.remove("show");
    };
  });

  refreshHistory().catch(() => {});
}

bindUi();

export const __test__ = {
  get state() {
    return state;
  },
  handleFile,
  remix,
  getApiKey,
  setApiKey,
  currentPrompt,
};
