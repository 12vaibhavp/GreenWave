/**
 * GREENWAVE Unified Command Center Application Logic
 * Coordinates Centralized Store (GreenWaveStore), FastAPI WebSockets,
 * 3D Digital Twin Bridge (TwinBridge), Server Operations, and All Views.
 */

let ws = null;
let queueChart = null;
let waitChart = null;
const MAX_CHART_POINTS = 30;
let serverPollTimer = null;

document.addEventListener("DOMContentLoaded", () => {
  initNavigation();
  initCharts();
  initStoreBindings();

  if (window.TwinBridge) {
    window.TwinBridge.init();
  }

  initWebSocket();
  refreshServerOverview();
  loadRLStatus();
  loadBenchmarkSummary();
  loadExperiments();

  serverPollTimer = setInterval(refreshServerOverview, 8000);
});

// ---------------------------------------------------------------------------
// 1. Navigation & Unified Tab Switching
// ---------------------------------------------------------------------------
function initNavigation() {
  const navItems = document.querySelectorAll(".nav-item[data-page]");
  navItems.forEach((item) => {
    item.addEventListener("click", () => {
      switchTab(item.getAttribute("data-page"));
    });
  });
}

function switchTab(pageId) {
  const navItems = document.querySelectorAll(".nav-item[data-page]");
  const pages = document.querySelectorAll(".page-section");

  navItems.forEach((n) => n.classList.toggle("active", n.getAttribute("data-page") === pageId));
  pages.forEach((p) => p.classList.toggle("active", p.id === `page-${pageId}`));

  if (window.GreenWaveStore) {
    window.GreenWaveStore.setState("activeTab", pageId, "ui");
  }

  if (pageId === "experiments") loadExperiments();
  if (pageId === "comparison") loadBenchmarkSummary();
  if (pageId === "rl") loadRLStatus();
  if (pageId === "server") refreshServerOverview();
}

// ---------------------------------------------------------------------------
// 2. Centralized Store Reactive Bindings
// ---------------------------------------------------------------------------
function initStoreBindings() {
  const store = window.GreenWaveStore;
  if (!store) return;

  store.on("twin3d:state", (twin) => {
    render3DTwinHUD(twin);

    // When backend SUMO is standby, mirror live 3D telemetry into Overview, Sensors & Signal Schematic
    const sim = store.getState().simulation;
    if (!sim.running && twin && twin.arms) {
      renderUnifiedTelemetryFrom3D(twin);
    }
  });

  store.on("api:log", (logs) => {
    renderApiLogTable(logs);
  });

  store.subscribe((state, section) => {
    if (section === "server" || section === "simulation" || section === "twin3d") {
      renderTopCommandBar(state);
    }
  });
}

