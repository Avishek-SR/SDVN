import { useEffect, useRef, useState } from "react";

const HMM_BEAM_COLORS = {
  EXCELLENT: "#22c55e",
  GOOD: "#3b82f6",
  DEGRADING: "#f59e0b",
  CRITICAL: "#ef4444",
};

const ROAD_ACCENT = {
  gridlock: "#ef4444",
  heavy: "#ef4444",
  moderate: "#f59e0b",
  light: "#38bdf8",
  free: "#334155",
};

const TLS_COLORS = {
  green: "#22c55e",
  yellow: "#f59e0b",
  red: "#ef4444",
};

function draw3DBuilding(ctx, cam, building, isLight, W, H, focal) {
  const shape = building.shape;
  if (!shape || shape.length < 3) return;
  const h = Math.max(3, building.height ?? 14);
  const roofFill = isLight ? "#f8fafc" : "#1e293b";
  const wallA = isLight ? "#e2e8f0" : "#0f172a";
  const wallB = isLight ? "#cbd5e1" : "#162236";
  const edgeStroke = isLight ? "rgba(100, 116, 139, 0.45)" : "rgba(71, 85, 105, 0.55)";

  const walls = [];
  for (let i = 0; i < shape.length; i++) {
    const [x1, y1] = shape[i];
    const [x2, y2] = shape[(i + 1) % shape.length];
    const midCam = toCamSpace(cam, (x1 + x2) * 0.5, (y1 + y2) * 0.5, h * 0.5);
    walls.push({
      z: midCam.z,
      fill: i % 2 === 0 ? wallA : wallB,
      pts: [
        [x1, y1, 0],
        [x2, y2, 0],
        [x2, y2, h],
        [x1, y1, h],
      ],
    });
  }
  walls.sort((a, b) => b.z - a.z);
  for (const w of walls) {
    fillWorldPoly(ctx, cam, w.pts, w.fill, edgeStroke, 0.7, W, H, focal);
  }
  const roofPts = shape.map(([x, y]) => [x, y, h]);
  fillWorldPoly(ctx, cam, roofPts, roofFill, edgeStroke, 0.9, W, H, focal);
}

function draw3DTrafficLight(ctx, cam, tl, isLight, W, H, focal) {
  const poleHex = isLight ? "#475569" : "#64748b";
  drawWorldLine(ctx, cam, [tl.x, tl.y, 0], [tl.x, tl.y, 5.6], poleHex, 2.4, null, W, H, focal);

  const headCam = toCamSpace(cam, tl.x, tl.y, 5.6);
  if (headCam.z <= 1.2 || headCam.z > 240) return;
  const scr = projectCamPoint(headCam, W, H, focal);
  const scale = Math.max(0.55, Math.min(1.5, 42 / headCam.z));
  const boxW = 10 * scale;
  const boxH = 20 * scale;

  ctx.save();
  ctx.fillStyle = isLight ? "#1e293b" : "#090f1d";
  ctx.strokeStyle = tl.sdn_optimized ? "#06b6d4" : isLight ? "#64748b" : "#334155";
  ctx.lineWidth = tl.sdn_optimized ? 1.8 : 1;
  ctx.beginPath();
  ctx.roundRect(scr.x - boxW / 2, scr.y - boxH / 2, boxW, boxH, 3 * scale);
  ctx.fill();
  ctx.stroke();

  const nsCol = TLS_COLORS[tl.ns_color] ?? "#64748b";
  const ewCol = TLS_COLORS[tl.ew_color] ?? "#64748b";
  const r = 2.6 * scale;

  ctx.beginPath();
  ctx.arc(scr.x, scr.y - 4.2 * scale, r, 0, Math.PI * 2);
  ctx.fillStyle = nsCol;
  ctx.shadowColor = nsCol;
  ctx.shadowBlur = 7 * scale;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(scr.x, scr.y + 4.2 * scale, r, 0, Math.PI * 2);
  ctx.fillStyle = ewCol;
  ctx.shadowColor = ewCol;
  ctx.fill();
  ctx.restore();
}

function shortestAngleDiff(a, b) {
  return ((b - a + 540) % 360) - 180;
}

function buildCameraBasis(camX, camY, camZ, targetX, targetY, targetZ) {
  let fx = targetX - camX;
  let fy = targetY - camY;
  let fz = targetZ - camZ;
  const fLen = Math.hypot(fx, fy, fz) || 1;
  fx /= fLen;
  fy /= fLen;
  fz /= fLen;

  // World up = (0, 0, 1); right = forward x up
  let rx = fy * 1 - fz * 0;
  let ry = fz * 0 - fx * 1;
  let rz = fx * 0 - fy * 0;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen;
  ry /= rLen;
  rz /= rLen;

  // Camera true up = right x forward
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  return { camX, camY, camZ, fx, fy, fz, rx, ry, rz, ux, uy, uz };
}

function toCamSpace(cam, wx, wy, wz) {
  const dx = wx - cam.camX;
  const dy = wy - cam.camY;
  const dz = wz - cam.camZ;
  return {
    x: dx * cam.rx + dy * cam.ry + dz * cam.rz,
    y: dx * cam.ux + dy * cam.uy + dz * cam.uz,
    z: dx * cam.fx + dy * cam.fy + dz * cam.fz,
  };
}

function projectCamPoint(p, width, height, focal) {
  const z = Math.max(p.z, 0.5);
  return {
    x: width * 0.5 + (p.x / z) * focal,
    y: height * 0.52 - (p.y / z) * focal,
    z: p.z,
  };
}

