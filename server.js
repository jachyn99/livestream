import express from "express";
import http from "http";
import { WebSocketServer } from "ws";
import { parseFile } from "music-metadata";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MUSIC_DIR = path.join(__dirname, "music");
const PUBLIC_DIR = path.join(__dirname, "public");
const PLAYLIST_FILE = path.join(__dirname, "playlist.txt");
const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.static(PUBLIC_DIR));
app.use("/music", express.static(MUSIC_DIR)); // supports range requests for audio seeking

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

// ---------- Radio state ----------
let playlist = [];       // [{ file, duration }]
let currentIndex = -1;
let trackStartedAt = 0;  // server epoch ms
let advanceTimer = null;
let generation = 0;      // bumps every time we build a fresh playlist, for playlist.txt labeling

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function getMp3Files() {
  try {
    const files = await fs.readdir(MUSIC_DIR);
    return files.filter((f) => f.toLowerCase().endsWith(".mp3"));
  } catch {
    return [];
  }
}

async function buildPlaylist() {
  const files = await getMp3Files();
  if (files.length === 0) return [];

  const ordered = shuffle(files);
  const tracks = [];
  for (const file of ordered) {
    let duration = 180; // fallback 3 min if metadata read fails
    try {
      const meta = await parseFile(path.join(MUSIC_DIR, file), { duration: true });
      if (meta.format.duration) duration = meta.format.duration;
    } catch (err) {
      console.warn(`Could not read duration for ${file}, using fallback. (${err.message})`);
    }
    tracks.push({ file, duration });
  }

  generation++;
  const lines = [
    `# Burntballs Lofi playlist — generation ${generation}`,
    `# generated ${new Date().toISOString()}`,
    ...tracks.map((t, i) => `${i + 1}. ${t.file} | ${t.duration.toFixed(1)}s`),
  ];
  await fs.writeFile(PLAYLIST_FILE, lines.join("\n") + "\n", "utf-8");

  return tracks;
}

function currentTrack() {
  return playlist[currentIndex] || null;
}

function upNext(count = 5) {
  const out = [];
  for (let i = 1; i <= count && playlist.length; i++) {
    out.push(playlist[(currentIndex + i) % playlist.length].file);
  }
  return out;
}

function broadcastState() {
  const state = {
    type: "state",
    serverTime: Date.now(),
    current: currentTrack() ? currentTrack().file : null,
    duration: currentTrack() ? currentTrack().duration : 0,
    startedAt: trackStartedAt,
    upNext: upNext(),
    viewers: wss.clients.size,
  };
  const payload = JSON.stringify(state);
  for (const client of wss.clients) {
    if (client.readyState === client.OPEN) client.send(payload);
  }
}

async function playCurrent() {
  trackStartedAt = Date.now();
  broadcastState();
  const track = currentTrack();
  if (advanceTimer) clearTimeout(advanceTimer);
  const durationMs = track ? track.duration * 1000 : 8000;
  advanceTimer = setTimeout(advance, durationMs);
}

async function advance() {
  currentIndex++;
  if (currentIndex >= playlist.length) {
    // playlist finished -> generate a brand new shuffled playlist automatically
    playlist = await buildPlaylist();
    currentIndex = 0;
  }
  if (playlist.length === 0) {
    // no music yet — poll until some mp3s show up in /music
    console.warn("No .mp3 files found in /music — waiting...");
    advanceTimer = setTimeout(advance, 10000);
    broadcastState();
    return;
  }
  await playCurrent();
}

async function startRadio() {
  playlist = await buildPlaylist();
  currentIndex = 0;
  if (playlist.length === 0) {
    console.warn("No .mp3 files found in /music yet — drop some in and the stream will pick them up automatically.");
    advanceTimer = setTimeout(advance, 10000);
    return;
  }
  await playCurrent();
}

// ---------- WebSocket (live sync + viewer count) ----------
wss.on("connection", (ws) => {
  // send current state immediately so new joiners sync up
  ws.send(
    JSON.stringify({
      type: "state",
      serverTime: Date.now(),
      current: currentTrack() ? currentTrack().file : null,
      duration: currentTrack() ? currentTrack().duration : 0,
      startedAt: trackStartedAt,
      upNext: upNext(),
      viewers: wss.clients.size,
    })
  );
  broadcastState(); // let everyone else's viewer count update too

  ws.on("close", () => broadcastState());
});

// periodic heartbeat so viewer counts / late drift stay fresh even mid-track
setInterval(() => {
  if (wss.clients.size > 0) broadcastState();
}, 15000);

server.listen(PORT, () => {
  console.log(`Burntballs Lofi running at http://localhost:${PORT}`);
  startRadio();
});