function renderTopCommandBar(state) {
  const serverBadge = document.getElementById("cmd-server-pill");
  if (serverBadge) {
    serverBadge.innerText = state.server.healthy ? "API: HEALTHY" : "API: CHECKING";
    serverBadge.className = `cmd-pill ${state.server.healthy ? "cmd-pill-green" : "cmd-pill-yellow"}`;
  }

  const wsBadge = document.getElementById("cmd-ws-pill");
  if (wsBadge) {
    wsBadge.innerText = state.server.wsConnected ? "WS: CONNECTED" : "WS: RETRYING";
    wsBadge.className = `cmd-pill ${state.server.wsConnected ? "cmd-pill-green" : "cmd-pill-red"}`;
  }

  const sourceBadge = document.getElementById("cmd-source-pill");
  if (sourceBadge) {
    sourceBadge.innerText = state.simulation.running
      ? `SUMO LIVE (t=${state.simulation.step}s)`
      : (state.twin3d.ready ? "3D TWIN ACTIVE" : "STANDBY");
    sourceBadge.className = `cmd-pill ${state.simulation.running ? "cmd-pill-blue" : "cmd-pill-green"}`;
  }

  const phaseBadge = document.getElementById("cmd-phase-pill");
  if (phaseBadge) {
    if (state.simulation.running) {
      phaseBadge.innerText = `${state.simulation.phaseName} (${state.simulation.phaseDuration}s)`;
    } else if (state.twin3d.ready) {
      const p = state.twin3d.phase;
      const lbl = state.twin3d.inAllRed
        ? "ALL-RED CLEARANCE"
        : `${(p === 0 || p === 1) ? "NS" : "EW"} ${(p === 1 || p === 3) ? "YELLOW" : "GREEN"} (${Math.floor(state.twin3d.phaseTimer)}s)`;
      phaseBadge.innerText = lbl;
    } else {
      phaseBadge.innerText = "SIGNAL: STANDBY";
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Real-Time Charts Setup (Chart.js)
// ---------------------------------------------------------------------------
function initCharts() {
  const ctxQueue = document.getElementById("chart-queue");
  const ctxWait = document.getElementById("chart-wait");

  if (ctxQueue && typeof Chart !== "undefined") {
    queueChart = new Chart(ctxQueue, {
      type: "line",
      data: {
        labels: [],
        datasets: [{
          label: "Queue Length (veh)",
          data: [],
          borderColor: "#ef4444",
          backgroundColor: "rgba(239, 68, 68, 0.1)",
          borderWidth: 2,
          fill: true,
          tension: 0.3
        }]
      },
      options: {
        responsive: true,
        animation: false,
        scales: {
          x: { grid: { color: "#334155" }, ticks: { color: "#94a3b8" } },
          y: { grid: { color: "#334155" }, ticks: { color: "#94a3b8" }, beginAtZero: true }
        }
      }
    });
  }

  if (ctxWait && typeof Chart !== "undefined") {
    waitChart = new Chart(ctxWait, {
      type: "line",
      data: {
        labels: [],
        datasets: [{
          label: "Total Waiting Time (s)",
          data: [],
          borderColor: "#f59e0b",
          backgroundColor: "rgba(245, 158, 11, 0.1)",
          borderWidth: 2,
          fill: true,
          tension: 0.3
        }]
      },
      options: {
        responsive: true,
        animation: false,
        scales: {
          x: { grid: { color: "#334155" }, ticks: { color: "#94a3b8" } },
          y: { grid: { color: "#334155" }, ticks: { color: "#94a3b8" }, beginAtZero: true }
        }
      }
    });
  }
}

// ---------------------------------------------------------------------------
// 4. WebSocket Telemetry (Backend SUMO -> Unified Store)
// ---------------------------------------------------------------------------
function initWebSocket() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${protocol}//${window.location.host}/ws/traffic`;

  try {
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      document.getElementById("system-status-dot").style.backgroundColor = "#10b981";
      document.getElementById("system-status-text").innerText = "Command Center Live";
      if (window.GreenWaveStore) {
        window.GreenWaveStore.setState("server", { wsConnected: true }, "ws");
      }
    };

    ws.onmessage = (event) => {
      const data = JSON.parse(event.data);
      updateDashboardTelemetry(data);
    };

    ws.onclose = () => {
      document.getElementById("system-status-dot").style.backgroundColor = "#ef4444";
      document.getElementById("system-status-text").innerText = "Reconnecting...";
      if (window.GreenWaveStore) {
        window.GreenWaveStore.setState("server", { wsConnected: false }, "ws");
      }
      setTimeout(initWebSocket, 2000);
    };
  } catch (err) {
    console.error("WebSocket error:", err);
  }
}

function updateDashboardTelemetry(data) {
  const store = window.GreenWaveStore;
  if (store) {
    store.setState("simulation", {
      running: Boolean(data.simulation_running),
      controller: data.active_controller || "vac_vbot",
      step: data.step || 0,
      currentPhase: data.current_phase || 0,
      phaseName: data.phase_name || "Standby",
      phaseDuration: data.phase_duration || 0,
      totalQueue: data.total_queue || 0,
      totalWaitingTime: data.total_waiting_time || 0,
      avgSpeed: data.average_speed_mps || 0,
      throughput: data.throughput || 0,
      fuelMl: data.fuel_ml || 0,
      co2G: data.co2_g || 0,
      dzpActive: Boolean(data.dilemma_protection_active),
      approaches: data.approaches || null
    }, "ws");
    store.emit("simulation:telemetry", data);
  }

  // If SUMO isn't running and 3D Twin is alive, let 3D Twin drive live UI telemetry instead of zeroed standby
  if (!data.simulation_running && store && store.getState().twin3d.ready) {
    return;
  }

  // Update KPIs
  document.getElementById("kpi-active-controller").innerText = (data.active_controller || "vac_vbot").toUpperCase();
  document.getElementById("kpi-throughput").innerText = data.throughput;
  document.getElementById("kpi-queue").innerText = data.total_queue;
  document.getElementById("kpi-wait").innerText = `${(data.total_waiting_time || 0).toFixed(1)}s`;

  const fuelEl = document.getElementById("kpi-fuel");
  if (fuelEl) fuelEl.innerText = `${(data.fuel_ml || 0).toFixed(1)} ml`;
  const co2El = document.getElementById("kpi-co2");
  if (co2El) co2El.innerText = `${(data.co2_g || 0).toFixed(1)} g`;

  updateSignalSchematicDOM(data.current_phase, data.phase_duration);

  if (data.approaches) {
    const apps = ["North", "South", "East", "West"];
    const prefix = ["n", "s", "e", "w"];
    apps.forEach((app, i) => {
      const info = data.approaches[app];
      if (!info) return;
      const p = prefix[i];

      const cntEl = document.getElementById(`app-${p}-cnt`);
      if (cntEl) cntEl.innerText = info.active_vehicles;
      const qEl = document.getElementById(`app-${p}-q`);
      if (qEl) qEl.innerText = info.queue_length;
      const wEl = document.getElementById(`app-${p}-w`);
      if (wEl) wEl.innerText = `${info.waiting_time_s.toFixed(1)}s`;
      const dEl = document.getElementById(`app-${p}-d`);
      if (dEl) {
        dEl.innerText = info.density_level;
        dEl.style.color = info.density_level === "HIGH" ? "#ef4444" : info.density_level === "MEDIUM" ? "#f59e0b" : "#10b981";
      }

      const s1El = document.getElementById(`s-${p}-s1`);
      if (s1El) s1El.innerText = `${info.queue_length} veh`;

      const radarApproaching = Math.max(0, info.active_vehicles - info.queue_length);
      const s3El = document.getElementById(`s-${p}-s3`);
      if (s3El) s3El.innerText = `${radarApproaching} veh`;

      const estSpeed = radarApproaching > 0 ? Math.max(info.mean_speed_mps || 0, 8.5) : 0.0;
      const spdEl = document.getElementById(`s-${p}-spd`);
      if (spdEl) spdEl.innerText = `${estSpeed.toFixed(1)} m/s`;

      const etaEl = document.getElementById(`s-${p}-eta`);
      if (etaEl) etaEl.innerText = estSpeed > 1.0 ? `${(100.0 / estSpeed).toFixed(1)}s` : "--";

      const s2El = document.getElementById(`s-${p}-s2`);
      if (s2El) {
        const isDilemma = (radarApproaching > 0 && estSpeed >= 7.0);
        s2El.innerText = isDilemma ? "⚠️ DILEMMA RISK" : "CLEAR";
        s2El.style.color = isDilemma ? "#f59e0b" : "#10b981";
      }
    });
  }

  if (queueChart && data.step > 0) {
    queueChart.data.labels.push(`t=${data.step}`);
    queueChart.data.datasets[0].data.push(data.total_queue);
    if (queueChart.data.labels.length > MAX_CHART_POINTS) {
      queueChart.data.labels.shift();
      queueChart.data.datasets[0].data.shift();
    }
    queueChart.update();
  }

  if (waitChart && data.step > 0) {
    waitChart.data.labels.push(`t=${data.step}`);
    waitChart.data.datasets[0].data.push(data.total_waiting_time);
    if (waitChart.data.labels.length > MAX_CHART_POINTS) {
      waitChart.data.labels.shift();
      waitChart.data.datasets[0].data.shift();
    }
    waitChart.update();
  }
}

function renderUnifiedTelemetryFrom3D(twin) {
  document.getElementById("kpi-active-controller").innerText = `${twin.mode.toUpperCase()} (3D)`;
  document.getElementById("kpi-throughput").innerText = twin.passed;
  document.getElementById("kpi-queue").innerText = twin.queue;
  document.getElementById("kpi-wait").innerText = `${Number(twin.avgWait || 0).toFixed(1)}s`;

  updateSignalSchematicDOM(twin.phase, Math.floor(twin.phaseTimer || 0), twin.inAllRed);

  const map = [["N", "n"], ["S", "s"], ["E", "e"], ["W", "w"]];
  map.forEach(([armKey, p]) => {
    const arm = twin.arms[armKey];
    if (!arm) return;

    const totalArmVeh = arm.s1Count + arm.s2Count + arm.s3Count;
    const cntEl = document.getElementById(`app-${p}-cnt`);
    if (cntEl) cntEl.innerText = totalArmVeh;
    const qEl = document.getElementById(`app-${p}-q`);
    if (qEl) qEl.innerText = arm.queueCount;
    const wEl = document.getElementById(`app-${p}-w`);
    if (wEl) wEl.innerText = `${(arm.queueCount * 1.8).toFixed(1)}s`;

    const density = arm.queueCount >= 4 ? "HIGH" : arm.queueCount >= 2 ? "MEDIUM" : "LOW";
    const dEl = document.getElementById(`app-${p}-d`);
    if (dEl) {
      dEl.innerText = density;
      dEl.style.color = density === "HIGH" ? "#ef4444" : density === "MEDIUM" ? "#f59e0b" : "#10b981";
    }

    const s1El = document.getElementById(`s-${p}-s1`);
    if (s1El) s1El.innerText = `${arm.s1Count} veh`;
    const s2El = document.getElementById(`s-${p}-s2`);
    if (s2El) {
      s2El.innerText = arm.s2Risk ? "⚠️ DILEMMA RISK" : "CLEAR";
      s2El.style.color = arm.s2Risk ? "#f59e0b" : "#10b981";
    }
    const s3El = document.getElementById(`s-${p}-s3`);
    if (s3El) s3El.innerText = `${arm.s3Count} veh`;
    const spdEl = document.getElementById(`s-${p}-spd`);
    if (spdEl) spdEl.innerText = `${Number(arm.s3Speed || 0).toFixed(1)} m/s`;
    const etaEl = document.getElementById(`s-${p}-eta`);
    if (etaEl) etaEl.innerText = arm.s3Eta < 999 ? `${arm.s3Eta.toFixed(1)}s` : "--";
  });
}

function updateSignalSchematicDOM(currentPhase, phaseDuration, inAllRed = false) {
  const nBadge = document.getElementById("sig-north-badge");
  const sBadge = document.getElementById("sig-south-badge");
  const eBadge = document.getElementById("sig-east-badge");
  const wBadge = document.getElementById("sig-west-badge");
  if (!nBadge || !sBadge || !eBadge || !wBadge) return;

  if (inAllRed) {
    nBadge.className = "signal-badge sig-north sig-red";
    sBadge.className = "signal-badge sig-south sig-red";
    eBadge.className = "signal-badge sig-east sig-red";
    wBadge.className = "signal-badge sig-west sig-red";
    nBadge.innerText = "North: ALL-RED";
    sBadge.innerText = "South: ALL-RED";
    eBadge.innerText = "East: ALL-RED";
    wBadge.innerText = "West: ALL-RED";
    return;
  }

  const isNS = (currentPhase === 0 || currentPhase === 1);
  const isYellow = (currentPhase === 1 || currentPhase === 3);
  const cls = isYellow ? "sig-yellow" : "sig-green";
  const txt = isYellow ? "YELLOW" : "GREEN";

  if (isNS) {
    nBadge.className = `signal-badge sig-north ${cls}`;
    sBadge.className = `signal-badge sig-south ${cls}`;
    nBadge.innerText = `North: ${txt} (${phaseDuration}s)`;
    sBadge.innerText = `South: ${txt} (${phaseDuration}s)`;
    eBadge.className = "signal-badge sig-east sig-red";
    wBadge.className = "signal-badge sig-west sig-red";
    eBadge.innerText = "East: RED";
    wBadge.innerText = "West: RED";
  } else {
    eBadge.className = `signal-badge sig-east ${cls}`;
    wBadge.className = `signal-badge sig-west ${cls}`;
    eBadge.innerText = `East: ${txt} (${phaseDuration}s)`;
    wBadge.innerText = `West: ${txt} (${phaseDuration}s)`;
    nBadge.className = "signal-badge sig-north sig-red";
    sBadge.className = "signal-badge sig-south sig-red";
    nBadge.innerText = "North: RED";
    sBadge.innerText = "South: RED";
  }
}

// ---------------------------------------------------------------------------
// 5. 3D Digital Twin Unified Controls & HUD Renderer
// ---------------------------------------------------------------------------
function render3DTwinHUD(twin) {
  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.innerText = val;
  };

  setTxt("t3d-passed", twin.passed);
  setTxt("t3d-wait", `${Number(twin.avgWait || 0).toFixed(1)}s`);
  setTxt("t3d-holds", twin.dzpHolds);
  setTxt("t3d-collisions", twin.collisions);
  setTxt("t3d-lc", twin.laneChanges);
  setTxt("t3d-fps", twin.fps);
  setTxt("t3d-reason", twin.decisionReason || "--");

  const collEl = document.getElementById("t3d-collisions");
  if (collEl) collEl.style.color = twin.collisions === 0 ? "#10b981" : "#ef4444";

  const ctrlBtn = document.getElementById("t3d-btn-ctrl");
  if (ctrlBtn) {
    ctrlBtn.innerText = twin.mode === "vac_vbot" ? "🤖 3D Mode: VAC V-BOT" : "⏱️ 3D Mode: FIXED-TIME";
    ctrlBtn.classList.toggle("btn-primary", twin.mode === "vac_vbot");
  }

  const sensBtn = document.getElementById("t3d-btn-sensors");
  if (sensBtn) sensBtn.innerText = twin.sensorsVisible ? "📡 Sensors: ON" : "📡 Sensors: OFF";

  const obbBtn = document.getElementById("t3d-btn-obb");
  if (obbBtn) {
    obbBtn.innerText = twin.obbVisible ? "🛡️ Safety OBB: ON" : "🛡️ Safety OBB: OFF";
    obbBtn.classList.toggle("btn-primary", twin.obbVisible);
  }

  const todBtn = document.getElementById("t3d-btn-tod");
  if (todBtn) todBtn.innerText = twin.isNight ? "🌃 Night Mode" : "☀️ Daylight Mode";

  const linkBtn = document.getElementById("t3d-btn-link");
  if (linkBtn) {
    linkBtn.innerText = twin.linkBackendSignals ? "🔗 SUMO Sync: ON" : "🔗 SUMO Sync: OFF";
    linkBtn.classList.toggle("btn-primary", twin.linkBackendSignals);
  }

  const nsBar = document.getElementById("t3d-urg-ns-bar");
  const ewBar = document.getElementById("t3d-urg-ew-bar");
  if (nsBar) nsBar.style.width = `${Math.min(100, ((twin.urgNS || 0) / 35) * 100)}%`;
  if (ewBar) ewBar.style.width = `${Math.min(100, ((twin.urgEW || 0) / 35) * 100)}%`;
  setTxt("t3d-urg-ns-val", Number(twin.urgNS || 0).toFixed(1));
  setTxt("t3d-urg-ew-val", Number(twin.urgEW || 0).toFixed(1));
}

