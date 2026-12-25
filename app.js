"use strict";

// 一、入口。HTML 里的 defer 会等页面结构准备好再运行这个文件。
const byId = (id) => document.getElementById(id);
const audio = byId("audio");
const pet = byId("pet");
const progress = byId("progress");
const PREPARE_MS = 3000;

let config;
let bpm;
let session = null; // 没在训练时为空。训练开始后，保存这一次的计划和时间。
let phase = "idle";
let beatOrigin = 0; // 节拍的起点，单位为毫秒
let heldBeat = 0; // 暂停音乐时，这一拍已经走了多少毫秒
let frameId = null;
let finishTimer;

async function init() {
  try {
    const response = await fetch("./config.json", { cache: "no-store" });
    if (!response.ok) throw new Error("无法读取 config.json");
    config = await response.json();

    const { contractSeconds, relaxSeconds, reps } = config.training;
    const { defaultBpm, volume } = config.music;
    const positive = (n) => Number.isFinite(n) && n > 0;
    if (!config.pet.name || !positive(contractSeconds) || !positive(relaxSeconds) ||
        !Number.isInteger(reps) || reps < 1 || !positive(defaultBpm) ||
        !Number.isFinite(volume) || volume < 0 || volume > 1) {
      throw new Error("请检查宠物名字、训练秒数、次数、BPM 和音量");
    }

    byId("petName").textContent = config.pet.name;
    document.title = config.pet.name + " · 节奏桌宠";
    followRhythm = config.training.followRhythm !== false;
    audio.volume = volume;
    showVolume();
    setTempo(defaultBpm);
    showRecords();
    showPhase("idle");
    byId("start").disabled = false;
  } catch (error) {
    console.error(error);
    notify("配置读取失败。请用 Live Server 打开 index.html，并检查同目录下的 config.json。");
  }
}

function notify(message) {
  byId("notice").textContent = message;
  byId("notice").hidden = !message;
}

// 二、先把训练方案换算成拍数。秒数决定目标时长，歌曲只提供对齐的拍点。
function makePlan() {
  const { contractSeconds, relaxSeconds, reps } = config.training;
  const beatMs = 60000 / bpm; // 例如 100 BPM 时，每拍是 600 毫秒
  // 四舍五入到最近的整拍。很短的动作也要保留至少一拍。
  const toBeats = (seconds) => Math.max(1, Math.round(seconds * 1000 / beatMs));
  const contractBeats = toBeats(contractSeconds);
  const relaxBeats = toBeats(relaxSeconds);
  const cycleBeats = contractBeats + relaxBeats;

  return {
    beatMs, contractBeats, relaxBeats, cycleBeats, reps,
    totalMs: cycleBeats * reps * beatMs
  };
}

function setTempo(newBpm) {
  bpm = newBpm;
  byId("bpm").textContent = bpm;
  const plan = makePlan();
  // 开始前就能看见按整拍调整后的时长，最多显示两位小数。
  const seconds = (beats) => Number((beats * plan.beatMs / 1000).toFixed(2));
  byId("contractSeconds").textContent = seconds(plan.contractBeats);
  byId("relaxSeconds").textContent = seconds(plan.relaxBeats);
  byId("reps").textContent = plan.reps;
}

// 识别出音乐的拍点后，提供两种训练。没有音乐时仍可按配置练固定组数。
let followRhythm = true;
function trainingLength() {
  const { contractSeconds, relaxSeconds, reps } = config.training;
  return (contractSeconds + relaxSeconds) * reps * 1000;
}

function showMode() {
  const available = !!detected && !session;
  byId("mode").hidden = !available;
  byId("plan").hidden = phase !== "idle" || available;
  // 完成后仍可以直接换训练方式，歌曲不用重新选。
  byId("status").hidden = phase === "idle" || (phase === "happy" && available);
  byId("modeHint").hidden = phase === "happy";
  if (phase === "idle") {
    const suggestMusic = !audio.src && config.music.autoDetect !== false;
    setText("message", suggestMusic ? "选首歌，我来打拍！" : "准备好了吗？");
  }
  byId("follow").setAttribute("aria-pressed", String(followRhythm));
  byId("fixed").setAttribute("aria-pressed", String(!followRhythm));
  const t = config.training;
  setText("modeHint", followRhythm
    ? "随鼓点变换长短拍 · " + trainingLength() / 1000 + " 秒"
    : "收紧 " + t.contractSeconds + " 秒 · 放松 " + t.relaxSeconds + " 秒 · " + t.reps + " 次");
}

byId("follow").addEventListener("click", () => {
  followRhythm = true;
  showMode();
});
byId("fixed").addEventListener("click", () => {
  followRhythm = false;
  showMode();
});

// 看每一拍附近实际有多响、前后两秒的强音有多密。拍速相同的两首歌也可以有不同的动作。
function measureAccents(grid, peaks) {
  const levels = peaks.map(peak => peak.strength).sort((a, b) => a - b);
  const reference = levels[Math.floor(levels.length * 0.9)] || 1;
  const period = 60000 / grid.bpm;
  let left = 0;
  const accents = grid.times.map((time, i) => {
    let power = 0;
    let density = 0;
    while (left < peaks.length && peaks[left].time < time - 1100) left++;
    for (let j = left; j < peaks.length && peaks[j].time <= time + 1100; j++) {
      const distance = Math.abs(peaks[j].time - time);
      const level = Math.min(1, peaks[j].strength / reference);
      density += level * (1 - distance / 1100);
      if (distance <= Math.min(80, period / 5)) power = Math.max(power, level * (1 - distance / 140));
    }
    // 用附近数拍的中位间隔，避免偶尔漏一拍让显示速度突然减半。
    const gaps = [];
    for (let j = Math.max(1, i - 4); j <= Math.min(grid.times.length - 1, i + 5); j++) {
      gaps.push(grid.times[j] - grid.times[j - 1]);
    }
    gaps.sort((a, b) => a - b);
    const localBpm = Math.round(60000 / (gaps[Math.floor(gaps.length / 2)] || period));
    return { time, power, density, audible: power > 0.05, localBpm };
  });

  const active = accents.filter(beat => beat.audible);
  const values = active.map(beat => beat.density).sort((a, b) => a - b);
  const middle = values[Math.floor(values.length * 0.5)] || 1;
  const busy = Math.max(middle * 1.08, values[Math.floor(values.length * 0.72)] || 0);
  const sparse = Math.min(middle * 0.92, values[Math.floor(values.length * 0.28)] || 0);
  for (const [i, beat] of accents.entries()) {
    beat.kind = "normal";
    const previous = accents[i - 1];
    const next = accents[i + 1];
    // 有两种长拍：安静段落里突出的重音，以及整段连续强音的起点。
    const group = accents.slice(i, i + 4);
    const sustained = beat.density >= busy && previous?.density < busy &&
      group.length === 4 && group.every(b => b.power >= 0.8);
    const isolated = beat.density <= sparse && beat.power > 0.4 &&
      beat.power > (previous?.power || 0) * 1.15 && beat.power > (next?.power || 0);
    if (sustained || isolated) {
      beat.kind = "hold";
    } else if (beat.density >= busy || (beat.density > middle && previous?.kind === "quick")) {
      beat.kind = "quick";
    }
  }
  return accents;
}

