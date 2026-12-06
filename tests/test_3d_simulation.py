"""
Automated Physics, Collision Avoidance, and Rendering Integrity Tests
for GREENWAVE 3D Digital Twin (3d_simulation.html).
"""
import re
import subprocess
import tempfile
from pathlib import Path
import pytest

ROOT_DIR = Path(__file__).resolve().parent.parent
SIM_3D_HTML = ROOT_DIR / "3d_simulation.html"
DOCS_3D_HTML = ROOT_DIR / "docs" / "3d.html"
JSC_BIN = Path("/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc")


def test_3d_files_synced_and_served():
    """Verify 3d_simulation.html and docs/3d.html are identical and served on /3d."""
    assert SIM_3D_HTML.exists()
    assert DOCS_3D_HTML.exists()
    assert SIM_3D_HTML.read_text() == DOCS_3D_HTML.read_text()

    from fastapi.testclient import TestClient
    from backend.app.main import app

    client = TestClient(app)
    resp = client.get("/3d")
    assert resp.status_code == 200
    assert "OBBCollisionSystem" in resp.text
    assert "TrafficSimulationCore" in resp.text


@pytest.mark.skipif(not JSC_BIN.exists(), reason="macOS JavaScriptCore binary not present")
def test_3d_physics_obb_pid_idm_zero_collisions():
    """
    Extract the production simulation physics engine from 3d_simulation.html
    and run multi-scenario collision, deadlock, IDM, PID, and lane-change verification.
    """
    html = SIM_3D_HTML.read_text()
    match = re.search(r'<script id="sim-physics-core">(.*?)</script>', html, re.S)
    assert match is not None, "Missing sim-physics-core script block"
    core_js = match.group(1)

    harness = core_js + r"""
    (function runVerification() {
      const {
        SIM_CONSTANTS,
        PIDController,
        OBBCollisionSystem,
        TrafficSimulationCore
      } = globalThis.GreenWavePhysics;

      function assert(cond, msg) {
        if (!cond) throw new Error("ASSERTION FAILED: " + msg);
      }

      // 1. OBB / SAT unit check
      const boxA = OBBCollisionSystem.buildOBB(0, 0, 0, 2.0, 4.4);
      const boxB = OBBCollisionSystem.buildOBB(1.5, 1.0, Math.PI / 4, 2.0, 4.4);
      const boxC = OBBCollisionSystem.buildOBB(0, 6.0, 0, 2.0, 4.4);
      assert(OBBCollisionSystem.checkOBBOverlap(boxA, boxB) === true, "Rotated overlapping OBBs must collide");
      assert(OBBCollisionSystem.checkOBBOverlap(boxA, boxC) === false, "Separated OBBs must not collide");

      // 2. PID anti-windup convergence check
      const pid = new PIDController();
      let v = 0.0;
      for (let i = 0; i < 360; i++) {
        const a = pid.update(12.0, v, 1 / 60);
        v = Math.max(0.0, v + Math.max(-4.5, Math.min(3.5, a)) * (1 / 60));
      }
      assert(Math.abs(v - 12.0) < 0.1, "PID failed to converge smoothly, got " + v);

      // 3. Multi-scenario stress validation
      const scenarios = [
        { name: "Medium VAC V-BOT (60Hz)", vac: true, dt: 1 / 60, sec: 180, spawnRate: 1.65, surge: false, amb: false },
        { name: "Peak Surge + Lane Changes (60Hz)", vac: true, dt: 1 / 60, sec: 180, spawnRate: 0.55, surge: true, amb: false },
        { name: "Emergency Ambulance Preemption", vac: true, dt: 1 / 60, sec: 120, spawnRate: 1.1, surge: true, amb: true },
        { name: "Fixed-Time Coarser 30Hz Check", vac: false, dt: 1 / 30, sec: 180, spawnRate: 0.9, surge: true, amb: false }
      ];

      for (const sc of scenarios) {
        const sim = new TrafficSimulationCore();
        sim.isVacMode = sc.vac;
        const steps = Math.round(sc.sec / sc.dt);
        if (sc.surge) {
          for (let k = 0; k < 14; k++) sim.spawnVehicle();
        }

        let ambTriggered = false;
        for (let s = 0; s < steps; s++) {
          if (sc.amb && (s === 200 || s === 1800 || s === 3600)) {
            sim.spawnVehicle(["N", "E", "S"][s % 3], "ambulance", 0);
          }
          const frameCollisions = sim.step(sc.dt, sc.spawnRate);
          assert(frameCollisions === 0, sc.name + " collision at step " + s);
          if (sim.emergencyActiveNow) ambTriggered = true;

          for (const veh of sim.vehicles) {
            assert(
              Number.isFinite(veh.x) && Number.isFinite(veh.z) && Number.isFinite(veh.speed),
              "Non-finite vehicle state detected"
            );
          }
        }

        assert(sim.collisionsDetected === 0, sc.name + " collisionsDetected != 0");
        assert(sim.totalPassed > 15, sc.name + " deadlock suspected");
        if (sc.amb) assert(ambTriggered, "Emergency corridor was not activated");

        print(
          "PASS | " + sc.name +
          " | Passed=" + sim.totalPassed +
          " | Collisions=" + sim.collisionsDetected +
          " | LaneChanges=" + sim.laneChangesCount +
          " | DZP_Holds=" + sim.totalDzpHolds
        );
      }
    })();
    """

    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as tf:
        tf.write(harness)
        tmp_path = tf.name

    try:
        proc = subprocess.run([str(JSC_BIN), tmp_path], capture_output=True, text=True)
        print(proc.stdout)
        assert proc.returncode == 0, f"jsc verification failed:\n{proc.stdout}\n{proc.stderr}"
    finally:
        Path(tmp_path).unlink(missing_ok=True)