function toggle3DController() {
  const cur = window.GreenWaveStore.getState().twin3d.mode;
  const next = cur === "vac_vbot" ? "fixed_time" : "vac_vbot";
  window.TwinBridge.sendCommand("setController", next);
}

function set3DFlowMode(mode) {
  window.TwinBridge.sendCommand("setFlowMode", mode);
}

function trigger3DSurge() {
  window.TwinBridge.sendCommand("spawnSurge");
}

function trigger3DAmbulance() {
  window.TwinBridge.sendCommand("dispatchAmbulance");
}

function toggle3DSensors() {
  window.TwinBridge.sendCommand("toggleSensors");
}

function toggle3DOBB() {
  window.TwinBridge.sendCommand("toggleOBB");
}

function toggle3DDayNight() {
  window.TwinBridge.sendCommand("toggleDayNight");
}

function reset3DTwin() {
  window.TwinBridge.sendCommand("reset");
}

function set3DCamera(preset) {
  window.TwinBridge.sendCommand("setCamera", preset);
}

function toggle3DBackendLink() {
  const cur = window.GreenWaveStore.getState().twin3d.linkBackendSignals;
  window.TwinBridge.sendCommand("setBackendLink", !cur);
}

// ---------------------------------------------------------------------------
// 6. Backend Simulation, Server Hub, Vision & Data Endpoints
// ---------------------------------------------------------------------------
async function startSimulation() {
  const ctrl = (document.getElementById("sim-ctrl-select") || {}).value || "vac_vbot";
  const scen = (document.getElementById("sim-scen-select") || {}).value || "medium";
  const seed = parseInt((document.getElementById("sim-seed-input") || {}).value, 10) || 42;
  const duration = parseInt((document.getElementById("sim-duration-input") || {}).value, 10) || 1800;

  // Synchronize 3D Twin controller & flow scenario automatically
  if (window.TwinBridge) {
    window.TwinBridge.sendCommand("setController", ctrl === "fixed_time" ? "fixed_time" : "vac_vbot");
    if (scen === "unbalanced" || scen === "peak") {
      window.TwinBridge.sendCommand("setFlowMode", scen);
    } else {
      window.TwinBridge.sendCommand("setFlowMode", "balanced");
    }
  }

  const res = await window.GreenWaveStore.apiRequest("POST", "/api/v1/simulation/start", {
    controller: ctrl,
    scenario: scen,
    seed: seed,
    duration: duration,
    step_delay_sec: 0.05
  });
  refreshServerOverview();
  return res.data;
}

