// The home page's stage: the same plant model as the live twin (enershield/web/world.js), with a camera that the
// page's scroll position drives from chapter to chapter. Story colours here are illustrations of each
// hazard, not live data (the live twin is factory.html).
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { buildPlant, applyLevels, studio } from "@twin/world.js";
import { surroundings } from "./surroundings.js";

// Film finish: soft vignette, fine animated grain, and a dim for when text panels sit over the scene.
const FINISH = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uDim: { value: 0 }, uAspect: { value: 1 } },
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }",
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uTime; uniform float uDim; uniform float uAspect; varying vec2 vUv;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 q = (vUv - .5) * vec2(uAspect, 1.);
      float vig = smoothstep(1.25, .35, length(q));
      c.rgb *= mix(.62, 1., vig);
      c.rgb += (hash(vUv * 900. + uTime) - .5) * .035;
      c.rgb = mix(c.rgb, c.rgb * .28, uDim);
      gl_FragColor = c;
    }`,
};

const smoother = x => x * x * x * (x * (x * 6 - 15) + 10);
const lerpAngle = (a, b, t) => a + ((((b - a) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI) * t;

export class PlantStage {
  constructor(host, plant, { reduced = false } = {}) {
    this.reduced = reduced;
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    host.append(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 900);
    this.world = buildPlant(plant, this.scene);
    const b = this.world.bounds;
    this.span = Math.max(b.w, b.d);
    this.centre = new THREE.Vector3(b.cx, 0, b.cz);
    studio(this.scene, this.renderer, b);
    surroundings(this.scene, b);
    {                                                    // deep navy backdrop and fog (the reference design), instead of the twin's neutral grey
      const c = document.createElement("canvas"); c.width = 16; c.height = 512;
      const g = c.getContext("2d"), grad = g.createLinearGradient(0, 0, 0, 512);
      grad.addColorStop(0, "#14283d"); grad.addColorStop(0.55, "#0d1c2c"); grad.addColorStop(1, "#08121c");
      g.fillStyle = grad; g.fillRect(0, 0, 16, 512);
      this.scene.background = new THREE.CanvasTexture(c);
      this.scene.background.colorSpace = THREE.SRGBColorSpace;
      // depth by atmosphere, not blur: the far site fades smoothly into the navy haze (no filter artefacts)
      this.scene.fog.color.set(0x0d1c2c);
      this.scene.fog.near = this.span * 1.35;
      this.scene.fog.far = this.span * 3.4;
    }

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.65, 0.55, 0.96);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.finish = new ShaderPass(FINISH);
    this.composer.addPass(this.finish);

    this.track = [];
    this.dim = 0;
    this.ready = new Promise(r => { this._ready = r; });   // resolves after the first full frame (shaders compiled)
    this.resize = this.resize.bind(this);
    this.resize();
    addEventListener("resize", this.resize);
  }

  /** Camera spec -> { target, az, el, dist }. Specs frame the whole plant, a zone, or one machine. */
  frame(spec) {
    if (spec.overview) return { target: this.centre.clone(), az: spec.az, el: spec.el, dist: this.span * spec.dist };
    const z = this.world.zones[spec.zone];
    const a = spec.focus && !spec.zoneView ? this.world.assets[`${spec.zone}/${spec.focus}`] : null;
    if (a) return { target: a.anchor.clone().setY(a.anchor.y * 0.45), az: spec.az, el: spec.el, dist: a.radius * spec.dist };
    return { target: z.centre.clone(), az: spec.az, el: spec.el, dist: (Math.max(z.zone.w, z.zone.h) / 2) * spec.dist };
  }

  /** keys: [{ y, hold, cam, story }] in document pixels; the camera holds at each key for `hold` px,
   *  then travels (arcing around its targets) to the next. */
  setTrack(keys) {
    this.track = keys.map(k => ({ ...k, f: this.frame(k.cam) }));
  }

  setDim(v) { this.dim = v; }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w, h);
    this.camera.aspect = w / h;
    const shift = w > 900 ? w * 0.1 : 0;                 // subject sits right of the text column
    this.camera.setViewOffset(w, h, -shift, 0, w, h);
    this.camera.updateProjectionMatrix();
    this.finish.uniforms.uAspect.value = w / h;
  }

  pose(y, t) {
    const k = this.track;
    if (!k.length) return null;
    let i = 0;
    while (i + 1 < k.length && y >= k[i + 1].y) i++;
    const a = k[i], b = k[i + 1] ?? a;
    const start = a.y + a.hold, span = Math.max(1, b.y - start);
    const p = b === a ? 0 : smoother(Math.min(1, Math.max(0, (y - start) / span)));
    const target = a.f.target.clone().lerp(b.f.target, p);
    const drift = this.reduced ? 0 : Math.sin(t / 9000) * 0.05 + Math.min(1, Math.max(0, (y - a.y) / Math.max(1, a.hold))) * 0.06 * (1 - p);
    const az = lerpAngle(a.f.az, b.f.az, p) + drift;
    const el = a.f.el + (b.f.el - a.f.el) * p;
    const dist = Math.exp(Math.log(a.f.dist) + (Math.log(b.f.dist) - Math.log(a.f.dist)) * p);   // zoom evenly
    const story = p < 0.5 ? a.story : b.story;
    return { target, pos: target.clone().add(new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(dist)), story };
  }

  start() {
    const loop = now => {
      this.raf = requestAnimationFrame(loop);
      const pose = this.pose(scrollY, now);
      if (pose) {
        this.camera.position.copy(pose.pos);
        this.camera.lookAt(pose.target);
      }
      const story = pose?.story ?? null;
      const levelOf = zid => story?.levels?.[zid] ?? (story?.zone === zid ? story.level : "normal");
      const alertOf = zid => (story?.zone === zid ? { asset: story.asset, hazard: story.hazard } : story?.alerts?.[zid] ?? null);
      if (!this.reduced) for (const f of this.world.ctx.animate) f(now / 1000);
      applyLevels(this.world, levelOf, alertOf, this.reduced ? 250 : now, null, null);
      this.finish.uniforms.uTime.value = this.reduced ? 0 : (now / 1000) % 100;
      this.finish.uniforms.uDim.value += (this.dim - this.finish.uniforms.uDim.value) * 0.12;
      this.composer.render();
      if (this._ready) { this._ready(); this._ready = null; }
      if (this._snap) { this._snap(this.renderer.domElement.toDataURL("image/jpeg", 0.82)); this._snap = null; }   // read right after drawing, while the frame is still there
    };
    this.raf = requestAnimationFrame(loop);
  }

  // the next frame as a picture: a grid's tiles turn over pieces of it like book pages
  snap() { return new Promise(r => { this._snap = r; }); }

  dispose() {
    cancelAnimationFrame(this.raf);
    removeEventListener("resize", this.resize);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
