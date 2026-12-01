'use client';

import { useEffect, useRef } from 'react';
import {
  AdditiveBlending,
  BufferGeometry,
  EdgesGeometry,
  Float32BufferAttribute,
  FogExp2,
  Group,
  IcosahedronGeometry,
  LineBasicMaterial,
  LineSegments,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  RingGeometry,
  Scene,
  WebGLRenderer,
} from 'three';

/**
 * Canvas palette, mapped 1:1 to the --bh-accent / --bh-bg tokens in
 * global.css. Picked by the .dark/.light class that theme-init.js publishes.
 */
const PALETTES = {
  dark: { accent: 0xff4d2e, bg: 0x09090b, lineOpacity: 0.85 },
  light: { accent: 0xe03a1e, bg: 0xf4f3ee, lineOpacity: 0.9 },
} as const;

type ThemeName = keyof typeof PALETTES;

const ICOSAHEDRON_RADIUS = 1.65;
const RING_RADIUS = 2.32;
const CAMERA_FOV = 42;
const CAMERA_DISTANCE = 5.4;

/** The html element always carries .dark or .light (Layout + theme-init.js). */
function currentThemeName(): ThemeName {
  return document.documentElement.classList.contains('light') ? 'light' : 'dark';
}

/**
 * three r187 requires WebGL 2. We probe before building the renderer: creating
 * the test context does not write to the console, whereas WebGLRenderer emits
 * console.error right before throwing. So a headless browser quietly falls back
 * to the CSS grid background, with no console errors.
 */
