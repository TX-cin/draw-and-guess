import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getDatabase, ref, set, get, update, onValue, push, remove, runTransaction, onDisconnect } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const STICKERS = [
  { id: "curiga", label: "CURIGA", src: "stickers/curiga.jpg" },
  { id: "apa-coba", label: "APA COBA", src: "stickers/apa-coba.jpg" },
  { id: "ijin-tampil", label: "IJIN TAMPIL", src: "stickers/ijin-tampil.jpg" },
  { id: "gak-beres", label: "GAK BERES", src: "stickers/gak-beres.jpg" },
  { id: "sengaja-marah", label: "MARAH?", src: "stickers/sengaja-marah.jpg" },
  { id: "guwa-tandain", label: "TANDAIN", src: "stickers/guwa-tandain.jpg" }
];
const STICKER_MAP = Object.fromEntries(STICKERS.map(s => [s.id, s]));

const $ = id => document.getElementById(id);
const app = initializeApp(firebaseConfig);
const db = getDatabase(app);

let roomId = null;
let playerId = sessionStorage.getItem("dgPlayerId") || crypto.randomUUID();
sessionStorage.setItem("dgPlayerId", playerId);

let roomData = null;
let playerName = "";
let isDrawing = false;
let currentColor = "#202333";
let brushSize = 7;
let erasing = false;
let canvas, ctx, lastPoint = null;
let unsubscribeRoom = null, unsubscribeStrokes = null, unsubscribeMessages = null, unsubscribeRoomList = null, timerInterval = null;
let seenMessages = new Set(), seenStrokes = new Set(), localPoints = [];

function toast(msg){
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2200);
}
function showError(msg){ $("lobbyError").textContent = msg; }
function code(){ return Math.random().toString(36).slice(2, 8).toUpperCase(); }
function isDrawer(){ return roomData?.drawerId === playerId; }
function isHost(){ return roomData?.hostId === playerId || (!roomData?.hostId && isDrawer()); }
function setConnected(v){
  $("connectionLabel").textContent = v ? "Terhubung ke Firebase" : "Tidak terhubung";
  document.querySelector(".online-dot").style.background = v ? "#4ade80" : "#64748b";
}
function normalize(s){ return String(s || "").toLowerCase().trim().replace(/\s+/g, ""); }
function escapeHtml(s){
  return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

/* ---------- Sticker picker setup ---------- */
function initStickerPicker(){
  const grid = $("stickerGrid");
  const picker = $("stickerPicker");
  const toggleBtn = $("stickerToggle");
  const closeBtn = $("closeStickerPicker");
  if (!grid || !picker || !toggleBtn) return;

  grid.innerHTML = STICKERS.map(s => `
    <button type="button" class="sticker-item" data-sticker="${s.id}" title="${escapeHtml(s.label)}">
      <img src="${s.src}" alt="${escapeHtml(s.label)}" loading="lazy" />
      <span>${escapeHtml(s.label)}</span>
    </button>
  `).join("");

  const close = () => {
    picker.classList.add("hidden");
    toggleBtn.classList.remove("active");
  };

  toggleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = picker.classList.contains("hidden");
    picker.classList.toggle("hidden", !willOpen);
    toggleBtn.classList.toggle("active", willOpen);
  });

  closeBtn?.addEventListener("click", close);

  document.addEventListener("click", (e) => {
    if (!picker.classList.contains("hidden") && !picker.contains(e.target) && e.target !== toggleBtn) {
      close();
    }
  });

  grid.querySelectorAll(".sticker-item").forEach(btn => {
    btn.addEventListener("click", async () => {
      const stickerId = btn.dataset.sticker;
      if (!roomId || !STICKER_MAP[stickerId]) return;
      close();
      try {
        await push(ref(db, `rooms/${roomId}/messages`), {
          name: playerName || "Pemain",
          sticker: stickerId,
          clue: isDrawer() && roomData?.status === "playing",
          at: Date.now()
        });
      } catch (err) {
        console.error(err);
        toast("Gagal mengirim stiker.");
      }
    });
  });
}