// Clip a 3D polygon in camera space against z >= nearZ (Sutherland-Hodgman single plane)
function clipPolyNear(pts, nearZ = 0.9) {
  if (!pts.length) return [];
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const cur = pts[i];
    const nxt = pts[(i + 1) % pts.length];
    const curIn = cur.z >= nearZ;
    const nxtIn = nxt.z >= nearZ;
    if (curIn) out.push(cur);
    if (curIn !== nxtIn) {
      const t = (nearZ - cur.z) / (nxt.z - cur.z || 1e-6);
      out.push({
        x: cur.x + t * (nxt.x - cur.x),
        y: cur.y + t * (nxt.y - cur.y),
        z: nearZ,
      });
    }
  }
  return out;
}

function clipLineNear(p0, p1, nearZ = 0.9) {
  const in0 = p0.z >= nearZ;
  const in1 = p1.z >= nearZ;
  if (!in0 && !in1) return null;
  if (in0 && in1) return [p0, p1];
  const t = (nearZ - p0.z) / (p1.z - p0.z || 1e-6);
  const mid = {
    x: p0.x + t * (p1.x - p0.x),
    y: p0.y + t * (p1.y - p0.y),
    z: nearZ,
  };
  return in0 ? [p0, mid] : [mid, p1];
}

function fillWorldPoly(ctx, cam, worldPts, fillStyle, strokeStyle, lineWidth, W, H, focal) {
  const camPts = clipPolyNear(
    worldPts.map(([x, y, z]) => toCamSpace(cam, x, y, z))
  );
  if (camPts.length < 3) return;
  const scr = camPts.map((p) => projectCamPoint(p, W, H, focal));
  ctx.beginPath();
  ctx.moveTo(scr[0].x, scr[0].y);
  for (let i = 1; i < scr.length; i++) ctx.lineTo(scr[i].x, scr[i].y);
  ctx.closePath();
  if (fillStyle) {
    ctx.fillStyle = fillStyle;
    ctx.fill();
  }
  if (strokeStyle) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth ?? 1;
    ctx.stroke();
  }
}

function drawWorldLine(ctx, cam, pA, pB, color, width, dash, W, H, focal) {
  const clipped = clipLineNear(
    toCamSpace(cam, pA[0], pA[1], pA[2]),
    toCamSpace(cam, pB[0], pB[1], pB[2])
  );
  if (!clipped) return;
  const s0 = projectCamPoint(clipped[0], W, H, focal);
  const s1 = projectCamPoint(clipped[1], W, H, focal);
  ctx.save();
  ctx.beginPath();
  if (dash) ctx.setLineDash(dash);
  ctx.moveTo(s0.x, s0.y);
  ctx.lineTo(s1.x, s1.y);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.restore();
}

// Local vehicle space -> world space (SUMO angle: 0=+Y North, 90=+X East)
function localToWorld(vx, vy, angleDeg, lx, ly, lz) {
  const rad = (angleDeg * Math.PI) / 180;
  const sinA = Math.sin(rad);
  const cosA = Math.cos(rad);
  // lx = right (+), ly = forward (+)
  return [
    vx + lx * cosA + ly * sinA,
    vy - lx * sinA + ly * cosA,
    lz,
  ];
}