async function stopSimulation() {
  await window.GreenWaveStore.apiRequest("POST", "/api/v1/simulation/stop");
  refreshServerOverview();
}

async function resetSimulation() {
  await window.GreenWaveStore.apiRequest("POST", "/api/v1/simulation/reset");
  if (queueChart) {
    queueChart.data.labels = [];
    queueChart.data.datasets[0].data = [];
    queueChart.update();
  }
  if (waitChart) {
    waitChart.data.labels = [];
    waitChart.data.datasets[0].data = [];
    waitChart.update();
  }
  refreshServerOverview();
}

async function startVision() {
  await window.GreenWaveStore.apiRequest("POST", "/api/v1/vision/start", { source: "sample" });
  const img = document.getElementById("vision-stream-img");
  if (img) {
    img.src = `/api/v1/vision/stream?t=${Date.now()}`;
    img.style.display = "block";
  }
  refreshServerOverview();
}

async function stopVision() {
  await window.GreenWaveStore.apiRequest("POST", "/api/v1/vision/stop");
  const img = document.getElementById("vision-stream-img");
  if (img) {
    img.src = "";
    img.style.display = "none";
  }
  refreshServerOverview();
}

async function refreshServerOverview() {
  try {
    const [sysRes, visRes] = await Promise.all([
      window.GreenWaveStore.apiRequest("GET", "/api/v1/system/overview"),
      window.GreenWaveStore.apiRequest("GET", "/api/v1/vision/status")
    ]);
    if (!sysRes.ok) return;

    const sys = sysRes.data;
    const vis = visRes.ok ? visRes.data : {};

    window.GreenWaveStore.setState("server", {
      healthy: sys.status === "healthy",
      version: sys.version,
      sumoAvailable: sys.components.sumo_available,
      yoloWeightsPresent: sys.components.yolo_weights_present,
      qTableLoaded: sys.components.q_table_loaded,
      sqliteReady: sys.components.sqlite_db_ready,
      visionRunning: sys.components.vision_running,
      visionFps: vis.fps || 0,
      visionActiveVehicles: vis.active_vehicles || 0,
      host: sys.server.host,
      port: sys.server.port,
      lastChecked: new Date().toLocaleTimeString()
    }, "poll");

    const setEl = (id, text, color) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerText = text;
      if (color) el.style.color = color;
    };

    setEl("srv-health-val", sys.status.toUpperCase(), "#10b981");
    setEl("srv-sumo-val", sys.components.sumo_available ? "READY" : "OFFLINE", sys.components.sumo_available ? "#10b981" : "#ef4444");
    setEl("srv-yolo-val", sys.components.yolo_weights_present ? "LOADED" : "MISSING", sys.components.yolo_weights_present ? "#10b981" : "#f59e0b");
    setEl("srv-db-val", sys.components.sqlite_db_ready ? "CONNECTED" : "INIT", "#10b981");
    setEl("srv-sim-state", sys.components.simulation_running ? `RUNNING (${sys.simulation.step}/${sys.simulation.duration})` : "STANDBY", sys.components.simulation_running ? "#3b82f6" : "#94a3b8");
    setEl("srv-vision-state", sys.components.vision_running ? `ACTIVE (${vis.fps || 0} FPS)` : "IDLE", sys.components.vision_running ? "#10b981" : "#94a3b8");
    setEl("srv-last-check", `v${sys.version} · ${sys.server.host}:${sys.server.port} · Checked ${new Date().toLocaleTimeString()}`);
  } catch (err) {
    console.warn("Server overview check failed:", err);
  }
}