/* ---------- Public Room List ---------- */
function renderRoomList(roomsObj){
  const listEl = $("roomList");
  if (!listEl) return;
  const entries = Object.entries(roomsObj || {})
    .filter(([, r]) => r && r.isPublic !== false && Object.keys(r.players || {}).length > 0 && (Date.now() - (r.createdAt || 0) < 6 * 3600 * 1000))
    .sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0));

  if (!entries.length) {
    listEl.innerHTML = `<div class="room-empty">Belum ada room publik yang aktif.<br>Buat room baru di tab <b>Buat Room</b>!</div>`;
    return;
  }

  listEl.innerHTML = entries.map(([id, r]) => {
    const players = r.players || {};
    const count = Object.keys(players).length;
    const maxP = r.maxPlayers || 2;
    const full = count >= maxP;
    const playing = r.status === "playing";
    const hostName = players[r.hostId]?.name || Object.values(players)[0]?.name || "Host";
    const roundSec = r.roundSeconds || 60;
    const badgeText = playing ? "Main" : (full ? "Penuh" : "Menunggu");
    const canJoin = !full && !playing;
    return `
      <div class="room-card">
        <div class="room-info">
          <div class="room-top-line">
            <span class="room-card-code">${escapeHtml(id)}</span>
            <span class="room-badge ${playing || full ? "is-playing" : ""}">${badgeText}</span>
          </div>
          <div class="room-meta">Host: ${escapeHtml(hostName)} · ${count}/${maxP} · ${roundSec}s</div>
        </div>
        <button type="button" class="room-join-btn" data-join="${escapeHtml(id)}" ${canJoin ? "" : "disabled"}>
          ${canJoin ? "Gabung" : (full ? "Penuh" : "Jalan")}
        </button>
      </div>
    `;
  }).join("");

  listEl.querySelectorAll("[data-join]").forEach(btn => {
    btn.addEventListener("click", () => joinRoomById(btn.dataset.join));
  });
}

function subscribeRoomList(){
  unsubscribeRoomList?.();
  const listEl = $("roomList");
  if (listEl) listEl.innerHTML = `<div class="room-empty">Memuat daftar room…</div>`;
  try {
    unsubscribeRoomList = onValue(
      ref(db, "rooms"),
      snap => renderRoomList(snap.val() || {}),
      err => {
        console.warn("Room list error:", err);
        if (listEl) {
          listEl.innerHTML = `<div class="room-empty">Daftar room belum diizinkan oleh Firebase Rules.<br>Tambahkan <code>".read": true</code> di bagian <code>"rooms"</code>, atau gabung pakai tab <b>Kode</b>.</div>`;
        }
      }
    );
  } catch (err) {
    console.warn(err);
  }
}

function stopRoomList(){
  unsubscribeRoomList?.();
  unsubscribeRoomList = null;
}

/* ---------- Lobby ---------- */
document.querySelectorAll(".tab").forEach(btn => btn.onclick = () => {
  const tab = btn.dataset.tab;
  document.querySelectorAll(".tab").forEach(x => x.classList.toggle("active", x === btn));
  $("createPanel").classList.toggle("hidden", tab !== "create");
  $("roomsPanel").classList.toggle("hidden", tab !== "rooms");
  $("joinPanel").classList.toggle("hidden", tab !== "join");
  showError("");
  if (tab === "rooms") subscribeRoomList();
  else stopRoomList();
});

$("refreshRooms")?.addEventListener("click", subscribeRoomList);

$("createRoom").onclick = async () => {
  playerName = $("playerName").value.trim() || "Player 1";
  const maxPlayers = Number($("maxPlayersSelect")?.value) || 2;
  const roundSeconds = Number($("roundTimeSelect")?.value) || 60;
  const isPublic = $("isPublicRoom") ? $("isPublicRoom").checked : true;
  const id = code();
  try {
    await set(ref(db, `rooms/${id}`), {
      createdAt: Date.now(),
      status: "waiting",
      round: 1,
      hostId: playerId,
      drawerId: playerId,
      maxPlayers,
      roundSeconds,
      isPublic,
      turnEndsAt: 0,
      word: "",
      players: {
        [playerId]: { name: playerName, score: 0, joinedAt: Date.now() }
      }
    });
    await enterRoom(id);
  } catch (e) {
    showError("Gagal membuat room. Periksa konfigurasi Firebase dan Rules.");
    console.error(e);
  }
};

