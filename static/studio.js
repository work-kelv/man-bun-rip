/* Stem Studio: split a song into stems, then mute/solo, loop, change key/speed and export. */
(() => {
  "use strict";

  const MBR = window.MBR;
  const api = MBR.api;
  const $ = (sel, root = document) => root.querySelector(sel);

  const STEMS = ["bass", "drums", "vocals", "other"];
  const STEM_LABELS = { bass: "Bass", drums: "Drums", vocals: "Vocals", other: "Everything else" };
  const NOTES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
  const PRESETS = [
    { id: "full", label: "Full mix", muted: [] },
    { id: "nobass", label: "No bass", hint: "play along", muted: ["bass"] },
    { id: "bass", label: "Bass only", hint: "learn the part", muted: ["drums", "vocals", "other"] },
    { id: "bassdrums", label: "Bass + drums", muted: ["vocals", "other"] },
    { id: "drums", label: "Drums only", muted: ["bass", "vocals", "other"] },
  ];
  const RULER = 34;        // px, height of the time/bar ruler at the top of the canvas
  const TEMPO_INK = "#8B5CF6";  // tempo-map labels on the ruler
  const LEAD = 0.06;       // s, how far ahead playback changes are scheduled so all stems switch together
  const FINISHED = ["done", "error", "cancelled"];

  // ------------------------------------------------------------------ small helpers
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "dataset") Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  function fmtTime(sec, tenths = false) {
    sec = Math.max(0, sec || 0);
    const m = Math.floor(sec / 60);
    const s = sec - m * 60;
    if (!tenths) return `${m}:${String(Math.floor(s)).padStart(2, "0")}`;
    const whole = Math.floor(s);
    return `${m}:${String(whole).padStart(2, "0")}.${Math.floor((s - whole) * 10)}`;
  }
  function fmtSize(bytes) {
    if (!bytes) return "";
    return bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
  }
  function fmtEta(sec) {
    if (sec == null) return "";
    if (sec < 45) return "less than a minute left";
    const min = Math.round(sec / 60);
    return `about ${min} min left`;
  }
  const keyText = (k) => (k && k.tonic ? `${k.tonic} ${k.mode}` : null);
  function shiftKey(k, st) {
    if (!k || !k.tonic) return null;
    return { tonic: NOTES[(NOTES.indexOf(k.tonic) + st + 120) % 12], mode: k.mode };
  }
  const relativeOf = (k) => (k.mode === "major"
    ? { tonic: NOTES[(NOTES.indexOf(k.tonic) + 9) % 12], mode: "minor" }
    : { tonic: NOTES[(NOTES.indexOf(k.tonic) + 3) % 12], mode: "major" });
  const sameKey = (a, b) => !!a && !!b && a.tonic === b.tonic && a.mode === b.mode;
  const stLabel = (st) => (st > 0 ? `+${st}` : String(st));
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  function isTyping(target) {
    return target && (target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName));
  }

  // ------------------------------------------------------------------ elements
  const els = {
    app: $("#app"),
    tabFind: $("#tab-find"),
    tabStudio: $("#tab-studio"),
    dot: $("#studio-dot"),
    viewFind: $("#view-find"),
    viewStudio: $("#view-studio"),
    notice: $("#st-notice"),
    home: $("#st-home"),
    setup: $("#st-setup"),
    drop: $("#st-drop"),
    open: $("#st-open"),
    songs: $("#st-songs"),
    songsMeta: $("#st-songs-meta"),
    empty: $("#st-empty"),
    session: $("#st-session"),
    back: $("#st-back"),
    title: $("#st-title"),
    subtitle: $("#st-subtitle"),
    factKey: $("#fact-key"),
    factTempo: $("#fact-tempo"),
    presets: $("#st-presets"),
    loading: $("#st-loading"),
    loadingText: $("#st-loading-text"),
    tracks: $("#st-tracks"),
    canvas: $("#st-canvas"),
    rulerMode: $("#st-ruler-mode"),
    transport: $("#st-transport"),
    play: $("#tp-play"),
    backBtn: $("#tp-back"),
    fwdBtn: $("#tp-fwd"),
    pos: $("#tp-pos"),
    bar: $("#tp-bar"),
    startBtn: $("#tp-start"),
    dur: $("#tp-dur"),
    loopA: $("#loop-a"),
    loopB: $("#loop-b"),
    loopOn: $("#loop-on"),
    loopRange: $("#loop-range"),
    loopClear: $("#loop-clear"),
    keyDown: $("#key-down"),
    keyUp: $("#key-up"),
    keyValue: $("#key-value"),
    keyResult: $("#key-result"),
    speed: $("#st-speed"),
    exportBtn: $("#st-export-btn"),
    popover: $("#popover"),
    sheet: $("#export-sheet"),
  };

  const studio = { available: false, status: null, splitFile, open: openSession };
  MBR.studio = studio;

  function notify(message, kind = "error", action = null) {
    if (!message) { els.notice.hidden = true; return; }
    els.notice.replaceChildren(h("span", { text: message }));
    if (action) els.notice.append(h("button", { type: "button", class: "btn btn-ghost btn-sm", text: action.label, onclick: action.run }));
    els.notice.append(h("button", { type: "button", class: "tp-x", "aria-label": "Dismiss", text: "×", onclick: () => notify("") }));
    els.notice.className = `st-notice ${kind}`;
    els.notice.hidden = false;
  }

  // ------------------------------------------------------------------ tabs
  function showTab(name) {
    const on = name === "studio";
    els.tabFind.setAttribute("aria-selected", String(!on));
    els.tabStudio.setAttribute("aria-selected", String(on));
    els.tabFind.tabIndex = on ? -1 : 0;
    els.tabStudio.tabIndex = on ? 0 : -1;
    els.viewFind.hidden = on;
    els.viewStudio.hidden = !on;
    els.app.classList.toggle("studio-mode", on);
    closePopover();
    if (on) {
      els.dot.hidden = true;
      if (!current) refreshList();
      else requestAnimationFrame(() => { layoutCanvas(); draw(); });
    } else if (player) {
      player.pause();
      syncPlayButton();
    }
  }
  els.tabFind.addEventListener("click", () => showTab("find"));
  els.tabStudio.addEventListener("click", () => showTab("studio"));
  for (const tab of [els.tabFind, els.tabStudio]) {
    tab.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const next = tab === els.tabFind ? els.tabStudio : els.tabFind;
      next.focus();
      showTab(next === els.tabStudio ? "studio" : "find");
    });
  }

  // ------------------------------------------------------------------ setup / status
  async function loadStatus() {
    try {
      studio.status = await api("/api/studio/status");
    } catch (err) {
      studio.status = { available: false, reason: err.message };
    }
    studio.available = !!studio.status.available;
    if (studio.status.edition === "basic") document.documentElement.dataset.edition = "basic";
    renderSetup();
  }

  function renderSetup() {
    const s = studio.status;
    els.setup.replaceChildren();
    els.drop.classList.toggle("disabled", !s.available);
    els.open.disabled = !s.available;
    if (!s.available) {
      els.setup.append(
        h("strong", { text: "Stem Studio isn't set up on this computer." }),
        h("p", { text: s.reason || "The separation engine isn't installed." }),
      );
      els.setup.className = "st-setup warn";
      els.setup.hidden = false;
    } else if (!s.model_ready) {
      els.setup.append(
        h("strong", { text: "First time here?" }),
        h("p", { text: `The first song you split downloads the separation model (about ${s.model_size_mb} MB, once). After that it works offline. A typical song takes a minute or two; close other big apps while it splits.` }),
      );
      els.setup.className = "st-setup";
      els.setup.hidden = false;
    } else {
      els.setup.hidden = true;
    }
  }

  // ------------------------------------------------------------------ home: songs list
  const streams = new Map();   // session id -> EventSource
  let pendingOpen = null;      // the song the user just added; open it when it's ready
  let deleteArmed = null;

  async function refreshList() {
    if (!studio.available) { renderSongs([]); return; }
    try {
      const { songs } = await api("/api/stems");
      renderSongs(songs);
    } catch (err) {
      notify(err.message);
    }
  }

  function renderSongs(songs) {
    els.songs.replaceChildren(...songs.map(songItem));
    els.empty.hidden = songs.length > 0;
    const total = songs.reduce((n, s) => n + (s.size_bytes || 0), 0);
    els.songsMeta.textContent = songs.length ? `${songs.length} song${songs.length === 1 ? "" : "s"} · ${fmtSize(total)}` : "";
    for (const s of songs) if (!FINISHED.includes(s.status)) watch(s.id);
  }

  function songItem(song) {
    const li = h("li", { class: "st-song", dataset: { id: song.id, status: song.status } });
    const main = h("div", { class: "st-song-main" },
      h("div", { class: "st-song-title", text: song.title, title: song.title }),
      h("div", { class: "st-song-meta" }));
    const actions = h("div", { class: "st-song-actions" });
    li.append(h("div", { class: "st-song-icon", "aria-hidden": "true" }, ...STEMS.map((s) => h("i", { class: `lane-${s}` }))), main, actions);

    const meta = $(".st-song-meta", main);
    if (song.status === "done") {
      const key = (song.confirmed && song.confirmed.key) || (song.analysis && song.analysis.key);
      const bpm = (song.confirmed && song.confirmed.tempo) || (song.analysis && song.analysis.tempo && song.analysis.tempo.bpm);
      meta.textContent = [fmtTime(song.duration), keyText(key), bpm ? `${Math.round(bpm)} BPM` : null, fmtSize(song.size_bytes)]
        .filter(Boolean).join(" · ");
      li.classList.add("clickable");
      li.addEventListener("click", (e) => { if (!e.target.closest("button")) openSession(song.id); });
      actions.append(h("button", { type: "button", class: "btn btn-primary btn-sm", text: "Open", onclick: () => openSession(song.id) }));
    } else if (song.status === "error" || song.status === "cancelled") {
      meta.textContent = song.status === "error" ? (song.error || "Splitting failed.") : "Cancelled";
      meta.classList.toggle("err", song.status === "error");
      actions.append(h("button", { type: "button", class: "btn btn-ghost btn-sm", text: "Try again", onclick: () => retry(song.id) }));
    } else {
      main.append(h("div", { class: "bar indeterminate" }, h("span")));
      actions.append(h("button", { type: "button", class: "btn btn-ghost btn-sm", text: "Cancel", onclick: (e) => cancelSplit(song.id, e.currentTarget) }));
      paintProgress(li, song.job || { status: song.status, stage: "queued" });
    }
    if (FINISHED.includes(song.status)) {
      const del = h("button", { type: "button", class: "btn btn-link btn-sm st-del", text: "Delete", title: "Delete the split tracks for this song" });
      del.addEventListener("click", () => {
        if (deleteArmed !== del) {
          if (deleteArmed) { deleteArmed.textContent = "Delete"; deleteArmed.classList.remove("armed"); }
          deleteArmed = del;
          del.textContent = "Delete for good?";
          del.classList.add("armed");
          setTimeout(() => { if (deleteArmed === del) { del.textContent = "Delete"; del.classList.remove("armed"); deleteArmed = null; } }, 4000);
          return;
        }
        deleteArmed = null;
        removeSong(song.id);
      });
      actions.append(del);
    }
    return li;
  }

  function stageText(snap) {
    switch (snap.stage) {
      case "queued": return "Waiting for the song before it…";
      case "decode": return "Reading the song…";
      case "model": return snap.downloading_model
        ? `Downloading the separation model (first time only, about ${studio.status.model_size_mb || 160} MB)…`
        : "Getting the separation model ready…";
      case "split": return `Splitting into bass, drums, vocals and the rest…${snap.fraction ? ` ${Math.round(snap.fraction * 100)}%` : ""}`;
      case "analyse": return "Finding the key and tempo…";
      default: return "Working…";
    }
  }

  function paintProgress(li, snap) {
    const meta = $(".st-song-meta", li);
    const bar = $(".bar", li);
    if (!meta || !bar) return;
    const eta = snap.stage === "split" ? fmtEta(snap.eta) : "";
    meta.textContent = stageText(snap) + (eta ? ` · ${eta}` : "");
    const determinate = snap.stage === "split" && snap.fraction > 0;
    bar.classList.toggle("indeterminate", !determinate);
    $("span", bar).style.width = determinate ? `${Math.round(snap.fraction * 100)}%` : "";
  }

  function watch(id) {
    if (streams.has(id)) return;
    const es = new EventSource(`/api/stems/${id}/progress`);
    streams.set(id, es);
    es.onmessage = (ev) => {
      const snap = JSON.parse(ev.data);
      const li = els.songs.querySelector(`[data-id="${id}"]`);
      if (li) paintProgress(li, snap);
      if (FINISHED.includes(snap.status)) {
        es.close();
        streams.delete(id);
        jobFinished(id, snap);
      }
    };
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) {  // e.g. 404: the job is gone; show the saved state
        streams.delete(id);
        setTimeout(refreshList, 500);
      }
    };
  }

  async function jobFinished(id, snap) {
    await refreshList();
    if (snap.status !== "done") {
      if (snap.status === "error") notify(snap.error || "Splitting failed.");
      if (pendingOpen === id) pendingOpen = null;
      return;
    }
    if (studio.status && !studio.status.model_ready) { studio.status.model_ready = true; renderSetup(); }
    const studioVisible = !els.viewStudio.hidden;
    if (pendingOpen === id && studioVisible && !current) {
      pendingOpen = null;
      openSession(id);
      return;
    }
    const li = els.songs.querySelector(`[data-id="${id}"]`);
    const title = li ? $(".st-song-title", li).textContent : "Your song";
    if (!studioVisible) {
      els.dot.hidden = false;
      MBR.showNotice(`“${title}” is split and ready in Stem Studio.`, "info");
    } else if (!current) {
      notify(`“${title}” is ready.`, "info", { label: "Open", run: () => { notify(""); openSession(id); } });
    }
  }

  async function cancelSplit(id, btn) {
    btn.disabled = true;
    try { await api(`/api/stems/${id}/cancel`, { method: "POST" }); } catch (err) { notify(err.message); btn.disabled = false; }
  }

  async function retry(id) {
    try {
      await api(`/api/stems/${id}/retry`, { method: "POST" });
      pendingOpen = id;
      refreshList();
    } catch (err) { notify(err.message); }
  }

  async function removeSong(id) {
    try {
      await api(`/api/stems/${id}`, { method: "DELETE" });
      try { localStorage.removeItem(`mbr-studio:${id}`); } catch { /* ignore */ }
      refreshList();
    } catch (err) { notify(err.message); }
  }

  // ------------------------------------------------------------------ adding songs
  function afterCreate(data) {
    notify("");
    if (data.status === "done") { openSession(data.id); return; }
    pendingOpen = data.id;
    showHome();
    refreshList();
  }

  async function splitFile(path, title) {
    showTab("studio");
    if (!studio.available) return;
    if (current) closeSession();
    try {
      afterCreate(await api("/api/stems", { method: "POST", body: JSON.stringify({ path, title: title || null }) }));
    } catch (err) { notify(err.message); }
  }

  const filePicker = h("input", { type: "file", accept: "audio/*,video/*,.flac,.aif,.aiff,.opus", hidden: true });
  document.body.append(filePicker);
  filePicker.addEventListener("change", () => {
    if (filePicker.files[0]) upload(filePicker.files[0]);
    filePicker.value = "";
  });

  els.open.addEventListener("click", async () => {
    if (!studio.status.can_pick_file) { filePicker.click(); return; }
    els.open.disabled = true;
    try {
      const res = await api("/api/stems/open", { method: "POST" });
      if (!res.cancelled) afterCreate(res);
    } catch (err) {
      if (/native window/i.test(err.message)) filePicker.click();
      else notify(err.message);
    } finally {
      els.open.disabled = !studio.available;
    }
  });

  const AUDIO_EXT = /\.(mp3|wav|m4a|aac|flac|aif|aiff|ogg|opus|mp4|mov|webm|mkv)$/i;
  function upload(file) {
    if (!AUDIO_EXT.test(file.name) && !/^(audio|video)\//.test(file.type)) {
      notify(`“${file.name}” doesn't look like an audio or video file.`);
      return;
    }
    showHome();
    notify("");
    const li = h("li", { class: "st-song uploading" },
      h("div", { class: "st-song-icon", "aria-hidden": "true" }, ...STEMS.map((s) => h("i", { class: `lane-${s}` }))),
      h("div", { class: "st-song-main" },
        h("div", { class: "st-song-title", text: file.name }),
        h("div", { class: "st-song-meta", text: "Copying the file…" }),
        h("div", { class: "bar" }, h("span", { style: "width:0%" }))));
    els.songs.prepend(li);
    els.empty.hidden = true;
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/stems/upload?filename=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) $(".bar > span", li).style.width = `${Math.round((e.loaded / e.total) * 100)}%`;
    };
    xhr.onload = () => {
      let body = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 400) {
        li.remove();
        notify((body && body.detail) || `Couldn't add that file (${xhr.status}).`);
        refreshList();
        return;
      }
      afterCreate(body);
    };
    xhr.onerror = () => { li.remove(); notify("Couldn't send the file to the app. Try again."); };
    xhr.send(file);
  }

  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes("Files");
  els.viewStudio.addEventListener("dragenter", (e) => {
    if (!hasFiles(e) || !studio.available) return;
    e.preventDefault();
    dragDepth += 1;
    els.drop.classList.add("dragging");
  });
  els.viewStudio.addEventListener("dragover", (e) => {
    if (!hasFiles(e) || !studio.available) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  els.viewStudio.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) els.drop.classList.remove("dragging");
  });
  els.viewStudio.addEventListener("drop", (e) => {
    if (!hasFiles(e) || !studio.available) return;
    e.preventDefault();
    dragDepth = 0;
    els.drop.classList.remove("dragging");
    const file = e.dataTransfer.files[0];
    if (!file) return;
    if (current) closeSession();
    upload(file);
  });
  // Don't let a file dropped elsewhere replace the whole page.
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("drop", (e) => { if (hasFiles(e)) e.preventDefault(); });

  // ================================================================== playback engine
  /**
   * One Signalsmith Stretch node per stem (pitch/speed without changing the other), all fed the same
   * schedule at the same future time so they stay sample-locked. Falls back to plain buffer sources
   * (no live key/speed) if the AudioWorklet can't start.
   */
  class Player {
    constructor(duration) {
      this.duration = duration;
      this.rate = 1;
      this.semitones = 0;
      this.loop = { start: 0, end: 0, on: false };
      this.playing = false;
      this.pos = 0;
      this.pos0 = 0;
      this.t0 = 0;
      this.nodes = {};
      this.buffers = {};
      this.gains = {};
      this.sources = [];
      this.mode = "stretch";
    }

    async init() {
      const AC = window.AudioContext || window.webkitAudioContext;
      try { this.ctx = new AC({ sampleRate: 44100, latencyHint: "playback" }); } catch { this.ctx = new AC(); }
      this.master = this.ctx.createGain();
      this.volume = this.ctx.createGain();
      this.master.connect(this.volume);
      this.volume.connect(this.ctx.destination);
      if (typeof window.SignalsmithStretch !== "function" || !window.AudioWorkletNode) { this.mode = "basic"; return; }
      try {
        this.spare = await Promise.race([
          window.SignalsmithStretch(this.ctx),
          new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 10000)),
        ]);
      } catch (err) {
        console.warn("Stretch engine unavailable, using basic playback:", err);
        this.mode = "basic";
      }
    }

    async addStem(stem, encoded) {
      const buf = await this.ctx.decodeAudioData(encoded);
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      gain.connect(this.master);
      this.gains[stem] = gain;
      if (this.mode !== "stretch") { this.buffers[stem] = buf; return; }
      const node = this.spare || await window.SignalsmithStretch(this.ctx);
      this.spare = null;
      node.connect(gain);
      const channels = [];
      for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) {
        const data = new Float32Array(buf.length);
        buf.copyFromChannel(data, c);
        channels.push(data);
      }
      await node.addBuffers(channels, channels.map((d) => d.buffer));
      this.nodes[stem] = node;
    }

    get live() { return this.mode === "stretch"; }
    loopLen() { return this.loop.on && this.loop.end > this.loop.start ? this.loop.end - this.loop.start : 0; }
    effRate() { return this.live ? this.rate : 1; }

    /** Song position heard at audio-clock time `c` (while playing). */
    songAt(c) {
      if (c <= this.t0) return this.pos0;
      let p = this.pos0 + (c - this.t0) * this.effRate();
      const len = this.loopLen();
      if (len && this.pos0 < this.loop.end && p >= this.loop.end) p = this.loop.start + ((p - this.loop.end) % len);
      return p;
    }

    position() {
      if (!this.playing) return this.pos;
      return Math.min(this.songAt(this.ctx.currentTime - (this.ctx.outputLatency || 0)), this.duration);
    }

    _go(p) {
      const now = this.ctx.currentTime;
      const T = now + LEAD;
      const g = this.master.gain;
      g.cancelScheduledValues(now);
      g.setTargetAtTime(0, now, 0.006);
      g.setTargetAtTime(1, T, 0.006);
      const len = this.loopLen();
      if (this.live) {
        for (const node of Object.values(this.nodes)) {
          node.schedule({
            outputTime: T, active: true, input: p, rate: this.rate, semitones: this.semitones,
            loopStart: len ? this.loop.start : 0, loopEnd: len ? this.loop.end : 0,
          });
        }
      } else {
        for (const src of this.sources) { try { src.stop(T); } catch { /* already stopped */ } }
        this.sources = Object.entries(this.buffers).map(([stem, buf]) => {
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          if (len) { src.loop = true; src.loopStart = this.loop.start; src.loopEnd = this.loop.end; }
          src.connect(this.gains[stem]);
          src.start(T, p);
          return src;
        });
      }
      this.pos0 = p;
      this.t0 = T;
      this.playing = true;
      if (this.onSchedule) this.onSchedule();
    }

    _startPoint(p) {
      if (p >= this.duration - 0.05) p = this.loopLen() ? this.loop.start : 0;
      if (this.loopLen() && p >= this.loop.end) p = this.loop.start;
      return clamp(p, 0, this.duration);
    }

    async play() {
      if (this.playing) return;
      if (this.ctx.state !== "running") await this.ctx.resume();
      this._go(this._startPoint(this.pos));
    }

    pause() {
      if (!this.playing) return;
      const p = this.position();
      const now = this.ctx.currentTime;
      const T = now + 0.04;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(0, now, 0.008);
      if (this.live) for (const node of Object.values(this.nodes)) node.schedule({ outputTime: T, active: false });
      else for (const src of this.sources) { try { src.stop(T); } catch { /* ignore */ } }
      this.sources = [];
      this.playing = false;
      this.pos = p;
      if (this.onSchedule) this.onSchedule();
    }

    seek(p) {
      p = clamp(p, 0, this.duration);
      if (this.playing) this._go(this._startPoint(p));
      else this.pos = p;
    }

    setParams({ rate, semitones }) {
      if (rate != null) this.rate = rate;
      if (semitones != null) this.semitones = semitones;
      if (this.playing && this.live) this._go(this._startPoint(this.position()));
    }

    setLoop(loop) {
      const p = this.position();
      this.loop = { ...loop };
      if (this.playing) this._go(this._startPoint(p));
    }

    setVolume(value) {
      this.volume.gain.setTargetAtTime(value, this.ctx.currentTime, 0.015);
    }

    setGain(stem, value) {
      const g = this.gains[stem];
      if (g) g.gain.setTargetAtTime(value, this.ctx.currentTime, 0.015);
    }

    dispose() {
      this.playing = false;
      try { this.ctx.close(); } catch { /* ignore */ }
      this.nodes = {};
      this.buffers = {};
      this.sources = [];
    }
  }


  // ================================================================== metronome
  const MET_SOUNDS = [
    { id: "wood", label: "Woodblock", short: "Wood" },
    { id: "beep", label: "Beep", short: "Beep" },
    { id: "cowbell", label: "Cowbell", short: "Cowbell" },
  ];
  const MET_SUBS = [
    { n: 1, label: "Beats", short: "1/4" },
    { n: 2, label: "8ths", short: "1/8" },
    { n: 3, label: "Triplets", short: "trip" },
    { n: 4, label: "16ths", short: "1/16" },
  ];
  // Beats per bar of the counted pulse. 6/8 and 12/8 count the dotted quarter (2 or 4 per bar), each
  // split into three, which is how players feel them and how the tempo is usually given.
  const TIME_SIGS = [
    { id: "2/4", beats: 2 }, { id: "3/4", beats: 3 }, { id: "4/4", beats: 4 }, { id: "5/4", beats: 5 },
    { id: "7/4", beats: 7 }, { id: "6/8", beats: 2, compound: true }, { id: "12/8", beats: 4, compound: true },
  ];
  const sigOf = (id) => TIME_SIGS.find((t) => t.id === id) || TIME_SIGS[2];
  const sigNow = () => sigOf(current && current.mix.timeSig);
  /** The click's subdivision is part of each song (a shuffle wants triplets, the next song may not).
   *  Songs that never set one start on plain beats (triplets in 6/8 and 12/8). */
  const subNow = () => {
    const n = current && current.mix.sub;
    return [1, 2, 3, 4].includes(n) ? n : (sigNow().compound ? 3 : 1);
  };
  const beatsPerBar = () => sigNow().beats;
  /** Accent choices that make sense for the current time signature. */
  function accentOptions() {
    const n = beatsPerBar();
    const opts = [{ id: "none", label: "None", beats: [] }, { id: "1", label: "1", beats: [0] }];
    if (n >= 4 && n % 2 === 0) {
      opts.push({ id: "13", label: n === 4 ? "1 & 3" : `1 & ${n / 2 + 1}`, beats: [0, n / 2] });
      opts.push({ id: "24", label: n === 4 ? "2 & 4" : "backbeat", beats: Array.from({ length: n / 2 }, (_, i) => 2 * i + 1) });
    } else if (n === 2) {
      opts.push({ id: "24", label: "2", beats: [1] });
    } else if (n >= 3) {
      opts.push({ id: "all", label: "Every beat", beats: Array.from({ length: n }, (_, i) => i) });
    }
    return opts;
  }
  const MET_ACCENTS = [
    { id: "none", label: "None" }, { id: "1", label: "1" }, { id: "13", label: "1 & 3" },
    { id: "24", label: "2 & 4" }, { id: "all", label: "Every beat" },
  ];
  const metSettings = (() => {
    const base = { sound: "wood", sub: 1, accent: "1", volume: 70 };
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem("mbr-metronome") || "{}"); } catch { /* ignore */ }
    const s = { ...base, ...saved };
    if (!MET_ACCENTS.some((a) => a.id === s.accent)) s.accent = s.accent === false ? "none" : "1";
    return s;
  })();
  const accentNow = () => accentOptions().find((a) => a.id === metSettings.accent) || accentOptions()[1];
  const accentBeats = () => accentNow().beats;
  let metSaveTimer = 0;
  function saveMetSettings() {
    try { localStorage.setItem("mbr-metronome", JSON.stringify(metSettings)); } catch { /* ignore */ }
    clearTimeout(metSaveTimer);
    metSaveTimer = setTimeout(() => {
      api("/api/prefs", { method: "POST", body: JSON.stringify({ metronome: { ...metSettings } }) }).catch(() => {});
    }, 400);
  }
  // Settings saved by the app win over whatever the window's storage still has.
  const prefsReady = api("/api/prefs").then((p) => {
    if (p && p.metronome && typeof p.metronome === "object") {
      for (const k of ["sound", "accent", "volume"]) if (k in p.metronome) metSettings[k] = p.metronome[k];
      if (metro) metro.setVolume(metSettings.volume);
      if (current) renderClick();
    }
  }).catch(() => {});

  /** Synthesises one click (accent / beat / sub) for a sound into an AudioBuffer. */
  function synthClick(ctx, sound, kind) {
    const sr = ctx.sampleRate;
    const level = { accent: 1, beat: 0.62, sub: 0.36 }[kind];
    const up = kind === "accent";
    const len = sound === "cowbell" ? 0.28 : sound === "beep" ? 0.09 : 0.06;
    const n = Math.round(len * sr);
    const buf = ctx.createBuffer(1, n, sr);
    const d = buf.getChannelData(0);
    const TAU = Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const attack = Math.min(1, t / 0.0015);
      let v;
      if (sound === "beep") {
        const f = up ? 1760 : kind === "beat" ? 1320 : 1100;
        v = Math.sin(TAU * f * t) * Math.exp(-t / 0.025);
      } else if (sound === "cowbell") {
        const k = up ? 1.19 : 1;
        const sq = (f) => Math.sin(TAU * f * t) + Math.sin(TAU * 3 * f * t) / 3 + Math.sin(TAU * 5 * f * t) / 5;
        v = (sq(545 * k) + sq(815 * k)) * 0.5 * (0.65 * Math.exp(-t / 0.018) + 0.35 * Math.exp(-t / 0.11));
      } else {  // woodblock
        const f = up ? 1850 : kind === "beat" ? 1350 : 1150;
        v = (Math.sin(TAU * f * t) + 0.45 * Math.sin(TAU * f * 2.71 * t) * Math.exp(-t / 0.004)) * Math.exp(-t / 0.011);
      }
      d[i] = v * attack;
    }
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(d[i]));
    const scale = peak ? (0.9 * level) / peak : 0;
    for (let i = 0; i < n; i++) d[i] *= scale;
    return buf;
  }

  /**
   * Schedules clicks just ahead of time, from the same song-time → audio-time mapping the player uses,
   * so the click follows seeks, speed changes and loops.
   */
  class Metronome {
    constructor(player, gridFn) {
      this.player = player;
      this.ctx = player.ctx;
      this.gridFn = gridFn;
      this.out = this.ctx.createGain();
      this.out.connect(this.ctx.destination);
      this.enabled = false;
      this.cursor = null;
      this.lastWhen = -1;
      this.voices = [];
      this.flashes = [];
      this.cache = {};
      this.timer = 0;
      this.setVolume(metSettings.volume);
    }

    setVolume(v) {
      const g = Math.pow(clamp(v, 0, 100) / 100, 2) * 1.4;
      this.out.gain.setTargetAtTime(g, this.ctx.currentTime, 0.02);
    }

    buffers() {
      const s = metSettings.sound;
      if (!this.cache[s]) this.cache[s] = { accent: synthClick(this.ctx, s, "accent"), beat: synthClick(this.ctx, s, "beat"), sub: synthClick(this.ctx, s, "sub") };
      return this.cache[s];
    }

    setEnabled(on) {
      this.enabled = on;
      this.reset();
      clearInterval(this.timer);
      this.timer = 0;
      if (on) {
        this.timer = setInterval(() => this.pump(), 25);
        this.pump();
      }
    }

    /** Forget scheduled clicks (the player was re-scheduled, paused, or settings changed). */
    reset() {
      const now = this.ctx.currentTime;
      for (const v of this.voices) if (v.when > now + 0.005) { try { v.src.stop(); } catch { /* ignore */ } }
      this.voices = this.voices.filter((v) => v.when <= now + 0.005 && v.when > now - 1);
      this.flashes = this.flashes.filter((f) => f.when <= now + 0.005);
      this.cursor = null;
      this.lastWhen = -1;
    }

    pump() {
      const p = this.player;
      const g = this.gridFn();
      if (!this.enabled || !p.playing || !g) return;
      const now = this.ctx.currentTime;
      const horizon = now + 0.16;
      const c0 = this.cursor == null ? Math.max(p.t0, now) : this.cursor;
      if (c0 >= horizon) return;
      this.cursor = horizon;
      const rate = p.effRate();
      const a = p.songAt(c0);
      const span = (horizon - c0) * rate;
      const len = p.loopLen();
      const segs = (len && a < p.loop.end && a + span >= p.loop.end)
        ? [[a, p.loop.end, c0], [p.loop.start, p.loop.start + (a + span - p.loop.end), c0 + (p.loop.end - a) / rate]]
        : [[a, a + span, c0]];
      const sub = subNow();
      const bufs = this.buffers();
      for (const [s, e, cs] of segs) {
        for (let k = Math.ceil(g.x(s) * sub - 1e-6); ; k++) {
          const t = g.t(k / sub);
          if (t >= e) break;
          if (t < 0 || t > p.duration) continue;
          const when = cs + (t - s) / rate;
          if (when <= this.lastWhen + 0.002 || when < now) continue;
          const subIdx = ((k % sub) + sub) % sub;
          const bpb = g.beats || 4;
          const beatIdx = ((Math.round((k - subIdx) / sub) % bpb) + bpb) % bpb;
          const kind = subIdx !== 0 ? "sub" : (accentBeats().includes(beatIdx) ? "accent" : "beat");
          if (!this.muted) {
            const src = this.ctx.createBufferSource();
            src.buffer = bufs[kind];
            src.connect(this.out);
            src.start(when);
            this.voices.push({ src, when });
          }
          this.lastWhen = when;
          if (subIdx === 0) this.flashes.push({ when, beat: beatIdx, accent: kind === "accent" });
        }
      }
      if (this.voices.length > 64) this.voices = this.voices.filter((v) => v.when > now - 1);
      if (this.flashes.length > 32) this.flashes = this.flashes.filter((f) => f.when > now - 1);
    }

    dispose() {
      clearInterval(this.timer);
      this.timer = 0;
      this.enabled = false;
    }
  }

  // ================================================================== session editor
  let current = null;   // the open song
  let player = null;
  let metro = null;
  let manual = null;   // the click while it's detached from the song: { bpm, anchor (a beat 1, song s), nudge ms, taps }
  let loadToken = 0;

  function defaultMix() {
    return { muted: [], solo: [], vol: { bass: 1, drums: 1, vocals: 1, other: 1 }, semitones: 0, speed: 1,
      loop: { start: 0, end: 0, on: false }, barShift: 0, timeSig: "4/4", master: 1 };
  }
  /** The song's saved editor state: from the app (session.json), else this window's storage. */
  function loadMix(id, fromServer) {
    let saved = fromServer && typeof fromServer === "object" ? fromServer : null;
    if (!saved) {
      try { saved = JSON.parse(localStorage.getItem(`mbr-studio:${id}`) || "null"); } catch { /* ignore */ }
    }
    if (saved) return { ...defaultMix(), ...saved, vol: { ...defaultMix().vol, ...(saved.vol || {}) } };
    return defaultMix();
  }
  let mixSaveTimer = 0;
  let mixPending = null;
  function flushMix(keepalive = false) {
    clearTimeout(mixSaveTimer);
    if (!mixPending) return;
    const { id, mix } = mixPending;
    mixPending = null;
    fetch(`/api/stems/${id}/mix`, { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(mix), keepalive }).catch(() => {});
  }
  function saveMix() {
    if (!current) return;
    try { localStorage.setItem(`mbr-studio:${current.id}`, JSON.stringify(current.mix)); } catch { /* ignore */ }
    mixPending = { id: current.id, mix: JSON.parse(JSON.stringify(current.mix)) };
    clearTimeout(mixSaveTimer);
    mixSaveTimer = setTimeout(() => flushMix(), 500);
  }
  window.addEventListener("pagehide", () => flushMix(true));
  window.addEventListener("beforeunload", () => flushMix(true));

  const audible = (stem) => (current.mix.solo.length ? current.mix.solo.includes(stem) : !current.mix.muted.includes(stem));
  const stemGain = (stem) => (audible(stem) ? current.mix.vol[stem] : 0);
  const masterGain = () => (current.mix.master == null ? 1 : current.mix.master);
  const keyNow = () => (current.confirmed.key || (current.analysis.key && current.analysis.key.tonic ? current.analysis.key : null));
  const bpmNow = () => current.confirmed.tempo || (current.analysis.tempo && current.analysis.tempo.bpm) || null;
  /**
   * A beat grid. `x(t)` is the beat number at song time `t` (0 = a beat 1, fractional between beats) and
   * `t(x)` the time of beat number `x`. `offset` is the first beat 1 of the song, `beat` / `bar` the
   * (typical) lengths in seconds and `beatAt(t)` the length of the beat playing at `t`.
   */
  function evenGrid(beat, beats, offset) {
    return { beat, beats, bar: beat * beats, offset, mapped: false, key: `${beat}|${beats}|${offset}`,
      t: (x) => offset + x * beat, x: (t) => (t - offset) / beat, beatAt: () => beat };
  }
  /** A grid that follows a tempo map: `times` are beat times, `a` is the index of a beat 1. */
  function mapGrid(times, a, beats, key) {
    const B = times;
    const n = B.length;
    const x = (t) => {
      if (t <= B[0]) return (t - B[0]) / (B[1] - B[0]) - a;
      if (t >= B[n - 1]) return n - 1 + (t - B[n - 1]) / (B[n - 1] - B[n - 2]) - a;
      let lo = 0; let hi = n - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (B[m] <= t) lo = m; else hi = m; }
      return lo + (t - B[lo]) / (B[lo + 1] - B[lo]) - a;
    };
    const t = (xx) => {
      const i = xx + a;
      if (i <= 0) return B[0] + i * (B[1] - B[0]);
      if (i >= n - 1) return B[n - 1] + (i - n + 1) * (B[n - 1] - B[n - 2]);
      const f = Math.floor(i);
      return B[f] + (i - f) * (B[f + 1] - B[f]);
    };
    const beatAt = (tt) => { const xx = x(tt); return t(Math.floor(xx) + 1) - t(Math.floor(xx)); };
    const gaps = []; for (let i = 1; i < n; i++) gaps.push(B[i] - B[i - 1]);
    gaps.sort((p, q) => p - q);
    const beat = gaps[gaps.length >> 1];
    return { beat, beats, bar: beat * beats, offset: t(0), mapped: true, key, t, x, beatAt };
  }
  /** The song's tempo map (beat times that follow the band), when it's on and made for this tempo. */
  const tmapNow = (bpm) => {
    const m = current && current.mix.tmap;
    return m && m.on && Array.isArray(m.beats) && m.beats.length >= 8 && (m.v || 1) >= TMAP_VERSION && bpm && Math.abs(m.bpm - bpm) < 0.05 ? m : null;
  };
  const TMAP_VERSION = 2;   // maps made by an older method ask to be made again
  let mapGridMemo = { key: "", grid: null };
  /** Beat grid from the confirmed tempo (or, with `estimated`, the estimate). */
  const beatGrid = (estimated = false) => {
    const beats = beatsPerBar();
    if (manual) {
      const beat = 60 / manual.bpm;
      const bar = beat * beats;
      return evenGrid(beat, beats, (((manual.anchor + manual.nudge / 1000) % bar) + bar) % bar);
    }
    const bpm = current.confirmed.tempo || (estimated ? bpmNow() : null);
    if (!bpm) return null;
    const beat = 60 / bpm;
    const c = current.confirmed;
    const aligned = c.tempo && c.offset != null ? c.offset : ((current.analysis.tempo && current.analysis.tempo.offset) || 0);
    const nudge = (c.nudge_ms || 0) / 1000;
    const phase = (((aligned + nudge) % beat) + beat) % beat;
    const shift = (((current.mix.barShift || 0) % beats) + beats) % beats;
    const even = evenGrid(beat, beats, phase + shift * beat);
    const m = tmapNow(bpm);
    if (!m) return even;
    const key = `map|${m.made}|${beats}|${nudge}|${even.offset}`;
    if (mapGridMemo.key === key) return mapGridMemo.grid;
    // Beat 1 of the map: the mapped beat nearest the even grid's first beat 1, moved to the song's start.
    const times = m.beats.map((v) => v / 1000 + nudge);
    let d = 0;
    for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - even.offset) < Math.abs(times[d] - even.offset)) d = i;
    let a = d % beats;
    if (times[a] < -0.02) a += beats;
    const grid = mapGrid(times, a, beats, key);
    mapGridMemo = { key, grid };
    return grid;
  };

  function showHome() {
    els.home.hidden = false;
    els.session.hidden = true;
  }

  function closeSession() {
    flushMix();
    loadToken += 1;
    manual = null;
    $("#st-manual").hidden = true;
    if (metro) { metro.dispose(); metro = null; }
    if (player) { player.dispose(); player = null; }
    current = null;
    closePopover();
    showHome();
  }

  els.back.addEventListener("click", () => { closeSession(); refreshList(); });

  async function openSession(id) {
    if (current) closeSession();
    let data;
    try {
      data = await api(`/api/stems/${id}`);
    } catch (err) { notify(err.message); refreshList(); return; }
    if (data.status !== "done") { refreshList(); return; }
    notify("");
    showTab("studio");
    current = {
      id,
      title: data.title,
      duration: data.duration || 0,
      peaks: data.peaks || {},
      analysis: data.analysis || {},
      confirmed: data.confirmed || { key: null, tempo: null },
      mix: loadMix(id, data.mix),
      ready: false,
    };
    els.home.hidden = true;
    els.session.hidden = false;
    els.title.textContent = data.title;
    els.subtitle.textContent = `${fmtTime(current.duration)} · split into 4 tracks`;
    els.dur.textContent = `/ ${fmtTime(current.duration)}`;
    els.speed.value = String(current.mix.speed);
    if (els.speed.value !== String(current.mix.speed)) { current.mix.speed = 1; els.speed.value = "1"; }
    buildLaneHeads();
    renderPresets();
    renderFacts();
    renderKey();
    renderLoop();
    renderClick();
    renderMaster();
    grooveMemo = { key: "", result: null };
    lastGrooveKey = null;
    renderGroove();
    loadOnsets();
    setTransportEnabled(false);
    requestAnimationFrame(() => { layoutCanvas(); draw(); });
    loadAudio(id);
  }

  function setTransportEnabled(on) {
    for (const b of document.querySelectorAll("#st-transport button, #st-transport select, .tp-click button")) b.disabled = !on;
    els.exportBtn.disabled = false;  // export works without playback
  }

  async function loadAudio(id) {
    const token = ++loadToken;
    els.loading.hidden = false;
    els.loadingText.textContent = "Loading tracks…";
    const p = new Player(current.duration);
    try {
      await p.init();
      if (token !== loadToken) { p.dispose(); return; }
      let n = 0;
      for (const stem of STEMS) {
        els.loadingText.textContent = `Loading tracks… (${++n} of ${STEMS.length})`;
        const res = await fetch(`/api/stems/${id}/audio/${stem}`);
        if (!res.ok) throw new Error(`Couldn't load the ${stem} track.`);
        const encoded = await res.arrayBuffer();
        if (token !== loadToken) { p.dispose(); return; }
        await p.addStem(stem, encoded);
      }
    } catch (err) {
      if (token === loadToken) {
        els.loading.hidden = true;
        notify(`Couldn't load this song for playback: ${err.message}. You can still export it.`);
      }
      p.dispose();
      return;
    }
    if (token !== loadToken) { p.dispose(); return; }
    player = p;
    metro = new Metronome(player, () => (current ? beatGrid(true) : null));
    player.onSchedule = () => metro && metro.reset();
    player.setParams({ rate: current.mix.speed, semitones: current.mix.semitones });
    player.setLoop(current.mix.loop);
    for (const s of STEMS) player.setGain(s, stemGain(s));
    player.setVolume(masterGain());
    current.ready = true;
    els.loading.hidden = true;
    setTransportEnabled(true);
    if (!player.live) {
      notify("This Mac's web view can't change key or speed while playing, so you'll hear the original. Exports still apply your key and speed.", "info");
    }
    syncPlayButton();
    tick();
  }

  // ------------------------------------------------------------------ lanes: heads (mute / solo / volume)
  function buildLaneHeads() {
    for (const old of els.tracks.querySelectorAll(".lane-head")) old.remove();
    STEMS.forEach((stem, i) => {
      const vol = h("input", { type: "range", min: "0", max: "150", step: "1", value: String(Math.round(current.mix.vol[stem] * 100)),
        "aria-label": `${STEM_LABELS[stem]} volume`, title: "Volume (double-click to reset)" });
      vol.addEventListener("input", () => { current.mix.vol[stem] = vol.value / 100; mixChanged(); });
      vol.addEventListener("dblclick", () => { vol.value = "100"; current.mix.vol[stem] = 1; mixChanged(); });
      const mute = h("button", { type: "button", class: "ms ms-m", text: "M", title: `Mute ${STEM_LABELS[stem]} (Shift+${i + 1})`, "aria-label": `Mute ${STEM_LABELS[stem]}` });
      const solo = h("button", { type: "button", class: "ms ms-s", text: "S", title: `Solo ${STEM_LABELS[stem]} (${i + 1})`, "aria-label": `Solo ${STEM_LABELS[stem]}` });
      mute.addEventListener("click", () => toggleMute(stem));
      solo.addEventListener("click", (e) => toggleSolo(stem, e.altKey));
      const head = h("div", { class: `lane-head lane-${stem}`, dataset: { stem }, style: `grid-row:${i + 3}` },
        h("div", { class: "lane-name" }, h("span", { class: "lane-swatch" }), h("span", { text: STEM_LABELS[stem] })),
        h("div", { class: "lane-ctrls" }, mute, solo, vol));
      els.tracks.insertBefore(head, els.canvas);
    });
    paintLaneHeads();
  }

  function paintLaneHeads() {
    for (const head of els.tracks.querySelectorAll(".lane-head")) {
      const stem = head.dataset.stem;
      head.classList.toggle("silent", !audible(stem));
      $(".ms-m", head).setAttribute("aria-pressed", String(current.mix.muted.includes(stem)));
      $(".ms-s", head).setAttribute("aria-pressed", String(current.mix.solo.includes(stem)));
    }
  }

  function toggleIn(list, item) {
    const i = list.indexOf(item);
    if (i >= 0) list.splice(i, 1); else list.push(item);
  }
  function toggleMute(stem) { toggleIn(current.mix.muted, stem); mixChanged(); }
  function toggleSolo(stem, exclusive) {
    if (exclusive) current.mix.solo = current.mix.solo.length === 1 && current.mix.solo[0] === stem ? [] : [stem];
    else toggleIn(current.mix.solo, stem);
    mixChanged();
  }

  function mixChanged() {
    if (player) for (const s of STEMS) player.setGain(s, stemGain(s));
    renderMaster();
    paintLaneHeads();
    renderPresets();
    saveMix();
    staticDirty = true;
    draw();
  }

  // ------------------------------------------------------------------ presets
  function renderPresets() {
    const muted = [...current.mix.muted].sort().join();
    els.presets.replaceChildren(...PRESETS.map((p, i) => {
      const active = !current.mix.solo.length && [...p.muted].sort().join() === muted;
      return h("button", { type: "button", class: "preset", "aria-pressed": String(active),
        onclick: () => { current.mix.muted = [...p.muted]; current.mix.solo = []; mixChanged(); } },
        h("span", { text: p.label }), p.hint ? h("small", { text: p.hint }) : null);
    }));
  }

  // ------------------------------------------------------------------ key & tempo facts
  function renderFacts() {
    // Key
    const est = current.analysis.key && current.analysis.key.tonic ? current.analysis.key : null;
    const key = keyNow();
    const keyConfirmed = !!current.confirmed.key;
    const unsure = est && !keyConfirmed && ((est.margin != null && est.margin < 0.02) || est.confidence < 0.5);
    els.factKey.replaceChildren(...[
      h("span", { class: "fact-label", text: "Key" }),
      h("span", { class: "fact-value", text: key ? keyText(key) : "Unknown" },
        key && current.mix.semitones ? h("small", { text: ` → ${keyText(shiftKey(key, current.mix.semitones))}` }) : null),
      h("span", { class: `fact-badge ${keyConfirmed ? "ok" : ""}`, text: keyConfirmed ? "✓ Confirmed" : (unsure ? "Best guess" : "Estimated") }),
      !keyConfirmed && key ? h("button", { type: "button", class: "fact-btn fact-yes", text: "Correct", title: "Yes, that's the key",
        onclick: () => confirmFact({ key: { tonic: key.tonic, mode: key.mode } }) }) : null,
      h("button", { type: "button", class: "fact-btn", text: key ? "Change" : "Set…", onclick: (e) => keyPopover(e.currentTarget) }),
    ].filter(Boolean));
    // Tempo
    const bpm = bpmNow();
    const tempoConfirmed = !!current.confirmed.tempo;
    const conf = current.analysis.tempo ? current.analysis.tempo.confidence : 0;
    const shown = bpm ? `${Math.round(bpm)} BPM` : "Unknown";
    const speed = current.mix.speed;
    els.factTempo.replaceChildren(...[
      h("span", { class: "fact-label", text: "Tempo" }),
      h("span", { class: "fact-value", text: shown },
        bpm ? h("button", { type: "button", class: "fact-sig", text: sigNow().id, title: "Time signature",
          onclick: (e) => sigPopover(e.currentTarget) }) : null,
        bpm ? h("button", { type: "button", class: `fact-sig fact-map${tmapNow(bpm) ? " on" : ""}`,
          text: tmapNow(bpm) ? `♩ ${tmapRange(tmapNow(bpm))}` : "Tempo map",
          title: tmapNow(bpm) ? "The click follows the band's tempo. Click to change." : "Make the click follow the band when they speed up or slow down",
          onclick: (e) => tempoMapPopover(e.currentTarget) }) : null,
        bpm && speed !== 1 ? h("small", { text: ` → ${Math.round(bpm * speed)} at ${Math.round(speed * 100)}%` }) : null),
      h("span", { class: `fact-badge ${tempoConfirmed ? "ok" : ""}`, text: tempoConfirmed ? "✓ Confirmed" : (conf < 0.3 ? "Best guess" : "Estimated") }),
      !tempoConfirmed && bpm ? h("button", { type: "button", class: "fact-btn fact-yes", text: "Correct",
        title: "Yes, that's the tempo (shows bars and snaps the loop to beats)", onclick: () => confirmFact({ tempo: bpm }) }) : null,
      h("button", { type: "button", class: "fact-btn", text: bpm ? "Change" : "Set…", onclick: (e) => tempoPopover(e.currentTarget) }),
    ].filter(Boolean));
    els.rulerMode.textContent = manual ? "By ear" : beatGrid() ? "Bars" : "Time";
  }

  // ------------------------------------------------------------------ tempo map (the click follows the band)
  /** "103–109" (lowest–highest tempo over a bar), or one number when it barely moves. */
  function tmapRange(m) {
    const b = m.beats;
    const per = [];
    for (let i = 0; i + 4 < b.length; i += 2) per.push(240000 / (b[i + 4] - b[i]));
    per.sort((p, q) => p - q);
    const lo = Math.round(per[Math.floor(per.length * 0.03)]);
    const hi = Math.round(per[Math.ceil(per.length * 0.97) - 1]);
    return hi - lo >= 2 ? `${lo}–${hi}` : `${Math.round(per[per.length >> 1])}`;
  }
  function gridChanged() {
    if (manual) manual.taps = [];
    if (metro) metro.reset();
    grooveMemo.key = "";
    staticDirty = true;
    renderFacts();
    renderLoop();
    renderGroove();
    draw();
  }
  let tmapBusy = false;
  async function makeTempoMap() {
    if (!current || !bpmNow() || tmapBusy) return;
    const id = current.id;
    tmapBusy = true;
    notify("Following the drums through the song…", "info");
    try {
      // The map starts from the song's tempo, so an estimate becomes the confirmed tempo (shows bars).
      if (!current.confirmed.tempo) {
        const { confirmed } = await api(`/api/stems/${id}/analysis`, {
          method: "PATCH", body: JSON.stringify({ key: "keep", tempo: bpmNow() }) });
        if (!current || current.id !== id) return;
        applyConfirmed(confirmed);
      }
      const bpm = bpmNow();
      const r = await api(`/api/stems/${id}/tempomap?bpm=${encodeURIComponent(bpm)}`);
      if (!current || current.id !== id) return;
      current.mix.tmap = { on: true, bpm, v: r.v || 1, made: Date.now(), beats: r.beats.map((t) => Math.round(t * 1000)) };
      saveMix();
      notify(`The click now follows the band (${tmapRange(current.mix.tmap)} BPM).`, "info");
      gridChanged();
    } catch (err) {
      notify(err.message);
    } finally {
      tmapBusy = false;
    }
  }
  function setTempoMapOn(on) {
    if (!current.mix.tmap) return;
    current.mix.tmap.on = on;
    saveMix();
    gridChanged();
  }
  function tempoMapPopover(anchor) {
    const bpm = bpmNow();
    const m = current.mix.tmap;
    const usable = m && Array.isArray(m.beats) && m.beats.length >= 8;
    const old = usable && (m.v || 1) < TMAP_VERSION;
    const stale = usable && !old && Math.abs(m.bpm - bpm) >= 0.05;
    const redo = () => { closePopover(); makeTempoMap(); };
    openPopover(anchor,
      h("div", { class: "pop-title", text: "Tempo map" }),
      h("p", { class: "ex-note", text: "Bands speed up and slow down. A tempo map follows the drums through the song, so the click, the bars and the groove follow the band instead of one fixed tempo." }),
      old ? h("p", { class: "groove-warn", text: "This map was made by an earlier version, which lost the beat when a song changed tempo or went half time. Make it again." }) : null,
      usable && !stale && !old ? h("p", { class: "ex-note tmap-range" }, h("strong", { text: `${tmapRange(m)} BPM` }),
        " in this song. The ruler shows the tempo in purple where it changes.") : null,
      stale ? h("p", { class: "groove-warn", text: `You changed the tempo to ${Math.round(bpm * 10) / 10} BPM after making the map. Make it again for the new tempo.` }) : null,
      usable && !stale && !old ? h("label", { class: "ex-check" },
        h("input", { type: "checkbox", checked: m.on ? "" : null, onchange: (e) => setTempoMapOn(e.target.checked) }),
        h("span", { text: "Click follows the band" })) : null,
      h("div", { class: "pop-inline" },
        h("button", { type: "button", class: "btn btn-primary btn-sm", text: usable ? "Make it again" : "Follow the band's tempo", onclick: redo }),
        usable ? h("button", { type: "button", class: "btn btn-link btn-sm", text: "Remove",
          onclick: () => { current.mix.tmap = null; saveMix(); closePopover(); gridChanged(); } }) : null),
      h("p", { class: "ex-note", text: `Starts from ${Math.round(bpm * 10) / 10} BPM, so set the tempo first. Where the drums stop, the click keeps the last tempo. If bar 1 is wrong, change it in the click menu as usual.` }));
  }

  // ------------------------------------------------------------------ time signature
  function setTimeSig(id) {
    const sig = sigOf(id);
    const was = sigNow();
    current.mix.timeSig = sig.id;
    current.mix.barShift = 0;
    if (sig.compound && !was.compound) current.mix.sub = 3;
    else if (!sig.compound && was.compound && subNow() === 3) current.mix.sub = 1;
    if (!accentOptions().some((a) => a.id === metSettings.accent)) metSettings.accent = "1";
    saveMetSettings();
    saveMix();
    if (manual) manual.taps = [];
    if (metro) metro.reset();
    staticDirty = true;
    renderFacts();
    renderClick();
    renderLoop();
    draw();
  }
  function sigPicker(after) {
    return h("div", { class: "segmented pop-seg pop-sig", role: "radiogroup", "aria-label": "Time signature" },
      TIME_SIGS.map((t) => h("button", { type: "button", role: "radio", "aria-checked": String(t.id === sigNow().id),
        title: t.compound ? `${t.id}: ${t.beats} dotted-quarter beats per bar, in threes` : `${t.id}: ${t.beats} beats per bar`,
        onclick: () => { setTimeSig(t.id); if (after) after(); } }, t.id)));
  }
  function sigPopover(anchor) {
    openPopover(anchor,
      h("div", { class: "pop-title", text: "Time signature" }),
      sigPicker(() => sigPopover(anchor)),
      h("p", { class: "ex-note", text: "Sets the bars on the ruler, the metronome accents and the beat dots. 6/8 and 12/8 count the dotted quarter, clicking in threes." }));
  }

  // ------------------------------------------------------------------ master fader
  const masterEl = {
    range: $("#master-vol"), out: $("#master-out"), reset: $("#mix-reset"),
  };
  function renderMaster() {
    const v = Math.round(masterGain() * 100);
    masterEl.range.value = String(v);
    masterEl.out.textContent = v === 0 ? "off" : `${v}%`;
    masterEl.range.style.setProperty("--fill", `${(v / 150) * 100}%`);
    const flat = v === 100 && STEMS.every((s) => current.mix.vol[s] === 1);
    masterEl.reset.disabled = flat;
  }
  masterEl.range.addEventListener("input", () => {
    if (!current) return;
    current.mix.master = Number(masterEl.range.value) / 100;
    if (player) player.setVolume(masterGain());
    renderMaster();
    saveMix();
  });
  masterEl.range.addEventListener("dblclick", () => {
    if (!current) return;
    current.mix.master = 1;
    if (player) player.setVolume(1);
    renderMaster();
    saveMix();
  });
  masterEl.reset.addEventListener("click", () => {
    if (!current) return;
    current.mix.master = 1;
    for (const s of STEMS) current.mix.vol[s] = 1;
    for (const r of els.tracks.querySelectorAll(".lane-head input[type=range]")) r.value = "100";
    if (player) player.setVolume(1);
    mixChanged();
  });

  async function confirmFact(change) {
    closePopover();
    try {
      const { confirmed } = await api(`/api/stems/${current.id}/analysis`, {
        method: "PATCH", body: JSON.stringify({ key: "keep", tempo: "keep", ...change }),
      });
      const tempoChanged = confirmed.tempo !== current.confirmed.tempo;
      applyConfirmed(confirmed);
      if (tempoChanged && confirmed.tempo) notify(`Tempo set to ${confirmed.tempo} BPM and the click is lined up with the drums.`, "info");
    } catch (err) { notify(err.message); }
  }

  function applyConfirmed(confirmed) {
    current.confirmed = { nudge_ms: 0, offset: null, ...confirmed };
    if (metro) metro.reset();
    renderFacts();
    renderKey();
    renderLoop();
    staticDirty = true;
    draw();
  }

  // ------------------------------------------------------------------ popovers
  let popoverAnchor = null;
  function openPopover(anchor, ...content) {
    els.popover.replaceChildren(...content.filter(Boolean));
    els.popover.hidden = false;
    popoverAnchor = anchor;
    const r = anchor.getBoundingClientRect();
    const pw = els.popover.offsetWidth;
    const ph = els.popover.offsetHeight;
    let left = clamp(r.left + r.width / 2 - pw / 2, 12, window.innerWidth - pw - 12);
    let top = r.bottom + 8;
    if (top + ph > window.innerHeight - 12) top = Math.max(12, r.top - ph - 8);
    els.popover.style.left = `${left}px`;
    els.popover.style.top = `${top}px`;
    const first = els.popover.querySelector("button, input");
    if (first) first.focus({ preventScroll: true });
  }
  function closePopover() {
    if (els.popover.hidden) return;
    els.popover.hidden = true;
    els.popover.replaceChildren();
    if (popoverAnchor && document.contains(popoverAnchor)) popoverAnchor.focus({ preventScroll: true });
    popoverAnchor = null;
  }
  document.addEventListener("pointerdown", (e) => {
    if (!els.popover.hidden && !els.popover.contains(e.target) && e.target !== popoverAnchor) closePopover();
  });

  function keyPopover(anchor) {
    const est = current.analysis.key || {};
    const chosen = keyNow();
    const cands = (est.candidates || []).slice(0, 5);
    const list = h("div", { class: "pop-list" }, cands.map((c, i) => {
      const note = i === 0 ? "best match" : c.relative ? `relative ${c.mode} (same notes)` : "also likely";
      return h("button", { type: "button", class: `pop-item ${sameKey(c, chosen) ? "on" : ""}`,
        onclick: () => confirmFact({ key: { tonic: c.tonic, mode: c.mode } }) },
        h("strong", { text: keyText(c) }), h("small", { text: note }));
    }));
    const grid = h("div", { class: "pop-keys" },
      ["major", "minor"].map((mode) => h("div", { class: "pop-keyrow" },
        h("span", { class: "pop-keymode", text: mode === "major" ? "Major" : "Minor" }),
        NOTES.map((n) => {
          const k = { tonic: n, mode };
          return h("button", { type: "button", class: `pop-key ${sameKey(k, chosen) ? "on" : ""}`, text: mode === "minor" ? `${n}m` : n,
            title: keyText(k), onclick: () => confirmFact({ key: k }) });
        }))));
    openPopover(anchor,
      h("div", { class: "pop-title", text: "What key is it in?" }),
      cands.length ? list : null,
      h("div", { class: "pop-sub", text: "All keys" }),
      grid,
      current.confirmed.key ? h("button", { type: "button", class: "btn btn-link btn-sm", text: "Forget my choice and use the estimate",
        onclick: () => confirmFact({ key: null }) }) : null);
  }

  function tempoPopover(anchor) {
    const est = current.analysis.tempo || {};
    const base = bpmNow() || est.bpm;
    const input = h("input", { type: "number", min: "30", max: "300", step: "0.1", value: base ? String(Math.round(base * 10) / 10) : "", "aria-label": "Tempo in BPM" });
    const options = base ? [
      { bpm: base, label: `${Math.round(base)}`, note: "as detected" },
      { bpm: base / 2, label: `${Math.round(base / 2)}`, note: "half time" },
      { bpm: base * 2, label: `${Math.round(base * 2)}`, note: "double time" },
    ].filter((o) => o.bpm >= 30 && o.bpm <= 300) : [];
    const taps = [];
    const tapOut = h("span", { class: "pop-tapout", text: "Tap at least 4 times" });
    const tapBtn = h("button", { type: "button", class: "btn btn-ghost pop-tap", text: "Tap along" });
    tapBtn.addEventListener("pointerdown", () => {
      const now = performance.now();
      if (taps.length && now - taps[taps.length - 1] > 2000) taps.length = 0;
      taps.push(now);
      if (taps.length > 9) taps.shift();
      if (taps.length >= 4) {
        const span = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
        const bpm = Math.round((60000 / span) * 10) / 10;
        input.value = String(bpm);
        tapOut.textContent = `${Math.round(bpm)} BPM`;
      } else {
        tapOut.textContent = `Keep tapping… ${4 - taps.length}`;
      }
    });
    const set = () => {
      const v = parseFloat(input.value);
      if (!(v >= 30 && v <= 300)) { input.focus(); input.select(); return; }
      confirmFact({ tempo: v });
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") set(); });
    openPopover(anchor,
      h("div", { class: "pop-title", text: "What's the tempo?" }),
      options.length ? h("div", { class: "pop-list pop-row" }, options.map((o) =>
        h("button", { type: "button", class: "pop-item", onclick: () => confirmFact({ tempo: Math.round(o.bpm * 10) / 10 }) },
          h("strong", { text: o.label }), h("small", { text: o.note })))) : null,
      h("div", { class: "pop-sub", text: "Or type it, or tap along" }),
      h("div", { class: "pop-inline" }, input, h("span", { class: "pop-unit", text: "BPM" }),
        h("button", { type: "button", class: "btn btn-primary btn-sm", text: "Set", onclick: set })),
      h("div", { class: "pop-inline" }, tapBtn, tapOut),
      current.confirmed.tempo ? h("button", { type: "button", class: "btn btn-link btn-sm", text: "Forget my choice and use the estimate",
        onclick: () => confirmFact({ tempo: null }) }) : null);
  }

  // ------------------------------------------------------------------ transport: key, speed
  function renderKey() {
    const st = current.mix.semitones;
    els.keyValue.textContent = stLabel(st);
    els.keyValue.classList.toggle("changed", st !== 0);
    els.keyValue.title = st ? "Click to go back to the original key" : "Original key";
    const key = keyNow();
    els.keyResult.textContent = key
      ? (st ? `${keyText(key)} → ${keyText(shiftKey(key, st))}` : keyText(key))
      : (st ? `${Math.abs(st)} semitone${Math.abs(st) === 1 ? "" : "s"} ${st > 0 ? "up" : "down"}` : "");
  }
  function setSemitones(st) {
    current.mix.semitones = clamp(st, -12, 12);
    if (player) player.setParams({ semitones: current.mix.semitones });
    renderKey();
    renderFacts();
    saveMix();
  }
  els.keyDown.addEventListener("click", () => setSemitones(current.mix.semitones - 1));
  els.keyUp.addEventListener("click", () => setSemitones(current.mix.semitones + 1));
  els.keyValue.addEventListener("click", () => setSemitones(0));
  els.speed.addEventListener("change", () => {
    current.mix.speed = parseFloat(els.speed.value);
    if (player) player.setParams({ rate: current.mix.speed });
    renderFacts();
    saveMix();
  });

  // ------------------------------------------------------------------ transport: play / seek
  function syncPlayButton() {
    const playing = !!(player && player.playing);
    if (!playing) requestAnimationFrame(paintDots);
    els.play.classList.toggle("playing", playing);
    els.play.setAttribute("aria-label", playing ? "Pause" : "Play");
    els.play.title = playing ? "Pause (Space)" : "Play (Space)";
  }
  async function togglePlay() {
    if (!player) return;
    if (player.playing) player.pause();
    else await player.play();
    syncPlayButton();
    tick();
  }
  function seekTo(t) {
    if (!player) return;
    player.seek(t);
    draw();
  }
  /** "1:23", "1:23.5", "83" or "0:01:23" → seconds; "b12" / "bar 12" / "b12.3" → that bar (and beat). */
  function parseJump(text) {
    const v = text.trim().toLowerCase().replace(",", ".");
    let m = /^(?:b|bar)\s*(\d+)(?:\.(\d+))?$/.exec(v);
    if (m) {
      const g = beatGrid(true);
      if (!g) return { error: "Set the tempo first to jump to a bar." };
      const beat = m[2] ? Number(m[2]) - 1 : 0;
      if (beat >= g.beats) return { error: `There are only ${g.beats} beats in a bar.` };
      return { t: g.t((Number(m[1]) - 1) * g.beats + beat) };
    }
    m = /^(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d*)?)$/.exec(v);
    if (!m) return { error: "Type a time like 1:23, or a bar like b12." };
    const parts = [m[1], m[2], m[3]].filter((x) => x != null).map(Number);
    const t = parts.reduce((acc, x) => acc * 60 + x, 0);
    if (t > current.duration) return { error: `The song is only ${fmtTime(current.duration)} long.` };
    return { t };
  }
  function startJump() {
    if (!current || !player || $(".lcd-input")) return;
    const input = h("input", { type: "text", class: "lcd-main lcd-input", value: fmtTime(player.position(), true),
      "aria-label": "Jump to a time or bar", spellcheck: "false", autocomplete: "off" });
    let done = false;
    const finish = (go) => {
      if (done) return;
      if (go) {
        const r = parseJump(input.value);
        if (r.error) { notify(r.error, "info"); input.select(); return; }
        notify("");
        seekTo(clamp(r.t, 0, current.duration));
      }
      done = true;
      input.remove();
      els.pos.hidden = false;
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); finish(false); }
    });
    input.addEventListener("blur", () => finish(false));
    els.pos.hidden = true;
    els.pos.after(input);
    input.focus();
    input.select();
  }
  els.pos.addEventListener("click", startJump);
  els.pos.title = "Jump to… type a time (1:23) or a bar (b12). Shortcut: J";
  els.play.addEventListener("click", togglePlay);
  els.startBtn.addEventListener("click", () => seekTo(hasLoop() && current.mix.loop.on ? current.mix.loop.start : 0));
  els.backBtn.addEventListener("click", () => player && seekTo(player.position() - 5));
  els.fwdBtn.addEventListener("click", () => player && seekTo(player.position() + 5));

  let rafId = 0;
  function tick() {
    if (rafId) return;
    const frame = () => {
      rafId = 0;
      if (!current || !player) return;
      if (player.playing && !player.loopLen() && player.position() >= current.duration - 0.01) {
        player.pause();
        player.pos = current.duration;
        syncPlayButton();
      }
      draw();
      paintDots();
      if (player.playing) rafId = requestAnimationFrame(frame);
    };
    rafId = requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------------ loop
  function snapTime(t, free) {
    const g = beatGrid();
    if (!g || free) return clamp(t, 0, current.duration);
    return clamp(g.t(Math.round(g.x(t))), 0, current.duration);
  }
  function defaultLoopLength() {
    const g = beatGrid();
    return g ? g.bar * 4 : 8;
  }
  function barAt(t) {
    const g = beatGrid();
    return g ? Math.floor(g.x(t + 1e-6) / g.beats) + 1 : null;
  }
  function setLoop(loop, { seekIn = false } = {}) {
    current.mix.loop = loop;
    if (player) {
      player.setLoop(loop);
      if (seekIn && loop.on) {
        const p = player.position();
        if (p < loop.start || p >= loop.end) player.seek(loop.start);
      }
    }
    renderLoop();
    saveMix();
    draw();
  }
  function hasLoop() { return current.mix.loop.end - current.mix.loop.start > 0.05; }
  function renderLoop() {
    const l = current.mix.loop;
    const defined = hasLoop();
    els.loopOn.setAttribute("aria-pressed", String(defined && l.on));
    els.loopClear.hidden = !defined;
    if (!defined) {
      els.loopRange.textContent = "Drag on the tracks";
      els.loopRange.classList.remove("set");
      return;
    }
    const g = beatGrid();
    let text = `${fmtTime(l.start, true)} – ${fmtTime(l.end, true)}`;
    if (g) {
      const bars = (g.x(l.end) - g.x(l.start)) / g.beats;
      const whole = Math.abs(bars - Math.round(bars)) < 0.02;
      text += ` · bar ${barAt(l.start)}${whole ? `, ${Math.round(bars)} bar${Math.round(bars) === 1 ? "" : "s"}` : ""}`;
    }
    els.loopRange.textContent = text;
    els.loopRange.classList.add("set");
  }
  els.loopA.addEventListener("click", () => {
    if (!player) return;
    const start = snapTime(player.position(), true);
    let end = current.mix.loop.end;
    if (!hasLoop() || end <= start + 0.25) end = Math.min(current.duration, start + defaultLoopLength());
    setLoop({ start, end, on: true });
  });
  els.loopB.addEventListener("click", () => {
    if (!player) return;
    const end = snapTime(player.position(), true);
    let start = current.mix.loop.start;
    if (!hasLoop() || start >= end - 0.25) start = Math.max(0, end - defaultLoopLength());
    setLoop({ start, end, on: true });
  });
  function toggleLoop() {
    if (!current) return;
    if (!hasLoop()) {
      const p = player ? player.position() : 0;
      const start = snapTime(p, false);
      setLoop({ start, end: Math.min(current.duration, start + defaultLoopLength()), on: true }, { seekIn: true });
      return;
    }
    setLoop({ ...current.mix.loop, on: !current.mix.loop.on }, { seekIn: !current.mix.loop.on });
  }
  els.loopOn.addEventListener("click", toggleLoop);
  els.loopClear.addEventListener("click", () => setLoop({ start: 0, end: 0, on: false }));

  // ================================================================== groove (micro-timing)
  // Every hit in the drums (or bass) is matched to the nearest 16th (triplet in 3-feels) of the click
  // grid. delta = hit - grid point: within ±tol ms it's on the beat, earlier is pushed, later is laid back.
  // Bars where the music has left the grid altogether (free-time intros, rubato) are found and left out.
  const GROOVE = {
    on: { color: "#10B981", label: "On the beat" },
    ahead: { color: "#06B6D4", label: "Ahead (pushed)" },
    behind: { color: "#F59E0B", label: "Behind (laid back)" },
    off: { color: "#94A3B8", label: "Off the grid" },
  };
  const GROOVE_TOL_MIN = 5, GROOVE_TOL_MAX = 40, GROOVE_TOL_STEP = 5;   // ms
  const GROOVE_MIN_STRENGTH = 0.15;   // ghost notes and bleed are drawn faintly but not counted
  const FREE_ALIGN_MS = 25;           // "near the grid" for the free-time test
  const NO_DRUMS_DB = -24;            // a bar this far below the drums' loud parts: they aren't playing
  const grooveCfg = () => {
    const cfg = { show: true, source: "drums", tol: 20, grid: "auto", ...(current.mix.groove || {}), source: "drums" };
    const t = Math.round(Number(cfg.tol) / 5) * 5;
    cfg.tol = Number.isFinite(t) ? Math.min(40, Math.max(5, t)) : 20;
    return cfg;
  };
  const onsetCache = {};              // `${id}:${stem}` -> data | Promise
  let grooveMemo = { key: "", result: null };

  function loadOnsets() {
    if (!current) return;
    const { source } = grooveCfg();
    const k = `${current.id}:${source}`;
    if (onsetCache[k]) return;
    const id = current.id;
    onsetCache[k] = api(`/api/stems/${id}/onsets?stem=${source}`).then((data) => {
      onsetCache[k] = data;
      if (current && current.id === id) { grooveMemo.key = ""; staticDirty = true; draw(); renderGroove(); }
    }).catch((err) => { delete onsetCache[k]; notify(err.message); });
    renderGroove();
  }
  const onsetData = () => {
    const d = current && onsetCache[`${current.id}:${grooveCfg().source}`];
    return d && !(d instanceof Promise) ? d : null;
  };
  /** Which grid the playing is measured against: 16ths, or triplets for shuffles / 6/8. "auto" picks
   *  whichever one the hits actually land on (straight wins unless triplets fit clearly better). */
  let autoDivMemo = { key: "", div: 4 };
  function grooveDiv(g) {
    const cfg = grooveCfg();
    if (cfg.grid === "16") return 4;
    if (cfg.grid === "3") return 3;
    const data = onsetData();
    if (!data) return sigNow().compound ? 3 : 4;
    const key = `${current.id}|${g.key}`;
    if (autoDivMemo.key === key) return autoDivMemo.div;
    const near = (div) => {
      let n = 0;
      data.times.forEach((t, i) => {
        if (data.strength[i] < GROOVE_MIN_STRENGTH) return;
        const dt = t - g.t(Math.round(g.x(t) * div) / div);
        if (Math.abs(dt) <= FREE_ALIGN_MS / 1000 / 2) n++;
      });
      return n;
    };
    const n16 = near(4);
    const n3 = near(3);
    const div = n3 > n16 * (sigNow().compound ? 0.9 : 1.15) ? 3 : 4;
    autoDivMemo = { key, div };
    return div;
  }
  const grooveStep = (g) => g.beat / grooveDiv(g);
  const grooveClass = (d, tol) => (d == null ? "off" : d < -tol ? "ahead" : d > tol ? "behind" : "on");

  /** Changes whenever the groove numbers would: grid, source, window, loop. "" = nothing to show. */
  function grooveKey() {
    if (!current) return "";
    const g = beatGrid(true);
    if (!g || !onsetData()) return "";
    const cfg = grooveCfg();
    const l = current.mix.loop;
    const inLoop = l.on && l.end - l.start > 0.05;
    return [current.id, cfg.source, cfg.tol, cfg.grid, cfg.show, g.key, grooveStep(g), inLoop ? `${l.start}-${l.end}` : "all"].join("|");
  }

  /** Hits classified against the grid, per-bar summary, free-time runs and the breakdown. */
  function analyseGroove() {
    const data = onsetData();
    const g = beatGrid(true);
    if (!data || !g) return null;
    const cfg = grooveCfg();
    const l = current.mix.loop;
    const inLoop = l.on && l.end - l.start > 0.05;
    const div = grooveDiv(g);
    const step = grooveStep(g);
    const key = grooveKey();
    if (grooveMemo.key === key) return grooveMemo.result;

    const hits = data.times.map((t, i) => {
      const dt = t - g.t(Math.round(g.x(t) * div) / div);
      const maxMatch = Math.min(0.4 * g.beatAt(t) / div, 0.06);   // further than this from any 16th: not "a groove"
      const d = Math.abs(dt) <= maxMatch ? dt * 1000 : null;
      return { t, s: data.strength[i], d, cls: grooveClass(d, cfg.tol) };
    });

    // --- per bar: grid alignment, IOI regularity and pulse clarity -> free time?
    const bars = [];
    const firstBar = Math.floor(g.x(0) / g.beats);
    let hi = 0;
    for (let b = firstBar; g.t(b * g.beats) < current.duration; b++) {
      const t0 = g.t(b * g.beats);
      const t1 = g.t((b + 1) * g.beats);
      while (hi < hits.length && hits[hi].t < t0) hi++;
      const strong = [];
      for (let j = hi; j < hits.length && hits[j].t < t1; j++) if (hits[j].s >= GROOVE_MIN_STRENGTH) strong.push(hits[j]);
      const near = strong.filter((x) => x.d != null && Math.abs(x.d) <= FREE_ALIGN_MS).length;
      let iois = 0; let regular = 0;
      for (let j = 1; j < strong.length; j++) {
        const ioi = strong[j].t - strong[j - 1].t;
        const st = g.mapped ? (t1 - t0) / g.beats / div : step;
        const n = Math.round(ioi / st);
        iois++;
        if (n >= 1 && Math.abs(ioi - n * st) <= FREE_ALIGN_MS / 1000) regular++;
      }
      const w0 = Math.max(0, Math.floor((t0 + t1) / 2 / data.hop - data.window / data.hop / 2));
      const cl = data.clarity.slice(w0, w0 + Math.max(1, Math.round((t1 - t0) / data.hop)));
      const clarity = cl.length ? cl.reduce((a, v) => a + v, 0) / cl.length : 0;
      const matched = strong.filter((x) => x.d != null).map((x) => x.d).sort((a, z) => a - z);
      const median = matched.length ? matched[Math.floor(matched.length / 2)] : null;
      const align = strong.length ? near / strong.length : 1;
      const ioiFit = iois ? regular / iois : 1;
      // How loud the drums are in this bar (mean power of the 0.25 s values), vs their loud parts.
      let silent = false;
      if (data.loud && data.loud.length) {
        const a = Math.max(0, Math.floor(t0 / data.loud_hop));
        const z = Math.min(data.loud.length, Math.max(a + 1, Math.ceil(t1 / data.loud_hop)));
        let p = 0;
        for (let j = a; j < z; j++) p += 10 ** (data.loud[j] / 10);
        silent = z > a && 10 * Math.log10(p / (z - a)) < NO_DRUMS_DB;
      }
      const free = !silent && strong.length >= 3 && align < 0.3 && (clarity < 0.3 || ioiFit < 0.4);
      bars.push({ t0, t1, n: strong.length, median, silent, free,
        cls: !silent && matched.length >= 2 ? grooveClass(median, cfg.tol) : null, align, ioiFit, clarity });
    }
    // Free time only counts when it lasts 2 s or more (one odd fill isn't free time).
    for (let i = 0; i < bars.length;) {
      if (!bars[i].free) { i++; continue; }
      let j = i;
      while (j < bars.length && bars[j].free) j++;
      if (bars[j - 1].t1 - bars[i].t0 < 2) for (let k = i; k < j; k++) bars[k].free = false;
      i = j;
    }
    const barAt = (t) => bars[Math.floor(g.x(t) / g.beats) - firstBar];
    const freeAt = (t) => { const b = barAt(t); return !!b && b.free; };
    // Hits where the drums aren't playing are bleed from other instruments, not drumming.
    for (const x of hits) { const b = barAt(x.t); x.quiet = !!b && b.silent; }
    const freeRuns = [];
    for (const b of bars) {
      if (!b.free) continue;
      const last = freeRuns[freeRuns.length - 1];
      if (last && Math.abs(last.end - b.t0) < 1e-6) last.end = b.t1; else freeRuns.push({ start: b.t0, end: b.t1 });
    }

    // --- breakdown (loop if there is one, else the whole song), free-time left out
    const counts = { on: 0, ahead: 0, behind: 0, off: 0 };
    let sum = 0; let nMatched = 0; let nearAll = 0; let regAll = 0; let ioiAll = 0;
    for (const x of hits) {
      if (x.s < GROOVE_MIN_STRENGTH || x.quiet || freeAt(x.t)) continue;
      if (inLoop && (x.t < l.start || x.t >= l.end)) continue;
      counts[x.cls]++;
      if (x.d != null) { sum += x.d; nMatched++; if (Math.abs(x.d) <= FREE_ALIGN_MS) nearAll++; }
    }
    for (const b of bars) {
      if (b.free || b.silent || (inLoop && (b.t1 <= l.start || b.t0 >= l.end))) continue;
      regAll += b.ioiFit * Math.max(0, b.n - 1); ioiAll += Math.max(0, b.n - 1);
    }
    const graded = counts.on + counts.ahead + counts.behind;
    const pct = (n) => (graded ? Math.round((n / graded) * 100) : 0);
    const total = graded + counts.off;
    const result = {
      hits, bars, freeRuns, inLoop,
      stats: {
        graded, off: counts.off, on: pct(counts.on), ahead: pct(counts.ahead), behind: pct(counts.behind),
        mean: nMatched ? sum / nMatched : 0,
        // Hits keep a steady rhythm (regular gaps) but don't sit on the grid: the click is in the wrong place.
        phaseSuspect: total >= 16 && nearAll / total < 0.35 && ioiAll >= 8 && regAll / ioiAll > 0.6,
      },
    };
    grooveMemo = { key, result };
    return result;
  }

  /** The Groove lane (between the ruler and the tracks): one dot per drum hit, up = ahead of the
   *  click, down = behind, with the on-the-beat window shaded, a line through each bar's average
   *  (drift shows as a slope) and the per-bar colour strip along the bottom. */
  const GROOVE_H = 64;
  const GROOVE_RANGE_MS = 50;         // the lane shows ±50 ms; anything further sits on the edge
  const grooveH = () => (current && grooveCfg().show ? GROOVE_H : 0);
  function drawGroove(c, pps) {
    const gh = grooveH();
    if (!gh) return;
    const { w } = cv;
    const top = RULER;
    const col = colors();
    const strip = 5;
    const plotTop = top + 6;
    const plotH = gh - strip - 12;
    const mid = plotTop + plotH / 2;
    const yOf = (d) => mid + (clamp(d, -GROOVE_RANGE_MS, GROOVE_RANGE_MS) / GROOVE_RANGE_MS) * (plotH / 2);
    c.fillStyle = col.surface2;
    c.fillRect(0, top, w, gh);
    c.fillStyle = col.lineStrong;
    c.fillRect(0, top + gh - 1, w, 1);
    const r = analyseGroove();
    c.font = `600 9.5px ${cssVar("--font")}`;
    c.textBaseline = "middle";
    if (!r) {
      c.fillStyle = col.ink3;
      c.fillText(beatGrid(true) ? "Measuring the drums…" : "Set the tempo to see how the drums sit against the click", 8, mid);
      return;
    }
    const cfg = grooveCfg();
    // on-the-beat window + centre line (the click)
    c.globalAlpha = 0.13;
    c.fillStyle = GROOVE.on.color;
    c.fillRect(0, yOf(-cfg.tol), w, yOf(cfg.tol) - yOf(-cfg.tol));
    c.globalAlpha = 0.55;
    c.fillStyle = col.lineStrong;
    c.fillRect(0, Math.round(mid), w, 1);
    c.globalAlpha = 1;
    // free time: hatched inside the lane
    for (const f of r.freeRuns) {
      const x0 = f.start * pps; const x1 = Math.min(w, f.end * pps);
      c.save();
      c.beginPath(); c.rect(x0, top, x1 - x0, gh - 1); c.clip();
      c.globalAlpha = 0.22; c.strokeStyle = GROOVE.off.color; c.lineWidth = 1;
      c.beginPath();
      for (let x = x0 - gh; x < x1; x += 6) { c.moveTo(x, top + gh); c.lineTo(x + gh, top); }
      c.stroke();
      c.restore();
      if (x1 - x0 > 56) { c.fillStyle = GROOVE.off.color; c.fillText("FREE TIME", x0 + 5, top + 10); }
    }
    // dots (bars without drums stay empty)
    for (const x of r.hits) {
      if (x.quiet || x.d == null || x.s < GROOVE_MIN_STRENGTH) continue;
      const px = x.t * pps;
      if (px < 0 || px > w) continue;
      c.globalAlpha = 0.35 + 0.5 * Math.min(1, x.s);
      c.fillStyle = GROOVE[x.cls].color;
      c.fillRect(px - 1, yOf(x.d) - 1, 2.2, 2.2);
    }
    c.globalAlpha = 1;
    // each bar's average: a line, so drift and pushes are easy to see
    c.strokeStyle = col.ink;
    c.globalAlpha = 0.55;
    c.lineWidth = 1.25;
    c.beginPath();
    let pen = false;
    for (const b of r.bars) {
      if (b.silent || b.free || b.median == null || !b.cls) { pen = false; continue; }
      const x = ((b.t0 + b.t1) / 2) * pps;
      if (pen) c.lineTo(x, yOf(b.median)); else { c.moveTo(x, yOf(b.median)); pen = true; }
    }
    c.stroke();
    c.globalAlpha = 1;
    // per-bar colour strip along the bottom
    for (const b of r.bars) {
      if (!b.cls || b.free || b.silent) continue;
      c.fillStyle = GROOVE[b.cls].color;
      c.fillRect(b.t0 * pps + 0.5, top + gh - strip - 1, Math.max(1, (b.t1 - b.t0) * pps - 1), strip);
    }
    // scale
    c.fillStyle = col.ink3;
    c.fillText("ahead", 6, plotTop + 4);
    c.fillText("behind", 6, plotTop + plotH - 4);
  }

  // ------------------------------------------------------------------ groove badge + popover
  const grooveBtn = $("#groove-btn");
  function grooveBar(stats) {
    return h("span", { class: "groove-bar", "aria-hidden": "true" },
      ["ahead", "on", "behind"].map((k) => h("i", { style: `width:${stats[k]}%;background:${GROOVE[k].color}` })));
  }
  const grooveHead = $("#groove-head");
  function layoutGroove() {
    const gh = grooveH();
    if (els.tracks.style.getPropertyValue("--groove-h") !== `${gh}px`) {
      els.tracks.style.setProperty("--groove-h", `${gh}px`);
      grooveHead.hidden = !gh;
      staticDirty = true;   // the canvas is resized by its ResizeObserver
    }
    const tol = $("#groove-head-tol");
    if (tol) tol.textContent = `±${grooveCfg().tol} ms`;
  }
  $("#groove-head-tol").addEventListener("click", (e) => groovePopover(e.currentTarget));

  function renderGroove() {
    if (!current) return;
    layoutGroove();
    const g = beatGrid(true);
    const loading = onsetCache[`${current.id}:${grooveCfg().source}`] instanceof Promise;
    const r = g ? analyseGroove() : null;
    grooveBtn.classList.toggle("dim", !grooveCfg().show);
    if (!g) { grooveBtn.replaceChildren(h("span", { class: "groove-label", text: "Groove" }), h("small", { text: "set the tempo" })); return; }
    if (!r) { grooveBtn.replaceChildren(h("span", { class: "groove-label", text: "Groove" }), h("small", { text: loading ? "measuring…" : "" })); return; }
    const s = r.stats;
    if (!s.graded) { grooveBtn.replaceChildren(h("span", { class: "groove-label", text: "Groove" }), h("small", { text: "no hits" })); return; }
    grooveBtn.replaceChildren(grooveBar(s),
      h("small", {}, h("b", { style: `color:${GROOVE.on.color}`, text: `${s.on}%` }), " on · ",
        h("b", { style: `color:${GROOVE.behind.color}`, text: `${s.behind}%` }), " behind · ",
        h("b", { style: `color:${GROOVE.ahead.color}`, text: `${s.ahead}%` }), " ahead"));
    grooveBtn.title = `Groove timing of the ${grooveCfg().source}${r.inLoop ? " in the loop" : ""} against the click (G shows/hides it on the tracks)`;
  }
  function setGroove(change) {
    current.mix.groove = { ...grooveCfg(), ...change };
    grooveMemo.key = "";
    saveMix();
    loadOnsets();
    staticDirty = true;
    draw();
    renderGroove();
  }
  function groovePopover(anchor) {
    if (!beatGrid(true)) { notify("Set the tempo first: the groove is measured against the click."); return; }
    const cfg = grooveCfg();
    const r = analyseGroove();
    const s = r && r.stats;
    const seg = (items, isOn, onPick) => h("div", { class: "segmented pop-seg", role: "radiogroup" },
      items.map((it) => h("button", { type: "button", role: "radio", "aria-checked": String(isOn(it)),
        onclick: () => { onPick(it); groovePopover(anchor); } }, it.label)));
    const src = cfg.source === "bass" ? "bass" : "drums";
    const mean = s ? Math.round(s.mean * 10) / 10 : 0;
    const feel = !s || !s.graded ? "" : Math.abs(mean) < 2 ? `On average the ${src} sit right on the click.`
      : `On average the ${src} sit ${Math.abs(mean)} ms ${mean > 0 ? "behind" : "ahead of"} the click.`;
    const legend = h("div", { class: "groove-legend" }, ["on", "behind", "ahead", "off"].map((k) =>
      h("div", {}, h("i", { style: `background:${GROOVE[k].color}` }), h("span", {
        text: k === "on" ? `On the beat (within ±${cfg.tol} ms)` : k === "behind" ? `Behind, laid back (more than ${cfg.tol} ms late)`
          : k === "ahead" ? `Ahead, pushed (more than ${cfg.tol} ms early)` : `Off the grid (between ${grooveDiv(beatGrid(true)) === 3 ? "triplets" : "16ths"}, e.g. swing or flams)` }),
      s && k !== "off" ? h("b", { text: `${s[k]}%` }) : null)));
    openPopover(anchor,
      h("div", { class: "pop-title", text: "Groove timing" }),
      h("p", { class: "ex-note", text: `How each ${src === "drums" ? "drum hit" : "bass note"} lines up with the click${r && r.inLoop ? " (in the loop)" : ""}. Change the click's sync or set it by ear and this updates live.` }),
      s && s.graded ? h("div", { class: "groove-big" }, grooveBar(s)) : null,
      legend,
      h("p", { class: "ex-note", text: "Bars where the drums aren't playing are left empty." }),
      feel ? h("p", { class: "groove-feel", text: feel }) : null,
      r && r.freeRuns.length ? h("p", { class: "ex-note", text: `${r.freeRuns.length} free-time section${r.freeRuns.length > 1 ? "s" : ""} (no steady pulse) shaded grey and left out of the numbers.` }) : null,
      s && s.phaseSuspect ? h("p", { class: "groove-warn", text: "The playing is steady but mostly misses the grid: the click is probably out of phase. Try Sync to the music in the metronome menu, or Set by ear." }) : null,
      h("div", { class: "pop-sub", text: "Grid" }),
      seg([{ id: "auto", label: `Auto (${grooveDiv(beatGrid(true)) === 3 ? "triplets" : "16ths"})` }, { id: "16", label: "16ths" }, { id: "3", label: "Triplets" }],
        (x) => x.id === cfg.grid, (x) => setGroove({ grid: x.id })),
      h("div", { class: "pop-sub", text: "On-the-beat window" }),
      (() => {
        const out = h("span", { class: "pop-unit groove-tol-out", text: `±${cfg.tol} ms` });
        const range = h("input", { type: "range", min: String(GROOVE_TOL_MIN), max: String(GROOVE_TOL_MAX),
          step: String(GROOVE_TOL_STEP), value: String(cfg.tol), "aria-label": "On-the-beat window in milliseconds" });
        // Live while dragging (tracks + badge); the popover's numbers refresh when you let go.
        range.addEventListener("input", () => { out.textContent = `±${range.value} ms`; setGroove({ tol: Number(range.value) }); });
        range.addEventListener("change", () => groovePopover(anchor));
        return h("div", { class: "pop-inline" }, range, out);
      })(),
      h("p", { class: "ex-note", text: "Tight studio tracks: ±5–10 ms. Live bands drift a little, so ±20–30 ms is fairer." }),
      h("label", { class: "ex-check groove-show" },
        h("input", { type: "checkbox", checked: cfg.show ? "" : null, onchange: (e) => { setGroove({ show: e.target.checked }); } }),
        h("span", { text: "Show the Groove lane (G)" })));
  }
  grooveBtn.addEventListener("click", () => groovePopover(grooveBtn));

  // ================================================================== canvas
  const cv = { ctx: els.canvas.getContext("2d"), w: 0, h: 0, dpr: 1, layer: document.createElement("canvas"), hoverX: null };
  let staticDirty = true;
  const lanesTop = () => RULER + grooveH();
  const laneH = () => (cv.h - lanesTop()) / STEMS.length;
  const xOf = (t) => (current.duration ? (t / current.duration) * cv.w : 0);
  const tOf = (x) => clamp((x / cv.w) * current.duration, 0, current.duration);

  function layoutCanvas() {
    const r = els.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    cv.dpr = window.devicePixelRatio || 1;
    cv.w = r.width;
    cv.h = r.height;
    for (const c of [els.canvas, cv.layer]) {
      c.width = Math.round(r.width * cv.dpr);
      c.height = Math.round(r.height * cv.dpr);
    }
    staticDirty = true;
  }
  new ResizeObserver(() => { if (current) { layoutCanvas(); draw(); } }).observe(els.canvas);
  new MutationObserver(() => { if (current) { staticDirty = true; draw(); } })
    .observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  function colors() {
    return {
      line: cssVar("--line"), lineStrong: cssVar("--line-strong"), ink: cssVar("--ink"), ink2: cssVar("--ink-2"),
      ink3: cssVar("--ink-3"), surface: cssVar("--surface"), surface2: cssVar("--surface-2"), accent: cssVar("--accent"),
      lane: Object.fromEntries(STEMS.map((s) => [s, cssVar(`--lane-${s}`)])),
    };
  }

  function niceStep(pxPerSec) {
    for (const s of [1, 2, 5, 10, 15, 30, 60, 120, 300]) if (s * pxPerSec >= 56) return s;
    return 600;
  }

  function drawStatic() {
    const c = cv.layer.getContext("2d");
    const col = colors();
    const { w, h, dpr } = cv;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    c.fillStyle = col.surface;
    c.fillRect(0, 0, w, h);
    c.fillStyle = col.surface2;
    c.fillRect(0, 0, w, RULER);
    const lh = laneH();
    const pps = w / (current.duration || 1);

    // grid + ruler labels
    c.font = `600 10.5px ${cssVar("--font")}`;
    c.textBaseline = "middle";
    const g = beatGrid();
    if (g) {
      const beatPx = g.beat * pps;
      const barPx = g.bar * pps;
      let every = 1;
      while (every * barPx < 30) every *= 2;
      let shownBpm = null;   // with a tempo map: the tempo last written on the ruler, and where it ends
      let tempoEnd = -1;
      for (let k = Math.ceil(g.x(0)); ; k++) {
        const t = g.t(k);
        if (t > current.duration) break;
        if (t < 0) continue;
        const x = Math.round(t * pps) + 0.5;
        const isBar = ((k % g.beats) + g.beats) % g.beats === 0;
        if (!isBar && beatPx < 7) continue;
        c.fillStyle = isBar ? col.lineStrong : col.line;
        c.fillRect(x - 0.5, RULER, 1, h - RULER);
        if (isBar) {
          const bar = Math.round(k / g.beats) + 1;
          if (bar >= 1 && (bar - 1) % every === 0) {
            c.fillStyle = col.ink3;
            c.fillRect(x - 0.5, RULER - 8, 1, 8);
            c.fillStyle = col.ink2;
            c.fillText(String(bar), x + 4, g.mapped ? RULER / 2 + 5 : RULER / 2);
          }
          if (g.mapped && bar >= 1) {
            // A tempo map writes the tempo along the top of the ruler wherever it changes (1.5 BPM or more).
            const bpm = (60 * g.beats * 2) / (g.t(k + g.beats * 2) - t);
            if ((shownBpm == null || Math.abs(bpm - shownBpm) >= 1.5) && x + 3 > tempoEnd) {
              const label = `♩${Math.round(bpm)}`;
              c.save();
              c.font = `700 9px ${cssVar("--font")}`;
              c.fillStyle = TEMPO_INK;
              c.fillText(label, x + 3, 8);
              tempoEnd = x + 3 + c.measureText(label).width + 4;
              c.restore();
              shownBpm = bpm;
            }
          }
        }
      }
    } else {
      const step = niceStep(pps);
      for (let t = 0; t <= current.duration; t += step) {
        const x = Math.round(t * pps) + 0.5;
        c.fillStyle = col.line;
        c.fillRect(x - 0.5, RULER, 1, h - RULER);
        c.fillStyle = col.ink3;
        c.fillRect(x - 0.5, RULER - 8, 1, 8);
        c.fillStyle = col.ink2;
        c.fillText(fmtTime(t), x + 4, RULER / 2);
      }
    }
    c.fillStyle = col.lineStrong;
    c.fillRect(0, RULER - 1, w, 1);

    // waveforms
    STEMS.forEach((stem, i) => {
      const top = lanesTop() + i * lh;
      if (i > 0) { c.fillStyle = col.line; c.fillRect(0, top, w, 1); }
      const peaks = current.peaks[stem];
      if (!peaks || !peaks.length) return;
      const mid = top + lh / 2;
      const amp = lh / 2 - 6;
      const vol = Math.min(1.5, current.mix.vol[stem]);
      c.globalAlpha = audible(stem) ? 1 : 0.22;
      c.fillStyle = col.lane[stem];
      const n = peaks.length;
      c.beginPath();
      for (let x = 0; x < w; x++) {
        const b0 = Math.floor((x / w) * n);
        const b1 = Math.max(b0 + 1, Math.floor(((x + 1) / w) * n));
        let v = 0;
        for (let b = b0; b < b1 && b < n; b++) if (peaks[b] > v) v = peaks[b];
        const hh = Math.max(0.5, v * amp * Math.sqrt(vol || 0));
        c.rect(x, mid - hh, 1, hh * 2);
      }
      c.fill();
      c.globalAlpha = 1;
    });
    drawGroove(c, pps);
    staticDirty = false;
  }

  let lastGrooveKey = null;
  function draw() {
    if (!current || !cv.w || els.session.hidden) return;
    const gk = grooveKey();
    if (gk !== lastGrooveKey) {   // the grid moved (sync, nudge, set by ear, loop...): recolour
      lastGrooveKey = gk;
      staticDirty = true;
      renderGroove();
    }
    if (staticDirty) drawStatic();
    const c = cv.ctx;
    const col = colors();
    const { w, h, dpr } = cv;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.drawImage(cv.layer, 0, 0);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);

    // loop region
    const l = current.mix.loop;
    if (l.end - l.start > 0.05) {
      const x0 = xOf(l.start);
      const x1 = xOf(l.end);
      c.globalAlpha = l.on ? 0.12 : 0.05;
      c.fillStyle = col.accent;
      c.fillRect(x0, RULER, x1 - x0, h - RULER);
      c.globalAlpha = 1;
      c.fillStyle = l.on ? col.accent : col.ink3;
      c.fillRect(x0, 3, x1 - x0, 5);
      c.globalAlpha = l.on ? 0.9 : 0.5;
      c.fillRect(Math.round(x0), RULER, 1.5, h - RULER);
      c.fillRect(Math.round(x1) - 1.5, RULER, 1.5, h - RULER);
      c.globalAlpha = 1;
    }

    // hover
    if (cv.hoverX != null && !(player && player.playing && drag)) {
      c.globalAlpha = 0.35;
      c.fillStyle = col.ink;
      c.fillRect(Math.round(cv.hoverX), 0, 1, h);
      c.globalAlpha = 1;
    }

    // playhead
    const pos = player ? player.position() : 0;
    const x = Math.round(xOf(pos));
    c.fillStyle = col.ink;
    c.fillRect(x - 1, RULER, 2, h - RULER);
    c.beginPath();
    c.moveTo(x - 6, RULER - 9);
    c.lineTo(x + 6, RULER - 9);
    c.lineTo(x, RULER - 1);
    c.closePath();
    c.fill();

    els.pos.textContent = fmtTime(pos, true);
    const bg = beatGrid(true);
    if (bg) {
      const k = Math.floor(bg.x(pos) + 1e-6);
      const bar = Math.floor(k / bg.beats) + 1;
      els.bar.textContent = bar >= 1 ? `BAR ${bar}.${((k % bg.beats) + bg.beats) % bg.beats + 1}` : "BAR –";
    } else {
      els.bar.textContent = "BAR –";
    }
  }

  // ------------------------------------------------------------------ canvas interaction
  let drag = null;
  const EDGE_PX = 7;
  function edgeAt(x) {
    if (!hasLoop()) return null;
    const l = current.mix.loop;
    if (Math.abs(x - xOf(l.start)) <= EDGE_PX) return "start";
    if (Math.abs(x - xOf(l.end)) <= EDGE_PX) return "end";
    return null;
  }
  els.canvas.addEventListener("pointerdown", (e) => {
    if (!current || e.button !== 0) return;
    closePopover();
    const x = e.offsetX;
    const edge = edgeAt(x);
    drag = edge ? { type: "edge", edge } : { type: "pending", x0: x };
    els.canvas.setPointerCapture(e.pointerId);
  });
  els.canvas.addEventListener("pointermove", (e) => {
    if (!current) return;
    const x = clamp(e.offsetX, 0, cv.w);
    cv.hoverX = x;
    if (!drag) {
      els.canvas.style.cursor = edgeAt(x) ? "ew-resize" : "crosshair";
      if (!(player && player.playing)) draw();
      return;
    }
    const free = e.altKey;
    if (drag.type === "pending" && Math.abs(x - drag.x0) > 4) drag = { type: "create", x0: drag.x0 };
    if (drag.type === "create") {
      const a = snapTime(tOf(Math.min(drag.x0, x)), free);
      const b = snapTime(tOf(Math.max(drag.x0, x)), free);
      current.mix.loop = { start: a, end: b, on: true };
      renderLoop();
    } else if (drag.type === "edge") {
      const t = snapTime(tOf(x), free);
      const l = { ...current.mix.loop };
      l[drag.edge] = t;
      if (l.start > l.end) { [l.start, l.end] = [l.end, l.start]; drag.edge = drag.edge === "start" ? "end" : "start"; }
      current.mix.loop = l;
      renderLoop();
    }
    draw();
  });
  function endDrag(e) {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.type === "pending") {
      seekTo(tOf(e.offsetX));
    } else {
      const l = current.mix.loop;
      if (l.end - l.start < 0.25) setLoop({ start: 0, end: 0, on: false });
      else setLoop({ ...l, on: true }, { seekIn: d.type === "create" || !(player && player.playing) });
    }
  }
  els.canvas.addEventListener("pointerup", endDrag);
  els.canvas.addEventListener("pointercancel", () => { drag = null; });
  els.canvas.addEventListener("pointerleave", () => { cv.hoverX = null; if (!drag) draw(); });

  // ------------------------------------------------------------------ keyboard
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!els.sheet.hidden) { closeExport(); return; }
      if (!els.popover.hidden) { closePopover(); return; }
      if (manual && !isTyping(e.target)) { endManual(false); return; }
    }
    if (!current || els.session.hidden || els.viewStudio.hidden || !els.sheet.hidden) return;
    if (isTyping(e.target) || e.metaKey || e.ctrlKey) return;
    const digit = /^Digit([1-4])$/.exec(e.code);
    if (e.code === "Space") {
      e.preventDefault();
      togglePlay();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (!player) return;
      e.preventDefault();
      const g = beatGrid();
      const pos = player.position();
      if (e.shiftKey && g) seekTo(g.t(g.x(pos) + (e.key === "ArrowLeft" ? -g.beats : g.beats)));
      else seekTo(pos + (e.key === "ArrowLeft" ? -5 : 5));
    } else if (e.key === "Home") {
      e.preventDefault();
      seekTo(hasLoop() && current.mix.loop.on ? current.mix.loop.start : 0);
    } else if (digit) {
      e.preventDefault();
      const stem = STEMS[Number(digit[1]) - 1];
      if (e.shiftKey) toggleMute(stem); else toggleSolo(stem, e.altKey);
    } else if ((e.key === "j" || e.key === "J") && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      startJump();
    } else if (e.key === "l" || e.key === "L") {
      toggleLoop();
    } else if ((e.key === "g" || e.key === "G") && !e.shiftKey) {
      e.preventDefault();
      setGroove({ show: !grooveCfg().show });
    } else if (e.key === "c" || e.key === "C") {
      toggleClick();
    } else if (e.key === "t" || e.key === "T") {
      e.preventDefault();
      manualTap();
    } else if (e.key === "[") {
      els.loopA.click();
    } else if (e.key === "]") {
      els.loopB.click();
    }
  });
  // Space on a focused button would also "click" it on keyup.
  document.addEventListener("keyup", (e) => {
    if (e.code === "Space" && current && !els.viewStudio.hidden && els.sheet.hidden && e.target.tagName === "BUTTON") e.preventDefault();
  });

  // ------------------------------------------------------------------ metronome controls
  const clickOn = $("#click-on");
  const clickSettings = $("#click-settings");
  function renderClick() {
    const on = !!(metro && metro.enabled);
    clickOn.setAttribute("aria-pressed", String(on));
    const sound = MET_SOUNDS.find((s) => s.id === metSettings.sound) || MET_SOUNDS[0];
    const sub = MET_SUBS.find((s) => s.n === subNow()) || MET_SUBS[0];
    const a = current ? accentNow() : { id: metSettings.accent, label: metSettings.accent };
    const acc = a.id === "none" ? "" : ` · >${a.label.replace(" & ", "&")}`;
    const sig = current ? `${sigNow().id} · ` : "";
    clickSettings.textContent = `${sig}${sound.short} · ${sub.short}${acc}`;
    clickSettings.title = `Metronome: ${sig}${sound.label}, ${sub.label.toLowerCase()}, accent ${a.label}, volume ${metSettings.volume}%`;
    renderDots();
  }
  function toggleClick() {
    if (!metro) return;
    if (!metro.enabled && !bpmNow()) {
      notify("Set the tempo first (Tempo → Set… at the top), so the click knows where the beats are.");
      return;
    }
    metro.setEnabled(!metro.enabled);
    renderClick();
  }
  clickOn.addEventListener("click", toggleClick);

  function clickPopover(anchor) {
    const seg = (items, isOn, onPick) => h("div", { class: "segmented pop-seg", role: "radiogroup" },
      items.map((it) => h("button", { type: "button", role: "radio", "aria-checked": String(isOn(it)),
        onclick: (e) => {
          onPick(it);
          for (const b of e.currentTarget.parentElement.children) b.setAttribute("aria-checked", "false");
          e.currentTarget.setAttribute("aria-checked", "true");
          if (metro) metro.reset();
          saveMetSettings();
          renderClick();
        } }, it.label)));
    const vol = h("input", { type: "range", min: "0", max: "100", step: "1", value: String(metSettings.volume), "aria-label": "Click volume" });
    const volOut = h("span", { class: "pop-unit", text: `${metSettings.volume}%` });
    vol.addEventListener("input", () => {
      metSettings.volume = Number(vol.value);
      volOut.textContent = `${vol.value}%`;
      if (metro) metro.setVolume(metSettings.volume);
      saveMetSettings();
    });
    const shiftBy = (d) => {
      const n = beatsPerBar();
      current.mix.barShift = (((current.mix.barShift || 0) + d) % n + n) % n;
      saveMix();
      if (metro) metro.reset();
      staticDirty = true;
      renderLoop();
      draw();
    };
    const preview = h("button", { type: "button", class: "btn btn-ghost btn-sm", text: "Hear it",
      onclick: () => {
        if (!metro) return;
        const ctx = metro.ctx;
        if (ctx.state !== "running") ctx.resume();
        const bufs = metro.buffers();
        const t0 = ctx.currentTime + 0.05;
        const beat = 60 / (bpmNow() || 100);
        const sub = subNow();
        for (let k = 0; k < beatsPerBar() * sub; k++) {
          const src = ctx.createBufferSource();
          src.buffer = bufs[k % sub ? "sub" : (accentBeats().includes(k / sub) ? "accent" : "beat")];
          src.connect(metro.out);
          src.start(t0 + (k * beat) / sub);
        }
      } });
    const bpm = bpmNow();
    const nudgeOut = h("span", { class: "pop-nudge" });
    const paintNudge = () => {
      const n = current.confirmed.nudge_ms || 0;
      nudgeOut.textContent = n ? `${n > 0 ? "+" : ""}${n} ms ${n > 0 ? "later" : "earlier"}` : "on the beat";
    };
    paintNudge();
    let nudgeTimer = 0;
    const nudge = (ms, e) => {
      const step = e && e.shiftKey ? ms * 10 : ms;
      const n = clamp(Math.round(((current.confirmed.nudge_ms || 0) + step) * 10) / 10, -500, 500);
      current.confirmed.nudge_ms = n;
      if (metro) metro.reset();
      staticDirty = true;
      draw();
      paintNudge();
      clearTimeout(nudgeTimer);
      nudgeTimer = setTimeout(() => {
        api(`/api/stems/${current.id}/analysis`, { method: "PATCH", body: JSON.stringify({ key: "keep", tempo: "keep", nudge_ms: n }) })
          .catch((err) => notify(err.message));
      }, 300);
    };
    const syncBtn = h("button", { type: "button", class: "btn btn-primary btn-sm", text: "Sync to the music",
      title: "Line the click up with the drums at this tempo" });
    syncBtn.addEventListener("click", async () => {
      syncBtn.disabled = true;
      syncBtn.textContent = "Listening…";
      try {
        const { confirmed } = await api(`/api/stems/${current.id}/sync`, { method: "POST" });
        applyConfirmed(confirmed);
        paintNudge();
        syncBtn.textContent = "✓ Synced";
      } catch (err) {
        notify(err.message);
        syncBtn.textContent = "Sync to the music";
      } finally {
        syncBtn.disabled = false;
      }
    });
    openPopover(anchor,
      h("div", { class: "pop-title", text: "Metronome" }),
      h("div", { class: "pop-sync" },
        h("div", { class: "pop-inline" }, syncBtn,
          h("button", { type: "button", class: "btn btn-ghost btn-sm", text: "Set by ear…", onclick: () => { closePopover(); startManual(); } }),
          h("span", { class: "pop-tapout", text: bpm ? `at ${Math.round(bpm * 100) / 100} BPM` : "set the tempo first" })),
        h("div", { class: "pop-inline" },
          h("span", { class: "pop-unit", text: "Fine-tune" }),
          h("button", { type: "button", class: "btn btn-ghost btn-sm", text: "← 1 ms", title: "Move the click 1 ms earlier (Shift: 10 ms)", onclick: (e) => nudge(-1, e) }),
          h("button", { type: "button", class: "btn btn-ghost btn-sm", text: "1 ms →", title: "Move the click 1 ms later (Shift: 10 ms)", onclick: (e) => nudge(1, e) }),
          nudgeOut)),
      h("div", { class: "pop-sub", text: "Sound" }),
      seg(MET_SOUNDS, (s) => s.id === metSettings.sound, (s) => { metSettings.sound = s.id; }),
      h("div", { class: "pop-sub", text: "Subdivision" }),
      seg(MET_SUBS, (s) => s.n === subNow(), (s) => { current.mix.sub = s.n; saveMix(); }),
      h("div", { class: "pop-sub", text: "Time signature (this song)" }),
      sigPicker(() => clickPopover(anchor)),
      h("div", { class: "pop-sub", text: "Accent" }),
      seg(accentOptions(), (a) => a.id === accentNow().id, (a) => { metSettings.accent = a.id; }),
      h("div", { class: "pop-sub", text: "Click volume" }),
      h("div", { class: "pop-inline" }, vol, volOut),
      h("div", { class: "pop-sub", text: "Where's beat 1 of the bar?" }),
      h("div", { class: "pop-inline" },
        h("button", { type: "button", class: "btn btn-ghost btn-sm", text: "← One beat", onclick: () => shiftBy(-1) }),
        h("button", { type: "button", class: "btn btn-ghost btn-sm", text: "One beat →", onclick: () => shiftBy(1) }),
        h("span", { class: "pop-tapout", text: "if the accent lands on the wrong beat" })),
      h("div", { class: "pop-inline pop-foot" },
        h("span", { class: "pop-tapout", text: bpm ? `${Math.round(bpm)} BPM${current.confirmed.tempo ? "" : " (estimated)"}` : "No tempo yet" }),
        preview));
  }
  clickSettings.addEventListener("click", () => clickPopover(clickSettings));

  // ------------------------------------------------------------------ beat dots
  let litKey = "";
  function renderDots() {
    const n = current ? beatsPerBar() : 4;
    for (const dots of document.querySelectorAll(".beat-dots")) {
      if (dots.children.length !== n) dots.replaceChildren(...Array.from({ length: n }, () => document.createElement("i")));
    }
    litKey = "";
  }
  function paintDots() {
    let beat = -1;
    let accent = false;
    if (metro && metro.enabled && player && player.playing) {
      const heard = metro.ctx.currentTime - (metro.ctx.outputLatency || 0);
      for (let i = metro.flashes.length - 1; i >= 0; i--) {
        const f = metro.flashes[i];
        if (f.when <= heard) {
          if (heard - f.when < 0.13) { beat = f.beat; accent = f.accent; }
          break;
        }
      }
    }
    const key = `${beat}:${accent}`;
    if (key === litKey) return;
    litKey = key;
    for (const dots of document.querySelectorAll(".beat-dots")) {
      [...dots.children].forEach((dot, i) => {
        dot.classList.toggle("on", i === beat);
        dot.classList.toggle("accent", i === beat && accent);
      });
    }
  }

  // ------------------------------------------------------------------ set the click by ear
  const mn = {
    panel: $("#st-manual"), hint: $("#mn-hint"), bpm: $("#mn-bpm"), lock: $("#mn-lock"), tap: $("#mn-tap"),
    nudge: $("#mn-nudge"), taps: $("#mn-taps"), hear: $("#mn-hear"),
  };
  const TAP_TARGET = 10;

  function manualChanged() {
    if (metro) metro.reset();
    mn.bpm.value = String(Math.round(manual.bpm * 100) / 100);
    mn.nudge.textContent = manual.nudge ? `${manual.nudge > 0 ? "+" : ""}${manual.nudge} ms` : "±0";
    staticDirty = true;
    renderLoop();
    draw();
  }

  function startManual() {
    if (!current || !player) return;
    if (manual) return;
    const g = beatGrid(true);
    const bpm = bpmNow() || 100;
    manual = { bpm, anchor: g ? g.offset : 0, nudge: 0, taps: [] };
    mn.lock.checked = !!current.confirmed.tempo;
    paintTaps(null);
    mn.panel.hidden = false;
    els.rulerMode.textContent = "By ear";
    mn.hint.innerHTML = player.playing
      ? `Press <kbd>T</kbd> on every beat 1, about ${TAP_TARGET} times. The more taps, the more accurate.`
      : `Play the song and press <kbd>T</kbd> on every beat 1, about ${TAP_TARGET} times.`;
    if (metro && !metro.enabled) metro.setEnabled(true);
    renderClick();
    manualChanged();
    requestAnimationFrame(() => { layoutCanvas(); draw(); });
  }

  async function endManual(apply) {
    if (!manual) return;
    const m = manual;
    if (apply) {
      const beat = 60 / m.bpm;
      const bar = beat * beatsPerBar();
      const downbeat = (((m.anchor + m.nudge / 1000) % bar) + bar) % bar;
      const phase = downbeat % beat;
      try {
        const { confirmed } = await api(`/api/stems/${current.id}/analysis`, {
          method: "PATCH", body: JSON.stringify({ key: "keep", tempo: Math.round(m.bpm * 100) / 100, offset: phase }),
        });
        current.mix.barShift = Math.round((downbeat - phase) / beat) % beatsPerBar();
        saveMix();
        manual = null;
        applyConfirmed(confirmed);
        notify(`The song now follows your click: ${confirmed.tempo} BPM, with the bars starting where you tapped 1.`, "info");
      } catch (err) {
        notify(err.message);
        return;
      }
    } else {
      manual = null;
    }
    if (metro) metro.muted = false;
    mn.hear.setAttribute("aria-pressed", "true");
    mn.panel.hidden = true;
    renderFacts();
    if (metro) metro.reset();
    staticDirty = true;
    renderLoop();
    requestAnimationFrame(() => { layoutCanvas(); draw(); });
  }

  async function manualTap() {
    if (!current || !player) return;
    if (!manual) startManual();
    mn.tap.classList.add("tapped");
    setTimeout(() => mn.tap.classList.remove("tapped"), 90);
    if (!player.playing) {
      await togglePlay();
      mn.hint.innerHTML = "Now press <kbd>T</kbd> on beat 1 of a bar.";
      return;
    }
    const s = player.position();   // song time you heard when you tapped
    const taps = manual.taps;
    const bar = (60 / manual.bpm) * beatsPerBar();
    // Going back (seek/loop) or a long pause in tapping starts a fresh set of taps.
    if (taps.length && (s < taps[taps.length - 1] - 0.05 || s - taps[taps.length - 1] > bar * 8)) taps.length = 0;
    taps.push(s);
    if (taps.length > 24) taps.shift();
    const fit = fitDownbeats(taps, manual.bpm, mn.lock.checked);
    manual.bpm = fit.bpm;
    manual.anchor = fit.anchor;
    manual.nudge = 0;
    paintTaps(fit);
    const n = fit.used;
    mn.hint.innerHTML = n < TAP_TARGET
      ? `Keep pressing <kbd>T</kbd> on every beat 1… ${n < 3 ? "" : "the click is getting closer."}`
      : "Listen and watch the dots. Fine-tune with the 1 ms buttons, then <strong>Use this click</strong>.";
    manualChanged();
  }

  /**
   * Every tap is a beat 1. Number the taps by bar (so skipped bars are fine), drop taps that are far
   * off, then average: with the tempo locked, beat 1 is the mean of the taps; otherwise a least-squares
   * line through (bar number, time) gives both the bar length (tempo) and beat 1.
   */
  function fitDownbeats(taps, bpm, lock) {
    const first = taps[0];
    const bpb = beatsPerBar();
    let bar = (60 / bpm) * bpb;
    let anchor = first;
    let used = taps.map((t) => ({ t, n: Math.round((t - first) / bar) }));
    for (let pass = 0; pass < 3; pass++) {
      if (!lock && used.length >= 4 && used[used.length - 1].n - used[0].n >= 3) {
        const mx = used.reduce((a, u) => a + u.n, 0) / used.length;
        const my = used.reduce((a, u) => a + u.t, 0) / used.length;
        let num = 0;
        let den = 0;
        for (const u of used) { num += (u.n - mx) * (u.t - my); den += (u.n - mx) ** 2; }
        if (den > 0) {
          // Taps wobble, and records are made to a click: round to the nearest half BPM.
          const b = Math.round(((60 * bpb) / (num / den)) * 2) / 2;
          if (b >= 30 && b <= 300) { bpm = b; bar = (60 * bpb) / bpm; }
        }
      }
      const est = used.map((u) => u.t - u.n * bar);
      anchor = est.reduce((a, b) => a + b, 0) / est.length;
      // Reject stray taps (more than 3x the typical error, and at least 40 ms off), then refit.
      const dev = used.map((u) => Math.abs(u.t - u.n * bar - anchor));
      const typical = [...dev].sort((a, b) => a - b)[Math.floor(dev.length / 2)] || 0;
      const limit = Math.max(0.04, typical * 3);
      const kept = used.filter((_, i) => dev[i] <= limit);
      if (kept.length === used.length || kept.length < 2) break;
      used = kept;
    }
    const dev = used.map((u) => u.t - u.n * bar - anchor);
    const spread = used.length > 1 ? Math.sqrt(dev.reduce((a, d) => a + d * d, 0) / (used.length - 1)) : null;
    return { bpm, anchor, used: used.length, total: taps.length, spread };
  }

  function paintTaps(fit) {
    if (!fit) { mn.taps.textContent = `0/${TAP_TARGET}`; mn.taps.classList.remove("good"); return; }
    const ms = fit.spread == null ? "" : ` · ±${Math.round(fit.spread * 1000)} ms`;
    const dropped = fit.total - fit.used;
    mn.taps.textContent = `${fit.used}/${TAP_TARGET}${ms}${dropped ? ` · ${dropped} ignored` : ""}`;
    mn.taps.title = "Taps used, and how far apart they were (smaller is steadier)";
    mn.taps.classList.toggle("good", fit.used >= TAP_TARGET);
  }

  function manualBpm(delta, e) {
    if (!manual) return;
    manual.bpm = clamp(Math.round((manual.bpm + (e && e.shiftKey ? delta * 2 : delta)) * 2) / 2, 30, 300);
    manualChanged();
  }
  function manualNudge(ms, e) {
    if (!manual) return;
    manual.nudge = Math.round((manual.nudge + (e && e.shiftKey ? ms * 10 : ms)) * 10) / 10;
    manualChanged();
  }
  $("#click-manual").addEventListener("click", () => (manual ? endManual(false) : startManual()));
  $("#mn-bpm-down").addEventListener("click", (e) => manualBpm(-0.5, e));
  $("#mn-bpm-up").addEventListener("click", (e) => manualBpm(0.5, e));
  mn.bpm.addEventListener("change", () => {
    const v = parseFloat(mn.bpm.value);
    if (manual && v >= 30 && v <= 300) { manual.bpm = v; manualChanged(); }
  });
  $("#mn-earlier").addEventListener("click", (e) => manualNudge(-1, e));
  $("#mn-later").addEventListener("click", (e) => manualNudge(1, e));
  $("#mn-retap").addEventListener("click", () => {
    if (!manual) return;
    manual.taps = [];
    paintTaps(null);
    mn.hint.innerHTML = `Press <kbd>T</kbd> on every beat 1, about ${TAP_TARGET} times.`;
  });
  mn.hear.addEventListener("click", () => {
    const hear = mn.hear.getAttribute("aria-pressed") !== "true";
    mn.hear.setAttribute("aria-pressed", String(hear));
    mn.hear.title = hear ? "Hear the click while setting it" : "Click muted: the dots still show it";
    if (metro) { metro.muted = !hear; metro.reset(); }
  });
  mn.tap.addEventListener("click", manualTap);
  $("#mn-apply").addEventListener("click", () => endManual(true));
  $("#mn-cancel").addEventListener("click", () => endManual(false));

  // ================================================================== export
  const ex = {
    body: $("#ex-body"),
    mixSummary: $("#ex-mix-summary"),
    stems: $("#ex-stems"),
    keyRow: $("#ex-key-row"), key: $("#ex-key"), keyLabel: $("#ex-key-label"),
    speedRow: $("#ex-speed-row"), speed: $("#ex-speed"), speedLabel: $("#ex-speed-label"),
    noChanges: $("#ex-no-changes"),
    clickRow: $("#ex-click-row"), click: $("#ex-click"), clickLabel: $("#ex-click-label"),
    loopRow: $("#ex-range-loop-row"), loopLabel: $("#ex-loop-label"),
    format: $("#ex-format"),
    name: $("#ex-name"),
    folder: $("#ex-folder"),
    progress: $("#ex-progress"),
    go: $("#ex-go"),
    cancel: $("#ex-cancel"),
    close: $("#ex-close"),
    state: { format: "mp3", task: null, es: null, done: false },
  };
  const exMode = () => ex.body.querySelector('input[name="ex-mode"]:checked').value;
  const exRange = () => ex.body.querySelector('input[name="ex-range"]:checked').value;

  function mixSummary() {
    const on = STEMS.filter(audible);
    if (on.length === STEMS.length) return "All four tracks, as you've set them";
    if (!on.length) return "Every track is muted";
    return on.map((s) => STEM_LABELS[s]).join(" + ");
  }

  /** The click exactly as it plays in the app: same grid (incl. sync, nudge, beat 1) and settings. */
  function exportClick() {
    const g = beatGrid(true);
    if (!g) return null;
    const click = { bpm: 60 / g.beat, offset: g.offset, sub: subNow(), sound: metSettings.sound,
      accent: accentBeats(), volume: metSettings.volume, beats: g.beats };
    if (g.mapped) {
      // Every beat of the song, from the beat before 0 s, numbered from a beat 1.
      const first = Math.floor(g.x(0));
      const map = [];
      for (let k = first; g.t(k - 1) <= current.duration; k++) map.push(Math.round(g.t(k) * 10000) / 10000);
      click.map = map;
      click.map_first = first;
    }
    return click;
  }

  function exportRequest(preview) {
    const st = ex.key.checked ? current.mix.semitones : 0;
    const speed = ex.speed.checked ? current.mix.speed : 1;
    const l = current.mix.loop;
    return {
      preview,
      mode: exMode(),
      format: ex.state.format,
      semitones: st,
      speed,
      gains: Object.fromEntries(STEMS.map((s) => [s, stemGain(s) * masterGain()])),
      master: masterGain(),
      stems: [...ex.stems.querySelectorAll("input:checked")].map((i) => i.value),
      range: exRange() === "loop" && hasLoop() ? { start: l.start, end: l.end } : null,
      click: ex.click.checked ? exportClick() : null,
    };
  }

  function openExport() {
    if (!current) return;
    if (player && player.playing) { player.pause(); syncPlayButton(); }
    closePopover();
    ex.state.done = false;
    ex.state.task = null;
    ex.progress.hidden = true;
    ex.progress.replaceChildren();
    for (const f of ex.body.querySelectorAll("fieldset, .ex-dest")) f.hidden = false;
    ex.go.hidden = false;
    ex.go.disabled = false;
    ex.go.textContent = "Export";
    ex.cancel.textContent = "Cancel";
    ex.cancel.hidden = false;

    ex.mixSummary.textContent = mixSummary();
    ex.stems.replaceChildren(...STEMS.map((s) => h("label", { class: "ex-check" },
      h("input", { type: "checkbox", value: s, checked: audible(s) || !STEMS.some(audible) }),
      h("span", { class: `lane-dot lane-${s}` }), h("span", { text: STEM_LABELS[s] }))));
    const st = current.mix.semitones;
    const key = keyNow();
    ex.keyRow.hidden = st === 0;
    ex.keyLabel.textContent = `Key ${stLabel(st)}${key ? ` (${keyText(key)} → ${keyText(shiftKey(key, st))})` : ""}`;
    ex.speedRow.hidden = current.mix.speed === 1;
    ex.speedLabel.textContent = `Speed ${Math.round(current.mix.speed * 100)}%`;
    ex.noChanges.hidden = st !== 0 || current.mix.speed !== 1;
    const canClick = !!beatGrid(true);
    ex.click.disabled = !canClick;
    ex.click.checked = canClick && !!(metro && metro.enabled);
    ex.clickRow.classList.toggle("disabled", !canClick);
    const sound = MET_SOUNDS.find((x) => x.id === metSettings.sound) || MET_SOUNDS[0];
    const sub = MET_SUBS.find((x) => x.n === subNow()) || MET_SUBS[0];
    const acc = accentNow();
    ex.clickLabel.textContent = canClick
      ? `Include the click (${sound.label}, ${sub.label.toLowerCase()}, accent ${acc.label.toLowerCase()}, ${sigNow().id}, ${beatGrid(true).mapped ? "following the band's tempo" : `${Math.round(120 / beatGrid(true).beat) / 2} BPM`})`
      : "Include the click (set the tempo first)";
    ex.key.checked = true;
    ex.speed.checked = true;
    const loopOk = hasLoop();
    ex.loopRow.classList.toggle("disabled", !loopOk);
    ex.loopRow.querySelector("input").disabled = !loopOk;
    ex.loopLabel.textContent = loopOk ? els.loopRange.textContent : "Set a loop first";
    ex.body.querySelector(`input[name="ex-range"][value="${loopOk && current.mix.loop.on ? "loop" : "all"}"]`).checked = true;
    ex.body.querySelector('input[name="ex-mode"][value="mix"]').checked = true;
    syncExport();
    els.sheet.hidden = false;
    ex.go.focus();
  }

  function closeExport() {
    if (ex.state.es && !ex.state.done) return;  // exporting: use Cancel
    els.sheet.hidden = true;
    els.exportBtn.focus();
  }

  let previewTimer = 0;
  function syncExport() {
    ex.stems.hidden = exMode() !== "stems";
    for (const b of ex.format.querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.format === ex.state.format));
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      try {
        const p = await api(`/api/stems/${current.id}/export`, { method: "POST", body: JSON.stringify(exportRequest(true)) });
        ex.name.textContent = p.is_folder ? `${p.name}/` : p.name;
        ex.name.classList.remove("err");
        ex.folder.textContent = p.folder;
        ex.go.disabled = false;
        const note = ex.body.querySelector(".ex-quality");
        const needsNote = !p.high_quality && exportRequest(true).semitones !== 0;
        if (needsNote && !note) ex.name.after(h("p", { class: "ex-note ex-quality", text: "Key changes in exports use a simpler method on this computer, so they may sound slightly less clean than what you hear here." }));
        if (!needsNote && note) note.remove();
      } catch (err) {
        ex.name.textContent = err.message;
        ex.name.classList.add("err");
        ex.go.disabled = true;
      }
    }, 120);
  }
  ex.body.addEventListener("change", syncExport);
  ex.format.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-format]");
    if (!b) return;
    ex.state.format = b.dataset.format;
    syncExport();
  });

  const folderBtn = h("button", { type: "button", class: "btn btn-link btn-sm", text: "Change…" });
  ex.folder.after(folderBtn);
  folderBtn.addEventListener("click", async () => {
    try {
      let info;
      try {
        info = await api("/api/download-dir/choose", { method: "POST" });
      } catch (err) {
        if (!/native window/i.test(err.message)) throw err;
        const typed = window.prompt("Folder to save to:", ex.folder.textContent);
        if (!typed) return;
        info = await api("/api/download-dir", { method: "POST", body: JSON.stringify({ path: typed }) });
      }
      MBR.showFolder(info);
      syncExport();
    } catch (err) {
      ex.name.textContent = err.message;
      ex.name.classList.add("err");
    }
  });

  async function startExport() {
    ex.go.disabled = true;
    let taskId;
    try {
      ({ task_id: taskId } = await api(`/api/stems/${current.id}/export`, { method: "POST", body: JSON.stringify(exportRequest(false)) }));
    } catch (err) {
      ex.name.textContent = err.message;
      ex.name.classList.add("err");
      return;
    }
    ex.state.task = taskId;
    ex.go.hidden = true;
    ex.progress.hidden = false;
    const stage = h("div", { class: "ex-stage", text: "Starting…" });
    const bar = h("div", { class: "bar indeterminate" }, h("span"));
    ex.progress.replaceChildren(stage, bar);
    const es = new EventSource(`/api/progress/${taskId}`);
    ex.state.es = es;
    es.onmessage = (ev) => {
      const s = JSON.parse(ev.data);
      const finished = FINISHED.includes(s.status);
      stage.textContent = s.status === "error" ? (s.error || "Export failed.")
        : `${s.stage || ""}${!finished && s.percent != null ? ` ${Math.round(s.percent)}%` : ""}${!finished && s.eta_text ? ` · ${s.eta_text}` : ""}`;
      bar.classList.toggle("indeterminate", !finished && s.percent == null);
      $("span", bar).style.width = `${finished ? 100 : (s.percent || 0)}%`;
      if (!finished) return;
      es.close();
      ex.state.es = null;
      ex.state.done = true;
      ex.cancel.textContent = "Close";
      if (s.status === "done") {
        ex.progress.classList.add("done");
        stage.textContent = `Saved “${s.filename}”`;
        bar.hidden = true;
        ex.progress.append(h("button", { type: "button", class: "btn btn-accent btn-sm", text: MBR.REVEAL_LABEL,
          onclick: async () => { try { await api("/api/reveal", { method: "POST", body: JSON.stringify({ path: s.filepath }) }); } catch (err) { notify(err.message); } } }));
        ex.go.hidden = false;
        ex.go.disabled = false;
        ex.go.textContent = "Export another";
      } else {
        ex.progress.classList.add(s.status === "error" ? "error" : "cancelled");
        bar.hidden = true;
        ex.go.hidden = false;
        ex.go.disabled = false;
        ex.go.textContent = "Try again";
      }
    };
  }

  ex.go.addEventListener("click", () => {
    if (ex.state.done) { openExport(); return; }
    startExport();
  });
  ex.cancel.addEventListener("click", async () => {
    if (ex.state.es && !ex.state.done) {
      ex.cancel.disabled = true;
      try { await api(`/api/cancel/${ex.state.task}`, { method: "POST" }); } catch { /* ignore */ }
      ex.cancel.disabled = false;
      return;
    }
    closeExport();
  });
  ex.close.addEventListener("click", () => {
    if (ex.state.es && !ex.state.done) { ex.cancel.click(); return; }
    closeExport();
  });
  els.sheet.addEventListener("pointerdown", (e) => { if (e.target === els.sheet) closeExport(); });
  els.exportBtn.addEventListener("click", openExport);

  // ================================================================== start
  (async () => {
    await loadStatus();
    const params = new URLSearchParams(location.search);
    if (params.get("tab") === "studio" || params.get("session")) showTab("studio");
    if (params.get("session")) openSession(params.get("session"));
    else if (studio.available) refreshList();
  })();
})();
