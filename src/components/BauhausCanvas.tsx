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
 * Paleta del canvas, alineada 1:1 con los tokens --bh-accent / --bh-bg de
 * global.css. Se elige por la clase .dark/.light que publica theme-init.js.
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

/** El html lleva siempre .dark o .light (Layout + theme-init.js). */
function currentThemeName(): ThemeName {
  return document.documentElement.classList.contains('light') ? 'light' : 'dark';
}

/**
 * three r187 exige WebGL 2. Sondeamos antes de construir el renderer: crear el
 * contexto de prueba no escribe en consola, mientras que WebGLRenderer emite
 * console.error justo antes de lanzar. Así un navegador headless degrada en
 * silencio a la retícula CSS, sin errores de consola.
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

  // Defensa extra: si el contexto real falla, three tampoco debe escribir en consola.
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
 * Posiciones únicas del icosaedro: la geometría repite cada vértice por cara y
 * los puntos superpuestos se verían con brillos desiguales.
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
 * Pieza geométrica Bauhaus de /login: icosaedro de alambre vermilion, anillo
 * estructural y vértices luminosos, sobre el fondo CSS .bh-grid-bg.
 *
 * El primer render del servidor es sólo un div vacío (sin atributos style: la
 * CSP de Astro los bloquearía). Todo WebGL nace en useEffect y, si el
 * dispositivo no lo soporta, se degrada en silencio a la retícula CSS.
 */
export function BauhausCanvas() {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const renderer = createRenderer();
    if (!renderer) {
      // Sin WebGL (navegadores headless, GPU deshabilitada): CSS .bh-grid-bg.
      return;
    }

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const scene = new Scene();
    const camera = new PerspectiveCamera(CAMERA_FOV, 1, 0.1, 100);
    camera.position.set(0, 0, CAMERA_DISTANCE);

    let palette = PALETTES[currentThemeName()];
    const fog = new FogExp2(palette.bg, 0.085);
    scene.fog = fog;

    // DPR limitado a 2: nítido en retina, barato en GPU y batería.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(palette.bg, 0);
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);

    const rig = new Group();
    scene.add(rig);

    // Icosaedro de alambre (la pieza central).
    const coreGeometry = new IcosahedronGeometry(ICOSAHEDRON_RADIUS, 1);
    const edgeGeometry = new EdgesGeometry(coreGeometry);
    const edgeMaterial = new LineBasicMaterial({
      color: palette.accent,
      transparent: true,
      opacity: palette.lineOpacity,
    });
    rig.add(new LineSegments(edgeGeometry, edgeMaterial));

    // Vértices luminosos: núcleo crispo + halo atmosférico.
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

    // Anillo estructural exterior, apenas inclinado.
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

      // Encuadre: el conjunto cabe también en pantallas estrechas.
      const halfHeight = Math.tan((CAMERA_FOV * Math.PI) / 360) * CAMERA_DISTANCE;
      const halfWidth = halfHeight * camera.aspect;
      const fit = Math.min(halfWidth / 2.55, halfHeight / 1.9, 1);
      rig.scale.setScalar(Math.max(fit, 0.3));

      if (prefersReducedMotion) renderStaticFrame();
    };

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(container);
    resize();

    // Puntero: seguimiento suave de la rotación y parallax de cámara.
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

      // Rotación objetivo: deriva lenta en reposo + puntero.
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

    // Tema: el canvas sigue a .dark/.light sin recargar la escena.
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
      // Un único fotograma nítido, sin bucle continuo de animación.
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