// 把歌曲里真实的拍点铺到本次训练时间轴。短歌循环时重复同一份标记。
function makeRhythmPlan(plan, position) {
  const duration = audio.duration * 1000;
  const first = surroundingBeats(position + PREPARE_MS, duration).after;
  const total = trainingLength();
  const beats = [];
  for (let loop = 0; loop * duration < first + total + 4000; loop++) {
    for (const beat of detected.accents) {
      const time = beat.time + loop * duration - first;
      if (time >= -PREPARE_MS && time < total + 4000) beats.push({ ...beat, time });
    }
  }

  // 密集段落用短拍，突出的重音后可以长收。普通段落则让动作跨过一到两拍。
  // 每次收紧后一定留出放松的空档，不能让强音连在一起变成一次无限长的收紧。
  const cues = [];
  let freeAt = 0;
  const maxHold = config.training.contractSeconds * 1000;
  for (let i = 0; i < beats.length; i++) {
    const beat = beats[i];
    if (beat.time >= total) break;
    if (beat.time < freeAt || !beat.audible) continue;
    const next = beats[i + 1];
    if (beat.power < 0.15 && next?.power > 0.55 && next.time - beat.time < 750) continue;
    const step = 60000 / beat.localBpm;
    // 若下一拍是一段长收的起点，提前半拍松开，给下一次动作留出空档。
    const quick = beat.kind === "quick" || (beat.kind === "normal" && next?.kind === "hold");
    const hold = beat.kind === "hold";
    const target = Math.min(maxHold, hold ? 2200 : quick ? 380 : 740);
    // 选择离目标时长最近的实际拍点。慢歌的快拍可在半拍处松开。
    let end = next?.time ?? beat.time + step;
    if (quick && step > 560 && next) end = (beat.time + next.time) / 2;
    else {
      for (let j = i + 2; j < beats.length; j++) {
        if (Math.abs(beats[j].time - beat.time - target) >= Math.abs(end - beat.time - target)) break;
        end = beats[j].time;
      }
    }
    end = Math.min(end, beat.time + maxHold, total - 300);
    if (end - beat.time < Math.min(220, maxHold)) continue;
    const kind = end - beat.time > 1150 ? "hold" : quick ? "quick" : "normal";
    cues.push({ start: beat.time, end, kind, number: cues.length + 1 });
    freeAt = end + (kind === "hold" ? 800 : quick ? 240 : 480);
  }
  if (!cues.length) return null;
  plan.cues = cues;
  plan.beats = beats;
  plan.reps = cues.length;
  plan.totalMs = total;
  plan.songStart = first;
  plan.songLength = duration;
  return first - position;
}

// 每个提示块和每条拍线只创建一次。之后按播放时间修改位置，暂停时画面自然停止。
const rail = byId("beatRail");
const noteField = byId("fallingNotes");
const cueNames = { quick: "快收", normal: "收紧", hold: "长收" };

function setupRail(plan) {
  const show = !!plan?.cues;
  rail.hidden = !show;
  document.body.classList.toggle("with-rail", show);
  noteField.replaceChildren();
  if (!show) return;
  for (const beat of plan.beats) {
    beat.node = document.createElement("i");
    beat.node.className = "rail-tick";
    beat.node.hidden = true;
    noteField.append(beat.node);
  }
  for (const cue of plan.cues) {
    cue.node = document.createElement("div");
    cue.node.className = "cue " + cue.kind;
    const label = document.createElement("span");
    label.textContent = cueNames[cue.kind];
    cue.node.append(label);
    cue.node.hidden = true;
    noteField.append(cue.node);
  }
}

function drawRail(plan, elapsed) {
  if (byId("privacy").checked) return;
  const seconds = Math.ceil((plan.totalMs - Math.max(0, elapsed)) / 1000);
  const pad = n => String(n).padStart(2, "0");
  setText("timeLeft", pad(Math.floor(seconds / 60)) + ":" + pad(seconds % 60));
  // 上端表示几秒后的动作，底部横线表示此刻。小窗口缩短预告时间，防止提示挤在一起。
  const ahead = window.innerWidth <= 720 ? 1950 : 3200;
  for (const { time, node } of plan.beats) {
    const dt = time - elapsed;
    const hide = dt < 0 || dt > ahead || time >= plan.totalMs;
    if (node.hidden !== hide) node.hidden = hide;
    if (!hide) node.style.bottom = 100 * dt / ahead + "%";
  }
  for (const { start, end, node } of plan.cues) {
    const hide = end <= elapsed || start - elapsed > ahead;
    if (node.hidden !== hide) node.hidden = hide;
    if (hide) continue;
    // 触线后块头留在线上，尾部按照剩余时间持续缩短。
    node.classList.toggle("active", start <= elapsed);
    node.style.bottom = 100 * Math.max(0, start - elapsed) / ahead + "%";
    node.style.height = 100 * (end - Math.max(start, elapsed)) / ahead + "%";
  }
}

