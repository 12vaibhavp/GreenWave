/**
 * GREENWAVE 3D Digital Twin Bridge
 * Connects the embedded Three.js 3D Simulation (/3d?embedded=1) to GreenWaveStore
 * for unified controls, sensor telemetry, and optional live SUMO phase synchronization.
 */
(function (global) {
  "use strict";

  const TwinBridge = {
    getIframe() {
      return document.getElementById("twin-3d-iframe");
    },

    sendCommand(action, payload = null) {
      const frame = this.getIframe();
      if (!frame || !frame.contentWindow) return;
      frame.contentWindow.postMessage({ type: "GW_3D_CMD", action, payload }, "*");
    },

    init() {
      window.addEventListener("message", (event) => {
        const msg = event.data;
        if (!msg || msg.type !== "GW_3D_STATE" || !msg.payload) return;

        const store = global.GreenWaveStore;
        if (!store) return;

        store.setState("twin3d", Object.assign({ ready: true }, msg.payload), "twin3d");
        store.emit("twin3d:state", msg.payload);
      });

      if (global.GreenWaveStore) {
        global.GreenWaveStore.on("simulation:telemetry", (telemetry, state) => {
          if (state.twin3d.linkBackendSignals && telemetry.simulation_running) {
            this.sendCommand("syncBackendState", telemetry);
          }
        });
      }
    }
  };

  global.TwinBridge = TwinBridge;
})(window);