async function joinRoomById(rawId){
  playerName = $("playerName").value.trim() || "Player 2";
  const id = String(rawId || "").trim().toUpperCase();
  if (id.length < 4) return showError("Masukkan kode room yang benar.");
  try {
    const snap = await get(ref(db, `rooms/${id}`));
    if (!snap.exists()) return showError("Room tidak ditemukan.");
    const data = snap.val();
    const maxPlayers = data.maxPlayers || 2;
    if (Object.keys(data.players || {}).length >= maxPlayers) {
      return showError(`Room sudah penuh (maksimal ${maxPlayers} pemain).`);
    }
    if (data.status === "playing") return showError("Permainan di room ini sudah dimulai.");
    await update(ref(db, `rooms/${id}/players`), {
      [playerId]: { name: playerName, score: 0, joinedAt: Date.now() }
    });
    await enterRoom(id);
  } catch (e) {
    showError("Tidak bisa bergabung. Cek Firebase Rules.");
    console.error(e);
  }
}

$("joinRoom").onclick = () => joinRoomById($("roomCodeInput").value);

/* ---------- Room ---------- */
async function enterRoom(id){
  stopRoomList();
  roomId = id;
  seenMessages.clear();
  $("messages").innerHTML = '<div class="system-message">Chat, clue &amp; stiker akan muncul di sini.</div>';
  $("lobby").classList.add("hidden");
  $("game").classList.remove("hidden");
  $("roomCode").textContent = id;

  canvas = $("drawingCanvas");
  ctx = canvas.getContext("2d");
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  clearLocal();

  unsubscribeRoom = onValue(ref(db, `rooms/${id}`), snap => {
    if (!snap.exists()) {
      toast("Room sudah ditutup.");
      leave();
      return;
    }
    roomData = snap.val();
    renderRoom();
    setConnected(true);
  });
  try {
    onDisconnect(ref(db, `rooms/${id}/players/${playerId}`)).remove();
  } catch (e) {
    console.warn("onDisconnect error:", e);
  }
  subscribeStrokes();
  subscribeMessages();
}

function renderRoom(){
  const players = roomData.players || {};
  const count = Object.keys(players).length;
  const maxPlayers = roomData.maxPlayers || 2;
  const drawer = isDrawer();
  const playing = roomData.status === "playing";
  const roundSec = roomData.roundSeconds || 60;

  $("players").innerHTML = Object.entries(players)
    .map(([id, p]) => `<span class="player-chip">${id === playerId ? "● " : ""}<b>${escapeHtml(p.name)}</b></span>`)
    .join("") + `<span class="player-chip">${count}/${maxPlayers}</span>`;

  $("scoreboard").innerHTML = Object.entries(players)
    .sort((a, b) => (b[1].score || 0) - (a[1].score || 0))
    .map(([id, p]) => `<div class="score-row"><span>${id === roomData.drawerId ? "✏️" : "🎯"} ${escapeHtml(p.name)} ${id === playerId ? "(kamu)" : ""}</span><strong>${p.score || 0} pts</strong></div>`)
    .join("");

  $("roundLabel").textContent = `RONDE ${roomData.round || 1}`;
  $("turnTitle").textContent = count < 2
    ? "Menunggu pemain lain…"
    : (drawer ? "Giliran kamu menggambar!" : "Giliran kamu menebak!");

  $("resetMatch")?.classList.toggle("hidden", !isHost());
  $("deleteRoomBtn")?.classList.toggle("hidden", !isHost());
  $("canvasOverlay").classList.toggle("hidden", count >= 2 && playing);
  $("drawTools").classList.toggle("hidden", !drawer || !playing);
  $("promptRow").classList.toggle("hidden", !drawer || roomData.status !== "waiting");

  $("guessForm").classList.remove("hidden");
  if (drawer && playing) {
    $("chatTitle").textContent = "Chat & Clue Host";
    $("guessInput").placeholder = "Ketik clue buat lawan (jangan jawabannya)...";
    $("chatNote").textContent = "Mode Clue: pesanmu diberi tanda CLUE untuk lawan.";
  } else if (drawer && roomData.status === "waiting") {
    $("chatTitle").textContent = "Obrolan Room";
    $("guessInput").placeholder = "Kirim pesan atau stiker...";
    $("chatNote").textContent = "Kamu juga bisa kirim stiker sambil menunggu.";
  } else {
    $("chatTitle").textContent = "Tebak gambarnya!";
    $("guessInput").placeholder = "Ketik tebakanmu atau kirim stiker...";
    $("chatNote").textContent = "Jangan kasih tahu jawaban ke lawan 😉";
  }

  $("wordArea").textContent = drawer
    ? (roomData.status === "waiting" ? "Tentukan kata rahasia untuk digambar." : `Kata rahasia: ${roomData.word || "—"}`)
    : (roomData.status === "waiting" ? "Menunggu host memulai permainan…" : "Tebak gambar yang sedang dibuat!");

  if (count >= 2 && roomData.status === "waiting" && !drawer) {
    $("canvasOverlay").textContent = "Host sedang menyiapkan kata…";
  } else if (count < 2) {
    $("canvasOverlay").textContent = "Menunggu pemain lain bergabung…";
  }

  if (playing) startTimer();
  else {
    stopTimer();
    $("timer").textContent = `⏱ ${roundSec}s`;
  }
}