function updateRhythm(plan, elapsed) {
  const cue = plan.cues.find(item => item.end > elapsed);
  const contracting = cue && elapsed >= cue.start;
  const nextPhase = contracting ? "contract" : "relax";
  if (phase !== nextPhase) showPhase(nextPhase);
  const number = cue ? cue.number - (contracting ? 0 : 1) : plan.reps;
  setText("message", number ? "第 " + number + " 次 / 共 " + plan.reps + " 次" : "等第一拍");
  const end = contracting ? cue.end : (cue?.start ?? plan.totalMs);
  const action = contracting ? (cue.kind === "hold" ? "持续收紧" : "收紧") : "放松";
  setText("action", action);
  setText("remaining", (Math.ceil((end - elapsed) / 100) / 10).toFixed(1) + " 秒");
  progress.value = elapsed / plan.totalMs;
}

// 根据歌曲当前的播放位置，找到前后两拍。把多次循环播放看成一条连续的时间线。
function surroundingBeats(timeMs, durationMs) {
  const times = detected.times;
  const loop = Math.floor(timeMs / durationMs);
  const position = timeMs - loop * durationMs;
  // 二分查找：每次排除一半拍点，不用每帧从歌曲开头找起。
  let left = 0;
  let right = times.length;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (times[mid] < position) left = mid + 1;
    else right = mid;
  }
  const before = left === 0 ? times.at(-1) - durationMs : times[left - 1];
  const after = left === times.length ? times[0] + durationMs : times[left];
  return { before: before + loop * durationMs, after: after + loop * durationMs, index: left };
}

// 固定训练会把每个动作的终点对到最接近目标秒数的一拍，保持配置的组数。
function matchSong(plan) {
  const duration = audio.duration * 1000;
  const position = audio.currentTime * 1000;
  const first = surroundingBeats(position + PREPARE_MS, duration).after;
  let last = first;
  plan.ends = [];
  for (let rep = 0; rep < plan.reps; rep++) {
    for (const seconds of [config.training.contractSeconds, config.training.relaxSeconds]) {
      const target = last + seconds * 1000;
      const { before, after } = surroundingBeats(target, duration);
      last = before > last + 1 && target - before < after - target ? before : after;
      plan.ends.push(last - first);
    }
  }
  plan.totalMs = plan.ends.at(-1);
  plan.songStart = first;
  plan.songLength = duration;
  return first - position;
}

function trainingElapsed(now) {
  const { plan, startAt } = session;
  const elapsed = now - startAt;
  if (!plan.songLength || audio.paused || audio.error) return elapsed;

  // 自动识拍时以真实播放进度为准，暂停、恢复和短歌循环都能继续对拍。
  const played = audio.currentTime * 1000 - plan.songStart;
  const loops = Math.round((elapsed - played) / plan.songLength);
  return played + loops * plan.songLength;
}

// 三、训练计时。performance.now() 是单调递增的时钟，不受系统校时影响。
function startTraining() {
  if (session || byId("start").disabled) return;
  resetTaps();
  const plan = makePlan();
  const now = performance.now();
  let startAt = now + PREPARE_MS;

  // 选了音乐时保留刚才打拍的位置。先等不足一拍的时间，再倒数整整 3 秒。
  // 这样倒计时结束时刚好落在一个拍点上，不会把音乐原有的节奏打乱。
  if (detected && Number.isFinite(audio.duration) && audio.duration > 0 && !audio.error) {
    const delay = followRhythm ? makeRhythmPlan(plan, audio.currentTime * 1000) : null;
    startAt = now + (delay ?? matchSong(plan));
  } else if ((audio.src && !audio.error) || manuallySynced) {
    if (audio.src && audio.paused) beatOrigin = now - heldBeat;
    const beats = Math.ceil((startAt - beatOrigin) / plan.beatMs);
    startAt = beatOrigin + beats * plan.beatMs;
  }
  beatOrigin = startAt;
  session = { plan, startAt, pausedAt: null, resumeMusic: false };
  if (audio.src && audio.paused && !audio.error) playMusic();
  setupRail(plan);
  showPhase("prepare");
  updateTraining(now);
  requestTick();
  scheduleFinish();
}

function togglePause() {
  if (!session) return;
  const now = performance.now();
  if (session.pausedAt === null) {
    // 点击可能发生在两个画面之间，先对齐到点击的时刻。
    updateTraining(now);
    if (!session) return; // 正好在最后一拍按下暂停
    session.pausedAt = now;
    session.resumeMusic = !audio.paused;
    pauseMusic();
  } else {
    // 继续时把起点向后移，暂停的这段时间就不会算进训练。
    session.startAt += now - session.pausedAt;
    session.pausedAt = null;
    beatOrigin = session.startAt;
    if (session.resumeMusic) playMusic();
    requestTick();
  }
  showPauseButton(session.pausedAt !== null);
  scheduleFinish();
}

function endTraining(completed) {
  if (!session) return;
  clearTimeout(finishTimer);
  session = null;
  pauseMusic();
  resetGroove();
  showPauseButton(false);
  setupRail(null);
  showPhase(completed ? "happy" : "idle");
  // 只有完整走完计划才记一次，不记录中途结束，也不判断肌肉是否收紧。
  if (completed) recordCompletion();
}

// 标签页切到后台时浏览器可能停止绘制画面。额外预约结束检查，避免音乐一直循环。
function scheduleFinish() {
  clearTimeout(finishTimer);
  if (!session || session.pausedAt !== null) return;
  const remaining = session.plan.totalMs - trainingElapsed(performance.now());
  if (remaining <= 0) {
    endTraining(true);
  } else {
    finishTimer = setTimeout(scheduleFinish, Math.ceil(remaining));
  }
}