async function inspectApiEndpoint(url) {
  const outEl = document.getElementById("srv-api-inspector");
  if (outEl) outEl.textContent = `Fetching ${url}...`;
  try {
    const res = await window.GreenWaveStore.apiRequest("GET", url);
    if (outEl) {
      outEl.textContent = `// GET ${url} -> HTTP ${res.status} (${res.latencyMs}ms)\n` + JSON.stringify(res.data, null, 2);
    }
  } catch (err) {
    if (outEl) outEl.textContent = `Error calling ${url}: ${err}`;
  }
}

function renderApiLogTable(logs) {
  const tbody = document.getElementById("srv-api-log-tbody");
  if (!tbody) return;
  if (!logs || logs.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;">No API calls recorded yet.</td></tr>';
    return;
  }
  tbody.innerHTML = logs.slice(0, 12).map((l) => `
    <tr>
      <td>${l.time}</td>
      <td><strong>${l.method}</strong></td>
      <td><code>${l.url}</code></td>
      <td style="color:${l.ok ? "#10b981" : "#ef4444"}; font-weight:700;">${l.status}</td>
      <td>${l.latencyMs} ms</td>
    </tr>
  `).join("");
}

async function loadRLStatus() {
  const res = await window.GreenWaveStore.apiRequest("GET", "/api/v1/rl/status");
  const data = res.data;
  if (!data) return;

  window.GreenWaveStore.setState("rl", data, "api");

  document.getElementById("rl-alpha").innerText = data.alpha.toFixed(2);
  document.getElementById("rl-gamma").innerText = data.gamma.toFixed(2);
  document.getElementById("rl-epsilon").innerText = data.epsilon.toFixed(2);
  document.getElementById("rl-states-cnt").innerText = data.total_states_discovered;

  const tbody = document.getElementById("qtable-sample-tbody");
  if (data.sample_state_actions && Object.keys(data.sample_state_actions).length > 0) {
    tbody.innerHTML = "";
    Object.entries(data.sample_state_actions).forEach(([state, qVals]) => {
      const best = qVals[0] >= qVals[1] ? "KEEP_PHASE" : "SWITCH_PHASE";
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><code>${state}</code></td>
        <td>${qVals[0].toFixed(2)}</td>
        <td>${qVals[1].toFixed(2)}</td>
        <td style="color:${best === "KEEP_PHASE" ? "#10b981" : "#f59e0b"}; font-weight:700;">${best}</td>
      `;
      tbody.appendChild(tr);
    });
  }
}

async function loadBenchmarkSummary() {
  const res = await window.GreenWaveStore.apiRequest("GET", "/api/v1/experiments/benchmark/summary");
  const data = res.data;
  const tbody = document.getElementById("benchmark-full-tbody");

  if (Array.isArray(data) && data.length > 0) {
    window.GreenWaveStore.setState("benchmarks", data, "api");
    tbody.innerHTML = "";
    data.forEach((row) => {
      const tr = document.createElement("tr");
      const isPositiveWait = row.waiting_time_reduction_pct > 0;
      const isPositiveQueue = row.queue_reduction_pct > 0;

      tr.innerHTML = `
        <td style="font-weight:600; text-transform:capitalize;">${row.scenario}</td>
        <td>${row.controller_label}</td>
        <td>${row.avg_waiting_time_s}s &plusmn; ${row.waiting_time_std}</td>
        <td style="color:${isPositiveWait ? "#10b981" : "#ef4444"}; font-weight:700;">
          ${row.waiting_time_reduction_pct > 0 ? "-" : ""}${Math.abs(row.waiting_time_reduction_pct)}%
        </td>
        <td>${row.avg_queue_length_veh} &plusmn; ${row.queue_length_std}</td>
        <td style="color:${isPositiveQueue ? "#10b981" : "#ef4444"}; font-weight:700;">
          ${row.queue_reduction_pct > 0 ? "-" : ""}${Math.abs(row.queue_reduction_pct)}%
        </td>
        <td>${row.throughput_veh}</td>
      `;
      tbody.appendChild(tr);
    });
  }
}

async function loadExperiments() {
  const res = await window.GreenWaveStore.apiRequest("GET", "/api/v1/experiments");
  const data = res.data;
  const tbody = document.getElementById("experiments-db-tbody");

  if (Array.isArray(data) && data.length > 0) {
    window.GreenWaveStore.setState("experiments", data, "api");
    tbody.innerHTML = "";
    data.slice(0, 30).forEach((exp) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>#${exp.id}</td>
        <td>${exp.timestamp.substring(0, 19).replace("T", " ")}</td>
        <td><strong>${exp.controller}</strong></td>
        <td>${exp.scenario}</td>
        <td>${exp.seed}</td>
        <td>${exp.avg_waiting_time}s</td>
        <td>${exp.avg_queue_length}</td>
        <td>${exp.throughput}</td>
        <td>${exp.avg_travel_time}s</td>
      `;
      tbody.appendChild(tr);
    });
  }
}
