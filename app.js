"use strict";

const byId = id => document.getElementById(id);
const audio = byId("audio");
const pet = byId("pet");
const progress = byId("progress");
const rail = byId("beatRail");
let config, cues, frame;
let trackIndex = 0;
const nextTrack = byId("nextTrack");
const tracks = byId("tracks");
const TRACK_KEY = "rhythm-pet:track";
let running = false;
let recorded = false;

function notify(message) {
  byId("notice").textContent = message;
  byId("notice").hidden = !message;
}

function setText(id, value) {
  const el = byId(id);
  if (el.textContent !== value) el.textContent = value;
}

async function init() {
  try {
    const response = await fetch("./config.json", { cache: "no-store" });
    if (!response.ok) throw Error("配置读取失败");
    config = await response.json();
    setText("petName", config.pet.name);
    document.title = config.pet.name + " · 节奏桌宠";

    audio.volume = config.volume;
    showVolume();
    showRecords();
    config.tracks.forEach(({title, cuesMs}, index) => {
      const button = document.createElement("button");
      button.textContent = title;
      button.title = title + " · " + cuesMs.length + " 次";
      button.onclick = () => selectTrack(index);
      tracks.append(button);
    });
    let saved;
    try { saved = localStorage.getItem(TRACK_KEY); } catch {}
    selectTrack(Math.max(0, config.tracks.findIndex(t => t.file === saved)));
  } catch (error) {
    console.error(error);
    notify("无法加载跟练配置。");
  }
}

function lockTracks(locked) {
  nextTrack.disabled = locked;
  for (const button of tracks.children) button.disabled = locked;
}

nextTrack.onclick = () => selectTrack((trackIndex + 1) % config.tracks.length);

async function selectTrack(index) {
  if (running) return;
  lockTracks(true);
  byId("start").disabled = true;
  setButton(byId("start"), "play", "开始训练");
  notify("");
  trackIndex = index;
  const track = config.tracks[index];
  const next = config.tracks[(index + 1) % config.tracks.length];
  setText("miniTitle", track.title);
  nextTrack.title = "切换到《" + next.title + "》";
  nextTrack.setAttribute("aria-label", "当前曲目" + track.title + "，" + nextTrack.title);
  Array.from(tracks.children).forEach((button, i) => button.setAttribute("aria-pressed", i === index));
  if (audio.src) {
    URL.revokeObjectURL(audio.src);
    audio.removeAttribute("src");
    audio.load();
  }
  byId("fallingNotes").replaceChildren();
  try {
    cues = track.cuesMs.map(([start, end], i) => {
      const node = document.createElement("div");
      const kind = end - start > 1000 ? "hold" : end - start < 450 ? "quick" : "normal";
      node.className = "cue " + kind;
      node.dataset.level = track.levelStarts.filter(first => first <= i + 1).length;
      const label = document.createElement("span");
      label.textContent = kind === "hold" ? "长夹" : kind === "quick" ? "快夹" : "夹住";
      node.append(label);
      node.hidden = true;
      byId("fallingNotes").append(node);
      return { start, end, node };
    });
    render();
    // 桌面协议也使用本地 Blob，方便播放、暂停和从头重播。
    const media = await fetch("./" + encodeURIComponent(track.file));
    if (!media.ok) throw Error("没有找到跟练视频");
    audio.src = URL.createObjectURL(await media.blob());
  } catch (error) {
    console.error(error);
    lockTracks(false);
    notify("无法加载《" + track.title + "》，请重试或切换曲目。");
  }
}

audio.addEventListener("loadedmetadata", () => {
  lockTracks(false);
  if (!(audio.duration * 1000 >= cues.at(-1).end)) return notify("视频与动作时间表不匹配。");
  try { localStorage.setItem(TRACK_KEY, config.tracks[trackIndex].file); } catch {}
  byId("start").disabled = false;
  render();
});
audio.addEventListener("error", () => {
  if (running) stop(false);
  lockTracks(false);
  byId("start").disabled = true;
  notify("无法播放跟练视频，请检查 MP4 文件。");
});