function updateTraining(now) {
  const { plan } = session;
  const elapsed = trainingElapsed(now);
  session.elapsed = elapsed; // 隐私模式下轨道不绘制。退出时从这一帧恢复，包括暂停中的画面。
  if (plan.cues) drawRail(plan, elapsed);
  if (elapsed < 0) {
    const preparing = elapsed < -PREPARE_MS;
    showTime(preparing ? "准备中" : "准备", preparing ? 0 : -elapsed);
    return;
  }
  if (elapsed >= plan.totalMs) {
    endTraining(true);
    return;
  }

  if (plan.cues) {
    updateRhythm(plan, elapsed);
    return;
  }

  // 每帧按实际耗时定位动作，页面卡顿也不会累积误差。
  let cycle, contracting, endMs;
  if (plan.ends) {
    // 每两个终点组成一轮，偶数下标是收紧，奇数下标是放松。
    const index = plan.ends.findIndex(end => end > elapsed);
    cycle = Math.floor(index / 2);
    contracting = index % 2 === 0;
    endMs = plan.ends[index];
  } else {
    // 手动打拍或没有音乐时，保持原本的固定整拍计时。
    const beats = elapsed / plan.beatMs;
    cycle = Math.floor(beats / plan.cycleBeats);
    const firstBeat = cycle * plan.cycleBeats;
    contracting = beats - firstBeat < plan.contractBeats;
    endMs = (firstBeat + (contracting ? plan.contractBeats : plan.cycleBeats)) * plan.beatMs;
  }
  const nextPhase = contracting ? "contract" : "relax";
  if (nextPhase !== phase) showPhase(nextPhase);
  setText("message", "第 " + (cycle + 1) + " 次 / 共 " + plan.reps + " 次");
  showTime(contracting ? "收紧" : "放松", endMs - elapsed);
  progress.value = elapsed / plan.totalMs;
}

// 训练和跟拍共用一条刷新循环。暂停或空闲且没有音乐时，不需要反复刷新。
function requestTick() {
  if (frameId === null) frameId = requestAnimationFrame(tick);
}

function tick() {
  frameId = null;
  const now = performance.now();
  if (session && session.pausedAt === null) updateTraining(now);
  // 识拍完成之前先听音乐，避免按默认速度打出不属于这首歌的拍子。
  const playing = !audio.paused && (detected || manuallySynced || config.music.autoDetect === false);
  if (playing || (manuallySynced && session && session.pausedAt === null)) moveOnBeat(now);
  if ((session && session.pausedAt === null) || !audio.paused) requestTick();
}

// 四、页面显示。切换姿势只改 CSS 类，不在 JavaScript 里重画人物。
function setText(id, text) {
  // 只在内容有变化时修改文字，避免读屏器反复朗读同一句话。
  const element = byId(id);
  if (element.textContent !== text) element.textContent = text;
}

function showTime(label, ms) {
  setText("action", label);
  setText("remaining", ms > 0 ? Math.ceil(ms / 1000) + " 秒" : "");
}

function showPhase(nextPhase) {
  phase = nextPhase;
  const idle = phase === "idle";
  const finished = phase === "happy";
  pet.className = "pet " + (phase === "prepare" ? "idle" : phase);
  document.body.dataset.phase = phase;
  showMode();
  progress.hidden = idle && !byId("privacy").checked;
  byId("start").hidden = !!session;
  byId("pause").hidden = !session;
  byId("end").hidden = !session;
  byId("start").querySelector("span").textContent = finished ? "再来一次" : "开始训练";
  byId("start").setAttribute("aria-label", finished ? "再来一次" : "开始训练");
  // 训练期间锁定本次方案，防止误点打拍按钮导致时长突变。
  byId("tap").disabled = !!session;
  byId("choose").disabled = !!session;
  showTrackHint();

  if (idle || phase === "prepare") progress.value = 0;
  if (phase === "prepare") setText("message", "跟着我的节奏");
  if (finished) {
    setText("message", detected ? "训练完成！" : "做得好！");
    showTime("训练完成", 0);
    progress.value = 1;
  }
}

function setButton(button, icon, label) {
  button.querySelector("use").setAttribute("href", "#icon-" + icon);
  button.setAttribute("aria-label", label);
  const text = button.querySelector("span");
  if (text) text.textContent = label;
}

function showPauseButton(paused) {
  document.body.classList.toggle("paused", paused);
  setButton(byId("pause"), paused ? "play" : "pause", paused ? "继续" : "暂停");
  byId("listen").disabled = paused || !audio.src || !!audio.error;
}

byId("start").addEventListener("click", startTraining);
byId("pause").addEventListener("click", togglePause);
byId("end").addEventListener("click", () => endTraining(false));

// 五、音乐播放。临时网址只在浏览器内使用，刷新后不会保存文件。
function playMusic() {
  audio.play().catch((error) => {
    // 如果用户立即点击暂停，浏览器也会取消刚发出的播放请求。
    if (error.name !== "AbortError" && !audio.error) {
      notify("音乐未能播放。可以点播放按钮重试，或继续无音乐训练。");
    }
  });
}

function pauseMusic() {
  if (audio.paused) return;
  heldBeat = (performance.now() - beatOrigin) % (60000 / bpm);
  audio.pause();
}

byId("listen").addEventListener("click", () => {
  // 自动识拍时，歌曲是训练的时钟，播放器暂停也要同步暂停训练。
  if (session?.plan.songLength) {
    togglePause();
    return;
  }
  if (audio.paused) {
    if (!session) beatOrigin = performance.now() - heldBeat;
    playMusic();
  } else {
    pauseMusic();
  }
});

audio.addEventListener("play", () => {
  setButton(byId("listen"), "pause", "暂停音乐");
  requestTick();
});
audio.addEventListener("pause", () => {
  setButton(byId("listen"), "play", "播放音乐");
  resetGroove();
});

const lights = byId("beatLights");
const dots = Array.from(lights.children);

function resetGroove() {
  for (const name of ["--lift", "--sway", "--nod", "--swing", "--star-size"]) {
    pet.style.removeProperty(name);
  }
  pet.classList.remove("strike");
  rail.classList.remove("strike");
  lights.classList.remove("playing");
  for (const dot of dots) dot.classList.remove("on");
  if (bpm) setText("bpm", String(bpm));
}