function draw3DVehicle(ctx, cam, v, isEgo, isSelected, isLight, W, H, focal) {
  const angle = v.angle ?? 0;
  const vType = v.vehicle_type ?? "car";
  const isBus = !isEgo && vType === "bus";
  const isSuv = vType === "suv";
  const L = isEgo ? 4.7 : isBus ? 8.8 : isSuv ? 4.9 : 4.4;
  const Wd = isEgo ? 1.98 : isBus ? 2.4 : isSuv ? 2.08 : 1.88;
  const hw = Wd * 0.5;
  const hl = L * 0.5;

  const isBraking = v.speed < 1.2 || (v.acceleration ?? 0) < -0.35;
  let bodyTop = isLight ? "#e2e8f0" : "#cbd5e1";
  let bodySide = isLight ? "#64748b" : "#64748b";
  let bodyFront = isLight ? "#94a3b8" : "#94a3b8";
  if (isEgo) {
    bodyTop = isLight ? "#ffffff" : "#f8fafc";
    bodySide = isLight ? "#94a3b8" : "#cbd5e1";
    bodyFront = isLight ? "#cbd5e1" : "#e2e8f0";
  } else if (isSelected) {
    bodyTop = "#60a5fa";
    bodySide = "#2563eb";
    bodyFront = "#3b82f6";
  } else if (isBus) {
    bodyTop = v.speed < 0.5 ? "#f87171" : "#38bdf8";
    bodySide = v.speed < 0.5 ? "#b91c1c" : "#0284c7";
    bodyFront = v.speed < 0.5 ? "#dc2626" : "#0ea5e9";
  } else if (v.speed < 0.5) {
    bodyTop = "#f87171";
    bodySide = "#b91c1c";
    bodyFront = "#dc2626";
  } else if (v.speed < 5) {
    bodyTop = "#fbbf24";
    bodySide = "#b45309";
    bodyFront = "#d97706";
  } else if (vType === "ev") {
    bodyTop = "#e0f2fe";
    bodySide = "#7dd3fc";
    bodyFront = "#bae6fd";
  }

  const pt = (lx, ly, lz) => localToWorld(v.x, v.y, angle, lx, ly, lz);

  // 1. Soft ground shadow
  fillWorldPoly(
    ctx,
    cam,
    [
      pt(-hw * 1.12, -hl * 1.06, 0.03),
      pt(hw * 1.12, -hl * 1.06, 0.03),
      pt(hw * 1.12, hl * 1.08, 0.03),
      pt(-hw * 1.12, hl * 1.08, 0.03),
    ],
    isEgo ? "rgba(6, 182, 212, 0.25)" : isLight ? "rgba(15, 23, 42, 0.24)" : "rgba(0, 0, 0, 0.48)",
    isEgo ? "rgba(6, 182, 212, 0.65)" : null,
    1.2,
    W,
    H,
    focal
  );

  // Determine which side faces camera to render clean 3D shading without overlaps
  const camRelLeft = toCamSpace(cam, ...pt(-hw, 0, 0.5));
  const camRelRight = toCamSpace(cam, ...pt(hw, 0, 0.5));
  const camRelFront = toCamSpace(cam, ...pt(0, hl, 0.5));
  const camRelBack = toCamSpace(cam, ...pt(0, -hl, 0.5));

  const hBot = isBus ? 0.34 : isSuv ? 0.28 : 0.22;
  const hBelt = isBus ? 1.75 : isSuv ? 1.0 : 0.84;
  const hRoof = isBus ? 2.88 : isSuv ? 1.72 : 1.44;

  // Lower body sides
  const faces = [
    {
      z: camRelBack.z,
      pts: [pt(-hw, -hl, hBot), pt(hw, -hl, hBot), pt(hw, -hl, hBelt), pt(-hw, -hl, hBelt)],
      fill: bodySide,
      isBack: true,
    },
    {
      z: camRelFront.z,
      pts: [pt(-hw, hl, hBot), pt(hw, hl, hBot), pt(hw, hl, hBelt), pt(-hw, hl, hBelt)],
      fill: bodyFront,
      isFront: true,
    },
    {
      z: camRelLeft.z,
      pts: [pt(-hw, -hl, hBot), pt(-hw, hl, hBot), pt(-hw, hl, hBelt), pt(-hw, -hl, hBelt)],
      fill: bodySide,
    },
    {
      z: camRelRight.z,
      pts: [pt(hw, -hl, hBot), pt(hw, hl, hBot), pt(hw, hl, hBelt), pt(hw, -hl, hBelt)],
      fill: bodySide,
    },
  ];
  faces.sort((a, b) => b.z - a.z);
  for (const f of faces) {
    fillWorldPoly(ctx, cam, f.pts, f.fill, "rgba(15, 23, 42, 0.45)", 0.8, W, H, focal);
  }

  // Hood + Trunk + Belt Deck
  fillWorldPoly(
    ctx,
    cam,
    [pt(-hw, -hl, hBelt), pt(hw, -hl, hBelt), pt(hw, hl, hBelt), pt(-hw, hl, hBelt)],
    bodyTop,
    "rgba(15, 23, 42, 0.35)",
    0.7,
    W,
    H,
    focal
  );

  // Upper glass cabin (tapered sedan, boxy SUV, or full-length transit bus)
  const cw = isBus ? hw * 0.92 : hw * 0.78;
  const cFrontBot = isBus ? hl * 0.9 : hl * 0.36;
  const cFrontTop = isBus ? hl * 0.84 : hl * 0.12;
  const cBackBot = isBus ? -hl * 0.94 : isSuv ? -hl * 0.86 : -hl * 0.72;
  const cBackTop = isBus ? -hl * 0.92 : isSuv ? -hl * 0.74 : -hl * 0.48;

  const cabinFaces = [
    {
      z: camRelBack.z,
      pts: [
        pt(-cw * 1.05, cBackBot, hBelt),
        pt(cw * 1.05, cBackBot, hBelt),
        pt(cw * 0.9, cBackTop, hRoof),
        pt(-cw * 0.9, cBackTop, hRoof),
      ],
      fill: "#0f172a",
    },
    {
      z: camRelFront.z,
      pts: [
        pt(-cw * 1.05, cFrontBot, hBelt),
        pt(cw * 1.05, cFrontBot, hBelt),
        pt(cw * 0.9, cFrontTop, hRoof),
        pt(-cw * 0.9, cFrontTop, hRoof),
      ],
      fill: "#1e293b",
    },
    {
      z: camRelLeft.z,
      pts: [
        pt(-cw * 1.05, cBackBot, hBelt),
        pt(-cw * 1.05, cFrontBot, hBelt),
        pt(-cw * 0.9, cFrontTop, hRoof),
        pt(-cw * 0.9, cBackTop, hRoof),
      ],
      fill: "#0f172a",
    },
    {
      z: camRelRight.z,
      pts: [
        pt(cw * 1.05, cBackBot, hBelt),
        pt(cw * 1.05, cFrontBot, hBelt),
        pt(cw * 0.9, cFrontTop, hRoof),
        pt(cw * 0.9, cBackTop, hRoof),
      ],
      fill: "#0f172a",
    },
  ];
  cabinFaces.sort((a, b) => b.z - a.z);
  for (const cf of cabinFaces) {
    fillWorldPoly(ctx, cam, cf.pts, cf.fill, "rgba(148, 163, 184, 0.3)", 0.7, W, H, focal);
  }

  // Panoramic glass roof
  fillWorldPoly(
    ctx,
    cam,
    [
      pt(-cw * 0.9, cBackTop, hRoof),
      pt(cw * 0.9, cBackTop, hRoof),
      pt(cw * 0.9, cFrontTop, hRoof),
      pt(-cw * 0.9, cFrontTop, hRoof),
    ],
    isEgo ? "#1e293b" : "#0b1322",
    "rgba(226, 232, 240, 0.35)",
    0.8,
    W,
    H,
    focal
  );

  // LED Headlights & Headlight beam glow on Ego
  fillWorldPoly(
    ctx,
    cam,
    [pt(-hw * 0.85, hl + 0.02, 0.45), pt(-hw * 0.42, hl + 0.02, 0.45), pt(-hw * 0.42, hl + 0.02, 0.63), pt(-hw * 0.85, hl + 0.02, 0.63)],
    "#fef9c3",
    null,
    0,
    W,
    H,
    focal
  );
  fillWorldPoly(
    ctx,
    cam,
    [pt(hw * 0.42, hl + 0.02, 0.45), pt(hw * 0.85, hl + 0.02, 0.45), pt(hw * 0.85, hl + 0.02, 0.63), pt(hw * 0.42, hl + 0.02, 0.63)],
    "#fef9c3",
    null,
    0,
    W,
    H,
    focal
  );

  // LED Taillight bar (brighter when braking/stopped)
  const tailColor = isBraking ? "#ff2e2e" : "#b91c1c";
  fillWorldPoly(
    ctx,
    cam,
    [pt(-hw * 0.88, -hl - 0.02, 0.52), pt(-hw * 0.35, -hl - 0.02, 0.52), pt(-hw * 0.35, -hl - 0.02, 0.68), pt(-hw * 0.88, -hl - 0.02, 0.68)],
    tailColor,
    null,
    0,
    W,
    H,
    focal
  );
  fillWorldPoly(
    ctx,
    cam,
    [pt(hw * 0.35, -hl - 0.02, 0.52), pt(hw * 0.88, -hl - 0.02, 0.52), pt(hw * 0.88, -hl - 0.02, 0.68), pt(hw * 0.35, -hl - 0.02, 0.68)],
    tailColor,
    null,
    0,
    W,
    H,
    focal
  );

  // Floating ID + speed pill above nearby vehicles
  const headCam = toCamSpace(cam, v.x, v.y, hRoof + 0.9);
  if (headCam.z > 2 && headCam.z < 120) {
    const scr = projectCamPoint(headCam, W, H, focal);
    const label = isEgo
      ? `EGO · ${v.vehicle_id}`
      : `${v.vehicle_id} · ${(v.speed * 3.6).toFixed(0)} km/h`;
    ctx.save();
    ctx.font = "600 10px 'JetBrains Mono', monospace";
    const tw = ctx.measureText(label).width;
    const px = scr.x - tw / 2 - 6;
    const py = scr.y - 16;
    ctx.fillStyle = isEgo
      ? "rgba(6, 182, 212, 0.92)"
      : isLight
      ? "rgba(255, 255, 255, 0.92)"
      : "rgba(8, 16, 30, 0.8)";
    ctx.strokeStyle = isEgo
      ? "#a5f3fc"
      : isLight
      ? "rgba(100, 116, 139, 0.45)"
      : "rgba(148, 163, 184, 0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(px, py, tw + 12, 16, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = isEgo ? "#042f2e" : isLight ? "#0f172a" : "#e2e8f0";
    ctx.fillText(label, px + 6, py + 11.5);
    ctx.restore();
  }

  return { id: v.vehicle_id, screenPt: projectCamPoint(toCamSpace(cam, v.x, v.y, 0.7), W, H, focal) };
}

