/**
 * GREENWAVE Centralized State Management & Event Bus
 * Single source of truth synchronizing Server Operations, SUMO Telemetry,
 * 3D Digital Twin, RL Hub, and Benchmarks inside the Unified Dashboard.
 */
(function (global) {
  "use strict";

  const initialState = {
    activeTab: "overview",
    server: {
      healthy: false,
      version: "1.0.0",
      sumoAvailable: true,
      yoloWeightsPresent: false,
      qTableLoaded: false,
      sqliteReady: false,
      wsConnected: false,
      visionRunning: false,
      visionFps: 0,
      visionActiveVehicles: 0,
      host: "0.0.0.0",
      port: 8000,
      lastChecked: "--",
      apiLogs: []
    },
    simulation: {
      running: false,
      controller: "vac_vbot",
      scenario: "medium",
      seed: 42,
      duration: 1800,
      step: 0,
      currentPhase: 0,
      phaseName: "Standby",
      phaseDuration: 0,
      totalQueue: 0,
      totalWaitingTime: 0.0,
      avgSpeed: 0.0,
      throughput: 0,
      fuelMl: 0.0,
      co2G: 0.0,
      dzpActive: false,
      approaches: null
    },
    twin3d: {
      ready: false,
      mode: "vac_vbot",
      flowMode: "balanced",
      phase: 0,
      phaseTimer: 0,
      inAllRed: false,
      dzpActive: false,
      emergencyActive: false,
      decisionReason: "VAC V-BOT · Sensing S1/S2/S3",
      urgNS: 0,
      urgEW: 0,
      passed: 0,
      avgWait: 0,
      queue: 0,
      dzpHolds: 0,
      collisions: 0,
      laneChanges: 0,
      fps: 60,
      sensorsVisible: true,
      obbVisible: false,
      isNight: true,
      linkBackendSignals: false,
      arms: null
    },
    rl: null,
    benchmarks: [],
    experiments: []
  };

  class Store {
    constructor(init) {
      this.state = JSON.parse(JSON.stringify(init));
      this._subscribers = new Set();
      this._events = new Map();
    }

    getState() {
      return this.state;
    }

    setState(section, patch, source = "system") {
      if (typeof section === "string" && this.state[section] && typeof this.state[section] === "object" && !Array.isArray(this.state[section])) {
        this.state[section] = Object.assign({}, this.state[section], patch);
      } else if (typeof section === "string") {
        this.state[section] = patch;
      }
      this._notify(section, source);
    }

    subscribe(fn) {
      this._subscribers.add(fn);
      return () => this._subscribers.delete(fn);
    }

    on(eventName, handler) {
      if (!this._events.has(eventName)) this._events.set(eventName, new Set());
      this._events.get(eventName).add(handler);
      return () => this._events.get(eventName).delete(handler);
    }

    emit(eventName, payload) {
      const set = this._events.get(eventName);
      if (set) {
        set.forEach((cb) => {
          try { cb(payload, this.state); } catch (e) { console.error(e); }
        });
      }
    }

    _notify(section, source) {
      this._subscribers.forEach((fn) => {
        try { fn(this.state, section, source); } catch (e) { console.error(e); }
      });
    }

    logApiCall(entry) {
      const logs = [entry, ...this.state.server.apiLogs].slice(0, 25);
      this.setState("server", { apiLogs: logs }, "api");
      this.emit("api:log", logs);
    }

    async apiRequest(method, url, body = null) {
      const started = performance.now();
      const opts = { method, headers: {} };
      if (body !== null) {
        opts.headers["Content-Type"] = "application/json";
        opts.body = JSON.stringify(body);
      }

      try {
        const res = await fetch(url, opts);
        const latencyMs = Math.round(performance.now() - started);
        const contentType = res.headers.get("content-type") || "";
        const data = contentType.includes("application/json") ? await res.json() : await res.text();

        this.logApiCall({
          time: new Date().toLocaleTimeString(),
          method,
          url,
          status: res.status,
          latencyMs,
          ok: res.ok
        });

        return { ok: res.ok, status: res.status, latencyMs, data };
      } catch (err) {
        const latencyMs = Math.round(performance.now() - started);
        this.logApiCall({
          time: new Date().toLocaleTimeString(),
          method,
          url,
          status: "ERR",
          latencyMs,
          ok: false
        });
        throw err;
      }
    }
  }

  global.GreenWaveStore = new Store(initialState);
})(window);