function createRenderer(): WebGLRenderer | null {
  let supported = false;
  try {
    const probe = document.createElement('canvas');
    const context = probe.getContext('webgl2');
    supported = context !== null;
    context?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    supported = false;
  }
  if (!supported) return null;

  // Extra guard: if the real context fails, three must not write to the console either.
  const originalError = console.error;
  console.error = () => {};
  try {
    return new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch {
    return null;
  } finally {
    console.error = originalError;
  }
}

/**
 * Unique icosahedron positions: the geometry repeats each vertex per face, and
 * overlapping points would show uneven glow.
 */
function uniqueVertexPositions(geometry: BufferGeometry): Float32BufferAttribute {
  const positions = geometry.getAttribute('position');
  const seen = new Set<string>();
  const vertices: number[] = [];

  for (let index = 0; index < positions.count; index += 1) {
    const x = positions.getX(index);
    const y = positions.getY(index);
    const z = positions.getZ(index);
    const key = `${x.toFixed(4)}:${y.toFixed(4)}:${z.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    vertices.push(x, y, z);
  }

  return new Float32BufferAttribute(vertices, 3);
}

/**
 * Bauhaus geometric piece for /login: a vermilion wireframe icosahedron, a
 * structural ring and glowing vertices, over the CSS .bh-grid-bg background.
 *
 * The server's first render is just an empty div (no style attributes: Astro's
 * CSP would block them). All WebGL starts in useEffect and, if the device does
 * not support it, quietly falls back to the CSS grid background.
 */
export function BauhausCanvas() {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const renderer = createRenderer();
    if (!renderer) {
      // No WebGL (headless browsers, GPU disabled): CSS .bh-grid-bg.
      return;
    }

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const scene = new Scene();
    const camera = new PerspectiveCamera(CAMERA_FOV, 1, 0.1, 100);
    camera.position.set(0, 0, CAMERA_DISTANCE);

    let palette = PALETTES[currentThemeName()];
    const fog = new FogExp2(palette.bg, 0.085);
    scene.fog = fog;

    // DPR capped at 2: sharp on retina, cheap on GPU and battery.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(palette.bg, 0);
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);

    const rig = new Group();
    scene.add(rig);

    // Wireframe icosahedron (the central piece).
    const coreGeometry = new IcosahedronGeometry(ICOSAHEDRON_RADIUS, 1);
    const edgeGeometry = new EdgesGeometry(coreGeometry);
    const edgeMaterial = new LineBasicMaterial({
      color: palette.accent,
      transparent: true,
      opacity: palette.lineOpacity,
    });
    rig.add(new LineSegments(edgeGeometry, edgeMaterial));

    // Glowing vertices: sharp core + atmospheric halo.
    const vertexGeometry = new BufferGeometry();
    vertexGeometry.setAttribute('position', uniqueVertexPositions(coreGeometry));

    const pointMaterial = new PointsMaterial({
      color: palette.accent,
      size: 0.045,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    rig.add(new Points(vertexGeometry, pointMaterial));

    const haloMaterial = new PointsMaterial({
      color: palette.accent,
      size: 0.16,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    rig.add(new Points(vertexGeometry, haloMaterial));

    // Outer structural ring, barely tilted.
    const ringGeometry = new RingGeometry(RING_RADIUS, RING_RADIUS + 0.012, 160);
    const ringEdgeGeometry = new EdgesGeometry(ringGeometry);
    const ringMaterial = new LineBasicMaterial({
      color: palette.accent,
      transparent: true,
      opacity: 0.3,
    });
    const ring = new LineSegments(ringEdgeGeometry, ringMaterial);
    const ringTilt = Math.PI / 2.35;
    ring.rotation.set(ringTilt, 0.12, 0.28);
    rig.add(ring);

    const renderFrame = () => {
      renderer.render(scene, camera);
    };

    const renderStaticFrame = () => {
      rig.rotation.set(0.42, 0.62, 0);
      camera.position.set(0, 0, CAMERA_DISTANCE);
      camera.lookAt(0, 0, 0);
      renderFrame();
    };

    const resize = () => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (!width || !height) return;

      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();

      // Framing: the whole set also fits on narrow screens.
      const halfHeight = Math.tan((CAMERA_FOV * Math.PI) / 360) * CAMERA_DISTANCE;
      const halfWidth = halfHeight * camera.aspect;
      const fit = Math.min(halfWidth / 2.55, halfHeight / 1.9, 1);
      rig.scale.setScalar(Math.max(fit, 0.3));

      if (prefersReducedMotion) renderStaticFrame();
    };

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(container);
    resize();

    // Pointer: smooth tracking of the rotation and camera parallax.
    let pointerX = 0;
    let pointerY = 0;
    let cameraX = 0;
    let cameraY = 0;

    const onPointerMove = (event: PointerEvent) => {
      pointerX = (event.clientX / window.innerWidth) * 2 - 1;
      pointerY = (event.clientY / window.innerHeight) * 2 - 1;
    };

    const startedAt = performance.now();
    let lastFrame = startedAt;
    let frameId = 0;

    const animate = (now: number) => {
      const delta = Math.min((now - lastFrame) / 1000, 0.1);
      lastFrame = now;
      const elapsed = (now - startedAt) / 1000;
      const ease = 1 - Math.exp(-2.8 * delta);

      // Target rotation: slow drift at rest + pointer.
      const targetX = 0.36 + pointerY * 0.26 + Math.sin(elapsed * 0.24) * 0.06;
      const targetY = 0.5 + pointerX * 0.42 + Math.cos(elapsed * 0.19) * 0.08;
      rig.rotation.x += (targetX - rig.rotation.x) * ease;
      rig.rotation.y += (targetY - rig.rotation.y) * ease;
      ring.rotation.x = ringTilt + Math.sin(elapsed * 0.16) * 0.05;

      cameraX += (pointerX * 0.22 - cameraX) * ease;
      cameraY += (-pointerY * 0.16 - cameraY) * ease;
      camera.position.x = cameraX;
      camera.position.y = cameraY;
      camera.lookAt(0, 0, 0);

      renderFrame();
      frameId = requestAnimationFrame(animate);
    };

    // Theme: the canvas follows .dark/.light without reloading the scene.
    const applyPalette = () => {
      const next = PALETTES[currentThemeName()];
      if (next === palette) return;
      palette = next;

      edgeMaterial.color.setHex(palette.accent);
      edgeMaterial.opacity = palette.lineOpacity;
      pointMaterial.color.setHex(palette.accent);
      haloMaterial.color.setHex(palette.accent);
      ringMaterial.color.setHex(palette.accent);
      fog.color.setHex(palette.bg);
      renderer.setClearColor(palette.bg, 0);

      if (prefersReducedMotion) renderStaticFrame();
    };

    const themeObserver = new MutationObserver(applyPalette);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    if (prefersReducedMotion) {
      // A single sharp frame, with no continuous animation loop.
      renderStaticFrame();
    } else {
      window.addEventListener('pointermove', onPointerMove, { passive: true });
      frameId = requestAnimationFrame(animate);
    }

    return () => {
      if (frameId) cancelAnimationFrame(frameId);
      window.removeEventListener('pointermove', onPointerMove);
      resizeObserver.disconnect();
      themeObserver.disconnect();

      scene.remove(rig);
      coreGeometry.dispose();
      edgeGeometry.dispose();
      vertexGeometry.dispose();
      ringGeometry.dispose();
      ringEdgeGeometry.dispose();
      edgeMaterial.dispose();
      pointMaterial.dispose();
      haloMaterial.dispose();
      ringMaterial.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-0 overflow-hidden"
      aria-hidden="true"
    />
  );
}
