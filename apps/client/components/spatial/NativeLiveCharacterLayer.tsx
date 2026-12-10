/**
 * ENG-P24 Live AI Character layer for the canonical native spatial renderer.
 * Same R3F-native canvas and shared GLTF loader configuration as
 * CanonicalNativeWorldRenderer; renders server-authoritative character state only.
 * Clips play only when the GLB contains them; otherwise a disclosed procedural
 * fallback is used. Lip-sync is never simulated.
 */
import React, { Component, Suspense, useEffect, useMemo, useRef, type ReactNode } from "react";
import { Canvas, useFrame, useLoader } from "@react-three/fiber/native";
import { AnimationAction, AnimationMixer, Box3, Group, LoopOnce, LoopRepeat, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { configureAllphaGLTFLoader } from "../../lib/spatial/configureAllphaGLTFLoader";

export type NativeCharacterState = { position?: [number, number, number]; rotation_y?: number; gesture?: string | null };
export type NativeCharacterCaps = { clips: string[]; fallback: boolean };

const PATTERNS: Record<string, RegExp> = { idle: /idle|stand|breath/i, walk: /walk|run|locomot/i, wave: /wave|hello|greet/i, nod: /nod|yes/i, bow: /bow/i, point: /point/i, shrug: /shrug/i };

class Boundary extends Component<{ children: ReactNode; onError: (e: Error) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { this.props.onError(error); }
  render() { return this.state.failed ? null : this.props.children; }
}

function Character({ url, state, gestureNonce, onLoaded, onCaps }: { url: string; state: NativeCharacterState; gestureNonce: number; onLoaded: () => void; onCaps: (c: NativeCharacterCaps) => void }) {
  const gltf = useLoader(GLTFLoader, url, configureAllphaGLTFLoader);
  const root = useRef<Group>(null);
  const body = useRef<Group>(null);
  const started = useRef(0);
  const kind = useRef("none");
  const { model, mixer, actions, caps } = useMemo(() => {
    const copy = cloneSkinned(gltf.scene) as Group;
    const bounds = new Box3().setFromObject(copy);
    if (bounds.isEmpty()) throw new Error("GLB karakter tidak memiliki geometri.");
    const size = bounds.getSize(new Vector3());
    const height = size.y > 0 ? size.y : Math.max(size.x, size.z);
    if (!Number.isFinite(height) || height <= 0) throw new Error("Ukuran GLB karakter tidak valid.");
    const scale = 1.7 / height;
    const center = bounds.getCenter(new Vector3());
    copy.scale.setScalar(scale);
    copy.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
    const wrapper = new Group(); wrapper.add(copy);
    const names = gltf.animations.map((c) => c.name);
    const m = names.length ? new AnimationMixer(copy) : null;
    const map: Record<string, AnimationAction> = {};
    if (m) for (const key of Object.keys(PATTERNS)) {
      const clip = gltf.animations.find((c) => PATTERNS[key].test(c.name));
      if (clip) map[key] = m.clipAction(clip);
    }
    return { model: wrapper, mixer: m, actions: map, caps: { clips: names, fallback: !map.walk || ["wave", "nod", "bow", "point", "shrug"].some((g) => !map[g]) } };
  }, [gltf]);
  useEffect(() => { onCaps(caps); onLoaded(); }, [caps, onCaps, onLoaded]);
  useEffect(() => { actions.idle?.setLoop(LoopRepeat, Infinity).play(); return () => { mixer?.stopAllAction(); }; }, [actions, mixer]);
  useEffect(() => {
    if (!gestureNonce) return;
    kind.current = state.gesture || "none"; started.current = Date.now();
    const action = actions[kind.current];
    if (action) { action.reset().setLoop(LoopOnce, 1); action.fadeIn(0.15).play(); }
  }, [gestureNonce, state.gesture, actions]);
  const target = useMemo(() => new Vector3(...(state.position ?? [0, 0, 0])), [state.position]);
  useFrame((_, delta) => {
    const node = root.current; if (!node) return;
    const distance = node.position.distanceTo(target);
    const moving = distance > 0.03;
    if (moving) node.position.add(target.clone().sub(node.position).normalize().multiplyScalar(Math.min(distance, delta * 1.4)));
    else node.position.copy(target);
    const desired = state.rotation_y ?? 0;
    node.rotation.y += Math.atan2(Math.sin(desired - node.rotation.y), Math.cos(desired - node.rotation.y)) * Math.min(1, delta * 6);
    if (actions.walk && actions.idle) {
      if (moving && !actions.walk.isRunning()) { actions.idle.fadeOut(0.2); actions.walk.reset().fadeIn(0.2).setLoop(LoopRepeat, Infinity).play(); }
      if (!moving && actions.walk.isRunning()) { actions.walk.fadeOut(0.2); actions.idle.reset().fadeIn(0.2).play(); }
    }
    mixer?.update(delta);
    const b = body.current; if (!b) return;
    const t = Date.now() / 1000;
    b.position.y = moving && !actions.walk ? Math.abs(Math.sin(t * 8)) * 0.05 : 0;
    b.rotation.set(0, 0, 0);
    const elapsed = (Date.now() - started.current) / 1000;
    if (kind.current !== "none" && !actions[kind.current] && elapsed < 1.6) {
      const k = Math.sin((elapsed / 1.6) * Math.PI);
      if (kind.current === "nod") b.rotation.x = Math.sin(elapsed * 12) * 0.08 * k;
      if (kind.current === "bow") b.rotation.x = 0.35 * k;
      if (kind.current === "wave") b.rotation.z = Math.sin(elapsed * 10) * 0.07 * k;
      if (kind.current === "shrug") b.position.y += 0.05 * k;
      if (kind.current === "point") b.rotation.y = 0.3 * k;
    }
  });
  return <group ref={root}><group ref={body}><primitive object={model} /></group></group>;
}

export function NativeLiveCharacterCanvas({ assetUrl, state, gestureNonce, extent, canMove, onFloorPress, onLoaded, onCaps, onError }: {
  assetUrl: string; state: NativeCharacterState; gestureNonce: number; extent: number; canMove: boolean;
  onFloorPress: (x: number, z: number) => void; onLoaded: () => void; onCaps: (c: NativeCharacterCaps) => void; onError: (e: Error) => void;
}) {
  const size = Math.max(2, extent) * 2;
  return (
    <Boundary key={assetUrl} onError={onError}>
      <Canvas camera={{ position: [0, 2.4, 6.5], fov: 50 }}>
        <color attach="background" args={["#eef1f5"]} />
        <ambientLight intensity={1.3} />
        <directionalLight position={[6, 10, 6]} intensity={2} />
        <gridHelper args={[size, size, "#aab2bf", "#d6dbe3"]} />
        <mesh rotation={[-Math.PI / 2, 0, 0]} onClick={(event: { point: Vector3; stopPropagation: () => void }) => { if (!canMove) return; event.stopPropagation(); onFloorPress(event.point.x, event.point.z); }}>
          <planeGeometry args={[size, size]} />
          <meshBasicMaterial transparent opacity={0} />
        </mesh>
        <Suspense fallback={null}>
          <Character url={assetUrl} state={state} gestureNonce={gestureNonce} onLoaded={onLoaded} onCaps={onCaps} />
        </Suspense>
      </Canvas>
    </Boundary>
  );
}
