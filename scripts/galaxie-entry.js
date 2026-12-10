// Paquet de la page Galaxie de /admin : 3d-force-graph, les classes three.js utilisées et l'effet de halo (bloom).
// Reconstruction (hors du dépôt) : npm install 3d-force-graph@1.80.3 three@0.187.0 esbuild, puis
//   npx esbuild galaxie-entry.js --bundle --minify --format=iife --legal-comments=eof --target=es2020 --outfile=public/admin/vendor/galaxie.js
import ForceGraph3D from "3d-force-graph";
import { AdditiveBlending, BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, Points, PointsMaterial, SphereGeometry, Sprite, SpriteMaterial, Vector2 } from "three";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
const THREE = { AdditiveBlending, BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, Points, PointsMaterial, SphereGeometry, Sprite, SpriteMaterial, Vector2 };
window.Galaxie = { ForceGraph3D, THREE, UnrealBloomPass };
