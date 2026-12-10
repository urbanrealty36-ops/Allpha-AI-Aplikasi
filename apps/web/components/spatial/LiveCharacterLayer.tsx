"use client";

/**
 * ENG-P24 Live AI Character layer for the canonical Allpha spatial renderer.
 *
 * Uses the same React Three Fiber canvas conventions and the shared
 * `configureAllphaGLTFLoader` as CanonicalWorldRenderer / CanonicalGlbPreview,
 * so there is still exactly one GLB decoding path. The layer renders the
 * server-authoritative character state; it never decides movement, permission
 * or replies itself.
 *
 * Animation honesty: clips are played only when the GLB actually contains a
 * matching animation. Otherwise a disclosed procedural fallback (bob/sway) is
 * used and reported through `onCapabilities`. Lip-sync is never simulated.
 */

import { Component, Suspense, useEffect, useMemo, useRef, type ReactNode } from "react";
import { Canvas, useFrame, useLoader, type ThreeEvent } from "@react-three/fiber";
import { AnimationAction, AnimationMixer, Box3, Group, LoopOnce, LoopRepeat, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { configureAllphaGLTFLoader } from "../../lib/spatial/configureAllphaGLTFLoader";

export type LiveCharacterState = {
  position?: [number, number, number];
  rotation_y?: number;
  expression?: string;
  gesture?: string | null;
  gaze?: string;
};
export type LivePresenceMarker = { user_id: string; display_name: string; avatar_position?: number[]; online: boolean; is_me: boolean };
export type LiveCharacterCapabilities = { clips: string[]; walk: boolean; idle: boolean; gestures: string[]; fallback: boolean };

const CLIP_PATTERNS: Record<string, RegExp> = {
  idle: /idle|stand|breath/i,
  walk: /walk|run|locomot/i,
  wave: /wave|hello|greet/i,
  nod: /nod|yes|agree/i,
  bow: /bow/i,
  point: /point/i,
  shrug: /shrug/i,
};

function findClip(names: string[], key: string): string | null {
  const pattern = CLIP_PATTERNS[key];
  return pattern ? names.find((name) => pattern.test(name)) ?? null : null;
}

class LayerErrorBoundary extends Component<{ children: ReactNode; onError: (error: Error) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { this.props.onError(error); }
  render() { return this.state.failed ? null : this.props.children; }
}

function CharacterModel({ url, state, gestureNonce, onLoaded, onCapabilities }: {
  url: string; state: LiveCharacterState; gestureNonce: number;
  onLoaded: () => void; onCapabilities: (caps: LiveCharacterCapabilities) => void;
}) {
  const gltf = useLoader(GLTFLoader, url, configureAllphaGLTFLoader);
  const root = useRef<Group>(null);
  const body = useRef<Group>(null);
  const gestureStarted = useRef(0);
  const gestureKind = useRef<string>("none");

  const { model, mixer, actions, caps } = useMemo(() => {
    const copy = cloneSkinned(gltf.scene) as Group;
    const bounds = new Box3().setFromObject(copy);
    if (bounds.isEmpty()) throw new Error("GLB karakter tidak memiliki geometri yang dapat ditampilkan.");
    const size = bounds.getSize(new Vector3());
    const height = size.y > 0 ? size.y : Math.max(size.x, size.z);
    if (!Number.isFinite(height) || height <= 0) throw new Error("Ukuran geometri GLB karakter tidak valid.");
    const scale = 1.7 / height;
    copy.scale.setScalar(scale);
    const center = bounds.getCenter(new Vector3());
    copy.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
    const wrapper = new Group();
    wrapper.add(copy);
    const names = gltf.animations.map((clip) => clip.name);
    const animationMixer = names.length ? new AnimationMixer(copy) : null;
    const actionMap: Record<string, AnimationAction> = {};
    if (animationMixer) {
      for (const key of Object.keys(CLIP_PATTERNS)) {
        const name = findClip(names, key);
        const clip = name ? gltf.animations.find((item) => item.name === name) : undefined;
        if (clip) actionMap[key] = animationMixer.clipAction(clip);
      }
    }
    const gestures = ["wave", "nod", "bow", "point", "shrug"].filter((key) => Boolean(actionMap[key]));
    return {
      model: wrapper, mixer: animationMixer, actions: actionMap,
      caps: { clips: names, walk: Boolean(actionMap.walk), idle: Boolean(actionMap.idle), gestures, fallback: gestures.length < 5 || !actionMap.walk },
    };
  }, [gltf]);

  useEffect(() => { onCapabilities(caps); onLoaded(); }, [caps, onCapabilities, onLoaded]);
  useEffect(() => {
    actions.idle?.setLoop(LoopRepeat, Infinity).play();
    return () => { mixer?.stopAllAction(); };
  }, [actions, mixer]);

  // Server-confirmed gesture → clip once if present, else procedural fallback.
  useEffect(() => {
    if (!gestureNonce) return;
    const gesture = state.gesture || "none";
    gestureKind.current = gesture;
    gestureStarted.current = performance.now();
    const action = actions[gesture];
    if (action) {
      action.reset().setLoop(LoopOnce, 1);
      action.clampWhenFinished = false;
      action.fadeIn(0.15).play();
    }
  }, [gestureNonce, state.gesture, actions]);

  const target = useMemo(() => new Vector3(...(state.position ?? [0, 0, 0])), [state.position]);

  useFrame((_, delta) => {
    const node = root.current;
    if (!node) return;
    const distance = node.position.distanceTo(target);
    const moving = distance > 0.03;
    if (moving) {
      const step = Math.min(distance, delta * 1.4);
      node.position.add(target.clone().sub(node.position).normalize().multiplyScalar(step));
    } else {
      node.position.copy(target);
    }
    const desired = state.rotation_y ?? 0;
    const diff = Math.atan2(Math.sin(desired - node.rotation.y), Math.cos(desired - node.rotation.y));
    node.rotation.y += diff * Math.min(1, delta * 6);

    if (actions.walk && actions.idle) {
      if (moving && !actions.walk.isRunning()) { actions.idle.fadeOut(0.2); actions.walk.reset().fadeIn(0.2).setLoop(LoopRepeat, Infinity).play(); }
      if (!moving && actions.walk.isRunning()) { actions.walk.fadeOut(0.2); actions.idle.reset().fadeIn(0.2).play(); }
    }
    mixer?.update(delta);

    // Procedural fallback for movement and gestures the asset does not contain.
    const b = body.current;
    if (!b) return;
    const t = performance.now() / 1000;
    b.position.y = moving && !actions.walk ? Math.abs(Math.sin(t * 8)) * 0.05 : Math.sin(t * 1.6) * 0.008;
    const kind = gestureKind.current;
    const elapsed = (performance.now() - gestureStarted.current) / 1000;
    const active = kind !== "none" && !actions[kind] && elapsed < 1.6;
    b.rotation.set(0, 0, 0);
    if (active) {
      const k = Math.sin((elapsed / 1.6) * Math.PI);
      if (kind === "nod") b.rotation.x = Math.sin(elapsed * 12) * 0.08 * k;
      if (kind === "bow") b.rotation.x = 0.35 * k;
      if (kind === "wave") b.rotation.z = Math.sin(elapsed * 10) * 0.07 * k;
      if (kind === "shrug") b.position.y += 0.05 * k;
      if (kind === "point") b.rotation.y = 0.3 * k;
    }
  });

  return <group ref={root}><group ref={body}><primitive object={model} /></group></group>;
}

function PresenceMarkers({ markers }: { markers: LivePresenceMarker[] }) {
  return <>{markers.filter((m) => m.online && Array.isArray(m.avatar_position) && m.avatar_position.length === 3).map((m) => (
    <mesh key={m.user_id} position={[Number(m.avatar_position![0]), 0.45, Number(m.avatar_position![2])]}>
      <capsuleGeometry args={[0.22, 0.5, 4, 12]} />
      <meshStandardMaterial color={m.is_me ? "#0ea5e9" : "#a78bfa"} />
    </mesh>
  ))}</>;
}

export function LiveCharacterCanvas({ assetUrl, state, gestureNonce, boundsHalfExtent, markers, canMove, onFloorClick, onLoaded, onCapabilities, onError }: {
  assetUrl: string; state: LiveCharacterState; gestureNonce: number; boundsHalfExtent: number;
  markers: LivePresenceMarker[]; canMove: boolean; onFloorClick: (x: number, z: number) => void;
  onLoaded: () => void; onCapabilities: (caps: LiveCharacterCapabilities) => void; onError: (error: Error) => void;
}) {
  const extent = Math.max(2, boundsHalfExtent);
  return (
    <LayerErrorBoundary key={assetUrl} onError={onError}>
      <Canvas camera={{ position: [0, 2.4, 6.5], fov: 50 }} dpr={[1, 1.5]}>
        <color attach="background" args={["#eef1f5"]} />
        <ambientLight intensity={1.3} />
        <directionalLight position={[6, 10, 6]} intensity={2} />
        <gridHelper args={[extent * 2, extent * 2, "#aab2bf", "#d6dbe3"]} />
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.001, 0]}
          onPointerDown={(event: ThreeEvent<PointerEvent>) => { if (!canMove) return; event.stopPropagation(); onFloorClick(event.point.x, event.point.z); }}>
          <planeGeometry args={[extent * 2, extent * 2]} />
          <meshBasicMaterial transparent opacity={0} />
        </mesh>
        <PresenceMarkers markers={markers} />
        <Suspense fallback={null}>
          <CharacterModel url={assetUrl} state={state} gestureNonce={gestureNonce} onLoaded={onLoaded} onCapabilities={onCapabilities} />
        </Suspense>
      </Canvas>
    </LayerErrorBoundary>
  );
}
