// The parts of three.js the table uses. Rebuild web/vendor/three.js after changing this list,
// and update the ?v= number in web/index.html and tools/build-solo.mjs when three.js itself changes:
//   npm install --no-save three esbuild
//   npx esbuild tools/three-entry.mjs --bundle --minify --format=iife --global-name=THREE --outfile=web/vendor/three.js
export {
  ACESFilmicToneMapping, AmbientLight, BackSide, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture,
  CircleGeometry, Color, DataTexture, DirectionalLight, DynamicDrawUsage, Euler, Group,
  InstancedMesh, LatheGeometry, LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, MeshBasicMaterial, MeshPhysicalMaterial,
  MeshStandardMaterial, PCFShadowMap, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Quaternion, REVISION, RepeatWrapping,
  Scene, SphereGeometry, SpotLight, SRGBColorSpace, TorusGeometry, Vector2, Vector3, WebGLRenderer,
} from "three";
export { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
export { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