function startTimer(){
  stopTimer();
  const tick = () => {
    const left = Math.max(0, Math.ceil(((roomData.turnEndsAt || Date.now()) - Date.now()) / 1000));
    $("timer").textContent = `⏱ ${left}s`;
    if (left === 0 && isDrawer()) finishTurn("Waktu habis!");
  };
  tick();
  timerInterval = setInterval(tick, 500);
}
function stopTimer(){
  if (timerInterval) clearInterval(timerInterval);
  timerInterval = null;
}

$("startRound").onclick = async () => {
  const word = $("wordInput").value.trim();
  if (word.length < 2) return toast("Isi kata yang mau digambar dulu.");
  if (Object.keys(roomData.players || {}).length < 2) return toast("Tunggu teman bergabung dulu.");
  const roundSec = roomData.roundSeconds || 60;
  await update(ref(db, `rooms/${roomId}`), {
    word,
    status: "playing",
    turnEndsAt: Date.now() + roundSec * 1000
  });
  await remove(ref(db, `rooms/${roomId}/strokes`));
  await remove(ref(db, `rooms/${roomId}/messages`));
  seenMessages.clear();
  $("messages").innerHTML = "";
  $("wordInput").value = "";
  toast("Mulai menggambar!");
};

$("resetMatch")?.addEventListener("click", async () => {
  if (!roomId || !roomData || !isHost()) return;
  const players = roomData.players || {};
  const updates = {
    status: "waiting",
    round: 1,
    drawerId: playerId,
    turnEndsAt: 0,
    word: ""
  };
  Object.keys(players).forEach(id => {
    updates[`players/${id}/score`] = 0;
  });
  await update(ref(db, `rooms/${roomId}`), updates);
  await remove(ref(db, `rooms/${roomId}/strokes`));
  await remove(ref(db, `rooms/${roomId}/messages`));
  seenMessages.clear();
  $("messages").innerHTML = "";
  await push(ref(db, `rooms/${roomId}/messages`), {
    system: true,
    text: "🔄 Skor direset! Mulai lagi dari Ronde 1."
  });
  toast("Skor berhasil direset!");
});

$("deleteRoomBtn")?.addEventListener("click", async () => {
  if (!roomId || !isHost()) return;
  try {
    await remove(ref(db, `rooms/${roomId}`));
    toast("Room ditutup & dihapus!");
  } catch (e) {
    console.error(e);
    toast("Gagal menghapus room.");
  }
});

/* ---------- Drawing ---------- */
function subscribeStrokes(){
  unsubscribeStrokes = onValue(ref(db, `rooms/${roomId}/strokes`), snap => {
    const all = snap.val() || {};
    clearLocal();
    Object.entries(all).forEach(([id, s]) => {
      seenStrokes.add(id);
      drawStroke(s);
    });
  });
}