function drawRail(ms) {
  const ahead = window.innerWidth <= 720 ? 2200 : 3200;
  for (const { start, end, node } of cues) {
    const hidden = end <= ms || start - ms > ahead;
    if (node.hidden !== hidden) node.hidden = hidden;
    if (hidden) continue;
    node.classList.toggle("active", start <= ms);
    node.style.bottom = 100 * Math.max(0, start - ms) / ahead + "%";
    node.style.height = 100 * (end - Math.max(ms, start)) / ahead + "%";
  }
}

function render(finished = false) {
  const ms = running ? audio.currentTime * 1000 : 0;
  if (running && ms >= cues.at(-1).end) completeOnce();
  const index = cues.findIndex(c => c.end > ms);
  const cue = cues[index];
  const active = !!cue && ms >= cue.start;
  const preparing = ms < cues[0].start;
  const count = cue ? index + Number(active) : cues.length;
  const phase = finished ? "happy" : !running ? "idle" : !cue ? "happy" :
    preparing ? "prepare" : active ? "contract" : "relax";
  if (document.body.dataset.phase !== phase) {
    document.body.dataset.phase = phase;
    pet.className = "pet " + (phase === "prepare" ? "idle" : phase);
  }
  const action = {idle:"准备跟练", prepare:"准备", contract:"夹住", relax:"放松", happy:"完成啦"}[phase];
  const paused = running && audio.paused && !audio.ended;
  const remaining = (active ? cue.end : cue?.start) - ms;
  const seconds = Math.ceil(remaining / 100) / 10;
  setText("action", paused ? "已暂停" : action);
  setText("remaining", running && cue ? seconds.toFixed(1) + " 秒" : "");
  setText("message", finished || !cue ? "做得好！" : !running ? "跟着我一起练吧" :
    preparing ? "色块触线时夹住" : "第 " + count + " / " + cues.length + " 次");
  setText("level", finished || !cue ? "完成" : "第 " + cue.node.dataset.level + " 段");
  setText("railAction", paused ? "已暂停" : !running && !finished ? "触线夹住" :
    active ? "夹住 " + seconds.toFixed(1) : action);
  rail.classList.toggle("strike", active);
  const left = finished ? 0 : Math.ceil((cues.at(-1).end - ms) / 1000);
  setText("timeLeft", [Math.floor(left / 60), left % 60].map(v => String(v).padStart(2,"0")).join(":"));
  progress.hidden = false;
  progress.value = finished ? 1 : Math.min(1, ms / cues.at(-1).end);
  // 待机时预览第一块，实际训练从原片开头开始。
  drawRail(finished ? cues.at(-1).end : running ? ms : cues[0].start - 1000);
}

function tick() {
  if (!running) return;
  render();
  if (!audio.paused) frame = requestAnimationFrame(tick);
}

function updateControls() {
  const paused = running && audio.paused;
  document.body.classList.toggle("paused", paused);
  lockTracks(running);
  nextTrack.hidden = running;
  byId("start").hidden = running;
  byId("pause").hidden = byId("end").hidden = !running;
  setButton(byId("pause"), paused ? "play" : "pause", paused ? "继续" : "暂停");
  cancelAnimationFrame(frame);
  tick();
}

function play() {
  notify("");
  audio.play().catch(error => {
    if (error.name === "AbortError" || !running) return;
    stop(false);
    notify("播放失败，请重新开始。");
  });
  updateControls();
}

function completeOnce() {
  if (recorded) return;
  recorded = true;
  recordCompletion();
}

function stop(completed) {
  running = false;
  audio.pause();
  audio.currentTime = 0;
  updateControls();
  render(completed);
  setButton(byId("start"), "play", completed ? "再来一次" : "开始训练");
  if (completed) completeOnce();
}

