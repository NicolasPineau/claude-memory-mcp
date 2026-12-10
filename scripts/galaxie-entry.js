// Paquet de la page Galaxie de /admin : 3d-force-graph, three-spritetext (nœuds en texte), les classes three.js utilisées et l'effet de halo (bloom).
// Reconstruction (hors du dépôt) : npm install 3d-force-graph@1.80.3 three@0.187.0 three-spritetext@1.10.0 esbuild, puis
//   npx esbuild galaxie-entry.js --bundle --minify --format=iife --legal-comments=eof --target=es2020 --outfile=public/admin/vendor/galaxie.js
import ForceGraph3D from "3d-force-graph";
import SpriteText from "three-spritetext";
import { BufferGeometry, Color, Float32BufferAttribute, Points, PointsMaterial, Vector2 } from "three";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
const THREE = { BufferGeometry, Color, Float32BufferAttribute, Points, PointsMaterial, Vector2 };
window.Galaxie = { ForceGraph3D, SpriteText, THREE, UnrealBloomPass };