function drawStroke(s){
  if (!s?.points?.length) return;
  ctx.strokeStyle = s.color || "#202333";
  ctx.lineWidth = s.size || 7;
  ctx.beginPath();
  ctx.moveTo(s.points[0].x * canvas.width, s.points[0].y * canvas.height);
  for (let i = 1; i < s.points.length; i++) {
    ctx.lineTo(s.points[i].x * canvas.width, s.points[i].y * canvas.height);
  }
  if (s.points.length === 1) {
    ctx.lineTo(s.points[0].x * canvas.width + .01, s.points[0].y * canvas.height + .01);
  }
  ctx.stroke();
}

function point(e){
  const r = canvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
    y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
  };
}

canvas = $("drawingCanvas");
ctx = canvas.getContext("2d");

canvas.addEventListener("pointerdown", e => {
  if (!isDrawer() || roomData?.status !== "playing") return;
  isDrawing = true;
  canvas.setPointerCapture(e.pointerId);
  lastPoint = point(e);
  localPoints = [lastPoint];
  ctx.strokeStyle = erasing ? "#ffffff" : currentColor;
  ctx.lineWidth = erasing ? brushSize * 2 : brushSize;
  ctx.beginPath();
  ctx.moveTo(lastPoint.x * canvas.width, lastPoint.y * canvas.height);
});

canvas.addEventListener("pointermove", e => {
  if (!isDrawing) return;
  const p = point(e);
  ctx.lineTo(p.x * canvas.width, p.y * canvas.height);
  ctx.stroke();
  localPoints.push(p);
});

async function endStroke(){
  if (!isDrawing) return;
  isDrawing = false;
  if (localPoints.length) {
    const id = push(ref(db, `rooms/${roomId}/strokes`)).key;
    seenStrokes.add(id);
    await set(ref(db, `rooms/${roomId}/strokes/${id}`), {
      color: erasing ? "#ffffff" : currentColor,
      size: erasing ? brushSize * 2 : brushSize,
      points: localPoints
    });
  }
  localPoints = [];
}

canvas.addEventListener("pointerup", endStroke);
canvas.addEventListener("pointercancel", endStroke);

document.querySelectorAll(".color").forEach(b => b.onclick = () => {
  document.querySelectorAll(".color").forEach(x => x.classList.remove("active"));
  b.classList.add("active");
  currentColor = b.dataset.color;
  erasing = false;
  $("eraser").classList.remove("active");
});
$("brushSize").oninput = e => brushSize = Number(e.target.value);
$("eraser").onclick = () => {
  erasing = !erasing;
  $("eraser").classList.toggle("active", erasing);
};
$("clearCanvas").onclick = async () => {
  if (!isDrawer()) return;
  await remove(ref(db, `rooms/${roomId}/strokes`));
  seenStrokes.clear();
  clearLocal();
};
$("undo").onclick = async () => {
  if (!isDrawer()) return;
  const snap = await get(ref(db, `rooms/${roomId}/strokes`));
  if (!snap.exists()) return;
  const entries = Object.keys(snap.val());
  await remove(ref(db, `rooms/${roomId}/strokes/${entries.at(-1)}`));
  seenStrokes.delete(entries.at(-1));
  clearLocal();
  const again = await get(ref(db, `rooms/${roomId}/strokes`));
  Object.entries(again.val() || {}).forEach(([id, s]) => {
    seenStrokes.add(id);
    drawStroke(s);
  });
};

function clearLocal(){
  if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
  seenStrokes.clear();
}

/* ---------- Chat, Clue & Sticker ---------- */
function subscribeMessages(){
  unsubscribeMessages = onValue(ref(db, `rooms/${roomId}/messages`), snap => {
    const all = snap.val() || {};
    Object.entries(all).forEach(([id, m]) => {
      if (seenMessages.has(id)) return;
      seenMessages.add(id);
      addMessage(m);
    });
  });
}