audio.addEventListener("error", () => {
  if (!audio.src) return;
  analysisId++;
  detected = null;
  byId("start").disabled = false;
  byId("listen").disabled = true;
  byId("filename").textContent = "重新选择音乐";
  showMode();
  musicHint = "无法播放这个文件";
  showTrackHint();
  notify("浏览器无法播放这个音频，请换一首歌，或直接开始无音乐训练。");
});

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
    audio.volume = config.music.volume || 0.5;
    audio.muted = false;
  } else {
    audio.muted = !audio.muted;
  }
  showVolume();
});

// 四次点击只有三个间隔。用三个间隔的平均值估计一拍有多长。
const taps = [];
let tapTimeout;

function resetTaps() {
  clearTimeout(tapTimeout);
  taps.length = 0;
  byId("tap").classList.remove("tapping");
  byId("tap").querySelector("span").textContent = detected ? "手动校准" : "打拍定速";
}

byId("tap").addEventListener("click", () => {
  const now = performance.now();
  taps.push(now);
  clearTimeout(tapTimeout);
  if (taps.length < 4) {
    byId("tap").classList.add("tapping");
    byId("tap").querySelector("span").textContent = "再点 " + (4 - taps.length) + " 下";
    tapTimeout = setTimeout(resetTaps, 3000);
    return;
  }

  const average = (taps[3] - taps[0]) / 3;
  if (average > 0) {
    // 手动打拍优先，即使此时后台还在解码，也不会覆盖用户的结果。
    analysisId++;
    byId("start").disabled = false;
    detected = null;
    manuallySynced = true;
    showMode();
    musicHint = "已手动打拍";
    showTrackHint();
    setTempo(Math.round(60000 / average));
    beatOrigin = now; // 最后一次点击也是一个拍点
    heldBeat = 0;
  }
  resetTaps();
});

function moveOnBeat(now) {
  // 训练前试听也会跟拍。手动模式按点击间隔推算，自动模式只读当前声音的位置。
  let period = 60000 / bpm;
  let index = Math.floor((now - beatOrigin) / period);
  let since = now - beatOrigin - index * period;
  let strength = 0.7;
  if (detected && Number.isFinite(audio.duration) && audio.duration > 0) {
    const t = audio.currentTime * 1000;
    const next = surroundingBeats(t, audio.duration * 1000);
    index = next.after === t ? next.index : next.index - 1;
    const beat = detected.accents[index];
    // 歌曲开头和无声段不闪灯，不把猜出来的拍点当成重音。
    if (!beat?.audible) {
      resetGroove();
      return;
    }
    since = t - beat.time;
    period = 60000 / beat.localBpm;
    strength = 0.45 + 0.55 * Math.sqrt(beat.power);
    setText("bpm", String(beat.localBpm));
  }

  // 碰到鼓点时快速点头、抬手，随后缓缓回到原位。强拍幅度更大。
  const pulse = Math.max(0, 1 - since / Math.min(240, period * 0.55));
  const impact = strength * pulse * pulse;
  const flash = pulse > 0.36;
  const swing = Math.sin(Math.PI * Math.min(1, since / period));
  pet.style.setProperty("--lift", -4 * swing * strength + "px");
  pet.style.setProperty("--sway", (index % 2 ? -1 : 1) * 2.6 * swing * strength + "deg");
  pet.style.setProperty("--nod", 11 * impact + "px");
  pet.style.setProperty("--swing", 16 * impact + "deg");
  pet.style.setProperty("--star-size", 1 + 0.33 * impact);
  pet.classList.toggle("strike", flash);
  rail.classList.toggle("strike", flash);
  lights.classList.add("playing");
  const current = ((index % 4) + 4) % 4;
  dots.forEach((dot, i) => dot.classList.toggle("on", flash && i === current));
}

// 六、在线曲库和本地音乐。两种来源最终都交给同一个 audio 播放。
const library = byId("library");
const files = new Map(); // 本地文件只在本次打开页面时保留
let musicHint = "";

// 这是 FreePD 的 CC0 公共领域曲库镜像。锁定版本，目录和 MP3 始终对应同一批文件。
// GitHub 的目录 API 只返回文件名等信息，搜索在本机完成，不需要密钥。
const catalogVersion = "cf011c7016595833b550a88ff127f089188b25f8";
const catalogURL = "https://api.github.com/repos/0lhi/FreePD/git/trees/" + catalogVersion + "?recursive=1";
const audioBase = "https://raw.githubusercontent.com/0lhi/FreePD/" + catalogVersion + "/";

// 先显示几首推荐曲，目录接口繁忙时也可以直接点播。这里仅列路径，没有内嵌音频。
const picks = [
  "Electronic/Beat One.mp3",
  "Upbeat/City Sunshine.mp3",
  "Electronic/Backbeat.mp3",
  "Zoned/Hip Hop B Thick Beat.mp3",
  "Zoned/Chill Beat.mp3",
  "Upbeat/Funshine.mp3",
  "Electronic/Meditating Beat.mp3",
  "World/Bollywood Groove.mp3"
];
const genres = {
  Electronic: "电子", Upbeat: "轻快", World: "世界音乐", Comedy: "趣味",
  Epic: "史诗", Romance: "浪漫", Horror: "悬疑", Scoring: "配乐",
  Miscellaneous: "综合", Zoned: "器乐"
};