export default function TeslaTwin3D({
  network,
  vehicles,
  roadMetrics,
  roadsideUnits,
  trafficLights = [],
  qosLinks,
  mobilityVehicles,
  sdnFlows,
  selected,
  onSelect,
  simulationTime,
  theme = "dark",
}) {
  const canvasRef = useRef(null);
  const [camPerspective, setCamPerspective] = useState("chase"); // 'chase' | 'iso'
  const [showLstmRibbon, setShowLstmRibbon] = useState(true);
  const [showBeams, setShowBeams] = useState(true);
  const [showRsuTowers, setShowRsuTowers] = useState(true);
  const [showBuildings, setShowBuildings] = useState(true);

  const orbitRef = useRef({ yawOffset: 0, pitchOffset: 0, zoom: 1.0 });
  const dragRef = useRef({ active: false, x: 0, y: 0 });

  // Latest snapshot refs for smooth 60fps interpolation loop
  const dataRef = useRef({
    network,
    vehicles,
    roadMetrics,
    roadsideUnits,
    trafficLights,
    qosLinks,
    mobilityVehicles,
    sdnFlows,
    selected,
  });
  const interpRef = useRef({
    prev: {},
    curr: {},
    lastUpdateMs: 0,
    interpWindowMs: 180,
    scenario: null,
    camX: 0,
    camY: 0,
    camYaw: 0,
    initialized: false,
  });
  const screenHitboxesRef = useRef([]);

  // Resolve Ego vehicle: user-selected if active, otherwise first moving/active vehicle
  const egoVehicle =
    (selected && vehicles.find((v) => v.vehicle_id === selected.vehicle_id)) ||
    vehicles.find((v) => v.speed > 1.0) ||
    vehicles[0] ||
    null;

  const egoId = egoVehicle?.vehicle_id ?? null;
  const egoFlow = (sdnFlows?.flows ?? []).find((f) => f.vehicle_id === egoId);

  useEffect(() => {
    dataRef.current = {
      network,
      vehicles,
      roadMetrics,
      roadsideUnits,
      trafficLights,
      qosLinks,
      mobilityVehicles,
      sdnFlows,
      selected,
    };

    const st = interpRef.current;
    const scenarioId = network?.scenario ?? null;
    if (st.scenario !== scenarioId) {
      st.prev = {};
      st.curr = {};
      st.lastUpdateMs = 0;
      st.interpWindowMs = 180;
      st.initialized = false;
      st.scenario = scenarioId;
    }

    const nowMs = performance.now();
    const prevWindow = st.interpWindowMs || 180;
    const prevAlpha = st.lastUpdateMs
      ? Math.min(1, Math.max(0, (nowMs - st.lastUpdateMs) / prevWindow))
      : 1;

    const prevDisplay = {};
    for (const [vid, target] of Object.entries(st.curr)) {
      const p = st.prev[vid] ?? target;
      prevDisplay[vid] = {
        ...target,
        x: p.x + (target.x - p.x) * prevAlpha,
        y: p.y + (target.y - p.y) * prevAlpha,
        speed: p.speed + (target.speed - p.speed) * prevAlpha,
        angle: (p.angle ?? 0) + shortestAngleDiff(p.angle ?? 0, target.angle ?? 0) * prevAlpha,
      };
    }

    const nextCurr = {};
    for (const v of vehicles) nextCurr[v.vehicle_id] = { ...v };
    st.prev = Object.keys(prevDisplay).length ? prevDisplay : nextCurr;
    st.curr = nextCurr;

    if (st.lastUpdateMs > 0) {
      const delta = nowMs - st.lastUpdateMs;
      if (delta >= 40 && delta <= 1200) {
        st.interpWindowMs = Math.max(90, Math.min(520, prevWindow * 0.65 + delta * 0.35));
      }
    }
    st.lastUpdateMs = nowMs;
  }, [network, vehicles, roadMetrics, roadsideUnits, trafficLights, qosLinks, mobilityVehicles, sdnFlows, selected]);

  useEffect(() => {
    let rafId = 0;
    const renderFrame = (now) => {
      const canvas = canvasRef.current;
      if (!canvas) {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const W = Math.max(320, Math.floor(rect.width));
      const H = Math.max(320, Math.floor(rect.height));
      if (canvas.width !== Math.floor(W * dpr) || canvas.height !== Math.floor(H * dpr)) {
        canvas.width = Math.floor(W * dpr);
        canvas.height = Math.floor(H * dpr);
      }

      const ctx = canvas.getContext("2d");
      ctx.save();
      ctx.scale(dpr, dpr);

      const {
        network: net,
        roadMetrics: rMetrics,
        roadsideUnits: rsus,
        trafficLights: tlsList,
        qosLinks: links,
        mobilityVehicles: mobList,
        sdnFlows: flowsObj,
        selected: sel,
      } = dataRef.current;

      const isLight = theme === "light";

      // Adaptive continuous frame interpolation matching live WebSocket / poll cadence
      const st = interpRef.current;
      const winMs = st.interpWindowMs || 180;
      const alpha = st.lastUpdateMs ? Math.min(1, Math.max(0, (now - st.lastUpdateMs) / winMs)) : 1;
      const smoothVehs = [];
      const vehById = {};

      for (const [vid, target] of Object.entries(st.curr)) {
        const prev = st.prev[vid] ?? target;
        const jumpDist = Math.hypot(target.x - prev.x, target.y - prev.y);
        const angle =
          jumpDist > 80
            ? target.angle ?? 0
            : (prev.angle ?? 0) + shortestAngleDiff(prev.angle ?? 0, target.angle ?? 0) * alpha;
        const interpV =
          jumpDist > 80
            ? { ...target }
            : {
                ...target,
                x: prev.x + (target.x - prev.x) * alpha,
                y: prev.y + (target.y - prev.y) * alpha,
                speed: prev.speed + (target.speed - prev.speed) * alpha,
                angle,
              };
        smoothVehs.push(interpV);
        vehById[vid] = interpV;
      }

      const activeEgo =
        (sel && vehById[sel.vehicle_id]) ||
        smoothVehs.find((v) => v.speed > 1.0) ||
        smoothVehs[0] ||
        null;

      // 1. Background Tesla-style sky + horizon gradient (Night Slate or Day White)
      const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
      if (isLight) {
        bgGrad.addColorStop(0, "#dbe7f6");
        bgGrad.addColorStop(0.36, "#eef4fb");
        bgGrad.addColorStop(0.54, "#f8fafc");
        bgGrad.addColorStop(1, "#e7eef7");
      } else {
        bgGrad.addColorStop(0, "#050914");
        bgGrad.addColorStop(0.36, "#0b1426");
        bgGrad.addColorStop(0.54, "#101b30");
        bgGrad.addColorStop(1, "#09101d");
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      if (!activeEgo) {
        ctx.fillStyle = "#64748b";
        ctx.font = "500 13px Inter, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("Start the simulation to launch the 3D Tesla-style Digital Twin view.", W / 2, H / 2);
        ctx.restore();
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      // Smooth spring camera tracking Ego vehicle
      if (!st.initialized) {
        st.camX = activeEgo.x;
        st.camY = activeEgo.y;
        st.camYaw = activeEgo.angle ?? 0;
        st.initialized = true;
      } else {
        st.camX += (activeEgo.x - st.camX) * 0.14;
        st.camY += (activeEgo.y - st.camY) * 0.14;
        st.camYaw += shortestAngleDiff(st.camYaw, activeEgo.angle ?? 0) * 0.08;
      }

      const orb = orbitRef.current;
      const yawDeg = st.camYaw + orb.yawOffset;
      const yawRad = (yawDeg * Math.PI) / 180;
      const dirX = Math.sin(yawRad);
      const dirY = Math.cos(yawRad);

      let cam;
      const focal = W * (camPerspective === "chase" ? 0.85 : 0.78);
      if (camPerspective === "chase") {
        const distBack = 18.0 * orb.zoom;
        const height = Math.max(2.5, 6.8 * orb.zoom + orb.pitchOffset * 0.12);
        const lookAhead = 28.0;
        cam = buildCameraBasis(
          st.camX - dirX * distBack,
          st.camY - dirY * distBack,
          height,
          st.camX + dirX * lookAhead,
          st.camY + dirY * lookAhead,
          1.1
        );
      } else {
        const distBack = 58.0 * orb.zoom;
        const height = Math.max(12.0, 44.0 * orb.zoom + orb.pitchOffset * 0.35);
        cam = buildCameraBasis(
          st.camX - dirX * distBack,
          st.camY - dirY * distBack,
          height,
          st.camX + dirX * 14.0,
          st.camY + dirY * 14.0,
          0.0
        );
      }

      // 2. Subtle ground radar grid around Ego car (gives immediate motion cues)
      const gridStep = 20;
      const gx0 = Math.floor((st.camX - 180) / gridStep) * gridStep;
      const gy0 = Math.floor((st.camY - 180) / gridStep) * gridStep;
      const radarGridColor = isLight ? "rgba(148, 163, 184, 0.28)" : "rgba(51, 65, 85, 0.18)";
      for (let gx = gx0; gx <= st.camX + 180; gx += gridStep) {
        drawWorldLine(
          ctx, cam, [gx, gy0, 0], [gx, st.camY + 180, 0],
          radarGridColor, 0.8, null, W, H, focal
        );
      }
      for (let gy = gy0; gy <= st.camY + 180; gy += gridStep) {
        drawWorldLine(
          ctx, cam, [gx0, gy, 0], [st.camX + 180, gy, 0],
          radarGridColor, 0.8, null, W, H, focal
        );
      }

      // 3. 3D SUMO Road Ribbons + Lane Dividers within view radius
      const roadCongestion = {};
      for (const rm of rMetrics ?? []) roadCongestion[rm.road_id] = rm.congestion_level;

      const viewRadSq = 380 * 380;
      const roadAsphalt = isLight ? "#aebbd0" : "#1c273d";
      const laneDividerCol = isLight ? "rgba(255, 255, 255, 0.85)" : "rgba(226, 232, 240, 0.55)";
      const centerLineCol = isLight ? "rgba(255, 255, 255, 0.45)" : "rgba(148, 163, 184, 0.25)";
      const freeCurb = isLight ? "#64748b" : "#3b4c6b";

      for (const edge of net?.edges ?? []) {
        const shape = edge.shape;
        if (!shape || shape.length < 2) continue;
        // Quick distance check on midpoint/endpoints
        const pMid = shape[Math.floor(shape.length / 2)];
        const dSq = (pMid[0] - st.camX) ** 2 + (pMid[1] - st.camY) ** 2;
        if (dSq > viewRadSq && (shape[0][0] - st.camX) ** 2 + (shape[0][1] - st.camY) ** 2 > viewRadSq) {
          continue;
        }

        const totalW = Math.max(3.6, edge.width ?? (edge.lanes ? edge.lanes * 3.2 : 3.6));
        const halfW = totalW * 0.5;
        const lanes = Math.max(1, edge.lanes ?? 1);
        const congLevel = roadCongestion[edge.id];
        const curbColor = ROAD_ACCENT[congLevel] ?? freeCurb;

        for (let i = 0; i < shape.length - 1; i++) {
          const [x1, y1] = shape[i];
          const [x2, y2] = shape[i + 1];
          const dx = x2 - x1;
          const dy = y2 - y1;
          const len = Math.hypot(dx, dy);
          if (len < 0.2) continue;
          const nx = -dy / len;
          const ny = dx / len;

          // Road asphalt surface
          fillWorldPoly(
            ctx,
            cam,
            [
              [x1 - nx * halfW, y1 - ny * halfW, 0.01],
              [x1 + nx * halfW, y1 + ny * halfW, 0.01],
              [x2 + nx * halfW, y2 + ny * halfW, 0.01],
              [x2 - nx * halfW, y2 - ny * halfW, 0.01],
            ],
            roadAsphalt,
            null,
            0,
            W,
            H,
            focal
          );

          // Crisp road edge lines (glowing amber/red if congested)
          drawWorldLine(
            ctx, cam,
            [x1 - nx * halfW, y1 - ny * halfW, 0.02],
            [x2 - nx * halfW, y2 - ny * halfW, 0.02],
            curbColor, 1.5, null, W, H, focal
          );
          drawWorldLine(
            ctx, cam,
            [x1 + nx * halfW, y1 + ny * halfW, 0.02],
            [x2 + nx * halfW, y2 + ny * halfW, 0.02],
            curbColor, 1.5, null, W, H, focal
          );

          // Dashed lane dividers if multi-lane, or subtle centerline
          if (lanes > 1) {
            for (let lIdx = 1; lIdx < lanes; lIdx++) {
              const offset = -halfW + (totalW * lIdx) / lanes;
              drawWorldLine(
                ctx, cam,
                [x1 + nx * offset, y1 + ny * offset, 0.02],
                [x2 + nx * offset, y2 + ny * offset, 0.02],
                laneDividerCol, 1.3, [8, 8], W, H, focal
              );
            }
          } else {
            drawWorldLine(
              ctx, cam,
              [x1, y1, 0.02],
              [x2, y2, 0.02],
              centerLineCol, 1.0, [6, 10], W, H, focal
            );
          }
        }
      }

      // 3b. Urban Parks ground patches within view radius
      if (showBuildings) {
        for (const b of net?.buildings ?? []) {
          if (b.kind !== "park" || !b.shape || b.shape.length < 3) continue;
          const [px0, py0] = b.shape[0];
          if ((px0 - st.camX) ** 2 + (py0 - st.camY) ** 2 > 310 * 310) continue;
          fillWorldPoly(
            ctx,
            cam,
            b.shape.map(([x, y]) => [x, y, 0.015]),
            isLight ? "rgba(34, 197, 94, 0.24)" : "rgba(16, 185, 129, 0.18)",
            isLight ? "rgba(22, 163, 74, 0.55)" : "rgba(52, 211, 153, 0.45)",
            1.1,
            W,
            H,
            focal
          );
        }
      }

      // 4. Tesla FSD-style LSTM Future Drive Path Ribbon on Ego Vehicle
      const mobMap = {};
      for (const m of mobList ?? []) mobMap[m.vehicle_id] = m;
      const egoMob = mobMap[activeEgo.vehicle_id];

      if (showLstmRibbon && egoMob?.pred_1s && egoMob?.pred_3s && egoMob?.pred_5s) {
        const pathPts = [
          [activeEgo.x, activeEgo.y],
          [egoMob.pred_1s.x, egoMob.pred_1s.y],
          [egoMob.pred_3s.x, egoMob.pred_3s.y],
          [egoMob.pred_5s.x, egoMob.pred_5s.y],
        ];
        const ribbonHalf = 0.85;
        for (let i = 0; i < pathPts.length - 1; i++) {
          const [ax, ay] = pathPts[i];
          const [bx, by] = pathPts[i + 1];
          const dx = bx - ax;
          const dy = by - ay;
          const len = Math.hypot(dx, dy);
          if (len < 0.2) continue;
          const nx = (-dy / len) * ribbonHalf;
          const ny = (dx / len) * ribbonHalf;
          const fade = 0.42 - i * 0.09;
          fillWorldPoly(
            ctx,
            cam,
            [
              [ax - nx, ay - ny, 0.04],
              [ax + nx, ay + ny, 0.04],
              [bx + nx, by + ny, 0.04],
              [bx - nx, by - ny, 0.04],
            ],
            `rgba(6, 182, 212, ${fade.toFixed(2)})`,
            "rgba(34, 211, 238, 0.75)",
            1.4,
            W,
            H,
            focal
          );
        }
      }

      // 5. 3D Roadside Unit (RSU) Towers within range
      const rsuMap = {};
      for (const rsu of rsus ?? []) {
        rsuMap[rsu.rsu_id] = rsu;
        if (!showRsuTowers) continue;
        const dSq = (rsu.x - st.camX) ** 2 + (rsu.y - st.camY) ** 2;
        if (dSq > viewRadSq) continue;
        const active = (rsu.observed_vehicle_count ?? 0) > 0;
        const poleColor = active ? "#22c55e" : "#64748b";
        drawWorldLine(ctx, cam, [rsu.x, rsu.y, 0], [rsu.x, rsu.y, 6.2], poleColor, 2.6, null, W, H, focal);
        const topCam = toCamSpace(cam, rsu.x, rsu.y, 6.5);
        if (topCam.z > 1) {
          const topScr = projectCamPoint(topCam, W, H, focal);
          ctx.beginPath();
          ctx.arc(topScr.x, topScr.y, active ? 5.5 : 4, 0, Math.PI * 2);
          ctx.fillStyle = poleColor;
          ctx.fill();
          ctx.font = "700 10px 'JetBrains Mono', monospace";
          ctx.fillStyle = active ? (isLight ? "#15803d" : "#86efac") : isLight ? "#475569" : "#94a3b8";
          ctx.fillText(rsu.rsu_id, topScr.x + 8, topScr.y + 3);
        }
      }

      // 6. Depth-sort 3D buildings, traffic signals & vehicles farthest-to-nearest
      const sceneItems = [];

      if (showBuildings) {
        for (const b of net?.buildings ?? []) {
          if (b.kind === "park" || !b.shape || b.shape.length < 3) continue;
          let cx = 0;
          let cy = 0;
          for (const [bx, by] of b.shape) {
            cx += bx;
            cy += by;
          }
          cx /= b.shape.length;
          cy /= b.shape.length;
          if ((cx - st.camX) ** 2 + (cy - st.camY) ** 2 > 270 * 270) continue;
          const zCam = toCamSpace(cam, cx, cy, (b.height ?? 14) * 0.5).z;
          if (zCam > -20 && zCam < 290) {
            sceneItems.push({ kind: "building", zCam, b });
          }
        }
      }

      const signals = tlsList?.length ? tlsList : net?.traffic_lights ?? [];
      for (const tl of signals) {
        if ((tl.x - st.camX) ** 2 + (tl.y - st.camY) ** 2 > 240 * 240) continue;
        const zCam = toCamSpace(cam, tl.x, tl.y, 2.5).z;
        if (zCam > 1.2 && zCam < 240) {
          sceneItems.push({ kind: "tls", zCam, tl });
        }
      }

      for (const v of smoothVehs) {
        const zCam = toCamSpace(cam, v.x, v.y, 0).z;
        if (zCam > 1.2 && zCam < 280) {
          sceneItems.push({ kind: "veh", zCam, v });
        }
      }

      sceneItems.sort((a, b) => b.zCam - a.zCam);

      const hitboxes = [];
      for (const item of sceneItems) {
        if (item.kind === "building") {
          draw3DBuilding(ctx, cam, item.b, isLight, W, H, focal);
        } else if (item.kind === "tls") {
          draw3DTrafficLight(ctx, cam, item.tl, isLight, W, H, focal);
        } else {
          const { v } = item;
          const isEgo = v.vehicle_id === activeEgo.vehicle_id;
          const isSel = sel?.vehicle_id === v.vehicle_id;
          const res = draw3DVehicle(ctx, cam, v, isEgo, isSel, isLight, W, H, focal);
          if (res?.screenPt) {
            hitboxes.push({ id: v.vehicle_id, raw: v, x: res.screenPt.x, y: res.screenPt.y });
          }
        }
      }
      screenHitboxesRef.current = hitboxes;

      // 7. Elevated 3D V2V/V2I Wireless Beams (HMM) & Active Ego OpenFlow Route
      if (showBeams) {
        for (const link of links ?? []) {
          const a = vehById[link.src_id] || rsuMap[link.src_id];
          const b = vehById[link.dst_id] || rsuMap[link.dst_id];
          if (!a || !b) continue;
          const touchesEgo = link.src_id === activeEgo.vehicle_id || link.dst_id === activeEgo.vehicle_id;
          if (!touchesEgo && (a.x - st.camX) ** 2 + (a.y - st.camY) ** 2 > 180 * 180) continue;

          const za = link.src_id.startsWith("RSU-") ? 6.2 : 1.5;
          const zb = link.dst_id.startsWith("RSU-") ? 6.2 : 1.5;
          const midZ = Math.max(za, zb) + (touchesEgo ? 3.2 : 1.8);
          const mx = (a.x + b.x) * 0.5;
          const my = (a.y + b.y) * 0.5;
          const state = link.hmm?.current_state ?? "GOOD";
          const c = HMM_BEAM_COLORS[state] ?? "#3b82f6";
          const dash = state === "DEGRADING" || state === "CRITICAL" ? [4, 4] : null;
          drawWorldLine(ctx, cam, [a.x, a.y, za], [mx, my, midZ], c, touchesEgo ? 2.0 : 1.1, dash, W, H, focal);
          drawWorldLine(ctx, cam, [mx, my, midZ], [b.x, b.y, zb], c, touchesEgo ? 2.0 : 1.1, dash, W, H, focal);
        }

        // Highlight Ego's active OpenFlow route in bright violet
        const activeFlow = (flowsObj?.flows ?? []).find((f) => f.vehicle_id === activeEgo.vehicle_id);
        if (activeFlow?.path?.length >= 2) {
          for (let i = 0; i < activeFlow.path.length - 1; i++) {
            const na = vehById[activeFlow.path[i]] || rsuMap[activeFlow.path[i]];
            const nb = vehById[activeFlow.path[i + 1]] || rsuMap[activeFlow.path[i + 1]];
            if (!na || !nb) continue;
            const za = activeFlow.path[i].startsWith("RSU-") ? 6.4 : 2.1;
            const zb = activeFlow.path[i + 1].startsWith("RSU-") ? 6.4 : 2.1;
            drawWorldLine(ctx, cam, [na.x, na.y, za], [nb.x, nb.y, zb], "#d946ef", 3.0, null, W, H, focal);
          }
        }
      }

      ctx.restore();
      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [camPerspective, showLstmRibbon, showBeams, showRsuTowers, showBuildings, theme]);

  const handleCanvasClick = (e) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    let best = null;
    let bestDist = 28;
    for (const hb of screenHitboxesRef.current) {
      const d = Math.hypot(hb.x - cx, hb.y - cy);
      if (d < bestDist) {
        bestDist = d;
        best = hb.raw;
      }
    }
    if (best) onSelect(best);
  };

  const onMouseDown = (e) => {
    dragRef.current = { active: true, x: e.clientX, y: e.clientY };
  };
  const onMouseMove = (e) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    dragRef.current.x = e.clientX;
    dragRef.current.y = e.clientY;
    orbitRef.current.yawOffset += dx * 0.35;
    orbitRef.current.pitchOffset = Math.max(-30, Math.min(80, orbitRef.current.pitchOffset + dy * 0.35));
  };
  const onMouseUp = () => {
    dragRef.current.active = false;
  };
  const onWheel = (e) => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.08 : 0.92;
    orbitRef.current.zoom = Math.max(0.45, Math.min(2.6, orbitRef.current.zoom * factor));
  };

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const speedKmh = egoVehicle ? (egoVehicle.speed * 3.6).toFixed(0) : "0";
  const gear = egoVehicle && egoVehicle.speed > 0.2 ? "D" : "P";

  return (
    <div className="tesla3d-wrap">
      <canvas
        ref={canvasRef}
        className="tesla3d-canvas"
        onClick={handleCanvasClick}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseUp}
      />

      {/* Tesla-style Cockpit Telemetry HUD */}
      {egoVehicle && (
        <div className="tesla3d-hud">
          <div className="tesla3d-speed-row">
            <span className="tesla3d-gear">{gear}</span>
            <div className="tesla3d-speed-val">
              <strong>{speedKmh}</strong>
              <small>km/h ({egoVehicle.speed.toFixed(1)} m/s)</small>
            </div>
          </div>
          <div className="tesla3d-meta">
            <div>
              <span>EGO VEHICLE</span>
              <select
                className="tesla3d-select"
                value={egoId ?? ""}
                onChange={(e) => {
                  const found = vehicles.find((v) => v.vehicle_id === e.target.value);
                  if (found) onSelect(found);
                }}
              >
                {vehicles.slice(0, 60).map((v) => (
                  <option key={v.vehicle_id} value={v.vehicle_id}>
                    {v.vehicle_id} ({(v.speed * 3.6).toFixed(0)} km/h)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <span>ROAD SEGMENT</span>
              <strong className="mono">
                {egoVehicle.road_id} · {(egoVehicle.vehicle_type ?? "car").toUpperCase()}
              </strong>
            </div>
            <div>
              <span>SDN OPENFLOW</span>
              <strong style={{ color: egoFlow ? "#a855f7" : "#94a3b8" }}>
                {egoFlow ? `${egoFlow.path.join(" → ")} (${egoFlow.selected_by})` : "Scanning RSU"}
              </strong>
            </div>
            <div>
              <span>SIM CLOCK</span>
              <strong className="mono">{Number(simulationTime ?? 0).toFixed(1)}s</strong>
            </div>
          </div>
        </div>
      )}

      {/* Top-right 3D Camera Switch */}
      <div className="tesla3d-controls">
        <div className="map-view-switcher">
          <button
            className={`map-view-btn${camPerspective === "chase" ? " map-view-btn--active" : ""}`}
            onClick={() => setCamPerspective("chase")}
          >
            Tesla FSD Chase
          </button>
          <button
            className={`map-view-btn${camPerspective === "iso" ? " map-view-btn--active" : ""}`}
            onClick={() => setCamPerspective("iso")}
          >
            3D Isometric
          </button>
        </div>
        <button
          className="twin-layer-chip"
          onClick={() => {
            orbitRef.current = { yawOffset: 0, pitchOffset: 0, zoom: 1.0 };
          }}
        >
          ⌖ Reset Camera
        </button>
      </div>

      {/* Bottom layer toggles */}
      <div className="twin-layer-bar">
        <button
          className={`twin-layer-chip${showLstmRibbon ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowLstmRibbon((v) => !v)}
        >
          ● LSTM Drive Path
        </button>
        <button
          className={`twin-layer-chip${showBeams ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowBeams((v) => !v)}
        >
          ● 3D V2X Beams & OpenFlow
        </button>
        <button
          className={`twin-layer-chip${showBuildings ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowBuildings((v) => !v)}
        >
          ● 3D Buildings ({(network?.buildings ?? []).length})
        </button>
        <button
          className={`twin-layer-chip${showRsuTowers ? " twin-layer-chip--on" : ""}`}
          onClick={() => setShowRsuTowers((v) => !v)}
        >
          ● RSU Towers
        </button>
        <span className="twin-layer-chip" style={{ pointerEvents: "none", opacity: 0.7 }}>
          Drag to orbit · Scroll to zoom · Click car to switch Ego
        </span>
      </div>
    </div>
  );
}