byId("start").onclick = () => {
  recorded = false;
  running = true;
  play();
};
byId("pause").onclick = () => {
  if (audio.paused) play();
  else {
    audio.pause();
    updateControls();
  }
};
byId("end").onclick = () => stop(audio.currentTime * 1000 >= cues.at(-1).end);
audio.onended = () => { if (running) stop(true); };
window.addEventListener("resize", () => {
  if (running || document.body.dataset.phase === "idle") render();
});

function setButton(button, icon, label) {
  button.querySelector("use").setAttribute("href", "#icon-" + icon);
  button.setAttribute("aria-label", label);
  const text = button.querySelector("span");
  if (text) text.textContent = label;
}

function showVolume() {
  const volume = audio.muted ? 0 : audio.volume;
  byId("volume").value = volume;
  byId("volume").style.setProperty("--level", volume * 100 + "%");
  setButton(byId("mute"), volume ? "speaker" : "mute", volume ? "静音" : "取消静音");
}

byId("volume").addEventListener("input", (event) => {
  audio.muted = false;
  audio.volume = Number(event.target.value);
  showVolume();
});
byId("mute").addEventListener("click", () => {
  if (audio.volume === 0) {
    audio.volume = config.volume || 0.5;
    audio.muted = false;
  } else {
    audio.muted = !audio.muted;
  }
  showVolume();
});

// 八、本地打卡。只存上次完成的日期、当天次数和连续天数。
const RECORD_KEY = "rhythm-pet:record";
let lastRecord = null;
let memoryOnly = false;
function localDay() {
  const date = new Date();
  // 先取本地年月日，再转为天数，避开跨时区和夏令时导致的 23/25 小时问题。
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

function readRecord() {
  if (memoryOnly) return lastRecord;
  try {
    lastRecord = JSON.parse(localStorage.getItem(RECORD_KEY));
  } catch {
    memoryOnly = true;
    notify("浏览器无法读取打卡记录，本次打开期间仍可训练。");
  }
  return lastRecord;
}

function showRecords(record = readRecord()) {
  const today = localDay();
  const diff = record ? today - record.day : Infinity;
  byId("todayCount").textContent = diff === 0 ? record.count : 0;
  // 昨天打过卡，今天还没练时，仍然保留连续天数。
  byId("streak").textContent = diff === 0 || diff === 1 ? record.streak : 0;
}

function recordCompletion() {
  const previous = readRecord();
  const day = localDay();
  const sameDay = previous?.day === day;
  const yesterday = previous?.day === day - 1;
  lastRecord = {
    day,
    count: sameDay ? previous.count + 1 : 1,
    streak: sameDay ? previous.streak : (yesterday ? previous.streak + 1 : 1)
  };
  try {
    localStorage.setItem(RECORD_KEY, JSON.stringify(lastRecord));
  } catch {
    memoryOnly = true;
    notify("记录未能保存，请检查浏览器的本地存储设置。");
  }
  showRecords(lastRecord);
}

window.addEventListener("storage", () => showRecords());
window.addEventListener("focus", () => showRecords());
setInterval(() => showRecords(), 60000); // 页面一直开着跨过午夜时，也会更新日期

// 九、隐私模式只改变外观，不会重新计时。移动鼠标或轻触可唤出图标。
let hideControls;
function revealControls() {
  if (!byId("privacy").checked) return;
  document.body.classList.add("controls-visible");
  clearTimeout(hideControls);
  hideControls = setTimeout(() => document.body.classList.remove("controls-visible"), 2400);
}

byId("privacy").addEventListener("change", (event) => {
  const enabled = event.target.checked;
  if (enabled && library.open) library.close();
  document.body.classList.toggle("private", enabled);
  revealControls();
});
document.addEventListener("pointermove", revealControls);
document.addEventListener("pointerdown", revealControls);

// 上面的变量和事件都准备好后才开始读配置。
init();