function normalizeName(name) {
  return name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function fileTitle(file) {
  return file.name.replace(/\.[^.]+$/, "");
}

// FreePD 的目录以英文为主。根据文件夹和曲名加上中文检索词。
function describeTrack(path) {
  const [folder, filename] = path.split("/");
  const title = filename.slice(0, -4);
  const tags = [];
  if (/hip hop|hippety hop|^rap /i.test(title)) tags.push("嘻哈");
  if (/chill|ambient|relax|meditat|new age/i.test(title)) tags.push("舒缓");
  if (/electro|trance|^house |^tech /i.test(title)) tags.push("电子");
  if (/beat|drum|groove|percuss|bongo|dnb/i.test(title)) tags.push("鼓点");
  if (/piano/i.test(title)) tags.push("钢琴");
  if (/rock/i.test(title)) tags.push("摇滚");
  if (/dance|disco|^house /i.test(title)) tags.push("舞曲");
  if (folder !== "Zoned" || !tags.length) tags.push(genres[folder]);
  const detail = [...new Set(tags)].join(" · ");
  return { path, title, detail, keywords: normalizeName(title + folder + detail) };
}

let catalog = picks.map(describeTrack);
let catalogState = "idle";
let download = null;
let pageSize = 15;

async function loadCatalog() {
  if (catalogState === "ready" || catalogState === "loading") return;
  catalogState = "loading";
  renderLibrary();
  try {
    const response = await fetch(catalogURL, {
      signal: AbortSignal.timeout(10000), credentials: "omit", referrerPolicy: "no-referrer"
    });
    if (!response.ok) throw new Error("目录暂不可用");
    const data = await response.json();
    const paths = data.tree
      .filter(item => item.type === "blob" && /^[^/]+\/[^/]+\.mp3$/i.test(item.path))
      .map(item => item.path);
    if (!paths.length || data.truncated) throw new Error("目录不完整");
    // 保留推荐排序，再显示其余的歌曲。
    catalog = [...new Set([...picks, ...paths])].map(describeTrack);
    catalogState = "ready";
  } catch {
    catalogState = "limited";
  }
  if (library.open) renderLibrary();
}

function showTrackHint() {
  const initial = config.music.autoDetect === false ? "在线播放 · 手动打拍" : "在线播放 · 自动识拍";
  setText("fileHint", musicHint || initial);
}

function resetMusic() {
  // 换歌时旧的分析即使稍后才算完，也不能覆盖新歌的节拍。
  analysisId++;
  detected = null;
  manuallySynced = false;
  resetTaps();
  audio.pause();
  resetGroove();
  setButton(byId("listen"), "play", "播放音乐");
  if (audio.src) {
    URL.revokeObjectURL(audio.src);
    audio.removeAttribute("src");
    audio.load();
  }
  byId("start").disabled = false;
  byId("listen").disabled = true;
  byId("filename").textContent = "搜索音乐";
  byId("filename").title = "";
  musicHint = "";
  showTrackHint();
  heldBeat = 0;
  beatOrigin = performance.now();
  setTempo(config.music.defaultBpm);
  if (phase === "happy") showPhase("idle");
  showMode();
  notify("");
}

// file 既可以是用户选的 File，也可以是从 FreePD 读取的 Blob。
// 播放和分析复用同一份数据，避免重复下载。
function useFile(file, track = null) {
  if (session) return;
  cancelDownload();
  library.close();
  resetMusic();
  audio.src = URL.createObjectURL(file);
  showMode();
  byId("filename").textContent = track ? track.title : fileTitle(file);
  byId("filename").title = track ? track.title + " · FreePD" : file.name;
  byId("listen").disabled = false;
  musicHint = track ? "在线播放 · 可手动打拍" : "本地播放 · 可手动打拍";
  showTrackHint();
  playMusic();
  if (config.music.autoDetect !== false) analyzeFile(file, analysisId);
}

function cancelDownload() {
  download?.controller.abort();
  download = null;
}

async function playOnline(track) {
  if (session) return;
  const sameTrack = download?.track.path === track.path;
  cancelDownload();
  if (sameTrack) {
    renderLibrary();
    return;
  }

  const controller = new AbortController();
  download = { track, controller };
  renderLibrary();
  const timeout = setTimeout(() => controller.abort(), 35000);
  try {
    // 每段路径分别编码，让空格、括号等字符都能正常工作。
    const url = audioBase + track.path.split("/").map(encodeURIComponent).join("/");
    const response = await fetch(url, {
      signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer"
    });
    if (!response.ok) throw new Error("音频请求失败");
    const blob = await response.blob();
    if (!blob.size || blob.type.includes("text/html")) throw new Error("音频无效");

    // 等待期间可能已切歌、关窗或改选本地文件，这时绝不能突然播放旧歌。
    if (download?.controller !== controller || !library.open) return;
    download = null;
    useFile(blob, track);
  } catch {
    if (download?.controller !== controller) return;
    download = null;
    renderLibrary();
    setText("searchStatus", "这首歌加载失败，请重试或换一首。");
  } finally {
    clearTimeout(timeout);
  }
}

function addSong(parent, title, detail, play, loading = false) {
  const row = document.createElement("div");
  row.className = "song";
  const info = document.createElement("span");
  const name = document.createElement("strong");
  name.textContent = title;
  const caption = document.createElement("small");
  caption.textContent = detail;
  info.title = title + " · " + detail;
  info.append(name, caption);
  const button = document.createElement("button");
  button.textContent = loading ? "取消" : "播放";
  button.setAttribute("aria-label", (loading ? "取消加载 " : "播放 ") + title);
  button.addEventListener("click", play);
  row.append(info, button);
  byId(parent).append(row);
}

function renderLibrary() {
  const query = byId("query").value.trim();
  const terms = query.split(/\s+/).map(normalizeName);
  const matches = name => terms.every(term => name.includes(term));
  for (const button of byId("genres").children) {
    button.setAttribute("aria-pressed", button.dataset.tag === query);
  }

  byId("localTracks").replaceChildren();
  for (const file of files.values()) {
    if (matches(normalizeName(file.name))) {
      addSong("localTracks", fileTitle(file), "本地音乐", () => useFile(file));
    }
  }
  byId("localSection").hidden = !byId("localTracks").childElementCount;

  const results = catalog.filter(track => matches(track.keywords));
  setText("onlineHeading", "FreePD 在线曲库 · " + results.length + " 首");
  byId("onlineTracks").replaceChildren();
  for (const track of results.slice(0, pageSize)) {
    const loading = download?.track.path === track.path;
    addSong("onlineTracks", track.title, loading ? "加载中…" : track.detail, () => playOnline(track), loading);
  }
  byId("showMore").hidden = pageSize >= results.length;

  let status = "";
  if (catalogState === "limited") status = "暂时只能加载推荐曲目，点击搜索重试。";
  else if (!results.length && catalogState === "loading") status = "正在读取曲库…";
  else if (!results.length && byId("localSection").hidden) status = "曲库中没有找到这首歌。可以换个关键词，或导入自己的音频。";
  setText("searchStatus", status);
}

function refreshSearch() {
  cancelDownload();
  pageSize = 15;
  byId("songList").scrollTop = 0;
  renderLibrary();
}

byId("choose").addEventListener("click", () => {
  byId("noMusic").hidden = !audio.src;
  library.showModal();
  refreshSearch();
  loadCatalog();
});
byId("closeLibrary").addEventListener("click", () => library.close());
library.addEventListener("close", cancelDownload);
byId("noMusic").addEventListener("click", () => {
  resetMusic();
  library.close();
});
byId("query").addEventListener("input", refreshSearch);
byId("searchForm").addEventListener("submit", event => {
  event.preventDefault();
  refreshSearch();
  loadCatalog();
});
byId("genres").addEventListener("click", event => {
  const tag = event.target.dataset.tag;
  if (tag === undefined) return;
  byId("query").value = tag;
  refreshSearch();
});
byId("showMore").addEventListener("click", () => {
  pageSize += 15;
  renderLibrary();
});

byId("import").addEventListener("click", () => {
  cancelDownload();
  renderLibrary();
  byId("file").click();
});
byId("file").addEventListener("change", event => {
  const selected = Array.from(event.target.files);
  event.target.value = "";
  if (!selected.length || session) return;
  for (const file of selected) files.set(file.name + ":" + file.size, file);
  if (selected.length === 1) {
    useFile(selected[0]);
  } else {
    byId("query").value = "";
    refreshSearch();
    if (!library.open) library.showModal();
  }
});

// 七、自动识拍。只保存节拍时间（毫秒），不保存解码后的声音。
let analysisId = 0;
let detected = null; // bpm 是全曲速度，times 是拍点毫秒数，accents 是每拍的强弱和类型
let manuallySynced = false;

async function analyzeFile(file, id) {
  musicHint = "正在分析鼓点…";
  showTrackHint();
  byId("start").disabled = true;
  try {
    // 降低采样率可以减小内存使用。很大的文件直接保留播放与手动打拍。
    if (file.size > 80 * 1024 * 1024) throw new Error("文件过大");
    const decoder = new OfflineAudioContext(1, 1, 12000);
    const bytes = await file.arrayBuffer();
    if (analysisId !== id) return;
    const buffer = await decoder.decodeAudioData(bytes);
    if (analysisId !== id || session) return;

    const peaks = findAttacks(buffer);
    detected = trackBeats(peaks, buffer.duration * 1000);
    if (detected) {
      detected.accents = measureAccents(detected, peaks);
      setTempo(detected.bpm);
      musicHint = "已自动识拍";
      if (!taps.length) resetTaps();
    } else {
      musicHint = "鼓点不明显 · 可手动打拍";
    }
  } catch {
    if (analysisId !== id) return;
    musicHint = "未能识拍 · 可手动打拍";
  } finally {
    if (analysisId === id) {
      showMode();
      showTrackHint();
      byId("start").disabled = false;
    }
  }
}

// 第一步：每 10 毫秒观察一次低音和整体音量。鼓声的特点是突然变强，
// 持续响的低音只在开始时算一下。相距很近的两个峰只保留强的那个。
function findAttacks(buffer) {
  const samples = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : samples;
  const size = Math.round(buffer.sampleRate / 100);
  const rise = [];
  let bass = 0;
  let oldBass = 0;
  let oldFull = 0;
  for (let i = 0; i + size <= samples.length; i += size) {
    let lowEnergy = 0;
    let fullEnergy = 0;
    for (let j = i; j < i + size; j++) {
      const x = (samples[j] + right[j]) / 2;
      bass += 0.075 * (x - bass); // 简单的低通滤波，让底鼓更突出
      lowEnergy += bass * bass;
      fullEnergy += x * x;
    }
    const low = Math.sqrt(lowEnergy / size);
    const full = Math.sqrt(fullEnergy / size);
    rise.push(Math.max(0, low - oldBass) + 0.35 * Math.max(0, full - oldFull));
    oldBass = low;
    oldFull = full;
  }

  const peaks = [];
  let average = 0;
  for (let i = 0; i < rise.length; i++) {
    const strength = rise[i];
    average += (strength - average) * 0.04;
    if (strength < 0.002 || strength < average * 2.3) continue;
    if (strength < rise[i - 1] || strength < rise[i + 1]) continue;
    const previous = peaks.at(-1);
    if (previous && i * 10 - previous.time < 100) {
      if (previous.strength >= strength) continue;
      peaks.pop();
    }
    peaks.push({ time: i * 10, strength });
  }
  return peaks;
}

// 第二步：在一小段音乐里寻找反复出现的时间间隔。
// 同时检查 1、2、3、4 拍的距离，漏掉一记鼓也有机会找回节奏。
function estimateGrid(peaks, lengthMs, threshold = 0.07) {
  if (peaks.length < 5) return null;
  const max = Math.max(...peaks.map(p => p.strength));
  const hits = peaks.filter(p => p.strength > max * threshold);
  if (hits.length < 5) return null;
  const pairs = [];
  const votes = new Float32Array(410);
  for (let i = 0; i < hits.length; i++) {
    for (let j = i + 1; j < hits.length; j++) {
      const gap = hits[j].time - hits[i].time;
      if (gap > 4000) break;
      const weight = Math.sqrt(hits[i].strength * hits[j].strength) / max;
      pairs.push({ gap, weight });
      // 前后 30 毫秒内的误差都给一些分数，容许真人演奏略有快慢。
      for (let k = -3; k <= 3; k++) votes[gap / 10 + k] += weight * (4 - Math.abs(k));
    }
  }

  let best = 0;
  let period = 0;
  // 间隔落在两个采样格之间时做线性插值。例如 160 BPM 的一拍是 37.5 格。
  function vote(lag) {
    const i = Math.floor(lag);
    return votes[i] + (votes[i + 1] - votes[i]) * (lag - i);
  }
  for (let ms = 320; ms <= 1000; ms++) {
    const lag = ms / 10;
    const score = vote(lag) + 0.65 * vote(2 * lag) + 0.4 * vote(3 * lag) + 0.3 * vote(4 * lag);
    if (score > best) {
      best = score;
      period = ms;
    }
  }
  if (!period) return null;
  // 若两拍正中间也总有同样强的鼓点，优先选择更细的拍子，减少快歌被算成半速的情况。
  const halfLag = period / 20;
  if (period >= 640 && vote(halfLag) > 0.83 * vote(halfLag * 2) &&
      vote(halfLag * 3) > 0.8 * vote(halfLag * 4)) period /= 2;

  // 用多拍之间的真实距离细调。比如 60000 / 128 不是 10 毫秒的整数倍。
  let sum = 0;
  let total = 0;
  for (const { gap, weight } of pairs) {
    const n = Math.round(gap / period);
    if (n > 0 && Math.abs(gap - n * period) < 48) {
      sum += weight * gap;
      total += weight * n;
    }
  }
  if (!total) return null;
  period = sum / total;

  // 速度只告诉我们拍子间隔多久。还得确定哪一下是拍点，不能默认歌曲从 0 秒起鼓。
  let anchor = null;
  let topScore = 0;
  for (const candidate of hits) {
    let score = 0;
    let matched = 0;
    for (const hit of hits) {
      const beats = (hit.time - candidate.time) / period;
      const error = Math.abs(beats - Math.round(beats)) * period;
      if (error < 45) {
        score += Math.sqrt(hit.strength / max) * (1 - error / 50);
        matched++;
      }
    }
    // 无明显周期的声音不强行猜测。
    if (matched >= 5 && matched >= 0.38 * lengthMs / period && score > topScore) {
      topScore = score;
      anchor = candidate.time;
    }
  }
  const allStrength = hits.reduce((sum, hit) => sum + Math.sqrt(hit.strength / max), 0);
  if (anchor === null || topScore < 0.32 * allStrength) return null;
  return { period, anchor };
}

// 第三步：分段估算，找到每拍实际落下的时刻，适应歌曲中途变速。
// 间奏或弱拍用附近的节奏补齐，避免一直等不到下一拍。
function trackBeats(peaks, duration, strongOnly = false) {
  const blocks = [];
  const span = 6000;
  for (let from = 0; from < duration; from += span) {
    const left = Math.max(0, from - 2000);
    const right = Math.min(duration, from + span + 2000);
    const local = peaks.filter(hit => hit.time >= left && hit.time < right);
    blocks.push(estimateGrid(local, right - left, strongOnly ? 0.45 : 0.07));
  }
  const periods = blocks.filter(Boolean).map(grid => grid.period).sort((a, b) => a - b);
  if (!periods.length || periods.length < blocks.length * 0.25) {
    // 伴奏密集时，较弱的声音可能盖过主拍。只取强音再试一次。
    return strongOnly ? null : trackBeats(peaks, duration, true);
  }
  const typical = periods[Math.floor(periods.length / 2)];
  if (strongOnly) {
    // 只用强音时，要求多个片段的速度接近，避免把偶然出现的几个响声当成鼓点。
    const consistent = periods.filter(period => Math.abs(period - typical) < typical * 0.03);
    if (consistent.length < Math.max(2, periods.length * 0.7)) return null;
  }
  const times = [];
  let previous = blocks.find(Boolean);
  for (let i = 0; i < blocks.length; i++) {
    const grid = blocks[i] || previous;
    const { anchor, period } = grid;
    previous = grid;
    const from = i * span;
    const to = Math.min(duration, from + span);
    const first = anchor + Math.ceil((from - anchor) / period) * period;
    for (let t = first; t < to; t += period) {
      if (!times.length || t - times.at(-1) > period * 0.55) times.push(t);
    }
  }
  if (times.length < 4) return null;
  return { times: alignDrums(times, peaks, typical), bpm: Math.round(60000 / typical) };
}

// 第四步：整段估出的拍子有时会比真正的鼓声早或晚，尤其是前奏和变速处。
// 从前后两拍的中点划界，每个鼓声只分给一拍。离预测位置越远，鼓声就要越响才会选中。
function alignDrums(times, peaks, typical) {
  const result = [];
  let left = 0;
  let previousScore = 0;
  for (const [i, time] of times.entries()) {
    const before = time - (times[i - 1] ?? time - typical);
    const after = (times[i + 1] ?? time + typical) - time;
    const step = Math.min(before, after);
    let best = time;
    let score = 0;
    while (left < peaks.length && peaks[left].time < time - before / 2) left++;
    for (let j = left; j < peaks.length && peaks[j].time < time + after / 2; j++) {
      const hit = peaks[j];
      const distance = (time - hit.time) / step;
      const weight = hit.strength / (1 + 10 * distance * distance);
      if (weight > score) {
        score = weight;
        best = hit.time;
      }
    }
    // 跨过分段边界时，同一记鼓声附近可能留下多余的预测拍。只保留更有把握的一下。
    if (result.length && best - result.at(-1) < step * 0.59) {
      if (score <= previousScore) continue;
      result.pop();
    }
    result.push(best);
    previousScore = score;
  }
  return result;
}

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
  progress.hidden = !enabled && phase === "idle";
  if (!enabled && session?.plan.cues) {
    drawRail(session.plan, session.elapsed);
  }
  revealControls();
});
document.addEventListener("pointermove", revealControls);
document.addEventListener("pointerdown", revealControls);

// 上面的变量和事件都准备好后才开始读配置。
init();