function addMessage(m){
  const list = $("messages");
  const placeholder = list.querySelector(".system-message");
  if (placeholder) placeholder.remove();

  const el = document.createElement("div");

  if (m.system) {
    el.className = "message system";
    el.textContent = m.text;
  } else if (m.sticker && STICKER_MAP[m.sticker]) {
    const s = STICKER_MAP[m.sticker];
    el.className = "message sticker-msg" + (m.clue ? " clue" : "");
    const head = document.createElement("div");
    head.className = "message-sticker-head";
    if (m.clue) {
      const badge = document.createElement("span");
      badge.className = "clue-badge";
      badge.textContent = "CLUE";
      head.appendChild(badge);
    }
    const b = document.createElement("b");
    b.textContent = m.name || "Pemain";
    head.appendChild(b);

    const img = document.createElement("img");
    img.className = "message-sticker";
    img.src = s.src;
    img.alt = s.label;

    el.append(head, img);
  } else {
    el.className = "message" + (m.clue ? " clue" : "");
    if (m.clue) {
      const badge = document.createElement("span");
      badge.className = "clue-badge";
      badge.textContent = "CLUE";
      el.appendChild(badge);
    }
    const b = document.createElement("b");
    b.textContent = (m.name || "Pemain") + ": ";
    el.append(b, document.createTextNode(m.text || ""));
  }

  list.appendChild(el);
  list.scrollTop = list.scrollHeight;
}

$("guessForm").onsubmit = async e => {
  e.preventDefault();
  const textGuess = $("guessInput").value.trim();
  if (!textGuess || !roomData || !roomId) return;

  const drawer = isDrawer();
  const playing = roomData.status === "playing";

  if (drawer && playing) {
    if (roomData.word && normalize(textGuess) === normalize(roomData.word)) {
      return toast("Jangan ketik kata rahasianya langsung!");
    }
    $("guessInput").value = "";
    await push(ref(db, `rooms/${roomId}/messages`), {
      name: playerName || "Host",
      text: textGuess,
      clue: true,
      at: Date.now()
    });
    return;
  }

  if (!playing) {
    $("guessInput").value = "";
    await push(ref(db, `rooms/${roomId}/messages`), {
      name: playerName || "Pemain",
      text: textGuess,
      at: Date.now()
    });
    return;
  }

  $("guessInput").value = "";
  if (normalize(textGuess) === normalize(roomData.word || "")) {
    await runTransaction(ref(db, `rooms/${roomId}/players/${playerId}/score`), v => (v || 0) + 10);
    await push(ref(db, `rooms/${roomId}/messages`), {
      system: true,
      text: `🎉 ${playerName} berhasil menebak! +10 poin`
    });
    await finishTurn(`${playerName} berhasil menebak!`);
  } else {
    await push(ref(db, `rooms/${roomId}/messages`), {
      name: playerName || "Pemain",
      text: textGuess,
      at: Date.now()
    });
  }
};

async function finishTurn(reason){
  if (!roomId || !roomData) return;
  const players = Object.keys(roomData.players || {});
  if (players.length < 2) return;
  const idx = players.indexOf(roomData.drawerId);
  const next = players[(idx + 1) % players.length] || playerId;
  await update(ref(db, `rooms/${roomId}`), {
    status: "waiting",
    drawerId: next,
    round: (roomData.round || 1) + 1,
    turnEndsAt: 0,
    word: ""
  });
  await push(ref(db, `rooms/${roomId}/messages`), {
    system: true,
    text: reason + " Giliran berganti."
  });
  clearLocal();
}

/* ---------- Controls ---------- */
$("copyCode").onclick = async () => {
  try {
    await navigator.clipboard.writeText(roomId);
    toast("Kode room disalin!");
  } catch {
    toast("Kode room: " + roomId);
  }
};

$("leaveRoom").onclick = leave;
async function leave(){
  stopTimer();
  unsubscribeRoom?.();
  unsubscribeStrokes?.();
  unsubscribeMessages?.();
  if (roomId) {
    try {
      await remove(ref(db, `rooms/${roomId}/players/${playerId}`));
      const s = await get(ref(db, `rooms/${roomId}/players`));
      if (!s.exists() || Object.keys(s.val()).length === 0) {
        await remove(ref(db, `rooms/${roomId}`));
      }
    } catch (e) {
      console.warn(e);
    }
  }
  roomId = null;
  roomData = null;
  seenMessages.clear();
  $("game").classList.add("hidden");
  $("lobby").classList.remove("hidden");
  setConnected(false);
}

window.addEventListener("beforeunload", () => {
  if (roomId) remove(ref(db, `rooms/${roomId}/players/${playerId}`));
});

initStickerPicker();
