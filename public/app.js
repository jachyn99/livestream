(() => {
  const audio = document.getElementById("audio");
  const joinBtn = document.getElementById("join-btn");
  const trackNameEl = document.getElementById("current-track");
  const upNextLine = document.getElementById("up-next-line");
  const viewersEl = document.getElementById("viewers");
  const progressFill = document.getElementById("progress-fill");

  let clockOffset = 0;       // serverTime - Date.now(), refreshed on every message
  let hasJoined = false;     // whether the user granted audio playback
  let latest = null;         // last state message from server

  function serverNow() {
    return Date.now() + clockOffset;
  }

  function wsUrl() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${location.host}/ws`;
  }

  function connect() {
    const ws = new WebSocket(wsUrl());

    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === "state") handleState(msg);
    });

    ws.addEventListener("close", () => {
      setTimeout(connect, 2000);
    });
  }

  function handleState(msg) {
    clockOffset = msg.serverTime - Date.now();
    latest = msg;

    viewersEl.textContent = `${msg.viewers} listening`;

    if (!msg.current) {
      trackNameEl.textContent = "Waiting for tracks in /music…";
      upNextLine.textContent = "—";
      return;
    }

    trackNameEl.textContent = prettify(msg.current);
    upNextLine.textContent = msg.upNext.length
      ? msg.upNext.map(prettify).join(", ")
      : "—";

    const elapsed = Math.max(0, (serverNow() - msg.startedAt) / 1000);
    const pct = msg.duration ? Math.min(100, (elapsed / msg.duration) * 100) : 0;
    progressFill.style.width = pct + "%";

    syncAudio(msg, elapsed);
  }

  function prettify(filename) {
    return filename.replace(/\.mp3$/i, "").replace(/[_-]+/g, " ").trim();
  }

  function syncAudio(msg, elapsed) {
    const isNewTrack = !audio.dataset.file || audio.dataset.file !== msg.current;

    if (isNewTrack) {
      audio.dataset.file = msg.current;
      audio.src = `/music/${encodeURIComponent(msg.current)}`;
      audio.currentTime = elapsed;
      if (hasJoined) audio.play().catch(() => {});
    } else if (hasJoined && !audio.paused) {
      if (Math.abs(audio.currentTime - elapsed) > 1.2) {
        audio.currentTime = elapsed;
      }
    }
  }

  joinBtn.addEventListener("click", () => {
    hasJoined = true;
    joinBtn.classList.add("hidden");
    if (latest && latest.current) {
      const elapsed = Math.max(0, (serverNow() - latest.startedAt) / 1000);
      if (!audio.src) {
        audio.dataset.file = latest.current;
        audio.src = `/music/${encodeURIComponent(latest.current)}`;
      }
      audio.currentTime = elapsed;
    }
    audio.play().catch(() => {});
  });

  connect();
})();
